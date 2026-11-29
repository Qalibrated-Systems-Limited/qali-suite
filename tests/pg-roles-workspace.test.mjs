/**
 * Permanent and custom roles: every company has the permanent departmental
 * roles; they cannot be deleted or renamed; SuperAdmin cannot be changed;
 * custom roles can be created, edited and removed.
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
const roles = await import("@/app/db/actions/role-actions");

suite("roles workspace", () => {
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
    await admin`INSERT INTO companies (id, name, slug) VALUES (${co}, 'Co', ${"r-" + co.slice(0, 8)})`;
    await admin`INSERT INTO _migration_id_map (collection, old_object_id, new_uuid) VALUES ('companies', ${mongo}, ${co})`;
    getTenantContext.mockResolvedValue({ user: { id: randomUUID(), name: "Ada", role: "Admin" }, companyId: mongo });
  });
  const form = (o) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(o)) fd.append(k, v);
    return fd;
  };

  it("gives a new company the permanent roles, marked permanent", async () => {
    const m = await roles.getRolePermissionMatrix();
    const tech = m.roles.find((r) => r.name === "Technician");
    expect(tech).toMatchObject({ isCustom: true, isSystem: true, baseRole: "Employee" });
    for (const n of ["Technical Manager", "Quality Manager", "Operations Manager", "Sales Representative", "HSE Officer"]) {
      expect(m.roles.some((r) => r.name === n && r.isSystem)).toBe(true);
    }
    await roles.getRolePermissionMatrix(); // idempotent
    const [{ n }] = await admin`SELECT count(*)::int AS n FROM custom_roles WHERE company_id = ${co} AND name = 'Technician'`;
    expect(n).toBe(1);
  });

  it("will not delete or rename a permanent role, but edits its permissions", async () => {
    const m = await roles.getRolePermissionMatrix();
    const tm = m.roles.find((r) => r.name === "Technical Manager");
    expect((await roles.deleteCustomRoleAction(tm.id)).error).toMatch(/permanent/i);
    const renamed = await roles.updateCustomRoleAction(null, form({ id: tm.id, name: "Tech Lead", baseRole: "Manager", description: "" }));
    expect(renamed.error).toMatch(/cannot be renamed/i);
    expect((await roles.setRolePermissionsAction("Technical Manager", ["FINANCE_WRITE_ROLES"])).success).toBe(true);
    const after = await roles.getRolePermissionMatrix();
    expect(after.roles.find((r) => r.name === "Technical Manager").keys).toEqual(["FINANCE_WRITE_ROLES"]);
  });

  it("will not change SuperAdmin", async () => {
    expect((await roles.setRolePermissionsAction("SuperAdmin", [])).error).toMatch(/cannot be changed/i);
  });

  it("creates, renames and deletes a custom role", async () => {
    await roles.getRolePermissionMatrix();
    expect((await roles.createCustomRoleAction(null, form({ name: "Site Supervisor", baseRole: "Employee", description: "Crew lead" }))).success).toBe(true);
    let m = await roles.getRolePermissionMatrix();
    const ss = m.roles.find((r) => r.name === "Site Supervisor");
    expect(ss).toMatchObject({ isCustom: true, isSystem: false });
    expect((await roles.updateCustomRoleAction(null, form({ id: ss.id, name: "Crew Lead", baseRole: "Employee", description: "" }))).success).toBe(true);
    expect((await roles.deleteCustomRoleAction(ss.id)).success).toBe(true);
    m = await roles.getRolePermissionMatrix();
    expect(m.roles.some((r) => r.name === "Crew Lead")).toBe(false);
  });
});
