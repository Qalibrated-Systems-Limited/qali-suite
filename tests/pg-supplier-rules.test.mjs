/**
 * Suppliers: KRA PIN required and well-formed, entered once, details kept on
 * create, and prequalified only with their documents
 * (suppliers_are_prequalified_with_their_documents).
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
const prequal = await import("@/app/db/actions/supplier-prequal-actions");
const docs = await import("@/app/db/actions/inventory-document-actions");

suite("supplier rules", () => {
  let admin;
  let co;
  let mongo;
  beforeAll(() => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (admin) await admin.end();
  });
  beforeEach(async () => {
    await admin`TRUNCATE companies, users, _migration_id_map, entry_counters CASCADE`;
    co = randomUUID();
    mongo = randomUUID().replace(/-/g, "").slice(0, 24);
    await admin`INSERT INTO companies (id, name, slug) VALUES (${co}, 'Co', ${"s-" + co.slice(0, 8)})`;
    await admin`INSERT INTO _migration_id_map (collection, old_object_id, new_uuid) VALUES ('companies', ${mongo}, ${co})`;
    getTenantContext.mockResolvedValue({ user: { id: randomUUID(), name: "Paula", role: "Procurement Officer" }, companyId: mongo });
  });
  const form = (o) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ type: "supplier", ...o })) fd.append(k, v);
    return fd;
  };

  it("requires a well-formed KRA PIN for a supplier", async () => {
    expect((await parties.createParty(null, form({ name: "Acme Ltd" }))).error).toMatch(/KRA PIN/i);
    expect((await parties.createParty(null, form({ name: "Acme Ltd", taxPin: "12345" }))).error).toMatch(/not a KRA PIN/i);
    const ok = await parties.createParty(null, form({ name: "Acme Ltd", taxPin: "p051234567x" }));
    expect(ok.success).toBe(true);
    const [row] = await admin`SELECT tax_pin FROM parties WHERE id = ${ok.partyId}`;
    expect(row.tax_pin).toBe("P051234567X");
  });

  it("refuses the same supplier twice, by PIN or by name", async () => {
    await parties.createParty(null, form({ name: "Acme Ltd", taxPin: "P051234567X" }));
    expect((await parties.createParty(null, form({ name: "Other", taxPin: "P051234567X" }))).error).toMatch(/already registered to "Acme Ltd"/);
    expect((await parties.createParty(null, form({ name: "ACME Limited", taxPin: "P051234568X" }))).error).toMatch(/already exists/);
  });

  it("keeps department, bank and withholding details given on create", async () => {
    const r = await parties.createParty(null, form({ name: "Beta", taxPin: "A123456789Z", department: "Stores", bankName: "KCB", accountNumber: "11223344", whtApplicable: "true", whtRate: "3" }));
    const [row] = await admin`SELECT department, bank_name, bank_account_number, wht_applicable, wht_rate::float8 AS wht FROM parties WHERE id = ${r.partyId}`;
    expect(row).toMatchObject({ department: "Stores", bank_name: "KCB", bank_account_number: "11223344", wht_applicable: true, wht: 3 });
  });

  it("prequalifies only with the KRA PIN and tax compliance certificates attached", async () => {
    const r = await parties.createParty(null, form({ name: "Gamma", taxPin: "P099999999Q" }));
    const next = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
    expect((await prequal.decideSupplierPrequal(r.partyId, "approved", next, "")).error).toMatch(/Attach the KRA PIN certificate/);
    for (const category of ["kra_pin_certificate", "tax_compliance"]) {
      await docs.attachInventoryDocuments("supplier", r.partyId, [{ name: `${category}.pdf`, url: `https://res.cloudinary.com/x/${category}.pdf`, category }]);
    }
    expect((await prequal.decideSupplierPrequal(r.partyId, "approved", next, "All in order")).success).toBe(true);
    const p = await prequal.getSupplierPrequal(r.partyId);
    expect(p).toMatchObject({ status: "approved", validUntil: next, missing: [] });
    expect((await prequal.decideSupplierPrequal(r.partyId, "rejected", "", "")).error).toMatch(/say why/i);
  });
});
