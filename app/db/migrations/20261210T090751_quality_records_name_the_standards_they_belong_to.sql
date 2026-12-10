-- SOPs and quality nonconformances name the standards they belong to
-- (lib/quality-standards.js): ISO 9001, ISO/IEC 17025 and ISO/IEC 17020 are
-- separate choices, and a record may name several. A company may add its own
-- standards to the list.
ALTER TABLE sops ADD COLUMN IF NOT EXISTS standards text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
ALTER TABLE qms_nonconformances ADD COLUMN IF NOT EXISTS standards text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sops_standards_idx ON sops USING gin (standards);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS qms_nc_standards_idx ON qms_nonconformances USING gin (standards);
--> statement-breakpoint
-- An audit that named "ISO 17025" in the old list names the standard's
-- proper code now.
UPDATE qms_audits SET standard = 'ISO/IEC 17025' WHERE standard = 'ISO 17025';
--> statement-breakpoint
UPDATE qms_audits SET standard = 'ISO/IEC 17020' WHERE standard = 'ISO 17020';
--> statement-breakpoint
ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS quality_custom_standards text[] NOT NULL DEFAULT '{}';
--> statement-breakpoint
-- SOP documents and NC evidence are attached like other records' documents.
ALTER TABLE inventory_documents DROP CONSTRAINT IF EXISTS inventory_documents_entity_type_check;
--> statement-breakpoint
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint
            WHERE conrelid = 'inventory_documents'::regclass AND contype = 'c'
              AND pg_get_constraintdef(oid) LIKE '%entity_type%'
  LOOP
    EXECUTE format('ALTER TABLE inventory_documents DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE inventory_documents ADD CONSTRAINT inventory_documents_entity_type_check CHECK (entity_type IN (
  'product', 'goods_receipt', 'stock_adjustment', 'stock_count', 'nonconformance', 'stock_request',
  'supplier', 'sop', 'qms_nc'));
