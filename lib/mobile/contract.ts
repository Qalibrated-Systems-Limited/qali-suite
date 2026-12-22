import { z } from "zod";

/**
 * THE MOBILE API CONTRACT, version 1: request and response shapes for
 * /api/mobile/v1, shared by the route handlers and by
 * scripts/generate-mobile-openapi.mjs, which writes openapi/mobile-v1.json for
 * the Flutter app (qali-fleet) to generate its client from.
 *
 * Changing a response field here changes what installed phones receive, and
 * phones update slowly. Add fields freely; renaming or removing one needs
 * /api/mobile/v2.
 *
 * Every response uses the /api/v1 envelope (lib/integrations/utils/envelope):
 *   { success: true,  data, meta }  or  { success: false, error: { code, message }, meta }
 */

const deviceInfo = {
  platform: z.enum(["android", "ios"]).describe("The phone's operating system."),
  model: z.string().trim().max(120).default("").describe("e.g. \"Samsung A15\"."),
  appVersion: z.string().trim().max(40).default("").describe("The QaliFleet app version, e.g. \"1.0.0+12\"."),
};

export const EnrolRequest = z
  .object({
    code: z.string().min(10).max(20).describe("The enrolment code shown on the web, with or without the dash."),
    ...deviceInfo,
  })
  .describe("Register a shared phone with the code an office user created on the web.");

export const PasswordSignInRequest = z
  .object({
    email: z.string().email(),
    password: z.string().min(6).max(200),
    companyId: z
      .string()
      .uuid()
      .optional()
      .describe("The company to sign in to. Defaults to the person's home company."),
    deviceSecret: z
      .string()
      .max(200)
      .optional()
      .describe("The secret this phone received at its last password sign-in, so the same device record is reused."),
    ...deviceInfo,
  })
  .describe("An office user or manager signs in on their own phone.");

export const PinSignInRequest = z
  .object({
    userId: z.string().min(1).max(100).describe("From GET /auth/drivers."),
    pin: z.string().regex(/^\d{4,6}$/, "A PIN is 4 to 6 digits."),
    appVersion: z.string().trim().max(40).default(""),
  })
  .describe("A driver signs in on a shared phone. Send the device secret in the X-Device-Secret header.");

export const RefreshRequest = z.object({
  refreshToken: z.string().min(10).max(200),
});

const Company = z.object({ id: z.string().uuid(), name: z.string() });
const User = z.object({ id: z.string(), name: z.string(), role: z.string() });

export const EnrolResponse = z.object({
  device: z.object({ id: z.string().uuid(), label: z.string(), kind: z.literal("shared") }),
  deviceSecret: z.string().describe("Store in secure storage. It is shown once and cannot be recovered."),
  company: Company,
});

export const DriversResponse = z.object({
  device: z.object({ id: z.string().uuid(), label: z.string() }),
  company: Company,
  drivers: z.array(z.object({ id: z.string(), name: z.string() })),
});

export const TokenResponse = z.object({
  accessToken: z.string().describe("Send as \"Authorization: Bearer <token>\"."),
  accessTokenExpiresAt: z.string().datetime(),
  refreshToken: z.string().describe("Works once. Replace the stored one with each new value."),
  refreshTokenExpiresAt: z.string().datetime(),
  user: User,
  company: Company,
  device: z.object({ id: z.string().uuid() }),
  deviceSecret: z
    .string()
    .nullable()
    .describe("Only after a password sign-in that registered this phone; null otherwise."),
});

export const MeResponse = z.object({
  user: User,
  company: Company,
  device: z.object({ id: z.string().uuid() }),
  session: z.object({ method: z.enum(["password", "pin"]), expiresAt: z.string().datetime() }),
});

export const SignOutResponse = z.object({ signedOut: z.literal(true) });

// ── fleet records (migration 20261222T121500_phones_keep_the_fleet_records) ──

export const FLEET_EVENT_KINDS = [
  "entry",
  "drive_start",
  "drive_stop",
  "renewal_approve",
  "renewal_reject",
  "cash_confirm",
  "cash_reject",
] as const;
export type FleetEventKind = (typeof FLEET_EVENT_KINDS)[number];

/** Entries a driver or operator makes, as in the prototype's driverSave. */
export const FLEET_ENTRY_TYPES = [
  "trip",
  "fuel",
  "expense",
  "problem",
  "check",
  "cash",
  "renewal",
  "booking",
  "project",
] as const;

export const FleetEvent = z
  .object({
    id: z.string().uuid().describe("Made by the phone, so a resend is harmless."),
    kind: z.enum(FLEET_EVENT_KINDS),
    occurredAt: z.string().datetime({ offset: true }).describe("When it was done on the phone."),
    payload: z
      .record(z.string(), z.unknown())
      .describe(
        "entry: { type, vehicle, data } as the app's driverSave; drive_start, drive_stop: {}; " +
          "renewal_approve, cash_confirm: { id }; renewal_reject, cash_reject: { id, reason }.",
      ),
  })
  .describe("One thing done on a phone.");
export type FleetEventInput = z.infer<typeof FleetEvent>;

export const FleetEventsRequest = z
  .object({ events: z.array(FleetEvent).min(1).max(100) })
  .describe("Events recorded on the phone since it last sent, oldest first.");

export const FleetEventsResponse = z.object({
  accepted: z.array(z.string().uuid()).describe("Stored now or before. The phone can forget them."),
  refused: z
    .array(z.object({ id: z.string().uuid(), reason: z.string() }))
    .describe("Not stored, with the reason to show. The phone drops them."),
});

export const FleetSyncResponse = z.object({
  setup: z
    .object({
      version: z.number().int().positive(),
      data: z
        .record(z.string(), z.unknown())
        .nullable()
        .describe("The vehicles, drivers, documents and settings; null when the phone already has this version."),
    })
    .nullable()
    .describe("Null when the company's fleet is not set up yet."),
  events: z.array(
    FleetEvent.extend({
      seq: z.number().int().positive().describe("The server's order. Replay in this order."),
      userId: z.string().nullable(),
      userName: z.string().describe("Who did it, from their session."),
      userRole: z.string(),
    }),
  ),
  last: z.number().int().nonnegative().describe("Send as `after` next time."),
  more: z.boolean().describe("More events are waiting: ask again straight away."),
  me: z.object({
    id: z.string(),
    name: z.string(),
    role: z.string(),
    approveRenewals: z.boolean(),
    confirmCash: z.boolean(),
  }),
});

/**
 * Error codes the mobile endpoints return. The app should branch on these, not
 * on messages, which are for people and may change.
 */
export const MOBILE_ERROR_CODES = {
  VALIDATION_ERROR: "The request body or headers are not valid.",
  RATE_LIMITED: "Too many attempts. Wait and try again.",
  INVALID_CODE: "The enrolment code is wrong, used or expired.",
  INVALID_DEVICE: "This phone is not registered, or it was revoked.",
  PIN_NOT_ALLOWED: "PIN sign-in only works on a shared phone.",
  INVALID_CREDENTIALS: "The email and password, or the driver and PIN, do not match.",
  PIN_LOCKED: "Too many wrong PINs. The PIN is locked for a while.",
  NO_COMPANY: "The person has no active access to the requested company.",
  COMPANY_INACTIVE: "The company is not active.",
  UNAUTHENTICATED: "No access token, or it is not valid.",
  TOKEN_EXPIRED: "The access token expired. Refresh it.",
  SESSION_ENDED: "The session ended. Sign in again. error.reason says why.",
  FORBIDDEN: "The person's role cannot do this.",
  INTERNAL_ERROR: "Something went wrong on the server.",
} as const;

export type MobileErrorCode = keyof typeof MOBILE_ERROR_CODES;

export type EnrolInput = z.infer<typeof EnrolRequest>;
export type PasswordSignInInput = z.infer<typeof PasswordSignInRequest>;
export type PinSignInInput = z.infer<typeof PinSignInRequest>;
export type TokenPayload = z.infer<typeof TokenResponse>;
