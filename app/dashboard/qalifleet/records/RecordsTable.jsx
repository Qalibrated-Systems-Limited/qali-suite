"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Badge, Btn, Card, DataTable, Modal, SectionHeader, Select } from "@/components/erp-ui";

const TYPES = [
  { value: "", label: "Everything" },
  { value: "check", label: "Daily reports" },
  { value: "trip", label: "Trips" },
  { value: "fuel", label: "Fuel" },
  { value: "expense", label: "Expenses" },
  { value: "problem", label: "Problems" },
  { value: "cash", label: "End-of-day cash" },
  { value: "renewal", label: "Document renewals" },
  { value: "booking", label: "Inspection bookings" },
  { value: "project", label: "Project days" },
  { value: "drive_start", label: "Started driving" },
  { value: "drive_stop", label: "Stopped driving" },
  { value: "renewal_approve", label: "Renewals approved" },
  { value: "renewal_reject", label: "Renewals rejected" },
  { value: "cash_confirm", label: "Cash confirmed" },
  { value: "cash_reject", label: "Cash rejected" },
];

const when = (iso) =>
  new Date(iso).toLocaleString("en-KE", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** The entry's fields, for the detail view. Photos are left out. */
function Fields({ data }) {
  const rows = Object.entries(data ?? {}).filter(([k, v]) => !/fileData|photo/i.test(k) && v !== null && v !== "");
  if (!rows.length) return <p style={{ fontSize: 13, color: "var(--muted-foreground)" }}>No details.</p>;
  return (
    <table style={{ width: "100%", fontSize: 13, borderCollapse: "collapse" }}>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <td style={{ padding: "6px 8px", color: "var(--muted-foreground)", verticalAlign: "top", width: "38%" }}>{k}</td>
            <td style={{ padding: "6px 8px", whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {typeof v === "object" ? JSON.stringify(v, null, 2) : String(v)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function RecordsTable({ rows, next, type }) {
  const router = useRouter();
  const [open, setOpen] = useState(null);
  const go = (params) => {
    const q = new URLSearchParams();
    if (params.type) q.set("type", params.type);
    if (params.before) q.set("before", String(params.before));
    router.push(`/dashboard/qalifleet/records${q.size ? `?${q}` : ""}`);
  };

  const table = rows.map((r) => [
    when(r.occurredAt),
    <Badge key="k" variant={r.kind === "entry" ? "navy" : "default"}>{r.label}</Badge>,
    r.vehicle || "—",
    r.summary || "—",
    <div key="w">{r.userName}<div style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{r.userRole}</div></div>,
    r.kind === "entry" ? <Btn key="o" size="sm" variant="ghost" onClick={() => setOpen(r)}>Details</Btn> : "",
  ]);

  return (
    <Card style={{ padding: 0 }}>
      <div style={{ padding: "16px 18px 0", display: "flex", gap: 14, flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between" }}>
        <SectionHeader title="Records from the phones" sub="Newest first. Every entry a driver or operator made, and every decision on it." />
        <div style={{ minWidth: 220 }}>
          <Select label="Show" value={type ?? ""} onChange={(v) => go({ type: v })} options={TYPES} />
        </div>
      </div>
      <DataTable headers={["When", "What", "Vehicle", "Summary", "Who", ""]} rows={table} empty="Nothing recorded yet." />
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, padding: 12 }}>
        <Btn size="sm" variant="ghost" onClick={() => go({ type })}>Newest</Btn>
        {next && <Btn size="sm" variant="outline" onClick={() => go({ type, before: next })}>Older</Btn>}
      </div>
      {open && (
        <Modal title={`${open.label} · ${when(open.occurredAt)}`} onClose={() => setOpen(null)}>
          <p style={{ fontSize: 13, marginTop: 0 }}>
            <strong>{open.userName}</strong> ({open.userRole}){open.vehicle ? ` · ${open.vehicle}` : ""}
          </p>
          <Fields data={open.data} />
        </Modal>
      )}
    </Card>
  );
}
