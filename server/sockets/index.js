// server/sockets/index.js
const { verifyToken } = require('../auth');
const db = require('../db');
const engine = require('../game/handCricketEngine');
const rooms = require('../game/rooms');

const DISCONNECT_GRACE_MS = 25000;
const disconnectTimers = new Map(); // `${code}:${userId}` -> Timeout

function isMatchLive(phase) {
  return phase !== engine.PHASES.WAITING && phase !== engine.PHASES.FINISHED;
}

function broadcastRoomUpdate(io, room) {
  room.players.forEach((p) => {
    io.to(p.socketId).emit('room:update', rooms.publicRoomState(room, p.userId));
  });
}

function persistMatchIfFinished(room) {
  if (room.phase !== engine.PHASES.FINISHED || !room.result || room.result.persisted) return;
  const [p1, p2] = room.players;
  db.recordMatchResult({
    player1: { userId: p1.userId, username: p1.username },
    player2: { userId: p2.userId, username: p2.username },
    winnerId: room.result.winnerId,
    isTie: room.result.isTie,
    score1: room.result.scores[p1.userId] || 0,
    score2: room.result.scores[p2.userId] || 0,
    pointsChange: room.result.pointsChange,
    reason: room.result.reason,
  });
  room.result.persisted = true;

  // Attach fresh profile snapshots so clients can update their own header
  // (points/rank) immediately without a separate fetch.
  room.result.updatedProfiles = {
    [p1.userId]: buildFreshProfile(p1.userId),
    [p2.userId]: buildFreshProfile(p2.userId),
  };
}

function buildFreshProfile(userId) {
  const user = db.getUserById(userId);
  if (!user) return null;
  return { ...db.toPublicUser(user), rank: db.getUserRank(userId) };
}

function clearDisconnectTimer(code, userId) {
  const key = `${code}:${userId}`;
  const t = disconnectTimers.get(key);
  if (t) {
    clearTimeout(t);
    disconnectTimers.delete(key);
  }
}

module.exports = function registerSocketHandlers(io) {
  io.use((socket, next) => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    const payload = token && verifyToken(token);
    if (!payload) return next(new Error('Authentication required'));
    socket.data.user = { userId: payload.userId, username: payload.username };
    next();
  });

  io.on('connection', (socket) => {
    const { userId, username } = socket.data.user;

    socket.on('room:create', (_payload, cb) => {
      try {
        const room = rooms.createRoom({ userId, username, socketId: socket.id });
        socket.join(room.code);
        cb && cb({ ok: true, room: rooms.publicRoomState(room, userId) });
      } catch (err) {
        cb && cb({ ok: false, error: err.message });
      }
    });

    socket.on('room:join', ({ code } = {}, cb) => {
      try {
        const room = rooms.joinRoom(code, { userId, username, socketId: socket.id });
        clearDisconnectTimer(room.code, userId);
        socket.join(room.code);

        if (room.players.length === 2 && room.phase === engine.PHASES.WAITING) {
          engine.startToss(room);
        }

        broadcastRoomUpdate(io, room);
        cb && cb({ ok: true, room: rooms.publicRoomState(room, userId) });
      } catch (err) {
        cb && cb({ ok: false, error: err.message });
      }
    });

    socket.on('room:leave', ({ code } = {}, cb) => {
      try {
        const room = rooms.getRoom(code);
        if (room && room.phase === engine.PHASES.WAITING) {
          rooms.removePlayerFromWaitingRoom(code, userId);
          socket.leave(code);
          const stillThere = rooms.getRoom(code);
          if (stillThere) broadcastRoomUpdate(io, stillThere);
        }
        cb && cb({ ok: true });
      } catch (err) {
        cb && cb({ ok: false, error: err.message });
      }
    });

    socket.on('toss:call', ({ code, call } = {}, cb) => {
      handleAction(cb, () => {
        const room = rooms.getRoom(code);
        if (!room) throw new Error('Room not found.');
        const event = engine.setTossCall(room, userId, call);
        io.to(code).emit('toss:call_set', event);
        broadcastRoomUpdate(io, room);
        return room;
      });
    });

    socket.on('toss:pick', ({ code, number } = {}, cb) => {
      handleAction(cb, () => {
        const room = rooms.getRoom(code);
        if (!room) throw new Error('Room not found.');
        const event = engine.submitTossPick(room, userId, number);
        if (event.type === 'toss_resolved') {
          io.to(code).emit('toss:resolved', event);
        }
        broadcastRoomUpdate(io, room);
        return room;
      });
    });

    socket.on('role:choose', ({ code, role } = {}, cb) => {
      handleAction(cb, () => {
        const room = rooms.getRoom(code);
        if (!room) throw new Error('Room not found.');
        const event = engine.chooseRole(room, userId, role);
        io.to(code).emit('innings:started', event);
        broadcastRoomUpdate(io, room);
        return room;
      });
    });

    socket.on('ball:pick', ({ code, number } = {}, cb) => {
      handleAction(cb, () => {
        const room = rooms.getRoom(code);
        if (!room) throw new Error('Room not found.');
        const event = engine.submitBallPick(room, userId, number);
        if (event.type === 'ball_resolved') {
          io.to(code).emit('ball:resolved', event);
          persistMatchIfFinished(room);
        }
        broadcastRoomUpdate(io, room);
        return room;
      });
    });

    socket.on('match:quit', ({ code } = {}, cb) => {
      handleAction(cb, () => {
        const room = rooms.getRoom(code);
        if (!room) throw new Error('Room not found.');
        if (isMatchLive(room.phase)) {
          engine.forfeitMatch(room, userId);
          persistMatchIfFinished(room);
          io.to(code).emit('match:forfeited', { quittingUserId: userId, result: room.result });
        }
        broadcastRoomUpdate(io, room);
        return room;
      });
    });

    socket.on('match:rematch', ({ code } = {}, cb) => {
      handleAction(cb, () => {
        const room = rooms.getRoom(code);
        if (!room) throw new Error('Room not found.');
        if (room.phase !== engine.PHASES.FINISHED) throw new Error('Match has not finished yet.');
        const event = engine.resetForRematch(room);
        io.to(code).emit('match:rematch_started', event);
        broadcastRoomUpdate(io, room);
        return room;
      });
    });

    socket.on('room:return_to_lobby', ({ code } = {}, cb) => {
      try {
        const room = rooms.getRoom(code);
        socket.leave(code);
        if (room) {
          rooms.deleteRoom(code); // finished match — room served its purpose
        }
        cb && cb({ ok: true });
      } catch (err) {
        cb && cb({ ok: false, error: err.message });
      }
    });

    socket.on('disconnect', () => {
      const room = rooms.findRoomBySocketId(socket.id);
      if (!room) return;
      const player = room.players.find((p) => p.socketId === socket.id);
      if (!player) return;
      player.connected = false;

      if (!isMatchLive(room.phase)) {
        if (room.phase === engine.PHASES.WAITING) {
          rooms.removePlayerFromWaitingRoom(room.code, userId);
        }
        return;
      }

      // Give a brief grace period for reconnects (mobile networks drop
      // frequently) before awarding a forfeit win to the opponent.
      broadcastRoomUpdate(io, room);
      const key = `${room.code}:${userId}`;
      const timer = setTimeout(() => {
        const stillRoom = rooms.getRoom(room.code);
        if (!stillRoom) return;
        const p = stillRoom.players.find((pl) => pl.userId === userId);
        if (p && !p.connected && isMatchLive(stillRoom.phase)) {
          engine.forfeitMatch(stillRoom, userId);
          persistMatchIfFinished(stillRoom);
          io.to(stillRoom.code).emit('match:forfeited', {
            quittingUserId: userId,
            result: stillRoom.result,
          });
          broadcastRoomUpdate(io, stillRoom);
        }
        disconnectTimers.delete(key);
      }, DISCONNECT_GRACE_MS);
      disconnectTimers.set(key, timer);
    });

    function handleAction(cb, fn) {
      try {
        fn();
        cb && cb({ ok: true });
      } catch (err) {
        cb && cb({ ok: false, error: err.message });
      }
    }
  });
};
