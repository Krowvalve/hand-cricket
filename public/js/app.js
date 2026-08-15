// public/js/app.js
// Vanilla-JS single page app. No build step, no framework — just a small
// render() function that redraws #view-root based on a handful of state
// variables, plus a Socket.IO connection for everything live.

(() => {
  const ROOM_CODE_KEY = 'handcricket_room_code';
  const NUMS = Array.from({ length: 20 }, (_, i) => i + 1);

  // ---- App state ---------------------------------------------------------
  let currentUser = null;
  let socket = null;
  let roomState = null; // last "room:update" payload, personalized for me
  let authMode = 'login';
  let authError = '';
  let lobbyError = '';
  let roomError = '';
  let joining = false;
  let leaderboardData = null;
  let historyData = null;

  let myTossPick = null;
  let myBallPick = null;

  let pendingTossReveal = null; // { picks, sum, parity, call, winnerId }
  let pendingBallReveal = null; // ball:resolved event
  let pendingInningsBreak = null; // { firstInningsScore, target, newBattingId, newBowlingId }
  let connectionNotice = ''; // banner text, e.g. opponent reconnecting

  const root = () => document.getElementById('view-root');

  // ---- Boot ---------------------------------------------------------------
  document.addEventListener('DOMContentLoaded', init);

  async function init() {
    document.getElementById('logout-btn').addEventListener('click', logout);
    const token = Api.getToken();
    if (token) {
      try {
        const { user } = await Api.me();
        currentUser = user;
        connectSocket();
      } catch (err) {
        Api.setToken(null);
        currentUser = null;
      }
    }
    render();
  }

  let hasConnectedOnce = false;

  function connectSocket() {
    socket = io({ auth: { token: Api.getToken() } });

    socket.on('connect', () => {
      const wasShowingNotice = connectionNotice !== '';
      connectionNotice = '';
      const savedCode = localStorage.getItem(ROOM_CODE_KEY);
      if (savedCode && (!roomState || roomState.code !== savedCode)) {
        socket.emit('room:join', { code: savedCode }, (res) => {
          if (!res.ok) {
            localStorage.removeItem(ROOM_CODE_KEY);
          }
        });
      }
      // Only redraw on the very first connection, or when clearing a
      // "reconnecting..." banner. Redrawing on every ordinary reconnect
      // wipes out whatever the player is mid-typing (e.g. a room code),
      // since it destroys and recreates the whole view including any
      // focused <input>.
      if (!hasConnectedOnce || wasShowingNotice) {
        hasConnectedOnce = true;
        render();
      }
    });

    socket.on('connect_error', (err) => {
      if (err && /auth/i.test(err.message || '')) {
        logout();
      }
    });

    socket.on('disconnect', () => {
      if (roomState && roomState.phase === 'playing') {
        connectionNotice = 'Connection lost — trying to reconnect...';
        render();
      }
    });

    socket.on('room:update', (state) => {
      roomState = state;
      if (state) localStorage.setItem(ROOM_CODE_KEY, state.code);
      else localStorage.removeItem(ROOM_CODE_KEY);

      const opponent = getOpponent();
      if (opponent && !opponent.connected && isMatchLive(state.phase)) {
        connectionNotice = `${opponent.username} disconnected — waiting for them to reconnect...`;
      } else if (opponent && opponent.connected) {
        connectionNotice = '';
      }
      if (!pendingBallReveal && !pendingInningsBreak) render();
    });

    socket.on('toss:resolved', (event) => {
      pendingTossReveal = event;
      render();
      setTimeout(() => {
        pendingTossReveal = null;
        myTossPick = null;
        render();
      }, 1700);
    });

    socket.on('ball:resolved', (event) => {
      pendingBallReveal = event;
      render();
      setTimeout(() => {
        pendingBallReveal = null;
        myBallPick = null;
        if (event.inningsBreak) {
          pendingInningsBreak = event.inningsBreak;
          render();
          setTimeout(() => {
            pendingInningsBreak = null;
            render();
          }, 2200);
        } else {
          render();
        }
      }, 1700);
    });

    socket.on('match:forfeited', () => {
      connectionNotice = '';
      pendingBallReveal = null;
      pendingInningsBreak = null;
      pendingTossReveal = null;
      render();
    });

    socket.on('match:rematch_started', () => {
      myTossPick = null;
      myBallPick = null;
      pendingTossReveal = null;
      pendingBallReveal = null;
      pendingInningsBreak = null;
      render();
    });
  }

  function logout() {
    Api.setToken(null);
    localStorage.removeItem(ROOM_CODE_KEY);
    if (socket) {
      socket.disconnect();
      socket = null;
    }
    currentUser = null;
    roomState = null;
    render();
  }

  // ---- Helpers --------------------------------------------------------------

  function isMatchLive(phase) {
    return phase && phase !== 'waiting' && phase !== 'finished';
  }

  function getMe() {
    return roomState ? roomState.players.find((p) => p.userId === currentUser.id) : null;
  }

  function getOpponent() {
    return roomState ? roomState.players.find((p) => p.userId !== currentUser.id) : null;
  }

  function esc(str) {
    const div = document.createElement('div');
    div.textContent = String(str == null ? '' : str);
    return div.innerHTML;
  }

  function roomErrorBannerHTML() {
    return roomError ? `<div class="error-box">${esc(roomError)}</div>` : '';
  }

  function numberGridHTML({ disabled, pickedNumber, idPrefix }) {
    return `<div class="number-grid" id="${idPrefix}-grid">
      ${NUMS.map(
        (n) => `<button type="button" class="number-tile${pickedNumber === n ? ' picked' : ''}"
          data-num="${n}" ${disabled ? 'disabled' : ''}>${n}</button>`
      ).join('')}
    </div>`;
  }

  function bindNumberGrid(idPrefix, onPick) {
    const grid = document.getElementById(`${idPrefix}-grid`);
    if (!grid) return;
    grid.querySelectorAll('.number-tile').forEach((btn) => {
      btn.addEventListener('click', () => onPick(parseInt(btn.dataset.num, 10)));
    });
  }

  // ---- Master render ----------------------------------------------------

  function render() {
    const userBar = document.getElementById('appbar-user');

    if (!currentUser) {
      userBar.classList.add('hidden');
      root().innerHTML = renderAuthHTML();
      bindAuthEvents();
      return;
    }

    userBar.classList.remove('hidden');
    document.getElementById('appbar-username').textContent = currentUser.username;
    document.getElementById('appbar-points').textContent = `${currentUser.points} pts`;

    if (!roomState) {
      root().innerHTML = renderLobbyHTML();
      bindLobbyEvents();
      loadLeaderboard();
      loadHistory();
      return;
    }

    if (pendingTossReveal) {
      root().innerHTML = renderTossRevealHTML(pendingTossReveal);
      return;
    }
    if (pendingBallReveal) {
      root().innerHTML = renderBallRevealHTML(pendingBallReveal);
      return;
    }
    if (pendingInningsBreak) {
      root().innerHTML = renderInningsBreakHTML(pendingInningsBreak);
      return;
    }

    switch (roomState.phase) {
      case 'waiting':
        root().innerHTML = renderWaitingHTML();
        bindWaitingEvents();
        break;
      case 'toss_call':
      case 'toss_pick':
      case 'toss_role':
        root().innerHTML = renderTossHTML();
        bindTossEvents();
        break;
      case 'playing':
        root().innerHTML = renderGameHTML();
        bindGameEvents();
        break;
      case 'finished':
        root().innerHTML = renderResultHTML();
        bindResultEvents();
        break;
      default:
        root().innerHTML = '<p>Something went sideways. Try refreshing.</p>';
    }
  }

  // ---- Auth view ----------------------------------------------------------

  function renderAuthHTML() {
    const isLogin = authMode === 'login';
    return `
      <div class="card">
        <span class="eyebrow">Welcome</span>
        <h1>${isLogin ? 'Log in to play' : 'Create your account'}</h1>
        <div class="auth-tabs">
          <button data-mode="login" class="${isLogin ? 'active' : ''}">Log In</button>
          <button data-mode="register" class="${!isLogin ? 'active' : ''}">Sign Up</button>
        </div>
        ${authError ? `<div class="error-box">${esc(authError)}</div>` : ''}
        <form id="auth-form">
          <div class="field">
            <label for="auth-username">Username</label>
            <input id="auth-username" autocomplete="username" placeholder="e.g. gully_king" maxlength="16" required />
          </div>
          <div class="field">
            <label for="auth-password">Password</label>
            <input id="auth-password" type="password" autocomplete="${isLogin ? 'current-password' : 'new-password'}"
              placeholder="At least 6 characters" required />
          </div>
          <button type="submit" class="btn btn--primary">${isLogin ? 'Log In' : 'Create Account'}</button>
        </form>
        <p class="subtle center-text" style="margin-top:14px;">
          ${isLogin ? "New here?" : 'Already playing?'}
          <a href="#" id="auth-switch">${isLogin ? 'Create an account' : 'Log in instead'}</a>
        </p>
      </div>
    `;
  }

  function bindAuthEvents() {
    document.querySelectorAll('.auth-tabs button').forEach((btn) => {
      btn.addEventListener('click', () => {
        authMode = btn.dataset.mode;
        authError = '';
        render();
      });
    });
    document.getElementById('auth-switch').addEventListener('click', (e) => {
      e.preventDefault();
      authMode = isLoginMode() ? 'register' : 'login';
      authError = '';
      render();
    });
    document.getElementById('auth-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = document.getElementById('auth-username').value.trim();
      const password = document.getElementById('auth-password').value;
      authError = '';
      try {
        const fn = isLoginMode() ? Api.login : Api.register;
        const { token, user } = await fn(username, password);
        Api.setToken(token);
        currentUser = user;
        connectSocket();
        render();
      } catch (err) {
        authError = err.message;
        render();
      }
    });
  }

  function isLoginMode() {
    return authMode === 'login';
  }

  // ---- Lobby view ---------------------------------------------------------

  function renderLobbyHTML() {
    const board = leaderboardData;
    const history = historyData;
    return `
      <div class="card">
        <div class="profile-row">
          <div>
            <span class="eyebrow">Your record</span>
            <h2 class="mb-0">${esc(currentUser.username)}</h2>
          </div>
          <div class="profile-stats">
            <div class="stat"><span class="num">${currentUser.points}</span><span class="lbl">Points</span></div>
            <div class="stat"><span class="num">${currentUser.wins}</span><span class="lbl">Wins</span></div>
            <div class="stat"><span class="num">${currentUser.losses}</span><span class="lbl">Losses</span></div>
            <div class="stat"><span class="num">#${currentUser.rank || '—'}</span><span class="lbl">Rank</span></div>
          </div>
        </div>
      </div>

      <div class="card">
        <span class="eyebrow">Play</span>
        <h2>Start a match</h2>
        ${lobbyError ? `<div class="error-box">${esc(lobbyError)}</div>` : ''}
        <button class="btn btn--primary" id="create-room-btn" ${joining ? 'disabled' : ''}>Create Room</button>
        <p class="subtle center-text" style="margin:14px 0 8px;">— or join with a code —</p>
        <div class="join-row">
          <input id="join-code-input" placeholder="ABCD12" maxlength="6" />
          <button class="btn btn--gold btn--auto" id="join-room-btn" ${joining ? 'disabled' : ''}>Join</button>
        </div>
      </div>

      <div class="card">
        <span class="eyebrow">Leaderboard</span>
        <h2>Top players</h2>
        ${board ? renderLeaderboardTable(board) : '<p class="subtle">Loading...</p>'}
      </div>

      <div class="card">
        <span class="eyebrow">History</span>
        <h2>Recent matches</h2>
        ${history ? renderHistoryList(history) : '<p class="subtle">Loading...</p>'}
      </div>
    `;
  }

  function renderLeaderboardTable(board) {
    if (!board.length) return '<p class="subtle">No ranked players yet — be the first!</p>';
    return `<table class="leaderboard">
      <thead><tr><th>#</th><th>Player</th><th>Pts</th><th>W-L</th></tr></thead>
      <tbody>
        ${board
          .map(
            (u) => `<tr class="${u.id === currentUser.id ? 'you' : ''}">
              <td>${u.rank}</td>
              <td class="name-col">${esc(u.username)}</td>
              <td>${u.points}</td>
              <td>${u.wins}-${u.losses}</td>
            </tr>`
          )
          .join('')}
      </tbody>
    </table>`;
  }

  function renderHistoryList(history) {
    if (!history.length) return '<p class="subtle">No matches played yet. Create a room to get started!</p>';
    return history
      .map((h) => {
        const tagClass = h.result === 'win' ? 'win' : h.result === 'loss' ? 'loss' : 'tie';
        const sign = h.pointsChange > 0 ? '+' : '';
        return `<div class="history-item">
          <span class="history-tag ${tagClass}">${h.result}</span>
          <span>vs ${esc(h.opponentName)}</span>
          <span class="subtle">${h.myScore}-${h.oppScore}</span>
          <span style="font-family: var(--font-mono); font-weight:700;">${sign}${h.pointsChange}</span>
        </div>`;
      })
      .join('');
  }

  async function loadLeaderboard() {
    try {
      const { leaderboard } = await Api.leaderboard(20);
      leaderboardData = leaderboard;
      if (!roomState) render();
    } catch (err) {
      /* non-fatal */
    }
  }

  async function loadHistory() {
    try {
      const { history } = await Api.history();
      historyData = history;
      if (!roomState) render();
    } catch (err) {
      /* non-fatal */
    }
  }

  function bindLobbyEvents() {
    document.getElementById('create-room-btn').addEventListener('click', () => {
      lobbyError = '';
      joining = true;
      render();
      socket.emit('room:create', {}, (res) => {
        joining = false;
        if (res.ok) {
          roomState = res.room;
          localStorage.setItem(ROOM_CODE_KEY, res.room.code);
        } else {
          lobbyError = res.error;
        }
        render();
      });
    });

    document.getElementById('join-room-btn').addEventListener('click', doJoin);
    document.getElementById('join-code-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doJoin();
    });

    function doJoin() {
      const code = document.getElementById('join-code-input').value.trim().toUpperCase();
      if (!code) return;
      lobbyError = '';
      joining = true;
      render();
      socket.emit('room:join', { code }, (res) => {
        joining = false;
        if (res.ok) {
          roomState = res.room;
          localStorage.setItem(ROOM_CODE_KEY, res.room.code);
        } else {
          lobbyError = res.error;
        }
        render();
      });
    }
  }

  // ---- Waiting-for-opponent view -----------------------------------------

  function renderWaitingHTML() {
    return `
      <div class="card center-text">
        <span class="eyebrow">Room created</span>
        <h2>Share this code with a friend</h2>
        <div class="room-code-display">
          ${roomState.code}
          <button class="copy-btn" id="copy-code-btn">Copy</button>
        </div>
        <div class="spinner-line">
          <span class="dot-pulse"></span> Waiting for opponent to join...
        </div>
        <div style="margin-top:22px;">
          <button class="btn btn--ghost" id="cancel-room-btn" style="border:2px solid var(--ink);">Cancel &amp; return to lobby</button>
        </div>
      </div>
    `;
  }

  function bindWaitingEvents() {
    document.getElementById('copy-code-btn').addEventListener('click', () => {
      navigator.clipboard?.writeText(roomState.code).catch(() => {});
      const btn = document.getElementById('copy-code-btn');
      btn.textContent = 'Copied!';
      setTimeout(() => {
        if (btn) btn.textContent = 'Copy';
      }, 1500);
    });
    document.getElementById('cancel-room-btn').addEventListener('click', () => {
      socket.emit('room:leave', { code: roomState.code }, () => {
        roomState = null;
        localStorage.removeItem(ROOM_CODE_KEY);
        render();
      });
    });
  }

  // ---- Toss views ---------------------------------------------------------

  function renderTossHeader() {
    const opponent = getOpponent();
    return `
      <div class="matchup" style="margin-bottom:8px;">
        <div class="side"><div class="who">${esc(currentUser.username)} (You)</div></div>
        <div class="vs">VS</div>
        <div class="side"><div class="who">${esc(opponent ? opponent.username : '...')}</div></div>
      </div>
    `;
  }

  function renderTossHTML() {
    const toss = roomState.toss;
    const iAmCaller = toss.callerId === currentUser.id;

    let body = '';
    if (roomState.phase === 'toss_call') {
      body = iAmCaller
        ? `<h3 class="center-text">Call it in the air</h3>
           <div class="toss-call-row">
             <button class="toss-call-btn" data-call="odd">ODD</button>
             <button class="toss-call-btn" data-call="even">EVEN</button>
           </div>`
        : `<p class="waiting-note">${esc(getOpponent()?.username || 'Opponent')} is calling odd or even...</p>`;
    } else if (roomState.phase === 'toss_pick') {
      if (toss.youPicked) {
        body = `<p class="waiting-note">Locked in! Waiting for opponent's toss number...</p>`;
      } else {
        body = `
          <div class="picker-heading">
            <span class="instruction">Pick a secret number (1-20)</span>
            <p class="subtle">Call: <strong>${toss.call.toUpperCase()}</strong> — closest combined parity wins the toss</p>
          </div>
          ${numberGridHTML({ disabled: false, pickedNumber: myTossPick, idPrefix: 'toss' })}
        `;
      }
    } else if (roomState.phase === 'toss_role') {
      const iWonToss = toss.winnerId === currentUser.id;
      body = iWonToss
        ? `<h3 class="center-text">You won the toss!</h3>
           <p class="center-text subtle">Choose your move</p>
           <div class="btn-row">
             <button class="btn btn--turf" id="choose-bat-btn">🏏 Bat First</button>
             <button class="btn btn--primary" id="choose-bowl-btn">🎯 Bowl First</button>
           </div>`
        : `<p class="waiting-note">${esc(getOpponent()?.username || 'Opponent')} won the toss and is choosing to bat or bowl...</p>`;
    }

    return `<div class="card">${renderTossHeader()}${body}</div>`;
  }

  function bindTossEvents() {
    document.querySelectorAll('.toss-call-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        socket.emit('toss:call', { code: roomState.code, call: btn.dataset.call }, (res) => {
          if (!res.ok) {
            roomError = res.error;
            render();
          }
        });
      });
    });

    bindNumberGrid('toss', (num) => {
      myTossPick = num;
      render();
      socket.emit('toss:pick', { code: roomState.code, number: num }, (res) => {
        if (!res.ok) {
          myTossPick = null;
          roomError = res.error;
          render();
        }
      });
    });

    const batBtn = document.getElementById('choose-bat-btn');
    const bowlBtn = document.getElementById('choose-bowl-btn');
    if (batBtn) batBtn.addEventListener('click', () => chooseRole('bat'));
    if (bowlBtn) bowlBtn.addEventListener('click', () => chooseRole('bowl'));

    function chooseRole(role) {
      socket.emit('role:choose', { code: roomState.code, role }, (res) => {
        if (!res.ok) {
          roomError = res.error;
          render();
        }
      });
    }
  }

  function renderTossRevealHTML(event) {
    const me = getMe();
    const opponent = getOpponent();
    const myNum = event.picks[currentUser.id];
    const oppNum = opponent ? event.picks[opponent.userId] : null;
    const iWon = event.winnerId === currentUser.id;
    return `
      <div class="card center-text">
        <span class="eyebrow">Toss</span>
        <h2>Revealing numbers...</h2>
        <div class="reveal-row">
          <div class="reveal-slot">
            <div class="tag">You</div>
            <div class="flip-tile settled">${myNum}</div>
          </div>
          <div class="reveal-vs">+</div>
          <div class="reveal-slot">
            <div class="tag">${esc(opponent ? opponent.username : 'Opponent')}</div>
            <div class="flip-tile settled">${oppNum}</div>
          </div>
        </div>
        <p class="subtle">Sum: ${event.sum} (${event.parity}) — call was ${event.call.toUpperCase()}</p>
        <div class="ball-verdict ${iWon ? '' : 'out'}">${iWon ? 'You won the toss! 🎉' : `${esc(opponent ? opponent.username : 'Opponent')} won the toss`}</div>
      </div>
    `;
  }

  // ---- Gameplay view --------------------------------------------------------

  function renderMatchupHeader() {
    const me = getMe();
    const opponent = getOpponent();
    const myScore = roomState.scores[currentUser.id]?.runs ?? 0;
    const oppScore = opponent ? roomState.scores[opponent.userId]?.runs ?? 0 : 0;
    const myRole = roomState.battingId === currentUser.id ? 'bat' : 'bowl';
    const oppRole = myRole === 'bat' ? 'bowl' : 'bat';

    return `
      <div class="matchup">
        <div class="side">
          <span class="role-tag role-tag--${myRole}">${myRole === 'bat' ? 'Batting' : 'Bowling'}</span>
          <div class="who">${esc(currentUser.username)} (You)</div>
          <div class="score">${myScore}</div>
        </div>
        <div class="vs">VS</div>
        <div class="side">
          <span class="role-tag role-tag--${oppRole}">${oppRole === 'bat' ? 'Batting' : 'Bowling'}</span>
          <div class="who">${esc(opponent ? opponent.username : '...')}</div>
          <div class="score">${oppScore}</div>
        </div>
      </div>
      ${
        roomState.innings === 2
          ? `<div class="target-strip">Innings 2 — chasing ${roomState.target} to win (need ${Math.max(
              0,
              roomState.target - myScore
            )} more if you're batting)</div>`
          : ''
      }
    `;
  }

  function renderGameHTML() {
    const iAmSubmitted = roomState.yourPickSubmitted;
    return `
      <div class="card">
        ${connectionNotice ? `<div class="banner banner--warn">${esc(connectionNotice)}</div>` : ''}
        ${renderMatchupHeader()}
        <hr style="border:none; border-top:2px dashed var(--dust-dark); margin:18px 0;" />
        ${
          iAmSubmitted
            ? `<p class="waiting-note">You picked ${myBallPick ?? '?'}. Waiting for opponent...</p>`
            : `<div class="picker-heading"><span class="instruction">Pick your number!</span></div>
               ${numberGridHTML({ disabled: false, pickedNumber: myBallPick, idPrefix: 'ball' })}`
        }
        <div style="margin-top:18px; text-align:center;">
          <button class="btn btn--ghost" id="quit-match-btn" style="border:2px solid var(--ball); color:var(--ball); width:auto;">Forfeit match</button>
        </div>
      </div>
    `;
  }

  function bindGameEvents() {
    bindNumberGrid('ball', (num) => {
      myBallPick = num;
      render();
      socket.emit('ball:pick', { code: roomState.code, number: num }, (res) => {
        if (!res.ok) {
          myBallPick = null;
          roomError = res.error;
          render();
        }
      });
    });

    const quitBtn = document.getElementById('quit-match-btn');
    if (quitBtn) {
      quitBtn.addEventListener('click', () => {
        if (!confirm('Forfeit this match? Your opponent will be awarded the win.')) return;
        socket.emit('match:quit', { code: roomState.code }, () => {});
      });
    }
  }

  function renderBallRevealHTML(event) {
    const me = getMe();
    const opponent = getOpponent();
    const iAmBatting = event.battingId === currentUser.id;
    const myNum = iAmBatting ? event.batterNum : event.bowlerNum;
    const oppNum = iAmBatting ? event.bowlerNum : event.batterNum;
    const verdict = event.isOut ? 'OUT!' : `+${event.runs} run${event.runs === 1 ? '' : 's'}`;

    return `
      <div class="card center-text">
        ${renderMatchupHeader()}
        <div class="reveal-row">
          <div class="reveal-slot">
            <div class="tag">${esc(currentUser.username)}${iAmBatting ? ' (Bat)' : ' (Bowl)'}</div>
            <div class="flip-tile settled ${event.isOut ? 'out' : 'not-out'}">${myNum}</div>
          </div>
          <div class="reveal-vs">vs</div>
          <div class="reveal-slot">
            <div class="tag">${esc(opponent ? opponent.username : 'Opponent')}${iAmBatting ? ' (Bowl)' : ' (Bat)'}</div>
            <div class="flip-tile settled ${event.isOut ? 'out' : 'not-out'}">${oppNum}</div>
          </div>
        </div>
        <div class="ball-verdict ${event.isOut ? 'out' : 'runs'}">${verdict}</div>
      </div>
    `;
  }

  function renderInningsBreakHTML(brk) {
    const battingNow = roomState.players.find((p) => p.userId === brk.newBattingId);
    return `
      <div class="card center-text">
        <span class="eyebrow">Innings Break</span>
        <h2>First innings: ${brk.firstInningsScore} runs</h2>
        <p class="subtle">${esc(battingNow ? battingNow.username : 'Next batter')} now needs <strong>${brk.target}</strong> to win.</p>
      </div>
    `;
  }

  // ---- Result view ----------------------------------------------------------

  function renderResultHTML() {
    const result = roomState.result;
    const opponent = getOpponent();
    const isTie = result.isTie;
    const iWon = !isTie && result.winnerId === currentUser.id;
    const myScore = result.scores[currentUser.id] ?? 0;
    const oppScore = opponent ? result.scores[opponent.userId] ?? 0 : 0;
    const myPointsChange = result.pointsChange[currentUser.id] ?? 0;

    let headline;
    if (result.reason === 'forfeit') {
      headline = iWon ? `${esc(opponent ? opponent.username : 'Opponent')} left the match — you win!` : 'You forfeited the match';
    } else if (isTie) {
      headline = "It's a tie!";
    } else {
      headline = iWon ? 'You won! 🏆' : 'You lost this one';
    }

    return `
      <div class="card">
        <div class="result-hero">
          <div class="headline ${isTie ? '' : iWon ? 'you-won' : 'you-lost'}">${headline}</div>
          <span class="points-change ${myPointsChange >= 0 ? 'pos' : 'neg'}">${myPointsChange >= 0 ? '+' : ''}${myPointsChange} pts</span>
        </div>
        <div class="scorecard">
          <div class="col">
            <div class="name">${esc(currentUser.username)} (You)</div>
            <div class="runs">${myScore}</div>
          </div>
          <div class="col">
            <div class="name">${esc(opponent ? opponent.username : 'Opponent')}</div>
            <div class="runs">${oppScore}</div>
          </div>
        </div>
        <div class="btn-row">
          <button class="btn btn--gold" id="rematch-btn">Rematch</button>
          <button class="btn btn--primary" id="lobby-btn">Return to Lobby</button>
        </div>
      </div>
    `;
  }

  function bindResultEvents() {
    document.getElementById('rematch-btn').addEventListener('click', () => {
      socket.emit('match:rematch', { code: roomState.code }, (res) => {
        if (!res.ok) {
          roomError = res.error;
          render();
        }
      });
    });
    document.getElementById('lobby-btn').addEventListener('click', async () => {
      socket.emit('room:return_to_lobby', { code: roomState.code }, async () => {
        roomState = null;
        localStorage.removeItem(ROOM_CODE_KEY);
        try {
          const { user } = await Api.me();
          currentUser = user;
        } catch (e) {
          /* keep stale profile if refresh fails */
        }
        leaderboardData = null;
        historyData = null;
        render();
      });
    });
  }
})();
