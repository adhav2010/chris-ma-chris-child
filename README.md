# ChrisMaVerse — Chris Ma & Chris Child

Real-time multiplayer **Chris Ma — Chris Child** web app inspired by `classverse.onrender.com` (Express, Socket.io, Tailwind CSS dark glassmorphism, JWT/PIN-protected chits, Dare Roulette, anonymous 2-way chat, Instagram Dare DM delivery, and Grand Reveal).

## Quick Start (Local)

```bash
npm install
cp .env.example .env
npm start
```

Open `http://localhost:3000`.

## Deploy Online Anywhere with Render (Like ClassVerse)

This repo includes a `Dockerfile` (with both **Node 20** and **Python `instagrapi`**) and a `render.yaml` Blueprint.

1. **Push to GitHub:**
   ```bash
   git remote add origin git@github.com:adhav2010/chris-ma-chris-child.git
   git push -u origin main
   ```
2. **Deploy on Render:**
   - Open [dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint** (or **Web Service**).
   - Select your `chris-ma-chris-child` GitHub repository.
   - Render detects `render.yaml` automatically (`runtime: docker`, `plan: free`).
   - When prompted, enter your secret `IG_USERNAME` and `IG_PASSWORD` for `@chri.smachrischild`.
3. **Keep It Online 24/7 (No Sleep):**
   - Render Free services sleep after 15 minutes of inactivity.
   - Create a free monitor on **UptimeRobot** or **cron-job.org** to ping:
     `https://<your-service-name>.onrender.com/ping` every **5–10 minutes**.

## Instagram Dare DM Modes

Configure `.env` (or Render Environment Variables):

1. **`IG_MODE=instagrapi`** — Uses `scripts/send_ig_dm.py` with `IG_USERNAME` and `IG_PASSWORD` for your dedicated Chris Ma Chris Child Instagram account.
2. **`IG_MODE=graph_api`** — Uses Official Meta Instagram Graph API (`IG_GRAPH_ACCESS_TOKEN`, `IG_GRAPH_PAGE_ID`).
3. **`IG_MODE=dry_run`** — Local preview mode without hitting Instagram.
