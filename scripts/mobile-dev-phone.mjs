#!/usr/bin/env node
// ============================================================================
// REGISTER A TEST PHONE FOR THE QALIFLEET APP — local development only
//
// The web screens for registering phones and setting driver PINs are not
// built yet. Until they are, this does both against a LOCAL database, so the
// Flutter app (qali-fleet) can be run end to end:
//
//   npm run mobile:dev-phone                       lists companies
//   npm run mobile:dev-phone -- --company "Acme Ltd"
//        registers a shared phone and prints its one-time code
//   npm run mobile:dev-phone -- --company "Acme Ltd" --pin-for jane@acme.test --pin 4821
//        also sets that person's PIN, so they appear on the phone's driver list
//
// It mirrors app/db/repositories/mobileAuth.ts (createSharedDevice, setPin).
// It refuses a database that is not on this computer unless --allow-remote.
// ============================================================================
import postgres from "postgres";
import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? null : argv[i + 1] ?? null;
};
const has = (name) => argv.includes(`--${name}`);

const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("✗ Set DATABASE_URL (run with npm run, which reads .env).");
  process.exit(1);
}
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host) && !has("allow-remote")) {
  console.error(`✗ The database is on ${host}, not this computer. This script is for local development.`);
  console.error("  Pass --allow-remote only if you are sure it is not production.");
  process.exit(1);
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const newCode = () => {
  const bytes = randomBytes(10);
  let out = "";
  for (let i = 0; i < 10; i++) out += CROCKFORD[bytes[i] & 31];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
};
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  const companyName = flag("company");
  if (!companyName) {
    const rows = await sql`SELECT name FROM companies ORDER BY name`;
    console.log("Companies:");
    for (const r of rows) console.log(`  ${r.name}`);
    console.log('\nThen: npm run mobile:dev-phone -- --company "<name>" [--pin-for <email> --pin 4821]');
    process.exit(0);
  }
  const [company] = await sql`SELECT id, name FROM companies WHERE lower(name) = lower(${companyName})`;
  if (!company) throw new Error(`No company named "${companyName}". Run without --company to list them.`);

  const label = flag("label") || "Test phone";
  const code = newCode();
  await sql`
    INSERT INTO mobile_devices
      (company_id, label, kind, status, enrolment_code_hash, enrolment_expires_at, created_by_name)
    VALUES
      (${company.id}, ${label}, 'shared', 'pending', ${sha256(code)},
       now() + interval '24 hours', 'mobile-dev-phone script')
  `;

  const email = flag("pin-for")?.toLowerCase().trim();
  if (email) {
    const pin = flag("pin") || "4821";
    if (!/^\d{4,6}$/.test(pin)) throw new Error("A PIN is 4 to 6 digits.");
    const [user] = await sql`
      SELECT u.id, u.name FROM users u
        JOIN user_company_access a ON a.user_id = u.id AND a.company_id = ${company.id} AND a.status = 'active'
       WHERE lower(u.email) = ${email}
    `;
    if (!user) throw new Error(`${email} has no active access to ${company.name}.`);
    await sql`
      INSERT INTO mobile_pins (company_id, user_id, pin_hash, set_by_name)
      VALUES (${company.id}, ${user.id}, ${await bcrypt.hash(pin, 10)}, 'mobile-dev-phone script')
      ON CONFLICT (company_id, user_id) DO UPDATE
         SET pin_hash = EXCLUDED.pin_hash, failed_attempts = 0, locked_until = NULL,
             set_by_name = EXCLUDED.set_by_name, updated_at = now()
    `;
    await sql`
      UPDATE mobile_sessions SET revoked_at = now(), revoke_reason = 'PIN changed'
       WHERE user_id = ${user.id} AND method = 'pin' AND revoked_at IS NULL
    `;
    console.log(`✓ PIN ${pin} set for ${user.name}`);
  }

  console.log(`✓ Phone "${label}" registered for ${company.name}`);
  console.log(`\n  Enrolment code:  ${code}\n`);
  console.log("  Enter it in the QaliFleet app under \"Company phone\". It works once, within 24 hours.");
} catch (e) {
  console.error(`✗ ${e.message}`);
  process.exitCode = 1;
} finally {
  await sql.end();
}
