/**
 * What the QaliFleet module in QaliSuite shows, worked out from the fleet
 * setup and the events the phones record (app/db/repositories/mobileFleet.ts).
 *
 * The phones replay the same events with the app's own rules
 * (qali-fleet: mobile/lib/fleet/fleet_events.dart). This file follows those
 * rules for the parts the office needs on the web, and nothing more:
 *
 *   - a renewal entry makes a request with id `${eventId}-0`
 *   - a cash entry makes one request per delivery, `${eventId}-0-${n}`, for
 *     trips the fleet knows (setup trips, and trip entries `${eventId}-0`)
 *   - the first decision on a pending request wins; later ones do nothing
 *   - an approved renewal retires the document it renews and adds the new one
 *     as `M-${decisionEventId}-0`
 *
 * Keep it in step with the app: a test in tests/mobile-fleet-board.test.mjs
 * holds these ids.
 */

type Json = Record<string, unknown>;

export interface BoardEvent {
  seq: number;
  id: string;
  kind: string;
  payload: Json;
  occurredAt: string;
  userName: string;
  userRole: string;
}

export interface FleetDocument {
  id: string;
  owner: string;
  item: string;
  ref: string;
  starts: string | null;
  expires: string | null;
  notes: string;
  renewedBy: string | null;
}

export interface RenewalRequest {
  id: string;
  eventId: string;
  vehicle: string;
  mandId: string | null;
  item: string;
  ref: string;
  starts: string | null;
  expires: string | null;
  fileName: string | null;
  submittedBy: string;
  submittedAt: string;
  status: "Pending" | "Approved" | "Rejected";
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
}

export interface CashRequest {
  id: string;
  eventId: string;
  vehicle: string;
  tripId: string;
  trip: string;
  cash: number;
  direct: number;
  mode: string;
  expected: number | null;
  submittedBy: string;
  submittedAt: string;
  status: "Pending" | "Confirmed" | "Rejected";
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
}

export interface FleetVehicle {
  id: string;
  kind: "truck" | "machine";
  name: string;
  reg: string;
  driver: string;
  status: string;
  retired: boolean;
  /** The fields the registration form edits. */
  make: string;
  model: string;
  type: string;
  year: number | null;
  use: string;
  capacity: number | null;
  serviceKm: number | null;
  owner: string;
}

export const ENTRY_LABELS: Record<string, string> = {
  renewal: "Document renewal",
  booking: "Inspection booking",
  trip: "Trip",
  fuel: "Fuel",
  expense: "Expense",
  problem: "Problem",
  project: "Project day",
  check: "Daily report",
  cash: "End-of-day cash",
};

export const EVENT_LABELS: Record<string, string> = {
  drive_start: "Started driving",
  drive_stop: "Stopped driving",
  renewal_approve: "Renewal approved",
  renewal_reject: "Renewal rejected",
  cash_confirm: "Cash confirmed",
  cash_reject: "Cash rejected",
};

const list = (s: Json, key: string): Json[] => (Array.isArray(s[key]) ? (s[key] as Json[]) : []);
const str = (v: unknown) => (v == null ? "" : String(v));
const strOrNull = (v: unknown) => (v == null || v === "" ? null : String(v));
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const fmtNum = (v: unknown) => num(v).toLocaleString("en-KE");

const numOrNull = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function vehiclesOf(setup: Json): FleetVehicle[] {
  const common = (v: Json) => ({
    id: str(v.id),
    reg: str(v.reg),
    status: str(v.status) || "Active",
    retired: str(v.status) === "Retired",
    make: str(v.make),
    model: str(v.model),
    type: str(v.type),
    year: numOrNull(v.year),
    use: str(v.use),
    capacity: numOrNull(v.capacity),
    serviceKm: numOrNull(v.serviceKm),
    owner: str(v.owner),
  });
  return [
    ...list(setup, "trucks").map((t) => ({
      ...common(t),
      kind: "truck" as const,
      name: str(t.make),
      driver: str(t.driver),
    })),
    ...list(setup, "equipment").map((e) => ({
      ...common(e),
      kind: "machine" as const,
      name: [e.type, e.make, e.model].filter(Boolean).map(str).join(" "),
      driver: str(e.operator),
    })),
  ];
}

/** One line about an event, for the records list. */
export function describeEvent(e: Pick<BoardEvent, "kind" | "payload">): { label: string; summary: string; vehicle: string } {
  const p = e.payload ?? {};
  if (e.kind !== "entry") {
    const reason = str(p.reason).trim();
    return { label: EVENT_LABELS[e.kind] ?? e.kind, summary: reason ? `Reason: ${reason}` : "", vehicle: "" };
  }
  const type = str(p.type);
  const d = (p.data ?? {}) as Json;
  let summary: string;
  switch (type) {
    case "renewal":
      summary = `${str(d.item) || "Renewal"} · ends ${str(d.ends) || "?"}`;
      break;
    case "booking":
      summary = `Inspection booked for ${str(d.bookedFor)}`;
      break;
    case "check": {
      const groups = Array.isArray(d.defectGroups) ? d.defectGroups.length : 0;
      summary = `${str(d.plan)} · ${groups > 0 ? `${groups} defect(s)` : "no defects"} · safe: ${str(d.safe)}`;
      break;
    }
    case "cash":
      summary = `${Array.isArray(d.items) ? d.items.length : 0} deliveries declared`;
      break;
    case "trip":
      summary = `${str(d.from)} to ${str(d.to)} · ${fmtNum(d.km)} km`;
      break;
    case "fuel":
      summary = `${fmtNum(d.litres)} litres · ${str(d.station)}`;
      break;
    case "expense":
      summary = `${str(d.category)} · ${fmtNum(d.amount)}`;
      break;
    case "project":
      summary = `${str(d.projectId)} · ${fmtNum(d.hours)} hours`;
      break;
    default:
      summary = `${str(d.kind)} · safe to keep working: ${str(d.safe)}`;
  }
  return { label: ENTRY_LABELS[type] ?? type, summary, vehicle: str(p.vehicle) };
}

/** Documents, renewals and cash as every phone sees them after these events. */
export function fleetWork(setup: Json | null, events: BoardEvent[]) {
  const s = setup ?? {};
  const docs = new Map<string, FleetDocument & { retired: boolean }>();
  for (const m of list(s, "mandatories")) {
    docs.set(str(m.id), {
      id: str(m.id),
      owner: str(m.owner),
      item: str(m.item),
      ref: str(m.ref),
      starts: strOrNull(m.starts),
      expires: strOrNull(m.expires),
      notes: str(m.notes),
      renewedBy: null,
      retired: Boolean(m.retiredOn),
    });
  }
  const tripIds = new Set(list(s, "trips").map((t) => str(t.id)));
  const tripNames = new Map(list(s, "trips").map((t) => [str(t.id), `${str(t.from)} to ${str(t.to)}`]));
  const renewals = new Map<string, RenewalRequest>();
  const cash = new Map<string, CashRequest>();

  const ordered = [...events].sort((a, b) => a.seq - b.seq);
  for (const e of ordered) {
    const p = e.payload ?? {};
    if (e.kind === "entry") {
      const d = (p.data ?? {}) as Json;
      const id = `${e.id}-0`;
      const vehicle = str(p.vehicle);
      if (p.type === "trip") {
        tripIds.add(id);
        tripNames.set(id, `${str(d.from)} to ${str(d.to)}`);
      } else if (p.type === "renewal") {
        const mandId = strOrNull(d.mandId);
        const base = mandId ? docs.get(mandId) : { owner: vehicle, item: str(d.item) };
        if (!base) continue;
        renewals.set(id, {
          id,
          eventId: e.id,
          vehicle: base.owner,
          mandId,
          item: base.item,
          ref: str(d.ref),
          starts: strOrNull(d.starts),
          expires: strOrNull(d.ends),
          fileName: strOrNull(d.fileName),
          submittedBy: e.userName,
          submittedAt: e.occurredAt,
          status: "Pending",
          decidedBy: null,
          decidedAt: null,
          reason: null,
        });
      } else if (p.type === "cash") {
        const items = Array.isArray(d.items) ? (d.items as Json[]) : [];
        items.forEach((it, k) => {
          const tripId = str(it.tripId);
          if (!tripIds.has(tripId)) return;
          cash.set(`${id}-${k}`, {
            id: `${id}-${k}`,
            eventId: e.id,
            vehicle,
            tripId,
            trip: tripNames.get(tripId) ?? tripId,
            cash: num(it.cash),
            direct: num(it.direct),
            mode: str(it.mode),
            expected: it.expected == null ? null : num(it.expected),
            submittedBy: e.userName,
            submittedAt: e.occurredAt,
            status: "Pending",
            decidedBy: null,
            decidedAt: null,
            reason: null,
          });
        });
      }
      continue;
    }

    const target = str(p.id);
    if (e.kind === "renewal_approve" || e.kind === "renewal_reject") {
      const r = renewals.get(target);
      if (!r || r.status !== "Pending") continue;
      r.decidedBy = e.userName;
      r.decidedAt = e.occurredAt;
      if (e.kind === "renewal_reject") {
        r.status = "Rejected";
        r.reason = str(p.reason);
        continue;
      }
      r.status = "Approved";
      const newId = `M-${e.id}-0`;
      if (r.mandId) {
        const old = docs.get(r.mandId);
        if (old) {
          old.retired = true;
          old.renewedBy = newId;
        }
      }
      docs.set(newId, {
        id: newId,
        owner: r.vehicle,
        item: r.item,
        ref: r.ref,
        starts: r.starts,
        expires: r.expires,
        notes: "",
        renewedBy: null,
        retired: false,
      });
    } else if (e.kind === "cash_confirm" || e.kind === "cash_reject") {
      const c = cash.get(target);
      if (!c || c.status !== "Pending") continue;
      c.decidedBy = e.userName;
      c.decidedAt = e.occurredAt;
      c.status = e.kind === "cash_confirm" ? "Confirmed" : "Rejected";
      if (e.kind === "cash_reject") c.reason = str(p.reason).trim() || "No reason given";
    }
  }

  return {
    documents: [...docs.values()]
      .filter((d) => !d.retired)
      .map((d): FleetDocument => ({
        id: d.id,
        owner: d.owner,
        item: d.item,
        ref: d.ref,
        starts: d.starts,
        expires: d.expires,
        notes: d.notes,
        renewedBy: d.renewedBy,
      })),
    renewals: [...renewals.values()].reverse(),
    cash: [...cash.values()].reverse(),
  };
}

export type DocState = "expired" | "due" | "ok" | "none";

/** Expired, due within `alertDays`, fine, or no date. Dates are YYYY-MM-DD. */
export function documentState(expires: string | null, today: string, alertDays: number): DocState {
  if (!expires) return "none";
  if (expires < today) return "expired";
  const limit = new Date(`${today}T00:00:00Z`);
  limit.setUTCDate(limit.getUTCDate() + alertDays);
  return expires <= limit.toISOString().slice(0, 10) ? "due" : "ok";
}
