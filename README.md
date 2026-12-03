# SlopMiles — Weekly Strava & Gemini Running Coach

A personal full-stack web application that automatically reviews your weekly Strava runs and uses **Google Gemini** (via your **Google AI Pro** plan and the Antigravity CLI `agy`, or optionally `@google/genai`) to generate an interactive 7-day training plan for the upcoming week.

## Features

- **Strava Live Integration (REST API v3)**:
  - OAuth 2.0 (`read,activity:read_all`) with automatic 6-hour token refresh, per-run splits/notes, 15-minute dashboard auto-sync cache, and on-demand refresh.
  - Built-in demo dataset mode for local testing.
- **Gemini AI Weekly Coach (Google AI Pro via `agy` CLI)**:
  - Invokes the local **Antigravity CLI (`agy`)** using your **Google AI Pro** plan (`Gemini 4 Neon`, `Carbon`, `Hydrogen`) with strict `--json-schema` structured output — no Gemini API key needed.
  - Coach dynamically sets your weekly running volume target in **minutes**, follows your free-text **Coaching Philosophy**, periodizes around your **Race Calendar**, and programs concrete **Strength & Stability** routines using only the equipment you own.
- **Race Calendar & Interactive Dashboard**:
  - Interactive monthly Race Calendar (date, distance, optional goal time & notes) fed directly into Gemini.
  - Interactive 7-day plan checklist, `.ics` calendar export, Markdown copy, weekly volume/readiness history, and 6 switchable theme colors.
- **Weekly Automation & Docker Deployment**:
  - Built-in `node-cron` weekly scheduler + external webhook (`POST /api/cron/weekly-review`).
  - Zero-dependency local SQLite persistence (`node:sqlite`).
  - Ready-to-run `Dockerfile` and `docker-compose.yml` for self-hosting on an Ubuntu LAN server — see [DEPLOY.md](./DEPLOY.md).

## Quick Start

```bash
npm install
cp .env.example .env
# Optional: fill in GEMINI_API_KEY and STRAVA_CLIENT_ID / STRAVA_CLIENT_SECRET
# (or configure them directly in the web app under Connections)
npm run dev
```

Open `http://localhost:5173`.

## Strava API Setup

1. Go to [strava.com/settings/api](https://www.strava.com/settings/api) and create an application.
2. Set **Authorization Callback Domain** to `localhost`.
3. Add your `STRAVA_CLIENT_ID` and `STRAVA_CLIENT_SECRET` in `.env` or in **Connections → Strava REST API v3**, then click **Connect with Strava**.

## Running the Bundled Strava MCP Server

```bash
npm run mcp:strava
```

In the web app under **Connections → Strava MCP Server**, you can click **Test MCP & List Tools** to verify live MCP tool discovery (`get_recent_runs`) over stdio or point it at any third-party Strava MCP server.

## Production Build

```bash
npm run build
npm start
```
