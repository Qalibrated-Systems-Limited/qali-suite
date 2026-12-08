-- ════════════════════════════════════════════════════════════════════════════
-- The service desk: one ticket from request to invoice
-- (QaliSuite Service Desk — Ticket-to-Invoice Workflow).
--
-- Main path:  new → triaged → assigned → in_progress → pending_review
--             → pending_client → closed (billable, awaiting invoice) → invoiced
--                                       or closed_non_billable
-- Side states: on_hold_department · on_hold_quote · on_hold_client ·
--              reopened · cancelled.  The SLA clock stops in the three holds.
-- The older values (pending, escalated, resolved) stay valid for tickets
-- raised before this.
-- ════════════════════════════════════════════════════════════════════════════

ALTER TABLE helpdesk_tickets DROP CONSTRAINT IF EXISTS helpdesk_tickets_status_valid;
--> statement-breakpoint
ALTER TABLE helpdesk_tickets ADD CONSTRAINT helpdesk_tickets_status_valid CHECK (status IN (
  'new', 'triaged', 'assigned', 'in_progress',
  'on_hold_department', 'on_hold_quote', 'on_hold_client',
  'pending_review', 'pending_client', 'closed', 'invoiced', 'closed_non_billable',
  'reopened', 'cancelled',
  'pending', 'escalated', 'resolved'
));
--> statement-breakpoint
ALTER TABLE helpdesk_tickets DROP CONSTRAINT IF EXISTS helpdesk_tickets_type_valid;
--> statement-breakpoint
ALTER TABLE helpdesk_tickets ADD CONSTRAINT helpdesk_tickets_type_valid CHECK (ticket_type IN (
  'incident', 'service_request', 'question', 'problem', 'complaint',
  'calibration', 'inspection', 'enquiry'
));
--> statement-breakpoint
ALTER TABLE helpdesk_tickets DROP CONSTRAINT IF EXISTS helpdesk_tickets_source_valid;
--> statement-breakpoint
ALTER TABLE helpdesk_tickets ADD CONSTRAINT helpdesk_tickets_source_valid CHECK (source IN (
  'manual', 'system', 'crm', 'safety', 'scheduled',
  'email', 'phone', 'walk_in', 'whatsapp', 'portal', 'technician'
));
--> statement-breakpoint

ALTER TABLE helpdesk_tickets
  ADD COLUMN IF NOT EXISTS party_id uuid REFERENCES parties(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS site text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS asset_ref text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS coverage text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS contract_id uuid,
  ADD COLUMN IF NOT EXISTS coverage_ref text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS billing_class text,
  ADD COLUMN IF NOT EXISTS billing_reason text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS self_assigned boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS hold_reason text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS reviewed_by_id text,
  ADD COLUMN IF NOT EXISTS reviewed_by_name text,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_comment text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS client_token_hash text,
  ADD COLUMN IF NOT EXISTS client_confirm_sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS client_reminded_at timestamptz,
  ADD COLUMN IF NOT EXISTS client_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS client_confirmed_by text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS client_rejection text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS auto_closed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reopen_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS returned_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sla_alerted smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS quote_id uuid,
  ADD COLUMN IF NOT EXISTS invoice_id uuid,
  ADD COLUMN IF NOT EXISTS hours_spent numeric(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cancelled_reason text NOT NULL DEFAULT '';
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE helpdesk_tickets ADD CONSTRAINT helpdesk_tickets_coverage_valid
    CHECK (coverage IN ('none', 'contract', 'warranty'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE helpdesk_tickets ADD CONSTRAINT helpdesk_tickets_billing_class_valid CHECK (
    billing_class IS NULL OR billing_class IN (
      'contract_in_scope',     -- non-billable: maintenance contract, in scope, no parts
      'contract_extras',       -- billable: contract, parts or out-of-scope work only
      'warranty',              -- non-billable: under warranty
      'billable',              -- billable: no contract
      'survey_fee',            -- billable: site visit / survey only
      'survey_waived',         -- non-billable: survey fee waived, with a reason
      'emergency_callout'      -- billable: emergency call-out at published rates
    ));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS helpdesk_tickets_client_token_idx
  ON helpdesk_tickets (client_token_hash) WHERE client_token_hash IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS helpdesk_tickets_party_idx ON helpdesk_tickets (company_id, party_id);
--> statement-breakpoint

-- Maintenance contracts and warranties: what a client is covered for, so a
-- ticket can be checked at logging and closed against it.
CREATE TABLE IF NOT EXISTS service_contracts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  party_id         uuid NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
  kind             text NOT NULL CHECK (kind IN ('contract', 'warranty')),
  reference        text NOT NULL CHECK (length(btrim(reference)) > 0),
  title            text NOT NULL DEFAULT '',
  scope            text NOT NULL DEFAULT '',
  site             text NOT NULL DEFAULT '',
  asset_ref        text NOT NULL DEFAULT '',
  starts_on        date NOT NULL,
  ends_on          date NOT NULL,
  covers_parts     boolean NOT NULL DEFAULT false,
  visits_included  integer,
  hours_included   numeric(8,2),
  is_active        boolean NOT NULL DEFAULT true,
  created_by_name  text NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_contracts_dates CHECK (ends_on >= starts_on)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS service_contracts_party_idx ON service_contracts (company_id, party_id, ends_on);
--> statement-breakpoint
ALTER TABLE helpdesk_tickets DROP CONSTRAINT IF EXISTS helpdesk_tickets_contract_fk;
--> statement-breakpoint
ALTER TABLE helpdesk_tickets ADD CONSTRAINT helpdesk_tickets_contract_fk
  FOREIGN KEY (contract_id) REFERENCES service_contracts(id) ON DELETE SET NULL;
--> statement-breakpoint

-- A ticket's sub-tasks: what it is waiting for from another department or a
-- vendor, and the documents it produced (quote, invoice, calibration job…).
-- While any department sub-task is open the ticket is On hold — awaiting
-- department; closing the last one returns it to In progress.
CREATE TABLE IF NOT EXISTS helpdesk_ticket_links (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  ticket_id      uuid NOT NULL REFERENCES helpdesk_tickets(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN (
                   'stores', 'procurement', 'resources', 'fleet', 'finance', 'vendor',
                   'quote', 'invoice', 'calibration', 'inspection', 'report', 'other')),
  department     text NOT NULL DEFAULT '',
  title          text NOT NULL CHECK (length(btrim(title)) > 0),
  ref_id         text,
  ref_number     text NOT NULL DEFAULT '',
  amount         numeric(18,2),
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  blocks_ticket  boolean NOT NULL DEFAULT true,
  requested_by_id   text,
  requested_by_name text NOT NULL DEFAULT '',
  done_by_name   text NOT NULL DEFAULT '',
  done_at        timestamptz,
  note           text NOT NULL DEFAULT '',
  created_at     timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS helpdesk_ticket_links_ticket_idx ON helpdesk_ticket_links (ticket_id, created_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS helpdesk_ticket_links_open_idx ON helpdesk_ticket_links (company_id, kind) WHERE status = 'open';
--> statement-breakpoint

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_contracts', 'helpdesk_ticket_links'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON %I
        USING (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
        WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
    $f$, t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_user', t);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint

-- The choices the workflow leaves to each company, with the proposal's
-- recommended defaults.
ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS sd_ticket_prefix text NOT NULL DEFAULT 'QSL-TKT',
  ADD COLUMN IF NOT EXISTS sd_reminder_business_days integer NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS sd_autoclose_business_days integer NOT NULL DEFAULT 5,
  -- Technicians may take unassigned tickets of this priority and lower;
  -- higher ones are assigned by the technical manager.
  ADD COLUMN IF NOT EXISTS sd_self_assign_max_priority text NOT NULL DEFAULT 'medium',
  -- Quotes above this need the technical manager's approval before they go out.
  ADD COLUMN IF NOT EXISTS sd_quote_approval_threshold numeric(18,2) NOT NULL DEFAULT 100000,
  ADD COLUMN IF NOT EXISTS sd_support_email text NOT NULL DEFAULT '';
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE company_settings ADD CONSTRAINT company_settings_sd_valid CHECK (
    sd_reminder_business_days BETWEEN 1 AND 30
    AND sd_autoclose_business_days BETWEEN sd_reminder_business_days AND 60
    AND sd_self_assign_max_priority IN ('low', 'medium', 'high', 'critical')
    AND sd_quote_approval_threshold >= 0
    AND length(btrim(sd_ticket_prefix)) BETWEEN 1 AND 20);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
