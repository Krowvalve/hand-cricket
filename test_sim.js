// Integration test: simulates two real players through the full flow —
// register, connect sockets, create/join room, toss, full match (both
// innings), result, points update, leaderboard, history, rematch, and a
// mid-match forfeit. Uses a persistent state tracker per socket (attached
// once, at connect time) to avoid any race between server broadcasts and
// listener registration — the same race a naive test (or a naive client)
// could hit if it attaches listeners reactively mid-flow.
const { io } = require('socket.io-client');

const BASE = 'http://localhost:3000';
let failures = 0;
function assert(cond, msg) {
  if (!cond) {
    failures++;
    console.error('FAIL:', msg);
  } else {
    console.log('ok  :', msg);
  }
}

async function api(path, opts = {}) {
  const res = await fetch(BASE + '/api' + path, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

function rand(n) {
  return 1 + Math.floor(Math.random() * n);
}

function once(socket, event) {
  return new Promise((resolve) => socket.once(event, resolve));
}

function emitAsync(socket, event, payload) {
  return new Promise((resolve) => socket.emit(event, payload, resolve));
}

// Persistent tracker: subscribes once, keeps the latest state, and lets us
// await arbitrary predicates against it without ever missing an update.
function trackState(sock, autoPick) {
  const t = { state: null, waiters: [] };
  sock.on('room:update', (s) => {
    t.state = s;
    if (autoPick && s.phase === 'playing' && !s.yourPickSubmitted) {
      sock.emit('ball:pick', { code: s.code, number: rand(20) }, () => {});
    }
    t.waiters = t.waiters.filter((w) => {
      if (w.predicate(s)) {
        w.resolve(s);
        return false;
      }
      return true;
    });
  });
  return t;
}

function waitFor(t, predicate, label, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (t.state && predicate(t.state)) return resolve(t.state);
    const timer = setTimeout(() => reject(new Error('waitFor timeout: ' + label)), timeoutMs);
    t.waiters.push({
      predicate: (s) => predicate(s),
      resolve: (s) => {
        clearTimeout(timer);
        resolve(s);
      },
    });
  });
}

function connect(token) {
  return io(BASE, { auth: { token }, transports: ['websocket'] });
}

async function main() {
  const suffix = Date.now().toString(36).slice(-6);
  const uname1 = 'p1_' + suffix;
  const uname2 = 'p2_' + suffix;

  // --- Registration ---
  const reg1 = await api('/register', { method: 'POST', body: { username: uname1, password: 'password1' } });
  const reg2 = await api('/register', { method: 'POST', body: { username: uname2, password: 'password2' } });
  assert(reg1.status === 200 && reg1.data.token, 'player1 registers and gets a token');
  assert(reg2.status === 200 && reg2.data.token, 'player2 registers and gets a token');
  assert(reg1.data.user.points === 1000, 'player1 starts at 1000 points');

  const dupe = await api('/register', { method: 'POST', body: { username: uname1, password: 'password1' } });
  assert(dupe.status === 409, 'duplicate username is rejected');

  const badLogin = await api('/login', { method: 'POST', body: { username: uname1, password: 'wrongpass' } });
  assert(badLogin.status === 401, 'wrong password is rejected');

  const login1 = await api('/login', { method: 'POST', body: { username: uname1, password: 'password1' } });
  assert(login1.status === 200 && login1.data.token, 'player1 can log in');

  const token1 = reg1.data.token;
  const token2 = reg2.data.token;
  const uid1 = reg1.data.user.id;
  const uid2 = reg2.data.user.id;

  const badSock = io(BASE, { auth: { token: 'garbage' }, transports: ['websocket'] });
  const connErr = await Promise.race([
    once(badSock, 'connect_error').then(() => 'rejected'),
    once(badSock, 'connect').then(() => 'accepted'),
  ]);
  assert(connErr === 'rejected', 'socket with invalid token is rejected');
  badSock.close();

  // --- Connect real sockets, attach persistent trackers immediately ---
  const sockA = connect(token1);
  const sockB = connect(token2);
  await Promise.all([once(sockA, 'connect'), once(sockB, 'connect')]);
  assert(true, 'both players connect via socket.io');
  const trackA = trackState(sockA, true);
  const trackB = trackState(sockB, true);

  // --- Room create/join ---
  const createRes = await emitAsync(sockA, 'room:create', {});
  assert(createRes.ok, 'player1 creates a room');
  const code = createRes.room.code;
  assert(/^[A-Z0-9]{6}$/.test(code), `room code looks valid: ${code}`);

  const badJoin = await emitAsync(sockB, 'room:join', { code: 'ZZZZZZ' });
  assert(badJoin.ok === false, 'joining a nonexistent room fails cleanly');

  const joinRes = await emitAsync(sockB, 'room:join', { code });
  assert(joinRes.ok, 'player2 joins the room with the code');

  const reg3 = await api('/register', { method: 'POST', body: { username: 'p3_' + suffix, password: 'password3' } });
  const sockC = connect(reg3.data.token);
  await once(sockC, 'connect');
  const overflowJoin = await emitAsync(sockC, 'room:join', { code });
  assert(overflowJoin.ok === false, 'a full room rejects a third player');
  sockC.close();

  // --- Toss ---
  const tossState = await waitFor(trackA, (s) => s.toss && s.toss.callerId, 'toss caller assigned');
  const callerId = tossState.toss.callerId;
  assert(callerId === uid1 || callerId === uid2, 'toss caller is assigned to one of the two players');

  const callerSock = callerId === uid1 ? sockA : sockB;
  const tossCallRes = await emitAsync(callerSock, 'toss:call', { code, call: 'odd' });
  assert(tossCallRes.ok, 'toss caller calls odd/even');

  const tossResolved = Promise.all([once(sockA, 'toss:resolved'), once(sockB, 'toss:resolved')]);
  const pickA = await emitAsync(sockA, 'toss:pick', { code, number: rand(20) });
  const pickB = await emitAsync(sockB, 'toss:pick', { code, number: rand(20) });
  assert(pickA.ok && pickB.ok, 'both players submit a toss number');
  const [tossEventA] = await tossResolved;
  assert(tossEventA.type === 'toss_resolved' && tossEventA.winnerId, 'toss resolves with a winner');

  const tossWinnerSock = tossEventA.winnerId === uid1 ? sockA : sockB;
  const roleRes = await emitAsync(tossWinnerSock, 'role:choose', { code, role: 'bat' });
  assert(roleRes.ok, 'toss winner chooses to bat first');

  // --- Play the full match (both innings) — trackers auto-pick every ball ---
  const finalState = await waitFor(trackA, (s) => s.phase === 'finished', 'match finished', 30000);
  assert(finalState.phase === 'finished', 'match reaches finished phase');
  assert(finalState.result, 'match has a result object');
  const s1 = finalState.result.scores[uid1];
  const s2 = finalState.result.scores[uid2];
  assert(typeof s1 === 'number' && typeof s2 === 'number', `both scores are numbers (${s1} vs ${s2})`);
  assert(finalState.result.isTie || finalState.result.winnerId === uid1 || finalState.result.winnerId === uid2, 'result has a winner or a tie');
  if (!finalState.result.isTie) {
    const winnerScore = finalState.result.winnerId === uid1 ? s1 : s2;
    const loserScore = finalState.result.winnerId === uid1 ? s2 : s1;
    assert(winnerScore >= loserScore, 'winner score is >= loser score');
  }

  // --- Verify points were persisted ---
  await new Promise((r) => setTimeout(r, 300));
  const me1 = await api('/me', { token: token1 });
  const me2 = await api('/me', { token: token2 });
  const totalPointsDelta = (me1.data.user.points - 1000) + (me2.data.user.points - 1000);
  assert(me1.data.user.matchesPlayed === 1 && me2.data.user.matchesPlayed === 1, 'both users have matchesPlayed = 1');
  if (finalState.result.isTie) {
    assert(totalPointsDelta === 0, 'tie: no net points change');
  } else {
    assert(totalPointsDelta === 10, `win/loss points are symmetric-ish (win +25, loss -15 => net +10), got ${totalPointsDelta}`);
  }

  // --- Leaderboard & history ---
  const lb = await api('/leaderboard?limit=50');
  assert(lb.status === 200 && Array.isArray(lb.data.leaderboard), 'leaderboard endpoint responds');
  const inBoard = lb.data.leaderboard.some((u) => u.id === uid1);
  assert(inBoard, 'player1 appears on the leaderboard');

  const hist1 = await api('/history', { token: token1 });
  assert(hist1.data.history.length === 1, 'player1 has 1 match in history');
  assert(hist1.data.history[0].opponentName === uname2, 'history correctly names the opponent');

  // --- Rematch flow ---
  const rematchRes = await emitAsync(sockA, 'match:rematch', { code });
  assert(rematchRes.ok, 'rematch can be started after match finished');

  const tossState2 = await waitFor(trackA, (s) => s.toss && s.toss.callerId, 'rematch toss caller assigned');
  const callerId2 = tossState2.toss.callerId;
  const callerSock2 = callerId2 === uid1 ? sockA : sockB;
  await emitAsync(callerSock2, 'toss:call', { code, call: 'even' });
  const tossResolved2 = Promise.all([once(sockA, 'toss:resolved'), once(sockB, 'toss:resolved')]);
  await emitAsync(sockA, 'toss:pick', { code, number: rand(20) });
  await emitAsync(sockB, 'toss:pick', { code, number: rand(20) });
  const [tossEvent2] = await tossResolved2;
  const winnerSock2 = tossEvent2.winnerId === uid1 ? sockA : sockB;
  await emitAsync(winnerSock2, 'role:choose', { code, role: 'bowl' });

  // Let a couple of balls play out for real before forfeiting mid-match.
  await waitFor(trackA, (s) => s.phase === 'playing', 'rematch reaches playing phase');

  const forfeitedPromise = Promise.all([once(sockA, 'match:forfeited'), once(sockB, 'match:forfeited')]);
  const quitRes = await emitAsync(sockB, 'match:quit', { code });
  assert(quitRes.ok, 'player2 can forfeit mid-match');
  const [forfeitEvent] = await forfeitedPromise;
  assert(forfeitEvent.result.winnerId === uid1, 'forfeit correctly awards win to the remaining player');
  assert(forfeitEvent.result.reason === 'forfeit', 'forfeit result is tagged with reason=forfeit');

  // --- Return to lobby ---
  const lobbyRes = await emitAsync(sockA, 'room:return_to_lobby', { code });
  assert(lobbyRes.ok, 'return to lobby works after match ends');

  sockA.close();
  sockB.close();

  console.log(`\n${failures === 0 ? 'ALL TESTS PASSED' : failures + ' TEST(S) FAILED'}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
