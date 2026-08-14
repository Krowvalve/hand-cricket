// server/db.js
//
// Lightweight, dependency-free persistence layer.
//
// Why not Postgres/Mongo/SQLite? This app ships as a single self-contained
// Node process that should `npm install && npm start` on any machine or
// host with zero native build tools and zero external services to
// provision. A JSON document file gives us real persistence (survives
// restarts, easy to back up, human-readable) without that risk. All writes
// are synchronous and funneled through one queue, so it's safe under
// Node's single-threaded event loop. If you outgrow this (thousands of
// concurrent users), swap this module out for Postgres/Mongo — every
// function below is a natural mapping to a SQL table or collection.

const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');

const STARTING_POINTS = 1000;

function defaultState() {
  return {
    users: [],
    matches: [],
    nextUserId: 1,
    nextMatchId: 1,
  };
}

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify(defaultState(), null, 2));
  }
}

ensureDataFile();

let state;
try {
  state = JSON.parse(fs.readFileSync(DB_PATH, 'utf-8'));
} catch (err) {
  console.error('Failed to read database file, starting fresh:', err.message);
  state = defaultState();
}

// Backfill in case of older/partial files
state.users = state.users || [];
state.matches = state.matches || [];
state.nextUserId = state.nextUserId || 1;
state.nextMatchId = state.nextMatchId || 1;

function persist() {
  // Synchronous write: simple, and small enough at this scale that it will
  // never be a bottleneck. Avoids any read-modify-write race conditions.
  fs.writeFileSync(DB_PATH, JSON.stringify(state, null, 2));
}

function normalizeUsername(username) {
  return String(username || '').trim().toLowerCase();
}

function getUserByUsername(username) {
  const norm = normalizeUsername(username);
  return state.users.find((u) => u.usernameLower === norm) || null;
}

function getUserById(id) {
  return state.users.find((u) => u.id === id) || null;
}

function createUser(username, passwordHash) {
  const user = {
    id: state.nextUserId++,
    username: String(username).trim(),
    usernameLower: normalizeUsername(username),
    passwordHash,
    points: STARTING_POINTS,
    wins: 0,
    losses: 0,
    ties: 0,
    matchesPlayed: 0,
    createdAt: new Date().toISOString(),
  };
  state.users.push(user);
  persist();
  return user;
}

function toPublicUser(user) {
  if (!user) return null;
  const { passwordHash, usernameLower, ...publicFields } = user;
  return publicFields;
}

function getLeaderboard(limit = 50) {
  return [...state.users]
    .sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      const aRatio = a.wins / Math.max(1, a.wins + a.losses);
      const bRatio = b.wins / Math.max(1, b.wins + b.losses);
      if (bRatio !== aRatio) return bRatio - aRatio;
      return b.wins - a.wins;
    })
    .slice(0, limit)
    .map((u, idx) => ({ ...toPublicUser(u), rank: idx + 1 }));
}

function getUserRank(userId) {
  const board = getLeaderboard(state.users.length || 1);
  const entry = board.find((u) => u.id === userId);
  return entry ? entry.rank : null;
}

// pointsChange: { [userId]: delta }
function recordMatchResult({ player1, player2, winnerId, isTie, score1, score2, pointsChange, reason }) {
  const match = {
    id: state.nextMatchId++,
    player1Id: player1.userId,
    player1Name: player1.username,
    player2Id: player2.userId,
    player2Name: player2.username,
    winnerId: isTie ? null : winnerId,
    isTie: !!isTie,
    score1,
    score2,
    reason: reason || 'completed',
    pointsChange,
    playedAt: new Date().toISOString(),
  };
  state.matches.push(match);

  [player1, player2].forEach((p) => {
    const user = getUserById(p.userId);
    if (!user) return;
    const delta = pointsChange[p.userId] || 0;
    user.points = Math.max(0, user.points + delta);
    user.matchesPlayed += 1;
    if (isTie) {
      user.ties += 1;
    } else if (winnerId === p.userId) {
      user.wins += 1;
    } else {
      user.losses += 1;
    }
  });

  persist();
  return match;
}

function getUserMatchHistory(userId, limit = 20) {
  return state.matches
    .filter((m) => m.player1Id === userId || m.player2Id === userId)
    .sort((a, b) => new Date(b.playedAt) - new Date(a.playedAt))
    .slice(0, limit)
    .map((m) => {
      const isPlayer1 = m.player1Id === userId;
      const opponentName = isPlayer1 ? m.player2Name : m.player1Name;
      const myScore = isPlayer1 ? m.score1 : m.score2;
      const oppScore = isPlayer1 ? m.score2 : m.score1;
      let result = 'tie';
      if (!m.isTie) result = m.winnerId === userId ? 'win' : 'loss';
      return {
        id: m.id,
        opponentName,
        myScore,
        oppScore,
        result,
        pointsChange: m.pointsChange[userId] || 0,
        playedAt: m.playedAt,
      };
    });
}

module.exports = {
  STARTING_POINTS,
  getUserByUsername,
  getUserById,
  createUser,
  toPublicUser,
  getLeaderboard,
  getUserRank,
  recordMatchResult,
  getUserMatchHistory,
};
