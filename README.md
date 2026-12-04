# SlopMiles — Weekly Strava & Gemini Running Coach

A personal full-stack web app that automatically reviews your weekly Strava runs and uses **Google Gemini** (via your **Google AI Pro** plan and the Antigravity CLI `agy`, or optionally `@google/genai`) to generate an interactive 7-day training plan.

## Features

- **Strava Live Integration (REST API v3)**:
  - OAuth 2.0 (`read,activity:read_all`) with automatic 6-hour token refresh, per-run splits & notes, 15-minute dashboard auto-sync cache, and an on-demand **Sync Strava** button.
  - Built-in demo runs mode for local testing without hitting Strava.
- **Gemini AI Weekly Coach (Google AI Pro via `agy` CLI)**:
  - Runs the local **Antigravity CLI (`agy`)** using your **Google AI Pro** plan (`Gemini 4 Neon`, `Carbon`, `Hydrogen`) with strict `--json-schema` structured output — no Gemini API key needed.
  - Coach dynamically sets your weekly running volume target in **minutes**, follows your free-text **Coaching Philosophy**, periodizes around your **Race Calendar**, and programs concrete **Strength & Stability** routines using only the equipment you list.
  - Optional profile fields: general goal, run days per week, and preferred long run day can all be left blank for the coach to decide.
- **Review-Day Aligned Weekly Plans & Race Calendar**:
  - 7-day plans automatically align to start the day after your configured **Review Day** (e.g., Sunday review → Monday–Sunday plan), calculated in your configured timezone.
  - Interactive monthly **Races** calendar (date, distance, optional race name, goal time, and notes) with Dashboard countdown ticker and automatic Gemini taper/periodization.
- **Interactive Dashboard, Exports & Themes**:
  - Workout completion checklist, Markdown copy, `.ics` calendar export, multi-week volume & readiness history, and 6 switchable theme colors with matching mascot & favicon.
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

Open `http://localhost:5173`.

- **AI Coach**: Defaults to your local Antigravity CLI (`agy`) signed into your Google AI Pro plan — no `GEMINI_API_KEY` required. You can pick any available `agy` model (or optionally switch to the Gemini Developer API) under **Settings → AI Coach**.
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
