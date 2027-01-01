# SlopMiles Agent Guidelines

## Browser Support & Deployment Policy
- **Target Audience:** Single-user self-hosted app accessed over local LAN (`http://`) or Tailscale (`http://` or `https://`).
- **Browser Support:** Modern evergreen browsers only (Chrome, Safari, Firefox, Edge latest). Baseline Newly Available features (e.g., `light-dark()`, `popover`, `field-sizing: content`, `<dialog>.showModal()`, CSS `:has()`, `dvh`/`svh`, ES2024) are safe to use without heavy polyfills. Use lightweight CSS `@supports` or progressive enhancement when a feature has limited cross-browser availability (such as CSS Anchor Positioning or `<input type="checkbox" switch>`).
- **HTTP-LAN Compatibility:** Do not force `Secure`-only cookies (`__Host-` prefix), `Strict-Transport-Security`, or CSP `upgrade-insecure-requests` on plain HTTP requests. Keep clipboard copy helpers resilient when `navigator.clipboard` is unavailable on non-HTTPS LAN origins.

## Native Client API Compatibility
- A native companion app consumes `/api` with `Authorization: Bearer <token>` (contract: `MOBILE_API.md`). Keep every `/api` route working for bearer-authenticated requests; never make one depend on cookies, `Origin`, or browser-only headers.
- The iOS app (`ios/SlopMiles`) is local-first: it keeps its own native Swift SQLite database (`ios/SlopMilesShared/SQLiteConnection.swift`, `ios/SlopMiles/Storage/LocalDatabase.swift`, `LocalTrainingStore.swift`) inside the App Group container (`slopmiles.db` backed up + `health/health_cache.db` excluded from backup + content-addressed `blobs/`). Without a server it syncs iPhone ↔ iPad via CloudKit (`CKSyncEngine`); when paired with a server it switches mutually exclusively to server delta sync (`POST /api/sync` + `/api/blobs/:hash`, contract in `shared/sync.ts`).
- When a change to an `/api` response shape or endpoint would break an older native client (renamed/removed fields, changed semantics), bump `API_VERSION` in `shared/apiVersion.ts` and update `MOBILE_API.md`. Additive changes need no bump.

## Hit Every Surface
The most common defect is a change that works on the path you tested and is missing everywhere else. Before calling a change done, walk this list and say which entries applied:
- **Clients.** Web (including the installed PWA and its offline current-week cache), the iOS app (`ios/SlopMiles`) with a server and without one, the iOS widget (`ios/SlopMilesWidget`), and the extension that decrypts relayed notifications (`ios/SlopMilesNotifications`). An `/api` change follows the native API rules above.
- **Entry points.** Settings, Coach Chat, Training/Reviews, push notifications (Web Push, and APNs both directly and through `push-relay/`), and the scheduler (weekly review, auto-amendments, workout reminders). Fixing one is not fixing the feature.
- **Coach providers.** Codex, Claude Code, Pi and Antigravity each need a decision, even if it is "not supported here". Declare only what a CLI enforces: never claim a sandbox or permission limit it doesn't have.
- **Data sources.** Apple Health, Garmin Connect, and demo runs.
- **Reverse states.** Every way in needs a way out and a way to see it (apply/discard, check/uncheck, enable/disable). A one-way door is a bug.
- **Docs.** README, DEPLOY.md and MOBILE_API.md stay accurate.

## Coach CLIs
- Spawn coach CLIs through `spawnCliProcess`/`runCliCommand` in `server/services/cliRuntime.ts`, never `spawn` directly: they run in their own process group so timeouts and shutdown stop everything they started.
- Status probes (sign-in, versions, model lists) must stay passive: never start a run, MCP servers, hooks or a login flow.
- Update a CLI only through an installer SlopMiles provably owns (judged from the real executable path); leave package-manager installs to the user.
- A spent allowance or quota surfaces as `CoachUsageLimitError` (`server/services/usageLimits.ts`) with the reset time when the CLI gives one; don't report it as a generic failure or retry it before the reset.
- Parser tests replay real output in `tests/fixtures/cli/`. When a CLI's output format changes, re-record with `npm run fixtures:record -- <cli>` and read every fixture before committing it.

## Evals
`evals/` runs real coach models against the real prompts and grades the plans. Before changing what the coach sees (prompts, `server/workspaceTools`, coach skills, output schemas), read [evals/README.md](evals/README.md) and run the cases the change touches. When fixing a coach behavior, add a case that fails before the fix.

## Tests
- Proof is not a permanent test. Every fix needs proof (a repro, a temporary test, a screenshot), but commit a new test only when it catches a realistic regression that types and existing tests miss, **and** users would hit it or it guards a high-consequence area: auth and secrets, data loss, stuck or lost coach runs, the native API contract, migrations, or provider protocol parsing.
- Leave out what types already guarantee, trivial logic, mock-call mirrors, and cosmetic tweaks (copy, ordering, scroll, focus, layout). Use before/after screenshots as proof for those.
- Extend before you add: put a new case in the existing test file or table for that area rather than a new file for one bug.
- Never run tests, evals or scripts against `data/` (the real database): tests use a temp `DATA_DIR` (`tests/setup.mjs`) and evals keep their own under `--out`.
