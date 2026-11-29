/**
 * Claims pass the line manager, the CFO and the Managing Director
 * (claims_pass_line_manager_cfo_and_md).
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
const actions = await import("@/app/db/actions/claim-actions");

suite("claims approval chain", () => {
  let admin;
  let co;
  let mongo;
  let claimId;
  const U = {};

  const as = (key, role) =>
    getTenantContext.mockResolvedValue({ user: { id: U[key], name: key, role }, companyId: mongo });
  const status = async () =>
    (await admin`SELECT status::text AS s, line_approved_by_name AS l, cfo_approved_by_name AS c, approved_by_name AS m
                   FROM employee_claims WHERE id = ${claimId}::uuid`)[0];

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
    await admin`INSERT INTO companies (id, name, slug) VALUES (${co}, 'Co', ${"c-" + co.slice(0, 8)})`;
    await admin`INSERT INTO _migration_id_map (collection, old_object_id, new_uuid) VALUES ('companies', ${mongo}, ${co})`;
    await admin`INSERT INTO custom_roles (company_id, name, base_role, is_system, created_by_name) VALUES (${co}, 'Managing Director', 'Manager', true, 'System')`;
    const people = { claimant: "Employee", boss: "Manager", cfo: "CFO", md: "Managing Director", stranger: "Manager" };
    for (const [k, role] of Object.entries(people)) {
      U[k] = randomUUID();
      await admin`INSERT INTO users (id, name, email, role) VALUES (${U[k]}, ${k}, ${k + "-" + co.slice(0, 6) + "@x.test"}, ${role === "Managing Director" ? "Manager" : role})`;
      await admin`INSERT INTO user_company_access (user_id, company_id, role, status) VALUES (${U[k]}, ${co}, ${role}, 'active')`;
    }
    const bossParty = randomUUID();
    const empParty = randomUUID();
    const bossEmp = randomUUID();
    const emp = randomUUID();
    await admin`INSERT INTO parties (id, company_id, primary_type, is_employee, name, bank_name, bank_account_number) VALUES
      (${bossParty}, ${co}, 'employee', true, 'Boss', NULL, NULL),
      (${empParty}, ${co}, 'employee', true, 'Asha', 'KCB', '1234567890')`;
    await admin`INSERT INTO employees (id, company_id, party_id, user_id, employee_number, first_name, last_name, hire_date, national_id, kra_pin)
                VALUES (${bossEmp}, ${co}, ${bossParty}, ${U.boss}, 'E-1', 'Boss', 'Man', '2024-01-01', '111', 'A1')`;
    await admin`INSERT INTO employees (id, company_id, party_id, user_id, manager_id, employee_number, first_name, last_name, hire_date, national_id, kra_pin, payment_method, mpesa_number)
                VALUES (${emp}, ${co}, ${empParty}, ${U.claimant}, ${bossEmp}, 'E-2', 'Asha', 'W', '2024-01-01', '222', 'A2', 'mpesa', '0712345678')`;
    claimId = randomUUID();
    await admin`INSERT INTO employee_claims (id, company_id, claim_number, claim_date, claim_type, status, party_id, employee_id, employee_user_id, description, submitted_at, submitted_by_id, requested_amount, purpose)
                VALUES (${claimId}, ${co}, 'CLM-1', CURRENT_DATE, 'advance_request', 'submitted', ${empParty}, ${emp}, ${U.claimant}, 'Site visit', now(), ${U.claimant}, 5000, 'Site visit')`;
  });

  it("goes line manager, then CFO, then MD", async () => {
    as("cfo", "CFO");
    expect((await actions.approveEmployeeClaimPg(claimId)).message).toMatch(/waiting for Boss/i);

    as("boss", "Manager");
    const one = await actions.approveEmployeeClaimPg(claimId);
    expect(one.success).toBe(true);
    expect(one.message).toMatch(/sent on to the CFO/i);
    expect(await status()).toMatchObject({ s: "submitted", l: "boss" });

    as("md", "Manager");
    expect((await actions.approveEmployeeClaimPg(claimId)).message).toMatch(/waiting for the CFO/i);

    as("cfo", "CFO");
    expect((await actions.approveEmployeeClaimPg(claimId)).success).toBe(true);
    expect(await status()).toMatchObject({ s: "submitted", c: "cfo" });

    as("md", "Manager"); // session role is the base; the assigned role is Managing Director
    expect((await actions.approveEmployeeClaimPg(claimId)).message).toBe("success");
    expect(await status()).toMatchObject({ s: "approved", m: "md" });
  });

  it("does not let the claimant or someone else's manager sign", async () => {
    as("claimant", "Employee");
    expect((await actions.approveEmployeeClaimPg(claimId)).message).toMatch(/own claim/i);
    as("stranger", "Manager");
    expect((await actions.approveEmployeeClaimPg(claimId)).message).toMatch(/waiting for/i);
  });

  it("shows each approver only the claims at their step, and the payee's details", async () => {
    as("boss", "Manager");
    expect((await actions.listClaimsAwaitingMePg("advance_request")).map((c) => c.id)).toEqual([claimId]);
    as("cfo", "CFO");
    expect(await actions.listClaimsAwaitingMePg("advance_request")).toEqual([]);
    const chain = await actions.getClaimApprovalChainPg(claimId);
    expect(chain).toMatchObject({ current: "line", canSign: false });
    const payee = await actions.getClaimPayeePg(claimId);
    expect(payee).toMatchObject({ method: "mpesa", mpesa: "0712345678", bank: "KCB", account: "1234567890" });
  });
});
