"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { withAuthorizedTenant } from "../tenant";
import { ADMIN_ROLES } from "@/lib/utils/role-gates";
import { userMessage } from "../errors";
import { listAuditEvents, exportAuditRows, auditFacets, noteAudit, type AuditFilters } from "../audit";

/**
 * The audit log and backups, for System Settings. Administrators only: the
 * log shows what everyone did, and backups are of the whole system.
 */

const clean = (f: AuditFilters = {}): AuditFilters => ({
  q: f.q ? String(f.q).slice(0, 100) : undefined,
  action: f.action ? String(f.action).slice(0, 40) : undefined,
  table: f.table ? String(f.table).slice(0, 80) : undefined,
  actorId: f.actorId ? String(f.actorId).slice(0, 80) : undefined,
  from: f.from && /^\d{4}-\d{2}-\d{2}$/.test(f.from) ? f.from : undefined,
  to: f.to && /^\d{4}-\d{2}-\d{2}$/.test(f.to) ? f.to : undefined,
});

export async function getAuditEventsPg(filters: AuditFilters = {}, page = 1) {
  try {
    return await withAuthorizedTenant([...ADMIN_ROLES], async (tx) => {
      const r = await listAuditEvents(tx, clean(filters), Math.max(1, Math.floor(Number(page) || 1)));
      return {
        success: true as const,
        hasMore: r.hasMore,
        events: r.rows.map((e) => ({
          ...e,
          occurred_at: e.occurred_at instanceof Date ? e.occurred_at.toISOString() : String(e.occurred_at),
        })),
      };
    });
  } catch (err) {
    return { success: false as const, error: userMessage(err), events: [], hasMore: false };
  }
}

export async function getAuditOverviewPg() {
  try {
    return await withAuthorizedTenant([...ADMIN_ROLES], async (tx, { companyId }) => {
      const facets = await auditFacets(tx);
      const [s] = (await tx.execute(sql`
        SELECT audit_retention_days FROM company_settings WHERE company_id = ${companyId}::uuid
      `)) as unknown as Array<{ audit_retention_days: number }>;
      const stats = (facets.stats ?? {}) as Record<string, unknown>;
      return {
        success: true as const,
        tables: facets.tables,
        actors: facets.actors,
        stats: {
          today: Number(stats.today ?? 0),
          week: Number(stats.week ?? 0),
          failedSignIns: Number(stats.failed_sign_ins ?? 0),
          deletes: Number(stats.deletes ?? 0),
          oldest: stats.oldest ? new Date(String(stats.oldest)).toISOString() : null,
        },
        retentionDays: s?.audit_retention_days ?? 2555,
      };
    });
  } catch (err) {
    return { success: false as const, error: userMessage(err) };
  }
}

function csvCell(v: unknown) {
  const s = v == null ? "" : typeof v === "object" && !(v instanceof Date) ? JSON.stringify(v) : v instanceof Date ? v.toISOString() : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The filtered log as CSV. The export is itself recorded. */
export async function exportAuditCsvPg(filters: AuditFilters = {}) {
  try {
    return await withAuthorizedTenant([...ADMIN_ROLES], async (tx) => {
      const f = clean(filters);
      const rows = await exportAuditRows(tx, f);
      const cols = ["occurred_at", "actor_name", "actor_role", "action", "entity_table", "entity_id", "summary", "changes", "ip"];
      const lines = [cols.join(",")];
      for (const r of rows) lines.push(cols.map((c) => csvCell(r[c])).join(","));
      await noteAudit(
        { action: "export", entityTable: "audit_events", summary: `Exported ${rows.length} audit event(s)`, changes: f as Record<string, unknown> },
        tx,
      );
      return { success: true as const, csv: lines.join("\r\n") + "\r\n", count: rows.length };
    });
  } catch (err) {
    return { success: false as const, error: userMessage(err) };
  }
}

export async function setAuditRetentionPg(days: number) {
  const n = Math.floor(Number(days));
  if (!(n >= 365 && n <= 3650)) return { success: false as const, error: "Keep the log between 1 and 10 years." };
  try {
    return await withAuthorizedTenant([...ADMIN_ROLES], async (tx, { companyId }) => {
      await tx.execute(sql`
        INSERT INTO company_settings (company_id, audit_retention_days) VALUES (${companyId}::uuid, ${n})
        ON CONFLICT (company_id) DO UPDATE SET audit_retention_days = EXCLUDED.audit_retention_days
      `);
      revalidatePath("/dashboard/settings/audit-log");
      return { success: true as const, message: `Audit events are now kept for ${Math.round((n / 365) * 10) / 10} years` };
    });
  } catch (err) {
    return { success: false as const, error: userMessage(err) };
  }
}

// ── Backups ────────────────────────────────────────────────────────────────

export async function getBackupStatusPg() {
  try {
    return await withAuthorizedTenant([...ADMIN_ROLES], async (tx) => {
      const runs = (await tx.execute(sql`
        SELECT id::text, status, kind, requested_by, started_at, finished_at, file_name,
               size_bytes, sha256, encrypted, offsite, verified, error, created_at
          FROM backup_runs ORDER BY created_at DESC LIMIT 30
      `)) as unknown as Array<Record<string, unknown>>;
      const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);
      const shaped = runs.map((r) => ({
        ...r,
        status: String(r.status),
        size_bytes: r.size_bytes == null ? null : Number(r.size_bytes),
        started_at: iso(r.started_at),
        finished_at: iso(r.finished_at),
        created_at: iso(r.created_at),
      }));
      const lastGood = shaped.find((r) => r.status === "succeeded") ?? null;
      const pending = shaped.find((r) => r.status === "requested" || r.status === "running") ?? null;
      return { success: true as const, runs: shaped, lastGood, pending };
    });
  } catch (err) {
    return { success: false as const, error: userMessage(err), runs: [], lastGood: null, pending: null };
  }
}

/**
 * Asks the server's backup job for a backup now. The job (deploy/backup.sh,
 * every five minutes via cron) picks the request up; the app itself never
 * holds the database owner's credentials.
 */
export async function requestBackupPg() {
  try {
    return await withAuthorizedTenant(["SuperAdmin", "Admin"], async (tx, { user }) => {
      const [open] = (await tx.execute(sql`
        SELECT id FROM backup_runs WHERE status IN ('requested', 'running') LIMIT 1
      `)) as unknown as Array<{ id: string }>;
      if (open) return { success: false as const, error: "A backup is already queued or running." };
      await tx.execute(sql`
        INSERT INTO backup_runs (status, kind, requested_by) VALUES ('requested', 'manual', ${user.name})
      `);
      await noteAudit({ action: "backup", entityTable: "backup_runs", summary: "Requested a backup" }, tx);
      revalidatePath("/dashboard/settings/backups");
      return { success: true as const, message: "Backup requested — it starts within five minutes." };
    });
  } catch (err) {
    return { success: false as const, error: userMessage(err) };
  }
}
