-- ════════════════════════════════════════════════════════════════════════════
-- The audit log: who did what, to which record, when — for every module.
--
-- Captured in the DATABASE, by one trigger on every tenant table, so nothing
-- can change a record without leaving a line: not a new screen that forgot to
-- log, not an import, not a script. The actor is the person the request ran
-- as (`app.user_id`, set by withTenant for every request).
--
-- Best practice it follows:
--   * Append-only. The application role may read and add, never change or
--     delete; a trigger refuses UPDATE/DELETE for everyone except the
--     retention purge, which must say so explicitly.
--   * Tenant-isolated by row-level security, like every other table.
--   * Secrets never enter it: password hashes, tokens and keys are masked.
--   * Updates record only the fields that changed, old → new.
--   * Kept for a retention period (company setting, default 7 years) and
--     then purged by a scheduled job.
-- ════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS audit_events (
  id            bigserial PRIMARY KEY,
  company_id    uuid,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_id      text,
  actor_name    text,
  actor_role    text,
  -- create | update | delete for record changes; sign_in, sign_in_failed,
  -- export, backup, settings … for events the application records.
  action        text NOT NULL CHECK (length(btrim(action)) > 0),
  entity_table  text,
  entity_id     text,
  summary       text,
  changes       jsonb,
  ip            text,
  user_agent    text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_events_company_time_idx ON audit_events (company_id, occurred_at DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_events_entity_idx ON audit_events (company_id, entity_table, entity_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS audit_events_actor_idx ON audit_events (company_id, actor_id, occurred_at DESC);
--> statement-breakpoint

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS audit_events_tenant_read ON audit_events;
--> statement-breakpoint
CREATE POLICY audit_events_tenant_read ON audit_events FOR SELECT
  USING (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid);
--> statement-breakpoint
-- Read only. Rows arrive through the trigger and audit_note(), both of which
-- run as the table's owner.
REVOKE ALL ON audit_events FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT SELECT ON audit_events TO app_user';
  END IF;
END $$;
--> statement-breakpoint

-- Append-only, for everyone — the owner included — unless the retention
-- purge sets app.audit_purge for its own transaction.
CREATE OR REPLACE FUNCTION audit_events_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.audit_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'The audit log cannot be changed or deleted';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS audit_events_no_change ON audit_events;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_change BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_immutable();
--> statement-breakpoint

-- Masks secrets and trims long text, so the log stays safe to show.
CREATE OR REPLACE FUNCTION audit_clean(row_data jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(jsonb_object_agg(
           key,
           CASE
             WHEN key ~* '(password|passwd|secret|token|api_?key|key_hash|otp|totp|private_key|signature)'
               THEN to_jsonb('••••'::text)
             WHEN jsonb_typeof(value) = 'string' AND length(value #>> '{}') > 500
               THEN to_jsonb(left(value #>> '{}', 500) || '…')
             ELSE value
           END), '{}'::jsonb)
    FROM jsonb_each(row_data)
   WHERE key NOT IN ('search_vector', 'path')
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION audit_row_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  new_row  jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  old_row  jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  row_data jsonb := COALESCE(new_row, old_row);
  diff     jsonb;
  company  uuid;
  actor    text := NULLIF(current_setting('app.user_id', true), '');
  who_name text;
  who_role text;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT jsonb_object_agg(n.key, jsonb_build_object('from', o.value, 'to', n.value))
      INTO diff
      FROM jsonb_each(new_row) n
      JOIN jsonb_each(old_row) o USING (key)
     WHERE n.value IS DISTINCT FROM o.value
       AND n.key NOT IN ('updated_at', 'last_modified_by_id', 'search_vector', 'path', 'level');
    IF diff IS NULL THEN
      RETURN NULL;  -- nothing a person would call a change
    END IF;
    diff := (
      SELECT jsonb_object_agg(key,
               CASE WHEN key ~* '(password|passwd|secret|token|api_?key|key_hash|otp|totp|private_key|signature)'
                    THEN jsonb_build_object('from', '••••', 'to', '••••')
                    ELSE value END)
        FROM jsonb_each(diff));
  ELSE
    diff := audit_clean(row_data);
  END IF;

  company := CASE
    WHEN TG_TABLE_NAME = 'companies' THEN (row_data ->> 'id')::uuid
    WHEN row_data ? 'company_id' THEN NULLIF(row_data ->> 'company_id', '')::uuid
    ELSE NULLIF(current_setting('app.company_id', true), '')::uuid
  END;

  IF actor IS NOT NULL THEN
    SELECT u.name, u.role INTO who_name, who_role FROM users u WHERE u.id::text = actor;
  END IF;

  INSERT INTO audit_events (company_id, actor_id, actor_name, actor_role, action,
                            entity_table, entity_id, summary, changes)
  VALUES (
    company,
    actor,
    COALESCE(who_name, CASE WHEN actor IS NULL THEN 'System' END),
    who_role,
    CASE TG_OP WHEN 'INSERT' THEN 'create' WHEN 'UPDATE' THEN 'update' ELSE 'delete' END,
    TG_TABLE_NAME,
    row_data ->> 'id',
    COALESCE(row_data ->> 'number', row_data ->> 'name', row_data ->> 'title',
             row_data ->> 'account_name', row_data ->> 'email', row_data ->> 'reference'),
    diff
  );
  RETURN NULL;
END $$;
--> statement-breakpoint

-- Tables whose rows are bookkeeping of the system itself, not activity:
-- logs, counters, caches, queues, suggestions.
CREATE OR REPLACE FUNCTION audit_skips(t text) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT t = ANY (ARRAY[
    'audit_events', 'notifications', 'entry_counters', 'sync_logs',
    'kpi_snapshots', 'license_audit_logs', 'subscription_audit_log',
    'checkout_reminders', 'bank_feed_line_suggestions', 'backup_runs',
    '_migration_id_map', '__drizzle_migrations'
  ])
$$;
--> statement-breakpoint

-- Attaches the trigger to every tenant table, plus users and companies.
-- Idempotent; run again after new tables arrive (the event trigger below
-- does it automatically where the migrating role may create one).
CREATE OR REPLACE FUNCTION audit_attach_all() RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  t text;
  n integer := 0;
BEGIN
  FOR t IN
    SELECT DISTINCT c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables tb USING (table_schema, table_name)
     WHERE c.table_schema = 'public' AND tb.table_type = 'BASE TABLE'
       AND (c.column_name = 'company_id' OR c.table_name IN ('users', 'companies'))
  LOOP
    CONTINUE WHEN audit_skips(t);
    EXECUTE format('DROP TRIGGER IF EXISTS zz_audit ON %I', t);
    EXECUTE format(
      'CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE OR DELETE ON %I
         FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
--> statement-breakpoint
SELECT audit_attach_all();
--> statement-breakpoint

-- New tables get the trigger as they are created.
CREATE OR REPLACE FUNCTION audit_attach_new() RETURNS event_trigger
LANGUAGE plpgsql AS $$
DECLARE
  obj record;
  t text;
BEGIN
  FOR obj IN SELECT * FROM pg_event_trigger_ddl_commands()
             WHERE command_tag IN ('CREATE TABLE', 'ALTER TABLE') AND schema_name = 'public'
  LOOP
    t := split_part(obj.object_identity, '.', 2);
    t := trim(both '"' from t);
    CONTINUE WHEN t = '' OR audit_skips(t);
    IF EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = t AND column_name = 'company_id')
       AND NOT EXISTS (SELECT 1 FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
                        WHERE c.relname = t AND tg.tgname = 'zz_audit') THEN
      EXECUTE format(
        'CREATE TRIGGER zz_audit AFTER INSERT OR UPDATE OR DELETE ON %I
           FOR EACH ROW EXECUTE FUNCTION audit_row_change()', t);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint
DO $$ BEGIN
  DROP EVENT TRIGGER IF EXISTS audit_attach_new_tables;
  CREATE EVENT TRIGGER audit_attach_new_tables ON ddl_command_end
    WHEN TAG IN ('CREATE TABLE', 'ALTER TABLE')
    EXECUTE FUNCTION audit_attach_new();
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Event trigger not created (needs a superuser); run SELECT audit_attach_all() after adding tables.';
END $$;
--> statement-breakpoint

-- Events the application records itself: sign-ins, exports, backups.
-- Runs as the owner, so the application role needs no INSERT grant; the
-- company is the request's own, so one tenant cannot write into another's log.
CREATE OR REPLACE FUNCTION audit_note(
  p_action text, p_entity_table text, p_entity_id text, p_summary text,
  p_changes jsonb DEFAULT NULL, p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL,
  p_company uuid DEFAULT NULL, p_actor text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  company uuid := COALESCE(NULLIF(current_setting('app.company_id', true), '')::uuid, p_company);
  actor   text := COALESCE(NULLIF(current_setting('app.user_id', true), ''), p_actor);
  who_name text;
  who_role text;
BEGIN
  IF actor IS NOT NULL THEN
    SELECT u.name, u.role INTO who_name, who_role FROM users u WHERE u.id::text = actor;
  END IF;
  INSERT INTO audit_events (company_id, actor_id, actor_name, actor_role, action,
                            entity_table, entity_id, summary, changes, ip, user_agent)
  VALUES (company, actor, COALESCE(who_name, CASE WHEN actor IS NULL THEN 'System' END), who_role,
          p_action, p_entity_table, p_entity_id, left(p_summary, 500),
          CASE WHEN p_changes IS NULL THEN NULL ELSE audit_clean(p_changes) END,
          left(p_ip, 64), left(p_user_agent, 300));
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION audit_note(text, text, text, text, jsonb, text, text, uuid, text) FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION audit_note(text, text, text, text, jsonb, text, text, uuid, text) TO app_user';
  END IF;
END $$;
--> statement-breakpoint

-- How long the log is kept. Seven years by default: longer than the five
-- years Kenyan tax law asks records to be kept.
ALTER TABLE company_settings
  ADD COLUMN IF NOT EXISTS audit_retention_days integer NOT NULL DEFAULT 2555;
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE company_settings ADD CONSTRAINT company_settings_audit_retention_valid
    CHECK (audit_retention_days BETWEEN 365 AND 3650);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
--> statement-breakpoint

-- ════════════════════════════════════════════════════════════════════════════
-- Backups: one row per run of deploy/backup.sh, and requests from the
-- settings page ("Back up now"), which the server's backup job picks up.
-- Platform-wide (a backup is of the whole database), so no company column.
-- ════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS backup_runs (
  id            bigserial PRIMARY KEY,
  status        text NOT NULL CHECK (status IN ('requested', 'running', 'succeeded', 'failed')),
  kind          text NOT NULL DEFAULT 'scheduled' CHECK (kind IN ('scheduled', 'manual')),
  requested_by  text,
  started_at    timestamptz,
  finished_at   timestamptz,
  file_name     text,
  size_bytes    bigint,
  sha256        text,
  encrypted     boolean NOT NULL DEFAULT false,
  offsite       boolean NOT NULL DEFAULT false,
  verified      boolean NOT NULL DEFAULT false,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS backup_runs_created_idx ON backup_runs (created_at DESC);
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    EXECUTE 'GRANT SELECT ON backup_runs TO app_user';
    EXECUTE 'GRANT INSERT (status, kind, requested_by) ON backup_runs TO app_user';
    EXECUTE 'GRANT USAGE ON SEQUENCE backup_runs_id_seq TO app_user';
  END IF;
END $$;
