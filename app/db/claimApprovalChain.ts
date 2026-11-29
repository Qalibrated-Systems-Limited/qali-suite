import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "./client";

/**
 * Claims and advances are approved in three steps (claims_pass_line_manager_cfo_and_md):
 *
 *   1. the claimant's LINE MANAGER — their reporting manager on the employee
 *      record; with none recorded, a Manager or HR Manager;
 *   2. the CFO — or, where the company has no active CFO, the Finance Manager;
 *   3. the MANAGING DIRECTOR — or, where there is none, an Admin.
 *
 * Admin and SuperAdmin may sign any step. One person signs one step, and
 * nobody signs their own claim.
 */

export type Stage = "line" | "cfo" | "md";
export const STAGE_LABEL: Record<Stage, string> = { line: "Line manager", cfo: "CFO", md: "Managing Director" };

interface ClaimChainFacts {
  id: string;
  status: string;
  employee_user_id: string | null;
  submitted_by_id: string | null;
  line_approved_by_id: string | null;
  line_approved_at: Date | null;
  cfo_approved_by_id: string | null;
  cfo_approved_at: Date | null;
  line_manager_user_id: string | null;
  line_manager_name: string | null;
}

export async function claimFacts(tx: Tx, claimId: string): Promise<ClaimChainFacts | null> {
  const [c] = (await tx.execute(sql`
    SELECT c.id::text AS id, c.status::text AS status, c.employee_user_id, c.submitted_by_id,
           c.line_approved_by_id, c.line_approved_at, c.cfo_approved_by_id, c.cfo_approved_at,
           mgr.user_id AS line_manager_user_id,
           NULLIF(trim(concat_ws(' ', mgr.first_name, mgr.last_name)), '') AS line_manager_name
      FROM employee_claims c
      LEFT JOIN employees e ON e.id = c.employee_id
      LEFT JOIN employees mgr ON mgr.id = e.manager_id
     WHERE c.id = ${claimId}::uuid
  `)) as unknown as ClaimChainFacts[];
  return c ?? null;
}

export function stageOf(c: Pick<ClaimChainFacts, "line_approved_at" | "cfo_approved_at">): Stage {
  if (!c.line_approved_at) return "line";
  if (!c.cfo_approved_at) return "cfo";
  return "md";
}

/** Active people in this company holding an assigned or base role. */
async function holders(tx: Tx, companyId: string, roles: string[]) {
  const rows = (await tx.execute(sql`
    SELECT u.id
      FROM user_company_access a JOIN users u ON u.id = a.user_id
      LEFT JOIN custom_roles cr ON cr.company_id = a.company_id AND lower(cr.name) = lower(COALESCE(a.role, u.role))
     WHERE a.company_id = ${companyId}::uuid AND a.status = 'active'
       AND (lower(COALESCE(a.role, u.role)) IN (${sql.join(roles.map((r) => sql`${r.toLowerCase()}`), sql`, `)}))
  `)) as unknown as Array<{ id: string }>;
  return rows.map((r) => String(r.id));
}

/** The people who may sign the claim's current step (for the button and notifications). */
export async function approversFor(tx: Tx, companyId: string, c: ClaimChainFacts): Promise<{ stage: Stage; userIds: string[]; label: string }> {
  const stage = stageOf(c);
  if (stage === "line") {
    if (c.line_manager_user_id) {
      return { stage, userIds: [String(c.line_manager_user_id)], label: c.line_manager_name ?? "the line manager" };
    }
    return { stage, userIds: await holders(tx, companyId, ["Manager", "HR Manager"]), label: "a Manager (no line manager is recorded)" };
  }
  if (stage === "cfo") {
    const cfo = await holders(tx, companyId, ["CFO"]);
    if (cfo.length) return { stage, userIds: cfo, label: "the CFO" };
    return { stage, userIds: await holders(tx, companyId, ["Finance Manager"]), label: "the Finance Manager (no CFO is set up)" };
  }
  const md = await holders(tx, companyId, ["Managing Director"]);
  if (md.length) return { stage, userIds: md, label: "the Managing Director" };
  return { stage, userIds: await holders(tx, companyId, ["Admin"]), label: "an Admin (no Managing Director is set up)" };
}

/** Why this person may not sign now, or null if they may. */
export async function cannotSign(
  tx: Tx,
  companyId: string,
  c: ClaimChainFacts,
  user: { id?: string | null; role?: string | null },
): Promise<string | null> {
  const me = String(user.id ?? "");
  if (c.status !== "submitted") return `This claim is ${c.status.replace(/_/g, " ")}, not waiting for approval.`;
  if (me && (me === c.employee_user_id || me === c.submitted_by_id)) return "You cannot approve your own claim.";
  if (me && (me === c.line_approved_by_id || me === c.cfo_approved_by_id)) {
    return "You have already signed an earlier step; a different person signs this one.";
  }
  if (["SuperAdmin", "Admin"].includes(String(user.role))) return null;
  const { userIds, label } = await approversFor(tx, companyId, c);
  return userIds.includes(me) ? null : `Waiting for ${label}.`;
}
