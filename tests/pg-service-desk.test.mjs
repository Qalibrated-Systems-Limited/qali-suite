/**
 * The service desk: one ticket from request to invoice
 * (QaliSuite Service Desk — Ticket-to-Invoice Workflow).
 *
 * Skipped unless DATABASE_URL is set.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import postgres from "postgres";
import { randomUUID } from "node:crypto";

const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_URL = process.env.DIRECT_DATABASE_URL || DATABASE_URL;
const suite = DATABASE_URL ? describe : describe.skip;

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/utils/tenant-utils", () => ({ getTenantContext: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendInternalNotificationEmail: vi.fn(async () => ({ ok: true })) }));

const { getTenantContext } = await import("@/lib/utils/tenant-utils");
const email = await import("@/lib/email");
const desk = await import("@/app/db/actions/service-desk-actions");
const pub = await import("@/app/db/serviceDeskPublic");

suite("service desk: ticket to invoice", () => {
  let admin, co, mongo, client;
  const p = {};
  const as = (k) => getTenantContext.mockResolvedValue({ user: { id: p[k].id, name: p[k].name, role: p[k].role }, companyId: mongo });
  const ticket = async (id) => (await admin`SELECT * FROM helpdesk_tickets WHERE id = ${id}`)[0];
  const tokenOf = (confirmUrl) => confirmUrl.split("/").pop();

  beforeAll(() => {
    admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await admin?.end();
  });
  beforeEach(async () => {
    await admin`TRUNCATE companies, users, _migration_id_map, entry_counters CASCADE`;
    co = randomUUID();
    mongo = randomUUID().replace(/-/g, "").slice(0, 24);
    await admin`INSERT INTO companies (id, name, slug) VALUES (${co}, 'QSL', ${"q-" + co.slice(0, 8)})`;
    await admin`INSERT INTO _migration_id_map (collection, old_object_id, new_uuid) VALUES ('companies', ${mongo}, ${co})`;
    await admin`INSERT INTO custom_roles (company_id, name, base_role) VALUES (${co}, 'Technical Manager', 'Manager')`;
    for (const [key, role, accessRole, dept] of [
      ["tech", "Employee", "Employee", "Technical"],
      ["tm", "Manager", "Technical Manager", "Technical"],
      ["store", "Store Manager", "Store Manager", "Stores"],
      ["acct", "Accountant", "Accountant", "Finance"],
    ]) {
      const id = randomUUID();
      await admin`INSERT INTO users (id, name, email, role, department, home_company_id, status)
                  VALUES (${id}, ${key}, ${key + "-" + id.slice(0, 6) + "@x.co"}, ${role}, ${dept}, ${co}, 'active')`;
      await admin`INSERT INTO user_company_access (user_id, company_id, role, status, granted_via)
                  VALUES (${id}, ${co}, ${accessRole}, 'active', 'manual')`;
      p[key] = { id, name: key, role };
    }
    client = randomUUID();
    await admin`INSERT INTO parties (id, company_id, primary_type, is_customer, name, email) VALUES (${client}, ${co}, 'customer', true, 'Athi Millers', 'ops@athi.example')`;
    email.sendInternalNotificationEmail.mockClear();
  });

  const contract = async () => {
    as("tm");
    const r = await desk.saveServiceContract({ partyId: client, kind: "contract", reference: "AMC-2026-01", startsOn: "2026-01-01", endsOn: "2027-12-31", visitsIncluded: 4 });
    expect(r.success, r.error).toBe(true);
  };

  it("numbers tickets QSL-TKT-YYMM-00001, checks coverage and acknowledges the client", async () => {
    await contract();
    as("tech");
    const r = await desk.logServiceTicket({ title: "Weighbridge reads zero drift", partyId: client, priority: "medium", takeIt: true, site: "Athi River" });
    expect(r.success, r.error).toBe(true);
    expect(r.ticketNumber).toMatch(/^QSL-TKT-\d{4}-00001$/);
    const t = await ticket(r.ticketId);
    expect(t).toMatchObject({ coverage: "contract", coverage_ref: "AMC-2026-01", status: "assigned", assigned_to_user_id: p.tech.id, self_assigned: true, source: "technician", requester_email: "ops@athi.example" });
    expect(email.sendInternalNotificationEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "ops@athi.example" }));
  });

  it("lets a technician take P3–P4 from the queue, not P1–P2", async () => {
    as("tm");
    const hi = await desk.logServiceTicket({ title: "Weighbridge down", partyId: client, priority: "critical" });
    const lo = await desk.logServiceTicket({ title: "Calibration due", partyId: client, priority: "low" });
    as("tech");
    expect((await desk.selfAssignServiceTicket(hi.ticketId)).error).toMatch(/P1 tickets are assigned by the technical manager/);
    expect((await desk.selfAssignServiceTicket(lo.ticketId)).success).toBe(true);
    expect((await desk.triageServiceTicket(hi.ticketId, { assigneeId: p.tech.id })).error).toMatch(/Only the technical manager/);
  });

  it("runs request → department hold → review → client reopen → close → not billed", async () => {
    await contract();
    as("tm");
    const r = await desk.logServiceTicket({ title: "Load cell fault", partyId: client, priority: "high" });
    expect((await desk.triageServiceTicket(r.ticketId, { assigneeId: p.tech.id })).success).toBe(true);
    as("tech");
    expect((await desk.startServiceWork(r.ticketId)).success).toBe(true);

    // 8a: parts from Stores — on hold, SLA stops; Stores' "done" releases it.
    expect((await desk.escalateToDepartment(r.ticketId, { kind: "stores", title: "2 x 30t load cells" })).success).toBe(true);
    let t = await ticket(r.ticketId);
    expect(t.status).toBe("on_hold_department");
    expect(t.sla_paused_at).not.toBeNull();
    const [link] = await admin`SELECT id::text FROM helpdesk_ticket_links WHERE ticket_id = ${r.ticketId}`;
    expect((await desk.completeSubTask(link.id, { outcome: "done", refNumber: "MRF-0007" })).error).toMatch(/This sub-task is for Stores/);
    as("store");
    expect((await desk.completeSubTask(link.id, { outcome: "done", refNumber: "MRF-0007" })).success).toBe(true);
    t = await ticket(r.ticketId);
    expect(t.status).toBe("in_progress");
    expect(t.sla_paused_at).toBeNull();

    // 9–10: resolve; the technician cannot review; the manager returns, then approves.
    as("tech");
    expect((await desk.resolveServiceTicket(r.ticketId, { resolutionNotes: "Replaced two load cells, recalibrated", hoursSpent: 5 })).success).toBe(true);
    expect((await desk.reviewServiceTicket(r.ticketId, { decision: "approve", billingClass: "contract_extras" })).error).toMatch(/Only the technical manager/);
    as("tm");
    expect((await desk.reviewServiceTicket(r.ticketId, { decision: "approve" })).error).toMatch(/billing class/);
    expect((await desk.reviewServiceTicket(r.ticketId, { decision: "return", comment: "Attach the calibration results" })).success).toBe(true);
    expect((await ticket(r.ticketId)).returned_count).toBe(1);
    as("tech");
    await desk.resolveServiceTicket(r.ticketId, { resolutionNotes: "Replaced two load cells, recalibrated; results attached", hoursSpent: 6 });
    as("tm");
    const ok1 = await desk.reviewServiceTicket(r.ticketId, { decision: "approve", billingClass: "contract_extras" });
    expect(ok1.success, ok1.error).toBe(true);
    expect((await ticket(r.ticketId)).status).toBe("pending_client");

    // 11: the client rejects — reopened to the same technician.
    const shown = await pub.ticketForClient(tokenOf(ok1.confirmUrl));
    expect(shown).toMatchObject({ title: "Load cell fault", technician: "tech" });
    const no = await pub.clientDecision(tokenOf(ok1.confirmUrl), { approve: false, name: "Jane Ops", comment: "Still drifting at 20t" });
    expect(no.success).toBe(true);
    t = await ticket(r.ticketId);
    expect(t).toMatchObject({ status: "reopened", reopen_count: 1, assigned_to_user_id: p.tech.id, client_rejection: "Still drifting at 20t" });
    expect((await pub.clientDecision(tokenOf(ok1.confirmUrl), { approve: true, name: "Jane", comment: "" })).success).toBe(false);

    // Again, then the client confirms: billable → closed, awaiting invoice.
    as("tech");
    await desk.startServiceWork(r.ticketId);
    await desk.resolveServiceTicket(r.ticketId, { resolutionNotes: "Re-shimmed, verified at 20t", hoursSpent: 2 });
    as("tm");
    const ok2 = await desk.reviewServiceTicket(r.ticketId, { decision: "approve", billingClass: "contract_extras" });
    const yes = await pub.clientDecision(tokenOf(ok2.confirmUrl), { approve: true, name: "Jane Ops", comment: "Good", rating: 4 });
    expect(yes.success).toBe(true);
    t = await ticket(r.ticketId);
    expect(t).toMatchObject({ status: "closed", client_confirmed_by: "Jane Ops", satisfaction_rating: 4 });

    const dash = await desk.getServiceDashboard();
    expect(dash.success, dash.error).toBe(true);
    expect(dash.notBilled.map((x) => x.id)).toContain(r.ticketId);
    as("acct");
    expect((await desk.invoiceServiceTicket(r.ticketId)).error).toMatch(/Link the quotation first/);
  });

  it("closes in-scope contract work as non-billable, and refuses a class the client is not covered for", async () => {
    as("tm");
    const r = await desk.logServiceTicket({ title: "Routine service", partyId: client, priority: "low" });
    await desk.triageServiceTicket(r.ticketId, { assigneeId: p.tech.id });
    as("tech");
    await desk.startServiceWork(r.ticketId);
    await desk.resolveServiceTicket(r.ticketId, { resolutionNotes: "Serviced", hoursSpent: 1 });
    as("tm");
    expect((await desk.reviewServiceTicket(r.ticketId, { decision: "approve", billingClass: "contract_in_scope" })).error).toMatch(/no active contract/);
    expect((await desk.reviewServiceTicket(r.ticketId, { decision: "approve", billingClass: "survey_waived" })).error).toMatch(/reason/);
    const ok = await desk.reviewServiceTicket(r.ticketId, { decision: "approve", billingClass: "survey_waived", billingReason: "Goodwill visit" });
    as("tech");
    expect((await desk.confirmOnSite(r.ticketId, "John Gate")).success).toBe(true);
    expect((await ticket(r.ticketId)).status).toBe("closed_non_billable");
    expect(ok.success).toBe(true);
  });

  it("reminds a silent client, then closes it automatically", async () => {
    as("tm");
    const r = await desk.logServiceTicket({ title: "Indicator replaced", partyId: client, priority: "low" });
    await desk.triageServiceTicket(r.ticketId, { assigneeId: p.tech.id });
    as("tech");
    await desk.startServiceWork(r.ticketId);
    await desk.resolveServiceTicket(r.ticketId, { resolutionNotes: "Done" });
    as("tm");
    await desk.reviewServiceTicket(r.ticketId, { decision: "approve", billingClass: "billable" });
    const sent = new Date((await ticket(r.ticketId)).client_confirm_sent_at);
    const day = (n) => new Date(sent.getTime() + n * 864e5);
    expect(await pub.runServiceDeskJob(co, day(4))).toMatchObject({ reminders: 1, autoClosed: 0 });
    expect((await ticket(r.ticketId)).client_reminded_at).not.toBeNull();
    expect(await pub.runServiceDeskJob(co, day(9))).toMatchObject({ autoClosed: 1 });
    expect(await ticket(r.ticketId)).toMatchObject({ status: "closed", auto_closed: true });
  });

  it("raises SLA alerts at 75%, 100% and 150% once each", async () => {
    as("tm");
    const r = await desk.logServiceTicket({ title: "Weighbridge down", partyId: client, priority: "critical" });
    const t0 = await ticket(r.ticketId);
    const created = new Date(t0.created_at).getTime();
    const due = new Date(t0.resolution_due_at).getTime();
    const at = (f) => new Date(created + (due - created) * f);
    expect((await pub.runServiceDeskJob(co, at(0.8))).alerts).toBe(1);
    expect((await pub.runServiceDeskJob(co, at(0.9))).alerts).toBe(0);
    expect((await pub.runServiceDeskJob(co, at(1.01))).alerts).toBe(1);
    expect((await ticket(r.ticketId)).sla_alerted).toBe(150); // a P1 breach goes straight to the MD level
  });

  it("runs a Support ticket the same way, with the requester confirming in the app", async () => {
    // The requester raises it; Dan at the desk (Store Manager is a help desk role) works it.
    as("acct");
    const r = await desk.logServiceTicket({ title: "Laptop will not join the Wi-Fi", desk: "support", department: "IT", priority: "medium" });
    expect(r.success, r.error).toBe(true);
    expect(r.ticketNumber).toMatch(/^QSL-SUP-\d{4}-00001$/);
    expect((await ticket(r.ticketId)).department).toBe("IT");

    as("tm"); // a Manager leads the Support desk as well
    expect((await desk.triageServiceTicket(r.ticketId, { assigneeId: p.store.id })).success).toBe(true);
    as("store");
    expect((await desk.startServiceWork(r.ticketId)).success).toBe(true);
    expect((await desk.linkQuote(r.ticketId, "QT-1")).error).toMatch(/Support tickets are not quoted/);
    expect((await desk.resolveServiceTicket(r.ticketId, { resolutionNotes: "Reset the network profile" })).success).toBe(true);
    as("tm");
    const ok1 = await desk.reviewServiceTicket(r.ticketId, { decision: "approve" });
    expect(ok1.success, ok1.error).toBe(true);
    expect(await ticket(r.ticketId)).toMatchObject({ status: "pending_client", billing_class: null });

    // Someone else cannot confirm it; the requester can — and reopens it.
    as("store");
    expect((await desk.confirmAsRequester(r.ticketId, { approve: true })).error).toMatch(/Only the person who raised/);
    as("acct");
    expect((await desk.confirmAsRequester(r.ticketId, { approve: false, comment: "Drops again after lunch" })).success).toBe(true);
    expect(await ticket(r.ticketId)).toMatchObject({ status: "reopened", reopen_count: 1, assigned_to_user_id: p.store.id });

    as("store");
    await desk.startServiceWork(r.ticketId);
    await desk.resolveServiceTicket(r.ticketId, { resolutionNotes: "Replaced the Wi-Fi card" });
    as("tm");
    await desk.reviewServiceTicket(r.ticketId, { decision: "approve" });
    as("acct");
    expect((await desk.confirmAsRequester(r.ticketId, { approve: true, rating: 5 })).success).toBe(true);
    expect(await ticket(r.ticketId)).toMatchObject({ status: "closed_non_billable", satisfaction_rating: 5 });

    // The desks keep their own lists.
    as("tm");
    const sup = await desk.getServiceDesk("support");
    const tech = await desk.getServiceDesk("technical");
    expect(sup.tickets.map((t) => t.id)).toContain(r.ticketId);
    expect(tech.tickets.map((t) => t.id)).not.toContain(r.ticketId);
  });

  it("numbers help desk tickets by desk, and routes status changes to the desk", async () => {
    const hd = await import("@/app/db/actions/helpdesk-actions");
    as("acct");
    const f = new FormData();
    f.set("title", "Printer jammed");
    f.set("priority", "low");
    f.set("source", "phone"); // every channel the form offers is accepted
    f.set("ticketType", "enquiry");
    const made = await hd.createTicket(null, f);
    expect(made.success, made.error).toBe(true);
    const [row] = await admin`SELECT id, ticket_number FROM helpdesk_tickets WHERE title = 'Printer jammed'`;
    expect(row.ticket_number).toMatch(/^QSL-SUP-\d{4}-\d{5}$/);
    as("tm");
    expect((await hd.setTicketStatus(row.id, "closed")).error).toMatch(/Support desk/);
  });
});
