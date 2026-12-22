import { z } from "zod";
import { roleAllowed } from "@/lib/permissions";
import {
  FLEET_ENTRY_TYPES,
  type FleetEventInput,
  type FleetEventKind,
} from "./contract";

export { FLEET_EVENT_KINDS, FLEET_ENTRY_TYPES, FleetEventsRequest as fleetEventsBody } from "./contract";
export type { FleetEventInput } from "./contract";

/**
 * What a QaliFleet phone may record, and who may record it. Migration
 * 20261222T121500_phones_keep_the_fleet_records.
 *
 * A phone sends events; the server stores them in order and every phone
 * replays them. The server does not re-run the app's fleet rules (those live
 * in the app, as in the prototype): it checks the shape, that an office
 * decision comes from someone allowed to make it, and stamps who and when.
 */

/** Who approves document renewals (the prototype's Fleet manager and MD). */
export const FLEET_APPROVER_ROLES = [
  "Admin",
  "Manager",
  "Managing Director",
  "Operations Manager",
  "Fleet Manager",
] as const;

/** Who confirms the cash drivers declare (the prototype's Fleet manager and Accountant). */
export const FLEET_CASH_ROLES = [
  "Admin",
  "Accountant",
  "Finance Manager",
  "CFO",
  "Operations Manager",
  "Fleet Manager",
] as const;

/**
 * Who runs QaliFleet in QaliSuite: registers phones, sets PINs and keeps the
 * fleet setup. The fleet module's own roles plus the fleet and operations
 * managers.
 */
export const QALIFLEET_MANAGE_ROLES = [
  "Admin",
  "Manager",
  "Store Manager",
  "Procurement Officer",
  "Operations Manager",
  "Fleet Manager",
] as const;

/** Who opens the QaliFleet module at all: managers, approvers and cash confirmers. */
export const QALIFLEET_VIEW_ROLES = [
  ...new Set([...QALIFLEET_MANAGE_ROLES, ...FLEET_APPROVER_ROLES, ...FLEET_CASH_ROLES]),
] as readonly string[];

const allowed = (role: string, list: readonly string[]) => roleAllowed(role, [...list]);
export const canManageQaliFleet = (role: string) => allowed(role, QALIFLEET_MANAGE_ROLES);
export const canSeeQaliFleet = (role: string) => allowed(role, QALIFLEET_VIEW_ROLES);
export const canApproveRenewals = (role: string) => allowed(role, FLEET_APPROVER_ROLES);
export const canConfirmCash = (role: string) => allowed(role, FLEET_CASH_ROLES);

/** The rights the app shows, from the server's own lists. */
export const fleetRights = (role: string) => ({
  approveRenewals: canApproveRenewals(role),
  confirmCash: canConfirmCash(role),
});

const shortText = z.string().trim().min(1).max(200);
const json = z.record(z.string(), z.unknown());

const payloads = {
  entry: z.object({ type: z.enum(FLEET_ENTRY_TYPES), vehicle: z.string().max(100), data: json }),
  drive_start: z.object({}).passthrough(),
  drive_stop: z.object({}).passthrough(),
  renewal_approve: z.object({ id: shortText }),
  renewal_reject: z.object({ id: shortText, reason: z.string().max(500) }),
  cash_confirm: z.object({ id: shortText }),
  cash_reject: z.object({ id: shortText, reason: z.string().max(500) }),
} satisfies Record<FleetEventKind, z.ZodTypeAny>;

/** A whole entry is at most this big (photos stay on the phone for now). */
export const MAX_EVENT_BYTES = 64 * 1024;

/**
 * Why this person may not record this event, or null if they may. Checked per
 * event, so one bad event does not hold up the rest.
 */
export function refuseFleetEvent(e: FleetEventInput, role: string, now: Date): string | null {
  const parsed = payloads[e.kind].safeParse(e.payload);
  if (!parsed.success) return "The event is not in the expected shape.";
  if (JSON.stringify(e.payload).length > MAX_EVENT_BYTES) return "The event is too large.";
  const at = new Date(e.occurredAt).getTime();
  // Phones work offline for days; a clock far in the future is wrong, though.
  if (at > now.getTime() + 10 * 60 * 1000) return "The event is dated in the future. Check the phone's clock.";
  if ((e.kind === "renewal_approve" || e.kind === "renewal_reject") && !canApproveRenewals(role)) {
    return "Your role cannot approve document renewals.";
  }
  if ((e.kind === "cash_confirm" || e.kind === "cash_reject") && !canConfirmCash(role)) {
    return "Your role cannot confirm payments.";
  }
  return null;
}
