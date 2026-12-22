/**
 * Registering trucks, machines and drivers in QaliSuite, with no database.
 * lib/mobile/fleetSetup.ts. The app finds a person's vehicle by name, so one
 * vehicle per person, and a vehicle id never changes.
 */
import { describe, it, expect } from "vitest";
import {
  addDriver,
  assignDriver,
  driversOf,
  emptySetup,
  removeDriver,
  restoreVehicle,
  retireVehicle,
  saveVehicle,
} from "@/lib/mobile/fleetSetup";

const truck = (id, reg) => ({ kind: "truck", id, reg, make: "Isuzu FVZ", model: "", type: "", year: 2020, use: "Tipper / aggregates", capacity: 10, serviceKm: 10000, owner: "", status: "Active" });
const machine = (id) => ({ kind: "machine", id, reg: "", make: "Komatsu", model: "PC210", type: "Excavator", year: null, use: "", capacity: null, serviceKm: null, owner: "QSL", status: "Active" });

describe("vehicles", () => {
  it("registers trucks and machines, and refuses a second vehicle with the same id or plate", () => {
    const s = emptySetup();
    expect(saveVehicle(s, truck("T-01", "KDA 123A"), true)).toBeNull();
    expect(saveVehicle(s, machine("EX-01"), true)).toBeNull();
    expect(saveVehicle(s, truck("T-01", "KDB 1"), true)).toMatch(/already a vehicle T-01/);
    expect(saveVehicle(s, truck("T-02", "kda 123a"), true)).toMatch(/T-01 already has registration/);
    expect(s.trucks[0]).toMatchObject({ id: "T-01", reg: "KDA 123A", driver: "", capacity: 10 });
    expect(s.equipment[0]).toMatchObject({ id: "EX-01", type: "Excavator", operator: "" });
  });

  it("edits a vehicle but keeps its id and kind", () => {
    const s = emptySetup();
    saveVehicle(s, truck("T-01", "KDA 123A"), true);
    expect(saveVehicle(s, { ...truck("T-01", "KDA 123A"), make: "Isuzu FVR" }, false)).toBeNull();
    expect(s.trucks[0].make).toBe("Isuzu FVR");
    expect(saveVehicle(s, { ...machine("T-01") }, false)).toMatch(/cannot become a machine/);
  });

  it("retires a vehicle, which takes its driver off, and brings it back", () => {
    const s = emptySetup();
    saveVehicle(s, truck("T-01", "KDA 123A"), true);
    assignDriver(s, "T-01", "John Banda");
    expect(retireVehicle(s, "T-01", "Sold", "2026-12-22")).toBeNull();
    expect(s.trucks[0]).toMatchObject({ status: "Retired", driver: "", retireReason: "Sold" });
    expect(assignDriver(s, "T-01", "John Banda")).toEqual({ error: "T-01 is retired. Bring it back first." });
    expect(restoreVehicle(s, "T-01")).toBeNull();
    expect(s.trucks[0].status).toBe("Active");
  });
});

describe("drivers", () => {
  it("gives a person one vehicle, moving them off another", () => {
    const s = emptySetup();
    saveVehicle(s, truck("T-01", "A"), true);
    saveVehicle(s, machine("EX-01"), true);
    expect(assignDriver(s, "T-01", "John Banda")).toEqual({ movedFrom: null });
    expect(assignDriver(s, "EX-01", "John Banda")).toEqual({ movedFrom: "T-01" });
    expect(s.trucks[0].driver).toBe("");
    expect(s.equipment[0].operator).toBe("John Banda");
    expect(s.drivers).toEqual(["John Banda"]);
  });

  it("adds a driver with their licence as a document, and removes them", () => {
    const s = emptySetup();
    saveVehicle(s, truck("T-01", "A"), true);
    expect(addDriver(s, { name: "Mary Achieng", userId: "u1", phone: "0712", licenceNo: "DL-9", licenceExpires: "2027-06-30" }, "M-D-1")).toBeNull();
    expect(addDriver(s, { name: "mary achieng", userId: "u1", phone: "", licenceNo: "", licenceExpires: null }, "M-D-2")).toMatch(/already a driver/);
    assignDriver(s, "T-01", "Mary Achieng");
    expect(s.mandatories).toEqual([expect.objectContaining({ id: "M-D-1", owner: "Mary Achieng", item: "Driver licence", ref: "DL-9", expires: "2027-06-30" })]);
    expect(driversOf(s)).toEqual([{ name: "Mary Achieng", vehicle: "T-01", phone: "0712", licenceNo: "DL-9" }]);

    expect(removeDriver(s, "Mary Achieng")).toBeNull();
    expect(s.trucks[0].driver).toBe("");
    expect(s.drivers).toEqual([]);
    expect(driversOf(s)).toEqual([]);
    expect(removeDriver(s, "Nobody")).toMatch(/not a driver/);
  });
});
