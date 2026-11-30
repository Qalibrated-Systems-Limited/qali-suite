"use client";

import { Fragment, useState, useTransition } from "react";
import { ChevronDown, ChevronRight, Download, Loader2, Search, ShieldAlert, Trash2, Activity, CalendarClock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { getAuditEventsPg, exportAuditCsvPg, setAuditRetentionPg } from "@/app/db/actions/audit-actions";

/** "purchase_order_lines" → "Purchase order lines" */
const tableLabel = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1).replace(/_/g, " ") : "—");

const ACTIONS = [
  { value: "", label: "All actions" },
  { value: "create", label: "Created" },
  { value: "update", label: "Changed" },
  { value: "delete", label: "Deleted" },
  { value: "sign_in", label: "Signed in" },
  { value: "sign_in_failed", label: "Failed sign-in" },
  { value: "export", label: "Exported" },
  { value: "backup", label: "Backup" },
];
const ACTION_TONE = {
  create: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  update: "bg-sky-500/10 text-sky-700 dark:text-sky-400",
  delete: "bg-red-500/10 text-red-700 dark:text-red-400",
  sign_in: "bg-slate-500/10 text-slate-700 dark:text-slate-300",
  sign_in_failed: "bg-amber-500/15 text-amber-800 dark:text-amber-400",
  export: "bg-violet-500/10 text-violet-700 dark:text-violet-400",
  backup: "bg-teal-500/10 text-teal-700 dark:text-teal-400",
};
const actionLabel = (a) => ACTIONS.find((x) => x.value === a)?.label ?? a;
const when = (d) =>
  new Date(d).toLocaleString("en-KE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const show = (v) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

function Changes({ event }) {
  const c = event.changes;
  if (!c || typeof c !== "object") return <p className="text-xs text-muted-foreground">No details recorded.</p>;
  const entries = Object.entries(c);
  if (event.action === "update") {
    return (
      <table className="w-full text-xs">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th className="py-1 pr-3 font-medium">Field</th>
            <th className="py-1 pr-3 font-medium">Before</th>
            <th className="py-1 font-medium">After</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {entries.map(([k, v]) => (
            <tr key={k}>
              <td className="py-1 pr-3 font-mono">{k}</td>
              <td className="max-w-[260px] break-words py-1 pr-3 text-red-700 dark:text-red-400">{show(v?.from)}</td>
              <td className="max-w-[260px] break-words py-1 text-emerald-700 dark:text-emerald-400">{show(v?.to)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
      {entries
        .filter(([, v]) => v !== null && v !== "")
        .map(([k, v]) => (
          <div key={k} className="flex min-w-0 gap-2">
            <dt className="shrink-0 font-mono text-muted-foreground">{k}</dt>
            <dd className="min-w-0 break-words">{show(v)}</dd>
          </div>
        ))}
    </dl>
  );
}

export default function AuditLogBoard({ overview, first }) {
  const [filters, setFilters] = useState({ q: "", action: "", table: "", actorId: "", from: "", to: "" });
  const [events, setEvents] = useState(first?.events ?? []);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(Boolean(first?.hasMore));
  const [open, setOpen] = useState(() => new Set());
  const [busy, start] = useTransition();
  const [retention, setRetention] = useState(String(overview?.retentionDays ?? 2555));

  const stats = overview?.stats ?? {};
  const field =
    "rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";

  const load = (f, p = 1) =>
    start(async () => {
      const r = await getAuditEventsPg(f, p);
      if (!r.success) return toast.error(r.error);
      setEvents(p === 1 ? r.events : (prev) => [...prev, ...r.events]);
      setHasMore(r.hasMore);
      setPage(p);
    });
  const apply = (patch) => {
    const f = { ...filters, ...patch };
    setFilters(f);
    setOpen(new Set());
    load(f, 1);
  };
  const toggle = (id) =>
    setOpen((prev) => {
      const n = new Set(prev);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const download = () =>
    start(async () => {
      const r = await exportAuditCsvPg(filters);
      if (!r.success) return toast.error(r.error);
      const url = URL.createObjectURL(new Blob(["﻿" + r.csv], { type: "text/csv;charset=utf-8" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${r.count} event(s)`);
    });

  const cards = [
    { label: "Last 24 hours", value: stats.today, icon: Activity, onClick: () => apply({ from: new Date(Date.now() - 864e5).toISOString().slice(0, 10), to: "", action: "" }) },
    { label: "Last 7 days", value: stats.week, icon: CalendarClock, onClick: () => apply({ from: new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10), to: "", action: "" }) },
    { label: "Failed sign-ins (7 days)", value: stats.failedSignIns, icon: ShieldAlert, tone: stats.failedSignIns ? "text-amber-600 dark:text-amber-400" : "", onClick: () => apply({ action: "sign_in_failed", from: new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10) }) },
    { label: "Deletions (7 days)", value: stats.deletes, icon: Trash2, tone: stats.deletes ? "text-red-600 dark:text-red-400" : "", onClick: () => apply({ action: "delete", from: new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10) }) },
  ];

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((c) => (
          <button
            key={c.label}
            type="button"
            onClick={c.onClick}
            className="rounded-lg border border-border bg-card p-3 text-left transition hover:border-primary/50 hover:bg-muted/40"
          >
            <span className="flex items-center justify-between text-xs font-medium text-muted-foreground">
              {c.label}
              <c.icon className="h-3.5 w-3.5" />
            </span>
            <span className={`mt-1 block text-2xl font-bold tabular-nums ${c.tone ?? ""}`}>{c.value ?? 0}</span>
          </button>
        ))}
      </div>

      <div className="space-y-3 rounded-lg border border-border bg-card p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            aria-label="Search the audit log"
            placeholder="Search by person, record number, name or value…"
            value={filters.q}
            onChange={(e) => setFilters({ ...filters, q: e.target.value })}
            onKeyDown={(e) => e.key === "Enter" && apply({})}
            className={`${field} w-full pl-9`}
          />
        </div>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
          <select aria-label="Action" value={filters.action} onChange={(e) => apply({ action: e.target.value })} className={field}>
            {ACTIONS.map((a) => (
              <option key={a.value} value={a.value}>{a.label}</option>
            ))}
          </select>
          <select aria-label="Record type" value={filters.table} onChange={(e) => apply({ table: e.target.value })} className={field}>
            <option value="">All record types</option>
            {(overview?.tables ?? []).map((t) => (
              <option key={t.t} value={t.t}>{tableLabel(t.t)} ({t.n})</option>
            ))}
          </select>
          <select aria-label="Person" value={filters.actorId} onChange={(e) => apply({ actorId: e.target.value })} className={field}>
            <option value="">Everyone</option>
            {(overview?.actors ?? []).map((a) => (
              <option key={a.id} value={a.id}>{a.name || a.id} ({a.n})</option>
            ))}
          </select>
          <input type="date" aria-label="From" value={filters.from} onChange={(e) => apply({ from: e.target.value })} className={field} />
          <input type="date" aria-label="To" value={filters.to} onChange={(e) => apply({ to: e.target.value })} className={field} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <Button size="sm" onClick={() => apply({})} disabled={busy}>
              {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Search className="mr-1.5 h-3.5 w-3.5" />} Search
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => apply({ q: "", action: "", table: "", actorId: "", from: "", to: "" })}>
              Clear
            </Button>
          </div>
          <Button size="sm" variant="outline" onClick={download} disabled={busy}>
            <Download className="mr-1.5 h-3.5 w-3.5" /> Export CSV
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
              <tr>
                <th className="w-8 px-3 py-2" />
                <th className="px-3 py-2 font-medium">When</th>
                <th className="px-3 py-2 font-medium">Who</th>
                <th className="px-3 py-2 font-medium">Action</th>
                <th className="px-3 py-2 font-medium">Record</th>
                <th className="px-3 py-2 font-medium">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {events.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-10 text-center text-muted-foreground">
                    Nothing matches these filters.
                  </td>
                </tr>
              )}
              {events.map((e) => {
                const isOpen = open.has(e.id);
                const changed = e.action === "update" && e.changes ? Object.keys(e.changes) : [];
                return (
                  <Fragment key={e.id}>
                    <tr className="cursor-pointer hover:bg-muted/40" onClick={() => toggle(e.id)}>
                      <td className="px-3 py-2 text-muted-foreground">
                        {isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">{when(e.occurred_at)}</td>
                      <td className="px-3 py-2">
                        <p className="font-medium">{e.actor_name || "System"}</p>
                        {e.actor_role && <p className="text-xs text-muted-foreground">{e.actor_role}</p>}
                      </td>
                      <td className="px-3 py-2">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${ACTION_TONE[e.action] ?? "bg-muted"}`}>
                          {actionLabel(e.action)}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        <p>{tableLabel(e.entity_table)}</p>
                        {e.summary && <p className="max-w-[260px] truncate text-xs text-muted-foreground">{e.summary}</p>}
                      </td>
                      <td className="max-w-[280px] px-3 py-2 text-xs text-muted-foreground">
                        {changed.length ? `Changed ${changed.slice(0, 4).join(", ")}${changed.length > 4 ? ` +${changed.length - 4}` : ""}` : e.action === "update" ? "" : e.ip ? `from ${e.ip}` : ""}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-muted/20">
                        <td />
                        <td colSpan={5} className="space-y-2 px-3 py-3">
                          <Changes event={e} />
                          <p className="text-[11px] text-muted-foreground">
                            Record ID {e.entity_id || "—"}
                            {e.ip ? ` · IP ${e.ip}` : ""}
                            {e.user_agent ? ` · ${e.user_agent}` : ""}
                          </p>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {hasMore && (
          <div className="border-t border-border p-2 text-center">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => load(filters, page + 1)}>
              {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />} Load more
            </Button>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-border bg-card p-3 text-sm">
        <div>
          <p className="font-medium">Retention</p>
          <p className="text-xs text-muted-foreground">
            Events older than this are removed by the nightly job. Kenyan tax law asks for records to be kept 5 years.
            {stats.oldest ? ` Oldest event: ${new Date(stats.oldest).toLocaleDateString("en-KE")}.` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select aria-label="Keep audit events for" value={retention} onChange={(e) => setRetention(e.target.value)} className={field}>
            {[1, 2, 3, 5, 7, 10].map((y) => (
              <option key={y} value={String(y === 7 ? 2555 : y * 365)}>{y} year{y === 1 ? "" : "s"}</option>
            ))}
          </select>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || retention === String(overview?.retentionDays ?? 2555)}
            onClick={() =>
              start(async () => {
                const r = await setAuditRetentionPg(Number(retention));
                r.success ? toast.success(r.message) : toast.error(r.error);
              })
            }
          >
            Save
          </Button>
        </div>
      </div>
    </div>
  );
}
