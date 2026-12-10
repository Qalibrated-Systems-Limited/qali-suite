-- Support desk tickets are numbered in their own series (QSL-SUP-2612-00012),
-- as Technical desk tickets are (QSL-TKT-2612-00087).
ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS sd_support_ticket_prefix text NOT NULL DEFAULT 'QSL-SUP';
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE company_settings ADD CONSTRAINT company_settings_sd_support_prefix_valid
    CHECK (length(btrim(sd_support_ticket_prefix)) BETWEEN 1 AND 20);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
