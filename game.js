/*!
 * Ludo Rooms — shared, pure rules engine.
 *
 * The exact same file runs on the server (require) and in the browser
 * (served at /game.js and attached to window.Ludo), so the client can
 * recompute legal moves without trusting the network.
 *
 * Board model
 * -----------
 *  - A closed 60 cell square ring.
 *  - For k players, seat i starts on ring cell (i * 60 / k), evenly spaced.
 *  - The entry cell of a seat is its 50th ring cell: (start + 49) % 60.
 *  - Pawn progress:  -1 = yard, 0..49 = ring cells, 50..55 = home path (55 = finish/center).
 *  - 50 ring steps + 6 home steps = 56 steps for every player, every seat count.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Ludo = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TRACK = 60; // ring length
  var RING_STEPS = 50; // 0..49 ring progress values
  var HOME_STEPS = 6; // 50..55
  var YARD = -1;
  var FINISH = 55;
  var PAWNS_PER_PLAYER = 4;
  var SIX_LIMIT = 3;

  var COLORS = ['red', 'blue', 'green', 'yellow', 'orange', 'purple'];

  var ROLL_MS = 30000; // time allowed to roll
  var MOVE_MS = 20000; // time allowed to pick a pawn

  /* ------------------------------------------------------------------ */
  /* geometry helpers                                                    */
  /* ------------------------------------------------------------------ */

  function startCell(index, count) {
    return (index * TRACK) / count;
  }

  function entryCell(index, count) {
    return (startCell(index, count) + RING_STEPS - 1) % TRACK;
  }

  function isInteger(n) {
    return typeof n === 'number' && isFinite(n) && Math.floor(n) === n;
  }

  function uniqSorted(list) {
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (out.indexOf(list[i]) === -1) out.push(list[i]);
    }
    return out.sort(function (a, b) {
      return a - b;
    });
  }

  function safeCells(colors) {
    var out = [];
    for (var i = 0; i < colors.length; i++) {
      out.push(startCell(i, colors.length));
      out.push(entryCell(i, colors.length));
    }
    return uniqSorted(out);
  }

  /* ------------------------------------------------------------------ */
  /* state queries                                                       */
  /* ------------------------------------------------------------------ */

  function ringOf(game, color, progress) {
    return (game.start[color] + progress) % TRACK;
  }

  /** true when `n` pawns of `color` stand on ring cell `cell` */
  function pawnsOn(game, cell, color) {
    var n = 0;
    var list = game.pawns[color];
    if (!list) return 0;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (p >= 0 && p <= RING_STEPS - 1 && ringOf(game, color, p) === cell) n += 1;
    }
    return n;
  }

  function isSafe(game, cell) {
    return game.safe.indexOf(cell) !== -1;
  }

  /** 2+ pawns of another colour on a cell block everyone else. */
  function blockedFor(game, cell, color) {
    for (var i = 0; i < game.colors.length; i++) {
      var c = game.colors[i];
      if (c === color) continue;
      if (pawnsOn(game, cell, c) >= 2) return true;
    }
    return false;
  }

  function opponentPawnsOn(game, cell, color) {
    var out = [];
    for (var i = 0; i < game.colors.length; i++) {
      var c = game.colors[i];
      if (c === color) continue;
      var list = game.pawns[c];
      for (var j = 0; j < list.length; j++) {
        var p = list[j];
        if (p >= 0 && p <= RING_STEPS - 1 && ringOf(game, c, p) === cell) out.push({ color: c, pawn: j });
      }
    }
    return out;
  }

  /** intermediate ring cells (not the landing cell) that are blocked */
  function pathBlocked(game, color, fromProgress, dice) {
    for (var step = 1; step < dice; step++) {
      var p = fromProgress + step;
      if (p > RING_STEPS - 1) break;
      if (blockedFor(game, ringOf(game, color, p), color)) return true;
    }
    return false;
  }

  function colorOfTurn(game) {
    return game.colors[game.turn];
  }

  function homeCount(game, color) {
    var list = game.pawns[color] || [];
    var n = 0;
    for (var i = 0; i < list.length; i++) if (list[i] === FINISH) n += 1;
    return n;
  }

  /* ------------------------------------------------------------------ */
  /* creation                                                            */
  /* ------------------------------------------------------------------ */

  function createGame(seats) {
    var colors = [];
    var list = Array.isArray(seats) ? seats : [];
    for (var i = 0; i < list.length; i++) {
      var raw = list[i];
      var color = typeof raw === 'string' ? raw : raw && raw.color;
      if (COLORS.indexOf(color) === -1) continue;
      if (colors.indexOf(color) !== -1) continue;
      colors.push(color);
    }
    if (colors.length < 2) throw new Error('createGame needs at least 2 distinct colours');
    if (colors.length > 6) throw new Error('createGame supports at most 6 colours');

    var start = {};
    var pawns = {};
    for (var j = 0; j < colors.length; j++) {
      start[colors[j]] = startCell(j, colors.length);
      pawns[colors[j]] = [YARD, YARD, YARD, YARD];
    }

    return {
      colors: colors,
      k: colors.length,
      start: start,
      safe: safeCells(colors),
      pawns: pawns,
      turn: 0,
      dice: null,
      phase: 'roll', // 'roll' | 'move' | 'over'
      sixes: 0,
      winner: null,
      seq: 0,
      lastAction: null,
      deadline: Date.now() + ROLL_MS,
      createdAt: Date.now()
    };
  }

  /* ------------------------------------------------------------------ */
  /* moves                                                               */
  /* ------------------------------------------------------------------ */

  function legalPawns(game, color, dice) {
    var out = [];
    if (!game || !game.pawns || !game.pawns[color]) return out;
    if (game.phase === 'over') return out;
    if (!isInteger(dice) || dice < 1 || dice > 6) return out;

    var pawns = game.pawns[color];
    for (var i = 0; i < pawns.length; i++) {
      var p = pawns[i];
      if (p === FINISH) continue;

      if (p === YARD) {
        if (dice !== 6) continue;
        if (blockedFor(game, game.start[color], color)) continue;
        out.push(i);
        continue;
      }

      var to = p + dice;
      if (to > FINISH) continue; // exact roll required

      if (to <= RING_STEPS - 1) {
        if (pathBlocked(game, color, p, dice)) continue;
        if (blockedFor(game, ringOf(game, color, to), color)) continue;
      }
      out.push(i);
    }
    return out;
  }

  function advanceTurn(game) {
    game.turn = (game.turn + 1) % game.colors.length;
    game.sixes = 0;
    game.dice = null;
    game.phase = 'roll';
    return game.colors[game.turn];
  }

  function applyRoll(game, color) {
    if (!game) return { ok: false, error: 'No game in progress.' };
    if (game.phase === 'over') return { ok: false, error: 'The game is over.' };
    if (game.colors[game.turn] !== color) return { ok: false, error: 'Not your turn.' };
    if (game.phase !== 'roll') return { ok: false, error: 'You already rolled — move a pawn.' };

    var dice = 1 + Math.floor(Math.random() * 6);
    game.dice = dice;
    if (dice === 6) game.sixes += 1;
    else game.sixes = 0;

    // Three sixes in a row forfeits the turn.
    if (game.sixes >= SIX_LIMIT) {
      game.deadline = Date.now() + ROLL_MS;
      game.lastAction = { type: 'three-six', color: color, dice: 6 };
      advanceTurn(game);
      game.seq += 1;
      return { ok: true, dice: 6, legal: [], forfeit: true, color: color, turn: colorOfTurn(game) };
    }

    var legal = legalPawns(game, color, dice);

    if (legal.length === 0) {
      var extra = dice === 6;
      if (!extra) {
        game.lastAction = { type: 'roll', color: color, dice: dice, passed: true };
        advanceTurn(game);
        game.seq += 1;
        return { ok: true, dice: dice, legal: [], passed: true, color: color, turn: colorOfTurn(game) };
      }
      // a 6 with no legal move still grants the extra roll
      game.phase = 'roll';
      game.deadline = Date.now() + ROLL_MS;
      game.lastAction = { type: 'roll', color: color, dice: dice, extra: true };
      game.seq += 1;
      return { ok: true, dice: dice, legal: [], extra: true, color: color, turn: colorOfTurn(game) };
    }

    game.phase = 'move';
    game.deadline = Date.now() + MOVE_MS;
    game.lastAction = { type: 'roll', color: color, dice: dice };
    game.seq += 1;
    return { ok: true, dice: dice, legal: legal, color: color, turn: colorOfTurn(game) };
  }

  function applyMove(game, color, pawnIdx) {
    if (!game) return { ok: false, error: 'No game in progress.' };
    if (game.phase === 'over') return { ok: false, error: 'The game is over.' };
    if (game.colors[game.turn] !== color) return { ok: false, error: 'Not your turn.' };
    if (game.phase !== 'move') return { ok: false, error: 'Roll the dice first.' };
    if (!isInteger(pawnIdx) || pawnIdx < 0 || pawnIdx >= PAWNS_PER_PLAYER) {
      return { ok: false, error: 'Invalid pawn.' };
    }

    var dice = game.dice;
    var legal = legalPawns(game, color, dice);
    if (legal.indexOf(pawnIdx) === -1) return { ok: false, error: 'That move is not legal.' };

    var from = game.pawns[color][pawnIdx];
    var released = from === YARD;
    var to = released ? 0 : from + dice;
    var captured = [];

    if (to <= RING_STEPS - 1) {
      var cell = ringOf(game, color, to);
      if (!isSafe(game, cell)) {
        var victims = opponentPawnsOn(game, cell, color);
        for (var i = 0; i < victims.length; i++) {
          game.pawns[victims[i].color][victims[i].pawn] = YARD;
          captured.push({ color: victims[i].color, pawn: victims[i].pawn });
        }
      }
    }

    game.pawns[color][pawnIdx] = to;

    var won = game.pawns[color].every(function (p) {
      return p === FINISH;
    });

    game.lastAction = {
      type: 'move',
      color: color,
      dice: dice,
      pawn: pawnIdx,
      from: from,
      to: to,
      released: released,
      captured: captured
    };

    if (won) {
      game.winner = color;
      game.phase = 'over';
      game.deadline = 0;
    } else if (dice === 6) {
      // extra roll for the same player
      game.phase = 'roll';
      game.deadline = Date.now() + ROLL_MS;
    } else {
      advanceTurn(game);
      game.deadline = Date.now() + ROLL_MS;
    }
    game.seq += 1;

    return {
      ok: true,
      color: color,
      from: from,
      to: to,
      released: released,
      captured: captured,
      won: !!won,
      turn: game.phase === 'over' ? color : colorOfTurn(game),
      phase: game.phase
    };
  }

  /** Which pawn should an auto/away player move? */
  function chooseAutoMove(game, color, legal) {
    var list = legal || legalPawns(game, color, game.dice);
    if (!list || list.length === 0) return null;

    var dice = game.dice;
    var best = list[0];
    var bestScore = -Infinity;

    for (var i = 0; i < list.length; i++) {
      var idx = list[i];
      var from = game.pawns[color][idx];
      var released = from === YARD;
      var to = released ? 0 : from + dice;

      var score = to; // default: furthest progress
      if (released) score += 40;
      if (to === FINISH) score += 200;

      if (to <= RING_STEPS - 1) {
        var cell = ringOf(game, color, to);
        if (!isSafe(game, cell) && opponentPawnsOn(game, cell, color).length > 0) score += 100;
      }

      if (score > bestScore) {
        bestScore = score;
        best = idx;
      }
    }
    return best;
  }

  return {
    // constants
    TRACK: TRACK,
    RING_STEPS: RING_STEPS,
    HOME_STEPS: HOME_STEPS,
    PAWNS_PER_PLAYER: PAWNS_PER_PLAYER,
    YARD: YARD,
    FINISH: FINISH,
    SIX_LIMIT: SIX_LIMIT,
    COLORS: COLORS,
    ROLL_MS: ROLL_MS,
    MOVE_MS: MOVE_MS,
    // geometry
    startCell: startCell,
    entryCell: entryCell,
    safeCells: safeCells,
    // lifecycle
    createGame: createGame,
    // queries
    legalPawns: legalPawns,
    homeCount: homeCount,
    colorOfTurn: colorOfTurn,
    ringOf: ringOf,
    isSafe: isSafe,
    blockedFor: blockedFor,
    opponentPawnsOn: opponentPawnsOn,
    // mutations
    applyRoll: applyRoll,
    applyMove: applyMove,
    advanceTurn: advanceTurn,
    chooseAutoMove: chooseAutoMove
  };
});
