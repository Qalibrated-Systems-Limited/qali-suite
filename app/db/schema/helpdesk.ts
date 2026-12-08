/**
 * Help Desk (Ticketing) — 0089.
 *
 * Ported from the Lante ERP Ticketing microservice
 * (packages/microservices/ticketing) into QaliSuite's Postgres/Drizzle stack.
 * The .NET service is a large surface (SLA policies, workflow engine, macros,
 * knowledge base, complaints); this brings across the core help-desk spine
 * that every one of those features hangs off — categories, tickets, threaded
 * comments and an append-only history — plus SLA response/resolution clocks
 * computed on the ticket itself (the repository stamps them from a priority
 * matrix, so a ticket carries its own deadlines without a separate policy
 * table to join). Everything is company-scoped, RLS'd and audited exactly the
 * way `workflow_reports` and the Technical tables are, and ticket numbers come
 * from the shared `next_entry_number` ('TKT').
 *
 * Statuses/priorities/sources are text + CHECK, not pg enums, for the same
 * reason the report `type` is: the vocabularies are small, may grow, and a
 * CHECK is cheaper to evolve than an enum.
 */
import {
  pgTable,
  uuid,
  text,
  date,
  boolean,
  timestamp,
  index,
  uniqueIndex,
  check,
  smallint,
  numeric,
  integer,
  primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { companies } from "./companies";
import { projects } from "./projects";
import { users } from "./users";

const audit = {
  createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdByName: text("created_by_name").notNull().default("System"),
  lastModifiedById: text("last_modified_by_id").references(() => users.id, { onDelete: "set null" }),
  lastModifiedByName: text("last_modified_by_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

// ── Categories ────────────────────────────────────────────────────────────────
// TicketCategory in the .NET model: the taxonomy tickets are filed under, each
// carrying a default priority and the flags the workflow keys off (complaint,
// evidence-required). Seeded lazily with a standard set the first time a
// company opens the Help Desk (see repositories/helpdesk.ts).
export const helpdeskCategories = pgTable(
  "helpdesk_categories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    department: text("department").notNull().default(""),
    defaultPriority: text("default_priority").notNull().default("medium"),
    requiresEvidence: boolean("requires_evidence").notNull().default(false),
    isComplaint: boolean("is_complaint").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    /** Where a new ticket in this category lands when nobody is named. */
    defaultAssigneeId: text("default_assignee_id").references(() => users.id, { onDelete: "set null" }),
    defaultAssigneeName: text("default_assignee_name").notNull().default(""),
    ...audit,
  },
  (t) => [
    uniqueIndex("helpdesk_categories_company_name_idx").on(t.companyId, t.name),
    check("helpdesk_categories_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    check(
      "helpdesk_categories_priority_valid",
      sql`${t.defaultPriority} IN ('low','medium','high','critical')`,
    ),
  ],
);

// ── Tickets ─────────────────────────────────────────────────────────────────
export const helpdeskTickets = pgTable(
  "helpdesk_tickets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "restrict" }),
    /** TKT-00001, from next_entry_number. */
    ticketNumber: text("ticket_number").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    categoryId: uuid("category_id").references(() => helpdeskCategories.id, { onDelete: "set null" }),
    categoryName: text("category_name").notNull().default(""),
    priority: text("priority").notNull().default("medium"),
    status: text("status").notNull().default("new"),
    source: text("source").notNull().default("manual"),
    department: text("department").notNull().default(""),
    /** The help-desk client (denormalised name; CRM/parties-swappable later). */
    customerName: text("customer_name").notNull().default(""),
    requesterName: text("requester_name").notNull().default(""),
    requesterEmail: text("requester_email").notNull().default(""),
    assignedToUserId: text("assigned_to_user_id").references(() => users.id, { onDelete: "set null" }),
    assigneeName: text("assignee_name").notNull().default(""),
    /** Optional context link into Projects (LinkedEntityType.Project in .NET). */
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    dueDate: date("due_date"),
    /** SLA clocks, stamped from the priority matrix on creation. */
    responseDueAt: timestamp("response_due_at", { withTimezone: true }),
    resolutionDueAt: timestamp("resolution_due_at", { withTimezone: true }),
    /** First public staff reply — Response SLA is met when this is set. */
    firstResponseAt: timestamp("first_response_at", { withTimezone: true }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    resolutionNotes: text("resolution_notes").notNull().default(""),
    /** Root-cause, distinct from what was done — mandatory to resolve. */
    rootCause: text("root_cause").notNull().default(""),
    isEscalated: boolean("is_escalated").notNull().default(false),
    escalationLevel: text("escalation_level"),
    closureReason: text("closure_reason").notNull().default(""),
    /** incident | service_request | question | problem | complaint */
    ticketType: text("ticket_type").notNull().default("incident"),
    /** Set while the ticket waits on the customer; the SLA clock is stopped. */
    slaPausedAt: timestamp("sla_paused_at", { withTimezone: true }),
    mergedIntoId: uuid("merged_into_id"),
    satisfactionRating: smallint("satisfaction_rating"),
    satisfactionComment: text("satisfaction_comment").notNull().default(""),
    ratedAt: timestamp("rated_at", { withTimezone: true }),
    solutionArticleId: uuid("solution_article_id"),
    // ── Service desk (service_desk_runs_every_ticket_from_request_to_invoice)
    partyId: uuid("party_id"),
    site: text("site").notNull().default(""),
    assetRef: text("asset_ref").notNull().default(""),
    /** none | contract | warranty — found when the ticket is logged. */
    coverage: text("coverage").notNull().default("none"),
    contractId: uuid("contract_id"),
    coverageRef: text("coverage_ref").notNull().default(""),
    /** Set by the technical manager at review; see lib/service-desk.js. */
    billingClass: text("billing_class"),
    billingReason: text("billing_reason").notNull().default(""),
    selfAssigned: boolean("self_assigned").notNull().default(false),
    holdReason: text("hold_reason").notNull().default(""),
    reviewedById: text("reviewed_by_id"),
    reviewedByName: text("reviewed_by_name"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewComment: text("review_comment").notNull().default(""),
    clientTokenHash: text("client_token_hash"),
    clientConfirmSentAt: timestamp("client_confirm_sent_at", { withTimezone: true }),
    clientRemindedAt: timestamp("client_reminded_at", { withTimezone: true }),
    clientConfirmedAt: timestamp("client_confirmed_at", { withTimezone: true }),
    clientConfirmedBy: text("client_confirmed_by").notNull().default(""),
    clientRejection: text("client_rejection").notNull().default(""),
    autoClosed: boolean("auto_closed").notNull().default(false),
    reopenCount: integer("reopen_count").notNull().default(0),
    returnedCount: integer("returned_count").notNull().default(0),
    slaAlerted: smallint("sla_alerted").notNull().default(0),
    quoteId: uuid("quote_id"),
    invoiceId: uuid("invoice_id"),
    hoursSpent: numeric("hours_spent", { precision: 8, scale: 2 }).notNull().default("0"),
    cancelledReason: text("cancelled_reason").notNull().default(""),
    ...audit,
  },
  (t) => [
    uniqueIndex("helpdesk_tickets_company_number_idx").on(t.companyId, t.ticketNumber),
    index("helpdesk_tickets_status_idx").on(t.companyId, t.status),
    index("helpdesk_tickets_priority_idx").on(t.companyId, t.priority),
    index("helpdesk_tickets_assignee_idx").on(t.companyId, t.assignedToUserId),
    check("helpdesk_tickets_title_not_blank", sql`length(btrim(${t.title})) > 0`),
    check(
      "helpdesk_tickets_priority_valid",
      sql`${t.priority} IN ('low','medium','high','critical')`,
    ),
    check(
      "helpdesk_tickets_status_valid",
      sql`${t.status} IN ('new','triaged','assigned','in_progress','on_hold_department','on_hold_quote','on_hold_client','pending_review','pending_client','closed','invoiced','closed_non_billable','reopened','cancelled','pending','escalated','resolved')`,
    ),
    check(
      "helpdesk_tickets_source_valid",
      sql`${t.source} IN ('manual','system','crm','safety','scheduled','email','phone','walk_in','whatsapp','portal','technician')`,
    ),
  ],
);

// ── Comments (public replies + internal notes) ───────────────────────────────
export const helpdeskComments = pgTable(
  "helpdesk_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "restrict" }),
    ticketId: uuid("ticket_id").notNull().references(() => helpdeskTickets.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => users.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull().default("Unknown"),
    content: text("content").notNull(),
    isInternal: boolean("is_internal").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("helpdesk_comments_ticket_idx").on(t.ticketId, t.createdAt),
    check("helpdesk_comments_content_not_blank", sql`length(btrim(${t.content})) > 0`),
  ],
);

// ── History (append-only audit of every state change) ────────────────────────
export const helpdeskHistory = pgTable(
  "helpdesk_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "restrict" }),
    ticketId: uuid("ticket_id").notNull().references(() => helpdeskTickets.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name").notNull().default("System"),
    action: text("action").notNull(),
    fromValue: text("from_value"),
    toValue: text("to_value"),
    note: text("note"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("helpdesk_history_ticket_idx").on(t.ticketId, t.occurredAt)],
);

// ── Service-desk essentials (20261123) ───────────────────────────────────────
export const helpdeskSlaPolicies = pgTable(
  "helpdesk_sla_policies",
  {
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    priority: text("priority").notNull(),
    responseHours: numeric("response_hours", { precision: 6, scale: 2 }).notNull(),
    resolutionHours: numeric("resolution_hours", { precision: 6, scale: 2 }).notNull(),
    updatedByName: text("updated_by_name").notNull().default("System"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.priority] })],
);

export const helpdeskCannedResponses = pgTable("helpdesk_canned_responses", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  body: text("body").notNull(),
  createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdByName: text("created_by_name").notNull().default("System"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const helpdeskArticles = pgTable("helpdesk_articles", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  articleNumber: text("article_number").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  categoryId: uuid("category_id").references(() => helpdeskCategories.id, { onDelete: "set null" }),
  status: text("status").notNull().default("published"),
  views: integer("views").notNull().default(0),
  helpful: integer("helpful").notNull().default(0),
  createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdByName: text("created_by_name").notNull().default("System"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Maintenance contracts and warranties a ticket is checked and closed against. */
export const serviceContracts = pgTable("service_contracts", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "restrict" }),
  partyId: uuid("party_id").notNull(),
  kind: text("kind").notNull(),
  reference: text("reference").notNull(),
  title: text("title").notNull().default(""),
  scope: text("scope").notNull().default(""),
  site: text("site").notNull().default(""),
  assetRef: text("asset_ref").notNull().default(""),
  startsOn: date("starts_on").notNull(),
  endsOn: date("ends_on").notNull(),
  coversParts: boolean("covers_parts").notNull().default(false),
  visitsIncluded: integer("visits_included"),
  hoursIncluded: numeric("hours_included", { precision: 8, scale: 2 }),
  isActive: boolean("is_active").notNull().default(true),
  createdByName: text("created_by_name").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A ticket's sub-tasks: departments it waits on, and documents it produced. */
export const helpdeskTicketLinks = pgTable("helpdesk_ticket_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "restrict" }),
  ticketId: uuid("ticket_id").notNull(),
  kind: text("kind").notNull(),
  department: text("department").notNull().default(""),
  title: text("title").notNull(),
  refId: text("ref_id"),
  refNumber: text("ref_number").notNull().default(""),
  amount: numeric("amount", { precision: 18, scale: 2 }),
  status: text("status").notNull().default("open"),
  blocksTicket: boolean("blocks_ticket").notNull().default(true),
  requestedById: text("requested_by_id"),
  requestedByName: text("requested_by_name").notNull().default(""),
  doneByName: text("done_by_name").notNull().default(""),
  doneAt: timestamp("done_at", { withTimezone: true }),
  note: text("note").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
