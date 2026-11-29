-- ============================================================================
-- SUPPLIERS ARE PREQUALIFIED WITH THEIR DOCUMENTS
--
-- A supplier carries a prequalification status: pending until procurement has
-- reviewed its documents (KRA PIN certificate, tax compliance certificate,
-- incorporation, CR12, permit, bank letter — attached to the supplier), then
-- approved (with a date it is valid until) or rejected with a reason. The KRA
-- PIN check result is recorded when one is run.
--
-- Supplier documents use the same attachment store as inventory records.
--
-- SAFE TO APPLY because: new columns with defaults; existing suppliers start
-- as pending and nothing is blocked by it.
-- ============================================================================

ALTER TABLE "parties"
  ADD COLUMN "prequal_status" text DEFAULT 'pending' NOT NULL,
  ADD COLUMN "prequal_valid_until" date,
  ADD COLUMN "prequal_decided_by_name" text,
  ADD COLUMN "prequal_decided_at" timestamp with time zone,
  ADD COLUMN "prequal_notes" text DEFAULT '' NOT NULL,
  ADD COLUMN "kra_checked_at" timestamp with time zone,
  ADD COLUMN "kra_check_result" text;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_prequal_status_valid"
  CHECK ("prequal_status" IN ('pending', 'approved', 'rejected', 'expired'));--> statement-breakpoint

ALTER TABLE "inventory_documents" DROP CONSTRAINT "inventory_documents_entity_valid";--> statement-breakpoint
ALTER TABLE "inventory_documents" ADD CONSTRAINT "inventory_documents_entity_valid" CHECK ("entity_type" IN (
  'product', 'goods_receipt', 'stock_adjustment', 'stock_count', 'nonconformance', 'stock_request', 'supplier'
));
