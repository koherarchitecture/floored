# Floored

[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)
[![Node 18+](https://img.shields.io/badge/node-18+-green.svg)](https://nodejs.org/)
[![Koher](https://img.shields.io/badge/koher-game-teal.svg)](https://koher.app)

A two-player reading game. You don't say who you are — you get *read*.

**A [Koher](https://koher.app) game — AI handles language, code handles judgement, the two people hold the conversation.**

---

## What it is

Two people, two devices, one shared four-letter code. Each of you is shown twelve tiles — a mix of emoji and images — and taps the few that pull at you. You never see what the other picked. Instead, your private AI writes a short **describe-only** read of the *other* player's whole pile — a little scene of a person doing something with the same feel — and never says what it means. You **offer a read** of each other from that scene, and talk it out. If a read of you lands so well you keep it, you're **floored** — a marked moment, no score. Either player closes when you're both done, and both piles are revealed.

There is no winner and no score. The point is the hour, and being read by someone real.

## Quick start

```bash
git clone https://github.com/koherarchitecture/floored.git
cd floored
npm install
cp .env.example .env
# edit .env — set OPENROUTER_API_KEY (get one at https://openrouter.ai/)
npm start
```

Open `http://localhost:8040` in two different browsers (or one normal + one private window), pick a handle in each, make a game in one and join with the code in the other. Requires Node 18+ and an [OpenRouter](https://openrouter.ai/) key for the read (a cheap, reasoning-off model is intended — the default is `google/gemini-3.1-flash-lite`).

By default the server runs **open**, with an ephemeral per-session handle: each player types a throwaway name and gets a unique session id. Nothing is stored. (Optional Google sign-in and an invite allowlist are available — see `.env.example`.)

## How it works — the split

The read is produced by holding language work and judgement apart:

| Stage | Who | What |
|-------|-----|------|
| **Describe** | AI (language) | Turns a pile of tiles into a short scene of a person doing something — *what they're doing / how they go about it / where it's heading*. It only describes; it never names the setting, the individual tiles, or a verdict about the person. |
| **Run the game** | Code (judgement) | Deterministic engine: rooms, pairing, turns, the non-terminal *floored* moment, the reveal. Guards enforce describe-only (forbidden-string lists, setting/pick-privacy). No model decides anything about a player. |
| **Read** | The two humans | You read each other from the scene and talk it out. The machine is a real *outside* between two people, not a mirror handing your own view back. |

Pick-privacy is load-bearing: you never see the other's tiles — only the described qualities cross. Realtime runs on a small tandem (Socket.IO) library with identity-based reconnect.

## Privacy

No game logging. Rooms are in-memory and ephemeral — no database, no writes of picks or readings; the game itself records nothing. When a room empties it is dropped. (The hosted site at `floored-demo.koher.app` keeps an anonymous, aggregate pageview count via a self-hosted first-party analytics service — no per-person identity, no IP stored, no third-party trackers — which never touches game content.) Optional grounding logging exists for private, consented tuning sessions only and is **off by default** (`FLOORED_GROUNDING`); leave it off and nothing about a game is ever written to disk.

## Configuration

All via environment variables — see `.env.example`. The essentials: `OPENROUTER_API_KEY` (required), `SESSION_SECRET`, `BASE_URL`, `PORT`. Optional: `FLOORED_DESCRIBE_MODEL`, `FLOORED_DIFFICULTY` (gentle/normal/tough), Google OAuth + `ALLOWED_EMAILS`, a `SITE_PASSWORD` wall, and the grounding flags.

## Deploy

Ships as a container — `captain-definition` is included (Node 20 Alpine, `EXPOSE 8040`). Any Docker host or CapRover instance works. Set the env vars on the host; enable WebSocket support and HTTPS.

## Tests

```bash
npm start &                        # or run in another shell
node smoke_brainstorm.js           # full game over Socket.IO
node smoke_ephemeral_identity.js   # two same-name players → distinct seats
```

## Licence

AGPL-3.0 — see [LICENSE](LICENSE). Because it is AGPL, a modified version offered to others over a network must also offer its source.

Built by Koher Architecture · [koher.app](https://koher.app)
