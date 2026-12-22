"use client";

import { useActionState, useState } from "react";
import { decideCash, decideRenewal } from "@/app/db/actions/qalifleet-actions";
import { Alert, Badge, Btn, Card, DataTable, Modal, SectionHeader, Tabs, fmt } from "@/components/erp-ui";

const when = (iso) =>
  iso ? new Date(iso).toLocaleString("en-KE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
const money = (n, cur) => `${cur ? `${cur} ` : ""}${Number(n ?? 0).toLocaleString("en-KE")}`;

const STATUS = {
  Pending: "amber",
  Approved: "green",
  Confirmed: "green",
  Rejected: "red",
};

/** Approve / reject one request. A rejection asks for the reason first. */
function Decide({ id, action, approveLabel, what }) {
  const [state, formAction, pending] = useActionState(action, {});
  const [rejecting, setRejecting] = useState(false);
  // On success the request leaves the list, and this row with it.
  return (
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <form action={formAction}>
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="decision" value="approve" />
        <Btn type="submit" size="sm" variant="green" disabled={pending}>{approveLabel}</Btn>
      </form>
      <Btn size="sm" variant="ghost" disabled={pending} onClick={() => setRejecting(true)}>Reject</Btn>
      {state?.error && !rejecting && <span style={{ color: "var(--erp-red)", fontSize: 12 }}>{state.error}</span>}
      {rejecting && (
        <Modal title={`Reject this ${what}`} onClose={() => setRejecting(false)} width={460}>
          <form action={formAction}>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="decision" value="reject" />
            {state?.error && <Alert type="error">{state.error}</Alert>}
            <label style={{ display: "block", fontSize: 12, fontWeight: 600, marginBottom: 5 }}>Why? The driver sees this.</label>
            <textarea name="reason" required minLength={3} maxLength={500} rows={3} autoFocus style={{ width: "100%", padding: "9px 12px", border: "1.5px solid var(--border)", borderRadius: 7, fontSize: 13, background: "var(--background)", color: "var(--foreground)", boxSizing: "border-box" }} />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
              <Btn variant="ghost" onClick={() => setRejecting(false)}>Cancel</Btn>
              <Btn type="submit" variant="danger" disabled={pending}>Reject</Btn>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}

export default function ApprovalsBoard({ renewals, cash, vehicles, currency, canApprove, canConfirm }) {
  const [tab, setTab] = useState("renewals");
  const [show, setShow] = useState("Pending");
  const vehicle = (id) => (vehicles[id] ? `${id} · ${vehicles[id].reg}` : id || "—");
  const pendingR = renewals.filter((r) => r.status === "Pending").length;
  const pendingC = cash.filter((c) => c.status === "Pending").length;

  const filterRow = (r) => show === "all" || r.status === show;
  const statusCell = (r) => (
    <div>
      <Badge variant={STATUS[r.status]}>{r.status}</Badge>
      {r.decidedBy && <div style={{ fontSize: 11, color: "var(--muted-foreground)", marginTop: 3 }}>{r.decidedBy}, {when(r.decidedAt)}</div>}
      {r.reason && <div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>“{r.reason}”</div>}
    </div>
  );

  const renewalRows = renewals.filter(filterRow).map((r) => [
    vehicle(r.vehicle),
    <div key="d"><strong>{r.item}</strong>{r.ref && <div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>Ref {r.ref}</div>}</div>,
    `${r.starts ? fmt.date(r.starts) : "—"} to ${fmt.date(r.expires)}`,
    r.fileName ? <span title="The scan stays on the driver's phone for now">📎 {r.fileName}</span> : "—",
    <div key="s">{r.submittedBy}<div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{when(r.submittedAt)}</div></div>,
    r.status === "Pending" && canApprove
      ? <Decide key="a" id={r.id} action={decideRenewal} approveLabel="Approve" what="renewal" />
      : statusCell(r),
  ]);

  const cashRows = cash.filter(filterRow).map((c) => {
    const off = c.expected != null && Math.abs(c.cash + c.direct - c.expected) > 0.5;
    return [
      vehicle(c.vehicle),
      c.trip,
      <div key="m">
        {money(c.cash, currency)} cash · {money(c.direct, currency)} direct{c.mode ? ` (${c.mode})` : ""}
        {c.expected != null && (
          <div style={{ fontSize: 11, color: off ? "var(--erp-red)" : "var(--muted-foreground)" }}>
            Expected {money(c.expected, currency)}{off ? " — does not match" : ""}
          </div>
        )}
      </div>,
      <div key="s">{c.submittedBy}<div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{when(c.submittedAt)}</div></div>,
      c.status === "Pending" && canConfirm
        ? <Decide key="a" id={c.id} action={decideCash} approveLabel="Confirm" what="payment" />
        : statusCell(c),
    ];
  });

  return (
    <>
      <Tabs
        tabs={[
          { id: "renewals", label: `Document renewals${pendingR ? ` (${pendingR})` : ""}` },
          { id: "cash", label: `Cash from drivers${pendingC ? ` (${pendingC})` : ""}` },
        ]}
        active={tab}
        setActive={setTab}
      />
      <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
        {[["Pending", "Waiting"], ["all", "Everything"]].map(([k, label]) => (
          <Btn key={k} size="sm" variant={show === k ? "primary" : "ghost"} onClick={() => setShow(k)}>{label}</Btn>
        ))}
      </div>
      {tab === "renewals" && !canApprove && <Alert type="info">Your role sees renewals but cannot approve them.</Alert>}
      {tab === "cash" && !canConfirm && <Alert type="info">Your role sees declared cash but cannot confirm it.</Alert>}
      <Card style={{ padding: 0 }}>
        <div style={{ padding: "16px 18px 0" }}>
          {tab === "renewals" ? (
            <SectionHeader title="Document renewals" sub="Drivers send the new certificate from the phone. Approving it replaces the old document on every phone." />
          ) : (
            <SectionHeader title="Cash from drivers" sub="What drivers declared at the end of the day, per delivery." />
          )}
        </div>
        {tab === "renewals" ? (
          <DataTable headers={["Vehicle", "Document", "Valid", "Scan", "Sent by", ""]} rows={renewalRows} empty={show === "Pending" ? "No renewals waiting." : "No renewals yet."} />
        ) : (
          <DataTable headers={["Vehicle", "Trip", "Declared", "Sent by", ""]} rows={cashRows} empty={show === "Pending" ? "No cash waiting." : "No cash declared yet."} />
        )}
      </Card>
    </>
  );
}
