"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, AlertTriangle, XCircle, Loader2, DatabaseBackup, Download, Lock, Cloud, ShieldCheck, Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { requestBackupPg } from "@/app/db/actions/audit-actions";

const when = (d) => (d ? new Date(d).toLocaleString("en-KE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const size = (b) => (b == null ? "—" : b > 1e9 ? `${(b / 1e9).toFixed(2)} GB` : b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} KB`);
const ago = (d) => {
  if (!d) return null;
  const h = (Date.now() - new Date(d).getTime()) / 36e5;
  return h < 1 ? "less than an hour ago" : h < 48 ? `${Math.round(h)} hours ago` : `${Math.round(h / 24)} days ago`;
};

const STATUS = {
  succeeded: { label: "Succeeded", tone: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  failed: { label: "Failed", tone: "bg-red-500/10 text-red-700 dark:text-red-400" },
  running: { label: "Running", tone: "bg-sky-500/10 text-sky-700 dark:text-sky-400" },
  requested: { label: "Queued", tone: "bg-amber-500/15 text-amber-800 dark:text-amber-400" },
};

export default function BackupsBoard({ status }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const runs = status?.runs ?? [];
  const last = status?.lastGood;
  const pending = status?.pending;
  const hoursSince = last?.finished_at ? (Date.now() - new Date(last.finished_at).getTime()) / 36e5 : Infinity;
  const health = !last ? "none" : hoursSince > 26 ? "stale" : "ok";
  const lastRunFailed = runs[0]?.status === "failed";

  // While a backup is queued or running, look again every 20 seconds.
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => router.refresh(), 20000);
    return () => clearInterval(t);
  }, [pending, router]);

  const now = () =>
    start(async () => {
      const r = await requestBackupPg();
      r.success ? toast.success(r.message) : toast.error(r.error);
      router.refresh();
    });

  const Health = health === "ok" ? CheckCircle2 : health === "stale" ? AlertTriangle : XCircle;
  const healthTone =
    health === "ok"
      ? "border-emerald-500/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400"
      : health === "stale"
        ? "border-amber-500/50 bg-amber-500/5 text-amber-800 dark:text-amber-400"
        : "border-red-500/40 bg-red-500/5 text-red-700 dark:text-red-400";

  return (
    <div className="space-y-4">
      <div className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 ${healthTone}`}>
        <div className="flex items-start gap-3">
          <Health className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="font-semibold">
              {health === "ok"
                ? `Last backup ${ago(last.finished_at)}`
                : health === "stale"
                  ? `The last good backup was ${ago(last.finished_at)} — the nightly job may not be running`
                  : "No backup has completed yet"}
            </p>
            <p className="text-sm opacity-90">
              {last
                ? `${last.file_name} · ${size(last.size_bytes)} · ${last.encrypted ? "encrypted" : "NOT encrypted"} · ${last.offsite ? "copied off the server" : "on this server only"}`
                : "Run deploy/setup-cron.sh on the server to schedule the nightly backup."}
              {lastRunFailed ? " · The most recent run failed — see below." : ""}
            </p>
          </div>
        </div>
        <Button onClick={now} disabled={busy || Boolean(pending)}>
          {busy || pending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <DatabaseBackup className="mr-2 h-4 w-4" />}
          {pending ? (pending.status === "running" ? "Backing up…" : "Queued…") : "Back up now"}
        </Button>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { icon: Clock, title: "Every night", text: "At 02:30 (EAT), plus any you request." },
          { icon: ShieldCheck, title: "Checked", text: "Each dump is read back before it counts; a SHA-256 checksum is kept." },
          { icon: Lock, title: "Encrypted", text: last && !last.encrypted ? "Not yet — set BACKUP_PASSPHRASE on the server." : "AES-256 with a passphrase kept off the server." },
          { icon: Cloud, title: "Kept", text: "14 daily, 8 weekly and 12 monthly copies; off-site when a remote is set." },
        ].map((c) => (
          <div key={c.title} className="rounded-lg border border-border bg-card p-3">
            <p className="flex items-center gap-1.5 text-sm font-semibold">
              <c.icon className="h-4 w-4 text-primary" /> {c.title}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{c.text}</p>
          </div>
        ))}
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="border-b border-border bg-muted/40 px-3 py-2 text-sm font-semibold">Recent backups</div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Started</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Size</th>
                <th className="px-3 py-2 font-medium">Protection</th>
                <th className="px-3 py-2 font-medium">File</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {runs.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">No backups recorded yet.</td>
                </tr>
              )}
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">{when(r.started_at || r.created_at)}</td>
                  <td className="px-3 py-2">{r.kind === "manual" ? `On request${r.requested_by ? ` (${r.requested_by})` : ""}` : "Nightly"}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS[r.status]?.tone ?? "bg-muted"}`}>
                      {STATUS[r.status]?.label ?? r.status}
                    </span>
                    {r.error && <p className="mt-1 max-w-[260px] text-xs text-red-700 dark:text-red-400">{r.error}</p>}
                  </td>
                  <td className="px-3 py-2 tabular-nums">{size(r.size_bytes)}</td>
                  <td className="px-3 py-2 text-xs text-muted-foreground">
                    {r.status === "succeeded"
                      ? [r.verified && "verified", r.encrypted ? "encrypted" : "not encrypted", r.offsite && "off-site"].filter(Boolean).join(" · ")
                      : "—"}
                  </td>
                  <td className="max-w-[220px] truncate px-3 py-2 font-mono text-xs text-muted-foreground" title={r.sha256 ? `SHA-256 ${r.sha256}` : undefined}>
                    {r.file_name || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="font-semibold">Your company&apos;s data</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Download every record this company holds as one compressed JSON file — your own copy, kept wherever you
            choose. Passwords and keys are left out. The download is recorded in the audit log.
          </p>
          <Button asChild variant="outline" size="sm" className="mt-3">
            <a href="/api/settings/company-export">
              <Download className="mr-1.5 h-3.5 w-3.5" /> Download company data
            </a>
          </Button>
        </div>
        <div className="rounded-lg border border-border bg-card p-4">
          <p className="font-semibold">Restoring</p>
          <p className="mt-1 text-sm text-muted-foreground">
            A restore is done on the server, into a new database, never over the live one — so it is checked before
            anyone uses it:
          </p>
          <pre className="mt-2 overflow-x-auto rounded-md bg-muted px-3 py-2 text-xs">
            bash deploy/restore.sh /var/backups/qalisuite/&lt;file&gt; qalisuite_restore
          </pre>
          <p className="mt-2 text-xs text-muted-foreground">Test a restore every few months: a backup that has never been restored is a hope, not a backup.</p>
        </div>
      </div>
    </div>
  );
}
