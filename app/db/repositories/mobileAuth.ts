import { sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import type { Tx } from "../client";
import {
  hashSecret,
  newDeviceSecret,
  newEnrolmentCode,
  newRefreshToken,
  ENROLMENT_TTL_MS,
  PIN_LOCK_MS,
  PIN_MAX_ATTEMPTS,
  REFRESH_RETRY_GRACE_MS,
  REFRESH_TTL_PASSWORD_MS,
  REFRESH_TTL_PIN_MS,
} from "@/lib/mobile/tokens";
import { notLive } from "@/lib/mobile/result";

/**
 * Mobile devices, driver PINs and mobile sessions. Migration
 * 20261218T091450_phones_sign_in_on_registered_devices.
 *
 * Plain `(tx, input)` functions, like every repository. Which scope the tx
 * carries is the caller's business and is stated on each function:
 *
 *   TENANT      an ordinary `withTenant` transaction (web actions, and the
 *               mobile API once a token has been checked).
 *   CREDENTIAL  `withMobileCredentialScope`, BEFORE `enter` has been called:
 *               only the one row matching the caller's secret is visible.
 *
 * Nothing here returns a stored hash. Plaintext secrets are returned exactly
 * once, by the function that made them, and are never stored.
 */

type Actor = { id?: string | null; name?: string | null };
type Row = Record<string, unknown>;

const rowsOf = (r: unknown) => r as unknown as Row[];
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const str = (v: unknown) => (v == null ? "" : String(v));

/** A PIN is 4 to 6 digits. Anything else is refused before bcrypt sees it. */
export function isValidPin(pin: unknown): pin is string {
  return typeof pin === "string" && /^\d{4,6}$/.test(pin);
}

// ── devices: web management (TENANT) ─────────────────────────────────────────

export interface DeviceView {
  id: string;
  label: string;
  kind: "shared" | "personal";
  status: "pending" | "active" | "revoked";
  assignedUserId: string | null;
  assignedUserName: string | null;
  platform: string;
  model: string;
  appVersion: string;
  enrolmentExpiresAt: string | null;
  enrolledAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokeReason: string;
  createdByName: string | null;
  createdAt: string;
  activeSessions: number;
}

function deviceView(r: Row): DeviceView {
  return {
    id: String(r.id),
    label: String(r.label),
    kind: r.kind as DeviceView["kind"],
    status: r.status as DeviceView["status"],
    assignedUserId: (r.assigned_user_id as string) ?? null,
    assignedUserName: (r.assigned_user_name as string) ?? null,
    platform: str(r.platform),
    model: str(r.model),
    appVersion: str(r.app_version),
    enrolmentExpiresAt: iso(r.enrolment_expires_at),
    enrolledAt: iso(r.enrolled_at),
    lastSeenAt: iso(r.last_seen_at),
    revokedAt: iso(r.revoked_at),
    revokeReason: str(r.revoke_reason),
    createdByName: (r.created_by_name as string) ?? null,
    createdAt: iso(r.created_at) as string,
    activeSessions: Number(r.active_sessions ?? 0),
  };
}

/**
 * TENANT. Registers a SHARED phone and returns its one-time enrolment code.
 * The code is shown once on the web; only its hash is kept.
 */
export async function createSharedDevice(
  tx: Tx,
  input: { companyId: string; label: string; actor: Actor; now?: Date },
): Promise<{ device: DeviceView; enrolmentCode: string }> {
  const label = String(input.label ?? "").trim();
  if (!label) throw new Error("Give the device a name, such as the truck it stays in.");
  const now = input.now ?? new Date();
  const code = newEnrolmentCode();
  const rows = rowsOf(
    await tx.execute(sql`
      INSERT INTO mobile_devices
        (company_id, label, kind, status, enrolment_code_hash, enrolment_expires_at,
         created_by_id, created_by_name)
      VALUES
        (${input.companyId}, ${label}, 'shared', 'pending', ${hashSecret(code)},
         ${new Date(now.getTime() + ENROLMENT_TTL_MS).toISOString()}::timestamptz,
         ${input.actor.id ?? null}, ${input.actor.name ?? null})
      RETURNING *
    `),
  );
  return { device: deviceView(rows[0]), enrolmentCode: code };
}

/**
 * TENANT. A fresh code for a device that is pending, or whose code expired.
 * An active device must be revoked and registered again instead: re-enrolling
 * it would silently hand its identity to whichever phone redeems the code.
 */
export async function reissueEnrolmentCode(
  tx: Tx,
  input: { deviceId: string; now?: Date },
): Promise<{ device: DeviceView; enrolmentCode: string } | null> {
  const now = input.now ?? new Date();
  const code = newEnrolmentCode();
  const rows = rowsOf(
    await tx.execute(sql`
      UPDATE mobile_devices
         SET enrolment_code_hash = ${hashSecret(code)},
             enrolment_expires_at = ${new Date(now.getTime() + ENROLMENT_TTL_MS).toISOString()}::timestamptz
       WHERE id = ${input.deviceId} AND status = 'pending'
      RETURNING *
    `),
  );
  return rows.length ? { device: deviceView(rows[0]), enrolmentCode: code } : null;
}

/** TENANT. Every device in the company, newest first. */
export async function listDevices(tx: Tx): Promise<DeviceView[]> {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT d.*, u.name AS assigned_user_name,
             (SELECT count(*) FROM mobile_sessions s
               WHERE s.device_id = d.id AND s.revoked_at IS NULL
                 AND s.rotated_at IS NULL AND s.expires_at > now()) AS active_sessions
        FROM mobile_devices d
        LEFT JOIN users u ON u.id = d.assigned_user_id
       ORDER BY d.status = 'revoked', d.created_at DESC
    `),
  );
  return rows.map(deviceView);
}

/**
 * TENANT. Stops a phone: its secret and any unused code stop working, and
 * every session on it ends. Kept on file, with who did it and why.
 */
export async function revokeDevice(
  tx: Tx,
  input: { deviceId: string; reason: string; actor: Actor },
): Promise<boolean> {
  const rows = rowsOf(
    await tx.execute(sql`
      UPDATE mobile_devices
         SET status = 'revoked', secret_hash = NULL, enrolment_code_hash = NULL,
             revoked_at = now(), revoked_by_id = ${input.actor.id ?? null},
             revoked_by_name = ${input.actor.name ?? null},
             revoke_reason = ${String(input.reason ?? "").trim()}
       WHERE id = ${input.deviceId} AND status <> 'revoked'
      RETURNING id
    `),
  );
  if (!rows.length) return false;
  await tx.execute(sql`
    UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = 'device revoked'
     WHERE device_id = ${input.deviceId} AND revoked_at IS NULL
  `);
  return true;
}

// ── enrolment (CREDENTIAL: enrolment) ────────────────────────────────────────

export interface EnrolmentTarget {
  id: string;
  companyId: string;
  label: string;
  status: string;
  expiresAt: Date | null;
}

/** CREDENTIAL. The device this code belongs to, whatever its state. */
export async function findDeviceByEnrolmentCode(tx: Tx, codeHash: string): Promise<EnrolmentTarget | null> {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT id, company_id, label, status, enrolment_expires_at
        FROM mobile_devices WHERE enrolment_code_hash = ${codeHash}
    `),
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    label: String(r.label),
    status: String(r.status),
    expiresAt: r.enrolment_expires_at ? new Date(r.enrolment_expires_at as string) : null,
  };
}

/**
 * TENANT (after `enter`). Swaps the code for a device secret. The code is
 * cleared in the same statement, so it can be redeemed once. Returns the
 * secret, which the phone must keep: it is not stored and cannot be shown again.
 */
export async function completeEnrolment(
  tx: Tx,
  input: { deviceId: string; platform: string; model: string; appVersion: string },
): Promise<string | null> {
  const secret = newDeviceSecret();
  const rows = rowsOf(
    await tx.execute(sql`
      UPDATE mobile_devices
         SET status = 'active', secret_hash = ${hashSecret(secret)},
             enrolment_code_hash = NULL, enrolment_expires_at = NULL,
             platform = ${input.platform}, model = ${input.model}, app_version = ${input.appVersion},
             enrolled_at = now(), last_seen_at = now()
       WHERE id = ${input.deviceId} AND status = 'pending'
      RETURNING id
    `),
  );
  return rows.length ? secret : null;
}

// ── a registered phone (CREDENTIAL: device) ──────────────────────────────────

export interface DeviceIdentity {
  id: string;
  companyId: string;
  companyName: string;
  label: string;
  kind: "shared" | "personal";
  status: string;
  assignedUserId: string | null;
}

/** CREDENTIAL. The phone presenting this secret, or null. */
export async function findDeviceBySecret(tx: Tx, secretHash: string): Promise<Omit<DeviceIdentity, "companyName"> | null> {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT id, company_id, label, kind, status, assigned_user_id
        FROM mobile_devices WHERE secret_hash = ${secretHash}
    `),
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: String(r.id),
    companyId: String(r.company_id),
    label: String(r.label),
    kind: r.kind as DeviceIdentity["kind"],
    status: String(r.status),
    assignedUserId: (r.assigned_user_id as string) ?? null,
  };
}

/** TENANT. The company's display name and whether it may be used at all. */
export async function companyForMobile(tx: Tx, companyId: string): Promise<{ id: string; name: string; isActive: boolean } | null> {
  const rows = rowsOf(await tx.execute(sql`SELECT id, name, is_active FROM companies WHERE id = ${companyId}`));
  if (!rows.length) return null;
  return { id: String(rows[0].id), name: String(rows[0].name), isActive: Boolean(rows[0].is_active) };
}

/** TENANT. Records that the phone was seen, and what it is running. */
export async function touchDevice(
  tx: Tx,
  input: { deviceId: string; platform?: string; model?: string; appVersion?: string },
): Promise<void> {
  await tx.execute(sql`
    UPDATE mobile_devices
       SET last_seen_at = now(),
           platform = COALESCE(NULLIF(${input.platform ?? ""}, ''), platform),
           model = COALESCE(NULLIF(${input.model ?? ""}, ''), model),
           app_version = COALESCE(NULLIF(${input.appVersion ?? ""}, ''), app_version)
     WHERE id = ${input.deviceId}
  `);
}

/**
 * TENANT. A personal phone for someone signing in with a password. Reuses the
 * phone's existing record when it sends back a secret that is theirs, in this
 * company, and still active; otherwise registers a new one. Returns the secret
 * only when it is new.
 */
export async function ensurePersonalDevice(
  tx: Tx,
  input: {
    companyId: string;
    userId: string;
    userName: string;
    existingSecret?: string | null;
    platform: string;
    model: string;
    appVersion: string;
  },
): Promise<{ deviceId: string; deviceSecret: string | null }> {
  if (input.existingSecret) {
    const rows = rowsOf(
      await tx.execute(sql`
        SELECT id FROM mobile_devices
         WHERE secret_hash = ${hashSecret(input.existingSecret)}
           AND kind = 'personal' AND status = 'active' AND assigned_user_id = ${input.userId}
      `),
    );
    if (rows.length) {
      const deviceId = String(rows[0].id);
      await touchDevice(tx, { deviceId, ...input });
      return { deviceId, deviceSecret: null };
    }
  }
  const secret = newDeviceSecret();
  const label = `${input.userName}'s ${input.model || input.platform || "phone"}`.slice(0, 120);
  const rows = rowsOf(
    await tx.execute(sql`
      INSERT INTO mobile_devices
        (company_id, label, kind, assigned_user_id, status, secret_hash,
         platform, model, app_version, enrolled_at, last_seen_at, created_by_id, created_by_name)
      VALUES
        (${input.companyId}, ${label}, 'personal', ${input.userId}, 'active', ${hashSecret(secret)},
         ${input.platform}, ${input.model}, ${input.appVersion}, now(), now(),
         ${input.userId}, ${input.userName})
      RETURNING id
    `),
  );
  return { deviceId: String(rows[0].id), deviceSecret: secret };
}

// ── people who may sign in (TENANT) ──────────────────────────────────────────

export interface MobileUser {
  id: string;
  name: string;
  status: string;
  tokenVersion: number;
}

/**
 * TENANT. The user, if they hold an ACTIVE grant in this company. A user
 * whose access to the company was suspended is not found, which is what every
 * caller wants.
 */
export async function findCompanyMember(tx: Tx, userId: string): Promise<MobileUser | null> {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT u.id, u.name, u.status, u.token_version
        FROM users u
        JOIN user_company_access a
          ON a.user_id = u.id AND a.status = 'active'
         AND a.company_id = NULLIF(current_setting('app.company_id', true), '')::uuid
       WHERE u.id = ${userId}
    `),
  );
  if (!rows.length) return null;
  const r = rows[0];
  return { id: String(r.id), name: String(r.name), status: String(r.status), tokenVersion: Number(r.token_version ?? 0) };
}

/** TENANT. Who can sign in on a shared phone: active members with a PIN. */
export async function listPinUsers(tx: Tx): Promise<Array<{ id: string; name: string }>> {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT u.id, u.name
        FROM mobile_pins p
        JOIN users u ON u.id = p.user_id AND u.status = 'active'
        JOIN user_company_access a
          ON a.user_id = u.id AND a.company_id = p.company_id AND a.status = 'active'
       ORDER BY lower(u.name)
    `),
  );
  return rows.map((r) => ({ id: String(r.id), name: String(r.name) }));
}

// ── PINs (TENANT) ────────────────────────────────────────────────────────────

/**
 * TENANT. Sets or replaces a person's PIN in this company, clears any lock,
 * and ends their PIN sessions so the old PIN's sessions do not outlive it.
 */
export async function setPin(
  tx: Tx,
  input: { companyId: string; userId: string; pin: string; actor: Actor },
): Promise<void> {
  if (!isValidPin(input.pin)) throw new Error("A PIN is 4 to 6 digits.");
  const member = await findCompanyMember(tx, input.userId);
  if (!member || member.status !== "active") {
    throw new Error("That person does not have active access to this company.");
  }
  const pinHash = await bcrypt.hash(input.pin, 10);
  await tx.execute(sql`
    INSERT INTO mobile_pins (company_id, user_id, pin_hash, set_by_id, set_by_name)
    VALUES (${input.companyId}, ${input.userId}, ${pinHash}, ${input.actor.id ?? null}, ${input.actor.name ?? null})
    ON CONFLICT (company_id, user_id) DO UPDATE
       SET pin_hash = EXCLUDED.pin_hash, failed_attempts = 0, locked_until = NULL,
           set_by_id = EXCLUDED.set_by_id, set_by_name = EXCLUDED.set_by_name, updated_at = now()
  `);
  await revokeUserSessions(tx, { userId: input.userId, method: "pin", reason: "PIN changed" });
}

/** TENANT. Removes a PIN: the person can no longer sign in on shared phones. */
export async function clearPin(tx: Tx, userId: string): Promise<boolean> {
  const rows = rowsOf(await tx.execute(sql`DELETE FROM mobile_pins WHERE user_id = ${userId} RETURNING user_id`));
  await revokeUserSessions(tx, { userId, method: "pin", reason: "PIN removed" });
  return rows.length > 0;
}

/** TENANT. Who has a PIN, and whether it is locked. */
export async function listPins(tx: Tx) {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT p.user_id, u.name, p.failed_attempts, p.locked_until, p.set_by_name, p.updated_at
        FROM mobile_pins p JOIN users u ON u.id = p.user_id
       ORDER BY lower(u.name)
    `),
  );
  return rows.map((r) => ({
    userId: String(r.user_id),
    name: String(r.name),
    failedAttempts: Number(r.failed_attempts),
    lockedUntil: iso(r.locked_until),
    setByName: (r.set_by_name as string) ?? null,
    updatedAt: iso(r.updated_at),
  }));
}

export type PinCheck =
  | { ok: true }
  | { ok: false; reason: "no_pin" }
  | { ok: false; reason: "locked"; until: Date }
  | { ok: false; reason: "wrong"; attemptsLeft: number; lockedUntil: Date | null };

/**
 * TENANT. Checks a PIN and keeps the failure count. The count and the lock are
 * WRITTEN even though the sign-in fails, so the caller must commit the
 * transaction rather than throw out of it.
 *
 * The row is locked for the check, so two guesses at once cannot both read
 * "4 failures" and both get a fifth try.
 */
export async function checkPin(
  tx: Tx,
  input: { userId: string; pin: string; now?: Date },
): Promise<PinCheck> {
  const now = input.now ?? new Date();
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT pin_hash, failed_attempts, locked_until FROM mobile_pins
       WHERE user_id = ${input.userId} FOR UPDATE
    `),
  );
  if (!rows.length) return { ok: false, reason: "no_pin" };
  const r = rows[0];
  const lockedUntil = r.locked_until ? new Date(r.locked_until as string) : null;
  if (lockedUntil && lockedUntil > now) return { ok: false, reason: "locked", until: lockedUntil };

  // A lock that has run out starts the count again.
  const priorFailures = lockedUntil ? 0 : Number(r.failed_attempts ?? 0);
  const match = isValidPin(input.pin) && (await bcrypt.compare(input.pin, String(r.pin_hash)));
  if (match) {
    if (priorFailures > 0 || lockedUntil) {
      await tx.execute(sql`
        UPDATE mobile_pins SET failed_attempts = 0, locked_until = NULL WHERE user_id = ${input.userId}
      `);
    }
    return { ok: true };
  }

  const failures = priorFailures + 1;
  const lock = failures >= PIN_MAX_ATTEMPTS ? new Date(now.getTime() + PIN_LOCK_MS) : null;
  await tx.execute(sql`
    UPDATE mobile_pins
       SET failed_attempts = ${lock ? 0 : failures},
           locked_until = ${lock ? lock.toISOString() : null}::timestamptz
     WHERE user_id = ${input.userId}
  `);
  return { ok: false, reason: "wrong", attemptsLeft: lock ? 0 : PIN_MAX_ATTEMPTS - failures, lockedUntil: lock };
}

// ── sessions ─────────────────────────────────────────────────────────────────

export interface IssuedSession {
  sessionId: string;
  familyId: string;
  refreshToken: string;
  refreshExpiresAt: Date;
}

/** TENANT. Starts a session (a new family) or continues one (`familyId`). */
export async function createSession(
  tx: Tx,
  input: {
    companyId: string;
    userId: string;
    deviceId: string;
    method: "password" | "pin";
    tokenVersion: number;
    familyId?: string;
    expiresAt?: Date;
    now?: Date;
  },
): Promise<IssuedSession> {
  const now = input.now ?? new Date();
  const ttl = input.method === "pin" ? REFRESH_TTL_PIN_MS : REFRESH_TTL_PASSWORD_MS;
  const expiresAt = input.expiresAt ?? new Date(now.getTime() + ttl);
  const familyId = input.familyId ?? randomUUID();
  const refreshToken = newRefreshToken();
  const rows = rowsOf(
    await tx.execute(sql`
      INSERT INTO mobile_sessions
        (company_id, user_id, device_id, family_id, refresh_hash, token_version, method, created_at, expires_at)
      VALUES
        (${input.companyId}, ${input.userId}, ${input.deviceId}, ${familyId}, ${hashSecret(refreshToken)},
         ${input.tokenVersion}, ${input.method}, ${now.toISOString()}::timestamptz, ${expiresAt.toISOString()}::timestamptz)
      RETURNING id
    `),
  );
  return { sessionId: String(rows[0].id), familyId, refreshToken, refreshExpiresAt: expiresAt };
}

/** CREDENTIAL. The session a refresh token belongs to: just enough to enter. */
export async function findSessionByRefreshToken(
  tx: Tx,
  refreshHash: string,
): Promise<{ id: string; companyId: string; userId: string } | null> {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT id, company_id, user_id FROM mobile_sessions WHERE refresh_hash = ${refreshHash}
    `),
  );
  if (!rows.length) return null;
  return { id: String(rows[0].id), companyId: String(rows[0].company_id), userId: String(rows[0].user_id) };
}

export interface LiveSession {
  id: string;
  userId: string;
  userName: string;
  deviceId: string;
  familyId: string;
  method: "password" | "pin";
  expiresAt: Date;
}

/** Why a session can no longer be used. The mobile app shows a message for each. */
export type SessionEndReason =
  | "not_found"
  | "revoked"
  | "expired"
  | "device_revoked"
  | "user_inactive"
  | "no_access"
  | "credentials_changed";

export type SessionState = { live: true; session: LiveSession } | { live: false; reason: SessionEndReason };

/**
 * TENANT. Is this session still good? Every request with an access token asks
 * this, so that revoking a phone, suspending a person's access to the company,
 * deactivating them, or bumping their token version (a password change, a
 * role change) takes effect on the next call rather than when the 15-minute
 * token runs out. One indexed query.
 */
export async function sessionState(tx: Tx, sessionId: string, now: Date = new Date()): Promise<SessionState> {
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT s.id, s.user_id, s.device_id, s.family_id, s.method, s.expires_at, s.revoked_at,
             s.token_version AS session_version,
             d.status AS device_status,
             u.name AS user_name, u.status AS user_status, u.token_version AS user_version,
             a.status AS grant_status
        FROM mobile_sessions s
        JOIN mobile_devices d ON d.id = s.device_id
        LEFT JOIN users u ON u.id = s.user_id
        LEFT JOIN user_company_access a ON a.user_id = s.user_id AND a.company_id = s.company_id
       WHERE s.id = ${sessionId}
    `),
  );
  if (!rows.length) return { live: false, reason: "not_found" };
  const r = rows[0];
  // The phone first: revoking it also revokes its sessions, and "the phone was
  // removed" is the more useful thing for the app to tell the driver.
  if (r.device_status !== "active") return { live: false, reason: "device_revoked" };
  if (r.revoked_at) return { live: false, reason: "revoked" };
  if (new Date(r.expires_at as string) <= now) return { live: false, reason: "expired" };
  if (r.grant_status !== "active" || r.user_name == null) return { live: false, reason: "no_access" };
  if (r.user_status !== "active") return { live: false, reason: "user_inactive" };
  if (Number(r.session_version) !== Number(r.user_version)) return { live: false, reason: "credentials_changed" };
  return {
    live: true,
    session: {
      id: String(r.id),
      userId: String(r.user_id),
      userName: String(r.user_name),
      deviceId: String(r.device_id),
      familyId: String(r.family_id),
      method: r.method as LiveSession["method"],
      expiresAt: new Date(r.expires_at as string),
    },
  };
}

export type RotateResult =
  | { ok: true; session: LiveSession; issued: IssuedSession }
  | { ok: false; reason: SessionEndReason | "reused" };

/**
 * TENANT (after `enter`). Exchanges a refresh token for a new one.
 *
 * ROTATION WITH REUSE DETECTION. Each token works once. If a token that has
 * already been exchanged comes back, someone else may hold a copy, so the
 * whole family is revoked and the phone must sign in again.
 *
 * EXCEPT FOR A RETRY. On a weak network the phone sends a refresh, the server
 * rotates, and the response never arrives. The phone then tries again with
 * the token it still has. Within REFRESH_RETRY_GRACE_MS, and only while the
 * successor issued the first time has never itself been used, that is treated
 * as the retry it almost certainly is: the unused successor is revoked and a
 * new one issued. Outside those conditions it is reuse.
 *
 * The row is locked for the decision, so two refreshes racing with the same
 * token cannot both succeed.
 */
export async function rotateRefreshToken(
  tx: Tx,
  input: { sessionId: string; now?: Date },
): Promise<RotateResult> {
  const now = input.now ?? new Date();
  const rows = rowsOf(
    await tx.execute(sql`
      SELECT s.*, nxt.rotated_at AS successor_rotated_at, nxt.revoked_at AS successor_revoked_at
        FROM mobile_sessions s
        LEFT JOIN mobile_sessions nxt ON nxt.id = s.replaced_by_id
       WHERE s.id = ${input.sessionId}
       FOR UPDATE OF s
    `),
  );
  if (!rows.length) return { ok: false, reason: "not_found" };
  const s = rows[0];
  if (s.revoked_at) return { ok: false, reason: "revoked" };

  if (s.rotated_at) {
    const rotatedAt = new Date(s.rotated_at as string);
    const isRetry =
      now.getTime() - rotatedAt.getTime() <= REFRESH_RETRY_GRACE_MS &&
      s.replaced_by_id != null &&
      s.successor_rotated_at == null &&
      s.successor_revoked_at == null;
    if (!isRetry) {
      await revokeFamily(tx, { familyId: String(s.family_id), reason: "refresh token reused" });
      return { ok: false, reason: "reused" };
    }
    await tx.execute(sql`
      UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = 'superseded by a retried refresh'
       WHERE id = ${s.replaced_by_id as string}
    `);
  }

  const state = await sessionState(tx, String(s.id), now);
  if (notLive(state)) {
    if (state.reason !== "revoked") {
      await tx.execute(sql`
        UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = ${state.reason}
         WHERE id = ${String(s.id)} AND revoked_at IS NULL
      `);
    }
    return { ok: false, reason: state.reason };
  }

  // A PIN session ends with the shift it started in; a password session slides.
  const issued = await createSession(tx, {
    companyId: String(s.company_id),
    userId: String(s.user_id),
    deviceId: String(s.device_id),
    method: s.method as "password" | "pin",
    tokenVersion: Number(s.token_version),
    familyId: String(s.family_id),
    expiresAt: s.method === "pin" ? new Date(s.expires_at as string) : undefined,
    now,
  });
  await tx.execute(sql`
    UPDATE mobile_sessions
       SET rotated_at = COALESCE(rotated_at, ${now.toISOString()}::timestamptz),
           replaced_by_id = ${issued.sessionId}
     WHERE id = ${String(s.id)}
  `);
  return { ok: true, session: { ...state.session, id: issued.sessionId }, issued };
}

/** TENANT. Ends one session and everything rotated from it. */
export async function revokeFamily(tx: Tx, input: { familyId: string; reason: string }): Promise<void> {
  await tx.execute(sql`
    UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = ${input.reason}
     WHERE family_id = ${input.familyId} AND revoked_at IS NULL
  `);
}

/** TENANT. Ends a person's sessions in this company, optionally one kind only. */
export async function revokeUserSessions(
  tx: Tx,
  input: { userId: string; method?: "password" | "pin"; reason: string },
): Promise<number> {
  const rows = rowsOf(
    await tx.execute(sql`
      UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = ${input.reason}
       WHERE user_id = ${input.userId} AND revoked_at IS NULL
         AND (${input.method ?? null}::text IS NULL OR method = ${input.method ?? null})
      RETURNING id
    `),
  );
  return rows.length;
}
