-- ============================================================================
-- CLAIMS PASS THE LINE MANAGER, THE CFO AND THE MD
--
-- An advance or an expense claim is approved in three steps: the claimant's
-- line manager, then the CFO, then the Managing Director. The claim stays
-- `submitted` until the MD approves; each earlier signature is recorded here.
-- One person signs one step; nobody signs their own claim.
--
-- Also: every company gets "Managing Director" as a permanent role.
--
-- SAFE TO APPLY because: nullable columns; claims already approved are
-- untouched, and claims waiting now start at the line-manager step.
-- ============================================================================

ALTER TABLE "employee_claims"
  ADD COLUMN "line_approved_at" timestamp with time zone,
  ADD COLUMN "line_approved_by_id" text,
  ADD COLUMN "line_approved_by_name" text,
  ADD COLUMN "cfo_approved_at" timestamp with time zone,
  ADD COLUMN "cfo_approved_by_id" text,
  ADD COLUMN "cfo_approved_by_name" text;--> statement-breakpoint

INSERT INTO "custom_roles" (company_id, name, base_role, description, is_system, created_by_name)
SELECT c.id, 'Managing Director', 'Manager', 'Leads the company; final approval of claims, advances and major spend.', true, 'System'
  FROM companies c
 WHERE NOT EXISTS (SELECT 1 FROM custom_roles r WHERE r.company_id = c.id AND lower(r.name) = 'managing director');--> statement-breakpoint
UPDATE "custom_roles" SET is_system = true WHERE lower(name) = 'managing director' AND NOT is_system;
