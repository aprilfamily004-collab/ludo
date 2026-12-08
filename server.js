'use strict';

/**
 * Ludo Rooms — authoritative game server.
 * Express + Socket.IO + in-memory rooms. No database, no paid services.
 */

const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const Ludo = require('./game.js');

const PORT = Number(process.env.PORT) || 3000;
const MAX_SEATS = 6;
const MIN_SEATS = 2;
const CODE_LENGTH = 4;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ234567'; // no I, O, 0, 1
const NAME_MAX = 16;
const DISCONNECT_TURN_MS = 8000;
const TURN_TICK_MS = 500;
const EMPTY_ROOM_TTL_MS = 2 * 60 * 1000; // grace period for reconnects
const SWEEP_TICK_MS = 10000;

const ALLOWED_EMOJI = new Set(['😂', '🎉', '👏', '😡', '😱', '👍', '💤', '🔥', '🎲', '❤️', '😅', '🏆']);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 2e6,
  pingInterval: 20000,
  pingTimeout: 25000
});

/** code -> { code, hostId, seats:[{id,name,color,connected}], game, createdAt } */
const rooms = new Map();

app.disable('x-powered-by');
app.set('trust proxy', true);

// Shared engine served to the browser (same file the server uses).
app.get('/game.js', (req, res) => {
  res.type('application/javascript');
  res.set('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'game.js'));
});

app.get('/health', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    rooms: rooms.size,
    players: [...rooms.values()].reduce((n, r) => n + r.seats.filter((s) => s.connected).length, 0),
    uptime: Math.round(process.uptime())
  });
});

app.use(
  express.static(path.join(__dirname, 'public'), {
    etag: true,
    lastModified: true,
    maxAge: 0,
    setHeaders(res, filePath) {
      // Always revalidate the shell so deploys are picked up instantly.
      if (/\.(html|js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
    }
  })
);

/* -------------------------------------------------------------------------- */
/* helpers                                                                    */
/* -------------------------------------------------------------------------- */

function safeAck(ack) {
  return typeof ack === 'function' ? ack : () => {};
}

function sanitizeName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_MAX).trim();
}

function normalizeCode(raw) {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : '';
}

function makeCode() {
  const existing = rooms;
  for (let attempt = 0; attempt < 500; attempt++) {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    }
    if (!existing.has(code)) return code;
  }
  // extremely unlikely fallback
  let n = 0;
  let code;
  do {
    n += 1;
    code = ('R' + n.toString(36).toUpperCase()).padStart(CODE_LENGTH, 'X').slice(-CODE_LENGTH);
  } while (existing.has(code));
  return code;
}

function publicSeats(room) {
  return room.seats.map((s) => ({
    id: s.id,
    name: s.name,
    color: s.color,
    connected: !!s.connected
  }));
}

function snapshot(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    seats: publicSeats(room),
    game: room.game,
    started: !!room.game,
    srvNow: Date.now()
  };
}

function broadcast(room) {
  if (!room || !rooms.has(room.code)) return;
  io.to(room.code).emit('room:state', snapshot(room));
}

function seatOf(room, id) {
  if (!room) return null;
  return room.seats.find((s) => s.id === id) || null;
}

function seatByColor(room, color) {
  if (!room) return null;
  return room.seats.find((s) => s.color === color) || null;
}

function nextColor(room) {
  const used = new Set(room.seats.map((s) => s.color));
  const free = Ludo.COLORS.find((c) => !used.has(c));
  return free || Ludo.COLORS[room.seats.length];
}

function nameOfColor(room, color) {
  const seat = seatByColor(room, color);
  return seat ? seat.name : color;
}

function attachSocket(socket, room, seat) {
  socket.join(room.code);
  socket.data.code = room.code;
  socket.data.color = seat.color;
  socket.data.name = seat.name;
}

function hostMigrate(room) {
  const current = seatOf(room, room.hostId);
  if (current && current.connected) return;
  const next = room.seats.find((s) => s.connected);
  room.hostId = next ? next.id : room.hostId || null;
}

/**
 * Remove (lobby) or flag (game) the seat owned by this socket.
 * Returns the room the socket was in, if any.
 */
function dropSeat(socket, opts = {}) {
  const code = socket.data.code;
  if (!code) return null;
  const room = rooms.get(code);
  socket.leave(code);
  socket.data.code = null;
  socket.data.color = null;
  socket.data.name = null;
  if (!room) return null;

  const seat = seatOf(room, socket.id);
  if (!seat) return room;

  io.to(room.code).emit('peer:leave', { id: socket.id });

  if (room.game && room.game.phase !== 'over') {
    // Keep the seat so the player can reclaim it by name.
    seat.connected = false;
    if (room.game.colors[room.game.turn] === seat.color) {
      const cap = Date.now() + DISCONNECT_TURN_MS;
      room.game.deadline = Math.min(room.game.deadline || cap, cap);
    }
    hostMigrate(room);
    broadcast(room);
    return room;
  }

  room.seats = room.seats.filter((s) => s.id !== socket.id);
  if (!room.seats.length) {
    rooms.delete(room.code);
    return null;
  }
  hostMigrate(room);
  broadcast(room);
  return room;
}

/* -------------------------------------------------------------------------- */
/* socket API                                                                 */
/* -------------------------------------------------------------------------- */

io.on('connection', (socket) => {
  socket.data.code = null;
  socket.data.color = null;

  /* ---------------------------- rooms ---------------------------------- */

  socket.on('room:create', (payload, ackRaw) => {
    const ack = safeAck(ackRaw);
    const name = sanitizeName(payload && payload.name);
    if (!name) {
      ack({ ok: false, error: 'Please enter your name first.' });
      return;
    }
    dropSeat(socket);

    const code = makeCode();
    const room = {
      code,
      hostId: socket.id,
      seats: [{ id: socket.id, name, color: Ludo.COLORS[0], connected: true }],
      game: null,
      createdAt: Date.now()
    };
    rooms.set(code, room);
    attachSocket(socket, room, room.seats[0]);

    ack({ ok: true, code, color: room.seats[0].color, name, hostId: room.hostId });
    broadcast(room);
  });

  socket.on('room:join', (payload, ackRaw) => {
    const ack = safeAck(ackRaw);
    const name = sanitizeName(payload && payload.name);
    const code = normalizeCode(payload && payload.code);

    if (!name) {
      ack({ ok: false, error: 'Please enter your name first.' });
      return;
    }
    if (!code) {
      ack({ ok: false, error: 'Enter the 4-letter room code.' });
      return;
    }
    const room = rooms.get(code);
    if (!room) {
      ack({ ok: false, error: 'Room not found — check the code.' });
      return;
    }

    const sameName = room.seats.find((s) => s.name.toLowerCase() === name.toLowerCase());
    const otherRoom = socket.data.code && socket.data.code !== code;
    if (otherRoom) dropSeat(socket);

    if (sameName && sameName.connected && sameName.id !== socket.id) {
      ack({ ok: false, error: 'That name is already taken in this room.' });
      return;
    }

    if (sameName && !sameName.connected) {
      // Rejoin: reclaim the disconnected seat.
      const oldId = sameName.id;
      if (room.hostId === oldId) room.hostId = socket.id;
      sameName.id = socket.id;
      sameName.connected = true;
      attachSocket(socket, room, sameName);
      ack({ ok: true, code, color: sameName.color, name: sameName.name, reclaimed: true, hostId: room.hostId });
      socket.to(room.code).emit('peer:join', { id: socket.id, name: sameName.name, color: sameName.color });
      broadcast(room);
      return;
    }

    if (room.game) {
      ack({ ok: false, error: 'A game is already in progress in this room.' });
      return;
    }
    if (room.seats.length >= MAX_SEATS) {
      ack({ ok: false, error: 'This room is full (6 players max).' });
      return;
    }

    const color = nextColor(room);
    const seat = { id: socket.id, name, color, connected: true };
    room.seats.push(seat);
    attachSocket(socket, room, seat);

    ack({ ok: true, code, color, name, hostId: room.hostId });
    socket.to(room.code).emit('peer:join', { id: socket.id, name, color });
    broadcast(room);
  });

  socket.on('room:leave', (payload, ackRaw) => {
    const ack = safeAck(ackRaw);
    dropSeat(socket);
    ack({ ok: true });
  });

  socket.on('room:start', (payload, ackRaw) => {
    const ack = safeAck(ackRaw);
    const room = rooms.get(socket.data.code);
    if (!room) return ack({ ok: false, error: 'You are not in a room.' });
    if (room.hostId !== socket.id) return ack({ ok: false, error: 'Only the host can start the game.' });
    if (room.seats.length < MIN_SEATS) return ack({ ok: false, error: 'You need at least 2 players.' });

    try {
      room.game = Ludo.createGame(room.seats.map((s) => s.color));
    } catch (err) {
      room.game = null;
      return ack({ ok: false, error: 'Could not start: ' + err.message });
    }
    ack({ ok: true });
    broadcast(room);
  });

  socket.on('room:again', (payload, ackRaw) => {
    const ack = safeAck(ackRaw);
    const room = rooms.get(socket.data.code);
    if (!room) return ack({ ok: false, error: 'You are not in a room.' });
    if (room.hostId !== socket.id) return ack({ ok: false, error: 'Only the host can restart.' });
    room.game = null;
    // drop players who left while the game was running
    room.seats = room.seats.filter((s) => s.connected);
    if (!room.seats.length) {
      rooms.delete(room.code);
      return ack({ ok: true });
    }
    hostMigrate(room);
    ack({ ok: true });
    broadcast(room);
  });

  /* ---------------------------- game ----------------------------------- */

  socket.on('game:roll', (payload, ackRaw) => {
    let ack = ackRaw;
    if (typeof payload === 'function') {
      ack = payload;
    }
    ack = safeAck(ack);
    const room = rooms.get(socket.data.code);
    if (!room || !room.game) return ack({ ok: false, error: 'No game in progress.' });
    const seat = seatOf(room, socket.id);
    if (!seat) return ack({ ok: false, error: 'You are not seated in this room.' });

    const game = room.game;
    if (game.phase === 'over') return ack({ ok: false, error: 'The game is over.' });
    if (game.colors[game.turn] !== seat.color) return ack({ ok: false, error: 'Not your turn.' });
    if (game.phase !== 'roll') return ack({ ok: false, error: 'You already rolled — move a pawn.' });

    const result = Ludo.applyRoll(game, seat.color);
    if (!result.ok) return ack(result);

    broadcast(room);
    ack({ ...result, phase: game.phase, turn: game.colors[game.turn] });
  });

  socket.on('game:move', (payload, ackRaw) => {
    let ack = ackRaw;
    if (typeof payload === 'function') {
      ack = payload;
      payload = {};
    }
    ack = safeAck(ack);
    const room = rooms.get(socket.data.code);
    if (!room || !room.game) return ack({ ok: false, error: 'No game in progress.' });
    const seat = seatOf(room, socket.id);
    if (!seat) return ack({ ok: false, error: 'You are not seated in this room.' });

    const game = room.game;
    if (game.phase === 'over') return ack({ ok: false, error: 'The game is over.' });
    if (game.colors[game.turn] !== seat.color) return ack({ ok: false, error: 'Not your turn.' });
    if (game.phase !== 'move') return ack({ ok: false, error: 'Roll the dice first.' });

    const pawn = payload && payload.pawn;
    const result = Ludo.applyMove(game, seat.color, pawn);
    if (!result.ok) return ack(result);

    broadcast(room);
    ack({ ...result, phase: game.phase, turn: game.colors[game.turn] });
  });

  /* ---------------------------- emoji ---------------------------------- */

  socket.on('emoji', (payload) => {
    const room = rooms.get(socket.data.code);
    if (!room) return;
    const seat = seatOf(room, socket.id);
    if (!seat) return;
    const value = payload && payload.e;
    if (!ALLOWED_EMOJI.has(value)) return; // silently drop anything else
    io.to(room.code).emit('emoji', { e: value, id: socket.id, name: seat.name, color: seat.color });
  });

  /* ------------------------- voice signalling --------------------------- */

  socket.on('rtc:offer', (payload) => relayRtc(socket, 'rtc:offer', payload));
  socket.on('rtc:answer', (payload) => relayRtc(socket, 'rtc:answer', payload));
  socket.on('rtc:ice', (payload) => relayRtc(socket, 'rtc:ice', payload));

  function relayRtc(fromSocket, event, payload) {
    if (!payload || typeof payload.to !== 'string' || !payload.to) return;
    const to = payload.to;
    if (to === fromSocket.id) return;
    const room = rooms.get(fromSocket.data.code);
    if (!room) return;
    if (!seatOf(room, to)) return; // only relay inside the same room
    io.to(to).emit(event, {
      from: fromSocket.id,
      sdp: payload.sdp,
      candidate: payload.candidate,
      type: payload.type
    });
  }

  /* ---------------------------- disconnect ------------------------------ */

  socket.on('disconnect', () => {
    dropSeat(socket);
  });
});

/* -------------------------------------------------------------------------- */
/* turn timer: play for anyone who ran out of time                            */
/* -------------------------------------------------------------------------- */

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    const game = room.game;
    if (!game || game.phase === 'over') continue;
    if (!game.deadline || now <= game.deadline) continue;

    const color = game.colors[game.turn];

    if (game.phase === 'roll') {
      Ludo.applyRoll(game, color);
    } else if (game.phase === 'move') {
      const legal = Ludo.legalPawns(game, color, game.dice);
      if (!legal.length) {
        game.phase = 'roll';
        Ludo.advanceTurn(game);
        game.deadline = Date.now() + Ludo.ROLL_MS;
        game.seq += 1;
      } else {
        const pawn = Ludo.chooseAutoMove(game, color, legal);
        const result = Ludo.applyMove(game, color, pawn);
        if (!result.ok) {
          // never leave a room stuck
          game.phase = 'roll';
          Ludo.advanceTurn(game);
          game.deadline = Date.now() + Ludo.ROLL_MS;
          game.seq += 1;
        }
      }
    }
    broadcast(room);
  }
}, TURN_TICK_MS).unref();

/* -------------------------------------------------------------------------- */
/* room sweeper: drop rooms nobody is connected to any more                   */
/* -------------------------------------------------------------------------- */

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.seats.some((s) => s.connected)) {
      room.emptySince = null;
      continue;
    }
    if (!room.emptySince) {
      room.emptySince = now;
    } else if (now - room.emptySince > EMPTY_ROOM_TTL_MS) {
      rooms.delete(code);
    }
  }
}, SWEEP_TICK_MS).unref();

/* -------------------------------------------------------------------------- */
/* boot                                                                       */
/* -------------------------------------------------------------------------- */

function start(port = PORT) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '0.0.0.0');
  });
}

function stop() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    try {
      io.close();
    } catch (err) {
      /* ignore */
    }
    try {
      server.close(finish);
    } catch (err) {
      finish();
    }
    setTimeout(finish, 500); // never hang a test process
  });
}

module.exports = { app, server, io, rooms, start, stop, nameOfColor };

if (require.main === module) {
  start(PORT).then((port) => {
    // eslint-disable-next-line no-console
    console.log(`🎲 Ludo Rooms listening on http://localhost:${port}`);
  }).catch((err) => {
    // eslint-disable-next-line no-console
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
