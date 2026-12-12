# SlopMiles API for Native Clients

This is the contract a native companion app (iOS/Android) builds against. The iOS app in [`ios/`](./ios) implements it. The web app and a native client talk to the same `/api` routes; the only differences are how the client signs in and how it sends its credential.

The server is self-hosted and usually reached over the LAN or Tailscale, often over plain `http://`. Plan the app's network settings for that (see [Plain HTTP on the LAN](#plain-http-on-the-lan)).

## 1. Discover the server: `GET /api/meta`

Public, no auth. Use it when the user types a server URL, to confirm it is a SlopMiles server and that the app understands its API.

```json
{
  "app": "slopmiles",
  "apiVersion": 1,
  "minSupportedApiVersion": 1,
  "authRequired": true,
  "authMethods": ["cookie", "bearer"],
  "serverTime": "2026-12-12T15:04:05.000Z"
}
```

- If `app` is not `"slopmiles"`, the URL points at something else.
- The app should declare the API version it was built for. If that is below `minSupportedApiVersion`, the app is too old: ask the user to update it. If it is above `apiVersion`, the server is too old: ask the user to update the server.
- `authRequired: false` means the server runs with `AUTH_DISABLED=true`; skip pairing.

`API_VERSION` lives in [`shared/apiVersion.ts`](./shared/apiVersion.ts). Bump it when a response shape or endpoint the app relies on changes in a way an older app could not handle. Adding endpoints or optional fields needs no bump.

## 2. Pair the app: `POST /api/auth/token`

Pairing reuses the existing one-time login codes. On the server, run:

```bash
npm run auth:link -- --label "iPhone app"
```

(in Docker: `docker compose exec slopmiles npm run auth:link -- --label "iPhone app"`). The user enters the server URL and the printed **Manual Code** in the app, which redeems it:

```http
POST /api/auth/token
Content-Type: application/json

{ "code": "<manual code>", "deviceName": "Runner’s iPhone" }
```

```json
{
  "ok": true,
  "token": "<bearer token>",
  "session": { "id": "…", "label": "iPhone app", "createdAt": "…", "lastSeenAt": "…", "expiresAt": "9999-12-31T23:59:59.000Z", "current": true }
}
```

- Codes are single-use and expire (15 minutes by default).
- Session label: the CLI's `--label` wins, then `deviceName`, then a label derived from the User-Agent.
- Errors: `400` missing code, `401` invalid, expired or used code, `429` rate limited (15 attempts per 5 minutes per IP).
- No cookie is set. Store `token` in secure storage (iOS Keychain or Android Keystore). It is shown once; the server keeps only its SHA-256 hash.
- When the server has `AUTH_DISABLED=true`, the response is `{ "ok": true, "token": null, "session": null }`.

## 3. Call the API with `Authorization: Bearer <token>`

Send the header on every `/api` request:

```http
GET /api/reports
Authorization: Bearer <token>
```

- Bearer sessions are ordinary sessions. They appear in **Settings → General** with the web sessions, follow the same `AUTH_SESSION_DAYS` expiry (default: never), and can be revoked there or with `npm run auth:link -- --revoke-all`.
- Bearer requests skip the browser same-origin check on writes, since browsers never attach the header on their own. They also never receive a `Set-Cookie`.
- If a request carries both a bearer header and a session cookie, the bearer header wins.
- `GET /api/auth/status` reports whether the token is still valid.
- `POST /api/auth/logout` with the bearer header revokes the token. Delete it from secure storage afterwards.

### Errors

Failures return a JSON body `{ "error": "<message>" }` with a meaningful HTTP status. An invalid or revoked token returns:

```json
{ "error": "Authentication required", "code": "AUTH_REQUIRED" }
```

with status `401`. When the app sees this, clear the stored token and go back to pairing.

## 4. Types

Request and response types are in [`shared/types.ts`](./shared/types.ts) (`WeeklyReportRecord`, `CoachChatMessage`, `StravaRun`, `RaceEvent`, `AuthTokenResponse`, `ServerMetaResponse`, …). The web client's wrappers in [`src/lib/api.ts`](./src/lib/api.ts) show how each endpoint is called. A TypeScript app (React Native or Expo) can import `shared/` directly. A Swift or Kotlin app should mirror the types it uses.

Endpoints a companion app is most likely to use:

| Purpose | Endpoint |
| --- | --- |
| Weekly plans & reviews | `GET /api/reports`, `GET /api/reports/:id` |
| Mark a workout done / adjust it | `PATCH /api/reports/:reportId/workouts/:workoutId` |
| Runs | `GET /api/runs`, `GET /api/runs/live` (fetches from Strava) |
| Run notes | `GET /api/run-notes`, `POST /api/runs/:runId/notes` |
| Races | `GET/POST /api/races`, `PUT/DELETE /api/races/:id` |
| Coach chat | `GET /api/coach/chat`, `POST /api/coach/chat`, `POST /api/coach/chat/messages/:id/apply` |
| Review follow-up questions | `POST /api/reports/:id/follow-up-answers` |
| Settings | `GET /api/settings`; `PUT /api/settings` takes partial updates (for example `{ "themeColor": "grape" }` or `{ "themeMode": "dark" }`) |
| Macrocycle roadmaps | `GET /api/roadmaps` (`{ roadmaps, assessments }`) |
| Calendar export | `GET /api/reports/:id/export.ics` |

## Not yet supported for native clients

- **Push notifications** are Web Push only (`/api/push/*` stores browser `PushSubscription`s with VAPID keys). Native push would need a new subscription type and an APNs or FCM sender in [`server/services/pushNotifications.ts`](./server/services/pushNotifications.ts).
- **Strava authorization** stays in the web app. The OAuth callback lands on the server's web UI.
- **Pairing UX:** there is no QR code or deep link yet. The user types the server URL and code.

## Plain HTTP on the LAN

Most installs serve plain `http://` (LAN IP or Tailscale MagicDNS name), so the app has to allow cleartext traffic to them:

- **iOS:** set `NSAppTransportSecurity` → `NSAllowsLocalNetworking = YES`. That covers local IPs and `.local` names. A Tailscale MagicDNS hostname over HTTP needs an `NSExceptionDomains` entry, or use Tailscale HTTPS (`tailscale serve`). iOS also shows a Local Network permission prompt, so include `NSLocalNetworkUsageDescription`.
- **Android:** allow cleartext with a `network_security_config` (or `usesCleartextTraffic`) scoped as tightly as the app allows.
