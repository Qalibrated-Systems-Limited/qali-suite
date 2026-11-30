/**
 * The audit log: every change in every module is written by the database,
 * with who did it; only changed fields are kept; secrets never enter it; it
 * cannot be edited or deleted; and one company cannot read another's.
 *
 * Skipped unless DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import postgres from "postgres";
import { randomUUID } from "node:crypto";

const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DIRECT_DATABASE_URL || DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/utils/tenant-utils", () => ({ getTenantContext: vi.fn() }));

const { getTenantContext } = await import("@/lib/utils/tenant-utils");
const parties = await import("@/app/db/actions/party-actions");
const audit = await import("@/app/db/actions/audit-actions");

suite("audit log", () => {
  let admin, app;
  let co, coB, userId, mongo, mongoB;
  beforeAll(() => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
    app = postgres(process.env.PG_TEST_URL ?? DATABASE_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await app?.end();
    await admin?.end();
  });
  beforeEach(async () => {
    await admin`TRUNCATE companies, users, _migration_id_map, entry_counters CASCADE`;
    co = randomUUID();
    coB = randomUUID();
    userId = randomUUID();
    mongo = randomUUID().replace(/-/g, "").slice(0, 24);
    mongoB = randomUUID().replace(/-/g, "").slice(0, 24);
    for (const [id, m] of [[co, mongo], [coB, mongoB]]) {
      await admin`INSERT INTO companies (id, name, slug) VALUES (${id}, 'Co', ${"a-" + id.slice(0, 8)})`;
      await admin`INSERT INTO _migration_id_map (collection, old_object_id, new_uuid) VALUES ('companies', ${m}, ${id})`;
    }
    await admin`INSERT INTO users (id, name, email, role, status, password_hash) VALUES (${userId}, 'Ada Admin', ${userId + "@x.co"}, 'Admin', 'active', 'secret-hash')`;
    getTenantContext.mockResolvedValue({ user: { id: userId, name: "Ada Admin", role: "Admin" }, companyId: mongo });
  });
  const form = (o) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o)) fd.append(k, v);
    return fd;
  };
  const events = (table) =>
    admin`SELECT * FROM audit_events WHERE company_id = ${co} AND entity_table = ${table} ORDER BY id`;

  it("records a create and a change by the person who made them, with only what changed", async () => {
    const r = await parties.createParty(null, form({ type: "customer", name: "Acme Ltd", phone: "0700" }));
    await parties.updateParty(r.partyId, null, form({ type: "customer", name: "Acme Ltd", phone: "0711" }));
    const ov = await audit.getAuditOverviewPg();
    expect(ov.success, ov.error).toBe(true);
    expect(ov.stats.today).toBeGreaterThan(0);
    expect(ov.tables.map((t) => t.t)).toContain("parties");
    expect(ov.actors.map((a) => a.name)).toContain("Ada Admin");
    const ev = await events("parties");
    const created = ev.find((e) => e.action === "create");
    expect(created).toMatchObject({ actor_id: userId, actor_name: "Ada Admin", actor_role: "Admin", entity_id: r.partyId, summary: "Acme Ltd" });
    const changed = ev.filter((e) => e.action === "update");
    const phone = changed.find((e) => e.changes.phone);
    expect(phone.changes.phone).toEqual({ from: "0700", to: "0711" });
    expect(Object.keys(phone.changes)).not.toContain("updated_at");
  });

  it("masks secrets", async () => {
    await admin`SELECT set_config('app.company_id', ${co}, false)`;
    await admin`UPDATE users SET password_hash = 'another-hash' WHERE id = ${userId}`;
    const [e] = await admin`SELECT changes FROM audit_events WHERE entity_table = 'users' AND action = 'update' ORDER BY id DESC LIMIT 1`;
    expect(e.changes.password_hash).toEqual({ from: "••••", to: "••••" });
    expect(JSON.stringify(e.changes)).not.toMatch(/hash"?:\s*"?(secret|another)/);
    await admin`SELECT set_config('app.company_id', '', false)`;
  });

  it("cannot be changed or deleted, even by the owner", async () => {
    await parties.createParty(null, form({ type: "customer", name: "Beta" }));
    await expect(admin`UPDATE audit_events SET summary = 'x' WHERE company_id = ${co}`).rejects.toThrow(/cannot be changed/);
    await expect(admin`DELETE FROM audit_events WHERE company_id = ${co}`).rejects.toThrow(/cannot be changed/);
  });

  it("shows a company only its own events, through the viewer", async () => {
    await parties.createParty(null, form({ type: "customer", name: "Mine" }));
    // Another company's event, written as its own trigger would write it.
    await admin`INSERT INTO audit_events (company_id, action, entity_table, summary) VALUES (${coB}, 'create', 'parties', 'Theirs')`;
    const r = await audit.getAuditEventsPg({ table: "parties" });
    expect(r.success).toBe(true);
    expect(r.events.map((e) => e.summary)).toEqual(["Mine"]);
    const s = await audit.getAuditEventsPg({ q: "Theirs" });
    expect(s.events).toEqual([]);
  });

  it("records exports and backup requests, and exports what the filters show", async () => {
    await parties.createParty(null, form({ type: "customer", name: "Gamma" }));
    const csv = await audit.exportAuditCsvPg({ table: "parties" });
    expect(csv.success).toBe(true);
    expect(csv.csv).toMatch(/Gamma/);
    const b = await audit.requestBackupPg();
    expect(b.success, b.error).toBe(true);
    expect((await audit.requestBackupPg()).error).toMatch(/already queued/);
    const acts = (await admin`SELECT action FROM audit_events WHERE company_id = ${co} AND action IN ('export','backup')`).map((r) => r.action).sort();
    expect(acts).toEqual(["backup", "export"]);
    await admin`DELETE FROM backup_runs`;
  });
});
