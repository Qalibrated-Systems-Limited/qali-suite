-- ============================================================================
-- EACH FISCAL PERIOD CARRIES ITS EXCHANGE RATES
--
-- The company's rates for foreign currencies, set per month: how many units of
-- the base currency (KES) one unit of the currency is worth for that period.
-- A new month can start from the previous month's rates. A locked period's
-- rates cannot change.
--
-- SAFE TO APPLY because: a new, empty table.
-- ============================================================================

CREATE TABLE "fiscal_period_exchange_rates" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "period_id" uuid NOT NULL REFERENCES "fiscal_periods"("id") ON DELETE CASCADE,
  "currency" text NOT NULL,
  "rate" numeric(19, 6) NOT NULL,
  "source" text DEFAULT 'manual' NOT NULL,
  "set_by_name" text DEFAULT 'System' NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "fiscal_period_exchange_rates_currency_code" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "fiscal_period_exchange_rates_rate_positive" CHECK ("rate" > 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX "fiscal_period_exchange_rates_period_currency_uq" ON "fiscal_period_exchange_rates" ("period_id", "currency");--> statement-breakpoint
CREATE INDEX "fiscal_period_exchange_rates_company_idx" ON "fiscal_period_exchange_rates" ("company_id", "currency");--> statement-breakpoint

ALTER TABLE "fiscal_period_exchange_rates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fiscal_period_exchange_rates" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "fiscal_period_exchange_rates"
  USING (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid);--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON "fiscal_period_exchange_rates" TO app_user;
