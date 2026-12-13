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

## 2. Pair the app: QR Code or `POST /api/auth/token`

Pairing reuses the existing one-time login codes. Users can generate a code in either of two ways:

- **QR code in the web app:** Open **Settings → General → Access & Signed-In Devices → Pair Mobile App** (calls `POST /api/auth/pairing-code` to mint a 5-minute single-use code).
- **Server CLI:** Run `npm run auth:link -- --label "iPhone app"` (in Docker: `docker compose exec slopmiles npm run auth:link -- --label "iPhone app"`). When a non-loopback address is known (`--url`, `APP_URL`, or detected LAN IP), the CLI also prints a scannable mobile pairing QR code.

### QR code & deep link format

Mobile pairing QR codes encode a custom URL scheme:

```text
slopmiles://pair?server=http%3A%2F%2F192.168.1.50%3A3001&code=<one-time-code>
```

- `server`: normalized `http://` or `https://` server base URL.
- `code`: single-use login code (omitted when `AUTH_DISABLED=true`).
- Scanning from the native phone camera opens the companion app via the `slopmiles://` scheme; scanning inside the app also accepts web magic login URLs (`http(s)://<host>/auth/login?code=<one-time-code>`).
- Authenticated clients can mint, poll, and revoke pairing codes via:
  - `POST /api/auth/pairing-code` → `{ id, authRequired, code, expiresAt, serverUrl, serverUrlIsLoopback, pairingUrl }` (optional body: `{ label?, ttlMinutes?, serverUrl? }`)
  - `GET /api/auth/pairing-code/:id` → `{ id, status: "pending" | "paired" | "expired", expiresAt, session }`
  - `DELETE /api/auth/pairing-code/:id` → `{ ok, revoked }`

### Redeeming the code: `POST /api/auth/token`

Whether scanned from a QR code or typed manually, the app validates the server via `GET /api/meta` and redeems the code:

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
| Runs | `GET /api/runs`, `GET /api/runs/live` (fetches from Strava; with Apple Health, re-reads what the phone uploaded) |
| Apple Health | `GET /api/apple-health/status`, `POST /api/apple-health/sync`, `POST /api/apple-health/disable`, `DELETE /api/apple-health/data` (see [Apple Health](#5-apple-health)) |
| Run notes | `GET /api/run-notes`, `POST /api/runs/:runId/notes` |
| Shoes & mileage | `GET/POST /api/shoes`, `PUT/DELETE /api/shoes/:id`, `GET/PUT/DELETE /api/shoes/:id/image`, `PUT/DELETE /api/runs/:runId/shoe` |
| Races | `GET/POST /api/races`, `PUT/DELETE /api/races/:id` |
| Coach chat | `GET /api/coach/chat`, `POST /api/coach/chat`, `POST /api/coach/chat/messages/:id/apply` |
| Review follow-up questions | `POST /api/reports/:id/follow-up-answers` |
| Settings | `GET /api/settings`; `PUT /api/settings` takes partial updates (for example `{ "themeColor": "grape" }`, `{ "athlete": {…} }`, `{ "schedule": {…} }`, `{ "defaultWorkoutTimes": { "monday": "06:30" } }`, `{ "aiProvider": "codex_cli" }` or `{ "codexModel": "gpt-5.4" }`). `athlete` and `schedule` are merged into the stored values, so send `"runDaysPerWeek": null` to mean "Flexible" rather than leaving the key out. The response is `{ settings, scheduler, updatedReports? }` (plans whose workout times moved). |
| AI models | `GET /api/agy/models`, `GET /api/codex/models`, `GET /api/pi/models` → `{ models, live, error? }` |
| VDOT | `GET /api/vdot`, `PUT /api/vdot` (`{ value, detail?, effortDate? }`), `DELETE /api/vdot` |
| Coach memories | `GET/POST /api/coach/memories`, `PUT/DELETE /api/coach/memories/:id` (`{ content, category }`) |
| Strava | `POST /api/strava/test`, `POST /api/strava/disconnect`, `POST /api/runs/backfill` (`{ days }`, 7–365) |
| Signed-in devices | `GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id`, `POST /api/auth/sessions/revoke-others` |
| Deleting | `DELETE /api/reports/:id` (a review and its plan), `DELETE /api/roadmaps/:id`, `DELETE /api/run-corrections/:runId` (revert a corrected run), `DELETE /api/data` (all training data; `409` while a job runs) |
| Macrocycle roadmaps | `GET /api/roadmaps` (`{ roadmaps, assessments }`) |
| Weekly review / Initial Assessment | `POST /api/reviews/generate` (body `{}`) runs the weekly review now; with no plan in the current history the coach runs the Initial Assessment, builds the first roadmap and the first weekly plan. The response arrives when the coach is done (often minutes): use a long timeout, and follow progress with `GET /api/scheduler/status` (`activeJob.kind` is `"initial_assessment"`; `lastCompletedJob` has `status` and `message` once it ends). The job keeps running if the client disconnects. |
| Calendar export | `GET /api/reports/:id/export.ics` |

## 5. Apple Health

A phone can make Apple Health the server's data source. It then replaces Strava: `settings.dataSource` becomes `"apple_health"`, runs in `GET /api/runs` have `source: "apple_health"`, and the AI coach gets extra tools for the richer data (`tools/health.mjs` in its workspace: readiness against personal baselines, HR zones, training load, splits and laps, running dynamics, efficiency trends). Strava and Apple Health share one history: plans, reviews, assessments and roadmaps written from either stay visible after switching (see `historySourcesFor` in [`shared/dataSources.ts`](./shared/dataSources.ts)). Clients that filter reports by data source should compare with `sharesHistory`, not equality.

### `POST /api/apple-health/sync`

Uploads workouts and daily metrics (`AppleHealthSyncRequest` in `shared/types.ts`). Send history in batches: at most 200 workouts and 800 days per request, and up to 25 MB. Mark the last request of a sync `"final": true` (the default); only then does the server match runs to plans and possibly amend last week's review. `"enable": true` switches the data source to Apple Health.

```json
{
  "enable": true,
  "device": { "name": "Runner’s iPhone", "model": "iPhone", "systemVersion": "27.0", "appVersion": "1.0 (1)" },
  "characteristics": { "dateOfBirth": "1990-05-01", "biologicalSex": "female", "heightCm": 168 },
  "workouts": [{
    "id": "<HKWorkout UUID>", "activityType": "running", "isIndoor": false,
    "startDate": "2026-12-08T12:00:00Z", "endDate": "2026-12-08T12:52:10Z", "timeZone": "America/Chicago",
    "durationSeconds": 3080, "distanceMeters": 10012, "activeEnergyKcal": 702, "elevationAscendedMeters": 48,
    "effortScore": 6, "estimatedEffortScore": 6.4, "temperatureC": 9, "humidityPercent": 71,
    "stats": { "heartRate": { "avg": 151, "min": 112, "max": 171 }, "runningPower": { "avg": 262, "max": 410 },
               "strideLength": { "avg": 1.12 }, "groundContactTime": { "avg": 246 }, "verticalOscillation": { "avg": 8.7 },
               "stepCount": { "sum": 8840 } },
    "events": [{ "type": "segment", "start": "2026-12-08T12:10:00Z", "end": "2026-12-08T12:15:00Z" }],
    "series": { "heartRate": [[0, 112], [5, 118]], "distance": [[5, 14.2], [10, 28.9]], "altitude": [[0, 201.5]] }
  }],
  "deletedWorkoutIds": ["<UUID of a workout deleted in Health>"],
  "dailyMetrics": [{
    "date": "2026-12-08", "restingHeartRate": 49, "hrvSdnnMs": 63, "respiratoryRate": 14.2, "vo2Max": 51.8,
    "wristTemperatureC": 35.9, "steps": 12011, "activeEnergyKcal": 905,
    "sleep": { "asleepMinutes": 441, "deepMinutes": 58, "remMinutes": 102, "coreMinutes": 281, "awakeMinutes": 22 }
  }],
  "final": true
}
```

- Series are `[secondsSinceWorkoutStart, value]` pairs: `heartRate` (bpm), `distance` (cumulative m), `speed` (m/s), `power` (W), `cadence` (steps/min), `strideLength` (m), `verticalOscillation` (cm), `groundContactTime` (ms) and `altitude` (m). Route coordinates are never sent.
- Workouts are keyed by `id` and replaced when sent again. Non-running workouts (cycling, strength, yoga, …) are kept for training load and the coach, but are not runs.
- A day's `sleep`, `respiratoryRate` and `wristTemperatureC` belong to the night ending that morning.
- The response is `AppleHealthSyncResponse`: `{ ok, status, settings, upserted: { workouts, runs, days }, deleted, updatedReports?, autoAmendmentStarted? }`. `400` means the body was invalid.

### Status, turning it off, deleting data

- `GET /api/apple-health/status` → `{ status: AppleHealthStatus }` (also in `GET /api/settings` as `appleHealth`). When `workoutsCount` and `dailyMetricsCount` are both 0 after the phone uploaded before (for example after **Delete all data**), upload the full history again.
- `POST /api/apple-health/disable` switches back to Strava (or demo data in non-production when Strava isn't connected). Uploaded data stays.
- `DELETE /api/apple-health/data` turns Apple Health off and deletes uploaded workouts, daily metrics, device information, health characteristics, projected runs and their matches. Plans, written reviews and their historical totals stay. Stop uploads on the phone before deleting. The response includes `{ ok, status, settings, deleted: { workouts, dailyMetrics, runs } }`.
- Sync requests with `enable: true` require at least one stored workout or day of metrics after processing the batch. An empty activation returns `400` and leaves the current source unchanged.
- `PUT /api/settings { "dataSource": "apple_health" }` works only after something was uploaded.
- Synthetic `demo` data is disabled in production (`NODE_ENV=production`; `settings.demoDataAvailable` is `false`). Selecting or querying `demo` in production returns `400`.

## Not yet supported for native clients

- **Push notifications** are Web Push only (`/api/push/*` stores browser `PushSubscription`s with VAPID keys). Native push would need a new subscription type and an APNs or FCM sender in [`server/services/pushNotifications.ts`](./server/services/pushNotifications.ts).
- **Strava authorization** stays in the web app. The OAuth callback lands on the server's web UI.

## Plain HTTP on the LAN

Most installs serve plain `http://` (LAN IP or Tailscale MagicDNS name), so the app has to allow cleartext traffic to them:

- **iOS:** set `NSAppTransportSecurity` → `NSAllowsLocalNetworking = YES`. That covers local IPs and `.local` names. A Tailscale MagicDNS hostname over HTTP needs an `NSExceptionDomains` entry, or use Tailscale HTTPS (`tailscale serve`). iOS also shows a Local Network permission prompt, so include `NSLocalNetworkUsageDescription`.
- **Android:** allow cleartext with a `network_security_config` (or `usesCleartextTraffic`) scoped as tightly as the app allows.
