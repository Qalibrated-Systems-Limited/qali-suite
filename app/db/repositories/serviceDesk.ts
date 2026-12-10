import { sql } from "drizzle-orm";
import { anyOf } from "./sqlHelpers";
import type { Tx } from "../client";
import { HOLD_STATUSES, OPEN_STATUSES } from "@/lib/service-desk";

/**
 * The service desk on top of the help desk's tickets
 * (service_desk_runs_every_ticket_from_request_to_invoice). `tx` is RLS-scoped
 * to the company; who may do what is decided in service-desk-actions.ts.
 */

export type Actor = { id: string | null; name: string };

/** A value for a raw parameter: dates go as ISO text (postgres-js takes no Date here). */
const pv = (v: unknown) => (v instanceof Date ? v.toISOString() : v);

export type SdSettings = {
  ticketPrefix: string;
  supportPrefix: string;
  reminderDays: number;
  autocloseDays: number;
  selfAssignMax: string;
  quoteThreshold: number;
  supportEmail: string;
};

export async function getSettings(tx: Tx, companyId: string): Promise<SdSettings> {
  const [r] = (await tx.execute(sql`
    SELECT sd_ticket_prefix, sd_support_ticket_prefix, sd_reminder_business_days, sd_autoclose_business_days,
           sd_self_assign_max_priority, sd_quote_approval_threshold, sd_support_email
      FROM company_settings WHERE company_id = ${companyId}::uuid
  `)) as unknown as Array<Record<string, unknown>>;
  return {
    ticketPrefix: String(r?.sd_ticket_prefix ?? "QSL-TKT"),
    supportPrefix: String(r?.sd_support_ticket_prefix ?? "QSL-SUP"),
    reminderDays: Number(r?.sd_reminder_business_days ?? 2),
    autocloseDays: Number(r?.sd_autoclose_business_days ?? 5),
    selfAssignMax: String(r?.sd_self_assign_max_priority ?? "medium"),
    quoteThreshold: Number(r?.sd_quote_approval_threshold ?? 100000),
    supportEmail: String(r?.sd_support_email ?? ""),
  };
}

export async function saveSettings(tx: Tx, companyId: string, s: SdSettings) {
  await tx.execute(sql`
    INSERT INTO company_settings (company_id, sd_ticket_prefix, sd_support_ticket_prefix, sd_reminder_business_days,
      sd_autoclose_business_days, sd_self_assign_max_priority, sd_quote_approval_threshold, sd_support_email)
    VALUES (${companyId}::uuid, ${s.ticketPrefix}, ${s.supportPrefix}, ${s.reminderDays}, ${s.autocloseDays},
      ${s.selfAssignMax}, ${s.quoteThreshold}, ${s.supportEmail})
    ON CONFLICT (company_id) DO UPDATE SET
      sd_ticket_prefix = EXCLUDED.sd_ticket_prefix,
      sd_support_ticket_prefix = EXCLUDED.sd_support_ticket_prefix,
      sd_reminder_business_days = EXCLUDED.sd_reminder_business_days,
      sd_autoclose_business_days = EXCLUDED.sd_autoclose_business_days,
      sd_self_assign_max_priority = EXCLUDED.sd_self_assign_max_priority,
      sd_quote_approval_threshold = EXCLUDED.sd_quote_approval_threshold,
      sd_support_email = EXCLUDED.sd_support_email
  `);
}

export async function logHistory(
  tx: Tx,
  companyId: string,
  ticketId: string,
  actor: Actor,
  action: string,
  detail: { from?: string | null; to?: string | null; note?: string | null } = {},
) {
  await tx.execute(sql`
    INSERT INTO helpdesk_history (company_id, ticket_id, user_id, user_name, action, from_value, to_value, note)
    VALUES (${companyId}::uuid, ${ticketId}::uuid, ${actor.id}, ${actor.name}, ${action},
            ${detail.from ?? null}, ${detail.to ?? null}, ${detail.note ?? null})
  `);
}

const TICKET_COLS = sql`
  t.id::text, t.ticket_number, t.title, t.description, t.priority, t.status, t.source, t.ticket_type,
  t.department, t.category_name,
  t.customer_name, t.requester_name, t.requester_email, t.party_id::text, t.site, t.asset_ref,
  t.coverage, t.contract_id::text, t.coverage_ref, t.billing_class, t.billing_reason,
  t.assigned_to_user_id, t.assignee_name, t.self_assigned, t.hold_reason,
  t.response_due_at, t.resolution_due_at, t.first_response_at, t.resolved_at, t.closed_at,
  t.sla_paused_at, t.sla_alerted, t.resolution_notes, t.root_cause, t.hours_spent,
  t.reviewed_by_name, t.reviewed_at, t.review_comment, t.client_confirm_sent_at,
  t.client_reminded_at, t.client_confirmed_at, t.client_confirmed_by, t.client_rejection,
  t.auto_closed, t.reopen_count, t.returned_count, t.quote_id::text, t.invoice_id::text,
  t.cancelled_reason, t.satisfaction_rating, t.created_by_id, t.created_by_name,
  t.created_at, t.updated_at`;

/** The service desk's tickets: logged for Technical, or with someone on the technical team. */
export async function listTickets(tx: Tx, technicalUserIds: string[] = []) {
  return (await tx.execute(sql`
    SELECT ${TICKET_COLS},
           (SELECT count(*)::int FROM helpdesk_ticket_links l
             WHERE l.ticket_id = t.id AND l.status = 'open' AND l.blocks_ticket) AS open_links
      FROM helpdesk_tickets t
     WHERE t.merged_into_id IS NULL
       AND (t.department = 'Technical'
            OR t.ticket_type IN ('calibration', 'inspection')
            OR t.assigned_to_user_id = ${anyOf(technicalUserIds, "text[]")})
     ORDER BY CASE WHEN t.status = ${anyOf(OPEN_STATUSES, "text[]")} THEN 0 ELSE 1 END,
              CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
              t.created_at DESC
     LIMIT 1000
  `)) as unknown as Array<Record<string, unknown>>;
}

/** The Support desk's tickets: every help desk ticket that is not the Technical desk's. */
export async function listSupportTickets(tx: Tx, technicalUserIds: string[] = []) {
  return (await tx.execute(sql`
    SELECT ${TICKET_COLS},
           (SELECT count(*)::int FROM helpdesk_ticket_links l
             WHERE l.ticket_id = t.id AND l.status = 'open' AND l.blocks_ticket) AS open_links
      FROM helpdesk_tickets t
     WHERE t.merged_into_id IS NULL
       AND NOT (t.department = 'Technical'
                OR t.ticket_type IN ('calibration', 'inspection')
                OR (t.assigned_to_user_id IS NOT NULL AND t.assigned_to_user_id = ${anyOf(technicalUserIds.length ? technicalUserIds : ["-"], "text[]")}))
     ORDER BY CASE WHEN t.status = ${anyOf(OPEN_STATUSES, "text[]")} THEN 0 ELSE 1 END,
              CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
              t.created_at DESC
     LIMIT 1000
  `)) as unknown as Array<Record<string, unknown>>;
}

export async function getTicket(tx: Tx, id: string) {
  const [row] = (await tx.execute(sql`
    SELECT ${TICKET_COLS}, t.company_id::text
      FROM helpdesk_tickets t WHERE t.id = ${id}::uuid
  `)) as unknown as Array<Record<string, unknown>>;
  return row ?? null;
}

export async function ticketThread(tx: Tx, id: string) {
  const comments = await tx.execute(sql`
    SELECT id::text, author_name, content, is_internal, created_at
      FROM helpdesk_comments WHERE ticket_id = ${id}::uuid ORDER BY created_at
  `);
  const history = await tx.execute(sql`
    SELECT user_name, action, from_value, to_value, note, occurred_at
      FROM helpdesk_history WHERE ticket_id = ${id}::uuid ORDER BY occurred_at
  `);
  const links = await tx.execute(sql`
    SELECT id::text, kind, department, title, ref_id, ref_number, amount, status, blocks_ticket,
           requested_by_name, done_by_name, done_at, note, created_at
      FROM helpdesk_ticket_links WHERE ticket_id = ${id}::uuid ORDER BY created_at
  `);
  return { comments, history, links } as unknown as {
    comments: Array<Record<string, unknown>>;
    history: Array<Record<string, unknown>>;
    links: Array<Record<string, unknown>>;
  };
}

/** Active contract or warranty for a client today (site/asset match preferred). */
export async function findCoverage(tx: Tx, partyId: string, site = "", assetRef = "") {
  const [row] = (await tx.execute(sql`
    SELECT id::text, kind, reference, title, covers_parts
      FROM service_contracts
     WHERE party_id = ${partyId}::uuid AND is_active
       AND current_date BETWEEN starts_on AND ends_on
     ORDER BY (CASE WHEN ${assetRef} <> '' AND asset_ref ILIKE ${assetRef} THEN 0
                    WHEN ${site} <> '' AND site ILIKE ${site} THEN 1 ELSE 2 END),
              CASE kind WHEN 'warranty' THEN 0 ELSE 1 END, ends_on DESC
     LIMIT 1
  `)) as unknown as Array<{ id: string; kind: string; reference: string; title: string; covers_parts: boolean }>;
  return row ?? null;
}

export async function nextTicketNumber(tx: Tx, companyId: string, prefix: string, at = new Date()) {
  const yymm = `${String(at.getFullYear()).slice(2)}${String(at.getMonth() + 1).padStart(2, "0")}`;
  const [{ n }] = (await tx.execute(sql`
    SELECT next_entry_number(${companyId}::uuid, ${`${prefix}-${yymm}`}) AS n
  `)) as unknown as Array<{ n: string }>;
  return n;
}

/**
 * Moves a ticket to a status. Entering any hold stops the SLA clock; leaving
 * the holds moves the deadlines on by the time it waited.
 */
export async function moveTo(
  tx: Tx,
  ticket: Record<string, unknown>,
  status: string,
  actor: Actor,
  patch: Record<string, unknown> = {},
  note: string | null = null,
) {
  const now = new Date();
  const wasHeld = HOLD_STATUSES.includes(String(ticket.status));
  const holding = HOLD_STATUSES.includes(status);
  let pausedAt: Date | null = ticket.sla_paused_at ? new Date(String(ticket.sla_paused_at)) : null;
  let respDue = ticket.response_due_at ? new Date(String(ticket.response_due_at)) : null;
  let resDue = ticket.resolution_due_at ? new Date(String(ticket.resolution_due_at)) : null;
  if (holding && !pausedAt) pausedAt = now;
  if (!holding && pausedAt) {
    const waited = now.getTime() - pausedAt.getTime();
    if (resDue) resDue = new Date(resDue.getTime() + waited);
    if (respDue && !ticket.first_response_at) respDue = new Date(respDue.getTime() + waited);
    pausedAt = null;
  }
  const firstResponse =
    !ticket.first_response_at && ["in_progress", "on_hold_department", "on_hold_quote", "on_hold_client", "pending_review"].includes(status)
      ? now
      : null;

  const sets = [
    sql`status = ${status}`,
    sql`sla_paused_at = ${pv(pausedAt)}::timestamptz`,
    sql`response_due_at = ${pv(respDue)}::timestamptz`,
    sql`resolution_due_at = ${pv(resDue)}::timestamptz`,
    sql`last_modified_by_id = ${actor.id}`,
    sql`last_modified_by_name = ${actor.name}`,
    sql`updated_at = now()`,
  ];
  if (firstResponse) sets.push(sql`first_response_at = ${pv(firstResponse)}::timestamptz`);
  for (const [k, v] of Object.entries(patch)) {
    sets.push(v instanceof Date ? sql`${sql.identifier(k)} = ${pv(v)}::timestamptz` : sql`${sql.identifier(k)} = ${v as never}`);
  }
  const [row] = (await tx.execute(sql`
    UPDATE helpdesk_tickets SET ${sql.join(sets, sql`, `)} WHERE id = ${String(ticket.id)}::uuid
    RETURNING id::text, ticket_number, title, status, assigned_to_user_id, assignee_name,
              requester_email, requester_name, customer_name, billing_class, created_by_id
  `)) as unknown as Array<Record<string, unknown>>;
  if (!wasHeld || !holding || ticket.status !== status) {
    await logHistory(tx, String(ticket.company_id), String(ticket.id), actor, "status_changed", {
      from: String(ticket.status),
      to: status,
      note,
    });
  }
  return row;
}

export async function addLink(
  tx: Tx,
  companyId: string,
  ticketId: string,
  link: {
    kind: string;
    department?: string;
    title: string;
    refId?: string | null;
    refNumber?: string;
    amount?: number | null;
    blocks?: boolean;
    note?: string;
    status?: string;
  },
  actor: Actor,
) {
  const [row] = (await tx.execute(sql`
    INSERT INTO helpdesk_ticket_links (company_id, ticket_id, kind, department, title, ref_id, ref_number,
      amount, status, blocks_ticket, requested_by_id, requested_by_name, note,
      done_by_name, done_at)
    VALUES (${companyId}::uuid, ${ticketId}::uuid, ${link.kind}, ${link.department ?? ""}, ${link.title},
      ${link.refId ?? null}, ${link.refNumber ?? ""}, ${link.amount ?? null}, ${link.status ?? "open"},
      ${link.blocks ?? true}, ${actor.id}, ${actor.name}, ${link.note ?? ""},
      ${link.status === "done" ? actor.name : ""}, ${link.status === "done" ? new Date().toISOString() : null}::timestamptz)
    RETURNING id::text
  `)) as unknown as Array<{ id: string }>;
  await logHistory(tx, companyId, ticketId, actor, "sub_task", {
    to: link.kind,
    note: `${link.title}${link.refNumber ? ` (${link.refNumber})` : ""}`,
  });
  return row.id;
}

export async function getLink(tx: Tx, id: string) {
  const [row] = (await tx.execute(sql`
    SELECT id::text, ticket_id::text, kind, department, title, ref_id, ref_number, amount, status,
           blocks_ticket, note
      FROM helpdesk_ticket_links WHERE id = ${id}::uuid
  `)) as unknown as Array<Record<string, unknown>>;
  return row ?? null;
}

export async function closeLink(tx: Tx, id: string, status: "done" | "cancelled", actor: Actor, refNumber?: string, note?: string) {
  await tx.execute(sql`
    UPDATE helpdesk_ticket_links
       SET status = ${status}, done_by_name = ${actor.name}, done_at = now(),
           ref_number = CASE WHEN ${refNumber ?? ""} <> '' THEN ${refNumber ?? ""} ELSE ref_number END,
           note = CASE WHEN ${note ?? ""} <> '' THEN ${note ?? ""} ELSE note END
     WHERE id = ${id}::uuid AND status = 'open'
  `);
}

export async function openBlockingLinks(tx: Tx, ticketId: string, kinds?: string[]) {
  const rows = (await tx.execute(sql`
    SELECT id::text, kind FROM helpdesk_ticket_links
     WHERE ticket_id = ${ticketId}::uuid AND status = 'open' AND blocks_ticket
       ${kinds ? sql`AND kind = ${anyOf(kinds, "text[]")}` : sql``}
  `)) as unknown as Array<{ id: string; kind: string }>;
  return rows;
}

/** A client's active contracts and warranties, and every one for the list. */
export async function listContracts(tx: Tx) {
  return (await tx.execute(sql`
    SELECT c.id::text, c.party_id::text, p.name AS party_name, c.kind, c.reference, c.title, c.scope,
           c.site, c.asset_ref, c.starts_on, c.ends_on, c.covers_parts, c.visits_included,
           c.hours_included, c.is_active,
           (SELECT count(*)::int FROM helpdesk_tickets t WHERE t.contract_id = c.id
               AND t.status = 'closed_non_billable') AS visits_used,
           (SELECT COALESCE(sum(t.hours_spent), 0)::float8 FROM helpdesk_tickets t WHERE t.contract_id = c.id
               AND t.status = 'closed_non_billable') AS hours_used
      FROM service_contracts c JOIN parties p ON p.id = c.party_id
     ORDER BY c.is_active DESC, c.ends_on DESC
  `)) as unknown as Array<Record<string, unknown>>;
}

export async function saveContract(
  tx: Tx,
  companyId: string,
  c: {
    id?: string | null;
    partyId: string;
    kind: string;
    reference: string;
    title: string;
    scope: string;
    site: string;
    assetRef: string;
    startsOn: string;
    endsOn: string;
    coversParts: boolean;
    visitsIncluded: number | null;
    hoursIncluded: number | null;
    isActive: boolean;
  },
  actor: Actor,
) {
  if (c.id) {
    await tx.execute(sql`
      UPDATE service_contracts SET party_id = ${c.partyId}::uuid, kind = ${c.kind}, reference = ${c.reference},
        title = ${c.title}, scope = ${c.scope}, site = ${c.site}, asset_ref = ${c.assetRef},
        starts_on = ${c.startsOn}::date, ends_on = ${c.endsOn}::date, covers_parts = ${c.coversParts},
        visits_included = ${c.visitsIncluded}, hours_included = ${c.hoursIncluded},
        is_active = ${c.isActive}, updated_at = now()
       WHERE id = ${c.id}::uuid
    `);
    return c.id;
  }
  const [row] = (await tx.execute(sql`
    INSERT INTO service_contracts (company_id, party_id, kind, reference, title, scope, site, asset_ref,
      starts_on, ends_on, covers_parts, visits_included, hours_included, is_active, created_by_name)
    VALUES (${companyId}::uuid, ${c.partyId}::uuid, ${c.kind}, ${c.reference}, ${c.title}, ${c.scope},
      ${c.site}, ${c.assetRef}, ${c.startsOn}::date, ${c.endsOn}::date, ${c.coversParts},
      ${c.visitsIncluded}, ${c.hoursIncluded}, ${c.isActive}, ${actor.name})
    RETURNING id::text
  `)) as unknown as Array<{ id: string }>;
  return row.id;
}

/**
 * The technical manager's tiles: workload, queue aging, SLA, departments,
 * awaiting client, closed-not-billed, quality, contract consumption, problems.
 */
export async function dashboard(tx: Tx, which: "technical" | "support" = "technical", technicalUserIds: string[] = []) {
  // One desk's tickets: the Technical desk's, or everything else (Support).
  const isTech = sql`(department = 'Technical' OR ticket_type IN ('calibration', 'inspection')
    OR (assigned_to_user_id IS NOT NULL AND assigned_to_user_id = ${anyOf(technicalUserIds.length ? technicalUserIds : ["-"], "text[]")}))`;
  const mine = which === "technical" ? isTech : sql`NOT ${isTech}`;
  const desk = sql`(SELECT * FROM helpdesk_tickets WHERE ${mine})`;
  const workload = await tx.execute(sql`
    SELECT COALESCE(assignee_name, '') AS name, assigned_to_user_id AS id,
           count(*) FILTER (WHERE status IN ('assigned', 'triaged', 'reopened'))::int AS assigned,
           count(*) FILTER (WHERE status = 'in_progress')::int AS in_progress,
           count(*) FILTER (WHERE status LIKE 'on_hold%' OR status = 'pending')::int AS on_hold,
           count(*) FILTER (WHERE resolution_due_at < now() AND sla_paused_at IS NULL AND resolved_at IS NULL
                              AND status NOT IN ('pending_review', 'pending_client'))::int AS overdue,
           COALESCE(sum(hours_spent) FILTER (WHERE updated_at > date_trunc('week', now())), 0)::float8 AS hours_week
      FROM ${desk} helpdesk_tickets
     WHERE assigned_to_user_id IS NOT NULL AND status = ${anyOf(OPEN_STATUSES, "text[]")} AND merged_into_id IS NULL
     GROUP BY 1, 2 ORDER BY overdue DESC, count(*) DESC
  `);
  const queue = await tx.execute(sql`
    SELECT id::text, ticket_number, title, priority, status, customer_name, created_at,
           extract(epoch FROM now() - COALESCE(
             (SELECT max(h.occurred_at) FROM helpdesk_history h WHERE h.ticket_id = t.id AND h.action = 'status_changed'),
             t.created_at)) / 3600 AS hours_in_status
      FROM ${desk} t
     WHERE assigned_to_user_id IS NULL AND status IN ('new', 'triaged', 'reopened') AND merged_into_id IS NULL
       AND (department = 'Technical' OR ticket_type IN ('calibration', 'inspection'))
     ORDER BY created_at LIMIT 50
  `);
  const [sla] = (await tx.execute(sql`
    SELECT count(*) FILTER (WHERE first_response_at IS NOT NULL AND first_response_at <= response_due_at)::int AS resp_met,
           count(*) FILTER (WHERE first_response_at IS NOT NULL AND first_response_at > response_due_at)::int AS resp_breached,
           count(*) FILTER (WHERE resolved_at IS NOT NULL AND resolved_at <= resolution_due_at)::int AS res_met,
           count(*) FILTER (WHERE resolved_at IS NOT NULL AND resolved_at > resolution_due_at)::int AS res_breached
      FROM ${desk} helpdesk_tickets WHERE created_at > now() - interval '90 days'
  `)) as unknown as Array<Record<string, number>>;
  const slaByPriority = await tx.execute(sql`
    SELECT priority,
           count(*) FILTER (WHERE resolved_at IS NOT NULL AND resolved_at <= resolution_due_at)::int AS met,
           count(*) FILTER (WHERE resolved_at IS NOT NULL AND resolved_at > resolution_due_at)::int AS breached,
           count(*) FILTER (WHERE resolved_at IS NULL AND resolution_due_at < now() AND sla_paused_at IS NULL
                              AND status = ${anyOf(OPEN_STATUSES, "text[]")})::int AS overdue
      FROM ${desk} helpdesk_tickets WHERE created_at > now() - interval '90 days' GROUP BY 1
  `);
  const departments = await tx.execute(sql`
    SELECT l.kind, count(*) FILTER (WHERE l.status = 'open')::int AS open,
           COALESCE(avg(extract(epoch FROM COALESCE(l.done_at, now()) - l.created_at) / 3600), 0)::float8 AS avg_hours
      FROM helpdesk_ticket_links l
      JOIN ${desk} dt ON dt.id = l.ticket_id
     WHERE l.kind IN ('stores', 'procurement', 'resources', 'fleet', 'finance', 'vendor')
       AND l.created_at > now() - interval '90 days'
     GROUP BY 1 ORDER BY open DESC
  `);
  const awaitingClient = await tx.execute(sql`
    SELECT id::text, ticket_number, title, customer_name, client_confirm_sent_at, client_reminded_at
      FROM ${desk} helpdesk_tickets WHERE status = 'pending_client' ORDER BY client_confirm_sent_at LIMIT 50
  `);
  const [autoClosed] = (await tx.execute(sql`
    SELECT count(*)::int AS n FROM ${desk} helpdesk_tickets WHERE auto_closed AND closed_at > now() - interval '30 days'
  `)) as unknown as Array<{ n: number }>;
  const notBilled = await tx.execute(sql`
    SELECT id::text, ticket_number, title, customer_name, billing_class, closed_at
      FROM ${desk} helpdesk_tickets WHERE status = 'closed' AND invoice_id IS NULL ORDER BY closed_at LIMIT 100
  `);
  const [quality] = (await tx.execute(sql`
    SELECT count(*) FILTER (WHERE status IN ('closed', 'invoiced', 'closed_non_billable'))::int AS closed,
           count(*) FILTER (WHERE status IN ('closed', 'invoiced', 'closed_non_billable') AND reopen_count = 0
                              AND returned_count = 0)::int AS first_time,
           count(*) FILTER (WHERE reopen_count > 0)::int AS reopened,
           COALESCE(avg(extract(epoch FROM resolved_at - created_at) / 3600) FILTER (WHERE resolved_at IS NOT NULL), 0)::float8 AS mttr_hours,
           COALESCE(avg(satisfaction_rating) FILTER (WHERE satisfaction_rating IS NOT NULL), 0)::float8 AS rating,
           count(*) FILTER (WHERE satisfaction_rating IS NOT NULL)::int AS ratings
      FROM ${desk} helpdesk_tickets WHERE created_at > now() - interval '90 days'
  `)) as unknown as Array<Record<string, number>>;
  const contracts = which === "technical" ? await listContracts(tx) : [];
  const problems = await tx.execute(sql`
    SELECT COALESCE(NULLIF(asset_ref, ''), site) AS subject, customer_name, count(*)::int AS incidents,
           array_agg(ticket_number ORDER BY created_at DESC) AS tickets
      FROM ${desk} helpdesk_tickets
     WHERE created_at > now() - interval '90 days' AND ticket_type IN ('incident', 'problem', 'service_request')
       AND (asset_ref <> '' OR site <> '')
     GROUP BY 1, 2 HAVING count(*) >= 3 ORDER BY 3 DESC LIMIT 20
  `);
  return {
    workload,
    queue,
    sla: sla ?? {},
    slaByPriority,
    departments,
    awaitingClient,
    autoClosed: autoClosed?.n ?? 0,
    notBilled,
    quality: quality ?? {},
    contracts: contracts.filter((c) => c.is_active && c.kind === "contract"),
    problems,
  } as unknown as Record<string, unknown>;
}
