// Rendered server-side by /api/technical/tickets/[id]/report.
import React from "react";
import { Document, Page, Text, View, StyleSheet } from "@react-pdf/renderer";
import { R, TopBar, RefinedHeader, TitlePill, RefinedFooter, SectionHead, fmtEat } from "../refined";
import { statusLabel, priorityCode, billingClass } from "../../service-desk";

// ============================================
// SERVICE TICKET REPORT — everything about one ticket, compiled when it is
// resolved: the request, every message and call note, visits and sub-tasks,
// findings, work done, time, billing class, the client's confirmation and the
// full history. The report the client confirms and the invoice is backed by.
// ============================================

const { INK, MUTE, GOLD } = R;
const s = StyleSheet.create({
  page: { paddingTop: 26, paddingBottom: 84, paddingHorizontal: 32, fontSize: 9, color: INK, fontFamily: "Helvetica" },
  grid: { flexDirection: "row", flexWrap: "wrap", borderTopWidth: 0.5, borderTopColor: "#E4DCCB", marginBottom: 8 },
  cell: { width: "50%", flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#E4DCCB" },
  k: { width: "38%", backgroundColor: "#FAF6EC", padding: 4, color: MUTE, fontSize: 8 },
  v: { width: "62%", padding: 4 },
  para: { marginBottom: 6, lineHeight: 1.4 },
  row: { flexDirection: "row", borderBottomWidth: 0.5, borderBottomColor: "#EEE", paddingVertical: 3 },
  th: { flexDirection: "row", borderBottomWidth: 0.8, borderBottomColor: GOLD, paddingBottom: 2, marginBottom: 2 },
  small: { fontSize: 8, color: MUTE },
  msg: { marginBottom: 5, paddingLeft: 6, borderLeftWidth: 1.5, borderLeftColor: "#E4DCCB" },
});

const val = (v) => (v === null || v === undefined || v === "" ? "—" : String(v));

function Grid({ rows }) {
  return (
    <View style={s.grid}>
      {rows.map(([k, v]) => (
        <View key={k} style={s.cell} wrap={false}>
          <Text style={s.k}>{k}</Text>
          <Text style={s.v}>{val(v)}</Text>
        </View>
      ))}
    </View>
  );
}

export function ServiceTicketReportPDF({ company, ticket: t, comments = [], links = [], history = [], quoteNumber, invoiceNumber }) {
  const cls = billingClass(t.billing_class);
  const status = { label: statusLabel(t.status).toUpperCase(), bg: R.COAL, color: "#fff" };
  return (
    <Document title={`${t.ticket_number} — ticket report`}>
      <Page size="A4" style={s.page}>
        <TopBar />
        <RefinedHeader
          company={company}
          meta={[
            { k: "Ticket", v: t.ticket_number, mono: true },
            { k: "Logged", v: fmtEat(t.created_at) },
            { k: "Priority", v: priorityCode(t.priority) },
          ]}
        />
        <TitlePill title="SERVICE TICKET REPORT" status={status} />

        <SectionHead>Request</SectionHead>
        <Grid
          rows={[
            ["Client", t.customer_name],
            ["Requested by", [t.requester_name, t.requester_email].filter(Boolean).join(" · ")],
            ["Site", t.site],
            ["Asset / weighbridge", t.asset_ref],
            ["Type", String(t.ticket_type || "").replace(/_/g, " ")],
            ["Channel", String(t.source || "").replace(/_/g, " ")],
            ["Coverage", t.coverage === "none" ? "No contract" : `${t.coverage} ${t.coverage_ref || ""}`],
            ["Technician", t.assignee_name],
          ]}
        />
        <Text style={s.para}>{t.title}</Text>
        {t.description ? <Text style={s.para}>{t.description}</Text> : null}

        <SectionHead>Work done</SectionHead>
        <Text style={s.para}>{val(t.resolution_notes)}</Text>
        {t.root_cause ? <Text style={s.para}>Root cause: {t.root_cause}</Text> : null}
        <Grid
          rows={[
            ["Time spent", `${Number(t.hours_spent || 0)} h`],
            ["Resolved", t.resolved_at ? fmtEat(t.resolved_at) : "—"],
            ["SLA resolution due", t.resolution_due_at ? fmtEat(t.resolution_due_at) : "—"],
            ["Met SLA", t.resolved_at && t.resolution_due_at ? (new Date(t.resolved_at) <= new Date(t.resolution_due_at) ? "Yes" : "No") : "—"],
          ]}
        />

        {links.length > 0 && (
          <View>
            <SectionHead count={links.length}>Parts, departments and documents</SectionHead>
            <View style={s.th}>
              <Text style={[{ width: "18%" }, s.small]}>Department</Text>
              <Text style={[{ width: "44%" }, s.small]}>What</Text>
              <Text style={[{ width: "16%" }, s.small]}>Reference</Text>
              <Text style={[{ width: "22%" }, s.small]}>Outcome</Text>
            </View>
            {links.map((l) => (
              <View key={l.id} style={s.row} wrap={false}>
                <Text style={{ width: "18%" }}>{val(l.department || l.kind)}</Text>
                <Text style={{ width: "44%" }}>{l.title}{l.amount ? ` · KES ${Number(l.amount).toLocaleString("en-KE")}` : ""}</Text>
                <Text style={{ width: "16%" }}>{val(l.ref_number)}</Text>
                <Text style={{ width: "22%" }}>{l.status}{l.done_by_name ? ` · ${l.done_by_name}` : ""}</Text>
              </View>
            ))}
          </View>
        )}

        {comments.filter((c) => !c.is_internal).length > 0 && (
          <View>
            <SectionHead count={comments.filter((c) => !c.is_internal).length}>Messages and call notes</SectionHead>
            {comments.filter((c) => !c.is_internal).map((c) => (
              <View key={c.id} style={s.msg} wrap={false}>
                <Text style={s.small}>{c.author_name} · {fmtEat(c.created_at)}</Text>
                <Text>{c.content}</Text>
              </View>
            ))}
          </View>
        )}

        <SectionHead>Review, billing and closure</SectionHead>
        <Grid
          rows={[
            ["Reviewed by", t.reviewed_by_name ? `${t.reviewed_by_name} · ${fmtEat(t.reviewed_at)}` : "—"],
            ["Billing class", cls ? `${cls.label}${t.billing_reason ? ` — ${t.billing_reason}` : ""}` : "—"],
            ["Quotation", quoteNumber],
            ["Invoice", invoiceNumber],
            ["Client confirmation", t.client_confirmed_at ? `${t.client_confirmed_by} · ${fmtEat(t.client_confirmed_at)}` : t.client_confirm_sent_at ? `Sent ${fmtEat(t.client_confirm_sent_at)}` : "—"],
            ["Reopened", t.reopen_count ? `${t.reopen_count} time(s)` : "No"],
          ]}
        />

        <SectionHead count={history.length}>Trail</SectionHead>
        {history.map((h, i) => (
          <View key={i} style={s.row} wrap={false}>
            <Text style={[{ width: "24%" }, s.small]}>{fmtEat(h.occurred_at)}</Text>
            <Text style={{ width: "22%" }}>{h.user_name}</Text>
            <Text style={{ width: "54%" }}>
              {h.action === "status_changed" ? `${statusLabel(h.from_value)} to ${statusLabel(h.to_value)}` : String(h.action).replace(/_/g, " ")}
              {h.note ? ` — ${h.note}` : ""}
            </Text>
          </View>
        ))}
        <RefinedFooter company={company} serial={t.ticket_number} />
      </Page>
    </Document>
  );
}
