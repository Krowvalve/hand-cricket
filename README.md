# Hand Cricket Online

A fully functional real-time multiplayer hand cricket game: accounts, a
points-based ranked leaderboard, private rooms with shareable codes, and
live 1v1 gameplay synced over WebSockets. Built with Node.js, Express,
Socket.IO, and vanilla JS (no build step required).

## Features

- **Accounts** — register/login with a username and password (hashed with
  bcrypt), JWT-based sessions.
- **Hand cricket gameplay** — pick a number 1–20 each ball; matching
  numbers = the batter is out, otherwise the batter scores that many runs.
  Odd/even toss to decide who bats first, second innings chases a target.
- **Ranking** — everyone starts at 1000 points, +25 for a win, −15 for a
  loss (floored at 0), with wins/losses/ties tracked per player.
- **Leaderboard** — top players ranked by points.
- **Rooms** — create a room to get a 6-character code, share it, and your
  friend joins with that code. Strictly 1v1 per room.
- **Real-time sync** — both players see the toss, every ball, and the
  result instantly via Socket.IO. Includes reconnect handling (a dropped
  player gets ~25 seconds to rejoin before it counts as a forfeit),
  mid-match forfeit, rematch, and return-to-lobby.
- **Responsive UI** — works on phones, tablets, and desktop.

## Tech stack

- **Backend:** Node.js, Express, Socket.IO
- **Auth:** JWT + bcrypt
- **Data storage:** a lightweight JSON file datastore (`data/db.json`) —
  zero setup, no external database server required. See "About the
  database" below if you want to swap in something heavier later.
- **Frontend:** vanilla HTML/CSS/JS, no framework or build step — open it
  and it just runs.

## Setup

**Requirements:** Node.js 18 or newer.

```bash
# 1. Install dependencies
npm install

# 2. (Optional but recommended) configure your environment
cp .env.example .env
# then edit .env and set a real JWT_SECRET — required before deploying
# publicly, since anyone who knows the default secret could forge login
# tokens. Not required just to try it out locally.

# 3. Start the server
npm start
```

The app is now running at **http://localhost:3000**. Open it in a
browser tab. To play a match, open a second browser tab (or a different
browser, or a friend's device on the same network) and use the room code
from the first tab.

There's no separate database to install or configure — the first time
the server runs, it creates `data/db.json` automatically to store users
and match history.

### Playing across two devices on the same network

If you and a friend are on the same wifi, find your machine's local IP
(e.g. `192.168.1.42` — run `ipconfig` on Windows or `ifconfig`/`ip a` on
Mac/Linux) and have them visit `http://<that-ip>:3000` instead of
`localhost`.

### Development mode

`npm run dev` runs the same server; if you install `nodemon`
(`npm install -D nodemon`) it will restart automatically on file changes.

## Deploying to get a public link

This is a normal Node.js + WebSocket app, so it deploys cleanly to any
host that supports persistent Node processes and WebSockets — for
example **Render**, **Railway**, or **Fly.io** (all have free tiers).
The general steps on any of them:

1. Push this project to a GitHub repo (the included `.gitignore` already
   excludes `node_modules` and local data).
2. Create a new "Web Service" pointing at that repo.
3. Build command: `npm install`. Start command: `npm start`.
4. Set the `JWT_SECRET` environment variable in the host's dashboard to
   a real random value (see the comment in `.env.example` for how to
   generate one).
5. Once deployed you'll get a public URL — that's your shareable link.

Two things worth knowing about the current storage layer if you deploy
somewhere with an ephemeral filesystem (some free tiers wipe disk on
every deploy/restart): `data/db.json` won't survive that. For a quick
demo it's fine; for something longer-lived, see below.

## About the database

Everything is stored in a single JSON file (`data/db.json`) written
through a small internal datastore module (`server/db.js`) with safe
sequential writes. This keeps setup to just `npm install` — nothing to
provision. It comfortably handles casual/small-scale use.

If you outgrow it, `server/db.js` is a small, isolated module — the rest
of the app (routes, sockets, game engine) only calls its exported
functions, so swapping in SQLite/Postgres later means rewriting that one
file rather than touching game logic.

## Project structure

```
server.js                    App entry point (Express + Socket.IO setup)
server/
  auth.js                    JWT signing/verification, password hashing
  db.js                      JSON file datastore (users, matches)
  routes/api.js               REST endpoints: register, login, me,
                              leaderboard, history
  game/
    handCricketEngine.js      Pure game rules: toss, innings, scoring,
                              win/forfeit resolution
    rooms.js                  In-memory room state, join codes, cleanup
  sockets/index.js            All real-time events (rooms, toss, ball
                              picks, forfeit, rematch, disconnects)
public/
  index.html                  App shell
  css/style.css                Styling (scoreboard/flip-tile theme)
  js/api.js                    Thin fetch wrapper for the REST endpoints
  js/app.js                    All frontend view/state logic + Socket.IO
                              client handling
data/db.json                  Auto-created on first run
test_sim.js                   End-to-end integration test (see below)
```

## How to play

1. **Register** with a username and password, then you're in the lobby —
   it shows your points, record, the leaderboard, and recent matches.
2. **Create a room** to get a 6-character code, or **join** a friend's
   code.
3. **Toss:** one player calls odd/even, then both secretly pick a number
   1–20; the sum's parity decides the toss winner, who then chooses to
   bat or bowl first.
4. **Each ball:** both players pick a number 1–20 at the same time. Same
   number = the batter is out. Different numbers = the batter scores
   that many runs.
5. **Innings switch:** once the first batter is out, the bowler bats,
   needing to beat that score to win.
6. **Result:** higher score wins (a tie is possible). Winner gets +25
   points, loser −15. Rematch in the same room, or return to the lobby.

There's also a forfeit option mid-match, and a ~25 second grace period
to reconnect if you get disconnected before it counts as a forfeit.

## Verifying it works: automated integration test

Included is `test_sim.js`, a script that spins up two simulated players
end-to-end over real HTTP + Socket.IO connections against a running
server — registration, login, room creation/joining, the toss, a full
two-innings match, points/leaderboard/history updates, a rematch, and a
mid-match forfeit (30 assertions total). Useful if you modify the game
logic and want a fast sanity check.

```bash
# In one terminal:
npm start

# In another terminal, with the server running:
node test_sim.js
```

You should see a line of `ok :` output for each check and
`ALL TESTS PASSED` at the end.
