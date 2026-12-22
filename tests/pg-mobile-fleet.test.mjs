/**
 * The fleet records QaliFleet phones share, against a real database as the
 * non-bypass role: the sync and events routes, end to end with a real phone
 * session. Migration 20261222T121500_phones_keep_the_fleet_records.
 * Skipped unless DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import postgres from "postgres";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";

const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DIRECT_DATABASE_URL || DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/utils/tenant-utils", () => ({ getTenantContext: vi.fn() }));

process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-auth-secret-for-mobile";

const { withTenant } = await import("@/app/db/client");
const repo = await import("@/app/db/repositories/mobileAuth");
const fleet = await import("@/app/db/repositories/mobileFleet");
const auth = await import("@/app/db/mobileAuth");
const sync = await import("@/app/api/mobile/v1/fleet/sync/route");
const events = await import("@/app/api/mobile/v1/fleet/events/route");

suite("fleet records on phones", () => {
  let admin;
  let coA;
  let coB;
  const U = {};
  const ACTOR = { id: null, name: "Fleet Office" };
  const PHONE = { platform: "android", model: "Samsung A15", appVersion: "1.0.0+1" };

  beforeAll(() => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (admin) await admin.end();
  });

  beforeEach(async () => {
    await admin`TRUNCATE companies, users CASCADE`;
    coA = randomUUID();
    coB = randomUUID();
    await admin`
      INSERT INTO companies (id, name, slug) VALUES
        (${coA}, 'Qalibrated Haulage', ${"a-" + coA.slice(0, 8)}),
        (${coB}, 'Elsewhere Ltd',      ${"b-" + coB.slice(0, 8)})
    `;
    for (const [key, name, co, role] of [
      ["driver", "John Banda", coA, null],
      ["md", "Grace Wanjiru", coA, "Managing Director"],
      ["accounts", "Ann Otieno", coA, "Accountant"],
      ["other", "Kwame Mensah", coB, null],
    ]) {
      U[key] = `u-${key}-${randomUUID().slice(0, 8)}`;
      await admin`
        INSERT INTO users (id, name, email, role, home_company_id, password_hash)
        VALUES (${U[key]}, ${name}, ${U[key] + "@example.test"}, ${role ?? "Employee"}, ${co},
                ${await bcrypt.hash("correct horse", 4)})
      `;
      await admin`
        INSERT INTO user_company_access (user_id, company_id, role, status)
        VALUES (${U[key]}, ${co}, ${role}, 'active')
      `;
    }
  });

  /** A PIN session on a shared phone in `company`. */
  async function signIn(userId, company = coA) {
    const { enrolmentCode } = await withTenant(company, (tx) =>
      repo.createSharedDevice(tx, { companyId: company, label: "Cab phone", actor: ACTOR }),
    );
    const enrolled = await auth.enrolDevice({ code: enrolmentCode, ...PHONE });
    await withTenant(company, (tx) => repo.setPin(tx, { companyId: company, userId, pin: "4821", actor: ACTOR }));
    const s = await auth.signInWithPin(enrolled.data.deviceSecret, { userId, pin: "4821", appVersion: "" });
    expect(s.ok).toBe(true);
    return { token: s.data.accessToken, deviceId: enrolled.data.device.id, role: s.data.user.role };
  }

  const get = (token, query = "") =>
    sync.GET(
      new Request(`https://example.test/api/mobile/v1/fleet/sync${query}`, {
        headers: { authorization: `Bearer ${token}` },
      }),
    );
  const post = (token, body) =>
    events.POST(
      new Request("https://example.test/api/mobile/v1/fleet/events", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  const event = (kind, payload, occurredAt = new Date().toISOString()) => ({
    id: randomUUID(),
    kind,
    occurredAt,
    payload,
  });
  const trip = () =>
    event("entry", { type: "trip", vehicle: "T-01", data: { from: "Quarry", to: "Site A", amount: 15000 } });

  it("gives a phone the company's setup, and only when its version is new", async () => {
    await withTenant(coA, (tx) => fleet.putFleetSetup(tx, coA, { trucks: [{ id: "T-01" }] }, ACTOR));
    const { token } = await signIn(U.driver);

    const first = await (await get(token)).json();
    expect(first.success).toBe(true);
    expect(first.data.setup).toEqual({ version: 1, data: { trucks: [{ id: "T-01" }] } });
    expect(first.data.me).toMatchObject({ name: "John Banda", approveRenewals: false, confirmCash: false });

    const again = await (await get(token, "?setup=1")).json();
    expect(again.data.setup).toEqual({ version: 1, data: null });

    await withTenant(coA, (tx) => fleet.putFleetSetup(tx, coA, { trucks: [] }, ACTOR));
    const changed = await (await get(token, "?setup=1")).json();
    expect(changed.data.setup).toEqual({ version: 2, data: { trucks: [] } });
  });

  it("stores a driver's events once, as the signed-in person, and returns them in order", async () => {
    const { token, deviceId } = await signIn(U.driver);
    const a = trip();
    const b = event("drive_start", {});
    const sent = await (await post(token, { events: [a, b] })).json();
    expect(sent.data).toEqual({ accepted: [a.id, b.id], refused: [] });

    // A resend after a dropped connection is harmless.
    const resent = await (await post(token, { events: [a] })).json();
    expect(resent.data.accepted).toEqual([a.id]);

    const rows = await admin`SELECT id, user_id, user_name, device_id FROM fleet_mobile_events ORDER BY seq`;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: a.id, user_id: U.driver, user_name: "John Banda", device_id: deviceId });

    const pulled = (await (await get(token)).json()).data;
    expect(pulled.events.map((e) => e.id)).toEqual([a.id, b.id]);
    expect(pulled.events[0]).toMatchObject({ kind: "entry", userName: "John Banda", payload: a.payload });
    expect(pulled.more).toBe(false);

    const later = (await (await get(token, `?after=${pulled.last}`)).json()).data;
    expect(later.events).toEqual([]);
    expect(later.last).toBe(pulled.last);
  });

  it("lets only approvers decide renewals, and only cash roles confirm cash", async () => {
    const driver = await signIn(U.driver);
    const md = await signIn(U.md);
    const accounts = await signIn(U.accounts);

    const approve = () => event("renewal_approve", { id: "r1" });
    const confirm = () => event("cash_confirm", { id: "c1" });

    const byDriver = (await (await post(driver.token, { events: [approve(), confirm()] })).json()).data;
    expect(byDriver.accepted).toEqual([]);
    expect(byDriver.refused.map((r) => r.reason)).toEqual([
      "Your role cannot approve document renewals.",
      "Your role cannot confirm payments.",
    ]);

    const byMd = (await (await post(md.token, { events: [approve(), confirm()] })).json()).data;
    expect(byMd.accepted).toHaveLength(1);
    expect(byMd.refused).toHaveLength(1);

    const byAccounts = (await (await post(accounts.token, { events: [approve(), confirm()] })).json()).data;
    expect(byAccounts.accepted).toHaveLength(1);
    expect(byAccounts.refused[0].reason).toBe("Your role cannot approve document renewals.");
  });

  it("refuses events in the wrong shape or dated in the future, and keeps the rest", async () => {
    const { token } = await signIn(U.driver);
    const good = trip();
    const badType = event("entry", { type: "teleport", vehicle: "T-01", data: {} });
    const future = event("drive_start", {}, new Date(Date.now() + 60 * 60 * 1000).toISOString());
    const res = (await (await post(token, { events: [good, badType, future] })).json()).data;
    expect(res.accepted).toEqual([good.id]);
    expect(res.refused.map((r) => r.id)).toEqual([badType.id, future.id]);

    const invalid = await post(token, { events: [{ id: "not-a-uuid", kind: "entry", occurredAt: "x", payload: {} }] });
    expect(invalid.status).toBe(400);
  });

  it("keeps each company's records to itself", async () => {
    const a = await signIn(U.driver);
    const b = await signIn(U.other, coB);
    await withTenant(coA, (tx) => fleet.putFleetSetup(tx, coA, { trucks: [{ id: "T-01" }] }, ACTOR));
    await post(a.token, { events: [trip()] });

    const seen = (await (await get(b.token)).json()).data;
    expect(seen.setup).toBeNull();
    expect(seen.events).toEqual([]);
  });

  it("needs a signed-in phone", async () => {
    const res = await sync.GET(new Request("https://example.test/api/mobile/v1/fleet/sync"));
    expect(res.status).toBe(401);
  });
});
