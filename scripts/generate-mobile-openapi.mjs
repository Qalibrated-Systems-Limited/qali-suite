#!/usr/bin/env node
/**
 * Writes openapi/mobile-v1.json from lib/mobile/contract.ts.
 *
 * The QaliFleet Flutter app (repository qali-fleet) generates its API client
 * from this file, pinned to a qali-suite release. So the file is COMMITTED,
 * and CI can fail if it is stale:
 *
 *   npm run mobile:openapi           write it
 *   npm run mobile:openapi -- --check  exit 1 if the committed file differs
 *
 * The schemas come from zod (z.toJSONSchema), so the spec cannot drift from
 * what the route handlers actually validate. The paths are listed here by
 * hand: there are few, and each one's description belongs next to it.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import * as c from "../lib/mobile/contract.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "openapi/mobile-v1.json");

const schema = (s) => z.toJSONSchema(s, { target: "openapi-3.0", io: "input" });
const outSchema = (s) => z.toJSONSchema(s, { target: "openapi-3.0", io: "output" });

const components = {
  EnrolRequest: schema(c.EnrolRequest),
  PasswordSignInRequest: schema(c.PasswordSignInRequest),
  PinSignInRequest: schema(c.PinSignInRequest),
  RefreshRequest: schema(c.RefreshRequest),
  EnrolResponse: outSchema(c.EnrolResponse),
  DriversResponse: outSchema(c.DriversResponse),
  TokenResponse: outSchema(c.TokenResponse),
  MeResponse: outSchema(c.MeResponse),
  SignOutResponse: outSchema(c.SignOutResponse),
  FleetEventsRequest: schema(c.FleetEventsRequest),
  FleetEventsResponse: outSchema(c.FleetEventsResponse),
  FleetSyncResponse: outSchema(c.FleetSyncResponse),
  Meta: {
    type: "object",
    properties: { requestId: { type: "string" }, timestamp: { type: "string", format: "date-time" } },
    required: ["requestId", "timestamp"],
  },
  Error: {
    type: "object",
    properties: {
      success: { type: "boolean", enum: [false] },
      error: {
        type: "object",
        properties: {
          code: {
            type: "string",
            enum: Object.keys(c.MOBILE_ERROR_CODES),
            description: Object.entries(c.MOBILE_ERROR_CODES)
              .map(([k, v]) => `${k}: ${v}`)
              .join("\n"),
          },
          message: { type: "string", description: "For people. Branch on `code`, not on this." },
          reason: {
            type: "string",
            description: "With SESSION_ENDED: not_found, revoked, expired, device_revoked, user_inactive, no_access, credentials_changed or reused.",
          },
          attemptsLeft: { type: "integer", description: "With INVALID_CREDENTIALS after a wrong PIN." },
          lockedUntil: { type: "string", format: "date-time", description: "With PIN_LOCKED." },
          retryAfterSeconds: { type: "integer", description: "With RATE_LIMITED." },
          fields: {
            type: "array",
            items: { type: "object", properties: { path: { type: "string" }, message: { type: "string" } } },
            description: "With VALIDATION_ERROR.",
          },
        },
        required: ["code", "message"],
      },
      meta: { $ref: "#/components/schemas/Meta" },
    },
    required: ["success", "error", "meta"],
  },
};

/** The success envelope around a data schema. */
const ok = (name, description) => ({
  description,
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: {
          success: { type: "boolean", enum: [true] },
          data: { $ref: `#/components/schemas/${name}` },
          meta: { $ref: "#/components/schemas/Meta" },
        },
        required: ["success", "data", "meta"],
      },
    },
  },
});
const errors = (...statuses) =>
  Object.fromEntries(
    statuses.map((s) => [
      String(s),
      { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
    ]),
  );
const body = (name) => ({
  required: true,
  content: { "application/json": { schema: { $ref: `#/components/schemas/${name}` } } },
});
/** No bearer token: these are how a phone gets one. */
const publicOp = { security: [] };

const spec = {
  openapi: "3.0.3",
  info: {
    title: "QaliFleet mobile API",
    version: "1.0.0",
    description:
      "The API the QaliFleet app uses. Served by qali-suite under /api/mobile/v1. " +
      "Every response is the envelope { success, data, meta } or { success: false, error, meta }. " +
      "Access tokens last 15 minutes; refresh tokens work once and must be replaced with each new value.",
  },
  servers: [{ url: "/api/mobile/v1" }],
  tags: [
    { name: "auth", description: "Registering a phone, signing in and refreshing tokens." },
    { name: "session", description: "Calls made with an access token." },
  ],
  paths: {
    "/auth/enrol": {
      post: {
        tags: ["auth"],
        operationId: "enrolDevice",
        ...publicOp,
        summary: "Register a shared phone with an enrolment code",
        requestBody: body("EnrolRequest"),
        responses: { 201: ok("EnrolResponse", "The phone is registered."), ...errors(400, 403, 429) },
      },
    },
    "/auth/drivers": {
      get: {
        tags: ["auth"],
        operationId: "listDrivers",
        summary: "Who may sign in with a PIN on this shared phone",
        security: [{ deviceSecret: [] }],
        responses: { 200: ok("DriversResponse", "Active members with a PIN."), ...errors(401, 403, 429) },
      },
    },
    "/auth/pin": {
      post: {
        tags: ["auth"],
        operationId: "signInWithPin",
        summary: "A driver signs in on a shared phone",
        security: [{ deviceSecret: [] }],
        requestBody: body("PinSignInRequest"),
        responses: { 200: ok("TokenResponse", "Signed in."), ...errors(400, 401, 403, 423, 429) },
      },
    },
    "/auth/password": {
      post: {
        tags: ["auth"],
        operationId: "signInWithPassword",
        ...publicOp,
        summary: "An office user signs in on their own phone",
        requestBody: body("PasswordSignInRequest"),
        responses: { 200: ok("TokenResponse", "Signed in."), ...errors(400, 401, 403, 429) },
      },
    },
    "/auth/refresh": {
      post: {
        tags: ["auth"],
        operationId: "refreshSession",
        ...publicOp,
        summary: "Exchange a refresh token for new tokens",
        requestBody: body("RefreshRequest"),
        responses: { 200: ok("TokenResponse", "New tokens."), ...errors(400, 401, 403, 429) },
      },
    },
    "/auth/sign-out": {
      post: {
        tags: ["session"],
        operationId: "signOut",
        summary: "End this session",
        security: [{ bearer: [] }],
        responses: { 200: ok("SignOutResponse", "Signed out."), ...errors(401) },
      },
    },
    "/me": {
      get: {
        tags: ["session"],
        operationId: "getMe",
        summary: "Who is signed in, for which company, on which phone",
        security: [{ bearer: [] }],
        responses: { 200: ok("MeResponse", "The current session."), ...errors(401) },
      },
    },
    "/fleet/sync": {
      get: {
        tags: ["fleet"],
        operationId: "syncFleet",
        summary: "The company's fleet setup and the events after `after`, oldest first",
        security: [{ bearer: [] }],
        parameters: [
          { name: "after", in: "query", schema: { type: "integer", minimum: 0, default: 0 }, description: "The `last` from the previous sync." },
          { name: "setup", in: "query", schema: { type: "integer", minimum: 0, default: 0 }, description: "The setup version the phone has." },
        ],
        responses: { 200: ok("FleetSyncResponse", "Up to 500 events."), ...errors(401) },
      },
    },
    "/fleet/events": {
      post: {
        tags: ["fleet"],
        operationId: "sendFleetEvents",
        summary: "Store what was done on the phone",
        security: [{ bearer: [] }],
        requestBody: body("FleetEventsRequest"),
        responses: { 200: ok("FleetEventsResponse", "Each event accepted or refused."), ...errors(400, 401) },
      },
    },
  },
  components: {
    schemas: components,
    securitySchemes: {
      bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      deviceSecret: {
        type: "apiKey",
        in: "header",
        name: "X-Device-Secret",
        description: "The secret a shared phone received when it was enrolled.",
      },
    },
  },
};

const json = JSON.stringify(spec, null, 2) + "\n";

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(OUT, "utf8");
  } catch {}
  if (current !== json) {
    console.error("openapi/mobile-v1.json is out of date. Run: npm run mobile:openapi");
    process.exit(1);
  }
  console.log("openapi/mobile-v1.json is up to date.");
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, json);
  console.log(`Wrote ${OUT.replace(ROOT + "/", "")}`);
}
