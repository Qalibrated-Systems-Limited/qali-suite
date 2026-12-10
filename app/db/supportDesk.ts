import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "./client";
import { roleAllowed } from "@/lib/permissions";
import { HELPDESK_WRITE_ROLES } from "@/lib/utils/role-gates";
import { holdsGate } from "./assigneeAccess";

/**
 * Which desk a ticket belongs to, and who works the Support desk.
 *
 * The Technical service desk and the Support desk run the same workflow
 * (lib/service-desk.js). A ticket is the Technical desk's when it was logged
 * for Technical or is a calibration or inspection; every other help desk
 * ticket — IT, facilities, finance, HR questions — is Support's.
 *
 * Support is led by the desk managers (Admin, Manager) and worked by its
 * agents: the help desk roles and anyone in an IT / ICT / Support / Customer
 * Service department.
 */

export type Desk = "technical" | "support";

export function deskOf(t: { department?: unknown; ticket_type?: unknown }): Desk {
  return String(t.department ?? "") === "Technical" || ["calibration", "inspection"].includes(String(t.ticket_type ?? ""))
    ? "technical"
    : "support";
}

export const SUPPORT_MANAGE_ROLES = Object.freeze(["SuperAdmin", "Admin", "Manager"]);
export const SUPPORT_DEPARTMENTS = ["it", "ict", "support", "customer service", "it & support", "ict & support"];

export async function supportStanding(tx: Tx, user: { id?: string | null; role?: string | null }, companyId: string) {
  const isManager = await holdsGate(tx, user, companyId, SUPPORT_MANAGE_ROLES);
  const [u] = (await tx.execute(sql`SELECT department FROM users WHERE id = ${String(user.id ?? "")}`)) as unknown as Array<{ department: string | null }>;
  const department = u?.department ?? null;
  const inSupport = SUPPORT_DEPARTMENTS.includes(String(department ?? "").trim().toLowerCase());
  const isAgent = isManager || inSupport || (await holdsGate(tx, user, companyId, HELPDESK_WRITE_ROLES));
  return { isManager, isTechnician: isAgent, department };
}

/** The Support desk's people: agents, and which of them manage. */
export async function supportPeople(tx: Tx) {
  const rows = (await tx.execute(sql`
    SELECT u.id, u.name, u.department,
           COALESCE(cr.base_role, COALESCE(a.role, u.role)) AS role,
           COALESCE(a.role, u.role) AS title
      FROM users u
      JOIN user_company_access a
        ON a.user_id = u.id AND a.status = 'active'
       AND a.company_id = NULLIF(current_setting('app.company_id', true), '')::uuid
      LEFT JOIN custom_roles cr
        ON cr.company_id = a.company_id AND lower(cr.name) = lower(COALESCE(a.role, u.role))
     WHERE COALESCE(u.status, 'active') NOT IN ('inactive', 'Inactive')
     ORDER BY u.name
  `)) as unknown as Array<{ id: string; name: string; department: string | null; role: string; title: string }>;
  return rows
    .map((r) => {
      const isManager = roleAllowed(r.role, SUPPORT_MANAGE_ROLES as unknown as string[]);
      const inSupport = SUPPORT_DEPARTMENTS.includes(String(r.department ?? "").trim().toLowerCase());
      return {
        id: String(r.id),
        name: String(r.name),
        title: String(r.title ?? r.role),
        department: r.department ?? "",
        isManager,
        isTechnician: isManager || inSupport || roleAllowed(r.role, HELPDESK_WRITE_ROLES as unknown as string[]),
      };
    })
    .filter((p) => p.isTechnician);
}
