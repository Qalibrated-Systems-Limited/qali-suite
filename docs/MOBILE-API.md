# Mobile API (QaliFleet app)

The QaliFleet Flutter app lives in the `qali-fleet` repository. This app
(`qali-suite`) is its backend and its management screens. The two meet at one
contract: `/api/mobile/v1`, described by `openapi/mobile-v1.json`.

## Signing in

There are two kinds of phone.

| Kind | Who | How they sign in | Session length |
|---|---|---|---|
| **Shared** | Drivers and operators on a company phone | Pick their name, enter a 4–6 digit PIN | One shift (12 hours), however often it refreshes |
| **Personal** | Office staff and managers on their own phone | Same email and password as the web | 30 days, extended by each refresh |

**Setting up a shared phone**

1. On the web, a fleet user registers the phone (`registerSharedDevice`) and gets
   a one-time code such as `7K3QD-M9X2P`. It is valid for 24 hours.
2. The app sends the code to `POST /auth/enrol` and receives a **device
   secret**. It must keep that in secure storage: it is shown once.
3. The app lists drivers with `GET /auth/drivers` (header `X-Device-Secret`).
4. A driver signs in with `POST /auth/pin` (same header).

Drivers need a PIN, set on the web (`setDriverPin`). Five wrong PINs lock that
driver's PIN for 15 minutes in that company, on every phone.

**Personal phones** sign in with `POST /auth/password`. The first sign-in
registers the phone and returns a device secret. Send it back on later sign-ins
so the same device record is reused.

## Tokens

- **Access token:** a JWT that lasts 15 minutes. Send it as
  `Authorization: Bearer <token>`.
- **Refresh token:** works once. `POST /auth/refresh` returns a new access token
  and a new refresh token. Replace the stored one each time.
- **Reuse:** presenting a refresh token that was already used ends the whole
  session. One exception: a retry within 60 seconds whose earlier answer never
  arrived is accepted.

Every call with an access token re-checks the session in the database. Revoking
the phone, suspending the person's access to the company, deactivating them,
changing their PIN, or bumping `users.token_version` takes effect on the next
request, with `SESSION_ENDED` and a `reason`.

## Responses

The same envelope as `/api/v1`:

```json
{ "success": true, "data": { }, "meta": { "requestId": "req_…", "timestamp": "…" } }
{ "success": false, "error": { "code": "PIN_LOCKED", "message": "…", "lockedUntil": "…" }, "meta": { } }
```

Branch on `error.code`, never on `message`. The codes are listed in
`lib/mobile/contract.ts` and in the OpenAPI file.

## Adding an endpoint

1. Add its request and response schemas to `lib/mobile/contract.ts`.
2. Write the route under `app/api/mobile/v1/`, wrapped in `withMobileTenant`
   (`app/db/mobileTenant.ts`). Inside it you have a tenant transaction with RLS
   in force; call repositories, not server actions.
3. Add the path to `scripts/generate-mobile-openapi.mjs` and run
   `npm run mobile:openapi`. Commit the JSON.

Never rename or remove a response field in v1: installed phones update slowly.
Add fields, or start `/api/mobile/v2`.

## Where things are

| What | File |
|---|---|
| Tables and RLS | `app/db/migrations/20261218T091450_phones_sign_in_on_registered_devices.sql` |
| Secrets and JWT | `lib/mobile/tokens.ts` |
| Device, PIN and session rules | `app/db/repositories/mobileAuth.ts` |
| Sign-in flows | `app/db/mobileAuth.ts` |
| Request wrapper | `app/db/mobileTenant.ts` |
| Web actions | `app/db/actions/mobile-device-actions.ts` |
| Tests | `tests/mobile-tokens.test.mjs`, `tests/pg-mobile-auth.test.mjs` |

Optional setting: `MOBILE_JWT_SECRET` (see `.env.example`).

## The QaliFleet module (web)

QaliSuite → **QaliFleet** in the sidebar (`/dashboard/qalifleet`) is the office side of the phones:

| Page | Who | What |
|---|---|---|
| Overview | managers, approvers, cash confirmers | what is waiting, documents expired or due, recent activity |
| Approvals | the same; deciding needs the role | approve or reject document renewals, confirm or reject declared cash |
| Records | the same | every entry and decision from the phones, newest first, by type |
| Phones & PINs | fleet managers | register company phones (code shown once), new codes, remove phones, driver PINs |
| Fleet setup | fleet managers | register, edit and retire trucks and machines; register drivers and operators (a new QaliSuite person, or one already there) with licence, vehicle and PIN; documents and their dates; settings; load or download the whole setup |

Roles are in `lib/mobile/fleet.ts`. A decision made on the web is stored as an event, like one made on a phone,
so every phone applies it at its next sync. A change to the setup bumps its version, so phones reload it.
A company can start with no setup and register everything here. A new driver without an email gets a
QaliSuite login with no password, on an address that cannot receive mail, so they sign in only with a PIN on a
company phone; they count towards the plan's users. Rules: `lib/mobile/fleetSetup.ts`.
`npm run mobile:fleet-setup` and `npm run mobile:dev-phone` still work, for scripts.
