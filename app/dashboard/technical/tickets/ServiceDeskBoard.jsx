"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  Plus, X, Loader2, Inbox, User, AlertTriangle, CheckCircle2, FileText, Download, Hand, Play, PauseCircle,
  Building2, Send, RotateCcw, Ban, Receipt, ShieldCheck, Settings2, LayoutDashboard, ScrollText, Search,
} from "lucide-react";
import {
  PRIORITIES, STATUSES, TICKET_TYPES, CHANNELS, BILLING_CLASSES, DEPARTMENT_KINDS, priorityCode, statusLabel,
  slaUsed, suggestedBillingClass, billingClass, OPEN_STATUSES, PRIORITY_RANK,
} from "@/lib/service-desk";
import {
  getServiceTicket, logServiceTicket, triageServiceTicket, selfAssignServiceTicket, startServiceWork, holdForClient,
  escalateToDepartment, completeSubTask, linkQuote, approveQuoteForTicket, recordQuoteDecision, resolveServiceTicket,
  reviewServiceTicket, confirmOnSite, invoiceServiceTicket, linkInvoice, cancelServiceTicket, saveServiceContract,
  saveServiceDeskSettings, getServiceDashboard,
} from "@/app/db/actions/service-desk-actions";
import { addTicketComment } from "@/app/db/actions/helpdesk-actions";

const TONE = {
  slate: "bg-slate-500/10 text-slate-700 dark:text-slate-300",
  sky: "bg-sky-500/10 text-sky-700 dark:text-sky-400",
  amber: "bg-amber-500/15 text-amber-800 dark:text-amber-400",
  violet: "bg-violet-500/10 text-violet-700 dark:text-violet-400",
  emerald: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
  red: "bg-red-500/10 text-red-700 dark:text-red-400",
  muted: "bg-muted text-muted-foreground",
};
const P_TONE = { critical: "bg-red-600 text-white", high: "bg-orange-500 text-white", medium: "bg-sky-600 text-white", low: "bg-slate-500 text-white" };
const field = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40";
const btn = "inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium transition disabled:opacity-50";
const primary = `${btn} bg-primary text-primary-foreground hover:opacity-90`;
const ghost = `${btn} border border-border bg-background hover:bg-muted`;
const when = (d) => (d ? new Date(d).toLocaleString("en-KE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const CLOSED = ["closed", "invoiced", "closed_non_billable", "cancelled"];

// On the Support desk nothing is billed: "Closed — non-billable" is just "Closed",
// and the client is the requester.
const deskLabel = (status, support) =>
  support
    ? status === "closed_non_billable" || status === "closed" ? "Closed" : statusLabel(status).replace("client", "requester")
    : statusLabel(status);

function Pill({ status, support }) {
  return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${TONE[STATUSES[status]?.tone] ?? TONE.muted}`}>{deskLabel(status, support)}</span>;
}

/** The workflow, step by step, with how many tickets are at each step. */
const STAGES = (support) => [
  { id: "logged", label: "Logged", match: ["new"] },
  { id: "triaged", label: "Triaged", match: ["triaged"] },
  { id: "assigned", label: "Assigned", match: ["assigned", "reopened"] },
  { id: "working", label: "In progress", match: ["in_progress", "escalated"] },
  { id: "hold", label: "On hold", match: ["on_hold_department", "on_hold_quote", "on_hold_client", "pending"] },
  { id: "review", label: "Manager review", match: ["pending_review", "resolved"] },
  { id: "confirm", label: support ? "Requester confirms" : "Client confirms", match: ["pending_client"] },
  ...(support ? [] : [{ id: "invoice", label: "To invoice", match: ["closed"] }]),
  { id: "done", label: "Closed", match: support ? ["closed", "closed_non_billable", "invoiced"] : ["invoiced", "closed_non_billable"] },
];

function StepBar({ tickets, support, active, onPick }) {
  const stages = STAGES(support);
  return (
    <ol className="flex gap-1 overflow-x-auto pb-1" aria-label="Workflow steps">
      {stages.map((st, i) => {
        const n = tickets.filter((t) => st.match.includes(t.status)).length;
        const on = active === st.id;
        return (
          <li key={st.id} className="shrink-0">
            <button
              type="button"
              onClick={() => onPick(on ? null : st.id)}
              aria-pressed={on}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition ${on ? "border-primary bg-primary/5" : "border-border bg-card hover:bg-muted/50"}`}
            >
              <span className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-bold ${on ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>{i + 1}</span>
              <span>
                <span className="block font-medium">{st.label}</span>
                <span className="block tabular-nums text-muted-foreground">{n}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
function PBadge({ p }) {
  return <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${P_TONE[p] ?? P_TONE.medium}`}>{priorityCode(p)}</span>;
}
function Sla({ t }) {
  if (CLOSED.includes(t.status) || !t.resolution_due_at) return <span className="text-xs text-muted-foreground">—</span>;
  const used = slaUsed({ createdAt: t.created_at, resolutionDueAt: t.resolution_due_at, slaPausedAt: t.sla_paused_at });
  const pct = Math.min(100, Math.round(used * 100));
  const tone = used >= 1 ? "bg-red-500" : used >= 0.75 ? "bg-amber-500" : "bg-emerald-500";
  return (
    <div className="w-24" title={`${Math.round(used * 100)}% of the resolution window used${t.sla_paused_at ? " — paused" : ""}`}>
      <div className="h-1.5 overflow-hidden rounded bg-muted"><div className={`h-full ${tone}`} style={{ width: `${pct}%` }} /></div>
      <p className="mt-0.5 text-[10px] text-muted-foreground">{t.sla_paused_at ? "paused" : used >= 1 ? "breached" : `due ${when(t.resolution_due_at)}`}</p>
    </div>
  );
}

function Modal({ title, onClose, children, wide }) {
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className={`mt-8 w-full ${wide ? "max-w-3xl" : "max-w-lg"} rounded-xl border border-border bg-card p-5 shadow-xl`} onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold">{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

function Label({ text, children }) {
  return (
    <label className="block space-y-1 text-sm">
      <span className="text-xs font-medium text-muted-foreground">{text}</span>
      {children}
    </label>
  );
}

// ── New ticket ─────────────────────────────────────────────────────────────
const SUPPORT_AREAS = ["IT", "Facilities", "Finance", "HR", "HSE", "Admin", "Other"];

function NewTicket({ data, onClose, onDone }) {
  const me = data.me;
  const support = data.desk === "support";
  const [f, setF] = useState({ title: "", description: "", partyId: "", customerName: "", requesterName: "", requesterEmail: "", site: "", assetRef: "", ticketType: support ? "incident" : "service_request", priority: "medium", channel: me.desk ? "phone" : "technician", takeIt: !me.desk && me.isTechnician, department: "IT", desk: data.desk });
  const [busy, start] = useTransition();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });
  const coverage = f.partyId ? data.contracts.filter((c) => c.party_id === f.partyId && c.is_active && new Date(c.ends_on) >= new Date()) : [];
  return (
    <Modal title="New ticket" onClose={onClose} wide>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Label text="What is the request? *"><input className={field} value={f.title} onChange={set("title")} placeholder="e.g. Weighbridge at Athi River showing zero drift" /></Label></div>
        {support ? (
          <Label text="Area">
            <select className={field} value={f.department} onChange={set("department")}>{SUPPORT_AREAS.map((a) => <option key={a} value={a}>{a}</option>)}</select>
          </Label>
        ) : (
          <>
            <Label text="Client">
              <select className={field} value={f.partyId} onChange={set("partyId")}>
                <option value="">— Not a listed client —</option>
                {data.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Label>
            {!f.partyId && <Label text="Client name"><input className={field} value={f.customerName} onChange={set("customerName")} /></Label>}
          </>
        )}
        <Label text="Requester name"><input className={field} value={f.requesterName} onChange={set("requesterName")} /></Label>
        <Label text="Requester email (acknowledgement and confirmation go here)"><input className={field} type="email" value={f.requesterEmail} onChange={set("requesterEmail")} /></Label>
        <Label text={support ? "Location / office" : "Site"}><input className={field} value={f.site} onChange={set("site")} /></Label>
        <Label text={support ? "Device or system" : "Asset or weighbridge"}><input className={field} value={f.assetRef} onChange={set("assetRef")} /></Label>
        <Label text="Type">
          <select className={field} value={f.ticketType} onChange={set("ticketType")}>{TICKET_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select>
        </Label>
        <Label text="Priority">
          <select className={field} value={f.priority} onChange={set("priority")}>{PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label} — {p.example}</option>)}</select>
        </Label>
        <Label text="Came in by">
          <select className={field} value={f.channel} onChange={set("channel")}>{CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>
        </Label>
        <div className="sm:col-span-2"><Label text="Details"><textarea className={field} rows={3} value={f.description} onChange={set("description")} /></Label></div>
      </div>
      {!support && f.partyId && (
        <p className={`mt-3 rounded-md px-3 py-2 text-xs ${coverage.length ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "bg-muted text-muted-foreground"}`}>
          {coverage.length ? `Active ${coverage.map((c) => `${c.kind} ${c.reference} (to ${c.ends_on})`).join(", ")} — the ticket will be checked against it.` : "No active contract or warranty for this client — the work will be billable."}
        </p>
      )}
      {me.isTechnician && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={f.takeIt} onChange={set("takeIt")} className="h-4 w-4" />
          I received this directly and will take it (above the self-assign limit it goes to the manager)
        </label>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={ghost} onClick={onClose}>Cancel</button>
        <button type="button" className={primary} disabled={busy || f.title.trim().length < 3} onClick={() => start(async () => {
          const r = await logServiceTicket(f);
          if (!r.success) return toast.error(r.error);
          toast.success(r.message);
          onDone(r.ticketId);
        })}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Log ticket</button>
      </div>
    </Modal>
  );
}

// ── The ticket panel ───────────────────────────────────────────────────────
function TicketPanel({ id, data, onClose, onChanged }) {
  const me = data.me;
  const [d, setD] = useState(null);
  const [busy, start] = useTransition();
  const [form, setForm] = useState(null);
  const [comment, setComment] = useState("");
  const load = () => getServiceTicket(id).then((r) => (r.success ? setD(r) : toast.error(r.error)));
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [id]);

  const run = (fn, ...args) => start(async () => {
    const r = await fn(...args);
    if (!r?.success) return toast.error(r?.error || "Could not do that");
    toast.success(r.message);
    setForm(null);
    await load();
    onChanged();
  });

  if (!d) return <Modal title="Ticket" onClose={onClose} wide><p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p></Modal>;
  const t = d.ticket;
  const mine = t.assigned_to_user_id === me.id;
  const worker = mine || me.isManager;
  const open = !CLOSED.includes(t.status);
  const canSelf = me.isTechnician && !t.assigned_to_user_id && ["new", "triaged", "reopened"].includes(t.status) && (me.isManager || PRIORITY_RANK[t.priority] <= PRIORITY_RANK[data.settings.selfAssignMax]);
  const quoteLink = d.links.find((l) => l.kind === "quote" && l.status === "open");
  const support = data.desk === "support";
  const sales = !support && (me.isManager || me.desk);
  const worker_ = support ? "agent" : "technician";

  return (
    <Modal title={`${t.ticket_number}`} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-base font-semibold">{t.title}</p>
            <p className="text-xs text-muted-foreground">{[support ? t.department : t.customer_name, t.site, t.asset_ref].filter(Boolean).join(" · ") || (support ? "—" : "No client recorded")}</p>
          </div>
          <div className="flex items-center gap-2"><PBadge p={t.priority} /><Pill status={t.status} support={support} /></div>
        </div>

        <div className="grid gap-x-4 gap-y-1 rounded-lg bg-muted/40 p-3 text-xs sm:grid-cols-3">
          <p><span className="text-muted-foreground">{support ? "Agent" : "Technician"} </span>{t.assignee_name || "—"}{t.self_assigned ? " (self-assigned)" : ""}</p>
          {support ? (
            <p><span className="text-muted-foreground">Area </span>{t.department || t.category_name || "—"}</p>
          ) : (
            <p><span className="text-muted-foreground">Coverage </span>{t.coverage === "none" ? "No contract" : `${t.coverage} ${t.coverage_ref}`}</p>
          )}
          <p><span className="text-muted-foreground">Requester </span>{t.requester_name || t.requester_email || "—"}</p>
          <p><span className="text-muted-foreground">Logged </span>{when(t.created_at)} by {t.created_by_name}</p>
          <p><span className="text-muted-foreground">Resolution due </span>{when(t.resolution_due_at)}{t.sla_paused_at ? " (paused)" : ""}</p>
          {!support && <p><span className="text-muted-foreground">Billing </span>{billingClass(t.billing_class)?.label ?? "set at review"}</p>}
          {t.hold_reason && <p className="sm:col-span-3"><span className="text-muted-foreground">Waiting on </span>{t.hold_reason}</p>}
          {t.review_comment && <p className="sm:col-span-3"><span className="text-muted-foreground">Manager </span>{t.review_comment}</p>}
          {t.client_rejection && <p className="sm:col-span-3 text-red-700 dark:text-red-400"><span className="text-muted-foreground">{support ? "Requester" : "Client"} said </span>{t.client_rejection}</p>}
        </div>
        {t.description && <p className="whitespace-pre-wrap text-sm">{t.description}</p>}

        {/* Actions, by role and status */}
        <div className="flex flex-wrap gap-2">
          {me.isManager && open && <button className={ghost} onClick={() => setForm({ kind: "triage", priority: t.priority, ticketType: t.ticket_type, assigneeId: t.assigned_to_user_id || "", reason: "" })}><User className="h-4 w-4" /> {t.assigned_to_user_id ? "Reassign / triage" : "Triage & assign"}</button>}
          {canSelf && <button className={primary} disabled={busy} onClick={() => run(selfAssignServiceTicket, id)}><Hand className="h-4 w-4" /> Take it</button>}
          {worker && ["assigned", "reopened", "on_hold_client", "pending", "triaged"].includes(t.status) && t.assigned_to_user_id && <button className={primary} disabled={busy} onClick={() => run(startServiceWork, id)}><Play className="h-4 w-4" /> Start work</button>}
          {worker && ["in_progress", "assigned", "reopened"].includes(t.status) && (
            <>
              <button className={ghost} onClick={() => setForm({ kind: "dept", deptKind: "stores", title: "", refNumber: "", note: "" })}><Building2 className="h-4 w-4" /> Escalate to a department</button>
              <button className={ghost} onClick={() => setForm({ kind: "hold", reason: "" })}><PauseCircle className="h-4 w-4" /> Waiting on {support ? "requester" : "client"}</button>
            </>
          )}
          {!support && (worker || sales) && ["in_progress", "assigned", "triaged", "reopened"].includes(t.status) && <button className={ghost} onClick={() => setForm({ kind: "quote", number: "" })}><FileText className="h-4 w-4" /> Link quotation</button>}
          {t.status === "on_hold_quote" && (worker || sales) && (
            <>
              <button className={primary} disabled={busy} onClick={() => setForm({ kind: "quoteDecision", decision: "accepted", detail: "" })}><CheckCircle2 className="h-4 w-4" /> Client accepted</button>
              <button className={ghost} onClick={() => setForm({ kind: "quoteDecision", decision: "declined", detail: "" })}><Ban className="h-4 w-4" /> Client declined</button>
            </>
          )}
          {mine && ["in_progress", "assigned", "reopened"].includes(t.status) && <button className={primary} onClick={() => setForm({ kind: "resolve", resolutionNotes: t.resolution_notes || "", rootCause: t.root_cause || "", hoursSpent: t.hours_spent || "" })}><CheckCircle2 className="h-4 w-4" /> Resolve & submit</button>}
          {me.isManager && t.status === "pending_review" && <button className={primary} onClick={() => setForm({ kind: "review", decision: "approve", billingClass: support ? "" : suggestedBillingClass(t.coverage), billingReason: "", comment: "" })}><ShieldCheck className="h-4 w-4" /> Review</button>}
          {worker && t.status === "pending_client" && <button className={ghost} onClick={() => setForm({ kind: "onsite", signedBy: "" })}><CheckCircle2 className="h-4 w-4" /> {support ? "Requester confirmed in person" : "Client signed on site"}</button>}
          {t.status === "closed" && !t.invoice_id && me.canInvoice && (
            <>
              {t.quote_id && <button className={primary} disabled={busy} onClick={() => run(invoiceServiceTicket, id)}><Receipt className="h-4 w-4" /> Convert quote to draft invoice</button>}
              <button className={ghost} onClick={() => setForm({ kind: "invoice", number: "" })}><Receipt className="h-4 w-4" /> Link an invoice</button>
            </>
          )}
          {(me.isManager || me.desk) && open && <button className={ghost} onClick={() => setForm({ kind: "cancel", reason: "", duplicateOf: "" })}><Ban className="h-4 w-4" /> Cancel / duplicate</button>}
          <a className={ghost} href={`/api/technical/tickets/${id}/report`} target="_blank" rel="noreferrer"><Download className="h-4 w-4" /> Ticket report</a>
        </div>

        {form && (
          <div className="space-y-3 rounded-lg border border-border p-3">
            {form.kind === "triage" && (
              <>
                <div className="grid gap-2 sm:grid-cols-3">
                  <Label text="Priority"><select className={field} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>{PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select></Label>
                  <Label text="Type"><select className={field} value={form.ticketType} onChange={(e) => setForm({ ...form, ticketType: e.target.value })}>{TICKET_TYPES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</select></Label>
                  <Label text="Technician">
                    <select className={field} value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}>
                      <option value="">— Queue (unassigned) —</option>
                      {data.people.map((p) => <option key={p.id} value={p.id} disabled={p.onLeave}>{p.name} · {p.open} open{p.onLeave ? " · on leave" : ""}</option>)}
                    </select>
                  </Label>
                </div>
                <Label text={t.assigned_to_user_id ? "Why reassign? *" : "Note"}><input className={field} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Label>
                <button className={primary} disabled={busy} onClick={() => run(triageServiceTicket, id, { priority: form.priority, ticketType: form.ticketType, assigneeId: form.assigneeId || null, reason: form.reason })}>Save</button>
              </>
            )}
            {form.kind === "dept" && (
              <>
                <Label text="What is needed">
                  <select className={field} value={form.deptKind} onChange={(e) => setForm({ ...form, deptKind: e.target.value })}>
                    {DEPARTMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.department}: {k.label} ({k.document})</option>)}
                  </select>
                </Label>
                <Label text="Describe it *"><input className={field} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. 2 × 30t load cells, C3" /></Label>
                <Label text="Document number, if raised (MRF, PR, resource request…)"><input className={field} value={form.refNumber} onChange={(e) => setForm({ ...form, refNumber: e.target.value })} /></Label>
                <p className="text-xs text-muted-foreground">The ticket goes On hold — awaiting department, the SLA clock stops, and the department is notified. It returns to In progress when they mark it done.</p>
                <button className={primary} disabled={busy || !form.title.trim()} onClick={() => run(escalateToDepartment, id, { kind: form.deptKind, title: form.title, refNumber: form.refNumber, note: form.note })}>Escalate</button>
              </>
            )}
            {form.kind === "hold" && (
              <>
                <Label text="What are you waiting for from the client? *"><input className={field} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="e.g. Site access on Monday" /></Label>
                <button className={primary} disabled={busy || !form.reason.trim()} onClick={() => run(holdForClient, id, form.reason)}>Put on hold</button>
              </>
            )}
            {form.kind === "quote" && (
              <>
                <Label text={`Quotation number (raised in Sales → Quotes). Over KES ${Number(data.settings.quoteThreshold).toLocaleString("en-KE")} needs the technical manager's approval.`}><input className={field} value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} placeholder="QT-00012" /></Label>
                <button className={primary} disabled={busy || !form.number.trim()} onClick={() => run(linkQuote, id, form.number)}>Link and hold for the client</button>
              </>
            )}
            {form.kind === "quoteDecision" && (
              <>
                <Label text={form.decision === "accepted" ? "LPO number or how it was accepted" : "Why did the client decline? *"}><input className={field} value={form.detail} onChange={(e) => setForm({ ...form, detail: e.target.value })} /></Label>
                <button className={primary} disabled={busy || (form.decision === "declined" && !form.detail.trim())} onClick={() => run(recordQuoteDecision, id, form.decision, form.detail)}>{form.decision === "accepted" ? "Release the work" : "Cancel the ticket"}</button>
              </>
            )}
            {form.kind === "resolve" && (
              <>
                <Label text="Work done *"><textarea className={field} rows={4} value={form.resolutionNotes} onChange={(e) => setForm({ ...form, resolutionNotes: e.target.value })} /></Label>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Label text="Root cause"><input className={field} value={form.rootCause} onChange={(e) => setForm({ ...form, rootCause: e.target.value })} /></Label>
                  <Label text="Hours spent"><input className={field} inputMode="decimal" value={form.hoursSpent} onChange={(e) => setForm({ ...form, hoursSpent: e.target.value })} /></Label>
                </div>
                <p className="text-xs text-muted-foreground">The report is compiled from everything on the ticket and goes to the {support ? "desk manager" : "technical manager"} for review. It is not closed until the {support ? "requester" : "client"} confirms.</p>
                <button className={primary} disabled={busy || !form.resolutionNotes.trim()} onClick={() => run(resolveServiceTicket, id, { resolutionNotes: form.resolutionNotes, rootCause: form.rootCause, hoursSpent: Number(form.hoursSpent) || 0 })}>Submit for review</button>
              </>
            )}
            {form.kind === "review" && (
              <>
                <div className="flex gap-4 text-sm">
                  {["approve", "return"].map((v) => (
                    <label key={v} className="flex items-center gap-1.5"><input type="radio" checked={form.decision === v} onChange={() => setForm({ ...form, decision: v })} /> {v === "approve" ? `Approve and send to the ${support ? "requester" : "client"}` : `Return to the ${worker_}`}</label>
                  ))}
                </div>
                {form.decision === "approve" && !support && (
                  <>
                    <Label text="Billing class *">
                      <select className={field} value={form.billingClass} onChange={(e) => setForm({ ...form, billingClass: e.target.value })}>
                        {BILLING_CLASSES.map((b) => <option key={b.value} value={b.value}>{b.label}{b.billable ? " · billable" : " · non-billable"}</option>)}
                      </select>
                    </Label>
                    {billingClass(form.billingClass)?.needsReason && <Label text="Why is the fee waived? *"><input className={field} value={form.billingReason} onChange={(e) => setForm({ ...form, billingReason: e.target.value })} /></Label>}
                  </>
                )}
                <Label text={form.decision === "return" ? "What needs fixing? *" : "Comment"}><input className={field} value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} /></Label>
                <button className={primary} disabled={busy} onClick={() => start(async () => {
                  const r = await reviewServiceTicket(id, form);
                  if (!r.success) return toast.error(r.error);
                  toast.success(r.message);
                  if (r.confirmUrl && !t.requester_email) toast.info(`No requester email — share this link with the client: ${window.location.origin}${r.confirmUrl}`, { duration: 20000 });
                  setForm(null); await load(); onChanged();
                })}>{form.decision === "approve" ? <><Send className="h-4 w-4" /> Approve</> : <><RotateCcw className="h-4 w-4" /> Return</>}</button>
              </>
            )}
            {form.kind === "onsite" && (
              <>
                <Label text={support ? "Who confirmed it? *" : "Who signed the job card? *"}><input className={field} value={form.signedBy} onChange={(e) => setForm({ ...form, signedBy: e.target.value })} /></Label>
                <button className={primary} disabled={busy || !form.signedBy.trim()} onClick={() => run(confirmOnSite, id, form.signedBy)}>Record and close</button>
              </>
            )}
            {form.kind === "invoice" && (
              <>
                <Label text="Invoice number"><input className={field} value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} /></Label>
                <button className={primary} disabled={busy || !form.number.trim()} onClick={() => run(linkInvoice, id, form.number)}>Link invoice</button>
              </>
            )}
            {form.kind === "cancel" && (
              <>
                <Label text="Reason *"><input className={field} value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Label>
                <Label text="Duplicate of (ticket number, optional)"><input className={field} value={form.duplicateOf} onChange={(e) => setForm({ ...form, duplicateOf: e.target.value })} /></Label>
                <button className={`${btn} bg-red-600 text-white hover:bg-red-700`} disabled={busy || !form.reason.trim()} onClick={() => run(cancelServiceTicket, id, form.reason, form.duplicateOf)}>Cancel ticket</button>
              </>
            )}
            <button className="text-xs text-muted-foreground underline" onClick={() => setForm(null)}>Close form</button>
          </div>
        )}

        {d.links.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sub-tasks and documents</p>
            <ul className="divide-y divide-border rounded-lg border border-border text-sm">
              {d.links.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <p className="font-medium">{l.department || l.kind}: {l.title}</p>
                    <p className="text-xs text-muted-foreground">{l.ref_number || "no document yet"} · {l.requested_by_name} · {when(l.created_at)}{l.done_by_name ? ` · ${l.status} by ${l.done_by_name}` : ""}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] ${l.status === "open" ? TONE.amber : l.status === "done" ? TONE.emerald : TONE.muted}`}>{l.status}</span>
                    {l.status === "open" && l.kind === "quote" && l.note === "approval_required" && me.isManager && <button className={ghost} disabled={busy} onClick={() => run(approveQuoteForTicket, l.id)}>Approve quote</button>}
                    {l.status === "open" && l.kind !== "quote" && <button className={ghost} disabled={busy} onClick={() => { const ref = window.prompt("Document number issued (optional)") ?? ""; run(completeSubTask, l.id, { outcome: "done", refNumber: ref }); }}>Mark done</button>}
                  </div>
                </li>
              ))}
            </ul>
            {quoteLink?.note === "approval_required" && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">This quotation is over the limit and waits for the technical manager.</p>}
          </div>
        )}

        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Messages and call notes</p>
          <div className="max-h-48 space-y-2 overflow-y-auto">
            {d.comments.length === 0 && <p className="text-xs text-muted-foreground">None yet.</p>}
            {d.comments.map((c) => (
              <div key={c.id} className={`rounded-md border-l-2 px-2 py-1 text-sm ${c.is_internal ? "border-amber-500 bg-amber-500/5" : "border-border"}`}>
                <p className="text-[11px] text-muted-foreground">{c.author_name} · {when(c.created_at)}{c.is_internal ? " · internal" : ""}</p>
                <p className="whitespace-pre-wrap">{c.content}</p>
              </div>
            ))}
          </div>
          {open && (mine || me.desk) && (
            <div className="mt-2 flex gap-2">
              <input className={field} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a note, call record or update…" />
              <button className={ghost} disabled={busy || !comment.trim()} onClick={() => run(async () => { const r = await addTicketComment(id, comment, false); if (r?.success !== false && !r?.error) setComment(""); return r?.error ? { success: false, error: r.error } : { success: true, message: "Added" }; })}>Add</button>
            </div>
          )}
        </div>

        <details>
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-muted-foreground">Trail ({d.history.length})</summary>
          <ol className="mt-2 space-y-1 text-xs">
            {d.history.map((h, i) => (
              <li key={i}><span className="text-muted-foreground">{when(h.occurred_at)} · {h.user_name}</span> — {h.action === "status_changed" ? `${statusLabel(h.from_value)} → ${statusLabel(h.to_value)}` : String(h.action).replace(/_/g, " ")}{h.note ? `: ${h.note}` : ""}</li>
            ))}
          </ol>
        </details>
      </div>
    </Modal>
  );
}

// ── Manager dashboard ──────────────────────────────────────────────────────
function Dashboard({ onOpen, desk = "technical" }) {
  const [d, setD] = useState(null);
  const support = desk === "support";
  useEffect(() => { getServiceDashboard(desk).then((r) => (r.success ? setD(r) : toast.error(r.error))); }, [desk]);
  if (!d) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  const q = d.quality || {};
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : "—");
  const sla = d.sla || {};
  const Card = ({ title, children, wide }) => (
    <div className={`rounded-lg border border-border bg-card p-3 ${wide ? "lg:col-span-2" : ""}`}>
      <p className="mb-2 text-sm font-semibold">{title}</p>
      {children}
    </div>
  );
  const Row = ({ t }) => (
    <button type="button" onClick={() => onOpen(t.id)} className="flex w-full items-center justify-between gap-2 rounded px-1 py-1 text-left text-xs hover:bg-muted">
      <span className="truncate"><span className="font-mono">{t.ticket_number}</span> · {t.title}</span>
      <span className="shrink-0 text-muted-foreground">{t.customer_name}</span>
    </button>
  );
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      <Card title={`Workload by ${support ? "agent" : "technician"}`}>
        <table className="w-full text-xs">
          <thead className="text-left text-muted-foreground"><tr><th>Technician</th><th>Assigned</th><th>In progress</th><th>On hold</th><th>Overdue</th><th>Hours (week)</th></tr></thead>
          <tbody>{d.workload.map((w) => <tr key={w.id}><td>{w.name}</td><td>{w.assigned}</td><td>{w.in_progress}</td><td>{w.on_hold}</td><td className={w.overdue ? "font-semibold text-red-600" : ""}>{w.overdue}</td><td>{Number(w.hours_week).toFixed(1)}</td></tr>)}</tbody>
        </table>
        {d.workload.length === 0 && <p className="text-xs text-muted-foreground">Nobody has open tickets.</p>}
      </Card>
      <Card title={`Queue and aging · ${d.queue.length} unassigned`}>
        {d.queue.map((t) => <div key={t.id} className="flex items-center gap-2"><PBadge p={t.priority} /><div className="min-w-0 flex-1"><Row t={t} /></div><span className="text-[11px] text-muted-foreground">{Math.round(t.hours_in_status)}h</span></div>)}
        {d.queue.length === 0 && <p className="text-xs text-muted-foreground">The queue is empty.</p>}
      </Card>
      <Card title="SLA compliance (90 days)">
        <p className="text-xs">Response met {sla.resp_met ?? 0} · breached {sla.resp_breached ?? 0} — {pct(sla.resp_met, (sla.resp_met ?? 0) + (sla.resp_breached ?? 0))}</p>
        <p className="text-xs">Resolution met {sla.res_met ?? 0} · breached {sla.res_breached ?? 0} — {pct(sla.res_met, (sla.res_met ?? 0) + (sla.res_breached ?? 0))}</p>
        <div className="mt-2 flex flex-wrap gap-2">{d.slaByPriority.map((p) => <span key={p.priority} className="rounded bg-muted px-2 py-0.5 text-[11px]">{priorityCode(p.priority)}: {p.met} met · {p.breached} breached{p.overdue ? ` · ${p.overdue} open overdue` : ""}</span>)}</div>
      </Card>
      <Card title="Waiting on departments">
        {d.departments.length === 0 && <p className="text-xs text-muted-foreground">No department sub-tasks in 90 days.</p>}
        {d.departments.map((x) => <p key={x.kind} className="text-xs"><span className="font-medium capitalize">{x.kind}</span> — {x.open} open · average {Math.round(x.avg_hours)}h</p>)}
      </Card>
      <Card title={`Awaiting ${support ? "requester" : "client"} · ${d.awaitingClient.length} (auto-closed this month: ${d.autoClosed})`}>
        {d.awaitingClient.map((t) => <Row key={t.id} t={t} />)}
        {d.awaitingClient.length === 0 && <p className="text-xs text-muted-foreground">Nothing waiting.</p>}
      </Card>
      {!support && (
        <Card title={`Closed but not billed · ${d.notBilled.length}`}>
          {d.notBilled.map((t) => <Row key={t.id} t={t} />)}
          {d.notBilled.length === 0 && <p className="text-xs text-muted-foreground">No revenue leaking.</p>}
        </Card>
      )}
      <Card title="Quality (90 days)">
        <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <p><span className="block text-lg font-bold">{pct(q.first_time, q.closed)}</span>First-time fix</p>
          <p><span className="block text-lg font-bold">{pct(q.reopened, q.closed)}</span>Reopen rate</p>
          <p><span className="block text-lg font-bold">{Math.round(q.mttr_hours ?? 0)}h</span>Mean time to resolve</p>
          <p><span className="block text-lg font-bold">{q.ratings ? Number(q.rating).toFixed(1) : "—"}</span>Client rating ({q.ratings ?? 0})</p>
        </div>
      </Card>
      {!support && <Card title="Contract consumption">
        {d.contracts.length === 0 && <p className="text-xs text-muted-foreground">No active contracts.</p>}
        {d.contracts.map((c) => <p key={c.id} className="text-xs"><span className="font-medium">{c.party_name}</span> · {c.reference}: {c.visits_used}{c.visits_included ? ` / ${c.visits_included}` : ""} visits, {Number(c.hours_used).toFixed(1)}{c.hours_included ? ` / ${c.hours_included}` : ""} h</p>)}
      </Card>}
      <Card title="Problems — repeat incidents (3+ in 90 days)" wide>
        {d.problems.length === 0 && <p className="text-xs text-muted-foreground">No repeats on the same asset or site.</p>}
        {d.problems.map((p, i) => <p key={i} className="text-xs"><span className="font-medium">{p.subject}</span> · {p.customer_name}: {p.incidents} tickets ({(p.tickets || []).slice(0, 5).join(", ")})</p>)}
      </Card>
    </div>
  );
}

// ── Contracts and rules ───────────────────────────────────────────────────
function Contracts({ data, onChanged }) {
  const blank = { id: null, partyId: "", kind: "contract", reference: "", title: "", scope: "", site: "", assetRef: "", startsOn: "", endsOn: "", coversParts: false, visitsIncluded: "", hoursIncluded: "", isActive: true };
  const [f, setF] = useState(null);
  const [busy, start] = useTransition();
  const canEdit = data.me.isManager || data.me.desk;
  return (
    <div className="space-y-3">
      {canEdit && <button className={primary} onClick={() => setF(blank)}><Plus className="h-4 w-4" /> Contract or warranty</button>}
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="bg-muted/40 text-left text-xs text-muted-foreground"><tr><th className="px-3 py-2">Client</th><th className="px-3 py-2">Kind</th><th className="px-3 py-2">Reference</th><th className="px-3 py-2">Period</th><th className="px-3 py-2">Used</th><th /></tr></thead>
          <tbody className="divide-y divide-border">
            {data.contracts.map((c) => (
              <tr key={c.id} className={c.is_active ? "" : "opacity-60"}>
                <td className="px-3 py-2">{c.party_name}<p className="text-xs text-muted-foreground">{[c.site, c.asset_ref].filter(Boolean).join(" · ")}</p></td>
                <td className="px-3 py-2 capitalize">{c.kind}{c.covers_parts ? " · parts" : ""}</td>
                <td className="px-3 py-2">{c.reference}<p className="text-xs text-muted-foreground">{c.title}</p></td>
                <td className="px-3 py-2 text-xs">{String(c.starts_on).slice(0, 10)} → {String(c.ends_on).slice(0, 10)}</td>
                <td className="px-3 py-2 text-xs">{c.visits_used}{c.visits_included ? `/${c.visits_included}` : ""} visits · {Number(c.hours_used).toFixed(1)}{c.hours_included ? `/${c.hours_included}` : ""} h</td>
                <td className="px-3 py-2">{canEdit && <button className="text-xs underline" onClick={() => setF({ id: c.id, partyId: c.party_id, kind: c.kind, reference: c.reference, title: c.title, scope: c.scope, site: c.site, assetRef: c.asset_ref, startsOn: String(c.starts_on).slice(0, 10), endsOn: String(c.ends_on).slice(0, 10), coversParts: c.covers_parts, visitsIncluded: c.visits_included ?? "", hoursIncluded: c.hours_included ?? "", isActive: c.is_active })}>Edit</button>}</td>
              </tr>
            ))}
            {data.contracts.length === 0 && <tr><td colSpan={6} className="px-3 py-8 text-center text-muted-foreground">No contracts or warranties yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {f && (
        <Modal title={f.id ? "Edit contract / warranty" : "New contract / warranty"} onClose={() => setF(null)} wide>
          <div className="grid gap-3 sm:grid-cols-2">
            <Label text="Client *"><select className={field} value={f.partyId} onChange={(e) => setF({ ...f, partyId: e.target.value })}><option value="">Choose…</option>{data.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Label>
            <Label text="Kind"><select className={field} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="contract">Maintenance contract</option><option value="warranty">Warranty</option></select></Label>
            <Label text="Reference *"><input className={field} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Label>
            <Label text="Title"><input className={field} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Label>
            <Label text="Starts *"><input type="date" className={field} value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></Label>
            <Label text="Ends *"><input type="date" className={field} value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} /></Label>
            <Label text="Site (blank = all)"><input className={field} value={f.site} onChange={(e) => setF({ ...f, site: e.target.value })} /></Label>
            <Label text="Asset (blank = all)"><input className={field} value={f.assetRef} onChange={(e) => setF({ ...f, assetRef: e.target.value })} /></Label>
            <Label text="Visits included"><input className={field} inputMode="numeric" value={f.visitsIncluded} onChange={(e) => setF({ ...f, visitsIncluded: e.target.value })} /></Label>
            <Label text="Hours included"><input className={field} inputMode="decimal" value={f.hoursIncluded} onChange={(e) => setF({ ...f, hoursIncluded: e.target.value })} /></Label>
            <div className="sm:col-span-2"><Label text="Scope"><textarea className={field} rows={2} value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })} /></Label></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.coversParts} onChange={(e) => setF({ ...f, coversParts: e.target.checked })} /> Covers parts</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> Active</label>
          </div>
          <div className="mt-4 flex justify-end"><button className={primary} disabled={busy} onClick={() => start(async () => {
            const r = await saveServiceContract({ ...f, visitsIncluded: f.visitsIncluded === "" ? null : Number(f.visitsIncluded), hoursIncluded: f.hoursIncluded === "" ? null : Number(f.hoursIncluded) });
            if (!r.success) return toast.error(r.error);
            toast.success(r.message); setF(null); onChanged();
          })}>Save</button></div>
        </Modal>
      )}
    </div>
  );
}

function Rules({ data, onChanged }) {
  const [s, setS] = useState({ ...data.settings });
  const [busy, start] = useTransition();
  const can = data.me.isManager || data.me.isAdmin;
  const support = data.desk === "support";
  return (
    <div className="max-w-2xl space-y-3 rounded-lg border border-border bg-card p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Label text="Technical ticket prefix (QSL-TKT → QSL-TKT-2612-00087)"><input className={field} disabled={!can} value={s.ticketPrefix} onChange={(e) => setS({ ...s, ticketPrefix: e.target.value })} /></Label>
        <Label text="Support ticket prefix (QSL-SUP → QSL-SUP-2612-00012)"><input className={field} disabled={!can} value={s.supportPrefix} onChange={(e) => setS({ ...s, supportPrefix: e.target.value })} /></Label>
        <Label text="Support mailbox shown to clients"><input className={field} disabled={!can} value={s.supportEmail} onChange={(e) => setS({ ...s, supportEmail: e.target.value })} placeholder="support@qalibrated.com" /></Label>
        <Label text="Remind a silent client after (business days)"><input className={field} disabled={!can} type="number" min={1} value={s.reminderDays} onChange={(e) => setS({ ...s, reminderDays: e.target.value })} /></Label>
        <Label text="Auto-close an unconfirmed ticket after (business days)"><input className={field} disabled={!can} type="number" min={1} value={s.autocloseDays} onChange={(e) => setS({ ...s, autocloseDays: e.target.value })} /></Label>
        <Label text={support ? "Agents may take tickets up to" : "Technicians may take tickets up to"}>
          <select className={field} disabled={!can} value={s.selfAssignMax} onChange={(e) => setS({ ...s, selfAssignMax: e.target.value })}>
            {PRIORITIES.slice().reverse().map((p) => <option key={p.value} value={p.value}>{p.label}{p.value === "medium" ? " (P3–P4 only)" : ""}</option>)}
          </select>
        </Label>
        {!support && <Label text="Quotes above this need the manager's approval (KES)"><input className={field} disabled={!can} inputMode="decimal" value={s.quoteThreshold} onChange={(e) => setS({ ...s, quoteThreshold: e.target.value })} /></Label>}
      </div>
      <p className="text-xs text-muted-foreground">SLA targets per priority are set in Help Desk → SLA policies. Starting targets: P1 respond 1h / resolve 24h, P2 4h / 2 days, P3 1 day / 5 days, P4 2 days / as scheduled. Every step notifies the next person by bell, email and push where turned on.</p>
      {can && <button className={primary} disabled={busy} onClick={() => start(async () => { const r = await saveServiceDeskSettings(s); r.success ? toast.success(r.message) : toast.error(r.error); if (r.success) onChanged(); })}><Settings2 className="h-4 w-4" /> Save rules</button>}
    </div>
  );
}

// ── The board ──────────────────────────────────────────────────────────────
export default function ServiceDeskBoard({ data }) {
  const router = useRouter();
  const params = useSearchParams();
  const me = data.me;
  const support = data.desk === "support";
  const [tab, setTab] = useState(me.isManager ? "awaiting" : me.isTechnician ? "mine" : "all");
  const [stage, setStage] = useState(null);
  const [openId, setOpenId] = useState(params.get("ticket"));
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState("");
  const refresh = () => router.refresh();

  const tabs = [
    { id: "queue", label: "Queue", icon: Inbox, filter: (t) => !t.assigned_to_user_id && ["new", "triaged", "reopened"].includes(t.status) },
    ...(me.isTechnician ? [{ id: "mine", label: "My tickets", icon: User, filter: (t) => t.assigned_to_user_id === me.id && !CLOSED.includes(t.status) }] : []),
    { id: "awaiting", label: "Waiting on me", icon: AlertTriangle, filter: (t) =>
        (me.isManager && (t.status === "pending_review" || (["new", "reopened"].includes(t.status) && !t.assigned_to_user_id))) ||
        (t.assigned_to_user_id === me.id && ["assigned", "reopened"].includes(t.status)) ||
        (me.canInvoice && t.status === "closed") },
    { id: "all", label: "All open", icon: ScrollText, filter: (t) => OPEN_STATUSES.includes(t.status) },
    { id: "closed", label: "Closed", icon: CheckCircle2, filter: (t) => CLOSED.includes(t.status) },
    ...(me.isManager || me.isAdmin ? [{ id: "dashboard", label: "Dashboard", icon: LayoutDashboard }] : []),
    ...(support ? [] : [{ id: "contracts", label: "Contracts", icon: FileText }]),
    { id: "rules", label: "Rules", icon: Settings2 },
  ];
  const current = tabs.find((t) => t.id === tab) ?? tabs[0];
  const counts = useMemo(() => Object.fromEntries(tabs.filter((t) => t.filter).map((t) => [t.id, data.tickets.filter(t.filter).length])), [data.tickets]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => {
    if (!current.filter && !stage) return [];
    const needle = q.trim().toLowerCase();
    const st = stage ? STAGES(support).find((x) => x.id === stage) : null;
    return data.tickets.filter(st ? (t) => st.match.includes(t.status) : current.filter).filter((t) => !needle || [t.ticket_number, t.title, t.customer_name, t.site, t.asset_ref, t.assignee_name].some((v) => String(v ?? "").toLowerCase().includes(needle)));
  }, [data.tickets, current, q, stage, support]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">{support ? "ICT & Support" : "Technical"}</p>
          <h1 className="text-xl font-bold sm:text-2xl">{support ? "Support desk" : "Service desk"}</h1>
          <p className="text-sm text-muted-foreground">
            {support
              ? "Every support request, step by step: logged, triaged, assigned, worked, reviewed by the desk manager, then confirmed by the requester."
              : "One ticket from request to invoice: logged, assigned, worked, reviewed, confirmed by the client, then billed or closed against a contract."}
          </p>
        </div>
        <button className={primary} onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> New ticket</button>
      </div>

      <StepBar tickets={data.tickets} support={support} active={stage} onPick={(id) => { setStage(id); if (id && !tabs.find((t) => t.id === tab)?.filter) setTab("all"); }} />

      <div className="flex gap-1 overflow-x-auto border-b border-border">
        {tabs.map((t) => (
          <button key={t.id} type="button" onClick={() => { setTab(t.id); setStage(null); }} className={`flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm ${tab === t.id ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
            <t.icon className="h-4 w-4" /> {t.label}{counts[t.id] !== undefined ? <span className="rounded-full bg-muted px-1.5 text-[11px]">{counts[t.id]}</span> : null}
          </button>
        ))}
      </div>

      {tab === "dashboard" ? <Dashboard onOpen={setOpenId} desk={data.desk} /> : tab === "contracts" ? <Contracts data={data} onChanged={refresh} /> : tab === "rules" ? <Rules data={data} onChanged={refresh} /> : (
        <>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input type="search" aria-label="Search tickets" value={q} onChange={(e) => setQ(e.target.value)} placeholder={support ? "Search by number, area, location, device or agent…" : "Search by number, client, site, asset or technician…"} className={`${field} pl-9`} />
          </div>
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
                <tr><th className="px-3 py-2">Ticket</th><th className="px-3 py-2">Request</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">{support ? "Agent" : "Technician"}</th><th className="px-3 py-2">SLA</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.length === 0 && <tr><td colSpan={5} className="px-3 py-10 text-center text-muted-foreground">Nothing here.</td></tr>}
                {rows.map((t) => (
                  <tr key={t.id} className="cursor-pointer hover:bg-muted/40" onClick={() => setOpenId(t.id)}>
                    <td className="whitespace-nowrap px-3 py-2"><div className="flex items-center gap-2"><PBadge p={t.priority} /><span className="font-mono text-xs">{t.ticket_number}</span></div><p className="mt-0.5 text-[11px] text-muted-foreground">{when(t.created_at)}</p></td>
                    <td className="px-3 py-2"><p className="font-medium">{t.title}</p><p className="text-xs text-muted-foreground">{[support ? t.department : t.customer_name, t.site, t.asset_ref].filter(Boolean).join(" · ")}{!support && t.coverage !== "none" ? ` · ${t.coverage}` : ""}</p></td>
                    <td className="px-3 py-2"><Pill status={t.status} support={support} />{t.open_links > 0 && <p className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-400">{t.open_links} open sub-task{t.open_links === 1 ? "" : "s"}</p>}</td>
                    <td className="px-3 py-2 text-xs">{t.assignee_name || <span className="text-muted-foreground">Queue</span>}{t.self_assigned ? <span className="text-muted-foreground"> · self</span> : ""}</td>
                    <td className="px-3 py-2"><Sla t={t} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {creating && <NewTicket data={data} onClose={() => setCreating(false)} onDone={(id) => { setCreating(false); refresh(); setOpenId(id); }} />}
      {openId && <TicketPanel id={openId} data={data} onClose={() => setOpenId(null)} onChanged={refresh} />}
    </div>
  );
}
