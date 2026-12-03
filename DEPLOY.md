# Deploying SlopMiles on Ubuntu (Docker · Local Network Only)

This guide gets **SlopMiles** running inside an isolated Docker container on your Ubuntu server, accessible only on your local network, with persistent SQLite storage and your Google AI Pro (`agy`) session preserved across container rebuilds.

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

## 2. Copy SlopMiles to Your Ubuntu Server

From your Mac, sync the project folder to your Ubuntu server (excluding `node_modules` and `dist`):

```bash
rsync -avz --exclude node_modules --exclude dist --exclude .DS_Store \
  /Users/matt/.gemini/antigravity/scratch/strava-weekly-coach/ \
  ubuntu@YOUR_UBUNTU_IP:~/slopmiles/
```

> **Tip (Zero Strava Re-Auth!):** Because `data/stridepulse.db` is included in that `rsync` above, your existing Strava Client ID/Secret, refresh token, Race Calendar, Training Profile, Theme Color, and Weekly Reviews come right along automatically. If you prefer a clean start instead, add `--exclude data` to the `rsync` command.

---

## 3. Configure `.env` (Optional)

On your Ubuntu server:

```bash
cd ~/slopmiles
cp .env.example .env
```

Edit `.env` if you want to change:
- `TZ=America/Chicago` — sets the container timezone for the weekly cron schedule.
- `HOST_PORT=3001` — change to `80` if you want `http://YOUR_UBUNTU_IP/` with no port number.

*(Everything else — Strava tokens, model choice, schedule, races, profile — is stored inside `./data/stridepulse.db`.)*

---

## 4. Build & Start the Container

```bash
cd ~/slopmiles
mkdir -p data agy-home
docker compose up -d --build
```

Check that it's healthy:

```bash
docker compose ps
docker compose logs -f --tail=50
```

You should see:
```text
[scheduler] Scheduled weekly review: "0 19 * * 0" (America/Chicago)
[api] SlopMiles server listening on http://0.0.0.0:3001
```

---

## 5. One-Time Google AI Pro Sign-In (`agy`)

Sign into your Google AI Pro account inside the container once. The session is stored in `./agy-home` (mounted to `/root/.gemini`), so it persists across restarts and image rebuilds:

```bash
docker compose exec -it slopmiles agy
```

Follow the sign-in prompt in your terminal, then press `Ctrl+D` twice (or `/exit`) once signed in. Verify models are live:

```bash
docker compose exec slopmiles agy models
```

---

## 6. Access on Your Local Network & Restrict Firewall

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

*(Also ensure your home router has **no** port forwarding set up for port `3001`.)*

### If You Ever Re-Authorize Strava from the Ubuntu Server
In [strava.com/settings/api](https://www.strava.com/settings/api), set **Authorization Callback Domain** to your Ubuntu server's LAN IP (e.g. `192.168.1.50`) or `.local` hostname (e.g. `ubuntu.local`).

---

## Day-to-Day Operations

```bash
# View logs
docker compose logs -f

# Restart cleanly (flushes SQLite WAL)
docker compose restart

# Update after syncing code changes
docker compose up -d --build

# Stop container
docker compose down

# Back up your SQLite database
cp ~/slopmiles/data/stridepulse.db ~/slopmiles-backup-$(date +%F).db
```
