# 🚀 Deploy Ludo Rooms (free)

Two steps: put the code on **GitHub**, then point **Render** at it.
Everything runs on free tiers — no database, no paid add-ons, no credit card.

---

## 1. Put the project on GitHub

1. Download / unzip the project folder.
2. Create a new **public** repository at <https://github.com/new> (e.g. `ludo-rooms`).
   Don't add a README, `.gitignore` or license — the project already has them.
3. Upload the **contents** of the folder (not the folder itself) so the repo root
   contains:

   ```
   package.json
   server.js
   game.js
   render.yaml
   public/
     index.html
     style.css
     client.js
   test/
   ```

   Fastest way — the web uploader: on the new repo page click
   **“uploading an existing file”**, drag everything in, then **Commit changes**.

   Or with git:

   ```bash
   cd ludo-rooms
   git init
   git add .
   git commit -m "Ludo Rooms"
   git branch -M main
   git remote add origin https://github.com/<your-user>/ludo-rooms.git
   git push -u origin main
   ```

> ⚠️ **Never upload `node_modules/`.** The `.gitignore` in this project already
> excludes it. Render installs dependencies itself.

---

## 2. Deploy on Render

### Option A — Blueprint (fastest, uses `render.yaml`)

1. Sign in at <https://dashboard.render.com> with GitHub.
2. **New → Blueprint** → pick your repo → **Apply**.
3. Render reads `render.yaml` and creates the service with the right settings:
   `ludo-rooms`, Singapore, Free plan, `npm install`, `npm start`, health check `/health`.

### Option B — Manual web service

1. **New → Web Service** → connect the GitHub repo.
2. Fill in:

   | Field | Value |
   |---|---|
   | **Name** | `ludo-rooms` |
   | **Region** | Singapore |
   | **Branch** | `main` |
   | **Runtime** | Node |
   | **Build Command** | `npm install` |
   | **Start Command** | `npm start` |
   | **Instance Type** | Free |
   | **Health Check Path** | `/health` |
   | **Auto-Deploy** | Yes (on commit) |

3. **Create Web Service**. The first build takes ~2 minutes.
4. When the log says `🎲 Ludo Rooms listening on http://localhost:10000`, open the
   `https://ludo-rooms-xxxx.onrender.com` URL.

Every push to `main` redeploys automatically.

---

## 3. Playing on phones

* The site is served over **HTTPS** by Render — required for the microphone
  (`getUserMedia` only works on `https://` or `localhost`).
* Open the URL on your phone → **Create Room** → tap **📲 Invite friends on WhatsApp**.
  The invite message is pre-filled with the room code and the link.
* Voice chat is a peer-to-peer mesh: turn the mic on with 🎤 in the lobby or in the
  game. Tapping it again mutes you and closes the peer connections.

---

## 4. Free-tier notes

| Topic | What to expect |
|---|---|
| **Sleep** | Free services spin down after ~15 min without traffic. The next visitor waits 30–50s for the wake-up. |
| **Keep warm** | Optional: a free cron (cron-job.org, UptimeRobot, GitHub Actions schedule) that `GET`s `https://your-app.onrender.com/health` every 10 minutes keeps it awake. |
| **Memory** | Everything (rooms, games) lives in memory. A restart or sleep ends active games — players just create a new room. |
| **Players** | One free instance handles a handful of rooms comfortably; each room is tiny (a few hundred bytes of game state). |
| **Voice** | Audio never passes through Render. It is direct browser-to-browser; a very strict NAT on both ends can prevent a connection (STUN-only, no TURN relay). |

---

## 5. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Build fails: `Cannot find module 'express'` | `package.json` isn't at the repo root, or `node_modules` was committed. Fix the layout and redeploy. |
| Deploy fails: `Missing start command` | Set **Start Command** to `npm start` (or re-apply the Blueprint). |
| `Port 10000 already in use` / app won't boot | Don't hardcode a port — the server uses `process.env.PORT`. Make sure `server.js` is unmodified at the bottom. |
| Page loads but stays on “Connection lost — reconnecting…” | The Socket.IO upgrade is being blocked. Render handles WebSockets natively; check you're on the `https://` URL, not a cached `http://` one. |
| `Room not found` for a code a friend just shared | The instance went to sleep and woke up with empty memory, or the code was mistyped (`I`/`O`/`0`/`1` are never used — the alphabet is `A–Z, 2–9`). |
| Mic button does nothing / toast “Microphone blocked” | The site isn't on HTTPS, mic permission was denied (fix it in the browser's site settings), or the phone is on silent. |
| Nobody hears anyone | At least one player must tap 🎤. Both sides need to allow the mic. Corporate/coffee-shop firewalls can block P2P audio. |
| “A game is already in progress in this room” | Mid-game joins are blocked. The host taps **Play again** to return everyone to the lobby, or players reclaim their seat by re-entering the **same name**. |
| Someone got disconnected | Keep the tab open — Socket.IO reconnects and the same name reclaims the seat. Otherwise the server plays for them after 8s and the game continues. |
| Turns take too long | The server auto-plays after 30s (roll) / 20s (move). |

---

## 6. Local production check

```bash
npm install
npm start                       # http://localhost:3000
curl http://localhost:3000/health
npm test                        # 24 tests, all green
```
