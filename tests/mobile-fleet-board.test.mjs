/**
 * What the QaliFleet module shows from the phones' events, with no database.
 * The ids here are the app's (qali-fleet: mobile/lib/fleet/fleet_events.dart
 * replays an event with ids `${eventId}-${n}`), so a decision made on the web
 * names the same request every phone has. See lib/mobile/fleetBoard.ts.
 */
import { describe, it, expect } from "vitest";
import { fleetWork, documentState, describeEvent, vehiclesOf } from "@/lib/mobile/fleetBoard";

const SETUP = {
  settings: { docAlertDays: 7 },
  trucks: [{ id: "T-01", reg: "ABZ 1021", make: "HOWO", driver: "John Banda" }],
  equipment: [{ id: "EX-01", type: "Excavator", make: "Komatsu", model: "PC210", reg: "", operator: "" }],
  trips: [{ id: "TR-1", from: "Quarry", to: "Site A" }],
  mandatories: [
    { id: "M-T-01-ins", owner: "T-01", item: "Insurance", ref: "", expires: "2027-03-31" },
    { id: "M-old", owner: "T-01", item: "Old permit", expires: "2020-01-01", retiredOn: "2021-01-01" },
  ],
};

let seq = 0;
const ev = (id, kind, payload, userName = "John Banda") => ({
  seq: ++seq,
  id,
  kind,
  payload,
  occurredAt: `2026-12-22T08:00:${String(seq).padStart(2, "0")}Z`,
  userName,
  userRole: "Employee",
});

describe("fleetWork", () => {
  it("makes a renewal request the phones name `${eventId}-0`, and an approval renews the document", () => {
    const events = [
      ev("e1", "entry", { type: "renewal", vehicle: "T-01", data: { mandId: "M-T-01-ins", ref: "POL-9", starts: "2027-04-01", ends: "2028-03-31" } }),
      ev("d1", "renewal_approve", { id: "e1-0" }, "Grace Wanjiru"),
      ev("d2", "renewal_reject", { id: "e1-0", reason: "late" }, "Ann Otieno"),
    ];
    const w = fleetWork(SETUP, events);
    expect(w.renewals).toHaveLength(1);
    expect(w.renewals[0]).toMatchObject({
      id: "e1-0",
      vehicle: "T-01",
      item: "Insurance",
      status: "Approved",
      decidedBy: "Grace Wanjiru",
    });
    const ids = w.documents.map((d) => d.id);
    expect(ids).not.toContain("M-T-01-ins");
    expect(ids).not.toContain("M-old");
    expect(w.documents.find((d) => d.id === "M-d1-0")).toMatchObject({ owner: "T-01", item: "Insurance", ref: "POL-9", expires: "2028-03-31" });
  });

  it("ignores a renewal of a document it does not know, as the phones do", () => {
    const w = fleetWork(SETUP, [ev("e2", "entry", { type: "renewal", vehicle: "T-01", data: { mandId: "M-nope", ends: "2028-01-01" } })]);
    expect(w.renewals).toEqual([]);
  });

  it("splits declared cash per delivery, for trips the fleet knows", () => {
    const events = [
      ev("t1", "entry", { type: "trip", vehicle: "T-01", data: { from: "Mine", to: "Port" } }),
      ev("c1", "entry", {
        type: "cash",
        vehicle: "T-01",
        data: { items: [{ tripId: "TR-1", cash: 100, direct: 0, expected: 100 }, { tripId: "nope", cash: 5 }, { tripId: "t1-0", cash: 0, direct: 200, mode: "M-Pesa" }] },
      }),
      ev("d3", "cash_reject", { id: "c1-0-2", reason: " " }, "Ann Otieno"),
    ];
    const w = fleetWork(SETUP, events);
    expect(w.cash.map((c) => c.id).sort()).toEqual(["c1-0-0", "c1-0-2"]);
    expect(w.cash.find((c) => c.id === "c1-0-0")).toMatchObject({ status: "Pending", trip: "Quarry to Site A" });
    expect(w.cash.find((c) => c.id === "c1-0-2")).toMatchObject({ status: "Rejected", reason: "No reason given", trip: "Mine to Port" });
  });
});

describe("documentState", () => {
  it("is expired, due within the alert days, or in date", () => {
    expect(documentState("2026-12-21", "2026-12-22", 7)).toBe("expired");
    expect(documentState("2026-12-29", "2026-12-22", 7)).toBe("due");
    expect(documentState("2026-12-30", "2026-12-22", 7)).toBe("ok");
    expect(documentState(null, "2026-12-22", 7)).toBe("none");
  });
});

describe("describeEvent and vehiclesOf", () => {
  it("says what an entry is in a line", () => {
    expect(describeEvent({ kind: "entry", payload: { type: "trip", vehicle: "T-01", data: { from: "Quarry", to: "Site A", km: 42 } } })).toEqual({
      label: "Trip",
      summary: "Quarry to Site A · 42 km",
      vehicle: "T-01",
    });
    expect(describeEvent({ kind: "cash_reject", payload: { id: "x", reason: "short" } }).summary).toBe("Reason: short");
  });

  it("lists trucks and machines with their driver", () => {
    expect(vehiclesOf(SETUP)).toMatchObject([
      { id: "T-01", kind: "truck", name: "HOWO", reg: "ABZ 1021", driver: "John Banda", status: "Active", retired: false },
      { id: "EX-01", kind: "machine", name: "Excavator Komatsu PC210", reg: "", driver: "", type: "Excavator", model: "PC210" },
    ]);
  });
});
