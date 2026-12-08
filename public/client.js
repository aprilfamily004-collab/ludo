/* ═══════════════════════════════════════════════════════════════════════════
   Ludo Rooms — browser client
   Vanilla JS + SVG. No build step. All game rules come from /game.js (window.Ludo).
   ═══════════════════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  var Ludo = window.Ludo;
  if (!Ludo) {
    document.body.textContent = 'Could not load the game engine.';
    return;
  }

  var $ = function (id) { return document.getElementById(id); };
  var socket = io();

  /* ─────────────────────────── constants ─────────────────────────── */

  var SESSION_KEY = 'ludo.session.v1';
  var SOUND_KEY = 'ludo.sound';
  var EMOJIS = ['😂', '🎉', '👏', '😡', '😱', '👍', '💤', '🔥'];
  var ALLOWED_EMOJI = ['😂', '🎉', '👏', '😡', '😱', '👍', '💤', '🔥', '🎲', '❤️', '😅', '🏆'];

  var COLOR_HEX = {
    red: '#ef4444',
    blue: '#3b82f6',
    green: '#22c55e',
    yellow: '#eab308',
    orange: '#f97316',
    purple: '#a855f7'
  };

  var BOARD = { size: 600, side: 420, origin: 90, center: 300, cell: 28, halfCell: 13 };
  var JITTER = [[0, 0], [-7, -7], [7, -7], [-7, 7], [7, 7], [0, -9], [0, 9], [-9, 0], [9, 0]];

  var SVGNS = 'http://www.w3.org/2000/svg';

  /* ─────────────────────────── state ─────────────────────────── */

  var state = {
    screen: 'home',
    name: '',
    code: null,
    color: null,
    room: null,
    game: null,
    offset: 0,
    legal: [],
    lastSeq: -1,
    autoSeq: -1,
    autoTimer: null,
    movePending: false,
    rollPending: false,
    lastEmojiAt: 0,
    sound: true,
    wasMyTurn: false,
    overShown: false,
    boardKey: ''
  };

  var pawnEls = {};

  try {
    state.sound = localStorage.getItem(SOUND_KEY) !== '0';
  } catch (e) {
    state.sound = true;
  }

  /* ─────────────────────────── tiny helpers ─────────────────────────── */

  function colorHex(c) {
    return COLOR_HEX[c] || '#94a3b8';
  }

  function now() {
    return Date.now() + state.offset;
  }

  function seatByColor(color) {
    if (!state.room) return null;
    for (var i = 0; i < state.room.seats.length; i++) {
      if (state.room.seats[i].color === color) return state.room.seats[i];
    }
    return null;
  }

  function nameOf(color) {
    var seat = seatByColor(color);
    return seat ? seat.name : String(color || '');
  }

  function isHost() {
    return !!(state.room && state.room.hostId === socket.id);
  }

  function isMyTurn() {
    var g = state.game;
    if (!g || !g.colors || g.phase === 'over') return false;
    return g.colors[g.turn] === state.color;
  }

  function toast(message, kind) {
    var layer = $('toast-layer');
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = message;
    layer.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 2900);
  }

  function showScreen(name) {
    ['home', 'lobby', 'game'].forEach(function (key) {
      var el = $('screen-' + key);
      if (el) el.classList.toggle('active', key === name);
    });
    state.screen = name;
  }

  function showHomeError(message) {
    $('home-error').textContent = message || '';
    if (message) showScreen('home');
  }

  /* ─────────────────────────── session ─────────────────────────── */

  function saveSession() {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ code: state.code, name: state.name }));
    } catch (e) { /* ignore */ }
  }

  function loadSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function clearSession() {
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (e) { /* ignore */ }
  }

  /* ─────────────────────────── audio ─────────────────────────── */

  var audioCtxRef = null;

  function audioCtx() {
    if (!state.sound) return null;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtxRef) audioCtxRef = new Ctx();
      if (audioCtxRef.state === 'suspended') audioCtxRef.resume();
      return audioCtxRef;
    } catch (e) {
      return null;
    }
  }

  function blip(freq, delay, duration, type, volume) {
    var ctx = audioCtx();
    if (!ctx) return;
    var t0 = ctx.currentTime + (delay || 0);
    var dur = duration || 0.12;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'triangle';
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(volume || 0.1, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  function sweep(from, to, delay, duration, type, volume) {
    var ctx = audioCtx();
    if (!ctx) return;
    var t0 = ctx.currentTime + (delay || 0);
    var dur = duration || 0.2;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'sawtooth';
    osc.frequency.setValueAtTime(from, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, to), t0 + dur);
    gain.gain.setValueAtTime(volume || 0.09, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  var sfx = {
    roll: function () {
      blip(300, 0, 0.07, 'square', 0.05);
      blip(420, 0.06, 0.07, 'square', 0.05);
      blip(560, 0.12, 0.09, 'square', 0.05);
    },
    six: function () {
      blip(520, 0, 0.1, 'triangle', 0.09);
      blip(660, 0.09, 0.1, 'triangle', 0.09);
      blip(880, 0.18, 0.18, 'triangle', 0.1);
    },
    hop: function () { blip(620, 0, 0.09, 'triangle', 0.08); },
    capture: function () {
      sweep(420, 120, 0, 0.24, 'sawtooth', 0.09);
      blip(180, 0.1, 0.16, 'square', 0.06);
    },
    home: function () {
      blip(660, 0, 0.1, 'sine', 0.09);
      blip(880, 0.09, 0.12, 'sine', 0.09);
      blip(1180, 0.2, 0.22, 'sine', 0.09);
    },
    turn: function () { blip(760, 0, 0.1, 'sine', 0.07); blip(1010, 0.1, 0.12, 'sine', 0.07); },
    forfeit: function () { sweep(500, 160, 0, 0.3, 'square', 0.07); },
    win: function () {
      [523, 659, 784, 1046].forEach(function (f, i) { blip(f, i * 0.13, 0.22, 'triangle', 0.1); });
    },
    ping: function () { blip(920, 0, 0.08, 'sine', 0.06); }
  };

  /* ─────────────────────────── board geometry ─────────────────────────── */

  function cellPos(index) {
    var t = (index + 0.5) * BOARD.cell;
    var side = Math.floor(index / 15);
    var o = BOARD.origin;
    var S = BOARD.side;
    if (side === 0) return { x: o + t, y: o };
    if (side === 1) return { x: o + S, y: o + t - S };
    if (side === 2) return { x: o + S - (t - 2 * S), y: o + S };
    return { x: o, y: o + S - (t - 3 * S) };
  }

  function lerp(a, b, t) {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }

  var CENTER = { x: BOARD.center, y: BOARD.center };

  function entryPoint(game, color) {
    return cellPos((game.start[color] + 49) % 60);
  }

  /* Yards sit OUTSIDE the ring, 46px further out from the edge the start cell
     belongs to (so a corner start never parks its yard on the ring). */
  var SIDE_NORMALS = [
    { x: 0, y: -1 }, // top edge
    { x: 1, y: 0 }, // right edge
    { x: 0, y: 1 }, // bottom edge
    { x: -1, y: 0 } // left edge
  ];

  function yardInfo(game, color) {
    var cell = ((game.start[color] % 60) + 60) % 60;
    var n = SIDE_NORMALS[Math.floor(cell / 15)] || SIDE_NORMALS[0];
    var p = cellPos(cell);
    return {
      nx: n.x,
      ny: n.y,
      center: { x: p.x + n.x * 46, y: p.y + n.y * 46 }
    };
  }

  function yardSlot(game, color, pawnIdx) {
    var y = yardInfo(game, color);
    var combos = [[13, 13], [13, -13], [-13, 13], [-13, -13]];
    var c = combos[pawnIdx % 4];
    var dr = c[0];
    var dp = c[1];
    return {
      x: y.center.x + y.nx * dr + -y.ny * dp,
      y: y.center.y + y.ny * dr + y.nx * dp
    };
  }

  function pawnBase(game, color, progress, pawnIdx) {
    if (progress === Ludo.YARD) return yardSlot(game, color, pawnIdx);
    if (progress === Ludo.FINISH) return CENTER;
    if (progress >= 50 && progress <= 54) {
      return lerp(entryPoint(game, color), CENTER, (progress - 49) / 6);
    }
    return cellPos((game.start[color] + progress) % 60);
  }

  function positionKey(game, color, progress, pawnIdx) {
    if (progress === Ludo.YARD) return 'y:' + color + ':' + pawnIdx;
    if (progress === Ludo.FINISH) return 'f'; // every finished pawn shares the centre
    if (progress >= 50) return 'h:' + color + ':' + progress;
    return 'c:' + ((game.start[color] + progress) % 60);
  }

  /* Build all pawn positions, with jitter for pawns sharing a cell. */
  function computePositions(game) {
    var groups = {};
    var order = [];
    game.colors.forEach(function (color) {
      var pawns = game.pawns[color] || [];
      for (var i = 0; i < pawns.length; i++) {
        var key = positionKey(game, color, pawns[i], i);
        if (!groups[key]) {
          groups[key] = [];
          order.push(key);
        }
        groups[key].push({ color: color, idx: i, progress: pawns[i] });
      }
    });

    var out = {};
    order.forEach(function (key) {
      var list = groups[key];
      for (var j = 0; j < list.length; j++) {
        var item = list[j];
        var base = pawnBase(game, item.color, item.progress, item.idx);
        var off = list.length > 1 ? JITTER[j % JITTER.length] : [0, 0];
        out[item.color + ':' + item.idx] = { x: base.x + off[0], y: base.y + off[1] };
      }
    });
    return out;
  }

  /* ─────────────────────────── board drawing ─────────────────────────── */

  function makeSvg(tag, attrs) {
    var el = document.createElementNS(SVGNS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        el.setAttribute(k, String(attrs[k]));
      });
    }
    return el;
  }

  function buildBoard(game) {
    var host = $('board-host');
    host.textContent = '';
    pawnEls = {};

    var svg = makeSvg('svg', {
      viewBox: '0 0 600 600',
      'class': 'board',
      role: 'img',
      'aria-label': 'Ludo board'
    });
    svg.innerHTML =
      '<defs>' +
      '<filter id="pawnShadow" x="-70%" y="-70%" width="240%" height="240%">' +
      '<feDropShadow dx="0" dy="2" stdDeviation="2.2" flood-color="#0a1020" flood-opacity="0.45"/>' +
      '</filter>' +
      '<filter id="cellShadow" x="-30%" y="-30%" width="160%" height="160%">' +
      '<feDropShadow dx="0" dy="1" stdDeviation="1" flood-color="#8f9dc0" flood-opacity="0.35"/>' +
      '</filter>' +
      '</defs>' +
      '<rect x="3" y="3" width="594" height="594" rx="22" fill="#ffffff" stroke="#e4e9f6" stroke-width="2"/>' +
      '<rect x="76" y="76" width="448" height="448" rx="26" fill="#eef1fb"/>';

    var shapes = [];

    // home lanes (under the ring cells)
    game.colors.forEach(function (color) {
      var entry = entryPoint(game, color);
      shapes.push(
        '<line x1="' + entry.x.toFixed(1) + '" y1="' + entry.y.toFixed(1) + '" x2="300" y2="300" ' +
        'stroke="' + colorHex(color) + '" stroke-width="22" stroke-linecap="round" opacity="0.22"/>'
      );
    });

    // home cells j = 1..5
    game.colors.forEach(function (color) {
      var entry = entryPoint(game, color);
      for (var j = 1; j <= 5; j++) {
        var p = lerp(entry, CENTER, j / 6);
        shapes.push(
          '<rect x="' + (p.x - 13).toFixed(1) + '" y="' + (p.y - 13).toFixed(1) +
          '" width="26" height="26" rx="7" fill="' + colorHex(color) +
          '" fill-opacity="0.45" stroke="' + colorHex(color) + '" stroke-opacity="0.55" stroke-width="1.5"/>'
        );
      }
    });

    // ring cells
    var starts = {};
    var entries = {};
    game.colors.forEach(function (c) {
      starts[game.start[c]] = c;
      entries[(game.start[c] + 49) % 60] = c;
    });

    for (var i = 0; i < 60; i++) {
      var pos = cellPos(i);
      var isStart = Object.prototype.hasOwnProperty.call(starts, i);
      var isEntry = Object.prototype.hasOwnProperty.call(entries, i);
      var fill = '#ffffff';
      var fillOpacity = 1;
      var stroke = '#dbe3f3';
      var starFill = '';
      var owner = isStart ? starts[i] : (isEntry ? entries[i] : null);
      if (owner) {
        fill = colorHex(owner);
        stroke = colorHex(owner);
        fillOpacity = isStart ? 1 : 0.38;
        starFill = isStart ? '#ffffff' : colorHex(owner);
      }
      shapes.push(
        '<rect x="' + (pos.x - 13) + '" y="' + (pos.y - 13) + '" width="26" height="26" rx="7" fill="' +
        fill + '" fill-opacity="' + fillOpacity + '" stroke="' + stroke + '" stroke-width="1.4" filter="url(#cellShadow)"/>'
      );
      if (starFill) {
        shapes.push(
          '<text x="' + pos.x + '" y="' + (pos.y + 5) + '" text-anchor="middle" font-size="14" ' +
          'font-family="system-ui, sans-serif" fill="' + starFill + '" pointer-events="none">★</text>'
        );
      }
    }

    // yards
    game.colors.forEach(function (color) {
      var info = yardInfo(game, color);
      var c = info.center;
      shapes.push(
        '<rect x="' + (c.x - 30).toFixed(1) + '" y="' + (c.y - 30).toFixed(1) +
        '" width="60" height="60" rx="15" fill="' + colorHex(color) + '" fill-opacity="0.12" stroke="' +
        colorHex(color) + '" stroke-opacity="0.45" stroke-width="2"/>'
      );
      for (var s = 0; s < 4; s++) {
        var slot = yardSlot(game, color, s);
        shapes.push(
          '<circle cx="' + slot.x.toFixed(1) + '" cy="' + slot.y.toFixed(1) +
          '" r="11" fill="none" stroke="' + colorHex(color) +
          '" stroke-opacity="0.55" stroke-width="1.5" stroke-dasharray="3 3"/>'
        );
      }
    });

    // centre / finish
    shapes.push('<circle cx="300" cy="300" r="27" fill="#ffffff" stroke="#dbe3f3" stroke-width="2"/>');
    shapes.push(
      '<text x="300" y="308" text-anchor="middle" font-size="21" pointer-events="none">🏁</text>'
    );

    svg.insertAdjacentHTML('beforeend', shapes.join(''));

    // pawns
    game.colors.forEach(function (color) {
      pawnEls[color] = [];
      for (var idx = 0; idx < 4; idx++) {
        var g = makeSvg('g', { 'class': 'pawn', 'data-color': color, 'data-idx': idx });
        g.setAttribute('filter', 'url(#pawnShadow)');
        var body = makeSvg('circle', {
          r: 12,
          fill: colorHex(color),
          stroke: '#ffffff',
          'stroke-width': 2
        });
        var glint = makeSvg('circle', { cx: -4, cy: -4, r: 3.1, fill: '#ffffff', opacity: '0.8' });
        g.appendChild(body);
        g.appendChild(glint);
        g.dataset.idx = String(idx);
        g.dataset.color = color;
        (function (colorRef, index) {
          g.addEventListener('click', function () {
            onPawnClick(colorRef, index);
          });
        })(color, idx);
        svg.appendChild(g);
        pawnEls[color].push(g);
      }
    });

    host.appendChild(svg);
    state.boardKey = game.colors.join(',');
  }

  function renderPawns() {
    var game = state.game;
    if (!game) return;
    var pos = computePositions(game);
    game.colors.forEach(function (color) {
      var els = pawnEls[color];
      if (!els) return;
      for (var i = 0; i < els.length; i++) {
        var p = pos[color + ':' + i];
        if (!p) continue;
        els[i].style.transform = 'translate(' + p.x.toFixed(1) + 'px, ' + p.y.toFixed(1) + 'px)';
        els[i].classList.toggle('homep', game.pawns[color][i] === Ludo.FINISH);
      }
    });
  }

  /* ─────────────────────────── lobby rendering ─────────────────────────── */

  function badge(text, cls) {
    var el = document.createElement('span');
    el.className = 'badge' + (cls ? ' ' + cls : '');
    el.textContent = text;
    return el;
  }

  function whatsappHref(code) {
    var text =
      '🎲 Join my Ludo room!\n\nRoom code: ' + code + '\n' + location.origin +
      '\n\nOpen the link, tap Join and enter the code — made by hi 🙃';
    return 'https://wa.me/?text=' + encodeURIComponent(text);
  }

  function renderLobby() {
    var room = state.room;
    if (!room) return;

    $('lobby-code').textContent = room.code;
    $('lobby-count').textContent = room.seats.length + '/6';
    $('btn-whatsapp').href = whatsappHref(room.code);

    var list = $('player-list');
    list.textContent = '';
    room.seats.forEach(function (seat) {
      var li = document.createElement('li');
      if (seat.color === state.color) li.className = 'is-me';

      var dot = document.createElement('span');
      dot.className = 'pcolor';
      dot.style.background = colorHex(seat.color);

      var nm = document.createElement('span');
      nm.className = 'pname';
      nm.textContent = seat.name;

      li.appendChild(dot);
      li.appendChild(nm);

      if (seat.color === state.color) li.appendChild(badge('you'));
      if (!seat.connected) li.appendChild(badge('offline', 'off'));
      else if (room.hostId === seat.id) li.appendChild(badge('👑 host', 'host'));
      else li.appendChild(badge('ready', 'ready'));

      list.appendChild(li);
    });

    var host = isHost();
    var startBtn = $('btn-start');
    startBtn.classList.toggle('hidden', !host);
    startBtn.disabled = room.seats.length < 2;
    startBtn.textContent = room.seats.length < 2 ? '▶ Start — need 2+ players' : '▶ Start Game';

    $('lobby-hint').textContent = host
      ? (room.seats.length < 2 ? 'Share the code — the game needs at least 2 players.' : 'Everyone in? Start the game!')
      : 'Waiting for the host to start…';
  }

  /* ─────────────────────────── game rendering ─────────────────────────── */

  function renderChips() {
    var room = state.room;
    var game = state.game;
    if (!room) return;
    var host = $('player-chips');
    host.textContent = '';

    room.seats.forEach(function (seat) {
      var chip = document.createElement('div');
      chip.className = 'chip';
      var turnColor = game && game.phase !== 'over' ? game.colors[game.turn] : null;
      if (seat.color === turnColor) chip.classList.add('turn');
      if (!seat.connected) chip.classList.add('off');

      var dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = colorHex(seat.color);
      chip.appendChild(dot);

      var name = document.createElement('span');
      name.className = 'nm';
      name.textContent = seat.name;
      chip.appendChild(name);

      var meta = document.createElement('span');
      meta.className = 'meta';

      if (!seat.connected) {
        meta.textContent = '⚠️';
        meta.title = 'offline';
      } else if (voice.linked.has(seat.id) || (seat.id === socket.id && voice.enabled)) {
        meta.textContent = '🎙️';
        meta.title = 'voice connected';
      } else if (seat.id === socket.id) {
        meta.textContent = '🎤';
        meta.title = 'mic off';
      }

      if (game) {
        var home = Ludo.homeCount(game, seat.color);
        var homes = document.createElement('span');
        homes.textContent = '🏠' + home;
        homes.title = home + ' of 4 pawns home';
        meta.appendChild(homes);
      }

      if (room.hostId === seat.id) {
        var crown = document.createElement('span');
        crown.textContent = '👑';
        crown.title = 'host';
        meta.appendChild(crown);
      }

      chip.appendChild(meta);
      host.appendChild(chip);
    });
  }

  function renderTurn() {
    var line = $('turn-line');
    var game = state.game;
    if (!game) {
      line.textContent = 'Waiting…';
      return;
    }
    if (game.phase === 'over') {
      line.textContent = nameOf(game.winner) + ' wins! 🎉';
      line.style.color = 'var(--gold-2)';
      return;
    }

    var color = game.colors[game.turn];
    var mine = color === state.color;
    var left = Math.max(0, Math.ceil(((game.deadline || 0) - now()) / 1000));
    var suffix = left > 0 ? ' · ' + left + 's' : '';
    line.style.color = mine ? 'var(--gold-2)' : colorHex(color);

    if (game.phase === 'roll') {
      line.textContent = mine ? 'Your turn — roll the dice' + suffix : nameOf(color) + ' is rolling' + suffix;
    } else {
      line.textContent = mine ? 'Your turn — tap a glowing pawn' + suffix : nameOf(color) + ' is choosing a pawn' + suffix;
    }

    if (mine && !state.wasMyTurn) {
      sfx.turn();
    }
    state.wasMyTurn = mine;
  }

  function renderDice() {
    var btn = $('dice');
    var game = state.game;
    var shake = btn.classList.contains('shake') ? ' shake' : '';

    if (!game) {
      btn.textContent = '🎲';
      btn.className = 'dice idle' + shake;
      btn.disabled = true;
      return;
    }
    var mine = game.colors[game.turn] === state.color && game.phase !== 'over';

    if (game.phase === 'roll') {
      btn.textContent = '🎲';
      btn.className = 'dice' + (mine ? ' ready' : ' idle') + shake;
      btn.disabled = !mine;
    } else if (game.phase === 'move') {
      btn.textContent = String(game.dice == null ? '' : game.dice);
      btn.className = 'dice' + (mine ? '' : ' idle') + shake;
      btn.disabled = true;
    } else {
      btn.textContent = String(game.dice == null ? '🎲' : game.dice);
      btn.className = 'dice idle' + shake;
      btn.disabled = true;
    }
  }

  function revealLegal() {
    var game = state.game;
    if (!game) return;
    var mine = game.colors[game.turn] === state.color && game.phase === 'move';
    var legal = mine ? Ludo.legalPawns(game, state.color, game.dice) : [];
    state.legal = legal;

    var mineEls = pawnEls[state.color] || [];
    for (var i = 0; i < mineEls.length; i++) {
      mineEls[i].classList.toggle('movable', legal.indexOf(i) !== -1);
    }

    clearTimeout(state.autoTimer);
    if (mine && legal.length === 1 && state.autoSeq !== game.seq) {
      state.autoSeq = game.seq;
      var targetSeq = game.seq;
      var pawn = legal[0];
      state.autoTimer = setTimeout(function () {
        if (state.game && state.game.seq === targetSeq && state.game.phase === 'move') {
          sendMove(pawn);
        }
      }, 400);
    }
  }

  function handleLastAction() {
    var game = state.game;
    if (!game || !game.lastAction) return;
    if (state.lastSeq === game.seq) return;
    state.lastSeq = game.seq;

    var action = game.lastAction;
    if (action.type === 'three-six') {
      sfx.forfeit();
      toast('🎲 Three 6s in a row — ' + nameOf(action.color) + ' loses the turn', 'bad');
      return;
    }
    if (action.type === 'roll') {
      if (action.color !== state.color) {
        if (action.dice === 6) sfx.six();
        else sfx.roll();
      }
      return;
    }
    if (action.type === 'move') {
      if (action.captured && action.captured.length) {
        sfx.capture();
        toast('⚔️ ' + nameOf(action.color) + ' captured ' + nameOf(action.captured[0].color) + '!', 'bad');
      } else if (action.to === Ludo.FINISH) {
        sfx.home();
        toast('🏠 ' + nameOf(action.color) + ' got a pawn home!', 'good');
      } else if (action.color !== state.color) {
        sfx.hop();
      }
    }
  }

  /* ─────────────────────────── game over ─────────────────────────── */

  function showGameOver() {
    if (state.overShown) return;
    var game = state.game;
    if (!game || game.phase !== 'over') return;
    state.overShown = true;

    var winnerSeat = seatByColor(game.winner);
    var iWon = winnerSeat && winnerSeat.id === socket.id;
    $('over-emoji').textContent = iWon ? '🏆' : '🎉';
    $('over-title').textContent = (winnerSeat ? winnerSeat.name : 'Someone') + ' wins!';

    var list = $('standings');
    list.textContent = '';
    var rows = game.colors.map(function (color, index) {
      return { color: color, index: index, homes: Ludo.homeCount(game, color) };
    }).sort(function (a, b) {
      return b.homes - a.homes || a.index - b.index;
    });

    var medals = ['🥇', '🥈', '🥉'];
    rows.forEach(function (row, i) {
      var li = document.createElement('li');
      var rank = document.createElement('span');
      rank.className = 'rank';
      rank.textContent = medals[i] || String(i + 1);

      var dot = document.createElement('span');
      dot.className = 'sdot';
      dot.style.background = colorHex(row.color);

      var name = document.createElement('span');
      name.className = 'sname';
      name.textContent = nameOf(row.color) + (row.color === state.color ? ' (you)' : '');

      var homes = document.createElement('span');
      homes.className = 'shome';
      homes.textContent = '🏠' + row.homes + '/4';

      li.appendChild(rank);
      li.appendChild(dot);
      li.appendChild(name);
      li.appendChild(homes);
      list.appendChild(li);
    });

    $('btn-again').classList.toggle('hidden', !isHost());
    $('modal-over').classList.remove('hidden');
    sfx.win();
  }

  function hideGameOver() {
    $('modal-over').classList.add('hidden');
    state.overShown = false;
  }

  /* ─────────────────────────── emoji ─────────────────────────── */

  function floatEmoji(emoji, small) {
    if (ALLOWED_EMOJI.indexOf(emoji) === -1) return;
    var layer = $('fx-layer');
    var el = document.createElement('div');
    el.className = 'fx';
    el.textContent = emoji;
    el.style.left = (8 + Math.random() * 78).toFixed(1) + '%';
    if (small) el.style.fontSize = '26px';
    layer.appendChild(el);
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 2000);
  }

  function buildEmojiBar() {
    var bar = $('emoji-bar');
    bar.textContent = '';
    EMOJIS.forEach(function (emoji) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'emoji-btn';
      btn.textContent = emoji;
      btn.setAttribute('aria-label', 'Send ' + emoji);
      btn.addEventListener('click', function () {
        var t = Date.now();
        if (t - state.lastEmojiAt < 250) return;
        state.lastEmojiAt = t;
        btn.classList.add('hit');
        setTimeout(function () { btn.classList.remove('hit'); }, 140);
        sfx.ping();
        floatEmoji(emoji);
        socket.emit('emoji', { e: emoji });
      });
      bar.appendChild(btn);
    });
  }

  /* ─────────────────────────── voice (WebRTC mesh) ─────────────────────────── */

  var voice = {
    stream: null,
    enabled: false,
    peers: new Map(), // socketId -> { id, pc, audio, ice: [], remoteSet, tracksAdded }
    linked: new Set()
  };

  var RTC_CONFIG = {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
  };

  function peerFor(id, create) {
    var peer = voice.peers.get(id);
    if (peer || !create) return peer;

    var pc = new RTCPeerConnection(RTC_CONFIG);
    peer = { id: id, pc: pc, audio: null, ice: [], remoteSet: false, tracksAdded: false };
    voice.peers.set(id, peer);

    pc.onicecandidate = function (ev) {
      if (!ev.candidate) return;
      var candidate = typeof ev.candidate.toJSON === 'function' ? ev.candidate.toJSON() : ev.candidate;
      socket.emit('rtc:ice', { to: id, candidate: candidate });
    };

    pc.ontrack = function (ev) {
      var stream = ev.streams && ev.streams[0] ? ev.streams[0] : new MediaStream([ev.track]);
      attachRemote(peer, stream);
    };

    pc.onconnectionstatechange = function () {
      var st = pc.connectionState || pc.iceConnectionState;
      if (st === 'connected' || st === 'completed') {
        voice.linked.add(id);
        updateVoiceUi();
      } else if (st === 'failed' || st === 'closed' || st === 'disconnected') {
        voice.linked.delete(id);
        updateVoiceUi();
      }
    };

    return peer;
  }

  function attachRemote(peer, stream) {
    if (!peer.audio) {
      var el = document.createElement('audio');
      el.autoplay = true;
      el.setAttribute('playsinline', '');
      el.style.display = 'none';
      document.body.appendChild(el);
      peer.audio = el;
    }
    peer.audio.srcObject = stream;
    var p = peer.audio.play();
    if (p && typeof p.catch === 'function') p.catch(function () { /* needs a tap first */ });
  }

  function addLocalTracks(peer) {
    if (peer.tracksAdded) return;
    if (voice.stream) {
      voice.stream.getTracks().forEach(function (track) {
        try {
          peer.pc.addTrack(track, voice.stream);
        } catch (e) { /* ignore */ }
      });
      peer.tracksAdded = true;
    } else if (peer.pc.getTransceivers().length === 0) {
      try {
        peer.pc.addTransceiver('audio', { direction: 'recvonly' });
      } catch (e) { /* ignore */ }
    }
  }

  function flushIce(peer) {
    if (!peer.remoteSet) return;
    var queued = peer.ice.splice(0, peer.ice.length);
    queued.forEach(function (candidate) {
      peer.pc.addIceCandidate(candidate).catch(function () { /* ignore */ });
    });
  }

  function offerTo(id) {
    if (!voice.enabled || !voice.stream) return Promise.resolve();
    if (!id || id === socket.id) return Promise.resolve();
    var peer = peerFor(id, true);
    if (peer.pc.signalingState !== 'stable') return Promise.resolve();

    addLocalTracks(peer);
    return peer.pc.createOffer().then(function (offer) {
      return peer.pc.setLocalDescription(offer);
    }).then(function () {
      socket.emit('rtc:offer', { to: id, sdp: peer.pc.localDescription });
    }).catch(function () { /* ignore */ });
  }

  function handleOffer(from, sdp) {
    if (!from || !sdp) return;
    var peer = peerFor(from, true);

    var state = peer.pc.connectionState || peer.pc.iceConnectionState;
    if (state === 'failed' || state === 'closed') {
      dropPeer(from);
      peer = peerFor(from, true);
    }

    if (peer.pc.signalingState === 'have-local-offer') {
      // glare: the smaller socket id wins
      if (String(socket.id) < String(from)) return;
      dropPeer(from);
      peer = peerFor(from, true);
    }

    addLocalTracks(peer);
    peer.pc.setRemoteDescription(new RTCSessionDescription(sdp)).then(function () {
      peer.remoteSet = true;
      flushIce(peer);
      return peer.pc.createAnswer();
    }).then(function (answer) {
      return peer.pc.setLocalDescription(answer);
    }).then(function () {
      socket.emit('rtc:answer', { to: from, sdp: peer.pc.localDescription });
    }).catch(function () { /* ignore */ });
  }

  function handleAnswer(from, sdp) {
    var peer = voice.peers.get(from);
    if (!peer || !sdp) return;
    peer.pc.setRemoteDescription(new RTCSessionDescription(sdp)).then(function () {
      peer.remoteSet = true;
      flushIce(peer);
    }).catch(function () { /* ignore */ });
  }

  function handleIce(from, candidate) {
    if (!candidate || !from) return;
    var peer = voice.peers.get(from);
    if (!peer) return;
    if (!peer.remoteSet) {
      peer.ice.push(candidate);
      return;
    }
    peer.pc.addIceCandidate(candidate).catch(function () { /* ignore */ });
  }

  function dropPeer(id) {
    var peer = voice.peers.get(id);
    if (!peer) return;
    try { peer.pc.close(); } catch (e) { /* ignore */ }
    if (peer.audio && peer.audio.parentNode) peer.audio.parentNode.removeChild(peer.audio);
    voice.peers.delete(id);
    voice.linked.delete(id);
    updateVoiceUi();
  }

  function closeAllPeers() {
    Array.from(voice.peers.keys()).forEach(dropPeer);
  }

  function enableMic() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.RTCPeerConnection) {
      toast('Voice chat is not supported in this browser.', 'bad');
      return Promise.resolve();
    }
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then(function (stream) {
      voice.stream = stream;
      voice.enabled = true;
      updateMicUi();
      toast('🎙️ Mic on — everyone in the room can hear you', 'good');
      currentPeerIds().forEach(offerTo);
      renderChips();
    }).catch(function () {
      voice.enabled = false;
      updateMicUi();
      toast('Microphone blocked. Allow mic access, then tap 🎤 again.', 'bad');
    });
  }

  function disableMic() {
    voice.enabled = false;
    if (voice.stream) {
      voice.stream.getTracks().forEach(function (t) { t.stop(); });
      voice.stream = null;
    }
    closeAllPeers();
    updateMicUi();
    if (state.screen === 'game') renderChips();
  }

  function toggleMic() {
    if (voice.enabled) disableMic();
    else enableMic();
  }

  function updateMicUi() {
    var on = voice.enabled && !!voice.stream;
    [$('btn-mic'), $('btn-mic-lobby')].forEach(function (btn) {
      if (!btn) return;
      btn.textContent = on ? '🎙️' : '🎤';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('mic-on', on);
      btn.title = on ? 'Mute microphone' : 'Turn on microphone';
    });
  }

  function updateVoiceUi() {
    if (state.screen === 'game') renderChips();
  }

  function currentPeerIds() {
    if (!state.room) return [];
    return state.room.seats
      .filter(function (s) { return s.id !== socket.id; })
      .map(function (s) { return s.id; });
  }

  function syncVoiceRoster(seats) {
    var ids = seats.filter(function (s) { return s.id !== socket.id; }).map(function (s) { return s.id; });
    Array.from(voice.peers.keys()).forEach(function (id) {
      if (ids.indexOf(id) === -1) dropPeer(id);
    });
    if (voice.enabled && voice.stream) {
      ids.forEach(function (id) {
        if (!voice.peers.has(id)) offerTo(id);
      });
    }
  }

  /* ─────────────────────────── socket events ─────────────────────────── */

  socket.on('room:state', function (msg) {
    if (!msg) return;
    state.room = msg;
    state.code = msg.code;
    state.offset = (msg.srvNow || Date.now()) - Date.now();
    state.game = msg.game || null;

    var mine = null;
    for (var i = 0; i < msg.seats.length; i++) {
      if (msg.seats[i].id === socket.id) mine = msg.seats[i];
    }
    if (!mine) {
      for (var j = 0; j < msg.seats.length; j++) {
        if (msg.seats[j].name === state.name) mine = msg.seats[j];
      }
    }
    if (mine) state.color = mine.color;
    if (state.name) saveSession();

    $('conn-banner').classList.add('hidden');
    syncVoiceRoster(msg.seats);

    if (!state.game) {
      hideGameOver();
      showScreen('lobby');
      renderLobby();
      return;
    }

    showScreen('game');
    if (state.boardKey !== state.game.colors.join(',')) buildBoard(state.game);
    renderChips();
    renderPawns();
    renderDice();
    renderTurn();
    revealLegal();
    handleLastAction();
    if (state.game.phase === 'over') showGameOver();
    else hideGameOver();
  });

  socket.on('peer:join', function (msg) {
    if (!msg || !msg.name) return;
    if (state.screen === 'game' || state.screen === 'lobby') {
      toast('👋 ' + msg.name + ' joined', 'good');
    }
    if (voice.enabled && voice.stream) offerTo(msg.id);
  });

  socket.on('peer:leave', function () {
    updateVoiceUi();
  });

  socket.on('emoji', function (msg) {
    if (!msg || !msg.e) return;
    if (msg.id === socket.id) return; // we already showed our own locally
    floatEmoji(msg.e);
  });

  socket.on('connect', function () {
    $('conn-banner').classList.add('hidden');
    var saved = loadSession();
    if (saved && saved.code && saved.name) {
      state.name = saved.name;
      $('name-input').value = saved.name;
      attemptJoin(saved.code, saved.name, true);
    } else {
      showScreen('home');
    }
  });

  socket.on('disconnect', function () {
    $('conn-banner').classList.remove('hidden');
    closeAllPeers();
    voice.linked.clear();
  });

  socket.on('connect_error', function () {
    $('conn-banner').classList.remove('hidden');
  });

  /* ─────────────────────────── actions ─────────────────────────── */

  function readName() {
    var input = $('name-input');
    var value = (input.value || '').replace(/\s+/g, ' ').trim().slice(0, 16);
    if (!value) {
      showHomeError('Please enter your name first.');
      input.focus();
      return '';
    }
    input.value = value;
    state.name = value;
    return value;
  }

  function createRoom() {
    var name = readName();
    if (!name) return;
    var btn = $('btn-create');
    btn.disabled = true;
    socket.emit('room:create', { name: name }, function (res) {
      btn.disabled = false;
      if (!res || !res.ok) {
        showHomeError((res && res.error) || 'Could not create the room. Try again.');
        return;
      }
      state.code = res.code;
      state.color = res.color;
      saveSession();
      $('home-error').textContent = '';
      sfx.ping();
    });
  }

  function attemptJoin(code, name, isRejoin) {
    var btn = $('btn-join');
    btn.disabled = true;
    socket.emit('room:join', { code: code, name: name }, function (res) {
      btn.disabled = false;
      if (!res || !res.ok) {
        if (isRejoin) {
          clearSession();
          showScreen('home');
          state.code = null;
        }
        showHomeError((res && res.error) || 'Could not join that room.');
        return;
      }
      state.code = res.code;
      state.color = res.color;
      state.name = name;
      saveSession();
      $('home-error').textContent = '';
      if (res.reclaimed) toast('Welcome back — your seat is restored', 'good');
    });
  }

  function joinRoom() {
    var name = readName();
    if (!name) return;
    var code = ($('code-input').value || '').trim().toUpperCase();
    if (code.length !== 4) {
      // the shake-y error, no drama
      showHomeError('Enter the 4-letter room code your friend shared.');
      return;
    }
    attemptJoin(code, name, false);
  }

  function leaveRoom() {
    clearSession();
    state.room = null;
    state.game = null;
    state.code = null;
    state.boardKey = '';
    state.lastSeq = -1;
    state.overShown = false;
    disableMic();
    if (socket.connected) socket.emit('room:leave', {});
    hideGameOver();
    showScreen('home');
  }

  function sendMove(pawnIdx) {
    if (state.movePending) return;
    state.movePending = true;
    window.setTimeout(function () { state.movePending = false; }, 3000);
    socket.emit('game:move', { pawn: pawnIdx }, function (res) {
      state.movePending = false;
      if (!res || !res.ok) {
        if (res && res.error) toast(res.error, 'bad');
        clearTimeout(state.autoTimer);
      }
    });
  }

  function onPawnClick(color, idx) {
    if (color !== state.color) return;
    if (!isMyTurn()) return;
    var game = state.game;
    if (!game || game.phase !== 'move') return;
    if (state.legal.indexOf(idx) === -1) return;
    clearTimeout(state.autoTimer);
    sfx.hop();
    sendMove(idx);
  }

  function rollDice() {
    var game = state.game;
    if (!game || !isMyTurn() || game.phase !== 'roll' || state.rollPending) return;
    state.rollPending = true;
    var btn = $('dice');
    btn.classList.add('shake');
    setTimeout(function () { btn.classList.remove('shake'); }, 460);
    sfx.roll();

    socket.emit('game:roll', {}, function (res) {
      state.rollPending = false;
      if (!res || !res.ok) {
        if (res && res.error) toast(res.error, 'bad');
        return;
      }
      if (res.dice === 6) sfx.six();
      if (res.forfeit) toast('Three 6s in a row — turn forfeited', 'bad');
      else if (res.passed) toast('No legal move — turn passes');
    });
  }

  /* ─────────────────────────── wiring ─────────────────────────── */

  function bindUi() {
    $('btn-create').addEventListener('click', createRoom);
    $('btn-join').addEventListener('click', joinRoom);

    $('name-input').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (($('code-input').value || '').trim()) joinRoom();
        else createRoom();
      }
    });

    $('code-input').addEventListener('input', function () {
      var el = $('code-input');
      el.value = el.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      $('home-error').textContent = '';
    });

    $('code-input').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        joinRoom();
      }
    });

    $('btn-start').addEventListener('click', function () {
      var btn = $('btn-start');
      btn.disabled = true;
      socket.emit('room:start', {}, function (res) {
        if (!res || !res.ok) {
          toast((res && res.error) || 'Could not start the game.', 'bad');
          renderLobby();
        }
      });
    });

    $('btn-copy').addEventListener('click', function () {
      var code = state.room ? state.room.code : '';
      if (!code) return;
      var done = function () { toast('Room code copied — ' + code, 'good'); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(done).catch(function () { fallbackCopy(code, done); });
      } else {
        fallbackCopy(code, done);
      }
    });

    $('btn-whatsapp').addEventListener('click', function (ev) {
      if (!state.room) {
        ev.preventDefault();
        return;
      }
      this.href = whatsappHref(state.room.code);
    });

    $('btn-leave-lobby').addEventListener('click', leaveRoom);
    $('btn-exit').addEventListener('click', leaveRoom);
    $('btn-leave-over').addEventListener('click', leaveRoom);

    $('btn-mic-lobby').addEventListener('click', function () { toggleMic(); });
    $('btn-mic').addEventListener('click', function () { toggleMic(); });

    $('btn-sound').addEventListener('click', function () {
      state.sound = !state.sound;
      try { localStorage.setItem(SOUND_KEY, state.sound ? '1' : '0'); } catch (e) { /* ignore */ }
      updateSoundUi();
      if (state.sound) sfx.ping();
    });

    var openRules = function () { $('modal-rules').classList.remove('hidden'); };
    $('btn-rules-lobby').addEventListener('click', openRules);
    $('btn-rules').addEventListener('click', openRules);
    $('btn-rules-close').addEventListener('click', function () {
      $('modal-rules').classList.add('hidden');
    });
    $('modal-rules').addEventListener('click', function (ev) {
      if (ev.target === $('modal-rules')) $('modal-rules').classList.add('hidden');
    });

    $('dice').addEventListener('click', rollDice);

    $('btn-again').addEventListener('click', function () {
      socket.emit('room:again', {}, function (res) {
        if (!res || !res.ok) toast((res && res.error) || 'Could not restart.', 'bad');
      });
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.target && /input|textarea/i.test(ev.target.tagName)) return;
      if (ev.key === 'r' || ev.key === 'R' || ev.key === ' ') {
        if (state.screen === 'game') {
          ev.preventDefault();
          rollDice();
        }
      }
      if (ev.key === 'Escape') {
        $('modal-rules').classList.add('hidden');
      }
    });
  }

  function fallbackCopy(text, done) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      done();
    } catch (e) {
      toast('Copy failed — the code is ' + text, 'bad');
    }
  }

  function updateSoundUi() {
    var btn = $('btn-sound');
    btn.textContent = state.sound ? '🔊' : '🔇';
    btn.setAttribute('aria-pressed', state.sound ? 'true' : 'false');
  }

  /* ─────────────────────────── boot ─────────────────────────── */

  function boot() {
    var saved = loadSession();
    if (saved && saved.name) {
      $('name-input').value = saved.name;
      if (saved.code) $('code-input').value = saved.code;
    }

    buildEmojiBar();
    bindUi();
    updateSoundUi();
    updateMicUi();
    showScreen('home');

    // keep the countdown fresh
    window.setInterval(function () {
      if (state.screen === 'game') {
        renderTurn();
        renderDice();
      }
    }, 250);
  }

  boot();
})();
