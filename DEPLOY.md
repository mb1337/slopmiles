# Deploying SlopMiles on Ubuntu (Docker · Local Network Only)

This guide gets **SlopMiles** running inside an isolated Docker container on your Ubuntu server, accessible only on your local network, with persistent SQLite storage and your AI CLI sessions (**Antigravity `agy`**, **OpenAI `codex`**, **Claude Code `claude`**, and/or **Pi Agent `pi`**) preserved across container rebuilds.


You don't need a server to use SlopMiles: the iPhone app works by itself (see [`ios/README.md`](ios/README.md)). A server adds the web app, Garmin Connect, several devices and, if you want one, an AI coach. If you started on the iPhone, connecting moves your training to the server. The coach is off on a new server. Without it, skip everything here about AI CLIs and their sign-ins. Servers from before the setting existed keep it on.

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

*(Everything else — model choice, schedule, races, theme, profile — is persisted inside `./data/slopmiles.db`.)*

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
[api] SlopMiles server listening on http://0.0.0.0:3001
```
*(Once you turn on the AI coach, the startup logs also show `[scheduler] Scheduled weekly review: ...`.)*

### Prebuilt images (skip the local build)

GitHub Actions publishes multi-arch (`amd64`/`arm64`) images to GHCR on every push to `main` that changes what goes into them (`:latest`) and on every `v*` tag (`:1.2.3`, `:1.2`):

- `ghcr.io/mb1337/slopmiles`

To run them instead of building on the server, use `docker-compose.prod.yml`. It has the same services, ports and volumes as `docker-compose.yml`, so it reuses your existing `./data` and harnesses. Point Compose at it in `.env` so every `docker compose ...` command in this guide uses it:

```bash
echo 'COMPOSE_FILE=docker-compose.prod.yml' >> .env
docker compose pull && docker compose up -d
```

To pin a release instead of tracking `main`, also set `SLOPMILES_TAG=1.2.3` in `.env`. The images are private until made public in each package's settings on GitHub; until then run `docker login ghcr.io` on the server first.

---

## 5. Install & Sign In to an AI CLI (`agy`, `codex`, `pi`, and/or `claude`)

Only for the optional AI coach. Turn it on in first-run setup or under **Settings → Coach**.

The Docker image stays lean and does **not** bake in AI agent harnesses at build time. Instead, after signing into SlopMiles (step 6 below), pick whichever harness you want during **first-run onboarding** (or anytime in **Settings → Coach**). Installed harnesses are stored in the persistent `slopmiles-harnesses` Docker volume (`/app/harnesses`, already on `PATH` inside the container), so they survive container rebuilds and can be **updated** from the UI without rebuilding the image.

Once your chosen harness is installed, sign in from your server terminal (you can install/sign into several and switch anytime in **Settings → Coach**):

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

Verify which models pi can use. These are the models offered in **Chat** and **Settings → Coach**:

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
Once opened from your iPhone/iPad Home Screen over Tailscale HTTPS (iOS 16.4+), go to **Settings → Notifications** and tap **Enable Push on This Device** to receive push alerts for daily workouts, weekly reviews, assessments, and coach replies that arrive after you leave the chat. VAPID keys are generated automatically and persisted in `./data/slopmiles.db` (you can optionally set `VAPID_SUBJECT=mailto:you@example.com` in `.env`).

### Native iOS App Push Notifications (APNs)
The native iOS app (`ios/`) gets real iOS notifications through the Apple Push Notification service. They work over plain `http://` on your LAN, since the server only needs outbound HTTPS.

**With the app from TestFlight or the App Store, there's nothing to set up.** In the app, open **Settings → Notifications**, tap **Turn On Notifications**, then **Send Test Notification**. Only the team that signs an app can send it notifications, so your server sends them through a relay at `push.slopmiles.com`, which adds that team's signature. They are encrypted between your server and your phone: the relay and Apple see which device gets a notification and when, but not what it says. The relay stores nothing. It allows 30 notifications an hour and 150 a day for each device.

**With an app you built yourself** under your own team, your server needs your own APNs key and sends straight to Apple. Leave `SLOPMILES_PUSH_RELAY_HOST` empty in `ios/Local.xcconfig`, and with the same paid Apple Developer account that signs the app:

1. In [Certificates, Identifiers & Profiles → Keys](https://developer.apple.com/account/resources/authkeys/list), create a key with **Apple Push Notifications service (APNs)** enabled, and download `AuthKey_<KEY_ID>.p8`. Apple only lets you download it once. When Apple asks for the key's environment, choose the one that covers both Sandbox and Production, and make it **Team Scoped**: Xcode builds use the sandbox, TestFlight and App Store builds use production, and a key limited to one fails for the other with `BadEnvironmentKeyInToken`.
2. Copy it into the server's data folder: `./data/AuthKey_<KEY_ID>.p8`.
3. Add your Key ID and Team ID (shown in the top right of the developer portal) to `.env`:

   ```bash
   APNS_KEY_ID=ABC123DEFG
   APNS_TEAM_ID=TEAM123456
   ```

   Instead of a file in `./data`, you can set `APNS_KEY_PATH` to another path, or `APNS_KEY` to the key's contents (with `\n` for newlines).
4. Restart: `docker compose up -d`.
5. In the iOS app, open **Settings → Notifications**, tap **Turn On Notifications**, then **Send Test Notification**.

The app reports whether it is an Xcode build (APNs sandbox) or a TestFlight/App Store build (production), and the server corrects the environment itself if that guess is wrong. Signing out of the app, or revoking its session in **Settings → General**, stops its notifications. Unlike Web Push and the relay, notifications sent with your own key are not end-to-end encrypted: Apple's servers can read the notification text (workout titles and distances, review summaries, the start of coach replies). Turn off **Coach Replies** in **Settings → Notifications** to keep chat text out of them.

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

---

## 8. Upgrading From a Strava Setup

SlopMiles no longer imports runs from Strava: Strava's API terms don't allow its data to be sent to AI models. Runs come from Apple Health (through the iOS app) or Garmin Connect (an API key added under Settings → Connection; the server needs outbound HTTPS to `personal.connectapi.garmin.com`).

The first time an updated server starts, it deletes the Strava runs it imported, with their corrections, notes and shoe tags, plus the saved Strava tokens, client secret and webhook state. Plans, reviews, assessments and roadmaps stay and move to the Apple Health history. Workouts a Strava run completed stay checked off, and each shoe keeps its Strava mileage as starting mileage. Back up `./data/slopmiles.db` first (see below) if you want a copy. Update the iOS app too: this server speaks API v3, and older app builds ask to be updated.

If you ran the instant-sync relay, remove it and its settings:

```bash
cd ~/slopmiles
# Delete STRAVA_*, RELAY_* and COMPOSE_PROFILES=relay lines from .env, then:
docker compose up -d --remove-orphans
```

Then close any router port forward or reverse-proxy route you made for the relay, and delete the API application at [strava.com/settings/api](https://www.strava.com/settings/api) if you no longer need it.

The iOS app can send workouts *to* Strava, which is separate from all this: see the next section.

---

## 9. Strava Uploads (for Whoever Distributes the iOS App)

The iOS app uploads workouts recorded with the SlopMiles watch app to Strava. Everyone who installs your build signs in through **your** Strava API application, so they don't need one. Strava wants that application's client secret for every token request, and a secret can't be kept in an app people install, so a small service in [`strava-auth/`](strava-auth/) adds it. It stores nothing, logs no tokens, and never sees a workout: those go from the iPhone straight to Strava. The app uses the one at `strava.slopmiles.com`. Hosting your own SlopMiles server doesn't need any of this; it's for running that service, or your own with another Strava application.

1. Point a public hostname at the machine that runs the service. Here it is `strava.slopmiles.com`.
2. At [strava.com/settings/api](https://www.strava.com/settings/api) (creating an application needs a Strava subscription), set **Authorization Callback Domain** to that hostname, without `https://`.
3. Start the service:

   ```bash
   cd ~/slopmiles/strava-auth
   cp .env.example .env   # fill in STRAVA_CLIENT_ID and STRAVA_CLIENT_SECRET
   docker compose up -d
   ```

4. It listens on `127.0.0.1:8787` only. Have your reverse proxy serve the hostname over HTTPS from there; with Caddy that is:

   ```
   strava.slopmiles.com {
       reverse_proxy 127.0.0.1:8787
   }
   ```

   `https://strava.slopmiles.com/config` should now answer with your client ID.
5. For another hostname than `strava.slopmiles.com`, put it in `ios/Local.xcconfig` and build the app. Empty leaves Strava out of the app.

   ```
   SLOPMILES_STRAVA_AUTH_HOST = strava-auth.example.com
   ```

**How many people can connect:** a new Strava application only lets its owner connect. You can raise that to 10 in its settings; for more, Strava has to [review the application](https://developers.strava.com/docs/rate-limits/), which includes its brand guidelines for the "Connect with Strava" button. All of your users share the application's request limits (an upload takes two or more requests). Past those, workouts wait and go later.

**If the service is down,** nobody can connect, and uploads stop within 6 hours, when a sign-in needs renewing. Workouts wait on the iPhone and go once it's back. To change the secret, generate a new one on Strava, update `.env` and run `docker compose up -d`; the app needs no update.

---

## 10. Push Relay (for Whoever Distributes the iOS App)

Everyone who installs your build from TestFlight or the App Store gets notifications from their own server through a small service in [`push-relay/`](push-relay/), which holds your team's APNs key. That key can send to every copy of the app, so it can't be given to other people's servers. The app uses the relay at `push.slopmiles.com`. Hosting your own SlopMiles server doesn't need any of this.

The relay stores nothing. When notifications are turned on, the app asks the relay for a credential, which arrives **in a notification**, so only the phone that has the device token gets one. The app gives it to its server with an encryption key. The credential is the device token and bundle ID, sealed with `RELAY_SECRET`, and works for that one device. The relay can't read the notifications and logs no tokens.

1. Point a public hostname at the machine that runs the service. Here it is `push.slopmiles.com`.
2. In [Certificates, Identifiers & Profiles → Keys](https://developer.apple.com/account/resources/authkeys/list), create an APNs key that covers **Production**, or both Sandbox and Production to also test builds from Xcode. Copy `AuthKey_<KEY_ID>.p8` to `push-relay/`, readable for the service's user (`chmod 644`). Git ignores it.
3. Start the service:

   ```bash
   cd ~/slopmiles/push-relay
   cp .env.example .env   # fill in APNS_KEY_ID, APNS_TEAM_ID and RELAY_SECRET (openssl rand -hex 32)
   docker compose up -d
   ```

4. It listens on `127.0.0.1:8788` only. Have your reverse proxy serve the hostname over HTTPS from there; with Caddy that is:

   ```
   push.slopmiles.com {
       reverse_proxy 127.0.0.1:8788
   }
   ```

   Another proxy has to set `X-Forwarded-For` itself, which the limit on registrations per address goes by. `https://push.slopmiles.com/healthz` should now answer `{"ok":true}`.
5. For your own bundle ID, set `APNS_BUNDLE_ID` in `.env`. For another hostname, put it in `ios/Local.xcconfig` and build the app:

   ```
   SLOPMILES_PUSH_RELAY_HOST = push.example.com
   ```

**Keep `RELAY_SECRET`.** With another one, no phone gets notifications until they're turned off and on again in the app. The APNs key can be replaced at any time: update `.env` and the file, then run `docker compose up -d --force-recreate`.

**If the service is down,** servers can't send to the app and nobody can turn notifications on. Workout reminders missed meanwhile aren't sent later.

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
