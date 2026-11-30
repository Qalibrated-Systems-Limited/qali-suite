import "server-only";
import { sql } from "drizzle-orm";
import { db, type Tx } from "./client";

/**
 * The audit log (migration every_change_is_written_to_an_append_only_audit_log).
 *
 * Record changes are written by the database itself — a trigger on every
 * tenant table — so nothing here needs calling for a create, edit or delete.
 * This module records the events that are not row changes (a sign-in, a
 * failed sign-in, an export, a backup) and reads the log back.
 */

export type AuditNote = {
  action: string;
  entityTable?: string | null;
  entityId?: string | null;
  summary?: string | null;
  changes?: Record<string, unknown> | null;
  /** Only used outside a tenant transaction (a sign-in has none yet). */
  companyId?: string | null;
  actorId?: string | null;
};

async function requestMeta(): Promise<{ ip: string | null; ua: string | null }> {
  try {
    const { headers } = await import("next/headers");
    const h = await headers();
    const ip = (h.get("x-forwarded-for") || h.get("x-real-ip") || "").split(",")[0].trim() || null;
    return { ip, ua: h.get("user-agent") };
  } catch {
    return { ip: null, ua: null };
  }
}

/**
 * Writes an event. Never throws: an audit write failing must not stop the
 * thing being audited — it is logged to the server log instead.
 */
export async function noteAudit(event: AuditNote, tx?: Tx): Promise<void> {
  try {
    const { ip, ua } = await requestMeta();
    const runner = tx ?? db;
    await runner.execute(sql`
      SELECT audit_note(
        ${event.action}, ${event.entityTable ?? null}, ${event.entityId ?? null}, ${event.summary ?? null},
        ${event.changes ? JSON.stringify(event.changes) : null}::jsonb, ${ip}, ${ua},
        ${event.companyId ?? null}::uuid, ${event.actorId ?? null}
      )
    `);
  } catch (err) {
    console.error("[audit] could not record", event.action, err);
  }
}

export type AuditFilters = {
  q?: string;
  action?: string;
  table?: string;
  actorId?: string;
  from?: string;
  to?: string;
};

function whereFor(f: AuditFilters) {
  const parts = [sql`TRUE`];
  if (f.action) parts.push(sql`action = ${f.action}`);
  if (f.table) parts.push(sql`entity_table = ${f.table}`);
  if (f.actorId) parts.push(sql`actor_id = ${f.actorId}`);
  if (f.from) parts.push(sql`occurred_at >= ${f.from}::date`);
  if (f.to) parts.push(sql`occurred_at < (${f.to}::date + 1)`);
  if (f.q?.trim()) {
    const like = `%${f.q.trim()}%`;
    parts.push(sql`(summary ILIKE ${like} OR entity_id ILIKE ${like} OR actor_name ILIKE ${like} OR changes::text ILIKE ${like})`);
  }
  return sql.join(parts, sql` AND `);
}

export async function listAuditEvents(tx: Tx, f: AuditFilters, page = 1, pageSize = 50) {
  const offset = Math.max(0, (page - 1) * pageSize);
  const rows = (await tx.execute(sql`
    SELECT id::text, occurred_at, actor_id, actor_name, actor_role, action,
           entity_table, entity_id, summary, changes, ip, user_agent
      FROM audit_events
     WHERE ${whereFor(f)}
     ORDER BY occurred_at DESC, id DESC
     LIMIT ${pageSize + 1} OFFSET ${offset}
  `)) as unknown as Array<Record<string, unknown>>;
  return { rows: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}

export async function exportAuditRows(tx: Tx, f: AuditFilters, limit = 50000) {
  return (await tx.execute(sql`
    SELECT occurred_at, actor_name, actor_role, action, entity_table, entity_id, summary, changes, ip
      FROM audit_events
     WHERE ${whereFor(f)}
     ORDER BY occurred_at DESC, id DESC
     LIMIT ${limit}
  `)) as unknown as Array<Record<string, unknown>>;
}

/** What the filters can offer: the tables and people that appear in the log. */
export async function auditFacets(tx: Tx) {
  const tables = (await tx.execute(sql`
    SELECT entity_table AS t, count(*)::int AS n FROM audit_events
     WHERE entity_table IS NOT NULL AND occurred_at > now() - interval '400 days'
     GROUP BY 1 ORDER BY 1
  `)) as unknown as Array<{ t: string; n: number }>;
  const actors = (await tx.execute(sql`
    SELECT actor_id AS id, max(actor_name) AS name, count(*)::int AS n FROM audit_events
     WHERE actor_id IS NOT NULL AND occurred_at > now() - interval '400 days'
     GROUP BY 1 ORDER BY 2
  `)) as unknown as Array<{ id: string; name: string; n: number }>;
  const [stats] = (await tx.execute(sql`
    SELECT count(*) FILTER (WHERE occurred_at > now() - interval '1 day')::int  AS today,
           count(*) FILTER (WHERE occurred_at > now() - interval '7 days')::int AS week,
           count(*) FILTER (WHERE action = 'sign_in_failed' AND occurred_at > now() - interval '7 days')::int AS failed_sign_ins,
           count(*) FILTER (WHERE action = 'delete' AND occurred_at > now() - interval '7 days')::int AS deletes,
           min(occurred_at) AS oldest
      FROM audit_events
  `)) as unknown as Array<Record<string, unknown>>;
  return { tables, actors, stats };
}
