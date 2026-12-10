"use server";

import { randomBytes, createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { anyOf } from "../repositories/sqlHelpers";
import { revalidatePath } from "next/cache";
import { withAuthorizedTenant } from "../tenant";
import { userMessage } from "../errors";
import { HELPDESK_WRITE_ROLES, INVOICE_WRITE_ROLES, STOCK_REQUEST_APPROVE_ROLES, PROCUREMENT_ROLES, FINANCE_WRITE_ROLES, FLEET_WRITE_ROLES } from "@/lib/utils/role-gates";
import { holdsGate } from "../assigneeAccess";
import { technicalStanding, listTechnicalPeople } from "../technicalAccess";
import { deskOf, supportStanding, supportPeople, type Desk } from "../supportDesk";
import * as notifications from "../repositories/notifications";
import * as hd from "../repositories/helpdesk";
import * as sd from "../repositories/serviceDesk";
import {
  PRIORITY_RANK,
  BILLING_CLASSES,
  DEPARTMENT_KINDS,
  billingClass,
  isBillable,
  priorityCode,
  statusLabel,
  suggestedBillingClass,
  HOLD_STATUSES,
} from "@/lib/service-desk";

/**
 * The service desk: one ticket from request to invoice.
 *
 * Five rules it enforces —
 *   no ticket, no work · one owner at a time · the client closes it ·
 *   everything lands in the report · closed means billed or justified.
 *
 * Who may do what (the proposal's "Who does what"):
 *   Service desk (HELPDESK_WRITE_ROLES) logs, categorises, keeps the client
 *     informed; cannot assign a technician or close without the client.
 *   Technician logs what reached them directly, takes unassigned tickets up to
 *     the self-assign priority, works, escalates, resolves; cannot assign
 *     others, approve their own report, set the billing class or close.
 *   Technical manager sees all, assigns, reassigns, routes, approves quotes
 *     over the threshold and reports, sets the billing class.
 *   Departments act on their sub-tasks only.
 *   Finance invoices.
 */

type Tx = Parameters<Parameters<typeof withAuthorizedTenant>[1]>[0];
type U = { id?: string | null; name?: string | null; role?: string | null };

const actor = (u: U) => ({ id: u?.id ? String(u.id) : null, name: u?.name || "Unknown" });
const DESK = HELPDESK_WRITE_ROLES as unknown as string[];
const ok = (message: string, extra: Record<string, unknown> = {}) => ({ success: true as const, message, ...extra });
const bad = (err: unknown) => ({ success: false as const, error: userMessage(err) });

class SdError extends Error {}
const refuse = (msg: string): never => {
  throw new SdError(msg);
};

function bump() {
  revalidatePath("/dashboard/technical/tickets");
  revalidatePath("/dashboard/support");
  revalidatePath("/dashboard/helpdesk");
  revalidatePath("/dashboard/tasks");
}

/**
 * What this person may do at a desk. On the Technical desk: the technical
 * manager and the technicians; on the Support desk: the desk managers and the
 * support agents. `desk` (boolean) is the help desk's own logging authority.
 */
async function standingOf(tx: Tx, user: U, companyId: string, which: Desk = "technical") {
  const s = which === "support" ? await supportStanding(tx, user, companyId) : await technicalStanding(tx, user, companyId);
  const desk = await holdsGate(tx, user, companyId, DESK);
  return { ...s, desk, isAdmin: ["Admin", "SuperAdmin"].includes(String(user.role)), which };
}

const managerWord = (which: Desk) => (which === "support" ? "support desk manager" : "technical manager");

async function peopleFor(tx: Tx, which: Desk) {
  return which === "support" ? supportPeople(tx) : listTechnicalPeople(tx);
}

async function ticketOr404(tx: Tx, id: string) {
  const t = await sd.getTicket(tx, id);
  if (!t) refuse("Ticket not found.");
  return t as Record<string, unknown>;
}

async function managers(tx: Tx, which: Desk = "technical") {
  return (await peopleFor(tx, which)).filter((p) => p.isManager);
}

/** Users holding a named (custom) role here, e.g. "Managing Director". */
async function holdersOf(tx: Tx, roleNames: string[]) {
  return (await tx.execute(sql`
    SELECT u.id, u.name FROM users u
      JOIN user_company_access a ON a.user_id = u.id AND a.status = 'active'
       AND a.company_id = NULLIF(current_setting('app.company_id', true), '')::uuid
     WHERE lower(COALESCE(a.role, u.role)) = ${anyOf(roleNames.map((r) => r.toLowerCase()), "text[]")}
  `)) as unknown as Array<{ id: string; name: string }>;
}

async function notify(tx: Tx, companyId: string, to: Array<string | null | undefined>, title: string, body: string, href: string, exceptId?: string | null) {
  const ids = [...new Set(to.filter((x): x is string => Boolean(x) && x !== exceptId))];
  if (!ids.length) return;
  await notifications.createMany(
    tx,
    ids.map((userId) => ({ companyId, userId, type: "approval_request" as const, title, body, href })),
  );
}

const deskPath = (which: Desk) => (which === "support" ? "/dashboard/support" : "/dashboard/technical/tickets");
const link = (id: string, which: Desk = "technical") => `${deskPath(which)}?ticket=${id}`;

async function emailClient(to: string, subject: string, heading: string, rows: Array<[string, string]>, note: string, ctaUrl?: string, ctaLabel?: string) {
  if (!to || !/@/.test(to)) return;
  try {
    const { sendInternalNotificationEmail } = await import("@/lib/email");
    await sendInternalNotificationEmail({ to, subject, label: "Service desk", heading, rows, note, ctaUrl, ctaLabel });
  } catch (err) {
    console.error("[service-desk] email failed", err);
  }
}

const APP_URL = () => process.env.APP_URL || "http://localhost:3000";

// ── Reads ──────────────────────────────────────────────────────────────────

export async function getServiceDesk(which: Desk = "technical") {
  try {
    return await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const me = await standingOf(tx, user, companyId, which);
      const people = await peopleFor(tx, which);
      const technicalIds = which === "technical" ? people.map((p) => p.id) : (await listTechnicalPeople(tx)).map((p) => p.id);
      const [tickets, settings, contracts, parties] = await Promise.all([
        which === "technical" ? sd.listTickets(tx, technicalIds) : sd.listSupportTickets(tx, technicalIds),
        sd.getSettings(tx, companyId),
        sd.listContracts(tx),
        tx.execute(sql`SELECT id::text, name, email FROM parties WHERE is_customer AND is_active ORDER BY name LIMIT 2000`),
      ]);
      const load = new Map<string, number>();
      for (const t of tickets) {
        if (t.assigned_to_user_id && !["closed", "invoiced", "closed_non_billable", "cancelled"].includes(String(t.status))) {
          load.set(String(t.assigned_to_user_id), (load.get(String(t.assigned_to_user_id)) ?? 0) + 1);
        }
      }
      // Who is on leave today, so the manager does not assign to them.
      const away = (await tx.execute(sql`
        SELECT e.user_id FROM leave_requests l JOIN employees e ON e.id = l.employee_id
         WHERE l.status::text = 'approved' AND current_date BETWEEN l.from_date AND l.to_date AND e.user_id IS NOT NULL
      `)) as unknown as Array<{ user_id: string }>;
      const onLeave = new Set(away.map((a) => String(a.user_id)));
      return {
        success: true as const,
        desk: which,
        me: { id: String(user.id), name: user.name, ...me, canInvoice: which === "technical" && (await holdsGate(tx, user, companyId, INVOICE_WRITE_ROLES)) },
        tickets: tickets.map(shape),
        people: people.map((p) => ({ ...p, open: load.get(p.id) ?? 0, onLeave: onLeave.has(p.id) })),
        settings,
        contracts: contracts.map(shapeRow),
        customers: parties as unknown as Array<{ id: string; name: string; email: string | null }>,
      };
    });
  } catch (err) {
    return { ...bad(err), tickets: [], people: [], contracts: [], customers: [] };
  }
}

function shapeRow(r: Record<string, unknown>) {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) o[k] = v instanceof Date ? v.toISOString() : v;
  return o;
}
function shape(r: Record<string, unknown>) {
  return shapeRow(r);
}

export async function getServiceTicket(id: string) {
  try {
    return await withAuthorizedTenant([], async (tx) => {
      const t = await ticketOr404(tx, id);
      const thread = await sd.ticketThread(tx, id);
      const extra = (await tx.execute(sql`
        SELECT (SELECT quote_number FROM quotes WHERE id = ${t.quote_id ?? null}::uuid) AS quote_number,
               (SELECT invoice_number FROM invoices WHERE id = ${t.invoice_id ?? null}::uuid) AS invoice_number
      `)) as unknown as Array<{ quote_number: string | null; invoice_number: string | null }>;
      return {
        success: true as const,
        ticket: shape(t),
        comments: thread.comments.map(shapeRow),
        history: thread.history.map(shapeRow),
        links: thread.links.map(shapeRow),
        quoteNumber: extra[0]?.quote_number ?? null,
        invoiceNumber: extra[0]?.invoice_number ?? null,
      };
    });
  } catch (err) {
    return bad(err);
  }
}

export async function getServiceDashboard(which: Desk = "technical") {
  try {
    return await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const me = await standingOf(tx, user, companyId, which);
      if (!me.isManager && !me.isAdmin) refuse(`The dashboard is for the ${managerWord(which)}.`);
      const technicalIds = (await listTechnicalPeople(tx)).map((p) => p.id);
      const d = await sd.dashboard(tx, which, technicalIds);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(d)) out[k] = Array.isArray(v) ? v.map((r) => shapeRow(r as Record<string, unknown>)) : v;
      return { success: true as const, ...out };
    });
  } catch (err) {
    return bad(err);
  }
}

// ── 1–2. Request raised, ticket logged ─────────────────────────────────────

export async function logServiceTicket(input: {
  title: string;
  description?: string;
  partyId?: string | null;
  customerName?: string;
  requesterName?: string;
  requesterEmail?: string;
  site?: string;
  assetRef?: string;
  ticketType?: string;
  priority?: string;
  channel?: string;
  takeIt?: boolean;
  desk?: Desk;
  department?: string;
}) {
  try {
    const title = String(input.title ?? "").trim();
    if (title.length < 3) return { success: false as const, error: "Say in a few words what the request is." };
    const r = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const which: Desk = input.desk === "support" ? "support" : "technical";
      const me = await standingOf(tx, user, companyId, which);
      // Anyone at the desk logs; a technician or agent logs what reached them directly.
      if (!me.desk && !me.isTechnician && !me.isManager) refuse("Ask the service desk to log this request.");
      const settings = await sd.getSettings(tx, companyId);
      const priority = ["critical", "high", "medium", "low"].includes(String(input.priority)) ? String(input.priority) : "medium";
      let customerName = String(input.customerName ?? "").trim();
      let requesterEmail = String(input.requesterEmail ?? "").trim();
      let coverage: { id: string; kind: string; reference: string } | null = null;
      if (input.partyId) {
        const [p] = (await tx.execute(sql`SELECT name, email FROM parties WHERE id = ${input.partyId}::uuid`)) as unknown as Array<{ name: string; email: string | null }>;
        if (!p) refuse("Choose the client from the list.");
        customerName = p.name;
        if (!requesterEmail && p.email) requesterEmail = p.email;
        coverage = await sd.findCoverage(tx, input.partyId!, String(input.site ?? ""), String(input.assetRef ?? ""));
      }
      const channel = me.desk ? String(input.channel || "manual") : me.isTechnician && !me.isManager ? "technician" : String(input.channel || "manual");

      const created = await hd.createTicket(tx, {
        companyId,
        title,
        description: input.description,
        priority,
        source: channel,
        department: which === "technical" ? "Technical" : String(input.department || "Support").trim() || "Support",
        customerName,
        requesterName: input.requesterName,
        requesterEmail,
        ticketType: input.ticketType || "service_request",
        createdById: user.id ? String(user.id) : null,
        createdByName: user.name || "Unknown",
      });
      const number = created.ticketNumber;
      await tx.execute(sql`
        UPDATE helpdesk_tickets SET party_id = ${input.partyId || null}::uuid,
               site = ${String(input.site ?? "").trim()}, asset_ref = ${String(input.assetRef ?? "").trim()},
               coverage = ${coverage ? coverage.kind : "none"}, contract_id = ${coverage?.id ?? null}::uuid,
               coverage_ref = ${coverage?.reference ?? ""}
         WHERE id = ${created.id}::uuid
      `);
      let t = await ticketOr404(tx, created.id);

      // A technician who took the request directly may take it on, within
      // the self-assign limit; above it, the manager assigns.
      let took = false;
      if (input.takeIt && me.isTechnician) {
        const allowed = me.isManager || PRIORITY_RANK[priority as "low"] <= PRIORITY_RANK[settings.selfAssignMax as "low"];
        if (allowed) {
          await sd.moveTo(tx, t, "assigned", actor(user), {
            assigned_to_user_id: String(user.id),
            assignee_name: user.name || "",
            self_assigned: !me.isManager,
          }, `Logged and taken by the ${which === "support" ? "agent" : "technician"} who received it`);
          took = true;
          t = await ticketOr404(tx, created.id);
        }
      }
      const mgrs = await managers(tx, which);
      await notify(
        tx,
        companyId,
        mgrs.map((m) => m.id),
        `${number} logged${took ? ` and taken by ${user.name}` : ""} — ${priorityCode(priority)}`,
        `${customerName ? `${customerName}: ` : ""}${title}${coverage ? ` · ${coverage.kind} ${coverage.reference}` : ""}`,
        link(created.id, which),
        String(user.id),
      );
      await emailClient(
        requesterEmail,
        `[${number}] We have your request: ${title}`,
        `Your request is logged as ${number}`,
        [
          ["Ticket", number],
          ["Priority", priorityCode(priority)],
          ["Request", title],
        ],
        `Please quote ${number} in any reply so it reaches the same ticket.${settings.supportEmail ? ` Write to ${settings.supportEmail}.` : ""}`,
      );
      return { id: created.id, number, coverage, took };
    });
    bump();
    return ok(
      `${r.number} logged${r.coverage ? ` — client has an active ${r.coverage.kind} (${r.coverage.reference})` : ""}${r.took ? " and assigned to you" : ""}`,
      { ticketId: r.id, ticketNumber: r.number },
    );
  } catch (err) {
    return bad(err);
  }
}

// ── 3. Triage and assign (manager) · 4. Self-assign (technician) ───────────

export async function triageServiceTicket(id: string, input: { priority?: string; ticketType?: string; assigneeId?: string | null; reason?: string }) {
  try {
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      const which = deskOf(t);
      const me = await standingOf(tx, user, companyId, which);
      if (!me.isManager) refuse(`Only the ${managerWord(which)} assigns tickets.`);
      if (["closed", "invoiced", "closed_non_billable", "cancelled"].includes(String(t.status))) refuse("This ticket is closed.");
      const patch: Record<string, unknown> = {};
      if (input.priority && input.priority !== t.priority) {
        if (!["critical", "high", "medium", "low"].includes(input.priority)) refuse("Choose a priority.");
        patch.priority = input.priority;
        const h = await hd.slaHoursFor(tx, input.priority);
        const from = new Date(String(t.created_at));
        patch.response_due_at = new Date(from.getTime() + h.resp * 3600_000);
        patch.resolution_due_at = new Date(from.getTime() + h.res * 3600_000);
      }
      if (input.ticketType) patch.ticket_type = input.ticketType;
      let status = ["new", "reopened"].includes(String(t.status)) ? "triaged" : String(t.status);
      let note: string | null = input.reason?.trim() || null;
      if (input.assigneeId !== undefined) {
        const reassigning = Boolean(t.assigned_to_user_id) && t.assigned_to_user_id !== input.assigneeId;
        if (reassigning && !note) refuse("Say why it is being reassigned.");
        if (input.assigneeId) {
          const p = (await peopleFor(tx, which)).find((x) => x.id === input.assigneeId);
          if (!p) refuse(`Choose someone from the ${which === "support" ? "support" : "technical"} team.`);
          patch.assigned_to_user_id = p!.id;
          patch.assignee_name = p!.name;
          patch.self_assigned = false;
          if (["new", "triaged", "reopened"].includes(String(t.status))) status = "assigned";
          note = `${reassigning ? `Reassigned from ${t.assignee_name} to ${p!.name}` : `Assigned to ${p!.name}`}${input.reason?.trim() ? ` — ${input.reason.trim()}` : ""}`;
          await notify(tx, companyId, [p!.id], `${t.ticket_number} assigned to you — ${priorityCode(String(patch.priority ?? t.priority))}`, String(t.title), link(id, which), String(user.id));
        } else {
          patch.assigned_to_user_id = null;
          patch.assignee_name = "";
          status = "triaged";
          note = `Returned to the queue${input.reason?.trim() ? ` — ${input.reason.trim()}` : ""}`;
        }
      }
      await sd.moveTo(tx, t, status, actor(user), patch, note);
      if (note && status === String(t.status)) await sd.logHistory(tx, companyId, id, actor(user), "assigned", { note });
      return `${t.ticket_number}: ${note ?? statusLabel(status)}`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

export async function selfAssignServiceTicket(id: string) {
  try {
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      const which = deskOf(t);
      const me = await standingOf(tx, user, companyId, which);
      if (!me.isTechnician) refuse(`Only the ${which === "support" ? "support" : "technical"} team takes tickets from the queue.`);
      if (t.assigned_to_user_id) refuse(`${t.ticket_number} is already with ${t.assignee_name}.`);
      if (!["new", "triaged", "reopened"].includes(String(t.status))) refuse("Only queued tickets can be taken.");
      const settings = await sd.getSettings(tx, companyId);
      if (!me.isManager && PRIORITY_RANK[String(t.priority) as "low"] > PRIORITY_RANK[settings.selfAssignMax as "low"]) {
        refuse(`${priorityCode(String(t.priority))} tickets are assigned by the ${managerWord(which)}.`);
      }
      await sd.moveTo(tx, t, "assigned", actor(user), {
        assigned_to_user_id: String(user.id),
        assignee_name: user.name || "",
        self_assigned: !me.isManager,
      }, `Taken from the queue by ${user.name}`);
      // The manager is told, and can override.
      await notify(tx, companyId, (await managers(tx, which)).map((m) => m.id), `${user.name} took ${t.ticket_number}`, `${t.title} — reassign it from the desk if needed.`, link(id, which), String(user.id));
      return `${t.ticket_number} is yours`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

/** The assignee (or the manager) is working this ticket. */
async function requireWorker(tx: Tx, user: U, companyId: string, t: Record<string, unknown>) {
  const me = await standingOf(tx, user, companyId, deskOf(t));
  if (me.isManager) return me;
  if (String(t.assigned_to_user_id ?? "") !== String(user.id)) refuse(`${t.ticket_number} is assigned to ${t.assignee_name || "nobody yet"}.`);
  return me;
}

// ── 5/8. Work ──────────────────────────────────────────────────────────────

export async function startServiceWork(id: string) {
  try {
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      await requireWorker(tx, user, companyId, t);
      if (!t.assigned_to_user_id) refuse("Assign the ticket first.");
      if (!["assigned", "reopened", "on_hold_client", "pending", "escalated", "triaged"].includes(String(t.status))) {
        refuse(`A ticket that is ${statusLabel(String(t.status)).toLowerCase()} cannot be started.`);
      }
      if (String(t.status) === "on_hold_department" || (await sd.openBlockingLinks(tx, id, DEPARTMENT_KINDS.map((d) => d.value))).length) {
        refuse("Departments still have open sub-tasks on this ticket.");
      }
      await sd.moveTo(tx, t, "in_progress", actor(user));
      return `${t.ticket_number} in progress`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

export async function holdForClient(id: string, reason: string) {
  try {
    if (!reason?.trim()) return { success: false as const, error: "Say what the client needs to do or provide." };
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      await requireWorker(tx, user, companyId, t);
      await sd.moveTo(tx, t, "on_hold_client", actor(user), { hold_reason: reason.trim() }, reason.trim());
      return `${t.ticket_number} on hold — waiting for the client (SLA paused)`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

// ── 8a. Escalate to a department ──────────────────────────────────────────

const DEPARTMENT_GATES: Record<string, readonly string[]> = {
  stores: STOCK_REQUEST_APPROVE_ROLES,
  procurement: PROCUREMENT_ROLES,
  resources: STOCK_REQUEST_APPROVE_ROLES,
  fleet: FLEET_WRITE_ROLES,
  finance: FINANCE_WRITE_ROLES,
};

export async function escalateToDepartment(id: string, input: { kind: string; title: string; refNumber?: string; note?: string }) {
  try {
    const kind = DEPARTMENT_KINDS.find((d) => d.value === input.kind);
    if (!kind) return { success: false as const, error: "Choose what is needed." };
    if (!input.title?.trim()) return { success: false as const, error: "Say what is needed." };
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      await requireWorker(tx, user, companyId, t);
      if (["pending_review", "pending_client", "closed", "invoiced", "closed_non_billable", "cancelled"].includes(String(t.status))) {
        refuse("Escalate while the work is open.");
      }
      await sd.addLink(tx, companyId, id, {
        kind: kind.value,
        department: kind.department,
        title: input.title.trim(),
        refNumber: input.refNumber?.trim(),
        note: input.note?.trim(),
      }, actor(user));
      await sd.moveTo(tx, t, "on_hold_department", actor(user), { hold_reason: `${kind.department}: ${input.title.trim()}` }, `Waiting on ${kind.department}`);
      // The department hears about it; the vendor case is the manager's.
      const gate = DEPARTMENT_GATES[kind.value];
      if (gate) {
        const holders = (await tx.execute(sql`
          SELECT u.id FROM users u JOIN user_company_access a ON a.user_id = u.id AND a.status = 'active'
             AND a.company_id = NULLIF(current_setting('app.company_id', true), '')::uuid
           LEFT JOIN custom_roles cr ON cr.company_id = a.company_id AND lower(cr.name) = lower(COALESCE(a.role, u.role))
           WHERE COALESCE(cr.base_role, COALESCE(a.role, u.role)) = ${anyOf([...gate].filter((r) => !["SuperAdmin", "Admin"].includes(r)), "text[]")}
        `)) as unknown as Array<{ id: string }>;
        await notify(tx, companyId, holders.map((h) => h.id), `${t.ticket_number} needs ${kind.department}`, `${input.title.trim()} — ${t.title}`, link(id, deskOf(t)), String(user.id));
      } else {
        await notify(tx, companyId, (await managers(tx, deskOf(t))).map((m) => m.id), `${t.ticket_number} escalated to the vendor`, input.title.trim(), link(id, deskOf(t)), String(user.id));
      }
      return `${t.ticket_number} on hold — waiting on ${kind.department} (SLA paused)`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

/**
 * A department marks its sub-task done (or cancels it). When the last open
 * department sub-task closes, the ticket returns to In progress by itself.
 */
export async function completeSubTask(linkId: string, input: { outcome: "done" | "cancelled"; refNumber?: string; note?: string }) {
  try {
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const l = await sd.getLink(tx, linkId);
      if (!l) refuse("Sub-task not found.");
      if (l!.status !== "open") refuse("This sub-task is already closed.");
      const t = await ticketOr404(tx, String(l!.ticket_id));
      const me = await standingOf(tx, user, companyId, deskOf(t));
      const gate = DEPARTMENT_GATES[String(l!.kind)];
      const allowed =
        me.isManager ||
        (gate && (await holdsGate(tx, user, companyId, gate))) ||
        (String(l!.kind) === "vendor" && String(t.assigned_to_user_id) === String(user.id));
      if (!allowed) refuse(`This sub-task is for ${l!.department}.`);
      await sd.closeLink(tx, linkId, input.outcome, actor(user), input.refNumber?.trim(), input.note?.trim());
      await sd.logHistory(tx, companyId, String(t.id), actor(user), "sub_task_" + input.outcome, {
        note: `${l!.department}: ${l!.title}${input.refNumber ? ` (${input.refNumber})` : ""}${input.note ? ` — ${input.note}` : ""}`,
      });
      let released = false;
      if (String(t.status) === "on_hold_department" && !(await sd.openBlockingLinks(tx, String(t.id), DEPARTMENT_KINDS.map((d) => d.value))).length) {
        await sd.moveTo(tx, t, "in_progress", actor(user), { hold_reason: "" }, "Departments done — back to the technician");
        released = true;
      }
      await notify(tx, companyId, [String(t.assigned_to_user_id ?? "")],
        `${t.ticket_number}: ${l!.department} ${input.outcome === "done" ? "done" : "cancelled"}`,
        `${l!.title}${released ? " — the ticket is back in progress" : ""}`, link(String(t.id), deskOf(t)), String(user.id));
      return `${l!.title}: ${input.outcome}${released ? ` — ${t.ticket_number} back in progress` : ""}`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

// ── 6–7. Quotation ────────────────────────────────────────────────────────

/** Links a quotation to the ticket; the ticket waits for the client's answer. */
export async function linkQuote(id: string, quoteNumber: string) {
  try {
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      if (deskOf(t) === "support") refuse("Support tickets are not quoted.");
      const me = await standingOf(tx, user, companyId);
      const sales = await holdsGate(tx, user, companyId, INVOICE_WRITE_ROLES);
      if (!me.isManager && !sales && String(t.assigned_to_user_id) !== String(user.id)) refuse("Sales, the technician or the manager links the quote.");
      const [q] = (await tx.execute(sql`
        SELECT id::text, quote_number, total::float8 AS total FROM quotes
         WHERE upper(quote_number) = upper(${quoteNumber.trim()}) OR id::text = ${quoteNumber.trim()}
      `)) as unknown as Array<{ id: string; quote_number: string; total: number }>;
      if (!q) refuse(`No quotation ${quoteNumber} — raise it in Sales → Quotes first.`);
      const settings = await sd.getSettings(tx, companyId);
      const needsApproval = q!.total > settings.quoteThreshold;
      await sd.addLink(tx, companyId, id, {
        kind: "quote",
        department: "Sales",
        title: needsApproval ? `Quotation over ${settings.quoteThreshold.toLocaleString("en-KE")} — needs the technical manager's approval` : "Quotation sent to the client",
        refId: q!.id,
        refNumber: q!.quote_number,
        amount: q!.total,
        note: needsApproval ? "approval_required" : "",
      }, actor(user));
      await sd.moveTo(tx, t, "on_hold_quote", actor(user), { quote_id: q!.id, hold_reason: `Quotation ${q!.quote_number}` }, `Quotation ${q!.quote_number}`);
      if (needsApproval) {
        await notify(tx, companyId, (await managers(tx)).map((m) => m.id), `${q!.quote_number} needs your approval`, `${t.ticket_number}: KES ${q!.total.toLocaleString("en-KE")} is over the limit.`, link(id), String(user.id));
      }
      return `${q!.quote_number} linked — ${t.ticket_number} on hold awaiting ${needsApproval ? "the manager's approval, then " : ""}the client`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

export async function approveQuoteForTicket(linkId: string) {
  try {
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const me = await standingOf(tx, user, companyId);
      if (!me.isManager) refuse("Only the technical manager approves quotes over the limit.");
      const l = await sd.getLink(tx, linkId);
      if (!l || l.kind !== "quote" || l.note !== "approval_required") refuse("This quote does not need approval.");
      await tx.execute(sql`UPDATE helpdesk_ticket_links SET note = ${`Approved by ${user.name}`}, title = 'Quotation approved — sent to the client' WHERE id = ${linkId}::uuid`);
      await sd.logHistory(tx, companyId, String(l!.ticket_id), actor(user), "quote_approved", { note: String(l!.ref_number) });
      return `${l!.ref_number} approved`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

/** Step 7: the client's answer to the quotation. */
export async function recordQuoteDecision(id: string, decision: "accepted" | "declined", detail: string) {
  try {
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const me = await standingOf(tx, user, companyId);
      const sales = await holdsGate(tx, user, companyId, INVOICE_WRITE_ROLES);
      const t = await ticketOr404(tx, id);
      if (!me.isManager && !sales && !me.desk && String(t.assigned_to_user_id) !== String(user.id)) refuse("You cannot record the client's decision.");
      if (String(t.status) !== "on_hold_quote") refuse("The ticket is not waiting on a quotation.");
      const [l] = (await tx.execute(sql`
        SELECT id::text, ref_number, note FROM helpdesk_ticket_links
         WHERE ticket_id = ${id}::uuid AND kind = 'quote' AND status = 'open' ORDER BY created_at DESC LIMIT 1
      `)) as unknown as Array<{ id: string; ref_number: string; note: string }>;
      if (l?.note === "approval_required") refuse("The technical manager must approve this quotation before the client's answer counts.");
      if (decision === "accepted") {
        if (l) await sd.closeLink(tx, l.id, "done", actor(user), undefined, detail ? `Accepted — ${detail}` : "Accepted");
        await sd.moveTo(tx, t, t.assigned_to_user_id ? "in_progress" : "triaged", actor(user), { hold_reason: "" }, `Client accepted ${l?.ref_number ?? "the quotation"}${detail ? ` (${detail})` : ""}`);
        await notify(tx, companyId, [String(t.assigned_to_user_id ?? "")], `${t.ticket_number}: quote accepted — go ahead`, String(t.title), link(id), String(user.id));
        return `${t.ticket_number}: quote accepted, work released`;
      }
      if (!detail?.trim()) refuse("Give the client's reason for declining.");
      if (l) await sd.closeLink(tx, l.id, "cancelled", actor(user), undefined, `Declined — ${detail}`);
      await sd.moveTo(tx, t, "cancelled", actor(user), { cancelled_reason: `Quote declined: ${detail.trim()}`, closed_at: new Date(), hold_reason: "" }, `Quote declined: ${detail.trim()}`);
      return `${t.ticket_number} cancelled — quote declined (the survey report is kept)`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

// ── 9. Resolve and submit · 10. Review ────────────────────────────────────

export async function resolveServiceTicket(id: string, input: { resolutionNotes: string; rootCause?: string; hoursSpent?: number }) {
  try {
    if (!input.resolutionNotes?.trim()) return { success: false as const, error: "Describe the work done." };
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      if (String(t.assigned_to_user_id ?? "") !== String(user.id)) refuse(`Only the assigned ${deskOf(t) === "support" ? "agent" : "technician"} resolves the ticket.`);
      if (!["in_progress", "assigned", "reopened", "escalated", "pending"].includes(String(t.status))) {
        refuse(`A ticket that is ${statusLabel(String(t.status)).toLowerCase()} cannot be resolved.`);
      }
      if ((await sd.openBlockingLinks(tx, id)).length) refuse("Close or cancel the open sub-tasks first.");
      const hours = Math.max(0, Number(input.hoursSpent ?? 0));
      await sd.moveTo(tx, t, "pending_review", actor(user), {
        resolution_notes: input.resolutionNotes.trim(),
        root_cause: (input.rootCause ?? "").trim(),
        hours_spent: hours,
        resolved_at: new Date(),
      }, "Resolved — report submitted for review");
      await notify(tx, companyId, (await managers(tx, deskOf(t))).map((m) => m.id), `${t.ticket_number} resolved — review it`, `${user.name}: ${t.title}`, link(id, deskOf(t)), String(user.id));
      return `${t.ticket_number} submitted for review`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

/**
 * Step 10: the technical manager reviews the report, sets the billing class,
 * and either sends it to the client for confirmation or returns it.
 */
export async function reviewServiceTicket(id: string, input: { decision: "approve" | "return"; billingClass?: string; billingReason?: string; comment?: string }) {
  try {
    const r = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      const which = deskOf(t);
      const me = await standingOf(tx, user, companyId, which);
      if (!me.isManager) refuse(`Only the ${managerWord(which)} reviews resolved tickets.`);
      if (String(t.status) !== "pending_review") refuse("This ticket is not waiting for review.");
      if (String(t.assigned_to_user_id) === String(user.id) && !me.isAdmin) refuse("Someone other than the person who did the work reviews it.");
      if (input.decision === "return") {
        if (!input.comment?.trim()) refuse("Say what needs fixing.");
        await sd.moveTo(tx, t, "in_progress", actor(user), {
          review_comment: input.comment!.trim(),
          returned_count: Number(t.returned_count ?? 0) + 1,
          resolved_at: null,
        }, `Returned: ${input.comment!.trim()}`);
        await notify(tx, companyId, [String(t.assigned_to_user_id)], `${t.ticket_number} returned to you`, input.comment!.trim(), link(id, which), String(user.id));
        return { msg: `${t.ticket_number} returned to ${t.assignee_name}`, token: null as string | null };
      }
      // Support work is internal: no billing class.
      const cls = which === "support" ? null : billingClass(String(input.billingClass ?? ""));
      if (which === "technical" && !cls) refuse("Choose the billing class.");
      if (cls && cls.needsReason && !input.billingReason?.trim()) refuse("Give the reason the survey fee is waived.");
      if (cls && cls.coverage && cls.coverage !== "none" && t.coverage !== cls.coverage) {
        refuse(`This client has no active ${cls!.coverage} recorded for this ticket. Add it under Contracts, or choose another class.`);
      }
      const raw = randomBytes(24).toString("base64url");
      await sd.moveTo(tx, t, "pending_client", actor(user), {
        billing_class: cls ? cls.value : null,
        billing_reason: (input.billingReason ?? "").trim(),
        reviewed_by_id: String(user.id),
        reviewed_by_name: user.name || "",
        reviewed_at: new Date(),
        review_comment: (input.comment ?? "").trim(),
        client_token_hash: createHash("sha256").update(raw).digest("hex"),
        client_confirm_sent_at: new Date(),
        client_reminded_at: null,
      }, cls ? `Approved — ${cls.label}. Sent to the client for confirmation.` : "Approved — sent to the requester for confirmation.");
      // An internal requester confirms in the app as well as by the link.
      if (t.created_by_id && String(t.created_by_id) !== String(user.id)) {
        await notify(tx, companyId, [String(t.created_by_id)], `${t.ticket_number} is resolved — please confirm`, `${t.title}. Confirm it is fixed, or say what is still wrong.`, `/dashboard/helpdesk?ticket=${id}`);
      }
      const url = `${APP_URL()}/service/confirm/${raw}`;
      await emailClient(
        String(t.requester_email ?? ""),
        `[${t.ticket_number}] Please confirm the work is complete`,
        `${t.ticket_number}: is the work complete?`,
        [
          ["Ticket", String(t.ticket_number)],
          ["Request", String(t.title)],
          ["Work done", String(t.resolution_notes ?? "").slice(0, 300)],
        ],
        "Please confirm the work is complete, or tell us what is still wrong and we will reopen it.",
        url,
        "Review and confirm",
      );
      return { msg: `${t.ticket_number} approved — sent to the client for confirmation`, token: raw, email: String(t.requester_email ?? "") };
    });
    bump();
    return ok(r.msg, { confirmUrl: r.token ? `/service/confirm/${r.token}` : null });
  } catch (err) {
    return bad(err);
  }
}

/** Closure once the client has confirmed: billable work waits for the invoice. */
async function closeConfirmed(tx: Tx, t: Record<string, unknown>, by: string, who: { id: string | null; name: string }, auto = false) {
  const billable = isBillable(String(t.billing_class));
  const status = billable ? "closed" : "closed_non_billable";
  await sd.moveTo(tx, t, status, who, {
    client_confirmed_at: new Date(),
    client_confirmed_by: by,
    closed_at: new Date(),
    auto_closed: auto,
    client_token_hash: null,
  }, auto ? "Closed automatically — no reply from the client in the agreed time" : `Confirmed by ${by}`);
  return status;
}

/** The technician or manager records the client signing the job card on site. */
export async function confirmOnSite(id: string, signedBy: string) {
  try {
    if (!signedBy?.trim()) return { success: false as const, error: "Who signed the job card?" };
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      await requireWorker(tx, user, companyId, t);
      if (String(t.status) !== "pending_client") refuse("The ticket is not waiting for the client.");
      const status = await closeConfirmed(tx, t, `${signedBy.trim()} (signed job card on site)`, actor(user));
      return `${t.ticket_number} ${statusLabel(status).toLowerCase()}`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

// ── 13. Invoice or close ──────────────────────────────────────────────────

/** Finance turns the linked quotation into a draft invoice, once. */
export async function invoiceServiceTicket(id: string) {
  try {
    const r = await withAuthorizedTenant([...INVOICE_WRITE_ROLES], async (tx, { user }) => {
      const t = await ticketOr404(tx, id);
      if (String(t.status) !== "closed") refuse("Only a confirmed, billable ticket is invoiced.");
      if (t.invoice_id) refuse("This ticket is already invoiced.");
      if (!t.quote_id) refuse("Link the quotation first, or raise the invoice and link it.");
      const quotes = await import("../repositories/quotes");
      const { invoice } = await quotes.convertQuoteToInvoice(tx, String(t.quote_id), {
        invoiceDate: new Date().toISOString().slice(0, 10),
        notes: `Service desk ticket ${t.ticket_number}. Report attached on the ticket.`,
        createdById: user.id ? String(user.id) : null,
        createdByName: user.name,
        createdByRole: user.role,
      });
      await sd.moveTo(tx, t, "invoiced", actor(user), { invoice_id: invoice.id }, `Draft invoice ${invoice.invoiceNumber}`);
      return { msg: `Draft invoice ${invoice.invoiceNumber} created — review and send it`, invoiceId: invoice.id };
    });
    bump();
    revalidatePath("/dashboard/invoices");
    return ok(r.msg, { invoiceId: r.invoiceId });
  } catch (err) {
    return bad(err);
  }
}

/** An invoice raised some other way, recorded against the ticket. */
export async function linkInvoice(id: string, invoiceNumber: string) {
  try {
    const msg = await withAuthorizedTenant([...INVOICE_WRITE_ROLES], async (tx, { user }) => {
      const t = await ticketOr404(tx, id);
      if (String(t.status) !== "closed") refuse("Only a confirmed, billable ticket is invoiced.");
      const [inv] = (await tx.execute(sql`
        SELECT id::text, invoice_number FROM invoices WHERE upper(invoice_number) = upper(${invoiceNumber.trim()})
      `)) as unknown as Array<{ id: string; invoice_number: string }>;
      if (!inv) refuse(`No invoice ${invoiceNumber}.`);
      await sd.moveTo(tx, t, "invoiced", actor(user), { invoice_id: inv!.id }, `Invoice ${inv!.invoice_number}`);
      return `${t.ticket_number} invoiced on ${inv!.invoice_number}`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

export async function cancelServiceTicket(id: string, reason: string, duplicateOf?: string) {
  try {
    if (!reason?.trim()) return { success: false as const, error: "Give the reason." };
    const msg = await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const t = await ticketOr404(tx, id);
      const me = await standingOf(tx, user, companyId, deskOf(t));
      if (!me.isManager && !me.desk) refuse(`The service desk or the ${managerWord(deskOf(t))} cancels tickets.`);
      if (["closed", "invoiced", "closed_non_billable", "cancelled"].includes(String(t.status))) refuse("This ticket is already closed.");
      let mergedInto: string | null = null;
      if (duplicateOf?.trim()) {
        const [d] = (await tx.execute(sql`SELECT id::text FROM helpdesk_tickets WHERE upper(ticket_number) = upper(${duplicateOf.trim()})`)) as unknown as Array<{ id: string }>;
        if (!d) refuse(`No ticket ${duplicateOf}.`);
        if (d!.id === id) refuse("A ticket cannot duplicate itself.");
        mergedInto = d!.id;
      }
      await sd.moveTo(tx, t, "cancelled", actor(user), {
        cancelled_reason: duplicateOf ? `Duplicate of ${duplicateOf.trim()}: ${reason.trim()}` : reason.trim(),
        closed_at: new Date(),
        merged_into_id: mergedInto,
      }, reason.trim());
      return `${t.ticket_number} cancelled`;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}

// ── Contracts and settings ────────────────────────────────────────────────

export async function saveServiceContract(input: {
  id?: string | null;
  partyId: string;
  kind: string;
  reference: string;
  title?: string;
  scope?: string;
  site?: string;
  assetRef?: string;
  startsOn: string;
  endsOn: string;
  coversParts?: boolean;
  visitsIncluded?: number | null;
  hoursIncluded?: number | null;
  isActive?: boolean;
}) {
  try {
    if (!["contract", "warranty"].includes(input.kind)) return { success: false as const, error: "Contract or warranty?" };
    if (!input.partyId || !input.reference?.trim()) return { success: false as const, error: "Choose the client and give the reference." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startsOn) || !/^\d{4}-\d{2}-\d{2}$/.test(input.endsOn) || input.endsOn < input.startsOn) {
      return { success: false as const, error: "Give a start date and an end date after it." };
    }
    await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const me = await standingOf(tx, user, companyId);
      if (!me.isManager && !me.desk) refuse("The technical manager or the service desk keeps contracts.");
      await sd.saveContract(tx, companyId, {
        id: input.id || null,
        partyId: input.partyId,
        kind: input.kind,
        reference: input.reference.trim(),
        title: (input.title ?? "").trim(),
        scope: (input.scope ?? "").trim(),
        site: (input.site ?? "").trim(),
        assetRef: (input.assetRef ?? "").trim(),
        startsOn: input.startsOn,
        endsOn: input.endsOn,
        coversParts: Boolean(input.coversParts),
        visitsIncluded: input.visitsIncluded ?? null,
        hoursIncluded: input.hoursIncluded ?? null,
        isActive: input.isActive !== false,
      }, actor(user));
    });
    bump();
    return ok(`${input.kind === "warranty" ? "Warranty" : "Contract"} ${input.reference.trim()} saved`);
  } catch (err) {
    return bad(err);
  }
}

export async function saveServiceDeskSettings(input: {
  ticketPrefix: string;
  supportPrefix?: string;
  reminderDays: number;
  autocloseDays: number;
  selfAssignMax: string;
  quoteThreshold: number;
  supportEmail: string;
}) {
  try {
    const s = {
      ticketPrefix: String(input.ticketPrefix ?? "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "") || "QSL-TKT",
      supportPrefix: String(input.supportPrefix ?? "QSL-SUP").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "") || "QSL-SUP",
      reminderDays: Math.floor(Number(input.reminderDays)),
      autocloseDays: Math.floor(Number(input.autocloseDays)),
      selfAssignMax: String(input.selfAssignMax),
      quoteThreshold: Number(input.quoteThreshold),
      supportEmail: String(input.supportEmail ?? "").trim(),
    };
    if (!(s.reminderDays >= 1 && s.autocloseDays >= s.reminderDays && s.autocloseDays <= 60)) {
      return { success: false as const, error: "The reminder comes first; auto-close is later, at most 60 business days." };
    }
    if (!(s.quoteThreshold >= 0)) return { success: false as const, error: "Give a quote approval amount." };
    await withAuthorizedTenant([], async (tx, { user, companyId }) => {
      const me = await standingOf(tx, user, companyId);
      const sup = await standingOf(tx, user, companyId, "support");
      if (!me.isManager && !sup.isManager && !me.isAdmin) refuse("Only a desk manager changes the service desk rules.");
      await sd.saveSettings(tx, companyId, s);
    });
    bump();
    return ok("Service desk rules saved");
  } catch (err) {
    return bad(err);
  }
}

export async function getBillingClasses() {
  return BILLING_CLASSES;
}

export async function suggestBilling(coverage: string) {
  return suggestedBillingClass(coverage);
}

// Kept for screens that ask what a hold means.
export async function isHold(status: string) {
  return HOLD_STATUSES.includes(status);
}

/**
 * The requester confirms or rejects a resolved ticket from inside the app (the
 * emailed link does the same for someone outside).
 */
export async function confirmAsRequester(id: string, input: { approve: boolean; comment?: string; rating?: number | null }) {
  try {
    const msg = await withAuthorizedTenant([], async (tx, { user }) => {
      const t = await ticketOr404(tx, id);
      if (String(t.created_by_id ?? "") !== String(user.id)) refuse("Only the person who raised the ticket confirms it.");
      if (String(t.status) !== "pending_client") refuse("This ticket is not waiting for your confirmation.");
      const { applyClientDecision } = await import("../serviceDeskPublic");
      const r = await applyClientDecision(tx, t, {
        name: String(user.name || "Requester"),
        approve: Boolean(input.approve),
        comment: String(input.comment ?? ""),
        rating: input.rating ?? null,
      });
      if (!r.success) refuse(r.error);
      return r.message;
    });
    bump();
    return ok(msg);
  } catch (err) {
    return bad(err);
  }
}
