# SlopMiles API for Native Clients

This is the contract a native companion app (iOS/Android) builds against. The iOS app in [`ios/`](./ios) implements it. The web app and a native client talk to the same `/api` routes; the only differences are how the client signs in and how it sends its credential.

The server is self-hosted and usually reached over the LAN or Tailscale, often over plain `http://`. Plan the app's network settings for that (see [Plain HTTP on the LAN](#plain-http-on-the-lan)).

## 1. Discover the server: `GET /api/meta`

Public, no auth. Use it when the user types a server URL, to confirm it is a SlopMiles server and that the app understands its API.

```json
{
  "app": "slopmiles",
  "apiVersion": 4,
  "minSupportedApiVersion": 3,
  "authRequired": true,
  "authMethods": ["cookie", "bearer"],
  "serverTime": "2026-12-12T15:04:05.000Z"
}
```

- If `app` is not `"slopmiles"`, the URL points at something else.
- The app should declare the API version it was built for. If that is below `minSupportedApiVersion`, the app is too old: ask the user to update it. If it is above `apiVersion`, the server is too old: ask the user to update the server.
- `authRequired: false` means the server runs with `AUTH_DISABLED=true`; skip pairing.

`API_VERSION` lives in [`shared/apiVersion.ts`](./shared/apiVersion.ts). Bump it when a response shape or endpoint the app relies on changes in a way an older app could not handle. Adding endpoints or optional fields needs no bump.

**API v4** adds local-first delta sync (`POST /api/sync`) and content-addressed shoe photo blobs (`GET` and `PUT /api/blobs/:hash`), replacing `GET /api/export` and `POST /api/import`. Planned workouts are now normalized in `planned_workouts` (decoupled from `weekly_reports`), shoes include an optional SHA-256 `imageHash`, and races include an optional `updatedAt`. Existing v3 REST routes remain supported so `minSupportedApiVersion` stays 3.

**API v3** connects Garmin with a Personal API key instead of a password. `POST /api/garmin/connect` replaces `/api/garmin/login` and `/api/garmin/mfa`. Garmin's API is read-only, so `PUT /api/garmin/settings`, `POST /api/garmin/workouts/push` and `DELETE /api/garmin/workouts` are gone, as are `mfaPending`, `autoPushWorkouts`, `lastWorkoutPushAt`, `lastWorkoutPushError`, `pushedWorkoutsCount` and `domain` in `GarminStatus`. v2 apps required two of those fields, so the server's minimum is v3.

**API v2** removed Strava: the `strava_api` data source, the `stravaConnected`, `stravaAthleteName`, `stravaClientIdConfigured` and `stravaTokenExpiresAt` settings, the `secrets` settings field, `sufferScore` on runs, and the `/api/strava/*` and `POST /api/runs/backfill` endpoints. `settings.dataSource` is now `apple_health` or `demo`. v1 apps required `stravaConnected`, so the server's minimum is v2.

## 2. Pair the app: QR Code or `POST /api/auth/token`

Pairing reuses the existing one-time login codes. Users can generate a code in either of two ways:

- **QR code in the web app:** Open **Settings → Connection → Access & Signed-In Devices → Pair Mobile App** (calls `POST /api/auth/pairing-code` to mint a 5-minute single-use code).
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

- Bearer sessions are ordinary sessions. They appear in **Settings → Connection** with the web sessions, follow the same `AUTH_SESSION_DAYS` expiry (default: never), and can be revoked there or with `npm run auth:link -- --revoke-all`.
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

Request and response types are in [`shared/types.ts`](./shared/types.ts) (`WeeklyReportRecord`, `CoachChatMessage`, `SyncedRun`, `RaceEvent`, `AuthTokenResponse`, `ServerMetaResponse`, …). The web client's wrappers in [`src/lib/api.ts`](./src/lib/api.ts) show how each endpoint is called. A TypeScript app (React Native or Expo) can import `shared/` directly. A Swift or Kotlin app should mirror the types it uses.

Endpoints a companion app is most likely to use:

| Purpose | Endpoint |
| --- | --- |
| Weekly plans & reviews | `GET /api/reports`, `GET /api/reports/:id` (see [Matched runs](#matched-runs)) |
| Plan days by hand | `PUT /api/plan-days` (see [Planning by hand](#planning-by-hand)) |
| Mark a workout done, skip it or adjust it | `PATCH /api/reports/:reportId/workouts/:workoutId` (see [Skipped workouts](#skipped-workouts)) |
| Effort against the plan | `GET /api/reports/:reportId/workouts/:workoutId/effort` → `{ effort: { score, confidence } \| null }`. `score` runs from 0 (much easier than planned) through 2 (as planned) to 4 (much harder) and can fall between levels; `confidence` is 0–1, and below 0.5 the answer is hard to tell. The workout's matched runs are judged together. `null` means scoring is off on the server or the workout has no matched run. `502` means the scoring service failed. |
| Parts of a structured workout | `GET /api/reports/:reportId/workouts/:workoutId/comparison` → `{ comparison: { steps, estimated } \| null }` (see [Structured workouts](#structured-workouts)) |
| Delta sync & blobs | `POST /api/sync`, `GET /api/blobs/:hash`, `PUT /api/blobs/:hash` (see [Local-first delta sync](#local-first-delta-sync)) |
| Saved workouts | `GET /api/saved-workouts`, `PUT /api/saved-workouts/:id`, `DELETE /api/saved-workouts/:id` (see [Saved and ad hoc workouts](#saved-and-ad-hoc-workouts)) |
| Runs | `GET /api/runs`, `GET /api/runs/live` (re-reads what the phone uploaded, syncs Garmin Connect when `force=true` and Garmin is active, or demo runs). `splits` are per kilometer; `mileSplits`, when present, are per mile; show the set in the athlete's units. On Apple Health and Garmin runs, `health.laps` can hold watch laps or kilometer/mile segments; when tagged with `unit`, show the series in the athlete's units (or the other one if that is all there is). |
| Apple Health | `GET /api/apple-health/status`, `POST /api/apple-health/sync`, `POST /api/apple-health/disable`, `DELETE /api/apple-health/data` (see [Apple Health & Garmin](#5-apple-health--garmin)) |
| Garmin Connect | `GET /api/garmin/status`, `POST /api/garmin/connect`, `POST /api/garmin/disconnect`, `POST /api/garmin/sync`, `DELETE /api/garmin/data` (see [Garmin Connect](#garmin-connect)) |
| Run notes | `GET /api/run-notes`, `POST /api/runs/:runId/notes` |
| Run corrections | `GET /api/run-corrections`, `PUT /api/run-corrections/:runId` (`{ distanceMeters, reason? }`, non-destructively overrides distance and recomputes average pace; returns `{ ok, correction, corrections, liveSync, runs, updatedReports?, autoAmendmentStarted? }`), `DELETE /api/run-corrections/:runId` (revert a corrected run) |
| Shoes & mileage | `GET/POST /api/shoes`, `PUT/DELETE /api/shoes/:id`, `GET/PUT/DELETE /api/shoes/:id/image`, `PUT/DELETE /api/runs/:runId/shoe`. Shoes come back with the active rotation first, in the athlete's order (`sortOrder`), then retired shoes, most recently retired first; show retired shoes in their own list. New shoes, and retired shoes put back into service, join the front of the rotation. `PUT /api/shoes/order` (`{ "shoeIds": [...] }`) sets the rotation: listed shoes take positions in the order given, the rest keep their place after them. The response is `{ shoes }`. "Primary" shoes are gone: `isDefault` is always `false` and is ignored on writes. `accentColor` (`"#rrggbb"`, optional) is the shoe's own color; `null` or `""` clears it. It can be nearly black or white, so adjust it to show on your background (`shoeAccentShades` in `shared/runShoes.ts`). After a photo is saved, a small model reads it in the background and fills in the `name`, `brand`, `notes` and `accentColor` the athlete left blank, comparing an unnamed shoe with up to three they named. It never replaces what they entered, only its own earlier words when the photo changes. Meanwhile the shoe has `curationPending: true`: reload `GET /api/shoes` every few seconds until no shoe has it. In a `PUT`, leave out fields the athlete didn't change, so a save doesn't blank details that arrived since. |
| Tracks and measured courses | `GET/POST /api/courses`, `PUT/DELETE /api/courses/:id` (see [Tracks and measured courses](#tracks-and-measured-courses)). Servers without them answer `404` |
| Races | `GET/POST /api/races`, `PUT/DELETE /api/races/:id`. A race that is over can have a `finishTime` (`"1:40:05"` or `"22:31"`) and the `finishRunId` of the run it came from. Leaving `finishTime` out of a `PUT` keeps the stored result; `null` or `""` clears it |
| Fitness | `GET /api/fitness` → `{ todayIso, currentVdot, vdotHistory, vdotTrend, predictions, races, health }` (`FitnessResponse` in `shared/types.ts`): predicted race times, per-race predictions and suggested results, and 26 weeks of trends. `health` is `null` unless Apple Health or Garmin is the run source and has data. `health.maxHeartRate` is the athlete's own (`athlete.maxHeartRate`), else measured or known from their age, and missing when it's none of those. `health.zonesSource` is `"apple_health"` when `health.zones` are the athlete's own from Apple Health, and missing when they're estimated |
| Coach chat | `GET /api/coach/chat`, `POST /api/coach/chat`, `POST /api/coach/chat/messages/:id/apply`. A session's `lastMessagePreview` is a short summary of the last reply once a small model has written one, else the last message cut to 90 characters. A new chat whose first message is too long for the list also gets a title from that model. While either is being written the session has `summaryPending: true`: reload `GET /api/coach/chat` every few seconds until no session has it (it clears within about two minutes) to show them. |
| Unread reviews and assessments | `GET /api/unread` → `{ reportIds, assessmentIds }`, newest first: weekly reviews (new or amended) and assessments in the current data source that haven't been on screen on any device. A review is listed only if a training week shows it: the week's latest, and only for a week that had a plan. Call `POST /api/reports/:id/read` or `POST /api/assessments/:id/read` once one is on screen; both return the same shape, and also settle older ones. Reload it whenever you reload reports. Their notifications are sent whether or not they are read, tagged `slopmiles-review-<id>` and `slopmiles-assessment-<id>`. |
| Unread chat replies | Send `tracksUnread: true` with `POST /api/coach/chat` if your app marks replies read. The chat then has `unread: true` once the reply is saved, on every device, until `POST /api/coach/sessions/:id/read` → `{ sessions }`. Call that as soon as the reply is on screen: a reply still unread after 5 seconds is announced with a push notification. Without `tracksUnread` a reply never becomes unread and is never announced. Archiving a chat also marks it read. `GET /api/coach/sessions` → `{ sessions }` returns the list alone, for showing a dot without loading a chat. |
| Following and stopping a chat reply | Send your own `turnId` (8 to 64 letters, digits or hyphens, such as a UUID) with `POST /api/coach/chat`. While that request waits, poll `GET /api/coach/chat/turns/:turnId` about once a second → `{ turn: { id, startedAt, activity, text } \| null }`. `activity` is the coach's latest step in words (`null` before the first one); `text` is Markdown of its latest message so far, which can be a remark the reply replaces. How much shows depends on the AI CLI: Claude Code and Antigravity write the reply out bit by bit, Codex sends each message whole, and Pi reports nothing until it is done. `turn` is `null` before the server has the message and after the turn ends. `POST /api/coach/chat/turns/:turnId/stop` → `{ stopped }` works with every CLI: the waiting request then fails with `409` and `"code": "TURN_STOPPED"`, and nothing is saved, not even the message, so put it back in the text box. `stopped` is `false` when there is nothing to stop or the reply is already being saved. Servers without these routes ignore `turnId` and answer `404`. |
| Review follow-up questions | `POST /api/reports/:id/follow-up-answers` |
| Settings | `GET /api/settings`; `PUT /api/settings` takes partial updates (for example `{ "themeColor": "grape" }`, `{ "athlete": {…} }`, `{ "schedule": {…} }`, `{ "defaultWorkoutTimes": { "monday": "06:30" } }`, `{ "aiProvider": "codex_cli" }` or `{ "codexModel": "gpt-6.2-sol" }`). The small model behind chat titles and reply summaries is `agySummaryModel`/`agySummaryReasoningEffort`, `codexSummaryModel`/`codexSummaryReasoningEffort`, `piSummaryModel`/`piSummaryThinkingLevel` and `claudeSummaryModel`/`claudeSummaryEffort`; saving a blank model picks a small one automatically and a blank effort uses the model's lowest. Every model and effort in `settings` is the real one a run uses, never a placeholder: a blank or unsupported saved value comes back as the model or effort it stands for, and `max`, `ultra` or `persistent` as the highest level still offered. A model is blank only when Pi has none to offer, and an effort only when the model takes none. `athlete` and `schedule` are merged into the stored values, so send `"runDaysPerWeek": null` to mean "Flexible" rather than leaving the key out. `athlete.location` is optional free text (up to 200 characters, such as `"Denver, CO"`) the coach uses to look up the forecast; `""` turns that off. `athlete.maxHeartRate` is optional, a whole number from 100 to 230 bpm; `null` goes back to the estimate. Changing it works out the time in zones and training load of every run again, so reload the runs and `GET /api/fitness`. The response is `{ settings, scheduler, updatedReports? }` (plans whose workout times moved). |
| AI coach on or off | `settings.coachEnabled`, changed with `PUT /api/settings { "coachEnabled": true }` (see [The coach is optional](#the-coach-is-optional)). Servers without the field always have a coach |
| Onboarding | `settings.onboardingCompleted` is `false` on a fresh server until first-run setup is finished or skipped; apps show their onboarding flow while it is `false`. `PUT /api/settings { "onboardingCompleted": true }` finishes it for every app; `false` shows it again. A fresh server's training profile starts blank (empty name, coaching style and strength fields, 0 strength sessions). |
| AI models | `GET /api/agy/models`, `GET /api/codex/models`, `GET /api/pi/models`, `GET /api/claude/models` → `{ models, live, error? }`. The server asks the CLI each time, so new models show up without an update to SlopMiles. If the CLI can't answer, `models` is the last list it gave, or a built-in one. `reasoningEfforts` leaves out `max`, `ultra` and `persistent`; when it is empty the model has no effort to choose. `live` is `false` when it isn't signed in or didn't answer. `aiProvider` is `antigravity_cli`, `codex_cli`, `pi_cli` or `claude_cli`; a client that doesn't know a value should show it as unknown rather than fail. Claude Code's settings are `claudeModel`, `claudeChatModel`, `claudeEffort`, `claudeChatEffort` and `claudeCliAvailable`. |
| AI harnesses | `GET /api/harnesses` (`?checkUpdates=true` checks for newer `codex`/`pi` versions) → `{ harnesses, harnessesDir, inDocker, checkedAt }`. `POST /api/harnesses/:provider/install` (optional `{ "select": true }`, HTTP `202`) installs a managed harness into `HARNESS_DIR`; `POST /api/harnesses/:provider/update` (HTTP `202`) updates it; `DELETE /api/harnesses/:provider` removes a managed harness. Poll `GET /api/harnesses` while `job.status === "running"`, then reload `GET /api/settings`. |
| VDOT | `GET /api/vdot`, `PUT /api/vdot` (`{ value, source?, detail?, effortDate?, runId? }`; a race's `vdotSuggestion` from `/api/fitness` is a ready-made body), `DELETE /api/vdot` |
| Coach memories | `GET/POST /api/coach/memories`, `PUT/DELETE /api/coach/memories/:id` (`{ content, category }`), `POST /api/coach/memories/:id/restore`. Each returns `memories` (what the coach reads) and `retired` (ones the coach cleaned up, with `retiredAt` and `retiredReason`) |
| Signed-in devices | `GET /api/auth/sessions`, `DELETE /api/auth/sessions/:id`, `POST /api/auth/sessions/revoke-others` |
| Deleting | `DELETE /api/reports/:id` (a review and its plan), `DELETE /api/roadmaps/:id`, `DELETE /api/run-corrections/:runId` (revert a corrected run), `DELETE /api/data` (all training data; `409` while a job runs) |
| Macrocycle roadmaps | `GET /api/roadmaps` (`{ roadmaps, assessments }`) |
| Weekly review / Initial Assessment | `POST /api/reviews/generate` (body `{}`) runs the weekly review now; with no plan in the current history the coach runs the Initial Assessment, builds the first roadmap and the first weekly plan. The response arrives when the coach is done (often minutes): use a long timeout, and follow progress with `GET /api/scheduler/status` (`activeJob.kind` is `"initial_assessment"` or `"weekly_review"`, switching to `"assessment"` under the same `activeJob.id` while an end-of-cycle assessment and next roadmap run; `lastCompletedJob` has `status` and `message` once it ends). The job keeps running if the client disconnects. When a scheduled review fails because the coach CLI's usage limit was reached, `usageLimitRetryAt` (ISO time, optional) says when it will run again. |
| Calendar export | `GET /api/reports/:id/export.ics` |
| Push notifications | `GET /api/push/status`, `PUT /api/push/config`, `POST /api/push/apns/register`, `POST /api/push/apns/unregister`, `POST /api/push/test`, `DELETE /api/push/subscriptions/:id` (see [Push notifications](#6-push-notifications)) |

### Matched runs

A workout is often recorded as several runs, such as a warmup, a race and a cooldown. All of a day's runs that are long enough count as one session for that day's planned run workout (`analysis.plan[]`):

- `matchedRuns` lists them in the order they were run, each with `runId`, `name`, `sportType`, `startDate`, `distanceMeters`, `movingTimeSeconds`, `averageSpeedMps` and, when recorded, `averageHeartrate`. A workout with one run has a list of one.
- `matchedRun` is the one that covered the most distance, for clients that show a single run.

To compare a session with the workout's targets, add up distance and moving time, work out pace from those sums, and weight average heart rate by moving time over the runs that have it (`combineRuns` in [`shared/workoutSession.ts`](./shared/workoutSession.ts)). With a single run, use its own averages. If `matchedRuns` is missing (older servers), use `matchedRun` alone.

The runs in `GET /api/runs` stay separate. On a day with [two runs](#two-runs-in-a-day), each recorded run belongs to only one of them.

### Two runs in a day

A day is one entry of `analysis.plan[]`. A second run that day is in the entry's `secondRun`: a whole workout with its own `id`, `scheduledTime`, targets, `structure`, results, `skipped` and `athleteNotes`. It's never strength, has no `strengthAddon` or `secondRun` of its own, and its `date` is the day's. It can be earlier than the entry it's in, so sort by `scheduledTime` to show them. Rest and strength days have none.

Wherever a route takes a `workoutId`, a second run's works too. Count both in weekly totals. The day's recorded runs are shared out in the order they were run, where the totals come closest to the targets (`splitRunsBetweenWorkouts` in [`shared/workoutSession.ts`](./shared/workoutSession.ts)). In [`POST /api/sync`](#local-first-delta-sync), a second run travels inside its day's workout, so send `secondRun` back with it. Older servers and apps leave the field out.

### Skipped workouts

`skipped` in a workout lists the parts the athlete decided not to do: `main` (the workout itself), `strength` (strength added to it) and, for a race that isn't on a treadmill, `warmup` and `cooldown`. Missing means none. A skipped workout isn't missed: don't remind the athlete of it or offer to start it. Runs recorded that day aren't matched to it. Something that is done anyway counts as done.

`PATCH …/workouts/:workoutId` with `{ "skip": { "main": true } }` skips a part, and `false` plans it again and matches the day's runs again. Other parts stay as they are. Skipping a race also leaves out its warm-up and cooldown. Parts that are done can't be skipped, except a race after only its warm-up. Checking off a workout takes its skip back.

### Treadmill runs

`treadmill: true` in `analysis.plan[]` marks a run the coach put on a treadmill, because of the weather or because the athlete asked. It is missing from every other workout and never set on races. Recorded treadmill distance and pace are unreliable, so these runs are planned by time, belt speed and heart rate: `targetDistanceKm` is `0`, and `structure` steps have a `durationSeconds`, never a distance. Unlike other steps, they can have both a speed and a heart rate range; show the speed as what to set the belt to, in mph or km/h (often `minSpeedMps` equals `maxSpeedMps`). The coach gives every step a speed, but workouts the athlete builds and older plans can have steps without one: ask the athlete for it before the run starts. Steps can also have an `inclinePercent`; `0` means flat, missing means the coach gave none. Show these as treadmill runs, and leave the recorded distance and pace out when comparing the plan with what was run, unless the run's distance has been corrected via `PUT /api/run-corrections/:runId` (in which case total distance and overall average pace are exact, while per-part watch splits remain unreliable).

### Tracks and measured courses

GPS is too rough for the length of a rep, so the coach plans steps by distance only where the distance is known. A run in `analysis.plan[]` can say where to do it:

- `track: true`: a 400 m track.
- `course`: a course the athlete measured, as `{ id, name, distanceMeters, start, end, splits }`. `start` and `end` are `{ latitude, longitude }`, and each entry in `splits` also has its `meters` from the start. This is a copy, so the workout still works after the course is deleted.

At most one of `treadmill`, `track` and `course` is set. In runs with neither `track` nor `course`, every step goes by time, except the `work` step of a race, which goes by the race's distance. `targetDistanceKm` on those runs is an estimate for weekly volume, not a goal: show it as one ("~5 mi"). Plans made before this rule can still have distance steps anywhere, so keep handling them.

On a course, each distance step can start and end at marks (the start, the end and the splits). A course whose start and end are within 25 m of each other is a loop, and longer steps carry on for more laps. Any other course is run there and back, turning around at its ends (`isCourseDistance` in [`shared/courses.ts`](./shared/courses.ts)).

`POST /api/courses` takes `{ name, distanceMeters, start, end, splits?, notes? }` and returns `{ course, courses }`; `PUT` keeps the fields you leave out. `distanceMeters` is the measured length from start to end, 100 m to 50 km. Splits have to be at least 50 m from each other and from the ends. `400` has an `error` to show the athlete. The coach reads the name, length, split distances and notes, never the coordinates. Editing a course also updates its copy in upcoming workouts that aren't done, so reload reports after a `PUT`.

The athlete's 400 m tracks are in the same list, with `track: true`. To save one, send `{ name, track: true, start, splits: [{ latitude, longitude }], notes? }`, where `start` is the start line and the only split is the 200 m line. The server fills in `distanceMeters: 400`, `end` (the start) and the split's `meters: 200`. On a standard track the two lines are about 112 m apart; warn the athlete when they aren't. A saved track can't become a course, or the other way round. A workout's `track: true` doesn't say which saved track to use, so pick the nearest.

### Structured workouts

A run with distinct parts (intervals, tempo, a race with a warmup) has a `structure` in `analysis.plan[]`: an optional `warmup`, `blocks` (each a list of `steps` done `repeat` times) and an optional `cooldown`. A step lasts `durationSeconds` or `distanceMeters`, or until the athlete ends it when it has neither. It can have a pace range (`minSpeedMps`, `maxSpeedMps`) or a heart rate range (`minHeartrate`, `maxHeartrate`). Steps in blocks have a `purpose`, `work` or `recovery`. Steady runs, and plans from older servers, have no `structure`.

Optional fields, missing from older plans:

- `splitMeters` (`200` or `400`) on a distance step: how far apart to give splits. Without it, give them at a course's marks, or every mile or km elsewhere.
- `targetZone`: the zone that the step's range is. `paceE`, `paceM`, `paceT` and `paceI` are easy, marathon, threshold and interval pace by VDOT; `hrE`, `hrM`, `hrT` and `hrI` the same by max heart rate; `hrZ1` to `hrZ5` the athlete's heart rate zones. `vo2max:75-84` and `hrmax:70-80` are ranges of the athlete's own, in percent of VO2max (30 to 120) and of max heart rate (30 to 100), to a tenth. A planned step has its range too, worked out when it was put on the day, and keeps it when VDOT or heart rate changes later. Without a range the zone couldn't be worked out, so show its name. Ignore one you don't know.
- `cue`: how the step should feel, in a few words ("Hard but controlled").
- `description` on a step or a block: how to run it, in a sentence or two of plain text (up to 200 characters).
- `optional` on a block, `{ repeat, condition }`: more repeats the athlete may add on the day when `condition` holds ("you feel good"). They are on top of the block's `repeat` and not in `targetDurationMinutes` or `targetDistanceKm`, and leaving them out is never a miss.

A distance step's total target time is its `distanceMeters` divided by `maxSpeedMps` (fastest) and `minSpeedMps` (slowest). Show that instead of a pace when the step has `splitMeters` or is 3 km or shorter (`isTimedRep` in [`shared/workoutStructure.ts`](./shared/workoutStructure.ts)).

`GET /api/reports/:reportId/workouts/:workoutId/comparison` finds each part in the matched runs, from separate recordings, watch steps, lap button marks or changes in pace:

- `steps` has one entry per planned step, in order, with repeats together: `kind` (`warmup`, `work`, `recovery`, `cooldown`), `planned` (the step plus `repeat`), `pieces` (one per repeat that was run, each with `durationSeconds`, `distanceMeters`, `averageSpeedMps` and sometimes `averageHeartrate`), `completed` (required repeats that covered at least 80% of the goal), `optionalCompleted` (optional repeats that did; missing when none were added, and `pieces` can then be longer than `repeat`) and `average` (missing when none were run).
- `estimated` is true when some hard parts were found from pace alone.
- `treadmill` is `true` for a treadmill run, whether it was planned on one or any matched run was recorded indoors: don't show its pieces' distances or paces, and show planned speeds as belt speeds.
- `comparison` is `null` when the workout has no `structure` or no runs, or when its parts can't be told apart in them.

For a workout with a `structure`, don't compare the session's overall pace or heart rate with the targets: it mixes easy and hard running. Show duration and distance, then each part (`comparisonRows` in [`shared/workoutComparison.ts`](./shared/workoutComparison.ts)).

Standalone `strength` workouts and days with a `strengthAddon` can also carry an optional `strengthStructure` for Apple Watch: an optional `title`, `activity` (`traditional`, `functional` or `core`), optional `warmup` and `cooldown`, and `blocks` of `repeat` × `steps` (`purpose`: `work` or `recovery`). Timed holds and rests use `durationSeconds`; rep-based `work` steps omit it (open-ended on the watch) and carry a short `reps` label (e.g. `"10"`, `"8/leg"`), along with a short `name`. A step or a block can also have a `description` of how to do it (up to 200 characters), which older plans leave out. On a day that has both a run and a `strengthAddon`, both `structure` (for the run) and `strengthStructure` (for the add-on) can be present; completion stays tracked separately (`completed` vs `strengthCompleted`).

#### What the coach says about a workout

`description` on a workout in `analysis.plan[]` is about the whole session, as plain text in one paragraph. What goes for one set or step is in that set's or step's own `description`. Show the workout's description, then its steps with theirs (`workoutOutline` in [`shared/workoutOutline.ts`](./shared/workoutOutline.ts)).

Plans from before this have the instructions in `details` instead, as Markdown that usually lists the steps too, so show it in place of the steps. On newer plans `details` is empty. In the same way, `strengthAddon` is only the name of the added strength on newer plans, with its exercises in `strengthStructure`, and can be a whole routine in Markdown of several lines on older ones.

When you change a workout and send it back, as in [`POST /api/sync`](#local-first-delta-sync), keep the descriptions.

### Saved and ad hoc workouts

Workouts the athlete built, apart from any plan. A `WorkoutTemplate` has a `title`, a `workoutType` (any but `rest`) and optional targets, `structure` or `strengthStructure`, `treadmill`, `track` and `courseId`.

A step with a `targetZone` is saved without its range: it means the athlete's own pace or heart rate at any time, also for someone it's shared with. `PUT` drops a range that comes with one. To show it or start it by itself, work it out from the current VDOT, max heart rate and zones in `GET /api/fitness` ([`shared/targetZones.ts`](./shared/targetZones.ts)). Clients from before `targetZone` show such a step without a target.

- `GET /api/saved-workouts` → `{ workouts: [{ id, workout, createdAt, updatedAt, lastUsedAt? }] }`.
- `PUT /api/saved-workouts/:id` with `{ workout, lastUsedAt? }` creates or replaces one and returns the whole list. The client makes up the ID, so sending it again is safe. Unknown fields are dropped, and `400` says what's wrong with a workout that can't be followed.
- `DELETE /api/saved-workouts/:id` returns the list without it, also when it was already gone.

A run or strength workout started by itself has the template it was started from in `adHocWorkout`, both in `POST /api/apple-health/sync` and on the runs in `GET /api/runs`. It's never matched to a planned workout. Ad hoc strength comes in `adHocStrength` beside `runs`, as `{ date, title, … }` with the fields of a matched strength workout. `GET /api/runs/:runId/comparison` compares an ad hoc run's steps like the plan's [comparison](#structured-workouts), and is `404` for any other run.

### Planning by hand

`PUT /api/plan-days` with `{ days }` changes up to 14 days of the plan, all or none, and returns every report as `{ reports }`. Each day has a `date` (today up to 370 days ahead) and one of:

- `workout` and/or `strength`: a [saved workout's](#saved-and-ad-hoc-workouts) `workout` object, `null` to remove that part, or left out to keep it. `strength` is added to the day's run. `editing: "<workout id>"` keeps the time and notes of the workout it replaces.
- `secondRun`: the same for a [second run](#two-runs-in-a-day), on its own or along with the two above. `editing` can be its ID. On a day without a run, it becomes the day's workout, and when the day's first run is removed, the second takes its place.
- `from: "YYYY-MM-DD"`: what is planned on that day, as it was before this request. It's a move when that day changes too (with `clear`, or `from` to swap them), and otherwise a copy. The other day can be in the past. A copy gets the ranges that its zones have now.
- `clear: true`: nothing.

A step with a `targetZone` and no range gets the athlete's own range now. One that comes with a range keeps it, so editing a planned workout doesn't change the paces of its other steps.

`400` says what's wrong. Days before today and workouts already done can't change. Days in a week that has a plan go into that plan. Other weeks get a report of their own with `generatorMode: "manual"`, an empty `reviewMarkdown` and no targets, which is deleted once nothing is left in it.

Runs are normally checked off by their recordings. While none arrive (Apple Health chosen without any data, or Garmin not connected), `PATCH …/workouts/:workoutId` also takes `completed` for a run.

### Local-first delta sync

Native apps keep a local SQLite database at all times (never erasing it on pair) and sync incrementally with the server via `POST /api/sync` and content-addressed media endpoints (`GET`/`PUT /api/blobs/:hash`).

```json
{
  "cursor": 0,
  "deviceId": "<stable device ID>",
  "check": false,
  "includeHealth": true,
  "changes": { "plannedWorkouts": [], "savedWorkouts": [], "shoes": [], "courses": [], "races": [], "vdotEntries": [], "runShoes": [], "runNotes": [], "runCorrections": [], "settings": {}, "tombstones": [] }
}
```

- Every Tier 1 entity (user-authored planned workouts, saved workouts, shoes, courses, races, VDOT history, run overlays, and athlete settings) merges bidirectionally using `updatedAt` (LWW) and explicit tombstones. A row's time is when the athlete changed it, not when it was sent. Optional fields may be left out or `null`.
- A day has one planned workout. When a pushed one lands on a day that has another on the server, a workout the coach planned stays, and otherwise the newer one does. Each is a `conflicts[]` entry with the `date` and a `resolution`: `server_kept` or `client_applied`. A new one that lost comes back in `tombstones`, so delete it. One that was moved there goes back to the day it had on the server, and comes back in `upserts` with the `updatedAt` you sent, so take a row that's as new as yours. Moves and swaps in one request are looked at together, and don't conflict with each other.
- A tombstone's `deletedAt` is compared like `updatedAt`: an edit made after a deletion brings the row back, and an older one doesn't. Tombstones for activities and daily metrics only go from the server to the client (after Apple Health or Garmin data was deleted there). Delete health data with its own endpoints.
- A cursor belongs to one server's database. Start again from `0` with all rows, and without tombstones, on another server or when the returned `cursor` is lower than the one sent.
- With cursor `0` the athlete's profile is merged field by field: what one side left blank comes from the other. The merged one comes back in `upserts.settings`. Later syncs replace the whole profile, so a cleared field is cleared.
- Changing the day, type, length or steps of a workout in the coach's week drops that week's `nextWeekTargetMinutes` and `nextWeekTargetDistanceKm`.
- A finish time that `POST /api/races` would refuse is left out of its race, and a course that `POST /api/courses` would refuse isn't stored.
- Set `"check": true` for a transactional dry-run preview (used on first pair to display any date conflicts before committing).
- The server returns `{ cursor, serverTime, resetRequired?, upserts, tombstones, conflicts, serverState }` containing all Tier 1 changes, lightweight Tier 2 activity/daily-metric summaries (without 1 Hz series), and Tier 3 coach artifacts (`weeklyReviews`, `assessments`, `roadmaps`, `coachMemories`, `coachChatSessions`, `coachChatMessages`) since `cursor`.
- To remove a shoe's photo, send the shoe with `hasImage: false`, no `imageHash`, and the time it was removed in `imageUpdatedAt`. Without that time, or with one before the photo's, the server keeps the photo.
- Shoe photos sync lazily by SHA-256 content hash via `PUT /api/blobs/:hash` (binary image body, hash-verified) and `GET /api/blobs/:hash`. Uploading a blob automatically links any shoe referencing `imageHash` and queues AI shoe curation if enabled.

### The coach is optional

`settings.coachEnabled` is `false` on a fresh server, and stays on where SlopMiles was used before the setting existed. A missing field means on. While it's off, hide chat, reviews and roadmaps: nothing on the server asks an AI anything, scheduled reviews and auto-amendments don't run, and routes that need the coach (`POST /api/reviews/generate`, `POST /api/coach/chat`, applying a proposal, `POST /api/cron/weekly-review`) answer `403` with `"code": "COACH_OFF"`. What the coach wrote before stays readable, and AI CLIs can still be installed and signed in to.

`PUT /api/settings { "coachEnabled": true }` hands planning to the coach. Its next plan replaces workouts planned by hand on the days it covers, so tell the athlete first. Add `"keepPlannedWorkouts": true` to save the ones from today on to the [saved workouts](#saved-and-ad-hoc-workouts). Its first run is the Initial Assessment, however many weeks were planned by hand. Turning it off answers `409` while a review or chat reply is being written, and deletes nothing.

The weekly review has no switch of its own: it runs on schedule whenever the coach is on. `schedule.enabled` is kept for older apps and always equals `coachEnabled`; the server ignores it in a `PUT`.

## 5. Apple Health & Garmin

Apple Health (`"apple_health"`) and Garmin Connect (`"garmin"`) are the real watch data sources. Both feed the same analytics pipeline (`SyncedRun.health`, `GET /api/fitness`, strength workout auto-completion, and `tools/health.mjs` in the coach workspace) and share one real plan/review/assessment/roadmap history (`sharesHistory("apple_health", "garmin") === true`) while keeping their synced workouts and daily metrics isolated in the database. Outside production, `demo` runs are the third source, with a history of their own (see `historySourcesFor` in [`shared/dataSources.ts`](./shared/dataSources.ts)). Clients that filter reports by data source should compare with `sharesHistory`.

### `POST /api/apple-health/sync`

Uploads workouts and daily metrics (`AppleHealthSyncRequest` in `shared/types.ts`). Send history in batches: at most 200 workouts and 800 days per request, and up to 25 MB. Mark the last request of a sync `"final": true` (the default); only then does the server match runs and eligible strength workouts to plans and possibly amend last week's review. `"enable": true` switches the data source to Apple Health.

```json
{
  "enable": true,
  "device": { "id": "<stable device ID>", "name": "Runner’s iPhone", "model": "iPhone", "systemVersion": "27.0", "appVersion": "1.0 (1)" },
  "characteristics": { "dateOfBirth": "1990-05-01", "biologicalSex": "female", "heightCm": 168, "heartRateZoneStarts": [125, 139, 153, 168] },
  "workouts": [{
    "id": "<HKWorkout UUID>", "activityType": "running", "isIndoor": false,
    "startDate": "2026-12-08T12:00:00Z", "endDate": "2026-12-08T12:52:10Z", "timeZone": "America/Chicago",
    "durationSeconds": 3080, "distanceMeters": 10012, "activeEnergyKcal": 702, "elevationAscendedMeters": 48,
    "effortScore": 6, "estimatedEffortScore": 6.4, "temperatureC": 9, "humidityPercent": 71, "shoeId": "<shoe ID>",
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
- `characteristics.heartRateZoneStarts` has where the athlete's heart rate zones 2 to 5 start in Apple Health, in bpm. Time in zones then goes by them, including for past runs, while training load still goes by the maximum and resting heart rate. Leave it out when the zones can't be read, which keeps the ones from before, and send `[]` when there are none.
- Workouts are keyed by `id` and replaced when sent again. Non-running workouts (cycling, strength, yoga, …) are kept for training load and the coach, and eligible strength workouts (`traditionalStrengthTraining`, `functionalStrengthTraining`, `coreTraining`, etc. with >= 180s duration) automatically mark matching-local-date planned `strengthAddon`s (`strengthCompleted: true`, `strengthCompletionSource: 'synced_health'`) and standalone `strength` workouts (`completed: true`, `completionSource: 'synced_health'`) and take over any manual check-off or uncheck on that date. The workout also gets `matchedStrength`: the day's longest such Health workout, with `workoutId`, `activityType`, `startDate`, `endDate`, `durationSeconds` and, when recorded, `timeZone`, `activeEnergyKcal`, `averageHeartrate`, `maxHeartrate` and `effortScore` (athlete-rated, else Apple's estimate, 1–10). Strength completed this way is locked: `PATCH …/workouts/:workoutId` ignores `completed`/`strengthCompleted` for it, and clients should show the recorded start time and stats instead of the scheduled time and checkbox. Deleting the Health workout clears the completion and `matchedStrength`. Older servers may have stored an uncheck as a `manual` source with the status `false`; a Health workout on that date now completes it anyway.
- A run's optional `shoeId` is the shoe the athlete picked in the watch app. The server tags the run with it the first time the run arrives with it, unless it already has a shoe, so sending the run again never undoes a shoe changed or cleared through `/api/runs/:runId/shoe`. An unknown shoe is ignored, and older servers ignore the field.
- A day's `sleep`, `respiratoryRate` and `wristTemperatureC` belong to the night ending that morning.
- The response is `AppleHealthSyncResponse`: `{ ok, status, settings, upserted: { workouts, runs, days }, deleted, updatedReports?, autoAmendmentStarted? }`. `400` means the body was invalid, and `409` that another device uploads (see below).

### One uploading device

Only one device uploads at a time: a day's metrics are replaced as a whole, so two devices would overwrite each other's.

- Send `device.id`, an ID that is unique to the device and stays the same, with **every** sync request (on iOS, `identifierForVendor`). The first device to upload becomes the uploader. A device that sends no ID is recognized by its bearer session instead; with `AUTH_DISABLED=true` and no ID it can upload only while no uploader is recorded.
- Any other device gets `409` with `{ "error", "code": "HEALTH_OTHER_DEVICE" }` and nothing from the request is stored. Turn uploads off on that device rather than retrying.
- To switch devices, ask the athlete, then send `"takeOver": true` with every request of that sync. The previous device gets the `409` from then on.
- `status.uploader` (`{ id?, name? }`) is the current uploader. It is missing when there is none: before the first upload, after `disable` or deleting the data, or once that device is signed out. **Delete all data** keeps it.

### Status, turning it off, deleting data

- `GET /api/apple-health/status` → `{ status: AppleHealthStatus }` (also in `GET /api/settings` as `appleHealth`). When `workoutsCount` and `dailyMetricsCount` are both 0 after the phone uploaded before (for example after **Delete all data**), upload the full history again.
- `POST /api/apple-health/disable` switches to demo data where it is available (not in production, where Apple Health stays the source). Uploaded data stays; the phone should stop uploading, and another device can start. Send `{ "deviceId" }`: a request from a device that isn't the uploader changes nothing.
- `DELETE /api/apple-health/data` turns Apple Health off (as `disable` does) and deletes uploaded workouts, daily metrics, device information, health characteristics, projected runs and their matches. Plans, written reviews and their historical totals stay. Stop uploads on the phone before deleting. The response includes `{ ok, status, settings, deleted: { workouts, dailyMetrics, runs } }`.
- Sync requests with `enable: true` require at least one stored workout or day of metrics after processing the batch. An empty activation returns `400` and leaves the current source unchanged.
- `PUT /api/settings { "dataSource": "apple_health" }` works only after something was uploaded.
- `PUT /api/settings { "dataSource": "garmin" }` works once Garmin is connected or has synced data.
- Synthetic `demo` data is disabled in production (`NODE_ENV=production`; `settings.demoDataAvailable` is `false`). Selecting or querying `demo` in production returns `400`.

### Garmin Connect

Garmin Connect sync runs server-side (no companion app required), and is manageable from both the web app and the iOS app. It uses Garmin's official, read-only [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/). The athlete creates an API key at `https://connect.garmin.com/app/settings/personalApiToken` and enters it in the app. The server stores the key in SQLite and never returns it.

- `GET /api/garmin/status` → `{ status: GarminStatus }` (also included in `GET /api/settings` as optional `garmin`).
- `POST /api/garmin/connect` takes `{ apiKey, enable? }`, checks the key with Garmin, stores it, and makes Garmin the data source unless `enable` is `false`. Returns `{ ok, status, settings }`. Follow it with a sync.
- `POST /api/garmin/sync` takes optional `{ fullHistory?: boolean }`, pulls activities (with series and laps from the watch's recording for recent runs; GPS coordinates are never stored), follows deletions made on Garmin, and daily metrics (sleep stages, overnight RMSSD HRV, resting HR, Body Battery, stress, VO2max, weight), reconciles plan matches, and returns `{ ok, synced: { workoutsUpserted, runsUpserted, dailyMetricsUpserted }, status, settings, updatedReports?, autoAmendmentStarted? }`.
  If Garmin rate-limits a sync partway, it keeps what it got, still returns `ok`, and explains in `status.lastSyncError`; the next sync fills in the rest.
- `POST /api/garmin/disconnect` deletes the stored API key (keeping synced history) and returns `{ ok, status, settings }`.
- `DELETE /api/garmin/data` deletes all Garmin workouts, daily metrics and projected runs stored on the server without affecting Apple Health data or Garmin Connect, and switches `dataSource` away from `garmin` so they don't sync straight back. The API key stays (`{ ok, deleted, status, settings }`).
- Errors: `429` when Garmin rate-limits, `502` when Garmin is unreachable or failing, `400` for a rejected API key, and `401` with `"code": "garmin_session_expired"` when the key expired or was deleted (`connected` is then `false`; show the connect form). That `401` has no `"AUTH_REQUIRED"` code: the SlopMiles token is still good.

## 6. Push notifications

The server sends the same notifications to browsers (Web Push) and native apps (APNs): workout reminders before each workout's scheduled time, weekly reviews and plan updates, assessments, and coach replies that weren't read as they arrived. Android/FCM is not supported yet.

### `GET /api/push/status`

```json
{
  "vapidPublicKey": "B…",
  "config": { "workoutsEnabled": true, "workoutLeadMinutes": 30, "weeklyReviewsEnabled": true, "assessmentsEnabled": true, "chatRepliesEnabled": true },
  "subscriptions": [
    { "id": "…", "endpoint": "apns:…", "endpointHost": "APNs (sandbox)", "label": "iPhone app", "kind": "apns",
      "createdAt": "…", "updatedAt": "…", "lastSentAt": "…", "lastError": "…" }
  ],
  "apns": { "configured": true, "relay": true }
}
```

- `subscriptions` lists every device, browsers (`kind: "web"`) and phones (`kind: "apns"`). A native device's `endpoint` is `apns:<id>`; the server never returns device tokens.
- `apns.configured` is false until the server has an APNs key (DEPLOY.md). `apns.error` says what is wrong with the configuration. Servers without native push omit `apns`.
- `apns.relay` is true when the server can send through the push relay, which needs no key. Servers from before that omit it.
- `PUT /api/push/config` takes a partial `config` and returns `{ config, settings }`. The preferences apply to every device and also appear in `GET /api/settings` as `notifications`.

### `POST /api/push/apns/register`

```json
{ "deviceToken": "<hex token from didRegisterForRemoteNotificationsWithDeviceToken>", "bundleId": "app.slopmiles.ios", "environment": "development" }
```

- `environment` is `development` for builds signed with a development profile (Xcode), which get APNs sandbox tokens, and `production` for TestFlight, Ad Hoc and App Store builds. If the guess is wrong, the server retries the other environment once and remembers the right one.
- `relay` is optional: `{ "url": "https://push.slopmiles.com", "credential": "…", "encryptionKey": "<base64 of 32 random bytes>" }`. With it, the server sends to this device through the push relay (below), whether or not it has an APNs key. Registering again without it goes back to sending straight to APNs. `url` must be `https://` on a public hostname.
- `bundleId` is used as the APNs topic. `label` is optional; it defaults to the bearer session's label.
- Registering the same token again updates the device. The response is `201 { device, subscriptions, apns }`, where `device.id` identifies this phone in `subscriptions`.
- The device belongs to the bearer session that registered it. Revoking that session (sign-out, **Settings → Connection**, `npm run auth:link -- --revoke-all`) removes it.
- iOS can hand out a new token (after a restore or reinstall). Call `registerForRemoteNotifications` on each launch, and when the token changes, unregister the old one and register the new one.

`POST /api/push/apns/unregister` with `{ "deviceToken": "…" }` (or `{ "id": "…" }`) stops notifications to the phone. `POST /api/push/test` with `{ "id": "…" }` sends a test notification to that device, or to every device when the body is empty. `DELETE /api/push/subscriptions/:id` removes any device.

### Push relay

Only the team that signs an app can push to it. The App Store and TestFlight app therefore registers through a relay (`push-relay/`) that holds that team's key:

1. `POST https://push.slopmiles.com/register` with `{ "deviceToken": "…", "bundleId": "app.slopmiles.ios", "environment": "production" }` answers `{ "ok": true }`. The credential comes in a notification to the device, as `relayCredential` beside `aps`. Take it in `userNotificationCenter(_:willPresent:)` and don't show that notification. This needs permission for notifications, and the app in front.
2. Make a random 32-byte key, and keep it where a Notification Service Extension can read it.
3. Register with the server, with both in `relay`.

Errors are `{ "error": "<code>" }`: `403 unsupported_app` or `unsupported_environment` (this relay doesn't serve the build), `410 unregistered`, `429 rate_limited`, and `502 apns_unavailable` or `misconfigured`.

These notifications have a placeholder alert, `mutable-content: 1` and an `encrypted` string: base64url of nonce (12 bytes), ciphertext and tag (16 bytes), AES-256-GCM with the additional data `slopmiles-push-v1`. The plaintext is JSON with `title`, `body`, `url`, `tag` and `category`, which mean the same as below.

### Notification payload

```json
{
  "aps": { "alert": { "title": "Today's Workout (7:00 AM): Tempo", "body": "Starts in 30 min · 55 min · 6.2 mi" }, "sound": "default", "thread-id": "workout" },
  "url": "/?date=2026-12-08",
  "category": "workout",
  "tag": "slopmiles-workout-2026-12-08"
}
```

- `category` is `workout`, `weekly_review`, `assessment`, `chat` or `test`. `tag` is also the `apns-collapse-id`, so an updated notification replaces the earlier one. A coach reply's tag is `slopmiles-chat-<sessionId>`: remove delivered notifications with it once the chat has been read.
- `url` is the web app's route for the notification: `/?date=YYYY-MM-DD` (a day on Training), `/reviews`, `/roadmap?assessment=<id>`, `/chat?session=<id>` (a chat) or `/settings/notifications`. Native clients map it to their own screens.

## Plain HTTP on the LAN

Most installs serve plain `http://` (LAN IP or Tailscale MagicDNS name), so the app has to allow cleartext traffic to them:

- **iOS:** set `NSAppTransportSecurity` → `NSAllowsLocalNetworking = YES`. That covers local IPs and `.local` names. A Tailscale MagicDNS hostname over HTTP needs an `NSExceptionDomains` entry, or use Tailscale HTTPS (`tailscale serve`). iOS also shows a Local Network permission prompt, so include `NSLocalNetworkUsageDescription`.
- **Android:** allow cleartext with a `network_security_config` (or `usesCleartextTraffic`) scoped as tightly as the app allows.
