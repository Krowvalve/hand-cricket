// server/game/handCricketEngine.js
//
// Pure game-logic functions. Every function takes a `room` object (see
// rooms.js for its shape) and mutates + returns it, plus an `event`
// describing what just happened so the socket layer can broadcast it.
// Keeping this separate from socket/networking code makes the rules easy
// to read, test, and reason about on their own.

const PHASES = {
  WAITING: 'waiting', // only one player has joined
  TOSS_CALL: 'toss_call', // host is calling odd/even
  TOSS_PICK: 'toss_pick', // both players secretly picking a toss number
  TOSS_ROLE: 'toss_role', // toss winner is choosing to bat or bowl
  PLAYING: 'playing', // an innings is live, players pick numbers each ball
  FINISHED: 'finished', // match is over
};

const MIN_NUMBER = 1;
const MAX_NUMBER = 20;

const WIN_POINTS = 25;
const LOSS_POINTS = 15;
const FORFEIT_WIN_POINTS = 15;
const FORFEIT_LOSS_POINTS = 20;

function isValidNumber(n) {
  return Number.isInteger(n) && n >= MIN_NUMBER && n <= MAX_NUMBER;
}

function otherPlayerId(room, userId) {
  const p = room.players.find((pl) => pl.userId !== userId);
  return p ? p.userId : null;
}

function playerByUserId(room, userId) {
  return room.players.find((p) => p.userId === userId) || null;
}

// --- Toss -------------------------------------------------------------

function startToss(room) {
  room.phase = PHASES.TOSS_CALL;
  room.toss = {
    callerId: room.players[0].userId,
    call: null,
    picks: {},
    winnerId: null,
  };
  return { type: 'toss_started', callerId: room.toss.callerId };
}

function setTossCall(room, userId, call) {
  if (room.phase !== PHASES.TOSS_CALL) throw new Error('Toss call is not open right now.');
  if (userId !== room.toss.callerId) throw new Error('Only the toss caller can call odd or even.');
  if (call !== 'odd' && call !== 'even') throw new Error('Call must be "odd" or "even".');
  room.toss.call = call;
  room.phase = PHASES.TOSS_PICK;
  return { type: 'toss_call_set', call };
}

function submitTossPick(room, userId, number) {
  if (room.phase !== PHASES.TOSS_PICK) throw new Error('Toss numbers are not open right now.');
  if (!isValidNumber(number)) throw new Error(`Pick a number between ${MIN_NUMBER} and ${MAX_NUMBER}.`);
  if (room.toss.picks[userId] !== undefined) throw new Error('You already picked your toss number.');

  room.toss.picks[userId] = number;

  const ids = room.players.map((p) => p.userId);
  const bothIn = ids.every((id) => room.toss.picks[id] !== undefined);
  if (!bothIn) {
    return { type: 'toss_pick_received', userId };
  }

  const sum = ids.reduce((acc, id) => acc + room.toss.picks[id], 0);
  const parity = sum % 2 === 0 ? 'even' : 'odd';
  const winnerId = parity === room.toss.call ? room.toss.callerId : otherPlayerId(room, room.toss.callerId);
  room.toss.winnerId = winnerId;
  room.phase = PHASES.TOSS_ROLE;

  return {
    type: 'toss_resolved',
    picks: { ...room.toss.picks },
    sum,
    parity,
    call: room.toss.call,
    winnerId,
  };
}

function chooseRole(room, userId, role) {
  if (room.phase !== PHASES.TOSS_ROLE) throw new Error('Role selection is not open right now.');
  if (userId !== room.toss.winnerId) throw new Error('Only the toss winner chooses to bat or bowl.');
  if (role !== 'bat' && role !== 'bowl') throw new Error('Role must be "bat" or "bowl".');

  const opponentId = otherPlayerId(room, userId);
  room.battingId = role === 'bat' ? userId : opponentId;
  room.bowlingId = role === 'bat' ? opponentId : userId;
  room.innings = 1;
  room.target = null;
  room.currentPicks = {};
  room.lastBall = null;
  room.scores = {
    [room.players[0].userId]: { runs: 0, balls: 0 },
    [room.players[1].userId]: { runs: 0, balls: 0 },
  };
  room.phase = PHASES.PLAYING;

  return {
    type: 'innings_started',
    battingId: room.battingId,
    bowlingId: room.bowlingId,
    innings: room.innings,
    target: room.target,
  };
}

// --- Gameplay -----------------------------------------------------------

function submitBallPick(room, userId, number) {
  if (room.phase !== PHASES.PLAYING) throw new Error('The match is not in a live ball right now.');
  if (userId !== room.battingId && userId !== room.bowlingId) {
    throw new Error('You are not part of this match.');
  }
  if (!isValidNumber(number)) throw new Error(`Pick a number between ${MIN_NUMBER} and ${MAX_NUMBER}.`);
  if (room.currentPicks[userId] !== undefined) throw new Error('You already picked for this ball.');

  room.currentPicks[userId] = number;

  const bothIn =
    room.currentPicks[room.battingId] !== undefined && room.currentPicks[room.bowlingId] !== undefined;

  if (!bothIn) {
    return { type: 'ball_pick_received', userId };
  }

  return resolveBall(room);
}

function resolveBall(room) {
  const batterNum = room.currentPicks[room.battingId];
  const bowlerNum = room.currentPicks[room.bowlingId];
  const isOut = batterNum === bowlerNum;
  const runs = isOut ? 0 : batterNum;

  room.scores[room.battingId].runs += runs;
  room.scores[room.battingId].balls += 1;
  room.currentPicks = {};

  const ballEvent = {
    type: 'ball_resolved',
    innings: room.innings,
    battingId: room.battingId,
    bowlingId: room.bowlingId,
    batterNum,
    bowlerNum,
    runs,
    isOut,
    scores: cloneScores(room.scores),
  };

  if (isOut) {
    if (room.innings === 1) {
      const firstInningsScore = room.scores[room.battingId].runs;
      room.target = firstInningsScore + 1;
      const prevBatter = room.battingId;
      const prevBowler = room.bowlingId;
      room.battingId = prevBowler;
      room.bowlingId = prevBatter;
      room.innings = 2;
      room.lastBall = ballEvent;
      return {
        ...ballEvent,
        matchOver: false,
        inningsBreak: {
          firstInningsScore,
          target: room.target,
          newBattingId: room.battingId,
          newBowlingId: room.bowlingId,
        },
      };
    }
    // Out in the second innings: match is over.
    room.phase = PHASES.FINISHED;
    room.result = buildResult(room);
    room.lastBall = ballEvent;
    return { ...ballEvent, matchOver: true, result: room.result };
  }

  // Not out — check if the chase has been completed.
  if (room.innings === 2 && room.scores[room.battingId].runs >= room.target) {
    room.phase = PHASES.FINISHED;
    room.result = buildResult(room);
    room.lastBall = ballEvent;
    return { ...ballEvent, matchOver: true, result: room.result };
  }

  room.lastBall = ballEvent;
  return { ...ballEvent, matchOver: false };
}

function cloneScores(scores) {
  const out = {};
  Object.keys(scores).forEach((k) => {
    out[k] = { ...scores[k] };
  });
  return out;
}

function buildResult(room) {
  const [p1, p2] = room.players;
  const s1 = room.scores[p1.userId].runs;
  const s2 = room.scores[p2.userId].runs;

  let winnerId = null;
  let isTie = false;
  if (s1 === s2) {
    isTie = true;
  } else {
    winnerId = s1 > s2 ? p1.userId : p2.userId;
  }

  const pointsChange = isTie
    ? { [p1.userId]: 0, [p2.userId]: 0 }
    : {
        [winnerId]: WIN_POINTS,
        [otherPlayerId(room, winnerId)]: -LOSS_POINTS,
      };

  return {
    reason: 'completed',
    isTie,
    winnerId,
    scores: {
      [p1.userId]: s1,
      [p2.userId]: s2,
    },
    pointsChange,
  };
}

// A player forfeits (disconnect or explicit quit) mid-match.
function forfeitMatch(room, quittingUserId) {
  const winnerId = otherPlayerId(room, quittingUserId);
  room.phase = PHASES.FINISHED;
  const s1 = room.scores ? room.scores[room.players[0].userId]?.runs || 0 : 0;
  const s2 = room.scores ? room.scores[room.players[1].userId]?.runs || 0 : 0;
  room.result = {
    reason: 'forfeit',
    isTie: false,
    winnerId,
    scores: {
      [room.players[0].userId]: s1,
      [room.players[1].userId]: s2,
    },
    pointsChange: {
      [winnerId]: FORFEIT_WIN_POINTS,
      [quittingUserId]: -FORFEIT_LOSS_POINTS,
    },
  };
  return room.result;
}

function resetForRematch(room) {
  room.phase = PHASES.WAITING;
  room.toss = null;
  room.battingId = null;
  room.bowlingId = null;
  room.innings = 0;
  room.scores = {};
  room.target = null;
  room.currentPicks = {};
  room.lastBall = null;
  room.result = null;
  // Rotate who calls the toss so it's fair across rematches.
  room.players.reverse();
  return startToss(room);
}

module.exports = {
  PHASES,
  MIN_NUMBER,
  MAX_NUMBER,
  isValidNumber,
  otherPlayerId,
  playerByUserId,
  startToss,
  setTossCall,
  submitTossPick,
  chooseRole,
  submitBallPick,
  forfeitMatch,
  resetForRematch,
};
