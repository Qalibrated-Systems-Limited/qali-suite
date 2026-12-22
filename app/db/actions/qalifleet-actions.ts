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
      vehicles: vehicles.length,
      drivers: vehicles.filter((v) => v.driver).length,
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
    const users = await usersRepo.listCompanyUsers(tx);
    const data = setup?.data ?? null;
    const settings = ((data?.settings ?? {}) as Json) || {};
    const days = alertDays(data);
    return {
      setup: setup ? { version: setup.version, updatedAt: setup.updatedAt, updatedByName: setup.updatedByName } : null,
      vehicles: data ? vehiclesOf(data) : [],
      documents: work.documents.map((d) => ({ ...d, state: documentState(d.expires, today(), days) })),
      documentTypes: Array.isArray(settings.mandTypes) ? (settings.mandTypes as string[]) : [],
      settings: {
        currency: String(settings.currency ?? ""),
        docAlertDays: days,
        maxDriveHours: Number(settings.maxDriveHours ?? 8),
        breakAfterHours: Number(settings.breakAfterHours ?? 4),
        shiftHours: Number(settings.shiftHours ?? 8),
      },
      people: users
        .filter((u) => u.status !== "Inactive" && u.status !== "inactive")
        .map((u) => String(u.name))
        .sort((a, b) => a.localeCompare(b)),
    };
  });
}

/** Edits the setup inside one transaction and bumps its version. */
async function changeSetup(
  change: (setup: Json) => string | null,
  audit: { action: string; summary: string },
) {
  return withAuthorizedTenant(MANAGE, async (tx, { user, companyId }) => {
    const current = await fleetRepo.getFleetSetup(tx);
    if (!current) return { error: "Load a fleet setup first." };
    const data = structuredClone(current.data);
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
  try {
    const out = await changeSetup(
      (data) => {
        const trucks = (data.trucks ?? []) as Json[];
        const machines = (data.equipment ?? []) as Json[];
        const truck = trucks.find((t) => t.id === vehicle);
        const machine = machines.find((m) => m.id === vehicle);
        if (!truck && !machine) return "That vehicle is not in the setup.";
        if (truck) {
          truck.driver = driver;
          // The phones list drivers from here as well as from the trucks.
          const named = new Set(trucks.map((t) => String(t.driver ?? "")).filter(Boolean));
          data.drivers = [...named];
        } else if (machine) {
          machine.operator = driver;
        }
        return null;
      },
      { action: "qalifleet_driver_set", summary: `${vehicle}: ${driver || "no driver"}` },
    );
    return done(out, driver ? `${driver} now drives ${vehicle}.` : `${vehicle} has no driver now.`);
  } catch (error) {
    return { error: userMessage(error) };
  }
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a full date.");
const documentSchema = z.object({
  id: z.string().trim().max(200).default(""),
  owner: z.string().trim().min(1, "Choose the vehicle.").max(100),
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
        if (!vehiclesOf(data).some((v) => v.id === d.owner)) return "That vehicle is not in the setup.";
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
