# 🎲 Ludo Rooms

An online multiplayer **Ludo** game you can play with friends in the same room.
Create a room, share the 4-letter code, and play with **2 to 6 players** on phone
or desktop — with **voice chat** and **emoji reactions** built in.

No accounts. No downloads. No paid services.

```
server.js      Express + Socket.IO, authoritative game state, turn timers
game.js        pure rules engine shared by server AND browser (window.Ludo)
public/        index.html · style.css · client.js  (vanilla JS + SVG, no build step)
test/          rules unit tests + socket integration tests
```

## Features

| | |
|---|---|
| 🎯 **2–6 players** | Start cells are spaced evenly around the 60-cell ring (`i * 60/k`), so every player travels exactly 50 ring steps + 6 home steps. |
| 🔗 **Room codes** | 4 characters from `A–Z, 2–9` (no `I`, `O`, `0`, `1` to avoid confusion). Share with the WhatsApp button. |
| 🎙️ **Voice chat** | WebRTC peer-to-peer mesh, STUN only (`stun:stun.l.google.com:19302`). The server relays signalling and never touches audio. |
| 😂 **Emoji reactions** | 8-button bar, floating animation, server-validated allowlist. |
| ⏱️ **Turn timers** | 30s to roll, 20s to pick a pawn. Away players are auto-played (capture > finish > release > progress). A player who drops mid-game gets 8s. |
| ♻️ **Rejoin** | Refresh or lose signal, re-enter the same name and your seat is restored mid-game. |
| 🔊 **Sound** | WebAudio oscillators only — no audio files. Toggle persisted in `localStorage`. |
| 📱 **Responsive** | Thumb-sized controls, safe-area insets, compact chips on small phones, dedicated landscape layout. |

## Rules implemented

| Rule | Behaviour |
|---|---|
| Roll a **6** | Releases a pawn from the yard onto your start cell, and grants an extra roll. |
| **Three 6s in a row** | The turn is forfeited immediately. |
| **Capture** | Landing on an opponent's pawn sends it back to their yard. Captures do **not** grant an extra turn. |
| **Safe cells** | Every start cell and every entry cell (⭐) — nothing can be captured there. |
| **Blocks** | 2+ pawns of the same colour on one cell stop other colours from passing through *and* from landing on it. Your own stacks never block you; a single pawn never blocks. |
| **Exact finish** | `0..49` ring → `50..55` home path. You need the exact roll to land on 55 (the centre). |
| **No legal move** | The turn passes — but a 6 with no legal move still gives the extra roll. |
| **Win** | First player with all four pawns home wins immediately. |

## Run locally

```bash
npm install
npm start          # → http://localhost:3000
```

Open two browser tabs, create a room in one, join with the 4-letter code in the
other, then press **▶ Start Game**.

```bash
npm test           # rules unit tests + socket integration tests
```

The test suite covers the board geometry for every seat count, every rule above,
plus 100 randomised full games per seat count (2–6) that must each reach a winner.

## How the board works

* 60-cell closed square ring, 15 cells per side.
* Seat `i` starts on cell `(i * 60 / k)`; its entry cell is `(start + 49) % 60`.
* Progress: `-1` yard · `0…49` ring · `50…55` home path · `55` finish.
* The **same** `game.js` file is served to the browser at `/game.js`, so the client
  can highlight legal moves without trusting anything the network says — the
  server still validates every action.

## Deploy

Free on Render in about five minutes — see [DEPLOY.md](DEPLOY.md).

> Free Render instances sleep after ~15 minutes of inactivity and take 30–50s to
> wake. Pinging `/health` every 10 minutes keeps the room server warm.

## Health & ops

| Endpoint | Purpose |
|---|---|
| `GET /health` | `{ ok: true, rooms, players, uptime }` — also used as Render's health check. |
| `GET /game.js` | The shared rules engine, served to the browser. |
| `GET /` | The game itself. |

## License

MIT.
