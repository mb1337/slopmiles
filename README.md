# SlopMiles — Weekly Strava & AI Running Coach

A personal full-stack web app that automatically reviews your weekly Strava runs and uses a local AI CLI (**Antigravity CLI (`agy`)** or **OpenAI Codex CLI (`codex`)**) to generate an interactive 7-day training plan.

## Features

- **Strava Live Integration (REST API v3)**:
  - OAuth 2.0 (`read,activity:read_all`) with automatic 6-hour token refresh, per-run splits & notes, 15-minute dashboard auto-sync cache, and an on-demand **Sync Strava** button.
  - Optional **instant sync**: a tiny public webhook relay (`relay/`) receives Strava push events and forwards them to your LAN-only server, so new runs appear within a minute — see [DEPLOY.md](./DEPLOY.md#8-strava-instant-sync-optional-webhook-relay).
  - Built-in demo runs mode for local testing without hitting Strava.
- **AI Weekly Coach (via `agy` or `codex` CLI)**:
  - Supports both the local **Antigravity CLI (`agy`)** and **OpenAI Codex CLI (`codex`)** — switch providers anytime in **Settings → Strava & AI** with no API key required when signed in via your account.
  - Follows your free-text **Coaching Style & Philosophy**, periodizes around your **Race Calendar**, and programs **Strength & Stability** routines using only the equipment you list.
  - Optional profile fields: general goal, run days per week, and preferred long run day can all be left blank for the coach to decide.
- **Review-Day Aligned Weekly Plans & Race Calendar**:
  - 7-day plans automatically align to start the day after your configured **Review Day** (e.g., Sunday review → Monday–Sunday plan), calculated in your configured timezone.
  - Interactive monthly **Races** calendar (date, distance, optional race name, goal time, and notes) with Dashboard countdown ticker and race-aware planning.
- **Interactive Dashboard, Exports & Themes**:
  - Workout completion checklist, Markdown copy, `.ics` calendar export, multi-week volume history, and 6 switchable theme colors with matching mascot & favicon.
- **Weekly Automation & Docker Deployment**:
  - Built-in `node-cron` weekly scheduler + external webhook (`POST /api/cron/weekly-review`).
  - Zero-dependency local SQLite persistence (`node:sqlite`).
  - Production `Dockerfile` and `docker-compose.yml` for self-hosting on a local-network Ubuntu server — see [DEPLOY.md](./DEPLOY.md).

## Local Development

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

- **AI Coach**: Uses either your local **Antigravity CLI (`agy`)** (Google AI Pro) or **OpenAI Codex CLI (`codex`)** (ChatGPT sign-in or `OPENAI_API_KEY`). Switch providers or configure CLI paths in **Settings → Strava & AI**, and pick your review and chat models (plus Codex reasoning effort) directly in **Chat** and **Settings → Auto-Review**.
- **Strava API Setup**:
  1. Create a personal app at [strava.com/settings/api](https://www.strava.com/settings/api) with **Authorization Callback Domain** set to `localhost` (or your server's LAN IP/hostname).
  2. Open **Settings → Strava Data Source → Strava REST API v3**, enter your **Client ID** and **Client Secret**, and click **Authorize with Strava** (or **Copy Auth URL** to authorize in Chrome/Safari).
  3. Click **Test Strava Connection** to confirm your runs load cleanly.

## Production Build & Docker Deployment

Local production build:

```bash
npm run build
npm start
```

For containerized deployment on a local-network Ubuntu server, see [DEPLOY.md](./DEPLOY.md).
