# SlopMiles — Weekly Strava & AI Running Coach

A personal full-stack web app that automatically reviews your weekly Strava or Apple Health runs and uses a local AI CLI (**Antigravity CLI (`agy`)**, **OpenAI Codex CLI (`codex`)**, **Claude Code (`claude`)**, or **Pi Agent (`pi`)**) to generate an interactive 7-day training plan.

## Features

- **Strava Live Integration (REST API v3)**:
  - OAuth 2.0 (`read,activity:read_all`) with automatic 6-hour token refresh, per-run splits & notes, an on-demand **Sync Strava** button, and a fresh fetch before every review.
  - Optional **instant sync**: a tiny public webhook relay (`relay/`) receives Strava push events and forwards them to your LAN-only server, so new runs appear within a minute — see [DEPLOY.md](./DEPLOY.md#8-strava-instant-sync-optional-webhook-relay).
  - Built-in demo runs mode for local development and testing without hitting Strava (disabled in production).
- **Apple Health (via the iOS app)**:
  - Turn on **Apple Health** in the iOS app (Settings → Connection) to use your Apple Watch workouts instead of Strava. The phone uploads every workout with heart rate, pace, power, running form and altitude series, plus sleep stages, HRV, resting HR, VO2max and other daily metrics, and new workouts sync in the background.
  - The coach gets `tools/health.mjs`: readiness against your 28-day baselines, HR zones and intensity mix, TRIMP training load (fitness, fatigue, form, acute:chronic ratio), per-mile/km splits and watch laps, aerobic decoupling and efficiency trends, and running dynamics. Your plans and reviews carry over when you switch between Strava and Apple Health.
- **AI Weekly Coach (via `agy`, `codex`, `claude`, or `pi` CLI)**:
  - Supports the local **Antigravity CLI (`agy`)**, **OpenAI Codex CLI (`codex`)**, **Claude Code (`claude`)**, and **Pi Agent (`pi`)** — auto-detects already-installed harnesses or lets you install and update SlopMiles-managed copies right from first-run onboarding and **Settings → Coach** (leaving Homebrew, Nix, mise, and other package-manager installs to you). `agy`, `codex`, and `claude` need no API key when signed in via your account; `pi` works with any provider it's signed in to (OpenRouter, Anthropic, OpenAI, Gemini, and more).
  - Follows your free-text **Coaching Style & Philosophy**, periodizes around your **Race Calendar**, and programs **Strength & Stability** routines using only the equipment you list.
  - Optional profile fields: general goal, run days per week, and preferred long run day can all be left blank for the coach to decide.
  - Set **Where You Run** in Settings and the coach checks the week's forecast there before planning, using the web search built into `agy` and `codex` (no weather API key or MCP server needed). Leave it blank to plan without weather.
  - When the weather is bad, or when you ask in chat, the coach puts a run on the **treadmill**: planned by time, belt speed, incline and heart rate, and judged without the distance and pace a watch guesses on a treadmill.
- **Coach Chat, Proposals & Memories**:
  - Multi-session AI coach chat with access to your runs, plans, roadmaps, and VDOT history. Changes to workouts, races, run corrections, or roadmaps arrive as reviewable proposals you can apply or discard, alongside persistent coach memories.
- **Multi-Week Assessments & Macrocycle Roadmaps**:
  - Generates an Initial Assessment and periodized multi-phase training roadmap around your goal races, with target-versus-logged volume charts and automatic reassessment as macrocycles wrap up.
- **Review-Day Aligned Weekly Plans, Race Calendar, Shoes & VDOT**:
  - 7-day plans run from your configured **Week Starts** day (Profile), and the weekly review runs the night before (e.g., Monday start → Sunday night review → Monday–Sunday plan), calculated in your configured timezone, with coach follow-up questions that can amend the week's plan.
  - Interactive monthly **Races** calendar (date, distance, optional race name, goal time, and notes) with countdown ticker, per-run **Shoe** mileage tracking with photo uploads, and **VDOT** fitness tracking & pace tables.
- **First-Run Onboarding, Exports, Push Notifications & Themes**:
  - Guided first-run setup synced across web and iOS, workout completion checklist, Markdown copy, `.ics` calendar export, Web Push (PWA) and native iOS (APNs) notifications, offline current-week PWA support, and 6 switchable theme colors with matching mascot & favicon.
- **Weekly Automation & Docker Deployment**:
  - Built-in `node-cron` weekly scheduler + external webhook (`POST /api/cron/weekly-review`). If a scheduled review hits the coach CLI's usage limit, SlopMiles sends a notification and retries automatically after the limit resets.
  - Zero-dependency local SQLite persistence (`node:sqlite`).
  - Production `Dockerfile`, `docker-compose.yml`, and prebuilt GHCR images (`docker-compose.prod.yml`) for self-hosting on a local-network Ubuntu server, with seccomp and AppArmor profiles so coach CLIs can run their own sandboxes — see [DEPLOY.md](./DEPLOY.md).

## Local Development

Requires **Node.js 22.15+** (Node 24 recommended, matching Docker; uses built-in `node:sqlite`).

```bash
npm install
cp .env.example .env
npm run dev
```

Generate a one-time magic login link in another terminal:

```bash
npm run auth:link
```

Open the printed login URL (or open `http://localhost:5173` and paste the manual code). Useful CLI flags: `--url <base-url>`, `--ttl <minutes>`, `--label "My iPhone"`, `--list-sessions`, `--revoke-all`. Set `AUTH_DISABLED=true` in `.env` if you want to skip login during local development.

- **AI Coach**: Uses your local **Antigravity CLI (`agy`)** (Google AI Pro), **OpenAI Codex CLI (`codex`)** (ChatGPT sign-in or `OPENAI_API_KEY`), **Claude Code (`claude`)** (`claude auth login` or `CLAUDE_CODE_OAUTH_TOKEN`), or **Pi Agent (`pi`)** (`pi auth login <provider>` or a provider API key such as `OPENROUTER_API_KEY`). Switch providers, configure CLI paths, and pick your review and chat models (plus reasoning effort, Claude effort, or pi thinking level) in **Settings → Coach**, or pick models directly in **Chat**. Unlike `agy`, `codex`, and `claude`, `pi` has no built-in sandbox, so its coaching turns run with the server's user permissions.
- **Run checks (optional)**: Set `GEMINI_DECISIONS_API_KEY` in `.env` to a Gemini API key to turn on two quick checks by Google's [Decisions API](https://aistudio.google.com/docs/decisions-api). One skips rewriting last week's review when a run edit is too minor to change the coaching. The other shows how hard a finished run was compared with its plan. They send run details, including heart rate, notes, and descriptions, to Google. Google uses free-tier data to improve its products, so use a key with billing turned on. A Google AI Pro subscription doesn't include API access, but its monthly Google Cloud credits can pay for a billed key.
- **Strava API Setup**:
  1. Create a personal app at [strava.com/settings/api](https://www.strava.com/settings/api) with **Authorization Callback Domain** set to `localhost` (or your server's LAN IP/hostname).
  2. Open **Settings → Connection**, enter your **Client ID** and **Client Secret**, and click **Authorize with Strava** (or **Copy Auth URL** to authorize in Chrome/Safari).
  3. Click **Test Strava Connection** to confirm your runs load cleanly.
- **Tests, CLI Fixtures & Evals**:
  - `npm test` runs unit tests and eval grader checks against an isolated temp `DATA_DIR` (never touching `./data`); `npm run typecheck` checks client, server, and eval TypeScript.
  - `npm run fixtures:record -- <cli>` re-records scrubbed real CLI output fixtures in `tests/fixtures/cli/` for parser regression tests.
  - `npm run eval:weekly-review` runs real coach models against weekly-review test cases — see [evals/README.md](./evals/README.md).

## Production Build & Docker Deployment

Local production build:

```bash
npm run build
npm start
```

For containerized deployment on a local-network Ubuntu server, see [DEPLOY.md](./DEPLOY.md).

## Native Companion App API

Native clients pair with a one-time login code and call the same `/api` routes with a bearer token. See [MOBILE_API.md](./MOBILE_API.md) for the pairing flow, `GET /api/meta` version handshake, and API conventions.

A native SwiftUI iOS app lives in [`ios/`](./ios) — see [ios/README.md](./ios/README.md) to build it and pair it with your server.

## Security Notes

SlopMiles is a single-user app meant to run on your own LAN or tailnet. It is not hardened for the public internet:

- Keep the main server (port `3001`) off the internet. The only component meant to be publicly reachable is the optional Strava webhook relay in `relay/`.
- Leave authentication on (`AUTH_DISABLED` unset) for anything other than local development.
- Your Strava tokens, AI CLI sign-ins and training data live in `./data`, `./agy-home`, `./codex-home`, `./pi-home` and `./claude-home`. All are gitignored; never commit them or your `.env`.
- The AI coach runs a local agent CLI. `agy`, `codex`, and `claude` run sandboxed (Claude Code runs in auto permission mode, inside its command sandbox where that can run; see [DEPLOY.md](./DEPLOY.md#agent-sandbox-in-docker) for Docker); `pi` does not, so it runs with the server's permissions.

## License

[MIT](./LICENSE)
