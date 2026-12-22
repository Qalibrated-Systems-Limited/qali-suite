/**
 * Changes to the QaliFleet setup made in QaliSuite: registering trucks,
 * machines and drivers. Pure functions over the setup JSON the phones start
 * from (fleet_mobile_setup.data); the actions in
 * app/db/actions/qalifleet-actions.ts save the result.
 *
 * What the app reads (qali-fleet: mobile/lib/fleet/fleet_data.dart):
 *   - a person drives the first truck whose `driver` is their name, or the
 *     first machine whose `operator` is; so one vehicle per person here
 *   - `drivers` are the names offered on a company phone, and a document owned
 *     by one of those names is that driver's (their licence)
 *   - a vehicle's id is what every record points at, so it never changes
 */

type Json = Record<string, unknown>;

export const DEFAULT_SETTINGS: Json = {
  currency: "KES",
  docAlertDays: 30,
  maxDriveHours: 8,
  breakAfterHours: 4,
  shiftHours: 8,
  workingDays: 26,
  serviceAlertKm: 1500,
  inspGraceDays: 0,
  mandTypes: [
    "Annual inspection (NTSA)",
    "Third-party insurance (DMVIC)",
    "Speed-limiter certificate (KS 2295)",
    "Driver licence",
    "Abnormal-load permit (per move)",
    "DOSHS lifting examination (12 months)",
    "Chains, ropes and slings (6 months)",
    "WIBA cover",
    "NEMA licence",
    "Warranty",
    "Plant service (engine hours)",
    "Other",
  ],
  expenseCats: [
    "Tolls",
    "Border & permits",
    "Driver trip allowance",
    "Fines & penalties",
    "Parking & security",
    "Loading / offloading",
    "Tyre repair",
    "Other variable cost",
  ],
  maintTypes: ["Planned service", "Unplanned repair", "Tyres", "Inspection", "Body / accident"],
};

/** A company's first setup, before any vehicle is registered. */
export function emptySetup(): Json {
  return {
    settings: structuredClone(DEFAULT_SETTINGS),
    drivers: [],
    driverDetails: {},
    trucks: [],
    equipment: [],
    mandatories: [],
  };
}

const arr = (data: Json, key: string): Json[] => {
  if (!Array.isArray(data[key])) data[key] = [];
  return data[key] as Json[];
};
const names = (data: Json): string[] => {
  if (!Array.isArray(data.drivers)) data.drivers = [];
  return data.drivers as string[];
};
const same = (a: unknown, b: string) => String(a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

export const RETIRED = "Retired";
export const isRetired = (v: Json) => String(v.status ?? "") === RETIRED;

export function findVehicle(data: Json, id: string): { kind: "truck" | "machine"; v: Json } | null {
  const t = arr(data, "trucks").find((x) => x.id === id);
  if (t) return { kind: "truck", v: t };
  const m = arr(data, "equipment").find((x) => x.id === id);
  return m ? { kind: "machine", v: m } : null;
}

const driverField = (kind: "truck" | "machine") => (kind === "truck" ? "driver" : "operator");

/** Who drives what: the vehicle a person drives now, or null. */
export function vehicleOfDriver(data: Json, name: string): string | null {
  for (const t of arr(data, "trucks")) if (same(t.driver, name)) return String(t.id);
  for (const m of arr(data, "equipment")) if (same(m.operator, name)) return String(m.id);
  return null;
}

/**
 * Gives `vehicleId` to `name` (or nobody, with ""). A person drives one
 * vehicle, so they are taken off any other first. Returns the vehicle they
 * left, if any, or an error.
 */
export function assignDriver(data: Json, vehicleId: string, name: string): { error: string } | { movedFrom: string | null } {
  const found = findVehicle(data, vehicleId);
  if (!found) return { error: "That vehicle is not in the setup." };
  if (name && isRetired(found.v)) return { error: `${vehicleId} is retired. Bring it back first.` };
  let movedFrom: string | null = null;
  if (name) {
    for (const [key, field] of [["trucks", "driver"], ["equipment", "operator"]] as const) {
      for (const v of arr(data, key)) {
        if (v.id !== vehicleId && same(v[field], name)) {
          v[field] = "";
          movedFrom = String(v.id);
        }
      }
    }
    if (!names(data).some((n) => same(n, name))) names(data).push(name);
  }
  found.v[driverField(found.kind)] = name;
  return { movedFrom };
}

export interface VehicleInput {
  kind: "truck" | "machine";
  id: string;
  reg: string;
  make: string;
  model: string;
  type: string;
  year: number | null;
  use: string;
  capacity: number | null;
  serviceKm: number | null;
  owner: string;
  status: string;
}

/** Registers a vehicle (`isNew`) or edits one. The id of a vehicle never changes. */
export function saveVehicle(data: Json, input: VehicleInput, isNew: boolean): string | null {
  const existing = findVehicle(data, input.id);
  if (isNew && existing) return `There is already a vehicle ${input.id}. Use another ID.`;
  if (!isNew && !existing) return "That vehicle is not in the setup.";
  if (!isNew && existing && existing.kind !== input.kind) return "A truck cannot become a machine. Register it again instead.";
  if (input.reg) {
    const clash = [...arr(data, "trucks"), ...arr(data, "equipment")].find(
      (v) => v.id !== input.id && !isRetired(v) && same(v.reg, input.reg),
    );
    if (clash) return `${clash.id} already has registration ${input.reg}.`;
  }

  if (input.kind === "truck") {
    const fields = {
      reg: input.reg,
      make: input.make,
      year: input.year,
      use: input.use,
      capacity: input.capacity,
      serviceKm: input.serviceKm,
      status: input.status || "Active",
    };
    if (existing) Object.assign(existing.v, fields);
    else arr(data, "trucks").push({ id: input.id, driver: "", relief: "", ...fields });
  } else {
    const fields = {
      type: input.type,
      make: input.make,
      model: input.model,
      reg: input.reg,
      owner: input.owner,
      status: input.status || "Active",
    };
    if (existing) Object.assign(existing.v, fields);
    else arr(data, "equipment").push({ id: input.id, operator: "", ...fields });
  }
  return null;
}

/** Takes a vehicle out of use. Its records stay; nobody drives it any more. */
export function retireVehicle(data: Json, id: string, reason: string, on: string): string | null {
  const found = findVehicle(data, id);
  if (!found) return "That vehicle is not in the setup.";
  if (isRetired(found.v)) return `${id} is already retired.`;
  found.v[driverField(found.kind)] = "";
  Object.assign(found.v, { status: RETIRED, retiredOn: on, retireReason: reason });
  return null;
}

export function restoreVehicle(data: Json, id: string): string | null {
  const found = findVehicle(data, id);
  if (!found) return "That vehicle is not in the setup.";
  if (!isRetired(found.v)) return `${id} is in use already.`;
  Object.assign(found.v, { status: "Active", retiredOn: null, retireReason: null });
  return null;
}

export interface DriverInput {
  name: string;
  userId: string;
  phone: string;
  licenceNo: string;
  licenceExpires: string | null;
}

/**
 * Adds a driver to the fleet, with their details and licence. Their licence
 * becomes a document the phones remind them about.
 */
export function addDriver(data: Json, input: DriverInput, newDocId: string): string | null {
  if (names(data).some((n) => same(n, input.name))) return `${input.name} is already a driver.`;
  names(data).push(input.name);
  const details = (data.driverDetails ??= {}) as Json;
  details[input.name] = { userId: input.userId, phone: input.phone, licenceNo: input.licenceNo };
  if (input.licenceExpires) {
    arr(data, "mandatories").push({
      id: newDocId,
      owner: input.name,
      item: "Driver licence",
      ref: input.licenceNo,
      expires: input.licenceExpires,
      dueKm: null,
      notes: "",
    });
  }
  return null;
}

/** Takes a person off the fleet: off their vehicle and off the phones' list. */
export function removeDriver(data: Json, name: string): string | null {
  const known = names(data).some((n) => same(n, name)) || vehicleOfDriver(data, name) != null;
  if (!known) return `${name} is not a driver.`;
  data.drivers = names(data).filter((n) => !same(n, name));
  for (const t of arr(data, "trucks")) if (same(t.driver, name)) t.driver = "";
  for (const m of arr(data, "equipment")) if (same(m.operator, name)) m.operator = "";
  const details = (data.driverDetails ?? {}) as Json;
  for (const k of Object.keys(details)) if (same(k, name)) delete details[k];
  return null;
}

/** Everyone the fleet counts as a driver or operator, with what they drive. */
export function driversOf(data: Json) {
  const all: string[] = [];
  const add = (n: unknown) => {
    const name = String(n ?? "").trim();
    if (name && !all.some((x) => same(x, name))) all.push(name);
  };
  names(data).forEach(add);
  arr(data, "trucks").forEach((t) => add(t.driver));
  arr(data, "equipment").forEach((m) => add(m.operator));
  const details = (data.driverDetails ?? {}) as Record<string, Json>;
  return all.map((name) => ({
    name,
    vehicle: vehicleOfDriver(data, name),
    phone: String(details[name]?.phone ?? ""),
    licenceNo: String(details[name]?.licenceNo ?? ""),
  }));
}
