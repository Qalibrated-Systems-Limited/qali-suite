/**
 * The fleet records the QaliFleet phones share. Migration
 * 20261222T121500_phones_keep_the_fleet_records, which explains the design;
 * this file mirrors it.
 *
 *   fleet_mobile_setup   per company: what every phone starts from.
 *   fleet_mobile_events  append-only: what was done on the phones, in order.
 */
import { pgTable, uuid, text, integer, timestamp, jsonb, bigserial, index, uniqueIndex, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { companies } from "./companies";
import { users } from "./users";
import { mobileDevices } from "./mobile";

export const fleetMobileSetup = pgTable(
  "fleet_mobile_setup",
  {
    companyId: uuid("company_id").primaryKey().references(() => companies.id, { onDelete: "cascade" }),
    data: jsonb("data").notNull(),
    version: integer("version").notNull().default(1),
    updatedById: text("updated_by_id").references(() => users.id, { onDelete: "set null" }),
    updatedByName: text("updated_by_name").notNull().default("System"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("fleet_mobile_setup_is_object", sql`jsonb_typeof(${t.data}) = 'object'`),
    check("fleet_mobile_setup_version_positive", sql`${t.version} > 0`),
  ],
);

export const fleetMobileEvents = pgTable(
  "fleet_mobile_events",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    id: uuid("id").notNull(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    payload: jsonb("payload").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    userName: text("user_name").notNull(),
    userRole: text("user_role").notNull().default(""),
    deviceId: uuid("device_id").references(() => mobileDevices.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("fleet_mobile_events_company_id_uq").on(t.companyId, t.id),
    index("fleet_mobile_events_company_seq_idx").on(t.companyId, t.seq),
    check(
      "fleet_mobile_events_kind_valid",
      sql`${t.kind} IN ('entry', 'drive_start', 'drive_stop', 'renewal_approve', 'renewal_reject', 'cash_confirm', 'cash_reject')`,
    ),
    check("fleet_mobile_events_payload_is_object", sql`jsonb_typeof(${t.payload}) = 'object'`),
  ],
);
