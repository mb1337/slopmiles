# SlopMiles — Running Workouts, Plans and an Optional AI Coach

Build a run or strength workout on your iPhone and start it on Apple Watch. That's all you need: no account, server or AI. Add more if you want it:

1. **The iPhone & iPad app alone**: single workouts, saved workouts, weeks you plan yourself, and your runs, shoes and races — stored locally in native SQLite and synced between your iPhone and iPad via private iCloud (`CKSyncEngine`). See [`ios/README.md`](ios/README.md).
2. **Your own server**: the web app, Garmin Connect, offline-first delta sync across devices, and optional AI coaching. See [DEPLOY.md](./DEPLOY.md).
3. **An AI coach on that server**, off until you turn it on: it reviews your weeks, plans the next ones and answers questions, using a local AI CLI (**Antigravity CLI (`agy`)**, **OpenAI Codex CLI (`codex`)**, **Claude Code (`claude`)**, or **Pi Agent (`pi`)**).

You can start on iPhone and iPad with iCloud and connect a server later: the app syncs your local database with the server without erasing local storage, and keeps everything locally if you ever disconnect.

## Features

- **Single workouts, with no server or AI**: install the iOS app, build a run or strength workout (or pick a ready-made one) and start it on Apple Watch. A step can target a zone: easy, marathon, threshold or interval by your VDOT or max heart rate, heart rate zones 1 to 5, or your own range in percent of VO2max or max heart rate. A zone is saved and shared by its name, not as the numbers it stands for: putting the workout on a day or starting it uses the VDOT and heart rate of that moment, and of whoever does it. Days already planned keep their targets. The max is estimated from your runs and age unless you enter your own in Settings. Save the ones you like, and share them as plain JSON files.
- **Weeks you plan yourself, if you like**: put workouts on days, move them, copy last week, and share or import a week as a JSON file. Your runs are checked off against them, on the phone alone or, with a server, in the web app too (**Workouts** and **Training**).
- **Apple Health (via the iOS app) & Garmin Connect (server-side sync)**:
  - **Apple Health**: Turn on **Upload from This iPhone** in the iOS app (Settings → Connection) and the phone uploads every workout with heart rate, pace, power, running form and altitude series, plus sleep stages, HRV, resting HR, VO2max and other daily metrics, and new workouts sync in the background. GPS routes stay on the phone: the iOS app draws them on a map, and the server and web app never get them.
  - **Garmin watches**: Create an API key on [Garmin Connect](https://connect.garmin.com/app/settings/personalApiToken) and paste it in during the web app's onboarding or under **Settings → Connection**. SlopMiles uses Garmin's official [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api/), so it never sees your Garmin password. In the background it pulls runs (with heart rate, pace, power, running dynamics, and laps — never GPS coordinates), strength/cross-training workouts, and daily wellness metrics (sleep stages, overnight RMSSD HRV, resting HR, Body Battery, stress, VO2max, and weight). Keys last up to a year, and Garmin emails you before one expires. The API is read-only, so planned workouts can't be sent to a Garmin watch.
  - **Strava uploads**: The iOS app can send the runs and strength workouts you record with the SlopMiles watch app to your Strava, with their route, heart rate, cadence and a short list of the steps you did. It only uploads: nothing is read from Strava. Signing in goes through a small [sign-in service](DEPLOY.md#9-strava-uploads-for-whoever-distributes-the-ios-app).
  - Apple Health and Garmin share the same real training history, so switching watches preserves all your plans, reviews, assessments, and roadmaps while keeping each source's health data isolated.
  - The coach gets `tools/health.mjs`: readiness against your 28-day baselines, HR zones (your own from Apple Health on iOS 27, else estimated) and intensity mix, TRIMP training load (fitness, fatigue, form, acute:chronic ratio), per-mile/km splits and watch laps, aerobic decoupling and efficiency trends, and running dynamics.
  - Built-in demo runs mode for local development and testing without a watch (disabled in production).
- **AI Weekly Coach, optional (via `agy`, `codex`, `claude`, or `pi` CLI)**:
  - Off on a new server until you turn it on in onboarding or **Settings → Coach**, and nothing is sent to an AI while it's off. Turning it on lets its plans replace workouts you planned on the same days, and offers to save those to your library first. Turning it off deletes nothing.
  - Supports the local **Antigravity CLI (`agy`)**, **OpenAI Codex CLI (`codex`)**, **Claude Code (`claude`)**, and **Pi Agent (`pi`)** — auto-detects already-installed harnesses or lets you install and update SlopMiles-managed copies right from first-run onboarding and **Settings → Coach** (leaving Homebrew, Nix, mise, and other package-manager installs to you). `agy`, `codex`, and `claude` need no API key when signed in via your account; `pi` works with any provider it's signed in to (OpenRouter, Anthropic, OpenAI, Gemini, and more).
  - Follows your free-text **Coaching Style & Philosophy**, periodizes around your **Race Calendar**, and programs **Strength & Stability** routines using only the equipment you list.
  - Optional profile fields: general goal, run days per week, and preferred long run day can all be left blank for the coach to decide.
  - Set **Where You Run** in Settings and the coach checks the week's forecast there before planning, using the web search built into `agy` and `codex` (no weather API key or MCP server needed). Leave it blank to plan without weather.
  - When the weather is bad, or when you ask in chat, the coach puts a run on the **treadmill**: planned by time, belt speed, incline and heart rate, and judged without the distance and pace a watch guesses on a treadmill.
  - The coach says when a workout belongs on a **track**, and can pick one of your **measured courses**: stretches you measured yourself. Save both in **Settings → Profile** by GPS coordinates: the start and 200 m lines of a track, or the start, end and any split marks of a course. Only runs on a track or a course (and races) go by distance. All others go by time, and the distance shown for them is an estimate.
- **Coach Chat, Proposals & Memories**:
  - Multi-session AI coach chat with access to your runs, plans, roadmaps, and VDOT history. Changes to workouts, races, run corrections, or roadmaps arrive as reviewable proposals you can apply or discard, alongside persistent coach memories. While the coach works, the chat shows what it is looking at and the reply as it is written (step by step with `codex`; `pi` shows only the reply), and a Stop button ends the run and hands your message back. The coach cleans up memories that stop being useful, in chat and in weekly reviews; you can restore them in Settings → Coach.
- **Multi-Week Assessments & Macrocycle Roadmaps**:
  - Generates an Initial Assessment and periodized multi-phase training roadmap around your goal races, with target-versus-logged volume charts and automatic reassessment as macrocycles wrap up.
- **Review-Day Aligned Weekly Plans, Races, Fitness & Shoes**:
  - 7-day plans run from your configured **Week Starts** day (Profile), and the weekly review runs the night before (e.g., Monday start → Sunday night review → Monday–Sunday plan), calculated in your configured timezone, with coach follow-up questions that can amend the week's plan.
  - Once every workout of the current week is done, Training offers **Run Review & Next Plan** to review the week and plan the next one early. The scheduled review then amends that review with any runs logged since, instead of reviewing the week twice.
  - The **Races** tab shows your **VDOT**, the race times it predicts, and your upcoming races against their goals. Add a race's finish time once you've run it (SlopMiles suggests one from the matching run), and update your VDOT from it in one tap. The coach sees your results too.
  - Below the races are your fitness trends from Apple Health or Garmin: fitness and fatigue, easy versus hard running, endurance (pace drift on easy runs), and watch VO2max next to your VDOT.
  - Per-run **Shoe** mileage tracking with photo uploads. When the AI coach is enabled, a small model from your AI CLI reads each photo and fills in the brand, model, notes and accent color you leave blank; what you typed stays. In the iOS app, tell Siri "Link my Pegasus to my run in SlopMiles".
- **First-Run Onboarding, Exports, Push Notifications & Themes**:
  - Guided first-run setup synced across web and iOS, workout completion checklist, Markdown copy, `.ics` calendar export, Web Push (PWA) and native iOS (APNs) notifications (workouts, reviews, assessments and coach replies), dots for unread reviews, assessments and replies, offline current-week PWA support, and 6 switchable theme colors with matching mascot, favicon & iPhone app icon.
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

- **AI Coach** (optional): Uses your local **Antigravity CLI (`agy`)** (Google AI Pro), **OpenAI Codex CLI (`codex`)** (ChatGPT sign-in or `OPENAI_API_KEY`), **Claude Code (`claude`)** (`claude auth login` or `CLAUDE_CODE_OAUTH_TOKEN`), or **Pi Agent (`pi`)** (`pi auth login <provider>` or a provider API key such as `OPENROUTER_API_KEY`). Switch providers, configure CLI paths, and pick your review and chat models (plus reasoning effort, Claude effort, or pi thinking level) in **Settings → Coach**, or pick models directly in **Chat**. Unlike `agy`, `codex`, and `claude`, `pi` has no built-in sandbox, so its coaching turns run with the server's user permissions.
- **Run checks (optional)**: Set `GEMINI_DECISIONS_API_KEY` in `.env` to a Gemini API key to turn on two quick checks by Google's [Decisions API](https://aistudio.google.com/docs/decisions-api). One skips rewriting last week's review when a run edit is too minor to change the coaching. The other shows how hard a finished run was compared with its plan. They send run details, including heart rate, notes, and descriptions, to Google. Google uses free-tier data to improve its products, so use a key with billing turned on. A Google AI Pro subscription doesn't include API access, but its monthly Google Cloud credits can pay for a billed key.
- **Runs**: Add a **Garmin Connect** API key in the web app's onboarding or **Settings → Connection**, or install the iOS app from [`ios/`](./ios), pair it with **Pair Mobile App**, and turn on **Upload from This iPhone** in its Settings → Connection. Until then, development builds can use **Demo Runs** (Settings → Connection).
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

A native SwiftUI app for iPhone and iPad (iOS 26 or later) lives in [`ios/`](./ios) — see [ios/README.md](./ios/README.md) to build it and pair it with your server. It comes with an Apple Watch app (watchOS 26 or later) that runs you through the plan by splits, effort and belt settings, with no live pace, leads you through strength workouts set by set, and shows either live on the iPhone, for a phone on the treadmill. Either can be started from the iPhone too.

## Security Notes

SlopMiles is a single-user app meant to run on your own LAN or tailnet. It is not hardened for the public internet:

- Keep the server (port `3001`) off the internet.
- Leave authentication on (`AUTH_DISABLED` unset) for anything other than local development.
- Your AI CLI sign-ins and training data live in `./data`, `./agy-home`, `./codex-home`, `./pi-home` and `./claude-home`. All are gitignored; never commit them or your `.env`.
- The AI coach runs a local agent CLI. `agy`, `codex`, and `claude` run sandboxed (Claude Code runs in auto permission mode, inside its command sandbox where that can run; see [DEPLOY.md](./DEPLOY.md#agent-sandbox-in-docker) for Docker); `pi` does not, so it runs with the server's permissions.

## License

[MIT](./LICENSE)
