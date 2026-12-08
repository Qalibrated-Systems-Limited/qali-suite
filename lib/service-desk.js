// ============================================
// SERVICE DESK — the ticket-to-invoice workflow's rules, in one place.
// Plain JS (no server-only): the screens read the same labels and rules
// the server enforces.
// ============================================

/** Priority as the desk speaks it (P1–P4), stored as the help desk's words. */
export const PRIORITIES = [
  { value: "critical", code: "P1", label: "P1 Critical", example: "Weighbridge down, client cannot trade" },
  { value: "high", code: "P2", label: "P2 High", example: "Equipment working but readings in doubt" },
  { value: "medium", code: "P3", label: "P3 Medium", example: "Scheduled service, non-urgent fault" },
  { value: "low", code: "P4", label: "P4 Low", example: "Enquiry, document or quote request" },
];
export const PRIORITY_RANK = { low: 1, medium: 2, high: 3, critical: 4 };
export const priorityCode = (p) => PRIORITIES.find((x) => x.value === p)?.code ?? "P3";

/**
 * Starting SLA targets, in hours (business days counted as 24h for the
 * clock). A company's own SLA policies, and a client's contract, override.
 */
export const SLA_DEFAULTS = {
  critical: { resp: 1, res: 24 },
  high: { resp: 4, res: 48 },
  medium: { resp: 24, res: 120 },
  low: { resp: 48, res: 240 },
};

export const STATUSES = {
  new: { label: "New", tone: "slate", open: true },
  triaged: { label: "Triaged", tone: "slate", open: true },
  assigned: { label: "Assigned", tone: "sky", open: true },
  in_progress: { label: "In progress", tone: "sky", open: true },
  on_hold_department: { label: "On hold — awaiting department", tone: "amber", open: true, hold: true },
  on_hold_quote: { label: "On hold — awaiting quote approval", tone: "amber", open: true, hold: true },
  on_hold_client: { label: "On hold — awaiting client / access", tone: "amber", open: true, hold: true },
  pending_review: { label: "Resolved — pending review", tone: "violet", open: true },
  pending_client: { label: "Pending client confirmation", tone: "violet", open: true },
  reopened: { label: "Reopened", tone: "red", open: true },
  closed: { label: "Closed — to invoice", tone: "emerald", open: false },
  invoiced: { label: "Invoiced", tone: "emerald", open: false },
  closed_non_billable: { label: "Closed — non-billable", tone: "emerald", open: false },
  cancelled: { label: "Cancelled", tone: "muted", open: false },
  // Tickets raised before the service desk:
  pending: { label: "Pending (customer)", tone: "amber", open: true, hold: true },
  escalated: { label: "Escalated", tone: "red", open: true },
  resolved: { label: "Resolved", tone: "violet", open: true },
};
export const HOLD_STATUSES = Object.keys(STATUSES).filter((k) => STATUSES[k].hold);
export const OPEN_STATUSES = Object.keys(STATUSES).filter((k) => STATUSES[k].open);
export const statusLabel = (s) => STATUSES[s]?.label ?? s;

export const TICKET_TYPES = [
  { value: "service_request", label: "Service request" },
  { value: "incident", label: "Incident" },
  { value: "problem", label: "Problem" },
  { value: "calibration", label: "Calibration" },
  { value: "inspection", label: "Inspection" },
  { value: "enquiry", label: "Enquiry" },
  { value: "complaint", label: "Complaint" },
  { value: "question", label: "Question" },
];

export const CHANNELS = [
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone call" },
  { value: "walk_in", label: "Walk-in" },
  { value: "whatsapp", label: "WhatsApp" },
  { value: "portal", label: "Portal form" },
  { value: "technician", label: "Received by a technician" },
  { value: "manual", label: "Other" },
];

/**
 * Billing classes — decided once, by the technical manager, at report review.
 * `billable` decides whether closure leads to an invoice.
 */
export const BILLING_CLASSES = [
  { value: "contract_in_scope", label: "Maintenance contract — in scope, no parts", billable: false, coverage: "contract" },
  { value: "contract_extras", label: "Maintenance contract — parts or out-of-scope work", billable: true, coverage: "contract" },
  { value: "warranty", label: "Under warranty", billable: false, coverage: "warranty" },
  { value: "billable", label: "No contract — billable", billable: true, coverage: "none" },
  { value: "survey_fee", label: "Site visit / survey — fee charged", billable: true },
  { value: "survey_waived", label: "Site visit / survey — fee waived (give a reason)", billable: false, needsReason: true },
  { value: "emergency_callout", label: "Emergency call-out at published rates", billable: true, coverage: "none" },
];
export const billingClass = (v) => BILLING_CLASSES.find((b) => b.value === v) ?? null;
export const isBillable = (v) => Boolean(billingClass(v)?.billable);

/** The class a ticket's coverage suggests; the manager confirms or changes it. */
export function suggestedBillingClass(coverage) {
  if (coverage === "contract") return "contract_in_scope";
  if (coverage === "warranty") return "warranty";
  return "billable";
}

/** Department escalations (step 8a): who a sub-task goes to. */
export const DEPARTMENT_KINDS = [
  { value: "stores", label: "Spare parts, materials, consumables", department: "Stores", document: "Material requisition (MRF)" },
  { value: "procurement", label: "Item not in stock — buy it", department: "Procurement", document: "Purchase request → PO" },
  { value: "resources", label: "Tools, test weights, reference equipment", department: "Stores / lab", document: "Resource request" },
  { value: "fleet", label: "Vehicle", department: "Fleet / admin", document: "Resource request" },
  { value: "finance", label: "Per diem, imprest, fuel", department: "Finance", document: "Per diem request" },
  { value: "vendor", label: "OEM / vendor (L4): warranty claim or factory repair", department: "Vendor", document: "Vendor case" },
];
export const DOCUMENT_KINDS = ["quote", "invoice", "calibration", "inspection", "report", "other"];

/** Adds n business days (Mon–Fri) to a date. */
export function addBusinessDays(from, n) {
  const d = new Date(from);
  let left = n;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    const day = d.getDay();
    if (day !== 0 && day !== 6) left--;
  }
  return d;
}

/** Whole business days between two dates (Mon–Fri). */
export function businessDaysBetween(from, to) {
  const a = new Date(from);
  const b = new Date(to);
  let n = 0;
  while (a < b) {
    a.setDate(a.getDate() + 1);
    const day = a.getDay();
    if (day !== 0 && day !== 6 && a <= b) n++;
  }
  return n;
}

/** Share of the resolution window already used, 0–∞ (1 = due now). */
export function slaUsed(ticket, now = new Date()) {
  if (!ticket?.resolutionDueAt || !ticket?.createdAt) return 0;
  const start = new Date(ticket.createdAt).getTime();
  const due = new Date(ticket.resolutionDueAt).getTime();
  const at = ticket.slaPausedAt ? new Date(ticket.slaPausedAt).getTime() : now.getTime();
  return due > start ? (at - start) / (due - start) : 0;
}

/** "QSL-TKT-2612-00087" from a prefix, a date and a running number. */
export function formatTicketNumber(prefix, date, n) {
  const d = new Date(date);
  const yymm = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}`;
  return `${prefix}-${yymm}-${String(n).padStart(5, "0")}`;
}
