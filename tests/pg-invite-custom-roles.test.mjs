/**
 * Inviting someone into a permanent or custom role (Technician, Inspector…):
 * the invite dialog lists them, and the action accepts a role that exists in
 * this company and refuses one that does not.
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
vi.mock("@/lib/email", () => ({ sendInviteEmail: vi.fn(async () => ({})) }));

const { getTenantContext } = await import("@/lib/utils/tenant-utils");
const roles = await import("@/app/db/actions/role-actions");
const invites = await import("@/app/db/actions/invite-actions");

suite("inviting into a company's own roles", () => {
  let admin;
  let co;
  beforeAll(() => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    if (admin) await admin.end();
  });
  beforeEach(async () => {
    await admin`TRUNCATE companies, users, _migration_id_map, entry_counters CASCADE`;
    co = randomUUID();
    const mongo = randomUUID().replace(/-/g, "").slice(0, 24);
    await admin`INSERT INTO companies (id, name, slug) VALUES (${co}, 'Co', ${"i-" + co.slice(0, 8)})`;
    await admin`INSERT INTO _migration_id_map (collection, old_object_id, new_uuid) VALUES ('companies', ${mongo}, ${co})`;
    getTenantContext.mockResolvedValue({ user: { id: randomUUID(), name: "Ada", role: "Admin" }, companyId: mongo });
  });
  const invite = (email, role) => {
    const fd = new FormData();
    fd.append("email", email);
    fd.append("role", role);
    return invites.sendInvitePg(null, fd);
  };

  it("lists the permanent roles without anyone opening the roles page", async () => {
    const names = (await roles.getAssignableCustomRoles()).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(["Technician", "Inspector", "Technical Manager", "Managing Director", "Driver"]));
  });

  it("invites a Technician and refuses a role the company does not have", async () => {
    await roles.getAssignableCustomRoles();
    const ok = await invite("tech1@example.com", "Technician");
    expect(ok.success, ok.error).toBe(true);
    const [row] = await admin`SELECT role FROM invites WHERE company_id = ${co} AND email = 'tech1@example.com'`;
    expect(row.role).toBe("Technician");
    const bad = await invite("x@example.com", "Wizard");
    expect(bad.error).toMatch(/"Wizard" is not a role in this company/);
    expect((await invite("cfo@example.com", "CFO")).success).toBe(true);
  });
});
