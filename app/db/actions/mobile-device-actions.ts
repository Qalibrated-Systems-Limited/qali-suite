"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { withAuthorizedTenant } from "../tenant";
import { userMessage } from "../errors";
import { noteAudit } from "../audit";
import { QALIFLEET_MANAGE_ROLES } from "@/lib/mobile/fleet";
import * as repo from "../repositories/mobileAuth";

/**
 * Web management for the QaliFleet mobile app: register shared phones, revoke
 * phones, set and clear drivers' PINs. Used by the QaliFleet module
 * (/dashboard/qalifleet/phones); the same people who keep the fleet setup.
 *
 * The phone side is app/api/mobile/v1; the rules are in
 * app/db/repositories/mobileAuth.ts.
 */

const WRITE = QALIFLEET_MANAGE_ROLES as unknown as string[];
const PAGE = "/dashboard/qalifleet/phones";

function actorFrom(user: { id?: string | null; name?: string | null }) {
  return { id: user?.id ?? null, name: user?.name || "Unknown User" };
}
const s = (v: FormDataEntryValue | null) => (typeof v === "string" ? v : "");

export async function listMobileDevices() {
  return withAuthorizedTenant(WRITE, async (tx) => ({
    devices: await repo.listDevices(tx),
    pins: await repo.listPins(tx),
  }));
}

const deviceSchema = z.object({
  label: z.string().trim().min(1, "Name the phone, e.g. the truck it stays in.").max(120),
});

/**
 * Registers a shared phone. The enrolment code in the result is shown ONCE:
 * the screen must display it (and its QR code) and not store it.
 */
export async function registerSharedDevice(_prev: unknown, formData: FormData) {
  const parsed = deviceSchema.safeParse({ label: s(formData.get("label")) });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  try {
    const out = await withAuthorizedTenant(WRITE, async (tx, { user, companyId }) => {
      const created = await repo.createSharedDevice(tx, { companyId, label: parsed.data.label, actor: actorFrom(user) });
      await noteAudit(
        { action: "mobile_device_registered", entityTable: "mobile_devices", entityId: created.device.id, summary: created.device.label },
        tx,
      );
      return created;
    });
    revalidatePath(PAGE);
    return {
      success: true,
      message: `${out.device.label} registered. Enter the code on the phone within 24 hours.`,
      deviceId: out.device.id,
      enrolmentCode: out.enrolmentCode,
      expiresAt: out.device.enrolmentExpiresAt,
    };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

export async function reissueEnrolmentCode(deviceId: string) {
  try {
    const out = await withAuthorizedTenant(WRITE, (tx) => repo.reissueEnrolmentCode(tx, { deviceId }));
    if (!out) return { error: "Only a phone that has not been set up yet can get a new code." };
    revalidatePath(PAGE);
    return { success: true, enrolmentCode: out.enrolmentCode, expiresAt: out.device.enrolmentExpiresAt };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

const revokeSchema = z.object({
  deviceId: z.string().uuid(),
  reason: z.string().trim().min(3, "Say why the phone is being removed.").max(300),
});

export async function revokeMobileDevice(_prev: unknown, formData: FormData) {
  const parsed = revokeSchema.safeParse({ deviceId: s(formData.get("deviceId")), reason: s(formData.get("reason")) });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  try {
    const ok = await withAuthorizedTenant(WRITE, async (tx, { user }) => {
      const done = await repo.revokeDevice(tx, { ...parsed.data, actor: actorFrom(user) });
      if (done) {
        await noteAudit(
          { action: "mobile_device_revoked", entityTable: "mobile_devices", entityId: parsed.data.deviceId, summary: parsed.data.reason },
          tx,
        );
      }
      return done;
    });
    if (!ok) return { error: "That phone was already removed." };
    revalidatePath(PAGE);
    return { success: true, message: "Phone removed. Anyone signed in on it is signed out." };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

const pinSchema = z.object({
  userId: z.string().min(1),
  pin: z.string().regex(/^\d{4,6}$/, "A PIN is 4 to 6 digits."),
});

/** Sets or resets a driver's PIN. Their current PIN sessions end. */
export async function setDriverPin(_prev: unknown, formData: FormData) {
  const parsed = pinSchema.safeParse({ userId: s(formData.get("userId")), pin: s(formData.get("pin")) });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message || "Check the form" };
  try {
    await withAuthorizedTenant(WRITE, async (tx, { user, companyId }) => {
      await repo.setPin(tx, { companyId, ...parsed.data, actor: actorFrom(user) });
      // The PIN itself is never written to the audit trail.
      await noteAudit({ action: "mobile_pin_set", entityTable: "users", entityId: parsed.data.userId, summary: "Driver PIN set" }, tx);
    });
    revalidatePath(PAGE);
    return { success: true, message: "PIN saved. Tell the driver in person." };
  } catch (error) {
    return { error: userMessage(error) };
  }
}

export async function clearDriverPin(userId: string) {
  try {
    const removed = await withAuthorizedTenant(WRITE, async (tx) => {
      const done = await repo.clearPin(tx, userId);
      if (done) await noteAudit({ action: "mobile_pin_cleared", entityTable: "users", entityId: userId, summary: "Driver PIN removed" }, tx);
      return done;
    });
    revalidatePath(PAGE);
    return removed ? { success: true, message: "PIN removed." } : { error: "That person had no PIN." };
  } catch (error) {
    return { error: userMessage(error) };
  }
}
