/**
 * The QaliFleet module in QaliSuite, against a real database as the
 * non-bypass role: a driver's renewal and cash from a phone, decided from the
 * web; the setup edited on the web; and who may do which.
 * app/db/actions/qalifleet-actions.ts. Skipped unless DATABASE_URL is set.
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

const { getTenantContext } = await import("@/lib/utils/tenant-utils");
const { withTenant } = await import("@/app/db/client");
const repo = await import("@/app/db/repositories/mobileAuth");
const fleet = await import("@/app/db/repositories/mobileFleet");
const auth = await import("@/app/db/mobileAuth");
const sync = await import("@/app/api/mobile/v1/fleet/sync/route");
const events = await import("@/app/api/mobile/v1/fleet/events/route");
const web = await import("@/app/db/actions/qalifleet-actions");

const SETUP = {
  settings: { currency: "KES", docAlertDays: 7, maxDriveHours: 8, breakAfterHours: 4, shiftHours: 8 },
  drivers: ["John Banda"],
  trucks: [{ id: "T-01", reg: "ABZ 1021", make: "HOWO", driver: "John Banda" }],
  equipment: [{ id: "EX-01", type: "Excavator", make: "Komatsu", model: "PC210", operator: "" }],
  trips: [{ id: "TR-1", from: "Quarry", to: "Site A" }],
  mandatories: [{ id: "M-T-01-ins", owner: "T-01", item: "Insurance", ref: "", expires: "2027-03-31" }],
};

const form = (fields) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

suite("the QaliFleet module", () => {
  let admin;
  let co;
  const U = {};
  const ACTOR = { id: null, name: "Fleet Office" };

  beforeAll(() => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (admin) await admin.end();
  });

  beforeEach(async () => {
    await admin`TRUNCATE companies, users CASCADE`;
    co = randomUUID();
    await admin`INSERT INTO companies (id, name, slug) VALUES (${co}, 'Qalibrated Haulage', ${"q-" + co.slice(0, 8)})`;
    for (const [key, name, role] of [
      ["driver", "John Banda", null],
      ["md", "Grace Wanjiru", "Managing Director"],
      ["accounts", "Ann Otieno", "Accountant"],
      ["fleet", "Peter Mwale", "Fleet Manager"],
      ["staff", "Sam Kiprop", "Employee"],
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
    await withTenant(co, (tx) => fleet.putFleetSetup(tx, co, SETUP, ACTOR));
  });

  const as = (key, role) =>
    getTenantContext.mockResolvedValue({
      user: { id: U[key], name: { md: "Grace Wanjiru", accounts: "Ann Otieno", fleet: "Peter Mwale", staff: "Sam Kiprop", driver: "John Banda" }[key], role },
      companyId: co,
    });

  async function driverPhone() {
    const { enrolmentCode } = await withTenant(co, (tx) =>
      repo.createSharedDevice(tx, { companyId: co, label: "Cab phone", actor: ACTOR }),
    );
    const enrolled = await auth.enrolDevice({ code: enrolmentCode, platform: "android", model: "A15", appVersion: "0.2.0+2" });
    await withTenant(co, (tx) => repo.setPin(tx, { companyId: co, userId: U.driver, pin: "4821", actor: ACTOR }));
    const s = await auth.signInWithPin(enrolled.data.deviceSecret, { userId: U.driver, pin: "4821", appVersion: "" });
    return s.data.accessToken;
  }
  const push = (token, list) =>
    events.POST(
      new Request("https://example.test/api/mobile/v1/fleet/events", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ events: list }),
      }),
    );
  const pull = async (token) =>
    (await (await sync.GET(new Request("https://example.test/api/mobile/v1/fleet/sync", { headers: { authorization: `Bearer ${token}` } }))).json()).data;
  const entry = (type, data) => ({ id: randomUUID(), kind: "entry", occurredAt: new Date().toISOString(), payload: { type, vehicle: "T-01", data } });

  it("shows a driver's renewal and lets the MD approve it from the web; the phone gets the decision", async () => {
    const token = await driverPhone();
    const renewal = entry("renewal", { mandId: "M-T-01-ins", ref: "POL-9", starts: "2027-04-01", ends: "2028-03-31" });
    expect((await (await push(token, [renewal])).json()).data.accepted).toEqual([renewal.id]);

    as("md", "Managing Director");
    const before = await web.getQaliFleetApprovals();
    expect(before.canApprove).toBe(true);
    expect(before.renewals).toMatchObject([{ id: `${renewal.id}-0`, item: "Insurance", status: "Pending", submittedBy: "John Banda" }]);
    expect((await web.getQaliFleetOverview()).pendingRenewals).toBe(1);

    const out = await web.decideRenewal(null, form({ id: `${renewal.id}-0`, decision: "approve" }));
    expect(out.success).toBe(true);
    const again = await web.decideRenewal(null, form({ id: `${renewal.id}-0`, decision: "approve" }));
    expect(again.error).toMatch(/no longer waiting/);

    const after = await web.getQaliFleetApprovals();
    expect(after.renewals[0]).toMatchObject({ status: "Approved", decidedBy: "Grace Wanjiru" });
    as("fleet", "Fleet Manager");
    const setup = await web.getQaliFleetSetup();
    expect(setup.documents.find((d) => d.item === "Insurance")).toMatchObject({ expires: "2028-03-31", ref: "POL-9" });

    const phone = await pull(token);
    const decision = phone.events.find((e) => e.kind === "renewal_approve");
    expect(decision).toMatchObject({ payload: { id: `${renewal.id}-0` }, userName: "Grace Wanjiru" });
  });

  it("lets the accountant confirm cash but not approve renewals, and needs a reason to reject", async () => {
    const token = await driverPhone();
    const renewal = entry("renewal", { mandId: "M-T-01-ins", ends: "2028-03-31" });
    const cash = entry("cash", { items: [{ tripId: "TR-1", cash: 15000, direct: 0, expected: 15000 }] });
    await push(token, [renewal, cash]);

    as("accounts", "Accountant");
    const view = await web.getQaliFleetApprovals();
    expect(view).toMatchObject({ canApprove: false, canConfirm: true });
    expect((await web.decideRenewal(null, form({ id: `${renewal.id}-0`, decision: "approve" }))).error).toMatch(/cannot approve/);
    expect((await web.decideCash(null, form({ id: `${cash.id}-0-0`, decision: "reject", reason: "" }))).error).toMatch(/Say why/);
    expect((await web.decideCash(null, form({ id: `${cash.id}-0-0`, decision: "reject", reason: "Short by 500" }))).success).toBe(true);
    expect((await web.getQaliFleetApprovals()).cash[0]).toMatchObject({ status: "Rejected", reason: "Short by 500" });
  });

  it("keeps phones and the setup to the people who run the fleet", async () => {
    as("staff", "Employee");
    await expect(web.getQaliFleetOverview()).rejects.toThrow();
    as("accounts", "Accountant");
    await expect(web.getQaliFleetOverview()).resolves.toBeTruthy();
    await expect(web.getQaliFleetSetup()).rejects.toThrow();
    await expect(web.getQaliFleetPhones()).rejects.toThrow();
  });

  it("edits the setup from the web, and each save bumps the version the phones reload", async () => {
    as("fleet", "Fleet Manager");
    const driver = await web.saveVehicleDriver(null, form({ vehicle: "T-01", driver: "Peter Mwale" }));
    expect(driver.success).toBe(true);
    const doc = await web.saveDocument(null, form({ owner: "EX-01", item: "DOSHS lifting examination (12 months)", expires: "2026-12-25", ref: "DL-1" }));
    expect(doc.success).toBe(true);
    const bad = await web.saveFleetSettings(null, form({ currency: "KES", docAlertDays: "7", maxDriveHours: "4", breakAfterHours: "6", shiftHours: "8" }));
    expect(bad.error).toMatch(/break/);

    const setup = await web.getQaliFleetSetup();
    expect(setup.setup.version).toBe(3);
    expect(setup.vehicles.find((v) => v.id === "T-01").driver).toBe("Peter Mwale");
    expect(setup.documents.find((d) => d.owner === "EX-01")).toMatchObject({ state: "due", ref: "DL-1" });
    const stored = await withTenant(co, (tx) => fleet.getFleetSetup(tx));
    // John Banda stays a driver without a truck; Peter Mwale is added.
    expect(stored.data.drivers).toEqual(["John Banda", "Peter Mwale"]);
  });

  it("loads a whole setup from a file and drops PINs and passwords", async () => {
    as("fleet", "Fleet Manager");
    const file = new File([JSON.stringify({ S: { ...SETUP, driverPins: { "John Banda": "1234" }, officePassword: "office" } })], "fleet.json", { type: "application/json" });
    const out = await web.importFleetSetup(null, form({ file }));
    expect(out.success).toBe(true);
    const stored = await withTenant(co, (tx) => fleet.getFleetSetup(tx));
    expect(stored.data.driverPins).toBeUndefined();
    expect(stored.data.officePassword).toBeUndefined();
    expect(stored.data.trucks).toHaveLength(1);
    expect((await web.importFleetSetup(null, form({ file: new File(["{}"], "x.json") }))).error).toMatch(/no trucks/);
  });

  it("lists the records newest first, filtered by type", async () => {
    const token = await driverPhone();
    await push(token, [entry("trip", { from: "Quarry", to: "Site A", km: 42 }), entry("fuel", { litres: 80, station: "Shell" })]);
    as("md", "Managing Director");
    const all = await web.getQaliFleetRecords();
    expect(all.rows.map((r) => r.label)).toEqual(["Fuel", "Trip"]);
    expect(all.rows[1]).toMatchObject({ summary: "Quarry to Site A · 42 km", vehicle: "T-01 · ABZ 1021", userName: "John Banda" });
    const trips = await web.getQaliFleetRecords({ type: "trip" });
    expect(trips.rows).toHaveLength(1);
  });
  it("registers a fleet from nothing: a truck, then a new driver with a PIN who signs in on a company phone and gets it", async () => {
    await admin`DELETE FROM fleet_mobile_setup`;
    await admin`UPDATE companies SET max_users = 50 WHERE id = ${co}`;
    as("fleet", "Fleet Manager");
    const truck = await web.saveVehicleRecord(
      null,
      form({ isNew: "1", kind: "truck", id: "t-07", reg: "kdq 701x", make: "Isuzu FVZ", year: "2021", use: "Tipper / aggregates", capacity: "10", serviceKm: "10000", status: "Active" }),
    );
    expect(truck).toMatchObject({ success: true });
    expect((await web.saveVehicleRecord(null, form({ isNew: "1", kind: "truck", id: "T-07", reg: "KDQ 702X" }))).error).toMatch(/already a vehicle/);

    const reg = await web.registerDriver(
      null,
      form({ who: "new", name: "Mary Achieng", phone: "0712345678", licenceNo: "DL-123", licenceExpires: "2027-06-30", vehicle: "T-07", pin: "2580" }),
    );
    expect(reg).toMatchObject({ success: true });
    expect((await web.registerDriver(null, form({ who: "new", name: "mary achieng" }))).error).toMatch(/already in QaliSuite/);

    const [mary] = await admin`SELECT u.id, u.email, u.role, u.password_hash, a.status FROM users u JOIN user_company_access a ON a.user_id = u.id WHERE u.name = 'Mary Achieng'`;
    expect(mary).toMatchObject({ role: "Employee", password_hash: null, status: "active" });
    expect(mary.email).toMatch(/@drivers\.qalifleet\.invalid$/);

    const view = await web.getQaliFleetSetup();
    expect(view.vehicles).toMatchObject([{ id: "T-07", reg: "KDQ 701X", driver: "Mary Achieng" }]);
    expect(view.drivers).toMatchObject([{ name: "Mary Achieng", vehicle: "T-07", phone: "0712345678", hasPin: true, userId: mary.id, licence: { expires: "2027-06-30" } }]);

    // The phone: enrol, sign in with the PIN set on the web, and get the truck.
    const { enrolmentCode } = await withTenant(co, (tx) => repo.createSharedDevice(tx, { companyId: co, label: "T-07 cab", actor: ACTOR }));
    const enrolled = await auth.enrolDevice({ code: enrolmentCode, platform: "android", model: "A15", appVersion: "0.2.0+2" });
    const signed = await auth.signInWithPin(enrolled.data.deviceSecret, { userId: mary.id, pin: "2580", appVersion: "" });
    expect(signed.ok).toBe(true);
    const phone = await pull(signed.data.accessToken);
    expect(phone.setup.data.trucks[0]).toMatchObject({ id: "T-07", driver: "Mary Achieng" });
    expect(phone.setup.data.drivers).toEqual(["Mary Achieng"]);
    expect(phone.setup.data.mandatories[0]).toMatchObject({ owner: "Mary Achieng", item: "Driver licence", expires: "2027-06-30" });
  });

  it("registers someone already in QaliSuite, retires a vehicle, and removes a driver with their PIN", async () => {
    as("fleet", "Fleet Manager");
    const reg = await web.registerDriver(null, form({ who: "existing", userId: U.staff, vehicle: "EX-01", pin: "1357" }));
    expect(reg.success).toBe(true);
    let view = await web.getQaliFleetSetup();
    expect(view.vehicles.find((v) => v.id === "EX-01").driver).toBe("Sam Kiprop");

    expect((await web.retireVehicleRecord(null, form({ id: "EX-01", action: "retire", reason: "" }))).error).toMatch(/Say why/);
    expect((await web.retireVehicleRecord(null, form({ id: "EX-01", action: "retire", reason: "Sold" }))).success).toBe(true);
    view = await web.getQaliFleetSetup();
    expect(view.vehicles.find((v) => v.id === "EX-01")).toMatchObject({ retired: true, driver: "" });
    expect(view.drivers.find((d) => d.name === "Sam Kiprop")).toMatchObject({ vehicle: null, hasPin: true });

    expect((await web.removeFleetDriver(null, form({ name: "Sam Kiprop" }))).success).toBe(true);
    view = await web.getQaliFleetSetup();
    expect(view.drivers.map((d) => d.name)).toEqual(["John Banda"]);
    const pins = await admin`SELECT 1 FROM mobile_pins WHERE user_id = ${U.staff}`;
    expect(pins).toHaveLength(0);
    const [sam] = await admin`SELECT status FROM users WHERE id = ${U.staff}`;
    expect(sam.status).toBe("active");
  });

  it("keeps to the plan's number of users when registering a new driver", async () => {
    await admin`UPDATE companies SET max_users = 5 WHERE id = ${co}`;
    as("fleet", "Fleet Manager");
    const out = await web.registerDriver(null, form({ who: "new", name: "One Too Many" }));
    expect(out.error).toMatch(/This plan allows 5 users/);
  });

  it("does not let an approver register vehicles or drivers", async () => {
    as("md", "Managing Director");
    await expect(web.saveVehicleRecord(null, form({ isNew: "1", kind: "truck", id: "T-09", reg: "KDZ 9" }))).resolves.toMatchObject({ error: expect.any(String) });
    await expect(web.registerDriver(null, form({ who: "new", name: "Someone New" }))).resolves.toMatchObject({ error: expect.any(String) });
    const [n] = await admin`SELECT count(*)::int AS n FROM users WHERE name = 'Someone New'`;
    expect(n.n).toBe(0);
  });
});
