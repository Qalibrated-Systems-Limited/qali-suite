-- ============================================================================
-- PHONES KEEP THE FLEET RECORDS
--
-- The QaliFleet app records start-of-day reports, trips, fuel, expenses,
-- problems, driving hours, end-of-day cash, document renewals and inspection
-- bookings, and the office approves renewals and confirms cash from a phone.
-- Until now each phone kept those records to itself.
--
-- Two tables make them shared by the company:
--
--   fleet_mobile_setup   one row per company: the vehicles, machines, drivers,
--                        documents on file and settings every phone starts
--                        from (jsonb, the app's own record shape). Its version
--                        goes up on every change so phones know to reload it.
--   fleet_mobile_events  an append-only log of what was done on the phones.
--                        Each phone sends its events (with an id it made, so
--                        a resend is harmless) and replays the company's log
--                        in `seq` order, so every phone arrives at the same
--                        records. Nothing is updated or deleted.
--
-- The person who did each thing is taken from the signed-in session on the
-- server, never from the phone.
--
-- This is the bridge until the fleet phase-1 tables (document periods,
-- renewals, inspection bookings) are on main; the log can then be replayed
-- into them.
--
-- SAFE TO APPLY because: two new tables, nothing existing is changed.
-- ============================================================================

CREATE TABLE "fleet_mobile_setup" (
  "company_id" uuid PRIMARY KEY REFERENCES "companies"("id") ON DELETE CASCADE,
  "data" jsonb NOT NULL,
  "version" integer NOT NULL DEFAULT 1,
  "updated_by_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "updated_by_name" text NOT NULL DEFAULT 'System',
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "fleet_mobile_setup_is_object" CHECK (jsonb_typeof("data") = 'object'),
  CONSTRAINT "fleet_mobile_setup_version_positive" CHECK ("version" > 0)
);--> statement-breakpoint

CREATE TABLE "fleet_mobile_events" (
  "seq" bigserial PRIMARY KEY,
  "id" uuid NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "kind" text NOT NULL,
  "payload" jsonb NOT NULL,
  "occurred_at" timestamp with time zone NOT NULL,
  "received_at" timestamp with time zone NOT NULL DEFAULT now(),
  "user_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "user_name" text NOT NULL,
  "user_role" text NOT NULL DEFAULT '',
  "device_id" uuid REFERENCES "mobile_devices"("id") ON DELETE SET NULL,
  CONSTRAINT "fleet_mobile_events_kind_valid" CHECK ("kind" IN (
    'entry', 'drive_start', 'drive_stop',
    'renewal_approve', 'renewal_reject', 'cash_confirm', 'cash_reject'
  )),
  CONSTRAINT "fleet_mobile_events_payload_is_object" CHECK (jsonb_typeof("payload") = 'object')
);--> statement-breakpoint
CREATE UNIQUE INDEX "fleet_mobile_events_company_id_uq" ON "fleet_mobile_events" ("company_id", "id");--> statement-breakpoint
CREATE INDEX "fleet_mobile_events_company_seq_idx" ON "fleet_mobile_events" ("company_id", "seq");--> statement-breakpoint

-- ROW LEVEL SECURITY: the company's own rows, as every tenant table.
ALTER TABLE "fleet_mobile_setup" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fleet_mobile_setup" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "fleet_mobile_setup"
  USING (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "fleet_mobile_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fleet_mobile_events" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "fleet_mobile_events"
  USING (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid);
