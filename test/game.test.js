'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Ludo = require('../game.js');

/* ─────────────────────────── helpers ─────────────────────────── */

/** Run `fn` with Math.random rigged so applyRoll() returns exactly `value`. */
function stubDice(value, fn) {
  const original = Math.random;
  Math.random = () => (value - 0.5) / 6; // floor(x*6) === value - 1
  try {
    return fn();
  } finally {
    Math.random = original;
  }
}

function makeGame(k, turnIndex = 0) {
  const game = Ludo.createGame(Ludo.COLORS.slice(0, k));
  game.turn = turnIndex;
  return game;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ─────────────────────────── board model ─────────────────────────── */

test('seats are evenly spaced and every player travels the same distance', () => {
  for (let k = 2; k <= 6; k++) {
    const colors = Ludo.COLORS.slice(0, k);
    const game = Ludo.createGame(colors);
    const starts = colors.map((c) => game.start[c]);

    assert.equal(new Set(starts).size, k, `k=${k}: starts must be distinct`);
    for (let i = 1; i < k; i++) {
      assert.equal(starts[i] - starts[i - 1], 60 / k, `k=${k}: even spacing`);
    }
    for (let i = 0; i < k; i++) {
      assert.equal(Ludo.startCell(i, k), starts[i]);
      assert.equal(Ludo.entryCell(i, k), (starts[i] + 49) % 60);
      // 50 ring steps + 6 home steps = 56 steps for every seat and seat count
      assert.equal(Ludo.RING_STEPS + Ludo.HOME_STEPS, 56);
      assert.equal(Ludo.FINISH - 49, 6, 'six home cells: 50..55');
    }
  }
});

test('start and entry cells are the safe cells', () => {
  for (let k = 2; k <= 6; k++) {
    const game = Ludo.createGame(Ludo.COLORS.slice(0, k));
    const expected = [];
    for (let i = 0; i < k; i++) {
      expected.push(Ludo.startCell(i, k), Ludo.entryCell(i, k));
    }
    const unique = [...new Set(expected)].sort((a, b) => a - b);
    assert.deepEqual(game.safe, unique, `k=${k}: safe cells`);
    assert.equal(new Set(game.safe).size, game.safe.length, 'no duplicates');
  }
});

test('game state is plain JSON (no Map/Set)', () => {
  const game = makeGame(4);
  stubDice(6, () => Ludo.applyRoll(game, 'red'));
  const clone = JSON.parse(JSON.stringify(game));
  assert.deepEqual(clone.pawns, game.pawns);
  assert.deepEqual(clone.colors, game.colors);
  assert.deepEqual(clone.safe, game.safe);
  assert.deepEqual(clone.lastAction, game.lastAction);
  assert.equal(clone.phase, game.phase);
});

test('applyRoll / applyMove bump seq, set lastAction and deadline', () => {
  const game = makeGame(2);
  const seq0 = game.seq;
  const before = Date.now();
  const roll = stubDice(6, () => Ludo.applyRoll(game, 'red'));
  assert.equal(roll.ok, true);
  assert.equal(game.seq, seq0 + 1);
  assert.equal(game.lastAction.type, 'roll');
  assert.equal(game.lastAction.dice, 6);
  assert.ok(game.deadline >= before + Ludo.MOVE_MS - 50);

  const move = Ludo.applyMove(game, 'red', roll.legal[0]);
  assert.equal(move.ok, true);
  assert.equal(game.seq, seq0 + 2);
  assert.equal(game.lastAction.type, 'move');
  assert.equal(game.lastAction.released, true);
  assert.ok(game.deadline >= before);
});

/* ─────────────────────────── movement rules ─────────────────────────── */

test('a pawn only leaves the yard on a 6', () => {
  const game = makeGame(2);
  assert.deepEqual(Ludo.legalPawns(game, 'red', 5), []);
  assert.deepEqual(Ludo.legalPawns(game, 'red', 6), [0, 1, 2, 3]);

  stubDice(5, () => Ludo.applyRoll(game, 'red'));
  assert.equal(game.phase, 'roll');
  assert.equal(game.colors[game.turn], 'blue', 'no move → turn passes');
});

test('the finish needs an exact roll', () => {
  const game = makeGame(2);
  game.pawns.red = [54, -1, -1, -1];

  assert.deepEqual(Ludo.legalPawns(game, 'red', 1), [0]); // 54 + 1 = 55 (finish)
  assert.deepEqual(Ludo.legalPawns(game, 'red', 2), []); // 56 would overshoot

  game.pawns.red = [53, -1, -1, -1];
  assert.deepEqual(Ludo.legalPawns(game, 'red', 2), [0]); // 53 + 2 = 55
  assert.deepEqual(Ludo.legalPawns(game, 'red', 3), []); // 56 would overshoot

  game.pawns.red = [54, 55, 55, -1];
  stubDice(1, () => Ludo.applyRoll(game, 'red'));
  const move = Ludo.applyMove(game, 'red', 0);
  assert.equal(move.ok, true);
  assert.equal(move.to, Ludo.FINISH);
  assert.equal(Ludo.homeCount(game, 'red'), 3);
});

test('landing on an opponent captures it', () => {
  const game = makeGame(2); // red start 0, blue start 30
  game.pawns.red = [5, -1, -1, -1];
  game.pawns.blue = [38, -1, -1, -1]; // blue 38 → ring cell 8
  game.dice = 3;
  game.phase = 'move';

  assert.equal(Ludo.isSafe(game, 8), false);
  const move = Ludo.applyMove(game, 'red', 0);
  assert.equal(move.ok, true);
  assert.equal(move.to, 8);
  assert.equal(move.captured.length, 1);
  assert.equal(move.captured[0].color, 'blue');
  assert.equal(game.pawns.blue[0], Ludo.YARD);
  assert.equal(game.pawns.red[0], 8);
});

test('nothing is captured on a safe cell', () => {
  const game = makeGame(2);
  game.pawns.red = [16, -1, -1, -1];
  game.pawns.blue = [49, -1, -1, -1]; // blue 49 → ring cell 19 = red's entry cell
  game.dice = 3;
  game.phase = 'move';

  assert.equal(Ludo.isSafe(game, 19), true);
  const move = Ludo.applyMove(game, 'red', 0);
  assert.equal(move.ok, true);
  assert.equal(move.to, 19);
  assert.deepEqual(move.captured, []);
  assert.equal(game.pawns.blue[0], 49, 'opponent stays put on a safe cell');
});

test('two pawns of one colour block other colours from passing and landing', () => {
  const game = makeGame(2);
  game.pawns.red = [10, -1, -1, -1];
  game.pawns.blue = [43, 43, -1, -1]; // blue 43 → ring cell 13, twice → block

  assert.equal(Ludo.legalPawns(game, 'red', 6).includes(0), false, 'cannot pass over the block');
  assert.equal(Ludo.legalPawns(game, 'red', 3).includes(0), false, 'cannot land on the block');
  assert.equal(Ludo.legalPawns(game, 'red', 2).includes(0), true, 'may stop before the block');
});

test('your own stack never blocks you', () => {
  const game = makeGame(2);
  game.pawns.red = [10, 12, 12, -1];

  const legal = Ludo.legalPawns(game, 'red', 6);
  assert.equal(legal.includes(0), true, 'own stack is passable');
  assert.equal(legal.includes(1), true, 'own pawn may leave the stack');
});

test('a single opponent pawn never blocks', () => {
  const game = makeGame(2);
  game.pawns.red = [10, -1, -1, -1];
  game.pawns.blue = [43, -1, -1, -1]; // one pawn on cell 13
  assert.equal(Ludo.legalPawns(game, 'red', 6).includes(0), true);
});

/* ─────────────────────────── turns ─────────────────────────── */

test('a 6 grants an extra roll', () => {
  const game = makeGame(2);
  game.pawns.red = [3, -1, -1, -1];

  const roll = stubDice(6, () => Ludo.applyRoll(game, 'red'));
  assert.equal(roll.ok, true);
  assert.equal(roll.dice, 6);
  assert.equal(game.phase, 'move');

  Ludo.applyMove(game, 'red', 0);
  assert.equal(game.phase, 'roll');
  assert.equal(game.colors[game.turn], 'red', 'still red');
});

test('three 6s in a row forfeits the turn', () => {
  const game = makeGame(2);
  game.pawns.red = [3, -1, -1, -1];

  for (let i = 0; i < 2; i++) {
    const roll = stubDice(6, () => Ludo.applyRoll(game, 'red'));
    assert.equal(roll.ok, true);
    assert.ok(roll.legal.length > 0);
    Ludo.applyMove(game, 'red', roll.legal[0]);
  }

  const third = stubDice(6, () => Ludo.applyRoll(game, 'red'));
  assert.equal(third.forfeit, true);
  assert.equal(third.legal.length, 0);
  assert.equal(game.colors[game.turn], 'blue');
  assert.equal(game.sixes, 0);
  assert.equal(game.phase, 'roll');
});

test('a capture does not grant an extra turn', () => {
  const game = makeGame(2);
  game.pawns.red = [5, -1, -1, -1];
  game.pawns.blue = [38, -1, -1, -1];
  game.dice = 3;
  game.phase = 'move';

  const move = Ludo.applyMove(game, 'red', 0);
  assert.equal(move.captured.length, 1);
  assert.equal(game.colors[game.turn], 'blue', 'capture ends the turn');
});

test('no legal move passes the turn', () => {
  const game = makeGame(2);
  game.pawns.red = [54, 54, 54, 54];

  const roll = stubDice(5, () => Ludo.applyRoll(game, 'red'));
  assert.equal(roll.passed, true);
  assert.equal(game.phase, 'roll');
  assert.equal(game.colors[game.turn], 'blue');
});

test('a 6 with no legal move still grants the extra roll', () => {
  const game = makeGame(2);
  game.pawns.red = [54, 54, 54, 54];

  const roll = stubDice(6, () => Ludo.applyRoll(game, 'red'));
  assert.equal(roll.extra, true);
  assert.equal(roll.passed, undefined);
  assert.equal(game.phase, 'roll');
  assert.equal(game.colors[game.turn], 'red');
  assert.equal(game.sixes, 1);
});

test('all four pawns home wins immediately', () => {
  const game = makeGame(2);
  game.pawns.red = [55, 55, 55, 54];

  stubDice(1, () => Ludo.applyRoll(game, 'red'));
  const move = Ludo.applyMove(game, 'red', 3);

  assert.equal(move.ok, true);
  assert.equal(move.won, true);
  assert.equal(game.winner, 'red');
  assert.equal(game.phase, 'over');
  assert.deepEqual(Ludo.legalPawns(game, 'red', 6), [], 'no moves after the game');
  assert.equal(Ludo.applyRoll(game, 'blue').ok, false);
});

test('six players cycle through every colour in seat order', () => {
  const game = makeGame(6);
  const seen = [];

  for (let i = 0; i < 12; i++) {
    const color = game.colors[game.turn];
    seen.push(color);
    game.pawns[color] = [54, 54, 54, 54]; // dice 2 → no legal move → pass
    stubDice(2, () => Ludo.applyRoll(game, color));
  }

  assert.deepEqual(seen, [...Ludo.COLORS, ...Ludo.COLORS]);
});

test('the engine rejects out-of-turn and illegal actions', () => {
  const game = makeGame(2);
  assert.equal(Ludo.applyRoll(game, 'blue').ok, false, 'not blue’s turn');
  assert.equal(Ludo.applyMove(game, 'red', 0).ok, false, 'must roll first');

  stubDice(6, () => Ludo.applyRoll(game, 'red'));
  assert.equal(Ludo.applyMove(game, 'red', 0).ok, true);
  assert.equal(Ludo.applyMove(game, 'red', 0).ok, false, 'already moved, awaiting roll');
});

/* ─────────────────────────── auto move ─────────────────────────── */

test('auto move prefers a capture, then a finish, then a release', () => {
  // capture wins over plain progress
  let game = makeGame(2);
  game.pawns.red = [5, 20, -1, -1];
  game.pawns.blue = [38, -1, -1, -1]; // cell 8
  game.dice = 3;
  game.phase = 'move';
  assert.equal(Ludo.chooseAutoMove(game, 'red', Ludo.legalPawns(game, 'red', 3)), 0);

  // finishing wins over capturing
  game = makeGame(2);
  game.pawns.red = [5, 54, -1, -1];
  game.pawns.blue = [36, -1, -1, -1]; // cell 6
  game.dice = 1;
  game.phase = 'move';
  const legal = Ludo.legalPawns(game, 'red', 1);
  assert.deepEqual(legal.sort(), [0, 1]);
  assert.equal(Ludo.chooseAutoMove(game, 'red', legal), 1);

  // releasing from the yard is worth more than standing still
  game = makeGame(2);
  game.pawns.red = [-1, 54, -1, -1];
  game.dice = 6;
  game.phase = 'move';
  const releaseLegal = Ludo.legalPawns(game, 'red', 6);
  assert.equal(Ludo.chooseAutoMove(game, 'red', releaseLegal), 0);
});

test('auto move returns null when there is nothing to do', () => {
  const game = makeGame(2);
  assert.equal(Ludo.chooseAutoMove(game, 'red', []), null);
});

/* ─────────────────────────── acceptance ─────────────────────────── */

test('acceptance: 100 random games per seat count all reach a winner', () => {
  const original = Math.random;
  try {
    for (let k = 2; k <= 6; k++) {
      for (let n = 0; n < 100; n++) {
        const rng = mulberry32(k * 100000 + n * 37 + 7);
        Math.random = rng;

        const game = Ludo.createGame(Ludo.COLORS.slice(0, k));
        let actions = 0;

        while (!game.winner && actions < 20000) {
          const color = game.colors[game.turn];
          const roll = Ludo.applyRoll(game, color);
          actions += 1;
          assert.equal(roll.ok, true, `roll rejected: ${JSON.stringify(roll)}`);

          if (game.phase === 'move') {
            const legal = Ludo.legalPawns(game, color, game.dice);
            assert.ok(legal.length > 0, 'move phase without a legal pawn');
            const pick = legal[Math.floor(rng() * legal.length)];
            const move = Ludo.applyMove(game, color, pick);
            actions += 1;
            assert.equal(move.ok, true, `move rejected: ${JSON.stringify(move)}`);
          }

          for (const c of game.colors) {
            for (const p of game.pawns[c]) {
              assert.ok(p >= Ludo.YARD && p <= Ludo.FINISH, `pawn out of range: ${p}`);
            }
          }
        }

        assert.ok(game.winner, `k=${k} game #${n} did not finish (${actions} actions)`);
        assert.ok(actions < 20000, 'action budget respected');
      }
    }
  } finally {
    Math.random = original;
  }
});
