"use server";

import { sql } from "drizzle-orm";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { withAuthorizedTenant } from "../tenant";
import { userMessage } from "../errors";
import { ADMIN_ROLES } from "@/lib/utils/role-gates";
import { userRoles } from "@/lib/utils";
import { permissionsByModule } from "@/lib/permission-catalog";
import * as repo from "../repositories/customRoles";
import * as permRepo from "../repositories/rolePermissions";

const ADMIN = ADMIN_ROLES as unknown as string[];

/** Read the tenant's custom roles. Open to anyone who can see settings. */
export async function getCustomRoles() {
  return withAuthorizedTenant([], async (tx, { companyId }) => {
    // The permanent roles (Technician, Inspector…) were only added when the
    // roles page was opened, so a company that never opened it could not
    // pick them when adding or inviting someone. Best-effort: a role that
    // may not write simply reads what is there.
    try {
      await tx.execute(sql`SAVEPOINT ensure_roles`);
      await repo.ensureStandardRoles(tx, companyId);
      await tx.execute(sql`RELEASE SAVEPOINT ensure_roles`);
    } catch {
      await tx.execute(sql`ROLLBACK TO SAVEPOINT ensure_roles`);
    }
    return repo.listCustomRoles(tx, companyId);
  });
}

/** Roles a person can be given here: the active custom and permanent roles. */
export async function getAssignableCustomRoles() {
  return (await getCustomRoles()).filter((r) => r.isActive !== false);
}

const roleSchema = z.object({
  name: z.string().trim().min(2, "Give the role a name of at least 2 characters."),
  baseRole: z.string().min(1, "Pick a base role."),
  description: z.string().trim().max(240).optional().default(""),
});

export async function createCustomRoleAction(prevState, formData) {
  const parsed = roleSchema.safeParse({
    name: formData.get("name"),
    baseRole: formData.get("baseRole"),
    description: formData.get("description") ?? "",
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid role." };
  }
  try {
    await withAuthorizedTenant(ADMIN, (tx, { user, companyId }) =>
      repo.createCustomRole(tx, companyId, {
        ...parsed.data,
        actor: { id: user.id, name: user.name },
      }),
    );
    revalidatePath("/dashboard/settings/roles");
    return { success: true, message: `Role "${parsed.data.name}" created.` };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

export async function updateCustomRoleAction(prevState, formData) {
  const id = String(formData.get("id") ?? "");
  if (!id) return { error: "No role." };
  const parsed = roleSchema.safeParse({
    name: formData.get("name"),
    baseRole: formData.get("baseRole"),
    description: formData.get("description") ?? "",
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid role." };
  }
  try {
    await withAuthorizedTenant(ADMIN, async (tx, { companyId }) => {
      const existing = await repo.getCustomRole(tx, id);
      if (!existing) throw new Error("Role not found.");
      if (
        (existing as { isSystem?: boolean }).isSystem &&
        existing.name.toLowerCase() !== parsed.data.name.toLowerCase()
      ) {
        throw new Error(`"${existing.name}" is a permanent role and cannot be renamed.`);
      }
      // Renaming a role in use would orphan its holders — block it.
      if (
        existing.name.toLowerCase() !== parsed.data.name.toLowerCase() &&
        (await repo.customRoleInUse(tx, companyId, existing.name)) > 0
      ) {
        throw new Error(
          "This role is assigned to people — reassign them before renaming it.",
        );
      }
      await repo.updateCustomRole(tx, id, parsed.data);
    });
    revalidatePath("/dashboard/settings/roles");
    return { success: true, message: "Role updated." };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

/**
 * Everything the permission editor needs: the grouped permission catalogue, and
 * every role (canonical + custom) with the permission keys it effectively holds.
 */
export async function getRolePermissionMatrix() {
  return withAuthorizedTenant([], async (tx, { companyId }) => {
    await repo.ensureStandardRoles(tx, companyId);
    const holders = await repo.roleHolderCounts(tx, companyId);
    const custom = await repo.listCustomRoles(tx, companyId);
    const roleNames = [
      ...userRoles.map((name) => ({ name, isCustom: false, isActive: true, baseRole: name })),
      ...custom.map((c) => ({
        name: c.name,
        isCustom: true,
        isSystem: Boolean(c.isSystem),
        description: c.description ?? "",
        isActive: c.isActive,
        baseRole: c.baseRole,
        id: c.id,
      })),
    ];
    const roles = [];
    for (const r of roleNames) {
      const keys = await permRepo.effectiveKeys(tx, r.name);
      const explicit = await permRepo.hasExplicit(tx, r.name);
      roles.push({ ...r, keys: [...keys], explicit, holders: holders[r.name.toLowerCase()] ?? 0 });
    }
    return { modules: permissionsByModule(), roles };
  });
}

/**
 * The current user's effective permission keys — the resolver enforcement reads.
 * Uses the user's ASSIGNED role (custom name and all), so a custom role's own
 * permission set is honoured, not just its base's.
 */
export async function getMyPermissionKeys() {
  return withAuthorizedTenant([], async (tx, { user, companyId }) => {
    const assigned =
      (await permRepo.assignedRole(tx, String(user.id), companyId)) ?? user.role;
    return [...(await permRepo.effectiveKeys(tx, assigned))];
  });
}

/** Replace a role's permission set (admin only). */
export async function setRolePermissionsAction(roleName: string, keys: string[]) {
  if (!roleName) return { error: "No role." };
  if (String(roleName).toLowerCase() === "superadmin") {
    return { error: "SuperAdmin always holds every permission; it cannot be changed." };
  }
  // An Admin who unticks "Full administrative access" from Admin locks every
  // Admin out of this page — only a SuperAdmin could put it back.
  if (
    String(roleName).toLowerCase() === "admin" &&
    !(Array.isArray(keys) && keys.includes("ADMIN_ROLES"))
  ) {
    return {
      error:
        'Admin must keep "Full administrative access" — without it no Admin could open this page again to undo the change.',
    };
  }
  try {
    await withAuthorizedTenant(ADMIN, (tx, { companyId }) =>
      permRepo.setRoleKeys(tx, companyId, roleName, Array.isArray(keys) ? keys : []),
    );
    revalidatePath("/dashboard/settings/roles");
    return { success: true, message: `Permissions for "${roleName}" saved.` };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

/** Clear a role's overrides so it returns to its base's code defaults. */
export async function resetRolePermissionsAction(roleName: string) {
  if (!roleName) return { error: "No role." };
  if (String(roleName).toLowerCase() === "superadmin") return { error: "SuperAdmin cannot be changed." };
  try {
    await withAuthorizedTenant(ADMIN, (tx) => permRepo.resetRoleKeys(tx, roleName));
    revalidatePath("/dashboard/settings/roles");
    return { success: true, message: `"${roleName}" reset to defaults.` };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

/** Deactivate or reactivate a custom role (admin only). */
export async function setCustomRoleActiveAction(id: string, active: boolean) {
  if (!id) return { error: "No role." };
  try {
    await withAuthorizedTenant(ADMIN, (tx) =>
      permRepo.setCustomRoleActive(tx, id, active),
    );
    revalidatePath("/dashboard/settings/roles");
    return { success: true };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

export async function deleteCustomRoleAction(id: string) {
  if (!id) return { error: "No role." };
  try {
    await withAuthorizedTenant(ADMIN, async (tx, { companyId }) => {
      const existing = await repo.getCustomRole(tx, id);
      if (!existing) return;
      if ((existing as { isSystem?: boolean }).isSystem) {
        throw new Error(`"${existing.name}" is a permanent role. You can change its permissions, but not delete it.`);
      }
      const inUse = await repo.customRoleInUse(tx, companyId, existing.name);
      if (inUse > 0) {
        throw new Error(
          `This role is assigned to ${inUse} ${
            inUse === 1 ? "person" : "people"
          } — reassign them before deleting it.`,
        );
      }
      await repo.deleteCustomRole(tx, id);
    });
    revalidatePath("/dashboard/settings/roles");
    return { success: true };
  } catch (error) {
    return { error: userMessage(error) };
  }
}
