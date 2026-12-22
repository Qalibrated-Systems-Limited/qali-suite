"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { revalidatePath } from "next/cache";
import { withAuthorizedTenant } from "../tenant";
import type { Tx } from "../client";
import { userMessage } from "../errors";
import { noteAudit } from "../audit";
import * as fleetRepo from "../repositories/mobileFleet";
import * as authRepo from "../repositories/mobileAuth";
import * as usersRepo from "../repositories/users";
import {
  QALIFLEET_MANAGE_ROLES,
  QALIFLEET_VIEW_ROLES,
  canApproveRenewals,
  canConfirmCash,
  canManageQaliFleet,
  refuseFleetEvent,
  type FleetEventInput,
} from "@/lib/mobile/fleet";
import { fleetWork, vehiclesOf, documentState, describeEvent } from "@/lib/mobile/fleetBoard";
import {
  addDriver,
  assignDriver,
  driversOf,
  emptySetup,
  removeDriver,
  restoreVehicle,
  retireVehicle,
  saveVehicle,
  type VehicleInput,
} from "@/lib/mobile/fleetSetup";
import { createUserFromInvite, emailExists, countCompanyUsers } from "../userAdmin";

/**
 * The QaliFleet module: the web side of the QaliFleet phones.
 *
 * Phones record events (app/api/mobile/v1/fleet); this module reads them, lets
 * the office decide renewals and cash from the web, and keeps the fleet setup
 * the phones start from. A decision made here is stored as an event like one
 * made on a phone, so every phone applies it the same way.
 */

const VIEW = QALIFLEET_VIEW_ROLES as unknown as string[];
const MANAGE = QALIFLEET_MANAGE_ROLES as unknown as string[];
const ROOT = "/dashboard/qalifleet";

type Json = Record<string, unknown>;
const s = (v: FormDataEntryValue | null) => (typeof v === "string" ? v : "");
const today = () => new Date().toISOString().slice(0, 10);
const EVENT_LIMIT = 50_000;

function alertDays(setup: Json | null) {
  const n = Number((setup?.settings as Json | undefined)?.docAlertDays);
  return Number.isFinite(n) && n >= 0 ? n : 7;
}

async function boardOf(tx: Tx) {
  const setup = await fleetRepo.getFleetSetup(tx);
  const events = await fleetRepo.listFleetEvents(tx, 0, EVENT_LIMIT);
  return { setup, events, work: fleetWork(setup?.data ?? null, events) };
}

// ── overview ─────────────────────────────────────────────────────────────────

export async function getQaliFleetOverview() {
  return withAuthorizedTenant(VIEW, async (tx, { user }) => {
    const { setup, work } = await boardOf(tx);
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const [counts, devices, pins] = await Promise.all([
      fleetRepo.fleetEventCounts(tx, since),
      authRepo.listDevices(tx),
      authRepo.listPins(tx),
    ]);
    const days = alertDays(setup?.data ?? null);
    const docs = work.documents.map((d) => ({ ...d, state: documentState(d.expires, today(), days) }));
    const vehicles = setup ? vehiclesOf(setup.data) : [];
    return {
      setup: setup ? { version: setup.version, updatedAt: setup.updatedAt, updatedByName: setup.updatedByName } : null,
      vehicles: vehicles.filter((v) => !v.retired).length,
      drivers: vehicles.filter((v) => !v.retired && v.driver).length,
      phones: devices.filter((d) => d.status === "active").length,
      phonesWaiting: devices.filter((d) => d.status === "pending").length,
      pins: pins.length,
      events: counts,
      pendingRenewals: work.renewals.filter((r) => r.status === "Pending").length,
      pendingCash: work.cash.filter((c) => c.status === "Pending").length,
      expired: docs.filter((d) => d.state === "expired"),
      due: docs.filter((d) => d.state === "due"),
      alertDays: days,
      canManage: canManageQaliFleet(user.role),
    };
  });
}

// ── approvals ────────────────────────────────────────────────────────────────

export async function getQaliFleetApprovals() {
  return withAuthorizedTenant(VIEW, async (tx, { user }) => {
    const { setup, work } = await boardOf(tx);
    const vehicles = Object.fromEntries((setup ? vehiclesOf(setup.data) : []).map((v) => [v.id, v]));
    return {
      renewals: work.renewals,
      cash: work.cash,
      vehicles,
      currency: String(((setup?.data?.settings as Json | undefined)?.currency as string) ?? ""),
      canApprove: canApproveRenewals(user.role),
      canConfirm: canConfirmCash(user.role),
    };
  });
}

const decisionSchema = z.object({
  id: z.string().trim().min(1).max(200),
  decision: z.enum(["approve", "reject"]),
  reason: z.string().trim().max(500).default(""),
});

async function decide(
  formData: FormData,
  kinds: { approve: FleetEventInput["kind"]; reject: FleetEventInput["kind"] },
  what: "renewal" | "cash",
) {
  const parsed = decisionSchema.safeParse({
    id: s(formData.get("id")),
    decision: s(formData.get("decision")),
    reason: s(formData.get("reason")),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  const { id, decision, reason } = parsed.data;
  if (decision === "reject" && reason.length < 3) return { error: "Say why, so the driver can put it right." };
  try {
    const out = await withAuthorizedTenant(VIEW, async (tx, { user, companyId }) => {
      const { work } = await boardOf(tx);
      const pending =
        what === "renewal"
          ? work.renewals.find((r) => r.id === id && r.status === "Pending")
          : work.cash.find((c) => c.id === id && c.status === "Pending");
      if (!pending) return { error: "That is no longer waiting. Someone may have decided it already." };
      const event: FleetEventInput = {
        id: randomUUID(),
        kind: decision === "approve" ? kinds.approve : kinds.reject,
        occurredAt: new Date().toISOString(),
        payload: decision === "approve" ? { id } : { id, reason },
      } as FleetEventInput;
      const refused = refuseFleetEvent(event, user.role, new Date());
      if (refused) return { error: refused };
      await fleetRepo.recordFleetEvents(
        tx,
        { companyId, userId: user.id ?? null, userName: user.name || "Unknown User", role: user.role, deviceId: null },
        [event],
      );
      await noteAudit(
        {
          action: `qalifleet_${event.kind}`,
          entityTable: "fleet_mobile_events",
          entityId: event.id,
          summary: decision === "approve" ? `${what} ${id}` : `${what} ${id}: ${reason}`,
        },
        tx,
      );
      return { success: true as const };
    });
    if ("error" in out) return out;
    revalidatePath(ROOT, "layout");
    const done =
      what === "renewal"
        ? decision === "approve"
          ? "Renewal approved. The phones get it at their next sync."
          : "Renewal rejected. The driver sees the reason."
        : decision === "approve"
          ? "Cash confirmed."
          : "Cash rejected. The driver sees the reason.";
    return { success: true, message: done };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

export async function decideRenewal(_prev: unknown, formData: FormData) {
  return decide(formData, { approve: "renewal_approve", reject: "renewal_reject" }, "renewal");
}

export async function decideCash(_prev: unknown, formData: FormData) {
  return decide(formData, { approve: "cash_confirm", reject: "cash_reject" }, "cash");
}

// ── records ──────────────────────────────────────────────────────────────────

const PAGE_SIZE = 200;

export async function getQaliFleetRecords(filter: { type?: string | null; before?: number | null } = {}) {
  return withAuthorizedTenant(VIEW, async (tx) => {
    const setup = await fleetRepo.getFleetSetup(tx);
    const type = filter.type || null;
    const isEntryType = type != null && !type.includes("_");
    const rows = await fleetRepo.listRecentFleetEvents(tx, {
      limit: PAGE_SIZE + 1,
      before: filter.before ?? null,
      kind: type == null ? null : isEntryType ? "entry" : type,
      entryType: isEntryType ? type : null,
    });
    const more = rows.length > PAGE_SIZE;
    const page = rows.slice(0, PAGE_SIZE);
    const vehicles = Object.fromEntries((setup ? vehiclesOf(setup.data) : []).map((v) => [v.id, v]));
    return {
      rows: page.map((e) => {
        const d = describeEvent(e);
        const v = vehicles[d.vehicle];
        return {
          seq: e.seq,
          id: e.id,
          kind: e.kind,
          occurredAt: e.occurredAt,
          userName: e.userName,
          userRole: e.userRole,
          label: d.label,
          summary: d.summary,
          vehicle: v ? `${v.id} · ${v.reg}` : d.vehicle,
          data: (e.payload?.data as Json | undefined) ?? e.payload,
        };
      }),
      next: more ? page[page.length - 1].seq : null,
    };
  });
}

// ── phones and PINs ──────────────────────────────────────────────────────────

export async function getQaliFleetPhones() {
  return withAuthorizedTenant(MANAGE, async (tx) => {
    const [devices, pins, users, setup] = await Promise.all([
      authRepo.listDevices(tx),
      authRepo.listPins(tx),
      usersRepo.listCompanyUsers(tx),
      fleetRepo.getFleetSetup(tx),
    ]);
    const drivers = new Set((setup ? vehiclesOf(setup.data) : []).map((v) => v.driver).filter(Boolean));
    return {
      devices,
      pins,
      people: users
        .filter((u) => u.status !== "Inactive" && u.status !== "inactive")
        .map((u) => ({ id: String(u.id), name: String(u.name), isDriver: drivers.has(String(u.name)) })),
    };
  });
}

// ── fleet setup ──────────────────────────────────────────────────────────────

export async function getQaliFleetSetup() {
  return withAuthorizedTenant(MANAGE, async (tx) => {
    const { setup, work } = await boardOf(tx);
    const [users, pins] = await Promise.all([usersRepo.listCompanyUsers(tx), authRepo.listPins(tx)]);
    const data = setup?.data ?? null;
    const settings = ((data?.settings ?? {}) as Json) || {};
    const days = alertDays(data);
    const active = users.filter((u) => u.status !== "Inactive" && u.status !== "inactive");
    const byName = new Map(active.map((u) => [String(u.name).trim().toLowerCase(), u]));
    const withPin = new Set(pins.map((p) => p.userId));
    const documents = work.documents.map((d) => ({ ...d, state: documentState(d.expires, today(), days) }));
    return {
      setup: setup ? { version: setup.version, updatedAt: setup.updatedAt, updatedByName: setup.updatedByName } : null,
      vehicles: data ? vehiclesOf(data) : [],
      drivers: (data ? driversOf(structuredClone(data)) : []).map((d) => {
        const user = byName.get(d.name.trim().toLowerCase());
        const licence = documents.find((doc) => doc.owner === d.name && /licen[cs]e/i.test(doc.item));
        return {
          ...d,
          userId: user ? String(user.id) : null,
          email: user && !String(user.email).endsWith(PLACEHOLDER_DOMAIN) ? String(user.email) : "",
          hasPin: user ? withPin.has(String(user.id)) : false,
          licence: licence ? { expires: licence.expires, state: licence.state } : null,
        };
      }),
      documents,
      documentTypes: Array.isArray(settings.mandTypes) ? (settings.mandTypes as string[]) : [],
      settings: {
        currency: String(settings.currency ?? ""),
        docAlertDays: days,
        maxDriveHours: Number(settings.maxDriveHours ?? 8),
        breakAfterHours: Number(settings.breakAfterHours ?? 4),
        shiftHours: Number(settings.shiftHours ?? 8),
      },
      people: active
        .map((u) => ({ id: String(u.id), name: String(u.name) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
}

/** Edits the setup inside one transaction and bumps its version. */
async function changeSetup(
  change: (setup: Json) => string | null,
  audit: { action: string; summary: string },
) {
  return withAuthorizedTenant(MANAGE, async (tx, { user, companyId }) => {
    // A company that registers its fleet here starts from an empty setup.
    const current = await fleetRepo.getFleetSetup(tx);
    const data = current ? structuredClone(current.data) : emptySetup();
    const problem = change(data);
    if (problem) return { error: problem };
    const saved = await fleetRepo.putFleetSetup(tx, companyId, data, { id: user.id, name: user.name });
    await noteAudit({ action: audit.action, entityTable: "fleet_mobile_setup", entityId: companyId, summary: audit.summary }, tx);
    return { success: true as const, version: saved.version };
  });
}

function done(out: { error: string } | { success: true; version: number }, message: string) {
  if ("error" in out) return out;
  revalidatePath(ROOT, "layout");
  return { success: true, message: `${message} Phones load it at their next sync (version ${out.version}).` };
}

const driverSchema = z.object({
  vehicle: z.string().trim().min(1).max(100),
  driver: z.string().trim().max(200),
});

export async function saveVehicleDriver(_prev: unknown, formData: FormData) {
  const parsed = driverSchema.safeParse({ vehicle: s(formData.get("vehicle")), driver: s(formData.get("driver")) });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  const { vehicle, driver } = parsed.data;
  let moved: string | null = null;
  try {
    const out = await changeSetup(
      (data) => {
        const r = assignDriver(data, vehicle, driver);
        if ("error" in r) return r.error;
        moved = r.movedFrom;
        return null;
      },
      { action: "qalifleet_driver_set", summary: `${vehicle}: ${driver || "no driver"}` },
    );
    const what = driver
      ? `${driver} now drives ${vehicle}${moved ? ` (and no longer ${moved})` : ""}.`
      : `${vehicle} has no driver now.`;
    return done(out, what);
  } catch (error) {
    return { error: userMessage(error) };
  }
}

// ── vehicles ─────────────────────────────────────────────────────────────────

const optNum = z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().min(0).max(1_000_000).nullable());
const vehicleSchema = z.object({
  isNew: z.enum(["1", "0"]),
  kind: z.enum(["truck", "machine"]),
  id: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9-]{0,19}$/, "An ID is letters, digits and dashes, e.g. T-05 or EX-02."),
  reg: z.string().trim().toUpperCase().max(30).default(""),
  make: z.string().trim().max(80).default(""),
  model: z.string().trim().max(80).default(""),
  type: z.string().trim().max(60).default(""),
  year: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(1950).max(2100).nullable()),
  use: z.string().trim().max(80).default(""),
  capacity: optNum,
  serviceKm: optNum,
  owner: z.string().trim().max(80).default(""),
  status: z.string().trim().max(40).default("Active"),
  driver: z.string().trim().max(200).default(""),
});

/** Registers a truck or machine, or edits one. */
export async function saveVehicleRecord(_prev: unknown, formData: FormData) {
  const fields = ["isNew", "kind", "id", "reg", "make", "model", "type", "year", "use", "capacity", "serviceKm", "owner", "status", "driver"];
  const parsed = vehicleSchema.safeParse(Object.fromEntries(fields.map((k) => [k, s(formData.get(k))])));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  const v = parsed.data;
  if (v.kind === "truck" && !v.reg) return { error: "A truck needs its registration number." };
  if (v.kind === "machine" && !v.type) return { error: "Say what kind of machine it is, e.g. Excavator." };
  if (v.status === "Retired") return { error: "Use Retire to take a vehicle out of use." };
  const isNew = v.isNew === "1";
  try {
    const out = await changeSetup(
      (data) => {
        const input: VehicleInput = { ...v, year: v.year ?? null, capacity: v.capacity ?? null, serviceKm: v.serviceKm ?? null };
        const problem = saveVehicle(data, input, isNew);
        if (problem) return problem;
        if (isNew && v.driver) {
          const r = assignDriver(data, v.id, v.driver);
          if ("error" in r) return r.error;
        }
        return null;
      },
      { action: isNew ? "qalifleet_vehicle_registered" : "qalifleet_vehicle_edited", summary: `${v.id} ${v.reg}`.trim() },
    );
    return done(out, isNew ? `${v.id} registered.` : `${v.id} saved.`);
  } catch (error) {
    return { error: userMessage(error) };
  }
}

const retireSchema = z.object({
  id: z.string().trim().min(1).max(30),
  action: z.enum(["retire", "restore"]),
  reason: z.string().trim().max(300).default(""),
});

/** Takes a vehicle out of use (sold, written off) or brings it back. Its records stay. */
export async function retireVehicleRecord(_prev: unknown, formData: FormData) {
  const parsed = retireSchema.safeParse({ id: s(formData.get("id")), action: s(formData.get("action")), reason: s(formData.get("reason")) });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  const { id, action, reason } = parsed.data;
  if (action === "retire" && reason.length < 3) return { error: "Say why, e.g. Sold or Written off." };
  try {
    const out = await changeSetup(
      (data) => (action === "retire" ? retireVehicle(data, id, reason, today()) : restoreVehicle(data, id)),
      { action: action === "retire" ? "qalifleet_vehicle_retired" : "qalifleet_vehicle_restored", summary: `${id} ${reason}`.trim() },
    );
    return done(out, action === "retire" ? `${id} retired. Its records are kept.` : `${id} is back in use.`);
  } catch (error) {
    return { error: userMessage(error) };
  }
}

// ── drivers ──────────────────────────────────────────────────────────────────

/**
 * Drivers without an email still need one to be a QaliSuite user. This domain
 * cannot receive mail (RFC 2606), and the user has no password, so the login
 * only works on a phone with a PIN.
 */
const PLACEHOLDER_DOMAIN = "@drivers.qalifleet.invalid";

const registerSchema = z.object({
  who: z.enum(["new", "existing"]),
  userId: z.string().trim().max(100).default(""),
  name: z.string().trim().max(120).default(""),
  email: z.union([z.literal(""), z.string().trim().email("Check the email address.")]).default(""),
  phone: z.string().trim().max(30).default(""),
  licenceNo: z.string().trim().max(60).default(""),
  licenceExpires: z.union([z.literal(""), isoDateField()]).default(""),
  vehicle: z.string().trim().max(30).default(""),
  pin: z.union([z.literal(""), z.string().regex(/^\d{4,6}$/, "A PIN is 4 to 6 digits.")]).default(""),
});

function isoDateField() {
  return z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a full date.");
}

/**
 * Registers a driver or machine operator: a new QaliSuite person (an
 * Employee, with no web password) or someone already in the company. Puts
 * them on the phones' list, with their licence as a document, gives them a
 * vehicle and a PIN if asked.
 */
export async function registerDriver(_prev: unknown, formData: FormData) {
  const fields = ["who", "userId", "name", "email", "phone", "licenceNo", "licenceExpires", "vehicle", "pin"];
  const parsed = registerSchema.safeParse(Object.fromEntries(fields.map((k) => [k, s(formData.get(k))])));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  const d = parsed.data;
  if (d.who === "new" && d.name.length < 3) return { error: "Write the driver's full name." };
  if (d.who === "existing" && !d.userId) return { error: "Choose the person." };

  try {
    const out = await withAuthorizedTenant(MANAGE, async (tx, { user, companyId }) => {
      const users = await usersRepo.listCompanyUsers(tx);
      let personId: string;
      let personName: string;

      if (d.who === "existing") {
        const person = users.find((u) => String(u.id) === d.userId && u.status !== "inactive" && u.status !== "Inactive");
        if (!person) return { error: "That person is not in this company." };
        personId = String(person.id);
        personName = String(person.name);
      } else {
        // The phones know a driver by name, so two people cannot share one.
        const clash = users.find((u) => String(u.name).trim().toLowerCase() === d.name.toLowerCase());
        if (clash) return { error: `${clash.name} is already in QaliSuite. Choose "Someone already in QaliSuite" instead.` };
        if (d.email && (await emailExists(d.email))) {
          return { error: "That email already belongs to a QaliSuite user. Ask an admin to give them access to this company." };
        }
        const { getCompanySubscription } = await import("../platform");
        const company = await getCompanySubscription(companyId);
        const max = Number(company?.subscription?.maxUsers ?? 0);
        const seats = await countCompanyUsers(companyId);
        if (max > 0 && seats >= max) {
          return { error: `This plan allows ${max} users and ${seats} are in use. Upgrade to add more drivers.` };
        }
        personId = randomUUID();
        personName = d.name;
        await createUserFromInvite({
          id: personId,
          name: personName,
          email: d.email || `driver-${personId.slice(0, 8)}${PLACEHOLDER_DOMAIN}`,
          role: "Employee",
          companyId,
          passwordHash: null,
          authProvider: "credentials",
          invitedById: user.id,
          invitedByName: user.name,
        });
      }

      const current = await fleetRepo.getFleetSetup(tx);
      const data = current ? structuredClone(current.data) : emptySetup();
      const problem = addDriver(
        data,
        { name: personName, userId: personId, phone: d.phone, licenceNo: d.licenceNo, licenceExpires: d.licenceExpires || null },
        `M-D-${randomUUID().slice(0, 8)}`,
      );
      if (problem) return { error: problem };
      if (d.vehicle) {
        const r = assignDriver(data, d.vehicle, personName);
        if ("error" in r) return { error: r.error };
      }
      const saved = await fleetRepo.putFleetSetup(tx, companyId, data, { id: user.id, name: user.name });
      if (d.pin) {
        await authRepo.setPin(tx, { companyId, userId: personId, pin: d.pin, actor: { id: user.id ?? null, name: user.name || "Unknown User" } });
      }
      await noteAudit(
        { action: "qalifleet_driver_registered", entityTable: "users", entityId: personId, summary: `${personName}${d.vehicle ? ` on ${d.vehicle}` : ""}` },
        tx,
      );
      return { success: true as const, version: saved.version, name: personName };
    });
    if ("error" in out) return out;
    revalidatePath(ROOT, "layout");
    const parts = [`${out.name} is registered as a driver`];
    if (d.vehicle) parts.push(`on ${d.vehicle}`);
    const tail = d.pin ? " Their PIN is set: tell them in person." : " Give them a PIN on Phones & PINs to sign in on a company phone.";
    return { success: true, message: `${parts.join(" ")}.${tail} Phones load it at their next sync (version ${out.version}).` };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

/** Takes someone off the fleet. Their QaliSuite account and their records stay; their PIN goes. */
export async function removeFleetDriver(_prev: unknown, formData: FormData) {
  const name = s(formData.get("name")).trim();
  if (!name) return { error: "Choose the driver." };
  try {
    const out = await withAuthorizedTenant(MANAGE, async (tx, { user, companyId }) => {
      const current = await fleetRepo.getFleetSetup(tx);
      if (!current) return { error: "There is no fleet setup yet." };
      const data = structuredClone(current.data);
      const problem = removeDriver(data, name);
      if (problem) return { error: problem };
      const saved = await fleetRepo.putFleetSetup(tx, companyId, data, { id: user.id, name: user.name });
      const person = (await usersRepo.listCompanyUsers(tx)).find((u) => String(u.name).trim().toLowerCase() === name.toLowerCase());
      if (person) await authRepo.clearPin(tx, String(person.id));
      await noteAudit({ action: "qalifleet_driver_removed", entityTable: "fleet_mobile_setup", entityId: companyId, summary: name }, tx);
      return { success: true as const, version: saved.version };
    });
    return done(out, `${name} is no longer a driver. Their records are kept.`);
  } catch (error) {
    return { error: userMessage(error) };
  }
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a full date.");
const documentSchema = z.object({
  id: z.string().trim().max(200).default(""),
  owner: z.string().trim().min(1, "Choose the vehicle or driver.").max(200),
  item: z.string().trim().min(1, "Say which document.").max(200),
  ref: z.string().trim().max(200).default(""),
  expires: isoDate,
  notes: z.string().trim().max(500).default(""),
});

export async function saveDocument(_prev: unknown, formData: FormData) {
  const parsed = documentSchema.safeParse({
    id: s(formData.get("id")),
    owner: s(formData.get("owner")),
    item: s(formData.get("item")),
    ref: s(formData.get("ref")),
    expires: s(formData.get("expires")),
    notes: s(formData.get("notes")),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  const d = parsed.data;
  try {
    const out = await changeSetup(
      (data) => {
        const docs = ((data.mandatories ??= []) as Json[]);
        const owners = [...vehiclesOf(data).map((v) => v.id), ...driversOf(structuredClone(data)).map((x) => x.name)];
        if (!owners.includes(d.owner)) return "Choose a vehicle or driver in the setup.";
        if (d.id) {
          const doc = docs.find((m) => m.id === d.id);
          if (!doc) {
            return "This document was added by an approved renewal, so it lives in the phones' records. Add a new document instead, or approve the next renewal.";
          }
          Object.assign(doc, { owner: d.owner, item: d.item, ref: d.ref, expires: d.expires, notes: d.notes });
        } else {
          docs.push({
            id: `M-${d.owner}-${randomUUID().slice(0, 8)}`,
            owner: d.owner,
            item: d.item,
            ref: d.ref,
            expires: d.expires,
            dueKm: null,
            notes: d.notes,
          });
        }
        return null;
      },
      { action: "qalifleet_document_saved", summary: `${d.owner} ${d.item} to ${d.expires}` },
    );
    return done(out, `${d.item} for ${d.owner} saved.`);
  } catch (error) {
    return { error: userMessage(error) };
  }
}

const settingsSchema = z.object({
  currency: z.string().trim().min(1).max(10),
  docAlertDays: z.coerce.number().int().min(0).max(365),
  maxDriveHours: z.coerce.number().min(1).max(24),
  breakAfterHours: z.coerce.number().min(0.5).max(24),
  shiftHours: z.coerce.number().min(1).max(24),
});

export async function saveFleetSettings(_prev: unknown, formData: FormData) {
  const parsed = settingsSchema.safeParse(Object.fromEntries(["currency", "docAlertDays", "maxDriveHours", "breakAfterHours", "shiftHours"].map((k) => [k, s(formData.get(k))])));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  if (parsed.data.breakAfterHours > parsed.data.maxDriveHours) {
    return { error: "The break has to come before the driving limit." };
  }
  try {
    const out = await changeSetup(
      (data) => {
        data.settings = { ...((data.settings ?? {}) as Json), ...parsed.data };
        return null;
      },
      { action: "qalifleet_settings_saved", summary: JSON.stringify(parsed.data) },
    );
    return done(out, "Settings saved.");
  } catch (error) {
    return { error: userMessage(error) };
  }
}

const SECRET_KEYS = ["driverPins", "officePassword", "officeUsers"];

/**
 * Loads a whole setup from a QaliFleet JSON file (the prototype's export, or
 * a file from "Download the setup"). PINs and passwords in it are dropped:
 * phones sign in through QaliSuite.
 */
export async function importFleetSetup(_prev: unknown, formData: FormData) {
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Choose the setup file." };
  if (file.size > 10 * 1024 * 1024) return { error: "The file is larger than 10 MB." };
  let data: Json;
  try {
    const parsed = JSON.parse(await file.text());
    data = (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "S" in parsed ? parsed.S : parsed) as Json;
  } catch {
    return { error: "That file is not a QaliFleet setup (it is not JSON)." };
  }
  if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.trucks) || !Array.isArray(data.equipment)) {
    return { error: "That file is not a QaliFleet setup: it has no trucks and machines." };
  }
  for (const k of SECRET_KEYS) delete data[k];
  try {
    const out = await withAuthorizedTenant(MANAGE, async (tx, { user, companyId }) => {
      const saved = await fleetRepo.putFleetSetup(tx, companyId, data, { id: user.id, name: user.name });
      await noteAudit(
        { action: "qalifleet_setup_loaded", entityTable: "fleet_mobile_setup", entityId: companyId, summary: file.name },
        tx,
      );
      return { success: true as const, version: saved.version };
    });
    return done(out, `${(data.trucks as unknown[]).length} trucks and ${(data.equipment as unknown[]).length} machines loaded.`);
  } catch (error) {
    return { error: userMessage(error) };
  }
}

/** The setup as a file, to keep or edit and load again. */
export async function exportFleetSetup() {
  return withAuthorizedTenant(MANAGE, async (tx) => {
    const setup = await fleetRepo.getFleetSetup(tx);
    return setup ? JSON.stringify(setup.data, null, 2) : null;
  });
}
