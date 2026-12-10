import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { anyOf } from "./repositories/sqlHelpers";
import { privilegedDb } from "./provisioning";
import * as sd from "./repositories/serviceDesk";
import * as notifications from "./repositories/notifications";
import { isBillable, statusLabel, addBusinessDays, slaUsed } from "@/lib/service-desk";
import type { Tx } from "./client";

/**
 * The parts of the service desk that run without a signed-in person: the
 * client's confirmation link, and the scheduled job (SLA alerts, reminders,
 * auto-close). Each works inside one company's scope, set explicitly.
 */

const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");

async function inCompany<T>(companyId: string, fn: (tx: Tx) => Promise<T>) {
  return privilegedDb().transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.company_id', ${companyId}, true)`);
    return fn(tx as unknown as Tx);
  });
}

async function findByToken(raw: string) {
  if (!raw || raw.length < 20) return null;
  const [row] = (await privilegedDb().execute(sql`
    SELECT id::text, company_id::text FROM helpdesk_tickets
     WHERE client_token_hash = ${hash(raw)} AND status = 'pending_client'
  `)) as unknown as Array<{ id: string; company_id: string }>;
  return row ?? null;
}

/** What the client sees on the confirmation page. */
export async function ticketForClient(raw: string) {
  const found = await findByToken(raw);
  if (!found) return null;
  return inCompany(found.company_id, async (tx) => {
    const t = await sd.getTicket(tx, found.id);
    if (!t) return null;
    const [co] = (await tx.execute(sql`SELECT name FROM companies WHERE id = ${found.company_id}::uuid`)) as unknown as Array<{ name: string }>;
    return {
      companyName: co?.name ?? "",
      number: String(t.ticket_number),
      title: String(t.title),
      customer: String(t.customer_name ?? ""),
      site: String(t.site ?? ""),
      asset: String(t.asset_ref ?? ""),
      technician: String(t.assignee_name ?? ""),
      workDone: String(t.resolution_notes ?? ""),
      resolvedAt: t.resolved_at ? new Date(String(t.resolved_at)).toISOString() : null,
    };
  });
}

/**
 * The client's (or requester's) answer, inside a company-scoped transaction:
 * confirm closes the ticket — awaiting the invoice when billable — and reject
 * reopens it to the same person. Shared by the emailed link and the in-app
 * confirmation.
 */
export async function applyClientDecision(
  tx: Tx,
  t: Record<string, unknown>,
  input: { approve: boolean; name: string; comment: string; rating?: number | null },
) {
  const name = input.name.trim().slice(0, 120);
  if (name.length < 2) return { success: false as const, error: "Please give your name." };
  if (!input.approve && input.comment.trim().length < 3) return { success: false as const, error: "Please say what is still wrong." };
  const companyId = String(t.company_id);
  const who = { id: null, name: `${name} (${String(t.department) === "Technical" ? "client" : "requester"})` };
  const notifyIds = [...new Set([t.assigned_to_user_id, t.reviewed_by_id].filter(Boolean).map(String))];
  const deskHref = String(t.department) === "Technical" || ["calibration", "inspection"].includes(String(t.ticket_type))
    ? `/dashboard/technical/tickets?ticket=${t.id}`
    : `/dashboard/support?ticket=${t.id}`;
  if (input.approve) {
    const status = isBillable(String(t.billing_class)) ? "closed" : "closed_non_billable";
    const rating = input.rating && input.rating >= 1 && input.rating <= 5 ? Math.round(input.rating) : null;
    await sd.moveTo(tx, t, status, who, {
      client_confirmed_at: new Date(),
      client_confirmed_by: name,
      closed_at: new Date(),
      client_token_hash: null,
      ...(rating ? { satisfaction_rating: rating, satisfaction_comment: input.comment.trim(), rated_at: new Date() } : {}),
    }, `Confirmed by ${who.name}${input.comment.trim() ? `: ${input.comment.trim()}` : ""}`);
    if (notifyIds.length) {
      await notifications.createMany(tx, notifyIds.map((userId) => ({
        companyId, userId, type: "approval_decision" as const,
        title: `${t.ticket_number} confirmed`,
        body: `${statusLabel(status)}${rating ? ` · rated ${rating}/5` : ""}`,
        href: deskHref,
      })));
    }
    return { success: true as const, message: "Thank you — the ticket is closed." };
  }
  await sd.moveTo(tx, t, "reopened", who, {
    client_rejection: input.comment.trim(),
    reopen_count: Number(t.reopen_count ?? 0) + 1,
    client_token_hash: null,
    resolved_at: null,
    billing_class: null,
  }, `Rejected by ${who.name}: ${input.comment.trim()}`);
  if (notifyIds.length) {
    await notifications.createMany(tx, notifyIds.map((userId) => ({
      companyId, userId, type: "approval_request" as const,
      title: `${t.ticket_number} reopened`,
      body: input.comment.trim(),
      href: deskHref,
    })));
  }
  return { success: true as const, message: "Thank you — we have reopened the ticket and will be in touch." };
}

/** The client confirms (closes) or rejects (reopens to the same person) from the emailed link. */
export async function clientDecision(raw: string, input: { approve: boolean; name: string; comment: string; rating?: number | null }) {
  const found = await findByToken(raw);
  if (!found) return { success: false as const, error: "This link has already been used or is no longer valid." };
  return inCompany(found.company_id, async (tx) => {
    const t = (await sd.getTicket(tx, found.id)) as Record<string, unknown>;
    return applyClientDecision(tx, t, input);
  });
}

async function holders(tx: Tx, names: string[]) {
  return (await tx.execute(sql`
    SELECT u.id FROM users u
      JOIN user_company_access a ON a.user_id = u.id AND a.status = 'active'
       AND a.company_id = NULLIF(current_setting('app.company_id', true), '')::uuid
     WHERE lower(COALESCE(a.role, u.role)) = ${anyOf(names.map((n) => n.toLowerCase()), "text[]")}
  `)) as unknown as Array<{ id: string }>;
}

/**
 * The scheduled job, for one company:
 *   SLA alerts — 75% used → technician and manager; 100% → manager and
 *   Operations Manager; 150%, or any P1 breach → Managing Director.
 *   Silent clients — one reminder after the reminder days, then auto-close
 *   after the auto-close days, noted on the ticket.
 */
export async function runServiceDeskJob(companyId: string, now = new Date()) {
  return inCompany(companyId, async (tx) => {
    const settings = await sd.getSettings(tx, companyId);
    const support = (await tx.execute(sql`
      SELECT u.id FROM users u JOIN user_company_access a ON a.user_id = u.id AND a.status = 'active'
         AND a.company_id = ${companyId}::uuid
        LEFT JOIN custom_roles cr ON cr.company_id = a.company_id AND lower(cr.name) = lower(COALESCE(a.role, u.role))
       WHERE COALESCE(cr.base_role, COALESCE(a.role, u.role)) IN ('Admin', 'Manager')
    `)) as unknown as Array<{ id: string }>;
    const tech = (await tx.execute(sql`
      SELECT u.id FROM users u JOIN user_company_access a ON a.user_id = u.id AND a.status = 'active'
         AND a.company_id = ${companyId}::uuid
        LEFT JOIN custom_roles cr ON cr.company_id = a.company_id AND lower(cr.name) = lower(COALESCE(a.role, u.role))
       WHERE lower(COALESCE(a.role, u.role)) = 'technical manager'
          OR COALESCE(cr.base_role, COALESCE(a.role, u.role)) IN ('Manager')
    `)) as unknown as Array<{ id: string }>;
    const ops = await holders(tx, ["Operations Manager"]);
    const md = await holders(tx, ["Managing Director"]);
    const out = { alerts: 0, reminders: 0, autoClosed: 0 };

    const open = (await tx.execute(sql`
      SELECT ${sql.raw("id::text, ticket_number, title, priority, status, created_at, resolution_due_at, sla_paused_at, sla_alerted, assigned_to_user_id, company_id::text, department, ticket_type")}
        FROM helpdesk_tickets
       WHERE status IN ('new','triaged','assigned','in_progress','reopened','escalated','pending_review')
         AND resolution_due_at IS NOT NULL AND sla_paused_at IS NULL
    `)) as unknown as Array<Record<string, unknown>>;
    for (const t of open) {
      const used = slaUsed({ createdAt: t.created_at, resolutionDueAt: t.resolution_due_at, slaPausedAt: null }, now);
      const level = used >= 1.5 || (used >= 1 && t.priority === "critical") ? 150 : used >= 1 ? 100 : used >= 0.75 ? 75 : 0;
      if (level <= Number(t.sla_alerted ?? 0)) continue;
      const to = new Set<string>();
      const isTech = String(t.department) === "Technical" || ["calibration", "inspection"].includes(String(t.ticket_type));
      const leads = isTech ? tech : support;
      if (level === 75) { if (t.assigned_to_user_id) to.add(String(t.assigned_to_user_id)); leads.forEach((m) => to.add(m.id)); }
      if (level === 100) { leads.forEach((m) => to.add(m.id)); ops.forEach((m) => to.add(m.id)); }
      if (level === 150) { leads.forEach((m) => to.add(m.id)); ops.forEach((m) => to.add(m.id)); md.forEach((m) => to.add(m.id)); }
      if (to.size) {
        await notifications.createMany(tx, [...to].map((userId) => ({
          companyId, userId, type: "system" as const,
          title: `${t.ticket_number}: ${level === 75 ? "75% of the SLA used" : level === 100 ? "SLA breached" : t.priority === "critical" ? "P1 SLA breached" : "150% of the SLA"}`,
          body: String(t.title),
          href: isTech ? `/dashboard/technical/tickets?ticket=${t.id}` : `/dashboard/support?ticket=${t.id}`,
        })));
      }
      await tx.execute(sql`UPDATE helpdesk_tickets SET sla_alerted = ${level} WHERE id = ${String(t.id)}::uuid`);
      await sd.logHistory(tx, companyId, String(t.id), { id: null, name: "System" }, "sla_alert", { to: String(level) });
      out.alerts++;
    }

    const waiting = (await tx.execute(sql`
      SELECT ${sql.raw("id::text, ticket_number, title, status, billing_class, requester_email, client_confirm_sent_at, client_reminded_at, company_id::text, sla_paused_at, response_due_at, resolution_due_at, first_response_at, reopen_count")}
        FROM helpdesk_tickets WHERE status = 'pending_client' AND client_confirm_sent_at IS NOT NULL
    `)) as unknown as Array<Record<string, unknown>>;
    for (const t of waiting) {
      const sent = new Date(String(t.client_confirm_sent_at));
      if (now >= addBusinessDays(sent, settings.autocloseDays)) {
        const status = isBillable(String(t.billing_class)) ? "closed" : "closed_non_billable";
        await sd.moveTo(tx, t, status, { id: null, name: "System" }, {
          closed_at: now, auto_closed: true, client_token_hash: null,
          client_confirmed_by: "No reply — closed automatically",
        }, `Closed automatically — no reply from the client in ${settings.autocloseDays} business days`);
        out.autoClosed++;
      } else if (!t.client_reminded_at && now >= addBusinessDays(sent, settings.reminderDays)) {
        if (t.requester_email) {
          try {
            const { sendInternalNotificationEmail } = await import("@/lib/email");
            await sendInternalNotificationEmail({
              to: String(t.requester_email),
              subject: `[${t.ticket_number}] Reminder: please confirm the work is complete`,
              label: "Service desk",
              heading: `${t.ticket_number}: waiting for your confirmation`,
              rows: [["Ticket", String(t.ticket_number)], ["Request", String(t.title)]],
              note: `Please use the link in our earlier email. Without a reply the ticket closes automatically after ${settings.autocloseDays} business days.`,
              ctaUrl: undefined,
              ctaLabel: undefined,
            });
          } catch (err) {
            console.error("[service-desk] reminder failed", err);
          }
        }
        await tx.execute(sql`UPDATE helpdesk_tickets SET client_reminded_at = ${now.toISOString()}::timestamptz WHERE id = ${String(t.id)}::uuid`);
        await sd.logHistory(tx, companyId, String(t.id), { id: null, name: "System" }, "client_reminded");
        out.reminders++;
      }
    }
    return out;
  });
}
