# Deploying SlopMiles on Ubuntu (Docker · Local Network Only)

This guide gets **SlopMiles** running inside an isolated Docker container on your Ubuntu server, accessible only on your local network, with persistent SQLite storage and your AI CLI sessions (**Antigravity `agy`**, **OpenAI `codex`**, **Claude Code `claude`**, and/or **Pi Agent `pi`**) preserved across container rebuilds.

---

## 1. Prerequisites on Ubuntu

Install Docker Engine & the Docker Compose plugin if you haven't already:

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
# Log out and back in so the docker group takes effect
docker --version && docker compose version
```

---

## 2. Clone SlopMiles on Your Ubuntu Server

```bash
git clone https://github.com/mb1337/slopmiles.git ~/slopmiles
cd ~/slopmiles
mkdir -p data agy-home codex-home pi-home claude-home
```

*(The container runs as the non-root `node` user, UID `1000`, which matches the default Ubuntu user. If your host user has a different UID—or if upgrading from an older root container—run `sudo chown -R 1000:1000 data agy-home codex-home pi-home claude-home`.)*

---

## 3. Configure `.env` (Optional)

```bash
cd ~/slopmiles
cp .env.example .env
```

Edit `.env` if you want to adjust:
- `TZ=America/Chicago` — sets the container timezone for the weekly cron schedule and review-day plan alignment.
- `HOST_PORT=3001` — change to `80` if you want `http://YOUR_UBUNTU_IP/` with no port number.

*(Everything else — Strava tokens, model choice, schedule, races, theme, profile — is persisted inside `./data/slopmiles.db`.)*

---

## 4. Build & Start the Container

```bash
cd ~/slopmiles
docker compose up -d --build
```

Verify it started cleanly:

```bash
docker compose ps
docker compose logs -f --tail=50
```

You should see:
```text
[scheduler] Scheduled weekly review: "0 19 * * 0" (America/Chicago)
[api] SlopMiles server listening on http://0.0.0.0:3001
```

### Prebuilt images (skip the local build)

GitHub Actions publishes multi-arch (`amd64`/`arm64`) images to GHCR on every push to `main` (`:latest`) and every `v*` tag (`:1.2.3`, `:1.2`):

- `ghcr.io/mb1337/slopmiles`
- `ghcr.io/mb1337/slopmiles-strava-relay`

To run them instead of building on the server, use `docker-compose.prod.yml`. It has the same services, ports and volumes as `docker-compose.yml`, so it reuses your existing `./data` and harnesses. Point Compose at it in `.env` so every `docker compose ...` command in this guide uses it:

```bash
echo 'COMPOSE_FILE=docker-compose.prod.yml' >> .env
docker compose pull && docker compose up -d
```

To pin a release instead of tracking `main`, also set `SLOPMILES_TAG=1.2.3` in `.env`. The images are private until made public in each package's settings on GitHub; until then run `docker login ghcr.io` on the server first.

---

## 5. Install & Sign In to an AI CLI (`agy`, `codex`, `pi`, and/or `claude`)

The Docker image stays lean and does **not** bake in AI agent harnesses at build time. Instead, after signing into SlopMiles (step 6 below), pick whichever harness you want during **first-run onboarding** (or anytime in **Settings → Connections**). Installed harnesses are stored in the persistent `slopmiles-harnesses` Docker volume (`/app/harnesses`, already on `PATH` inside the container), so they survive container rebuilds and can be **updated** from the UI without rebuilding the image.

Once your chosen harness is installed, sign in from your server terminal (you can install/sign into several and switch anytime in **Settings → Connections**):

### Option A: Antigravity CLI (`agy` · Google AI Pro)
The session is stored in `./agy-home` (mounted to `/home/node/.gemini`), so it persists across restarts and image rebuilds:

```bash
docker compose exec -it slopmiles agy
```

Follow the sign-in prompt in your terminal, then press `Ctrl+D` twice (or `/exit`) once signed in. Verify your models are available:

```bash
docker compose exec slopmiles agy models
```

### Option B: OpenAI Codex CLI (`codex` · ChatGPT or API Key)
The session is stored in `./codex-home` (mounted to `/home/node/.codex`), so it persists across restarts and image rebuilds. For headless servers, use device-code sign-in:

```bash
docker compose exec -it slopmiles codex login --device-auth
```

*(Alternatively, set `OPENAI_API_KEY` in `.env` or run `printenv OPENAI_API_KEY | docker compose exec -T slopmiles codex login --with-api-key`.)*

Verify Codex CLI authentication:

```bash
docker compose exec slopmiles codex login status
```

*(See **Agent sandbox in Docker** below: Codex sandboxes automatically with the compose security options. Only set `CODEX_SANDBOX=false` if your host refuses `security_opt`.)*

### Option C: Pi Agent (`pi` · any provider it supports)
Provider sign-ins and pi settings are stored in `./pi-home` (mounted to `/home/node/.pi/agent`), so they persist across restarts and image rebuilds. Save an API key for a pay-per-use provider such as OpenRouter:

```bash
docker compose exec -it slopmiles pi auth login openrouter --api-key
```

Or sign in with a plan you already pay for (e.g. `openai-codex`, `github-copilot`). `--no-browser` shows a code or link to finish on another device:

```bash
docker compose exec -it slopmiles pi auth login openai-codex --no-browser
```

*(Alternatively, set the provider's key in `.env`, e.g. `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY`, and restart.)*

Verify which models pi can use. These are the models offered in **Chat** and **Settings → Auto-Review**:

```bash
docker compose exec slopmiles pi --list-models
```

*(pi has no built-in sandbox, so its coaching turns can run any command inside the container. SlopMiles turns off pi's context files, skills, prompt templates, and MCP servers for these turns and limits it to file and shell tools.)*

### Option D: Claude Code (`claude` · Claude plan or Console API billing)
SlopMiles installs Claude Code with Anthropic's own installer (`curl -fsSL https://claude.ai/install.sh | bash`) and runs it unmodified. Its sign-in and settings are stored in `./claude-home` (mounted to `/home/node/.claude`, which `CLAUDE_CONFIG_DIR` points at), so they persist across restarts and image rebuilds. Sign in through Anthropic's own flow. It prints a link: open it on any device, approve, and paste the code back into the terminal:

```bash
docker compose exec -it slopmiles claude auth login
```

That uses your Claude plan's limits. To bill a Claude Console organization instead, add `--console`. SlopMiles never sees or stores the sign-in.

*(Alternatively, run `claude setup-token` on any machine where you're signed in and set `CLAUDE_CODE_OAUTH_TOKEN` in `.env`. SlopMiles deliberately doesn't pass `ANTHROPIC_API_KEY` to Claude Code: pi reads that key too, and Claude Code would bill it ahead of your plan.)*

Verify the sign-in:

```bash
docker compose exec slopmiles claude auth status --text
```

*(Claude Code needs no sandbox settings in Docker. SlopMiles turns off your Claude Code settings, hooks, MCP servers, and slash commands for coaching turns, and runs them in Claude Code's auto permission mode: workspace edits and `node tools/*` run without review, its safety classifier judges everything else, and CLI sign-ins and `./data` are always off-limits. Where Claude Code's command sandbox can run, shell commands also run inside it: writes stay in the workspace, and a command reaches the web only for a domain auto mode approves for it. In Docker that takes the AppArmor profile in [Agent sandbox in Docker](#agent-sandbox-in-docker); without it the classifier alone judges commands, within the container. `CLAUDE_SANDBOX=false` turns the sandbox off anywhere.)*

### Agent sandbox in Docker

The coach CLIs sandbox their own commands, which takes user namespaces and mounts that Docker's defaults block. Both compose files therefore run the container with:

- `seccomp=./docker/seccomp-coach-sandboxes.json`: Docker's default seccomp profile, plus the namespace and mount calls a sandbox needs
- `apparmor=unconfined`: AppArmor's `docker-default` profile forbids those mounts
- `systempaths=unconfined`: so a sandbox can mount its own `/proc`

The container still runs as the unprivileged `node` user with no extra capabilities. With these options:

- **Codex** sandboxes its commands to the workspace, with no network. Leave `CODEX_SANDBOX` unset.
- **Claude Code** runs in auto permission mode either way. Its command sandbox also needs nested user namespaces, which Ubuntu 23.10 and later restrict (`kernel.apparmor_restrict_unprivileged_userns`). SlopMiles checks at startup and uses the sandbox when it works.
- **Antigravity** needs user namespaces for `--mode auto` as well, and also sandboxes its commands to the workspace with no network.

On Ubuntu, load SlopMiles' AppArmor profile once. It attaches to the server's launcher inside the image, so the server and the coach CLIs run under it while the container itself stays unconfined (snap-packaged Docker can't exec into or stop a container under a custom profile). It is as permissive as running unconfined, but lets those programs create user namespaces, and keeps bubblewrap from moving to Ubuntu's own bubblewrap profile, which strips the capabilities Claude Code's sandbox needs:

```bash
sudo install -m 644 docker/apparmor/slopmiles-coach-sandboxes /etc/apparmor.d/
sudo apparmor_parser -r /etc/apparmor.d/slopmiles-coach-sandboxes
```

Then recreate the container with `docker compose up -d --force-recreate`. The profile stays loaded across reboots. After updating SlopMiles, run both commands again if the profile file changed. To check it took effect, run `cat /proc/$(pgrep -f dist/server/index.js)/attr/current` on the host: it should print `slopmiles-coach-sandboxes (enforce)`.

Without that profile, Antigravity can't start its sandbox and falls back to asking for approval, which a background run can't give. Let the container be its sandbox instead:

```bash
AGY_SANDBOX=false
AGY_DANGEROUSLY_SKIP_PERMISSIONS=true
```

Antigravity can then run any command inside the container, including reading `./data`, but nothing outside it. If your host refuses the compose security options, remove the `security_opt` block and also set `CODEX_SANDBOX=false`.

---

## 6. Sign In with a One-Time Magic Link

SlopMiles requires authentication by default. Generate a single-use login link from the server terminal:

```bash
docker compose exec slopmiles npm run auth:link
```

Or pass your server's LAN URL (or set `APP_URL=http://YOUR_UBUNTU_IP:3001` in `.env`) so the printed link is directly clickable:

```bash
docker compose exec slopmiles npm run auth:link -- --url http://YOUR_UBUNTU_IP:3001
```

Open the link on your laptop or phone to sign in automatically (sessions stay signed in indefinitely via sliding 400-day browser cookies until revoked in **Settings → General**, or via `--list-sessions` / `--revoke-all`).

### Installable PWA & Offline Current Week (iOS Safari via Tailscale HTTPS)
To install SlopMiles on your iPhone Home Screen with offline current-week support, expose the container over Tailscale HTTPS (automatic Let's Encrypt certificate):

```bash
tailscale serve --bg 3001
```

Then open your `https://<machine>.<tailnet>.ts.net` URL in Safari, tap **Share → Add to Home Screen**, open the installed app, and paste a one-time login code from `npm run auth:link` (iOS Home Screen apps use an isolated cookie jar from regular Safari).

### iOS & PWA Push Notifications
Once opened from your iPhone/iPad Home Screen over Tailscale HTTPS (iOS 16.4+), go to **Settings → Notifications** and tap **Enable Push on This Device** to receive push alerts for daily workouts, weekly reviews, and assessments. VAPID keys are generated automatically and persisted in `./data/slopmiles.db` (you can optionally set `VAPID_SUBJECT=mailto:you@example.com` in `.env`).

### Native iOS App Push Notifications (APNs)
The native iOS app (`ios/`) gets real iOS notifications through the Apple Push Notification service. They work over plain `http://` on your LAN, since the server only needs outbound HTTPS to `api.push.apple.com`. You need a paid Apple Developer account, the same one that signs the app:

1. In [Certificates, Identifiers & Profiles → Keys](https://developer.apple.com/account/resources/authkeys/list), create a key with **Apple Push Notifications service (APNs)** enabled, and download `AuthKey_<KEY_ID>.p8`. Apple only lets you download it once. One key works for every app on your team, in both the sandbox and production.
2. Copy it into the server's data folder: `./data/AuthKey_<KEY_ID>.p8`.
3. Add your Key ID and Team ID (shown in the top right of the developer portal) to `.env`:

   ```bash
   APNS_KEY_ID=ABC123DEFG
   APNS_TEAM_ID=TEAM123456
   ```

   Instead of a file in `./data`, you can set `APNS_KEY_PATH` to another path, or `APNS_KEY` to the key's contents (with `\n` for newlines).
4. Restart: `docker compose up -d`.
5. In the iOS app, open **Settings → Notifications**, tap **Turn On Notifications**, then **Send Test Notification**.

The app reports whether it is an Xcode build (APNs sandbox) or a TestFlight/App Store build (production), and the server corrects the environment itself if that guess is wrong. Signing out of the app, or revoking its session in **Settings → General**, stops its notifications. Unlike Web Push, APNs payloads are not end-to-end encrypted: Apple's servers can read the notification text (workout titles and distances, review summaries).

---

## 7. Access on Your Local Network & Restrict Firewall

Open **SlopMiles** from any laptop or phone on your LAN:

```text
http://YOUR_UBUNTU_IP:3001
```

### Keep It Local-Network Only (UFW)
If you use Ubuntu's UFW firewall, restrict port `3001` strictly to your local subnet (adjust `192.168.1.0/24` to match your router's LAN subnet):

```bash
sudo ufw allow from 192.168.1.0/24 to any port 3001 proto tcp
sudo ufw status
```

*(Also ensure your home router has **no** port forwarding configured for port `3001`.)*

### If You Re-Authorize Strava from the Ubuntu Server
In [strava.com/settings/api](https://www.strava.com/settings/api), set **Authorization Callback Domain** to your Ubuntu server's LAN IP (e.g. `192.168.1.50`) or `.local` hostname (e.g. `ubuntu.local`).

---

## 8. Strava Instant Sync (Optional Webhook Relay)

Without instant sync, SlopMiles only fetches from Strava when you tap **Sync** and before each review. With instant sync, Strava notifies SlopMiles seconds after you save, edit, or delete an activity, so new runs are matched to your plan right away.

Strava has to reach a URL from the public internet, but SlopMiles itself stays LAN-only. A tiny separate container, `strava-relay`, is the only thing exposed: it answers Strava's subscription check, acknowledges events, and forwards them to SlopMiles over Docker's internal network with a shared secret. Events carry no run data; SlopMiles re-syncs from the Strava API, and ignores events for other athletes or subscriptions.

### 8.1 Configure and start the relay

```bash
cd ~/slopmiles
echo "STRAVA_RELAY_SECRET=$(openssl rand -hex 32)" >> .env
echo "COMPOSE_PROFILES=relay" >> .env
docker compose up -d --build
docker compose logs strava-relay
```

You should see `[relay] Listening on http://0.0.0.0:8787/strava/webhook → http://slopmiles:3001/api/strava/webhook/events`.

### 8.2 Expose only the relay

Point a subdomain on your dynamic DNS (e.g. `strava.example.com`) at your home IP, then use **one** of these:

- **TLS reverse proxy (recommended).** If you already run Caddy, nginx, or Traefik on ports 80/443, route only the webhook path to the relay. Caddy example:

  ```caddyfile
  strava.example.com {
      handle /strava/webhook {
          reverse_proxy 127.0.0.1:8787
      }
      respond 404
  }
  ```

  Relay URL: `https://strava.example.com/strava/webhook`

- **Plain port forward.** Forward an external port on your router (e.g. `8787`) to `RELAY_HOST_PORT` on the server. Relay URL: `http://strava.example.com:8787/strava/webhook`. Strava's docs don't say whether plain HTTP or non-standard ports are accepted; if Strava rejects the URL, use the reverse proxy option.

If you use UFW, allow the relay port only from your reverse proxy (or from anywhere for a direct port forward):

```bash
sudo ufw allow 8787/tcp
```

Never port-forward `3001` (SlopMiles itself).

### 8.3 Turn it on

Open **Settings → Strava & AI → Instant sync**, enter the relay URL, and click **Turn on instant sync**. SlopMiles asks Strava to subscribe; Strava immediately checks the relay URL, so the relay must be reachable at that moment. (Set `STRAVA_WEBHOOK_CALLBACK_URL` in `.env` to prefill the field.)

A Strava API app can have only one subscription. If another URL is already subscribed, SlopMiles offers to replace it.

To check it works, save or rename an activity on Strava and watch:

```bash
docker compose logs -f strava-relay slopmiles
```

---

## Day-to-Day Operations

```bash
# View logs
docker compose logs -f

# Restart cleanly (flushes SQLite WAL)
docker compose restart

# Pull updates from GitHub and rebuild
git pull && docker compose up -d --build

# Or, with COMPOSE_FILE=docker-compose.prod.yml: pull the latest image
docker compose pull && docker compose up -d

# Stop container
docker compose down

# Back up your SQLite database safely while running (WAL-safe atomic snapshot via VACUUM INTO)
docker compose exec slopmiles node -e "import('node:sqlite').then(({DatabaseSync})=>{const d=new DatabaseSync('/app/data/slopmiles.db');d.exec(\"VACUUM INTO '/app/data/slopmiles-backup.db'\");d.close()})"
mv ~/slopmiles/data/slopmiles-backup.db ~/slopmiles-backup-$(date +%F).db

# (Optional) Also back up uploaded shoe photos if you use shoe tracking
cp -a ~/slopmiles/data/shoe-images ~/slopmiles-shoe-images-$(date +%F)
```
