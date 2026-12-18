-- ============================================================================
-- PHONES SIGN IN ON REGISTERED DEVICES
--
-- WHAT THIS CHANGES. The QaliFleet mobile app (repository qali-fleet) needs a
-- way in that is not a browser. Until now there were two doors: the NextAuth
-- session, which is a cookie and has no place on a phone, and the /api/v1 API
-- key (0102), which belongs to a COMPANY and acts for whoever created it. A
-- driver on a phone is neither: a person, signing in for one company, often on
-- a phone that the company owns and several drivers share.
--
-- Three tables:
--
--   mobile_devices   a phone the company registered. An office user creates it
--                    on the web and gets a one-time enrolment code; the phone
--                    redeems the code and receives a device secret. A SHARED
--                    device is where drivers sign in with a PIN. A PERSONAL
--                    device is created when someone signs in with a password.
--   mobile_pins      a driver's PIN in one company: bcrypt, with a failure
--                    counter and a lock, because four digits are guessable.
--   mobile_sessions  one row per refresh token. Rotated on every use; a token
--                    used twice revokes its whole family (reuse detection).
--
-- Every secret is stored as a SHA-256 hash (PINs as bcrypt), never as text.
--
-- SAFE TO APPLY because the tables are new and nothing reads them yet.
--
-- ROW LEVEL SECURITY, as 0102 does for integration_keys. Each table has the
-- ordinary tenant_isolation policy. A request that holds a credential but has
-- no company yet (an enrolment code, a device secret, a refresh token) FINDS
-- its row under a second, SELECT-only policy keyed on the hash of that
-- credential, set transaction-locally (app.mobile_enrolment_hash,
-- app.mobile_device_hash, app.mobile_refresh_hash). Policies are permissive, so
-- with no setting at all both sides compare against NULL and the table returns
-- nothing: it fails closed like every other table.
--
-- Once the row is found, its company is set on the same transaction and every
-- write (stamping the device, rotating the token, revoking a family) runs
-- under tenant_isolation. So the lookup policies grant READ of one row the
-- caller already holds the secret for, and nothing else.
-- ============================================================================

CREATE TABLE "mobile_devices" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "label" text NOT NULL,
  "kind" text NOT NULL,
  "assigned_user_id" text REFERENCES "users"("id") ON DELETE SET NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "enrolment_code_hash" text,
  "enrolment_expires_at" timestamp with time zone,
  "secret_hash" text,
  "platform" text NOT NULL DEFAULT '',
  "model" text NOT NULL DEFAULT '',
  "app_version" text NOT NULL DEFAULT '',
  "enrolled_at" timestamp with time zone,
  "last_seen_at" timestamp with time zone,
  "revoked_at" timestamp with time zone,
  "revoked_by_id" text,
  "revoked_by_name" text,
  "revoke_reason" text NOT NULL DEFAULT '',
  "created_by_id" text,
  "created_by_name" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "mobile_devices_kind_valid" CHECK ("kind" IN ('shared', 'personal')),
  CONSTRAINT "mobile_devices_status_valid" CHECK ("status" IN ('pending', 'active', 'revoked')),
  CONSTRAINT "mobile_devices_label_present" CHECK (length(btrim("label")) > 0),
  -- A pending device is waiting for its code; an active one has its secret.
  CONSTRAINT "mobile_devices_pending_has_code"
    CHECK ("status" <> 'pending' OR ("enrolment_code_hash" IS NOT NULL AND "enrolment_expires_at" IS NOT NULL)),
  CONSTRAINT "mobile_devices_active_has_secret"
    CHECK ("status" <> 'active' OR "secret_hash" IS NOT NULL),
  -- A personal device belongs to one person. (SET NULL on a deleted user is
  -- not reachable for a personal device: users are deactivated, not deleted.)
  CONSTRAINT "mobile_devices_personal_has_user"
    CHECK ("kind" <> 'personal' OR "assigned_user_id" IS NOT NULL)
);--> statement-breakpoint

CREATE UNIQUE INDEX "mobile_devices_enrolment_code_uq"
  ON "mobile_devices" ("enrolment_code_hash") WHERE "enrolment_code_hash" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "mobile_devices_secret_uq"
  ON "mobile_devices" ("secret_hash") WHERE "secret_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "mobile_devices_company_idx" ON "mobile_devices" ("company_id", "status");--> statement-breakpoint

CREATE TABLE "mobile_pins" (
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "pin_hash" text NOT NULL,
  "failed_attempts" integer NOT NULL DEFAULT 0,
  "locked_until" timestamp with time zone,
  "set_by_id" text,
  "set_by_name" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("company_id", "user_id"),
  CONSTRAINT "mobile_pins_failed_attempts_valid" CHECK ("failed_attempts" >= 0)
);--> statement-breakpoint

CREATE TABLE "mobile_sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "companies"("id") ON DELETE CASCADE,
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "device_id" uuid NOT NULL REFERENCES "mobile_devices"("id") ON DELETE CASCADE,
  -- Every token rotated from one sign-in shares a family. Reuse revokes it all.
  "family_id" uuid NOT NULL,
  "refresh_hash" text NOT NULL,
  -- users.token_version when issued. Bumping the user's version ends it.
  "token_version" integer NOT NULL,
  "method" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "expires_at" timestamp with time zone NOT NULL,
  "rotated_at" timestamp with time zone,
  "replaced_by_id" uuid,
  "revoked_at" timestamp with time zone,
  "revoke_reason" text NOT NULL DEFAULT '',
  CONSTRAINT "mobile_sessions_method_valid" CHECK ("method" IN ('password', 'pin'))
);--> statement-breakpoint

CREATE UNIQUE INDEX "mobile_sessions_refresh_uq" ON "mobile_sessions" ("refresh_hash");--> statement-breakpoint
CREATE INDEX "mobile_sessions_family_idx" ON "mobile_sessions" ("family_id");--> statement-breakpoint
CREATE INDEX "mobile_sessions_user_idx" ON "mobile_sessions" ("company_id", "user_id");--> statement-breakpoint
CREATE INDEX "mobile_sessions_device_idx" ON "mobile_sessions" ("device_id");--> statement-breakpoint

-- ─────────────────────────────────────────────────────────────────────────────
-- ROW LEVEL SECURITY
-- ─────────────────────────────────────────────────────────────────────────────

ALTER TABLE "mobile_devices" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mobile_devices" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "mobile_devices"
  USING (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid);--> statement-breakpoint

-- A phone redeeming its one-time enrolment code, before it knows its company.
CREATE POLICY enrolment_lookup ON "mobile_devices"
  FOR SELECT
  USING (enrolment_code_hash = NULLIF(current_setting('app.mobile_enrolment_hash', true), ''));--> statement-breakpoint

-- A registered phone presenting its device secret.
CREATE POLICY device_lookup ON "mobile_devices"
  FOR SELECT
  USING (secret_hash = NULLIF(current_setting('app.mobile_device_hash', true), ''));--> statement-breakpoint

ALTER TABLE "mobile_pins" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mobile_pins" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "mobile_pins"
  USING (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid);--> statement-breakpoint

ALTER TABLE "mobile_sessions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "mobile_sessions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON "mobile_sessions"
  USING (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid)
  WITH CHECK (company_id = NULLIF(current_setting('app.company_id', true), '')::uuid);--> statement-breakpoint

-- A refresh: the caller holds the refresh token, which already is this session.
CREATE POLICY refresh_lookup ON "mobile_sessions"
  FOR SELECT
  USING (refresh_hash = NULLIF(current_setting('app.mobile_refresh_hash', true), ''));
