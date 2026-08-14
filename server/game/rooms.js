// server/game/rooms.js
const { PHASES } = require('./handCricketEngine');

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I to avoid confusion
const CODE_LENGTH = 6;

/** @type {Map<string, object>} roomCode -> room */
const rooms = new Map();

function generateCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    }
  } while (rooms.has(code));
  return code;
}

function createRoom(hostPlayer) {
  const code = generateCode();
  const room = {
    code,
    createdAt: Date.now(),
    players: [{ ...hostPlayer, connected: true }],
    phase: PHASES.WAITING,
    toss: null,
    battingId: null,
    bowlingId: null,
    innings: 0,
    scores: {},
    target: null,
    currentPicks: {},
    lastBall: null,
    result: null,
  };
  rooms.set(code, room);
  return room;
}

function getRoom(code) {
  return rooms.get(String(code || '').toUpperCase()) || null;
}

function deleteRoom(code) {
  rooms.delete(code);
}

function joinRoom(code, player) {
  const room = getRoom(code);
  if (!room) throw new Error('Room not found. Double check the code.');

  const existing = room.players.find((p) => p.userId === player.userId);
  if (existing) {
    // Reconnecting to a room they were already in.
    existing.socketId = player.socketId;
    existing.connected = true;
    return room;
  }

  if (room.players.length >= 2) {
    throw new Error('That room is already full.');
  }
  if (room.phase !== PHASES.WAITING) {
    throw new Error('That match has already started.');
  }

  room.players.push({ ...player, connected: true });
  return room;
}

function findRoomBySocketId(socketId) {
  for (const room of rooms.values()) {
    if (room.players.some((p) => p.socketId === socketId)) return room;
  }
  return null;
}

function removePlayerFromWaitingRoom(code, userId) {
  const room = getRoom(code);
  if (!room) return;
  room.players = room.players.filter((p) => p.userId !== userId);
  if (room.players.length === 0) {
    deleteRoom(code);
  }
}

function publicRoomState(room, viewerUserId) {
  if (!room) return null;
  return {
    code: room.code,
    phase: room.phase,
    players: room.players.map((p) => ({
      userId: p.userId,
      username: p.username,
      connected: p.connected,
      isHost: room.players[0] && room.players[0].userId === p.userId,
    })),
    toss: room.toss
      ? {
          callerId: room.toss.callerId,
          call: room.toss.call,
          winnerId: room.toss.winnerId,
          // Only reveal whether *you* have picked, never the number itself, and
          // never the opponent's pick, until both are in (resolution event
          // carries the revealed numbers separately).
          youPicked: viewerUserId ? room.toss.picks[viewerUserId] !== undefined : false,
        }
      : null,
    battingId: room.battingId,
    bowlingId: room.bowlingId,
    innings: room.innings,
    target: room.target,
    scores: room.scores,
    lastBall: room.lastBall,
    result: room.result,
    yourPickSubmitted: viewerUserId ? room.currentPicks[viewerUserId] !== undefined : false,
  };
}

module.exports = {
  rooms,
  createRoom,
  getRoom,
  deleteRoom,
  joinRoom,
  findRoomBySocketId,
  removePlayerFromWaitingRoom,
  publicRoomState,
};
