'use strict';

/**
 * Integration smoke tests: a real HTTP+Socket.IO server on an ephemeral port,
 * driven by socket.io-client exactly like the browser does.
 */

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const serverModule = require('../server.js');

const sockets = [];
let portPromise = null;

function ensureServer() {
  if (!portPromise) portPromise = serverModule.start(0);
  return portPromise;
}

function client(url) {
  const socket = connect(url, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false
  });
  sockets.push(socket);
  return socket;
}

function emit(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });
}

function once(socket, event, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timeout waiting for "${event}"`));
    }, timeout);
    function handler(value) {
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(value);
    }
    socket.on(event, handler);
  });
}

function waitForState(socket, predicate, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('room:state', handler);
      reject(new Error('timeout waiting for a matching room:state'));
    }, timeout);
    function handler(msg) {
      if (predicate(msg)) {
        clearTimeout(timer);
        socket.off('room:state', handler);
        resolve(msg);
      }
    }
    socket.on('room:state', handler);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

after(async () => {
  sockets.forEach((s) => {
    try {
      s.close();
    } catch (err) {
      /* ignore */
    }
  });
  if (portPromise) {
    await portPromise.catch(() => {});
    await serverModule.stop();
  }
});

test('create → join → start → roll → move → emoji → rtc → health', async () => {
  const port = await ensureServer();
  const url = `http://localhost:${port}`;

  const ann = client(url);
  const bob = client(url);
  await Promise.all([once(ann, 'connect'), once(bob, 'connect')]);

  /* ---- create ---- */
  const created = await emit(ann, 'room:create', { name: 'Ann' });
  assert.equal(created.ok, true);
  assert.match(created.code, /^[A-Z2-9]{4}$/);
  assert.equal(created.color, 'red');

  /* ---- bad code ---- */
  const badCode = await emit(bob, 'room:join', { code: 'ZZZZ', name: 'Bob' });
  assert.equal(badCode.ok, false);
  assert.match(badCode.error, /not found/i);

  /* ---- duplicate name (case-insensitive) ---- */
  const duplicate = await emit(bob, 'room:join', { code: created.code, name: 'ann' });
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.error, /taken/i);

  /* ---- real join ---- */
  const joined = await emit(bob, 'room:join', { code: created.code, name: 'Bob' });
  assert.equal(joined.ok, true);
  assert.equal(joined.color, 'blue');

  /* ---- only the host starts ---- */
  const notHost = await emit(bob, 'room:start', {});
  assert.equal(notHost.ok, false);
  assert.match(notHost.error, /host/i);

  const startedWait = waitForState(ann, (m) => m.game && m.game.colors.length === 2);
  const started = await emit(ann, 'room:start', {});
  assert.equal(started.ok, true);

  const startedState = await startedWait;
  assert.deepEqual(startedState.game.colors, ['red', 'blue']);
  assert.deepEqual(startedState.game.pawns.red, [-1, -1, -1, -1]);
  assert.ok(startedState.srvNow > 0);
  assert.equal(startedState.hostId, ann.id);
  assert.equal(startedState.seats.length, 2);

  /* ---- turn ownership ---- */
  const wrongTurn = await emit(bob, 'game:roll', {});
  assert.equal(wrongTurn.ok, false);
  assert.match(wrongTurn.error, /not your turn/i);

  const rollStateWait = waitForState(ann, (m) => m.game && m.game.seq > 0);
  const roll = await emit(ann, 'game:roll', {});
  assert.equal(roll.ok, true);
  assert.ok(roll.dice >= 1 && roll.dice <= 6);

  const rollState = await rollStateWait;
  assert.equal(rollState.game.seq, 1);
  assert.equal(rollState.game.lastAction.dice, roll.dice);
  if (rollState.game.phase === 'move') assert.equal(rollState.game.dice, roll.dice);

  /* ---- move (only possible after a 6 with all pawns in the yard) ---- */
  if (roll.legal.length > 0) {
    assert.equal(roll.dice, 6);
    const move = await emit(ann, 'game:move', { pawn: roll.legal[0] });
    assert.equal(move.ok, true);
    assert.equal(move.released, true);
    assert.equal(move.to, 0);
  } else {
    assert.ok(roll.passed || roll.extra, 'a roll with no move must pass or grant an extra roll');
  }

  /* ---- illegal move is rejected ---- */
  const premature = await emit(ann, 'game:move', { pawn: 0 });
  assert.equal(premature.ok, false);

  /* ---- emoji relay ---- */
  const emojiWait = once(bob, 'emoji');
  ann.emit('emoji', { e: '🎉' });
  const emojiMsg = await emojiWait;
  assert.equal(emojiMsg.e, '🎉');
  assert.equal(emojiMsg.name, 'Ann');
  assert.equal(emojiMsg.color, 'red');

  let badEmoji = false;
  const badHandler = () => {
    badEmoji = true;
  };
  bob.on('emoji', badHandler);
  ann.emit('emoji', { e: '💩' });
  await sleep(200);
  bob.off('emoji', badHandler);
  assert.equal(badEmoji, false, 'non-allowlisted emoji is dropped');

  /* ---- voice signalling relay ---- */
  const offerWait = once(bob, 'rtc:offer');
  ann.emit('rtc:offer', { to: bob.id, sdp: { type: 'offer', sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0\r\n' } });
  const offer = await offerWait;
  assert.equal(offer.from, ann.id);
  assert.equal(offer.sdp.type, 'offer');

  const iceWait = once(bob, 'rtc:ice');
  ann.emit('rtc:ice', { to: bob.id, candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 1234 typ host', sdpMid: '0' } });
  const ice = await iceWait;
  assert.equal(ice.from, ann.id);
  assert.equal(ice.candidate.sdpMid, '0');

  const answerWait = once(ann, 'rtc:answer');
  bob.emit('rtc:answer', { to: ann.id, sdp: { type: 'answer', sdp: 'v=0' } });
  const answer = await answerWait;
  assert.equal(answer.from, bob.id);

  /* ---- static + health ---- */
  const health = await fetch(`${url}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
  assert.ok(health.rooms >= 1);

  const engine = await fetch(`${url}/game.js`).then((r) => r.text());
  assert.match(engine, /createGame/);
  assert.match(engine, /applyMove/);

  const page = await fetch(`${url}/`).then((r) => r.text());
  assert.match(page, /Ludo Rooms/);
});

test('mid-game disconnect keeps the seat; the same name reclaims it', async () => {
  const port = await ensureServer();
  const url = `http://localhost:${port}`;

  const host = client(url);
  const guest = client(url);
  await Promise.all([once(host, 'connect'), once(guest, 'connect')]);

  const created = await emit(host, 'room:create', { name: 'Hosty' });
  assert.equal(created.ok, true);

  const joined = await emit(guest, 'room:join', { code: created.code, name: 'Guesty' });
  assert.equal(joined.ok, true);
  assert.equal(joined.color, 'blue');

  await emit(host, 'room:start', {});

  /* ---- guest drops mid-game: seat must survive ---- */
  const droppedWait = waitForState(host, (m) => m.seats.some((s) => s.name === 'Guesty' && s.connected === false));
  guest.close();
  const dropped = await droppedWait;
  assert.equal(dropped.seats.length, 2, 'seat is kept while the game runs');
  assert.equal(dropped.seats.find((s) => s.name === 'Guesty').color, 'blue');

  /* ---- a new name cannot slip into a running game ---- */
  const latecomer = client(url);
  await once(latecomer, 'connect');
  const rejected = await emit(latecomer, 'room:join', { code: created.code, name: 'Latecomer' });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /in progress/i);

  /* ---- same name reclaims the seat ---- */
  const guestBack = client(url);
  await once(guestBack, 'connect');
  const rejoined = await emit(guestBack, 'room:join', { code: created.code, name: 'Guesty' });
  assert.equal(rejoined.ok, true);
  assert.equal(rejoined.reclaimed, true);
  assert.equal(rejoined.color, 'blue');

  const restored = await waitForState(host, (m) => m.seats.some((s) => s.name === 'Guesty' && s.connected === true));
  assert.equal(restored.seats.length, 2);
  assert.ok(restored.game, 'the game survived the reconnect');
});
