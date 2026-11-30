-- An invitation may name a company's own role (Technician, Inspector…), as a
-- user's role already may since 0126. The app checks the name against the
-- company's roles (isAssignableRole); the database only refuses a blank one.
ALTER TABLE "invites" DROP CONSTRAINT IF EXISTS "invites_role_valid";
--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "invites" ADD CONSTRAINT "invites_role_not_blank" CHECK (length(btrim("role")) > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
