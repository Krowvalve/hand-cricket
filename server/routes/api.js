// server/routes/api.js
const express = require('express');
const db = require('../db');
const { hashPassword, comparePassword, signToken, requireAuth } = require('../auth');

const router = express.Router();

const USERNAME_RE = /^[a-zA-Z0-9_]{3,16}$/;

function buildProfile(user) {
  const publicUser = db.toPublicUser(user);
  return {
    ...publicUser,
    rank: db.getUserRank(user.id),
  };
}

router.post('/register', async (req, res) => {
  try {
    const { username, password } = req.body || {};

    if (!username || !USERNAME_RE.test(username)) {
      return res.status(400).json({
        error: 'Username must be 3-16 characters: letters, numbers, underscores only.',
      });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (db.getUserByUsername(username)) {
      return res.status(409).json({ error: 'That username is already taken.' });
    }

    const passwordHash = await hashPassword(password);
    const user = db.createUser(username, passwordHash);
    const token = signToken(user);
    res.json({ token, user: buildProfile(user) });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Something went wrong creating your account.' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    const user = db.getUserByUsername(username);
    if (!user) {
      return res.status(401).json({ error: 'Incorrect username or password.' });
    }
    const ok = await comparePassword(password, user.passwordHash);
    if (!ok) {
      return res.status(401).json({ error: 'Incorrect username or password.' });
    }
    const token = signToken(user);
    res.json({ token, user: buildProfile(user) });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Something went wrong logging you in.' });
  }
});

router.get('/me', requireAuth, (req, res) => {
  const user = db.getUserById(req.user.userId);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  res.json({ user: buildProfile(user) });
});

router.get('/leaderboard', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  res.json({ leaderboard: db.getLeaderboard(limit) });
});

router.get('/history', requireAuth, (req, res) => {
  const history = db.getUserMatchHistory(req.user.userId, 30);
  res.json({ history });
});

module.exports = router;
