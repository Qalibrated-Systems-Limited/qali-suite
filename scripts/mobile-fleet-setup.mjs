#!/usr/bin/env node
// ============================================================================
// LOAD A COMPANY'S FLEET SETUP FOR THE QALIFLEET PHONES
//
// The phones start from the company's vehicles, machines, drivers, documents
// on file and settings (table fleet_mobile_setup). The web screen for it is
// not built yet; until it is, this loads it from a JSON file in the app's own
// record shape (the prototype's), and bumps the version so phones reload it.
//
//   npm run mobile:fleet-setup                         lists companies
//   npm run mobile:fleet-setup -- --company "Acme Ltd"
//        loads scripts/fleet-sample-setup.json (the prototype's SAMPLE data)
//   npm run mobile:fleet-setup -- --company "Acme Ltd" --file my-fleet.json
//   npm run mobile:fleet-setup -- --company "Acme Ltd" --driver T-01=jane@acme.test --driver EX-01=sam@acme.test
//        makes that person the driver of truck T-01 (or operator of machine
//        EX-01). On a phone, a person is a driver when their QaliSuite name
//        is the driver or operator named here.
//
// PINs and passwords in the file are dropped: phones sign in through
// QaliSuite (npm run mobile:dev-phone). Refuses a database that is not on
// this computer unless --allow-remote.
// ============================================================================
import postgres from "postgres";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? null : argv[i + 1] ?? null;
};
const flags = (name) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : []));
const has = (name) => argv.includes(`--${name}`);

const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
if (!url) {
  console.error("✗ Set DATABASE_URL (run with npm run, which reads .env).");
  process.exit(1);
}
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host) && !has("allow-remote")) {
  console.error(`✗ The database is on ${host}, not this computer.`);
  console.error("  Pass --allow-remote only if you are sure it is the right one.");
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });

async function main() {
  const companies = await sql`SELECT id, name FROM companies ORDER BY name`;
  const name = flag("company");
  if (!name) {
    console.log("Companies:\n" + companies.map((c) => `  ${c.name}`).join("\n"));
    console.log('\nThen: npm run mobile:fleet-setup -- --company "<name>"');
    return;
  }
  const company = companies.find((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!company) throw new Error(`No company is called "${name}".`);

  const file = flag("file") ?? fileURLToPath(new URL("./fleet-sample-setup.json", import.meta.url));
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`${file} is not a JSON object.`);
  for (const k of ["driverPins", "officePassword", "officeUsers"]) delete data[k];
  data.trucks ??= [];
  data.equipment ??= [];
  data.drivers ??= [];

  for (const spec of flags("driver")) {
    const [vehicle, email] = spec.split("=");
    if (!vehicle || !email) throw new Error(`--driver ${spec}: write it as VEHICLE=email, e.g. T-01=jane@acme.test`);
    const [user] = await sql`
      SELECT u.name FROM users u
        JOIN user_company_access a ON a.user_id = u.id AND a.company_id = ${company.id} AND a.status = 'active'
       WHERE lower(u.email) = ${email.toLowerCase()} AND u.status = 'active'
    `;
    if (!user) throw new Error(`${email} has no active access to ${company.name}.`);
    const truck = data.trucks.find((t) => t.id === vehicle);
    const machine = data.equipment.find((e) => e.id === vehicle);
    if (!truck && !machine) throw new Error(`No truck or machine has the id ${vehicle} in ${file}.`);
    if (truck) {
      const before = truck.driver;
      truck.driver = user.name;
      data.drivers = data.drivers.filter((d) => d !== before);
    } else {
      machine.operator = user.name;
    }
    if (!data.drivers.includes(user.name) && truck) data.drivers.push(user.name);
    console.log(`  ${vehicle}: ${user.name}`);
  }

  const [row] = await sql`
    INSERT INTO fleet_mobile_setup (company_id, data, updated_by_name)
    VALUES (${company.id}, ${sql.json(data)}, 'mobile:fleet-setup')
    ON CONFLICT (company_id) DO UPDATE
       SET data = EXCLUDED.data, version = fleet_mobile_setup.version + 1,
           updated_by_name = EXCLUDED.updated_by_name, updated_by_id = NULL, updated_at = now()
    RETURNING version
  `;
  console.log(`✓ Fleet setup for ${company.name} loaded (version ${row.version}).`);
  console.log(`  ${data.trucks.length} trucks, ${data.equipment.length} machines.`);
  const people = [...data.trucks.map((t) => [t.id, t.driver]), ...data.equipment.map((e) => [e.id, e.operator])].filter(
    ([, p]) => p,
  );
  const known = new Set(
    (
      await sql`
        SELECT u.name FROM users u
          JOIN user_company_access a ON a.user_id = u.id AND a.company_id = ${company.id} AND a.status = 'active'
         WHERE u.status = 'active'`
    ).map((u) => u.name),
  );
  const unknown = people.filter(([, p]) => !known.has(p));
  if (unknown.length) {
    console.log("\n  These drivers are not QaliSuite users of this company, so nobody signs in as them yet:");
    for (const [v, p] of unknown) console.log(`    ${v}: ${p}`);
    console.log("  Give a vehicle to a real person with --driver VEHICLE=email.");
  }
}

main()
  .catch((err) => {
    console.error(`✗ ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => sql.end());
