-- Which thousand-block each kind of account lives in (lib/coa-series.js).
-- 'standard': 1 assets, 2 liabilities, 3 equity, 4 revenue, 5 cost, 6 expenses.
-- 'cost_code': 1 revenue, 2 cost, 3 expenses, 4 inventory, 5 assets,
--              6 liabilities, 7 equity.
ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS account_code_series text NOT NULL DEFAULT 'standard';

DO $$ BEGIN
  ALTER TABLE company_settings
    ADD CONSTRAINT company_settings_account_code_series_valid
    CHECK (account_code_series IN ('standard', 'cost_code'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One name per account in a company, ignoring case and spacing: two
-- "Fuel" accounts split one cost across two lines of every report.
-- Created only when no company already has such a pair, so the deploy cannot
-- fail on existing data; the app refuses new duplicates either way.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM accounts WHERE is_active
     GROUP BY company_id, lower(btrim(account_name)) HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS accounts_company_name_uq
      ON accounts (company_id, lower(btrim(account_name))) WHERE is_active;
  ELSE
    RAISE NOTICE 'accounts_company_name_uq not created: duplicate active account names exist';
  END IF;
END $$;
