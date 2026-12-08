import { sql } from "drizzle-orm";
import { db, withTenant, withUserScope, type Tx } from "./client";
import { upsertUser } from "./repositories/users";
import {
  listAllowedCompanies,
  resolveActiveCompany,
  grantAccess,
  hasAnyGrant,
} from "./repositories/companyAccess";
import { grantAllTenants } from "./companyAccessAdmin";
import { getTenantContext } from "@/lib/utils/tenant-utils";
import { roleAllowed } from "@/lib/permissions";
import { userRoles } from "@/lib/utils";

const CANONICAL_ROLES = new Set<string>(userRoles as string[]);
import { accessDeniedError } from "@/lib/access-denied";
import { permittedBySavedRoles, gateKeysFor } from "./permissionGate";
import {
  provisionCompany,
  forgetCompanyMapping,
  listProvisionedTenants,
  privilegedDb,
} from "./provisioning";

/**
 * Bridge between the Mongo-era session and the Postgres tenant id.
 *
 * TRANSITIONAL. During the slice both stores are live: the session (and
 * next-auth JWT) still carries a Mongo ObjectId for companyId, while Postgres
 * keys everything on UUIDs allocated by the backfill. This resolves one to the
 * other through _migration_id_map.
 *
 * It disappears at cutover, when the session starts carrying the UUID directly.
 * Until then every Postgres-backed action goes through here, so there is
 * exactly one place that knows the two id spaces exist.
 *
 * A tenant that has no mapping is PROVISIONED rather than refused. Companies
 * created through onboarding get their Postgres side as part of being created;
 * a missing mapping means the tenant predates that, and the product's answer
 * to that has to be "it works", not an error message about a migration the
 * person reading it has never heard of.
 */

/**
 * Company ids are immutable once mapped, so an in-process cache is safe. It is
 * per-instance and rebuilt on cold start — no invalidation needed.
 *
 * INERT UNDER VITEST, and only there. A worker runs many test files in one
 * process, and every Postgres suite opens by TRUNCATEing `companies` — so a
 * mapping cached by one file names a company the next file has deleted, and
 * the cache answers before the query that would have noticed. Nothing in
 * production truncates companies, which is why it needs no invalidation there.
 *
 * A `set` that drops the write, rather than a reset hook in
 * `tests/setup.mjs`: importing this module from the shared setup pulls
 * NextAuth into every test file that has no reason to load it, and 494 of them
 * fail on the spot.
 *
 * None of this mattered until the join came out of `lookupCompanyUuid` — it
 * returned null for every id, so the cache was never written to at all.
 */
const companyUuidCache = process.env.VITEST
  ? {
      get: (_k: string) => undefined,
      set: (_k: string, _v: string) => undefined,
      delete: (_k: string) => undefined,
    }
  : new Map<string, string>();

/**
 * The tenant's uuid, or null — WITHOUT provisioning one.
 *
 * resolveCompanyUuid creates the tenant when there is no mapping, which is
 * right on the request path: a company that predates provisioning should just
 * work. It is wrong for a READ. Asking "what is my VAT rate" must not
 * manufacture a company, a chart of accounts and twelve fiscal periods as a
 * side effect — and a caller that asks about a tenant that is not there wants
 * to know that, not to be handed a brand-new empty one.
 */
export async function lookupCompanyUuid(
  mongoCompanyId: string | null | undefined,
): Promise<string | null> {
  if (!isUsableCompanyId(mongoCompanyId)) return null;

  const key = String(mongoCompanyId);
  const cached = companyUuidCache.get(key);
  if (cached) return cached;

  // NO JOIN TO `companies`, and that is the whole point.
  //
  // This ran on the application pool, which is `app_user` — a role with no
  // BYPASSRLS, by design (0023). `companies` carries two policies, one keyed on
  // `app.company_id` and one on `app.user_id`, and both settings are
  // transaction-local (`set_config(..., true)` in `withTenant`). This query is
  // not inside that transaction — it is what runs BEFORE one, to find out which
  // tenant to open — so neither setting exists and every row of `companies` is
  // invisible to it. The map row was always found; the join threw it away.
  //
  // So this returned null for EVERY Mongo id, and `getSettingsFor` reported
  // "This company has no ledger tenant yet" for companies that plainly exist.
  //
  // `_migration_id_map` has no RLS and is the authority for the mapping, so it
  // answers on its own. A row pointing at a deleted company now returns a uuid
  // whose `withTenant` read fails with a message about the company, which is a
  // truer error than a mapping that silently is not there.
  const rows = (await db.execute(sql`
    SELECT m.new_uuid AS id
      FROM _migration_id_map m
     WHERE m.collection = 'companies' AND m.old_object_id = ${key}
  `)) as unknown as Array<{ id: string }>;

  if (!rows.length) return null;
  companyUuidCache.set(key, rows[0].id);
  return rows[0].id;
}

/**
 * Does this company row exist?
 *
 * ON THE PRIVILEGED CONNECTION, AND NOT IN A TRANSACTION. Both halves are the
 * point, and each one is a bug this function has already been.
 *
 * `companies` carries FORCE ROW LEVEL SECURITY with `tenant_isolation` keyed on
 * `app.company_id` (0024), and the application pool connects as `app_user` —
 * `rolsuper false`, `rolbypassrls false`. So the bare `SELECT ... FROM
 * companies` both callers below used to run returned NOTHING, for a company
 * that plainly exists. The live-uuid short-circuit could never fire, and the
 * aliveness check after a map hit always read "gone": it forgot the mapping and
 * fell through to PROVISIONING on every resolve, which only looked correct
 * because `provisionCompany` is idempotent and handed back the company it was
 * about to declare missing — at the cost of an advisory lock, a chart of
 * accounts and a set of fiscal periods per request.
 *
 * Asking from inside the company's own scope answers it, and that was the first
 * fix. It is also wrong here, because a scope needs a TRANSACTION and a
 * transaction holds ACCESS SHARE on `companies` until it commits. Every
 * Postgres suite opens with `TRUNCATE companies CASCADE`, which wants ACCESS
 * EXCLUSIVE: one resolve overlapping one truncate is a lock cycle, and the
 * suite reported it as sixteen hook timeouts and three deadlocks.
 *
 * The privileged connection has neither problem — it is what platform.ts and
 * companyAdmin.ts already use to reach `companies` from outside a tenant, and a
 * single autocommit SELECT holds no lock anybody waits on.
 */
async function companyExists(companyId: string): Promise<boolean> {
  const rows = (await privilegedDb().execute(sql`
    SELECT 1 AS ok FROM companies WHERE id = ${companyId}::uuid
  `)) as unknown as Array<unknown>;
  return rows.length > 0;
}

export async function resolveCompanyUuid(
  mongoCompanyId: string | null | undefined,
  /** What the session knows about the tenant, for the provisioning fallback. */
  hint: { name?: string | null; code?: string | null } = {},
): Promise<string> {
  // NEVER INVENT A TENANT FROM A MISSING ID. A SuperAdmin's companyId is a UX
  // hint and can be absent (lib/utils/tenant-utils.js says so), so this was
  // reached with null, stringified to "null", and provisioned a company called
  // "Company null" with slug "null" — a real tenant row, in the tenant list,
  // created by opening a dashboard page.
  if (!isUsableCompanyId(mongoCompanyId)) {
    throw new Error(
      "No company selected. Choose a company before opening this page.",
    );
  }

  const key = String(mongoCompanyId);
  const cached = companyUuidCache.get(key);
  if (cached) return cached;

  /**
   * ALREADY A TENANT ID. Since the auth cutover the session carries the
   * Postgres uuid directly — users.home_company_id — not the Mongo id this
   * function was written to translate.
   *
   * Without this the uuid would miss _migration_id_map, fall through to the
   * provisioning branch below, and CREATE A SECOND COMPANY for a tenant that
   * already exists. Verified against `companies` rather than trusted on shape,
   * so a well-formed uuid naming no company is still refused.
   */
  const keyIsUuid = UUID_RE.test(key);
  if (keyIsUuid) {
    if (await companyExists(key)) {
      companyUuidCache.set(key, key);
      return key;
    }
    /*
     * A UUID THAT NAMES NO COMPANY MAY STILL NAME ONE THROUGH THE MAP, so this
     * falls through instead of throwing. A tenant born in Postgres has no Mongo
     * id: `provisionCompany` mints a uuid for the map key, and the admin
     * screens link on `sourceId ?? id` — so that minted uuid is a live
     * company's id in every sense except the column. Refusing it here told a
     * SuperAdmin that a company they were looking at no longer exists.
     *
     * The refusal itself still stands, below the map lookup: a uuid that
     * resolves neither way must never reach the provisioning branch, which
     * would create "Company <uuid>" for a typo in a URL.
     */
  }

  const rows = (await db.execute(sql`
    SELECT new_uuid FROM _migration_id_map
     WHERE collection = 'companies' AND old_object_id = ${key}
  `)) as unknown as Array<{ new_uuid: string }>;

  if (rows.length) {
    // A MAPPING IS NOT PROOF THE COMPANY IS THERE. The row can go while the
    // mapping stays — a restore, or the test suite truncating the database it
    // shares with the dev server, which is how this was found. Checking here
    // means every caller gets a uuid that resolves to something, instead of
    // each one discovering the hole differently.
    if (await companyExists(rows[0].new_uuid)) {
      companyUuidCache.set(key, rows[0].new_uuid);
      return rows[0].new_uuid;
    }

    companyUuidCache.delete(key);
    await forgetCompanyMapping(key);
  }

  if (keyIsUuid) {
    // Neither a company id nor a mapped source id. See the fall-through above:
    // a uuid is never provisioned from.
    throw new Error("That company no longer exists. Choose another.");
  }


  // Not provisioned. Every company created through onboarding is provisioned
  // as part of being created, so this is a tenant that predates that — and the
  // fix is to provision it, not to tell somebody in accounts payable to run a
  // script.
  //
  // Provisioning is idempotent and keyed on this id, so two concurrent
  // requests for the same unprovisioned tenant converge on one company rather
  // than racing to create two.
  //
  // This creates an EMPTY tenant: chart of accounts and fiscal periods, no
  // documents. Moving historical data is a separate, deliberate operation
  // (app/db/backfill), not something a page load should start.
  const provisioned = await provisionCompany({
    sourceCompanyId: key,
    name: hint.name ?? hint.code ?? `Company ${key.slice(-6)}`,
    slug: hint.code ?? key,
  });

  companyUuidCache.set(key, provisioned.companyId);
  return provisioned.companyId;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUsableCompanyId(value: unknown): value is string {
  const s = String(value ?? "").trim();
  return s !== "" && s !== "null" && s !== "undefined";
}

export interface ActionUser {
  id: string;
  name: string;
  role: string;
  /** Present from the session; used to seed the users table (0036). */
  email?: string | null;
}

/**
 * Which tenant this request acts as.
 *
 * AUTHORISATION IS A SET; OPERATING CONTEXT IS ONE OF IT. The grants say which
 * companies the user may enter (0033); the session says which one they are on.
 * RLS is scoped to that one, never to the set — `company_id = ANY(allowed)`
 * would make an ordinary list return several companies' ledgers together,
 * which is not a broader view of the books but a meaningless one.
 *
 * A SuperAdmin is not an exemption from this, only a user with more grants.
 * Nothing here needs a database role that bypasses row-level security.
 *
 * The grants are re-read every request rather than trusted from the token, so
 * revoking access or deactivating a company takes effect immediately instead
 * of at the next refresh.
 */
/**
 * The companies this user may enter, SEEDING THEM IF THIS IS THE FIRST LOOK.
 *
 * ── WHY THIS IS EXPORTED, AND WHY THAT MATTERS ─────────────────────────────
 *
 * The seeding used to live inside `resolveActingCompany`, which is only
 * reached through `withAuthorizedTenant` — the WRITE-and-read path. The
 * company switcher and the layout's chooser asked a different function,
 * `getSwitchableCompanies`, which called `listAllowedCompanies` directly and
 * did no seeding at all.
 *
 * So on a user's FIRST request after signing in, the two disagreed:
 *
 *   1. the layout asks for the grants, gets [] because nothing is seeded yet,
 *      concludes there is nothing to choose between, and renders the page;
 *   2. the page's first tenant read calls `withAuthorizedTenant`, which seeds
 *      three grants and then — holding three — refuses to pick one;
 *   3. the reader gets "Oops! Something went wrong".
 *
 * Then they reload. Now the grants exist, the layout sees three, and the
 * chooser appears. THAT is why the error came at login and went away on a
 * refresh or a company switch: not a flake, a read and a write racing to
 * decide the same thing, with only one of them able to create the rows.
 *
 * One function now, so the screen that asks "which company?" and the gate that
 * enforces the answer are looking at the same list. It writes on a read path,
 * which is unusual and deliberate: the write is idempotent, happens once per
 * user in their lifetime, and the alternative is the screen above.
 */
export async function listGrantedCompanies(
  user: ActionUser,
  sessionCompanyId: unknown,
  sessionCompanyCode: unknown,
) {
  const { allowed: granted, seeded } = await withUserScope(
    user.id,
    async (tx) => ({
      allowed: await listAllowedCompanies(tx, user.id),
      // Any row, not any ACTIVE row: a user whose access was revoked must not
      // be re-granted by the next request, and "no active grants" cannot tell
      // that apart from "never granted anything".
      seeded: await hasAnyGrant(tx, user.id),
    }),
  );

  // NOTHING GRANTED YET. Every user predates this table, so the grants are
  // seeded from what the system already believed — lazily, so nobody is locked
  // out by a script that has not been run, and idempotently, so it converges
  // whether it runs once or on every request.
  if (granted.length || seeded) return granted;
  return seedGrants(user, sessionCompanyId, sessionCompanyCode);
}

async function resolveActingCompany(
  user: ActionUser,
  sessionCompanyId: unknown,
  sessionCompanyCode: unknown,
  activeCompanyId: unknown,
): Promise<{ companyUuid: string; role: string }> {
  const allowed = await listGrantedCompanies(
    user,
    sessionCompanyId,
    sessionCompanyCode,
  );

  const requested = isUsableCompanyId(activeCompanyId)
    ? String(activeCompanyId)
    : null;
  let active = resolveActiveCompany(allowed, requested);

  /**
   * PLATFORM STAFF HOLD STANDING ACCESS, AND IT IS STILL A ROW.
   *
   * Of the two ways ERPs let platform staff in — standing (NetSuite's
   * Administrator, a Dynamics sysadmin, who simply hold every company in the
   * deployment) and granted-per-company (Xero, QuickBooks, SAP's separation of
   * duties, where each one is handed over and audited) — this is the first,
   * written down as the second. A SuperAdmin ends up holding every tenant, but
   * by a dated, named, revocable row that shows on that company's access list,
   * not by a role check scattered through the code. That is what answers "who
   * could read these books in March".
   *
   * Topped up HERE, on the path where they would otherwise be refused, so an
   * ordinary request pays nothing for it. It is reached by a SuperAdmin who
   * predates a company, or a company that predates them — neither of which
   * should mean the only people who can repair a tenant cannot open it.
   *
   * Standing means standing: revoking a SuperAdmin is undone the next time
   * they are refused. Take the SuperAdmin role away instead — that is the
   * control, and the access card says so.
   */
  if (!active && user.role === "SuperAdmin") {
    await grantAllTenants({ id: user.id, name: user.name });
    const toppedUp = await withUserScope(user.id, (tx) =>
      listAllowedCompanies(tx, user.id),
    );
    active = resolveActiveCompany(toppedUp, requested);
    if (active) return { companyUuid: active.id, role: active.role ?? user.role };
    allowed.splice(0, allowed.length, ...toppedUp);
  }

  if (active) return { companyUuid: active.id, role: active.role ?? user.role };

  if (requested) {
    throw new Error("You do not have access to that company. Choose another.");
  }

  const usable = allowed.filter((c) => c.isActive);
  throw new Error(
    usable.length === 0
      ? allowed.length === 0
        ? "You do not have access to any company. Contact your administrator."
        : "This company is not active. Contact your administrator."
      : `No company selected. You have access to ${usable.length}. Choose one before opening this page.`,
  );
}

/**
 * Derives grants from what the system believed before this table existed.
 *
 * A SuperAdmin manages every company, so they get one grant each — written
 * down rather than implied by a role check scattered through the code, which
 * is what answers "who could see this company in March". Anyone else gets
 * their home company.
 */
async function seedGrants(
  user: ActionUser,
  sessionCompanyId: unknown,
  sessionCompanyCode: unknown,
) {
  const reread = () =>
    withUserScope(user.id, (tx) => listAllowedCompanies(tx, user.id));

  /**
   * The login itself, recorded the first time we seed for this person (0036).
   *
   * Here rather than on every request: an upsert per request is a write per
   * request for a row that changes when an admin edits it, which is rare.
   * Every user predates the table, so they arrive one at a time as each is
   * first seen — the same laziness the grants use, for the same reason.
   *
   * A failure does not stop the request. Nothing reads `users` on this path
   * yet; the grants are what the gate obeys, and refusing somebody entry
   * because their identity row could not be written would be a new way to
   * lock people out of working books.
   */
  const recordUser = async (homeCompanyId: string | null) => {
    try {
      await withUserScope(user.id, (tx) =>
        upsertUser(tx, {
          id: user.id,
          name: user.name,
          email: user.email ?? null,
          role: user.role,
          homeCompanyId,
        }),
      );
    } catch (err) {
      console.error("Could not record user in Postgres:", err);
    }
  };

  if (user.role === "SuperAdmin") {
    const tenants = await listProvisionedTenants();
    if (tenants.length) {
      await withUserScope(user.id, async (tx) => {
        for (const t of tenants) {
          await grantAccess(tx, {
            userId: user.id,
            companyId: t.id,
            grantedVia: "superadmin",
            grantedByName: "System",
          });
        }
      });
      // Platform staff belong to no company, so no home company.
      await recordUser(null);
      return reread();
    }
  }

  if (!isUsableCompanyId(sessionCompanyId)) {
    throw new Error(
      user.role === "SuperAdmin"
        ? "No company has been set up yet. Create one under Admin → Companies."
        : "No company selected. Choose a company before opening this page.",
    );
  }

  const companyUuid = await resolveCompanyUuid(sessionCompanyId, {
    code: sessionCompanyCode as string | null,
  });
  await withUserScope(user.id, (tx) =>
    grantAccess(tx, {
      userId: user.id,
      companyId: companyUuid,
      grantedVia: "primary",
      grantedByName: "System",
    }),
  );
  await recordUser(companyUuid);
  return reread();
}

/**
 * Resolves the caller, checks the role allow-list, and runs `fn` inside an
 * RLS-scoped transaction.
 *
 * This is the seam described in docs/POSTGRES-MIGRATION-PLAN.md §4.1: auth and
 * permissions are decided here, SQL happens below in the repositories, and
 * neither layer does the other's job.
 */
export async function withAuthorizedTenant<T>(
  allowedRoles: string[],
  fn: (tx: Tx, ctx: { user: ActionUser; companyId: string }) => Promise<T>,
): Promise<T> {
  const { user, companyId, companyCode, activeCompanyId } =
    await getTenantContext();

  if (!user) throw new Error("Not authenticated");
  // roleAllowed, not allowList.includes: it grants SuperAdmin without every
  // call site having to remember to list them, which is the whole point of
  // the helper — and under the standing-access model a SuperAdmin who has
  // entered a company acts with full authority INSIDE it, on that company's
  // rows only. The gate runs again below against the role for the ACTIVE
  // company, which is the one that decides what this request may do.
  //
  // The answer is not final here: a role whose permissions were edited on the
  // Roles & Permissions page is judged by what was saved (see below), and that
  // can grant as well as take away. So a refusal by the code defaults waits
  // until the saved set has been read. A list that is no catalog permission
  // cannot be edited there, so it is still refused straight away.
  if (
    allowedRoles.length &&
    !roleAllowed(user.role, allowedRoles) &&
    !gateKeysFor(allowedRoles).length
  ) {
    throw accessDeniedError();
  }

  // The session carries a company CODE, not a name. It is the best label
  // available here, and provisioning only needs one to put on the row.
  const acting = await resolveActingCompany(
    user as ActionUser,
    companyId,
    companyCode,
    activeCompanyId,
  );

  // The role for the ACTIVE company. Null on the grant means the global role,
  // which is what every grant carried over from the single-company model says.
  const actingUser = { ...(user as ActionUser), role: acting.role };

  // Office-only access (app/db/networkAccess.ts): from outside the office
  // without a remote-access token, nothing is read or written. Loaded lazily,
  // and a no-op outside a request (cron jobs, scripts, tests).
  {
    const { judgeCurrentRequest, AwayFromOfficeError } = await import("./networkAccess");
    const verdict = await judgeCurrentRequest(String(actingUser.id), acting.companyUuid);
    if (!verdict.allowed) throw new AwayFromOfficeError();
  }

  return withTenant(
    acting.companyUuid,
    async (tx) => {
      /*
       * A CUSTOM ROLE ACTS AS ITS BASE. The grant names the role the person
       * was given here — "Technical Manager", "Managing Director" — and every
       * gate in the code lists the built-in roles, so the name has to be
       * resolved to the role it acts as (custom_roles.base_role) before any
       * check. Without this, someone given a custom role was refused by every
       * code-default gate. The assigned name stays on `assignedRole`, and the
       * saved-permissions check below still looks it up itself.
       */
      if (actingUser.role && !CANONICAL_ROLES.has(actingUser.role)) {
        const [cr] = (await tx.execute(sql`
          SELECT base_role FROM custom_roles WHERE lower(name) = lower(${actingUser.role}) LIMIT 1
        `)) as unknown as Array<{ base_role: string }>;
        if (cr?.base_role) {
          (actingUser as ActionUser & { assignedRole?: string }).assignedRole = actingUser.role;
          actingUser.role = cr.base_role;
        }
      }
      const codeAllows =
        !allowedRoles.length || roleAllowed(actingUser.role, allowedRoles);

      // What the company saved on the Roles & Permissions page decides first;
      // a role nobody edited falls back to the code defaults.
      if (allowedRoles.length) {
        const saved = await permittedBySavedRoles(
          tx,
          String(actingUser.id),
          acting.companyUuid,
          actingUser.role,
          allowedRoles,
        );
        if (!(saved ?? codeAllows)) throw accessDeniedError();
      }
      return fn(tx, { user: actingUser, companyId: acting.companyUuid });
    },
    actingUser.id,
  );
}

/**
 * Is this the ordinary "nobody has picked a company yet" state?
 *
 * NOT AN ERROR, WHEREVER IT IS ASKED. Row-level security scopes every read to
 * one company, and `resolveActingCompany` refuses to choose on the user's
 * behalf when they hold several — so a multi-company user, and every
 * SuperAdmin, sits in this state until they choose. The dashboard layout asks
 * the question; everything rendered alongside the chooser has to survive it
 * quietly.
 *
 * A predicate rather than an error class because the throws it recognises come
 * from three places in this file and are matched by string in seven action
 * modules already. Those seven match in order to SURFACE the message to the
 * person — which is right, and the opposite of what this is for. This is for
 * the callers whose correct response is to render nothing and log nothing: a
 * stack trace on every render, describing normal behaviour, is how a real
 * failure gets missed.
 */
export function isNoActiveCompany(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return (
    message.includes("No company selected") ||
    message.includes("No company has been set up") ||
    message.includes("do not have access to any company") ||
    message.includes("do not have access to that company") ||
    message.includes("This company is not active")
  );
}

/** Roles permitted to touch the ledger — mirrors the Mongo action layer. */
export const FINANCE_ROLES = [
  "SuperAdmin",
  "Admin",
  "CFO",
  "Finance Manager",
  "Accountant",
];
