/**
 * The mobile app's way in. Migration
 * 20261218T091450_phones_sign_in_on_registered_devices, which explains the
 * row-level security; this file mirrors it.
 *
 *   mobile_devices   a registered phone: shared (drivers sign in with a PIN)
 *                    or personal (one person, password sign-in).
 *   mobile_pins      a driver's PIN in one company, with a failure lock.
 *   mobile_sessions  one row per refresh token, rotated on every use.
 *
 * Secrets are stored as SHA-256 hashes, PINs as bcrypt. See lib/mobile.
 */
import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  index,
  uniqueIndex,
  primaryKey,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { companies } from "./companies";
import { users } from "./users";

export const mobileDevices = pgTable(
  "mobile_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    kind: text("kind").notNull(),
    assignedUserId: text("assigned_user_id").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("pending"),
    enrolmentCodeHash: text("enrolment_code_hash"),
    enrolmentExpiresAt: timestamp("enrolment_expires_at", { withTimezone: true }),
    secretHash: text("secret_hash"),
    platform: text("platform").notNull().default(""),
    model: text("model").notNull().default(""),
    appVersion: text("app_version").notNull().default(""),
    enrolledAt: timestamp("enrolled_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedById: text("revoked_by_id"),
    revokedByName: text("revoked_by_name"),
    revokeReason: text("revoke_reason").notNull().default(""),
    createdById: text("created_by_id"),
    createdByName: text("created_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("mobile_devices_enrolment_code_uq")
      .on(t.enrolmentCodeHash)
      .where(sql`${t.enrolmentCodeHash} IS NOT NULL`),
    uniqueIndex("mobile_devices_secret_uq").on(t.secretHash).where(sql`${t.secretHash} IS NOT NULL`),
    index("mobile_devices_company_idx").on(t.companyId, t.status),
    check("mobile_devices_kind_valid", sql`${t.kind} IN ('shared', 'personal')`),
    check("mobile_devices_status_valid", sql`${t.status} IN ('pending', 'active', 'revoked')`),
    check("mobile_devices_label_present", sql`length(btrim(${t.label})) > 0`),
    check(
      "mobile_devices_pending_has_code",
      sql`${t.status} <> 'pending' OR (${t.enrolmentCodeHash} IS NOT NULL AND ${t.enrolmentExpiresAt} IS NOT NULL)`,
    ),
    check("mobile_devices_active_has_secret", sql`${t.status} <> 'active' OR ${t.secretHash} IS NOT NULL`),
    check("mobile_devices_personal_has_user", sql`${t.kind} <> 'personal' OR ${t.assignedUserId} IS NOT NULL`),
  ],
);

export const mobilePins = pgTable(
  "mobile_pins",
  {
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    pinHash: text("pin_hash").notNull(),
    failedAttempts: integer("failed_attempts").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    setById: text("set_by_id"),
    setByName: text("set_by_name"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.companyId, t.userId] }),
    check("mobile_pins_failed_attempts_valid", sql`${t.failedAttempts} >= 0`),
  ],
);

export const mobileSessions = pgTable(
  "mobile_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    deviceId: uuid("device_id").notNull().references(() => mobileDevices.id, { onDelete: "cascade" }),
    familyId: uuid("family_id").notNull(),
    refreshHash: text("refresh_hash").notNull(),
    tokenVersion: integer("token_version").notNull(),
    method: text("method").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
    replacedById: uuid("replaced_by_id"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokeReason: text("revoke_reason").notNull().default(""),
  },
  (t) => [
    uniqueIndex("mobile_sessions_refresh_uq").on(t.refreshHash),
    index("mobile_sessions_family_idx").on(t.familyId),
    index("mobile_sessions_user_idx").on(t.companyId, t.userId),
    index("mobile_sessions_device_idx").on(t.deviceId),
    check("mobile_sessions_method_valid", sql`${t.method} IN ('password', 'pin')`),
  ],
);
