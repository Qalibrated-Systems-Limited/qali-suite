/**
 * Quality records name their standards: ISO 9001, ISO/IEC 17025 and ISO/IEC
 * 17020 separately, other standards, and the company's own.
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
const qms = await import("@/app/db/actions/qms-actions");
const sops = await import("@/app/db/actions/sops-actions");
const docs = await import("@/app/db/actions/inventory-document-actions");

suite("quality standards", () => {
  let admin, co;
  beforeAll(() => { admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} }); });
  afterAll(async () => { await admin?.end(); });
  beforeEach(async () => {
    await admin`TRUNCATE companies, users, _migration_id_map, entry_counters CASCADE`;
    co = randomUUID();
    const mongo = randomUUID().replace(/-/g, "").slice(0, 24);
    await admin`INSERT INTO companies (id, name, slug) VALUES (${co}, 'Lab', ${"l-" + co.slice(0, 8)})`;
    await admin`INSERT INTO _migration_id_map (collection, old_object_id, new_uuid) VALUES ('companies', ${mongo}, ${co})`;
    getTenantContext.mockResolvedValue({ user: { id: randomUUID(), name: "Quinn", role: "Manager" }, companyId: mongo });
  });
  const fd = (o, standards = []) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    for (const s of standards) f.append("standards", s);
    return f;
  };

  it("raises an NC against ISO/IEC 17025 and ISO/IEC 17020 separately, and refuses unknown standards", async () => {
    const r = await qms.raiseNc(null, fd({ title: "Reference weight overdue" }, ["ISO/IEC 17025", "ISO/IEC 17020"]));
    expect(r.success, r.error).toBe(true);
    const [row] = await admin`SELECT standards FROM qms_nonconformances WHERE id = ${r.id}`;
    expect(row.standards).toEqual(["ISO/IEC 17025", "ISO/IEC 17020"]);
    expect((await qms.raiseNc(null, fd({ title: "x" }, ["ISO 99999"]))).error).toMatch(/Not a standard on this company's list: ISO 99999/);
    expect((await qms.setNcStandards(r.id, ["ISO 9001"])).success).toBe(true);
    expect((await admin`SELECT standards FROM qms_nonconformances WHERE id = ${r.id}`)[0].standards).toEqual(["ISO 9001"]);
  });

  it("lets the company add its own standard and use it on an SOP, with the SOP document attached", async () => {
    expect((await qms.addCustomStandard("KS EAS 12")).success).toBe(true);
    expect((await qms.addCustomStandard("ks eas 12")).error).toMatch(/already on the list/);
    expect((await qms.addCustomStandard("ISO 9001")).error).toMatch(/already on the list/);
    const data = await sops.getSopsData();
    expect(data.standards.map((s) => s.code)).toEqual(expect.arrayContaining(["ISO 9001", "ISO/IEC 17025", "ISO/IEC 17020", "ISO 45001", "OIML R 76", "KS EAS 12"]));
    const s = await sops.createSop(null, fd({ title: "Weighbridge verification" }, ["OIML R 76", "ISO/IEC 17020", "KS EAS 12"]));
    expect(s.success, s.error).toBe(true);
    const [row] = await admin`SELECT standards FROM sops WHERE id = ${s.id}`;
    expect(row.standards).toEqual(["ISO/IEC 17020", "OIML R 76", "KS EAS 12"]);
    const a = await docs.attachInventoryDocuments("sop", s.id, [{ name: "SOP-001.pdf", url: "https://res.cloudinary.com/x/sop.pdf", category: "sop_document" }]);
    expect(a.success, a.error).toBe(true);
    expect((await docs.listInventoryDocuments("sop", s.id)).map((d) => d.name)).toEqual(["SOP-001.pdf"]);
  });
});
