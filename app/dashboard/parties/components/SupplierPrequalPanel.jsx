"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ShieldCheck, ShieldAlert, ShieldX, Clock, Loader2, BadgeCheck } from "lucide-react";
import DocumentsPanel from "@/components/inventory/DocumentsPanel";
import { decideSupplierPrequal, runKraPinCheck } from "@/app/db/actions/supplier-prequal-actions";

/**
 * Supplier prequalification: status, the documents behind it, the KRA PIN
 * check, and procurement's decision.
 */
const STATUS = {
  pending: { label: "Pending review", Icon: Clock, cls: "bg-amber-500/10 text-amber-700 dark:text-amber-400" },
  approved: { label: "Prequalified", Icon: ShieldCheck, cls: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
  rejected: { label: "Rejected", Icon: ShieldX, cls: "bg-red-500/10 text-red-700 dark:text-red-400" },
  expired: { label: "Expired — renew", Icon: ShieldAlert, cls: "bg-red-500/10 text-red-700 dark:text-red-400" },
};

export default function SupplierPrequalPanel({ partyId, prequal, canDecide }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  const [validUntil, setValidUntil] = useState(() => {
    const d = new Date();
    d.setFullYear(d.getFullYear() + 1);
    return d.toISOString().slice(0, 10);
  });
  const [notes, setNotes] = useState("");
  const s = STATUS[prequal.status] ?? STATUS.pending;
  const act = (fn) =>
    start(async () => {
      const r = await fn();
      r.success ? toast.success(r.message) : toast.error(r.error);
      router.refresh();
    });

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-border bg-card">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold">Supplier prequalification</h2>
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${s.cls}`}>
            <s.Icon className="h-3.5 w-3.5" /> {s.label}
          </span>
        </header>
        <div className="space-y-3 p-4 text-sm">
          <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            <div className="flex justify-between gap-3"><dt className="text-muted-foreground">KRA PIN</dt><dd className="font-mono">{prequal.taxPin || "—"}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Valid until</dt><dd>{prequal.validUntil || "—"}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Decided by</dt><dd>{prequal.decidedBy || "—"}</dd></div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">KRA check</dt>
              <dd className="text-right">{prequal.kraCheckedAt ? new Date(prequal.kraCheckedAt).toLocaleDateString("en-KE") : "Not run"}</dd>
            </div>
          </dl>
          {prequal.notes && <p className="rounded-md bg-muted/50 px-3 py-2 text-xs">{prequal.notes}</p>}
          {prequal.kraResult && <p className="break-words rounded-md bg-muted/50 px-3 py-2 font-mono text-[11px]">{prequal.kraResult}</p>}
          {prequal.missing?.length > 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-400">Still needed before approval: {prequal.missing.join(", ")}.</p>
          )}

          {canDecide && (
            <div className="space-y-2 border-t border-border pt-3">
              <div className="flex flex-wrap items-end gap-2">
                <label className="space-y-1">
                  <span className="block text-xs text-muted-foreground">Valid until</span>
                  <input type="date" id="prequal-valid" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} className="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm" />
                </label>
                <label className="min-w-0 flex-1 space-y-1">
                  <span className="block text-xs text-muted-foreground">Notes (required to reject)</span>
                  <input id="prequal-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What was checked, or what is missing" className="w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm" />
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => act(() => decideSupplierPrequal(partyId, "approved", validUntil, notes))} className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-60">
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />} Approve
                </button>
                <button type="button" disabled={busy || !notes.trim()} onClick={() => act(() => decideSupplierPrequal(partyId, "rejected", "", notes))} className="inline-flex items-center gap-1.5 rounded-md border border-destructive/40 px-3 py-1.5 text-sm text-destructive hover:bg-destructive/5 disabled:opacity-60">
                  <ShieldX className="h-4 w-4" /> Reject
                </button>
                <button type="button" disabled={busy} onClick={() => act(() => runKraPinCheck(partyId))} className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-60" title={prequal.kraCheckAvailable ? "Check the PIN with KRA" : "KRA check needs credentials on the server"}>
                  <BadgeCheck className="h-4 w-4" /> Check PIN with KRA
                </button>
                <a href="https://itax.kra.go.ke/KRA-Portal/pinChecker.htm" target="_blank" rel="noreferrer" className="self-center text-xs text-primary hover:underline">
                  Open KRA PIN checker
                </a>
              </div>
            </div>
          )}
        </div>
      </section>
      <DocumentsPanel entityType="supplier" entityId={partyId} title="Prequalification documents" />
    </div>
  );
}
