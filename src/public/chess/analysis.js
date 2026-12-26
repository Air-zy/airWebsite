// analysis board. rules and san from lib/chess.js, the board is our own, the engine is a uci web worker (engines/)
import { Chess } from './lib/chess.js';

// the ?v= chess.html loads this with (a hash of the chess files, config/site.js), passed on to what this loads so a
// cached old copy of any of them isn't mixed with a new page
const V = new URL(import.meta.url).search;

const START = new Chess().fen(), FILES = 'abcdefgh';
const NAMES = { k: 'king', q: 'queen', r: 'rook', b: 'bishop', n: 'knight', p: 'pawn' };
// arrow colours like lichess: right drag is green, shift red, alt blue, both yellow. the engine's best line is blue and
// its other lines grey
const BRUSH = { g: '#15781b', r: '#882020', b: '#003088', y: '#e68f00', k: '#4a4a4a' };
// verity's fight player prints no nps, just the depth, score and its move. seldepth (the deepest ply the search reached,
// captures and checks included) is optional too, an engine that prints it gets "depth 10/18" in the panel
const INFO = /^info depth (\d+)(?: seldepth (\d+))?(?: multipv (\d+))? score (cp|mate) (-?\d+)(?: .*?nps (\d+))? .*?pv ?(.*)/;
const BEST = /^bestmove (\S+)/;
// the king and rook squares each castling flag needs
const CASTLE = { K: ['e1', 'h1'], Q: ['e1', 'a1'], k: ['e8', 'h8'], q: ['e8', 'a8'] };
// review: how deep each position is searched. 12, but cynical's human net makes every node several times slower: a 26
// move game took 29s at its 7 (59s at 8) where gojo's 12 took 3s. cynical extreme is the same engine with another speed net,
// alien the same with a net of Witty_Alien's openings on top
const DEPTH = { cynical: 7, 'cynical-extreme': 7, alien: 7 };
// the grades, in the stats' order: their sign and name
const GRADES = { brilliant: ['!!', 'brilliant'], great: ['!', 'great move'], inaccuracy: ['?!', 'inaccuracy'], mistake: ['?', 'mistake'],
  blunder: ['??', 'blunder'], miss: ['X', 'missed win'] }, BAD = /inaccuracy|mistake|blunder|miss/;
const VALUE = { p: 1, n: 3, b: 3, r: 5, q: 9 }, SIDE = { w: 'white', b: 'black' }, other = c => c === 'w' ? 'b' : 'w';

const el = Object.fromEntries([...document.querySelectorAll('[id]')].map(e => [e.id, e]));
let root, cur, game, nodes, flipped = false, sel = null, dests = new Map(), drag = null, draw = null;
// your side in a fight. a fight starts with the bottom side, then only the fight bar's toggle changes it (el.sideBtn),
// flipping the board just turns the view. the fight's clocks (null without) and your premoves, [{ from, to }] in order
let side = 'w', clock = null, pres = [];
let worker = null, reviewer = null, timer, pvs = [], mode = '';  // pvs: the engine's lines, best first. mode: '', 'fight' or 'edit'
// edit mode: the position being edited (it may not be legal yet), the palette tool ('' the hand, 'x' the eraser or a
// piece like 'wn') and what a held pointer paints (null when nothing, '' when erasing)
let edit = null, tool = '', brush = null, brushed;

// in a fight the engine plays the other side when it's that side's turn at the end of a line, so stepping back through
// the game doesn't make it move. without hints nothing runs on your move and its line and arrow stay hidden
const blind = () => mode === 'fight' && !el.hints.checked;
const engineMoves = () => mode === 'fight' && game.turn() !== side && !cur.children.length && !clock?.flag;
// lines the engine searches: one when it plays the move, never more than there are moves (it prints just that many).
// ONE searches one line whatever MultiPV says, so the panel waiting for a second line never showed it
const ONE = ['suimate'];
const want = () => engineMoves() || ONE.includes(el.engine.value) ? 1 : Math.min(el.multipv.value, game.moves().length);

// chess.js keeps a fen's castling flags with the king or rook away from home, and then crashes on or offers that castle
const legalCastling = g => { g._updateCastlingRights(); return g; };
// a node is a position: the move that made it, its fen and the lines after it, children[0] is the main one
function newRoot(fen) {
  const err = fenError(fen);
  if (err) throw new Error(err);
  resetReview();
  if (mode === 'fight') resetClock();
  const g = legalCastling(new Chess(fen));
  root = { id: 0, fen: g.fen(), ply: (g.moveNumber() - 1) * 2 + (g.turn() === 'b'), children: [], shapes: [] };
  nodes = [root];
}

const uciMove = u => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });

// the child of n after a uci move, made if new. throws on an illegal one
function child(n, uci) {
  const g = new Chess(n.fen), m = g.move(uciMove(uci));
  let c = n.children.find(c => c.uci === m.lan);
  if (!c) {
    c = { id: nodes.length, parent: n, uci: m.lan, san: m.san, fen: g.fen(), ply: n.ply + 1, children: [], shapes: [] };
    n.children.push(c);
    nodes.push(c);
  }
  return c;
}

const path = n => n.parent ? [...path(n.parent), n.uci] : [];
// a fight is a draw once a position (pieces, side to move, castling, en passant) comes up a third time. counted off the
// tree, chess.js only ever holds the one position
function threefold(n) {
  if (mode !== 'fight') return false;
  const seen = {};
  for (let p = n; p; p = p.parent) {
    const k = p.fen.split(' ', 4).join(' ');
    if ((seen[k] = (seen[k] ?? 0) + 1) === 3) return true;
  }
  return false;
}
const gameOver = n => new Chess(n.fen).isGameOver() || threefold(n);
// n and its main continuation
const walk = n => { const l = [n]; while (n.children[0]) l.push(n = n.children[0]); return l; };
// move number before a move played from ply p: "12." for white, "12…" for black
const num = (p, dots = '…') => Math.floor(p / 2) + 1 + (p % 2 ? dots : '.');

// screen column and row (0..7 from the top left) of a square, and back
const xy = sq => { const f = FILES.indexOf(sq[0]), r = sq[1] - 1; return flipped ? [7 - f, r] : [f, 7 - r]; };
const at = (x, y) => flipped ? FILES[7 - x] + (y + 1) : FILES[x] + (8 - y);
const pos = sq => { const [x, y] = xy(sq); return `translate(${x * 100}%,${y * 100}%)`; };
const img = kind => `url(/chess/pieces/${kind}.svg)`;

function sqAt(e) {
  const r = el.board.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left) / r.width * 8), y = Math.floor((e.clientY - r.top) / r.height * 8);
  return x >= 0 && x < 8 && y >= 0 && y < 8 ? at(x, y) : null;
}

// moves animate because piece elements get reused: one already in place stays, otherwise the nearest leftover of
// the same kind slides over. new ones appear, captured ones fade out. a piece being dragged stays under the pointer
function syncPieces(fresh, box = el.pieces, g = edit || (pres.length ? planned() : game)) {
  if (fresh) box.replaceChildren();
  const left = [...box.querySelectorAll('.piece:not(.gone)')], todo = [];
  for (const p of g.board().flat()) {
    if (!p) continue;
    const kind = p.color + p.type, i = left.findIndex(e => e.dataset.sq === p.square && e.dataset.kind === kind);
    if (i < 0) { todo.push([p.square, kind]); continue; }
    const e = left.splice(i, 1)[0];
    if (!drag?.on || e !== drag.el) e.style.transform = pos(p.square);
  }
  const dist = (a, b) => { const [ax, ay] = xy(a), [bx, by] = xy(b); return Math.hypot(ax - bx, ay - by); };
  for (const [sq, kind] of todo) {
    let e = null;
    for (const c of left) if (c.dataset.kind === kind && (!e || dist(c.dataset.sq, sq) < dist(e.dataset.sq, sq))) e = c;
    if (e) left.splice(left.indexOf(e), 1);
    else {
      e = document.createElement('div');
      e.className = 'piece';
      e.dataset.kind = kind;
      e.style.backgroundImage = img(kind);
      box.append(e);
    }
    e.dataset.sq = sq;
    e.style.transform = pos(sq);
  }
  for (const e of left) { e.classList.add('gone'); setTimeout(() => e.remove(), 200); }
}

// square highlights: the move that led to g and a king in check, then any extra [square, class] on top
function marks(uci, g, extra = []) {
  const m = uci ? [[uci.slice(0, 2), 'last'], [uci.slice(2, 4), 'last']] : [];
  if (g.inCheck()) m.push([g.findPiece({ type: 'k', color: g.turn() })[0], 'check']);
  return [...m, ...extra].map(([sq, c]) => `<i class="${c}" style="transform:${pos(sq)}"></i>`).join('');
}

// the current move's grade on its square while reviewing (chess.html, #tags), redrawn only when it changes
let tagged = '';
function drawTag() {
  const g = reviewing() && !edit && cur.score?.grade, key = g ? `${cur.id} ${g} ${flipped}` : '';
  if (key === tagged) return;
  tagged = key;
  el.tags.innerHTML = g ? `<div style="transform:${pos(cur.uci.slice(2, 4))}">${badge(g)}</div>` : '';
}

function drawSquares() {
  drawTag();
  if (edit) return el.squares.replaceChildren();
  // each premove's squares once, a square two premoves share would show darker
  const extra = [...new Set(pres.flatMap(p => [p.from, p.to]))].map(sq => [sq, 'pre']);
  if (sel) extra.push([sel, 'sel'], ...[...dests].map(([sq, cap]) => [sq, cap ? 'dest cap' : 'dest']));
  if (drag?.over && dests.has(drag.over)) extra.push([drag.over, 'hover']);
  el.squares.innerHTML = marks(cur.uci, game, extra);
}

function drawShapes() {
  const list = [...cur.shapes];
  if (draw) list.push(draw);
  // lichess's engine arrows: the best line's, under it the other lines' that give away less than a fifth of the win
  // chance, thinner the more they give away (a RANKED engine's can score above its best, that gives away nothing).
  // drawn worst first so the best ends on top
  if (!blind()) for (const [i, l] of [...pvs.entries()].reverse()) {
    const shift = Math.max(0, (game.turn() === 'w' ? 1 : -1) * (chance(pvs[0]) - chance(l)) / 2);
    if (i && shift >= .2) continue;
    list.push({ from: l.pv[0].slice(0, 2), to: l.pv[0].slice(2, 4), ...i ? { color: 'k', w: (12 - shift * 50) / 64, o: .35 } : { color: 'b', w: .23, o: .45 } });
  }
  el.shapes.lastChild.innerHTML = list.map(s => {
    const [x1, y1] = xy(s.from).map(v => v + .5), [x2, y2] = xy(s.to).map(v => v + .5), c = BRUSH[s.color];
    if (s.from === s.to) return `<circle cx="${x1}" cy="${y1}" r=".46" fill="none" stroke="${c}" stroke-width=".0625" opacity=".8"/>`;
    // pulled back by one line width so the head's tip lands on the centre
    const w = s.w ?? .16, k = 1 - w / Math.hypot(x2 - x1, y2 - y1);
    return `<line x1="${x1}" y1="${y1}" x2="${x1 + (x2 - x1) * k}" y2="${y1 + (y2 - y1) * k}" stroke="${c}" stroke-width="${w}"
      stroke-linecap="round" marker-end="url(#h-${s.color})" opacity="${s.o ?? .8}"/>`;
  }).join('');
}

function drawBoard(fresh) { syncPieces(fresh); drawSquares(); drawShapes(); }

function orient() {
  // the right column and bottom row start dark on even i, so odd i sits on a light square
  el.coords.innerHTML = Array.from({ length: 8 }, (_, i) => {
    const lt = i % 2 ? ' lt' : '';
    return `<span class="rank${lt}" style="top:${i * 12.5}%">${at(7, i)[1]}</span><span class="file${lt}" style="left:${i * 12.5}%">${at(i, 7)[0]}</span>`;
  }).join('');
  el.gauge.classList.toggle('flip', flipped);
}

function drawSide() {
  el.side.textContent = side === 'b' ? 'black' : 'white';
  el.sideKing.style.backgroundImage = img(side + 'k');
}

// a piece picked up: its legal moves, or premoving (on the engine's turn) every square it could reach on an empty board
// from where your premoves so far leave it, since the engine's moves may still open or close any of them
let premoving = false;
function select(sq, early = false) {
  sel = sq;
  premoving = !!sq && early;
  dests = !sq ? new Map() : premoving ? reach(sq, planned()) : new Map(game.moves({ square: sq, verbose: true }).map(m => [m.to, !!m.captured]));
  drawSquares();
}

// the board as your premoves leave it, like chess.com shows it: each played in turn from the real position with the
// engine's replies left out. a king's two-square move takes its rook along, a pawn reaching the last rank queens
function planned() {
  const f = game.fen().split(' ');
  f[1] = side;
  f[3] = '-';
  const g = new Chess(f.join(' '), { skipValidation: true });
  for (const p of pres) {
    const piece = g.get(p.from);
    if (!piece) break;
    g.remove(p.from);
    if (piece.type === 'k' && Math.abs(FILES.indexOf(p.to[0]) - FILES.indexOf(p.from[0])) === 2) {
      const r = p.from[1], rook = g.get((p.to[0] === 'g' ? 'h' : 'a') + r);
      if (rook?.type === 'r') { g.remove((p.to[0] === 'g' ? 'h' : 'a') + r); g.put(rook, (p.to[0] === 'g' ? 'f' : 'd') + r); }
    }
    g.put(piece.type === 'p' && /[18]/.test(p.to[1]) ? { type: 'q', color: piece.color } : piece, p.to);
  }
  return g;
}

// where the piece on sq in g could go on an empty board, castling and pawn captures included, like lichess's premoves
const JUMPS = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];
function reach(sq, g) {
  const p = g.get(sq), f = FILES.indexOf(sq[0]), r = +sq[1], out = new Map();
  const add = (x, y) => x >= 0 && x < 8 && y >= 1 && y <= 8 && out.set(FILES[x] + y, false);
  const rays = dirs => { for (const [dx, dy] of dirs) for (let i = 1; i < 8; i++) add(f + dx * i, r + dy * i); };
  if (p.type === 'n') for (const [dx, dy] of JUMPS) add(f + dx, r + dy);
  if ('bq'.includes(p.type)) rays(RAYS.b);
  if ('rq'.includes(p.type)) rays(RAYS.r);
  if (p.type === 'k') {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) add(f + dx, r + dy);
    if (sq === (p.color === 'w' ? 'e1' : 'e8')) { add(f + 2, r); add(f - 2, r); }
  }
  if (p.type === 'p') {
    const d = p.color === 'w' ? 1 : -1;
    add(f, r + d);
    if (r === (p.color === 'w' ? 2 : 7)) add(f, r + 2 * d);
    add(f - 1, r + d);
    add(f + 1, r + d);
  }
  return out;
}

// a move made on the board, a pawn reaching the last rank asks for the piece first. on the engine's turn it's a
// premove instead, queued after any others. the board redraws as the premoves leave it (planned), which also puts a
// dragged piece where it belongs
function tryMove(from, to) {
  const early = premoving;
  select(null);
  if (early) { pres.push({ from, to }); play('premove'); return drawBoard(); }
  if (game.moves({ square: from, verbose: true }).some(m => m.to === to && m.promotion)) promote(from, to);
  else goto(child(cur, from + to), true);
}

// q n r b in a column from the promotion square inward like lichess, a click anywhere else cancels
function promote(from, to) {
  const [x, y] = xy(to);
  el.promo.innerHTML = [...'qnrb'].map((p, i) => `<div class="piece" data-p="${p}"
    style="background-image:${img(game.turn() + p)};transform:translate(${x * 100}%,${(y ? y - i : i) * 100}%)"></div>`).join('');
  el.promo.hidden = false;
  el.promo.onpointerdown = e => {
    e.stopPropagation();
    el.promo.hidden = true;
    const p = e.target.dataset.p;
    p ? goto(child(cur, from + to + p), true) : drawBoard();
  };
}

// side lines as text: n, then its main continuation. alternatives to a move go in brackets right after it, the ones
// to n itself only when n is its parent's first child, otherwise whoever printed n prints them
function line(n, fmt) {
  let s = '', label = true;
  for (; n; n = n.children[0]) {
    s += fmt(n, label || n.parent.ply % 2 === 0) + ' ';
    const alts = n === n.parent.children[0] ? n.parent.children.slice(1) : [];
    for (const a of alts) s += `(${line(a, fmt)}) `;
    label = alts.length > 0;
  }
  return s.trim();
}

const badge = g => `<em class="g ${g}" title="${GRADES[g][1]}">${GRADES[g][0]}</em>`;
const mark = n => n.score?.grade ? badge(n.score.grade) : '';
const mvHtml = (n, label) =>
  `<span class="mv${n === cur ? ' cur' : ''}" data-id="${n.id}">${label ? num(n.parent.ply) + ' ' : ''}${n.san}${mark(n)}</span>`;

// the main line as a two column table like lichess, side lines break it with a block of text
function drawMoves() {
  let h = '', gap = true;
  for (let n = root.children[0]; n; n = n.children[0]) {
    const p = n.parent.ply, white = p % 2 === 0, alts = n.parent.children.slice(1);
    if (white || gap) h += `<b>${Math.floor(p / 2) + 1}</b>` + (white ? '' : '<i>…</i>');
    h += mvHtml(n, false);
    if (alts.length) h += (white ? '<i>…</i>' : '') + `<div class="vars">${alts.map(a => `<div>${line(a, mvHtml)}</div>`).join('')}</div>`;
    gap = alts.length > 0;
  }
  el.moves.innerHTML = h;
  const c = el.moves.querySelector('.cur');
  el.moves.scrollTop = c ? c.offsetTop - el.moves.clientHeight / 2 : 0;
}

function pgn() {
  const head = root.fen === START ? '' : `[SetUp "1"]\n[FEN "${root.fen}"]\n\n`;
  const body = root.children[0] ? line(root.children[0], (n, label) => (label ? num(n.parent.ply, '...') + ' ' : '') + n.san) + ' ' : '';
  return head + body + '*';
}

const winning = cp => 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;  // lichess's winning chances, -1..1
// an engine line for white: its win chance, a value to sort by (a quicker mate is better) and its score as text
const chance = l => l.mate != null ? Math.sign(l.mate) : winning(l.cp);
const worth = l => l.mate != null ? Math.sign(l.mate) * 1e5 - l.mate : l.cp;
const fmt = l => {
  if (l.mate != null) return '#' + l.mate;
  const e = Math.round(l.cp / 10) / 10;
  return (e > 0 ? '+' : '') + e.toFixed(1);
};

function drawEval() {
  // a fight lost on time ends where it was lost
  const out = clock?.flag && mode === 'fight' && !cur.children.length && clock.flag;
  const end = game.isCheckmate() ? 'checkmate' : game.isStalemate() ? 'stalemate'
    : game.isInsufficientMaterial() ? 'insufficient material' : threefold(cur) ? 'threefold repetition' : game.isDraw() ? 'fifty moves' : out ? `${SIDE[out]} ran out of time` : '';
  // your move in a fight without hints: nothing runs, the last eval stays up
  const quiet = !end && blind() && game.turn() === side, best = pvs[0];
  // verity's first fight move waits on its model, the size is the model's 3.4 MB and the engine's 1.8 MB wasm
  const loading = engineMoves() && hunting() && !hunter?.warm, on = el.on.checked || engineMoves();
  const big = on && !loaded.has(`/chess/engines/${el.engine.value}/`) && BIG[el.engine.value];
  let white = null, score = '', info = quiet ? 'your move' : loading ? 'loading its model, ~5 MB the first time'
    : big || (on ? 'thinking' : 'engine off');
  if (end) {
    white = end === 'checkmate' ? +(game.turn() === 'b') : out ? +(out === 'b') : .5;  // white's share of the gauge
    score = ['0-1', '½-½', '1-0'][white * 2];
    info = end;
  } else if (best) {
    white = (1 + chance(best)) / 2;
    score = fmt(best);
    info = (best.book ? 'book · ' : '') + `depth ${best.depth}` + (best.sel ? '/' + best.sel : '') + (best.nps ? ` · ${Math.round(best.nps / 1000).toLocaleString()} kn/s` : '');
  }
  if (!quiet) el.score.textContent = score;
  el.info.textContent = info;
  if (white !== null) el.gaugeW.style.height = white * 100 + '%';
  // a row per line, empty ones hold the space while the engine starts. the moves in san, each clickable
  el.pv.innerHTML = Array.from({ length: end ? 0 : want() }, (_, l) => {
    const g = new Chess(cur.fen), p = !blind() && pvs[l];
    return '<div>' + (p ? `<b>${fmt(p)}</b>` + p.pv.map((u, i) => {
      const ply = cur.ply + i, m = g.move(uciMove(u));
      return `<span data-l="${l}" data-i="${i}" data-fen="${g.fen()}">${!i || ply % 2 === 0 ? num(ply) + ' ' : ''}${m.san}</span>`;
    }).join('') : '') + '</div>';
  }).join('');
  el.pvMore.hidden = !el.pv.classList.contains('open') && [...el.pv.children].every(d => d.scrollWidth <= d.clientWidth);
  preview();
}

// hovering an engine line shows the position after the move under the pointer on a small board, like lichess. the
// pointer is kept so a pv update under a still mouse picks the right move again, and pieces slide between moves
let hoverAt = null, shown = null;
function preview() {
  const s = hoverAt ? document.elementFromPoint(...hoverAt)?.closest('#pv span') ?? null : null;
  if (s === shown) return;
  el.preview.classList.toggle('show', !!s);
  if (s) {
    const g = new Chess(s.dataset.fen), r = s.getBoundingClientRect(), t = el.tools.getBoundingClientRect();
    const w = el.preview.offsetWidth;
    el.preview.style.left = Math.min(Math.max(r.left + r.width / 2 - w / 2 - t.left, 8), t.width - w - 8) + 'px';
    el.preview.style.top = el.pvRow.getBoundingClientRect().bottom - t.top + 6 + 'px';
    syncPieces(!shown, el.pvPieces, g);
    el.pvSquares.innerHTML = marks(pvs[s.dataset.l].pv[s.dataset.i], g);
  }
  shown = s;
}

// engine folder -> its compiled chess.wasm, and the folders whose compile is done. the panel redraws once one is, so a
// slow first download's note (BIG) goes
const wasm = {}, loaded = new Set();
const compiled = dir => wasm[dir] ??= WebAssembly.compileStreaming(download(dir))
  .then(m => { loaded.add(dir); drawEval(); return m; });

// each engine's build, its folder's name -> a hash of its chess.wasm (config/site.js, on the engine picker)
const BUILD = Object.fromEntries(el.engine.dataset.wasm.split(' ').map(p => p.split(':')));
// an engine's wasm comes from the page's own cache storage when it holds this build, else from the server with a copy
// going in and any other build of that engine coming out. the browser's http cache won't keep one file that big (over
// 20 to 30 MB), so cynical's 43 MB came down again on every pick, and the small ones cost a round trip each visit to
// check. no cache storage (some private windows) or no room in it means the plain download, as before
async function download(dir) {
  const url = new URL(`${dir}chess.wasm?v=${BUILD[dir.split('/')[3]] ?? ''}`, location).href, path = new URL(url).pathname;
  let cache = null;
  try { cache = await caches.open('engines'); } catch {}
  const hit = await cache?.match(url).catch(() => null);
  if (hit) return hit;
  const res = await fetch(url);
  // only a whole wasm gets in: put waits for the body, so a dropped download leaves nothing
  if (cache && res.ok && res.headers.get('content-type') === 'application/wasm') cache.put(url, res.clone())
    .then(() => cache.keys()).then(keys => keys.forEach(k => k.url !== url && new URL(k.url).pathname === path && cache.delete(k)))
    .catch(() => {});
  return res;
}
// what the panel says while an engine too big to come in at once downloads: cynical's wasm carries its human nets
const nets = mb => `loading its human nets, ~${mb} MB the first time`;
const BIG = { cynical: nets(45), 'cynical-extreme': nets(75), alien: nets(85) };

// the options a visitor changed on an engine, name -> value. the rest stay at the engine's own defaults
const tuned = e => { try { return JSON.parse(localStorage['chess.opts.' + e] || '{}') || {}; } catch { return {}; } };
const retune = (e, t) => { try { localStorage['chess.opts.' + e] = JSON.stringify(t); } catch {} };

// the engines whose wasm needs its own glue (built with other imports), it sits next to their chess.wasm
const GLUE = ['suimate'];

// the engines whose lines stay in the order they give them. alien likes a move more the likelier Witty_Alien is to play
// it (until about move 16) but leaves that out of the score it prints, so sorted by score its own move could come last
const RANKED = ['alien'];
// what a review sets on an engine over its changed options. the grades compare scores, so there alien looks for the move
// that scores best (0 turns its bonus off), or a worse move it likes could get graded great
const FAIR = { alien: { AlienW: 0 } };

// a worker running an engine, a folder under engines/ holding its chess.wasm (the worker and its glue are shared).
// the wasm is compiled once and handed over, a failed compile is dropped so the next worker tries again. every worker
// gets the changed options first, so analysis, fights and reviews all play with them
function spawn(engine = el.engine.value, set = tuned(engine)) {
  const dir = `/chess/engines/${engine}/`;
  const w = new Worker('/chess/engines/engine.worker.js' + V + (GLUE.includes(engine) ? `#${engine}/` : ''));
  compiled(dir).then(m => w.postMessage(m), () => { delete wasm[dir]; w.onerror(); });
  for (const [k, v] of Object.entries(set)) w.postMessage(`setoption name ${k} value ${v}`);
  return w;
}

// a fight against verity goes through engines/verity/verityb.worker.js (VerityB) instead: the same engine, but at each
// move its top 12 within 5 pawns of the best get a bonus from boosted trees (vbmodel.bin), a guess from the board at
// how many moves sooner each one mates a ~1400, and the best total is played. no human model runs at play time. its go
// takes no limits (node counted, under a second a move), so the strength picker steps aside. analysis and reviews stay
// on the plain engine. one worker lasts the whole fight: its isready loads the trees while you think and the engine
// keeps its hash, so like keeper (below) it isn't killed on every move. a move can't be cut short either, so the answers
// come back in the order they were asked and one for a position you've since left is dropped. asked holds, per command
// still running, the node of a go or null for the isready
let hunter = null, asked = [];
const hunting = () => mode === 'fight' && el.engine.value === 'verity';

function hunt() {
  if (hunter) return;
  const dir = '/chess/engines/verity/', w = hunter = new Worker(dir + 'verityb.worker.js' + V);
  // the page's compiled wasm goes first, before any command, or the worker fetches its own (as it does if that failed)
  const up = compiled(dir).then(m => w.postMessage(m), () => { delete wasm[dir]; });
  w.send = c => up.then(() => w.postMessage(c));
  for (const [k, v] of Object.entries(tuned('verity'))) w.send(`setoption name ${k} value ${v}`);
  asked.push(null);
  w.send('isready');
  w.onmessage = e => {
    if (w !== hunter) return;
    const l = e.data, n = asked[0], best = BEST.exec(l), failed = l.startsWith('info string error');
    if (!best && !failed && l !== 'readyok') {
      const info = n && parse(l, n);
      if (info && n === cur) { pvs = [info]; drawEval(); drawShapes(); }
      return;
    }
    asked.shift();
    if (failed) return fail(l);
    w.warm = true;
    if (best && n === cur && engineMoves() && hunting()) goto(child(n, best[1]), true);
    else if (!best) drawEval();  // loaded, the note goes
  };
  w.onerror = () => fail('');
}

// a failed load (the model's download, most likely) drops the worker, the next move starts a fresh one
function fail(why) {
  if (why) console.warn('verity:', why);
  unhunt();
  el.info.textContent = 'Verity failed to load, try another move';
}
const unhunt = () => { hunter?.terminate(); hunter = null; asked = []; };
const ask = n => { hunt(); if (!asked.includes(n)) { asked.push(n); hunter.send(position(n)); hunter.send('go'); } };

// a fight against an engine in KEEP plays all its moves on one worker (keeper) instead of a fresh one each move, so its
// tables stay. suimate needs them: a selfmate it proved on one move it proves again a move shorter on the next, from an
// empty table it just finds another mate in up to 10 (on the stuck endgame in its readme, mated after 61 of its moves
// instead of 12). ucinewgame empties them when the position isn't the game going on two plies from its last search (a
// new fight or position, a side switch, a takeback). a go can't be stopped, so leaving the position while it thinks
// kills it like the others. analysis on your move still gets its own worker. busy is the node it's thinking on
const KEEP = ['suimate'];
let keeper = null;
const keeps = () => mode === 'fight' && KEEP.includes(el.engine.value);
const unkeep = () => { keeper?.terminate(); keeper = null; };

// an engine's own options come from its reply to uci, so a new build's show up without touching the page. the page
// sets MultiPV itself (the lines picker) and Hash goes with the worker each move anyway, so those two stay out. a
// worker asks once per build of an engine and localStorage keeps the answer, since for the cynicals that's a second
// 200 MB engine on every visit. it asks with nothing set: the reply gives an option's current value as its default. avy: only
// spin options get a control, the engines have no other kind yet
const OPTION = /^option name (.+?) type spin default (-?\d+) min (-?\d+) max (-?\d+)/, OWN = ['Hash', 'MultiPV'];
const optionsOf = {};  // engine folder -> a promise of its options, [{ name, def, min, max }], null if it didn't load
function options(engine) {
  const key = 'chess.optlist.' + engine;
  return optionsOf[engine] ??= new Promise(done => {
    try {
      const kept = JSON.parse(localStorage[key]);
      if (kept.build === BUILD[engine]) return done(kept.list);
    } catch {}
    const w = spawn(engine, {}), list = [];
    w.onmessage = e => {
      const m = OPTION.exec(e.data);
      if (m && !OWN.includes(m[1])) list.push({ name: m[1], def: +m[2], min: +m[3], max: +m[4] });
      if (e.data === 'uciok') {
        w.terminate();
        done(list);
        try { localStorage[key] = JSON.stringify({ build: BUILD[engine], list }); } catch {}
      }
    };
    w.onerror = () => { delete optionsOf[engine]; w.terminate(); done(null); };
    w.postMessage('uci');
  });
}

const clamp = (o, v) => Math.min(o.max, Math.max(o.min, Math.round(v)));
// the settings panel for the chosen engine, its button only shows when the engine has options. a saved value the
// engine doesn't take any more is dropped and the rest are clamped to its range, in case a new build changed them. an
// engine that didn't load says nothing about its options, so its saved ones stay for the next try
async function drawOpts() {
  const e = el.engine.value, list = await options(e);
  if (e !== el.engine.value) return;
  el.optBtn.hidden = !list?.length;
  if (!list?.length) return el.optBtn.ariaExpanded = false;
  const t = tuned(e), keep = {};
  for (const o of list) if (Number.isFinite(t[o.name]) && clamp(o, t[o.name]) !== o.def) keep[o.name] = clamp(o, t[o.name]);
  retune(e, keep);
  el.optName.textContent = el.engine.selectedOptions[0].text;
  el.optList.innerHTML = list.map(o => `<label title="default ${o.def}, ${o.min} to ${o.max}"${o.name in keep ? ' class="changed"' : ''}>${o.name}
    <input type="number" name="${o.name}" min="${o.min}" max="${o.max}" data-def="${o.def}" value="${keep[o.name] ?? o.def}"></label>`).join('');
  el.optReset.disabled = !Object.keys(keep).length;
}

const position = n => `position fen ${root.fen} moves ${path(n).join(' ')}`;
// an engine info line at node n in white's view: depth, seldepth (0 without), which line (1 without multipv), cp or
// mate, nps and the moves
const parse = (line, n) => {
  const m = INFO.exec(line);
  return m && { depth: +m[1], sel: +(m[2] ?? 0), k: +(m[3] ?? 1), [m[4]]: m[5] * (n.ply % 2 ? -1 : 1), nps: +m[6],
    pv: m[7].split(' ').filter(Boolean) };
};

// an engine's opening book, engines/<engine>/book.tsv. cynical's is C:\cynbook's version 2: every position of the first
// 8 plies from the start where it moves and a ~1400's game gets to at least 1 in 5,000 times (or by one of stockfish's
// top 2 replies), searched to depth 20 for 3 lines given the game's moves so far, as the page gives them (its opponent
// model reads them). a line per position: "<uci moves from the start>", then a tab and "<depth> <cp|mate> <score> <pv>"
// for each of its lines, best first, scores for the side to move. on a game from the start, a fight plays line 1's move
// at once instead of a search, at any strength, and analysis shows the lines instead of searching (up to 3 lines picked).
// fetched the first time it's needed, empty if that fails. engine -> a Map of moves -> lines once in, a promise till then.
// cynical extreme and alien have none: the book is plain cynical's moves, so they'd play those instead of their own for
// 8 plies, and the opening is all alien changes
const BOOKS = ['cynical'], shelf = {};
const opening = e => shelf[e] ??= fetch(`/chess/engines/${e}/book.tsv` + V).then(r => r.ok ? r.text() : '').catch(() => '')
  .then(t => shelf[e] = new Map(t.split(/\r?\n/).filter(Boolean).map(l => { const [k, ...ls] = l.split('\t'); return [k, ls]; })));
// the book's lines at n as parse gives them, best first, undefined when n is out of the book, a promise while it comes in
function booked(n) {
  if (!BOOKS.includes(el.engine.value) || root.fen !== START) return;
  const b = opening(el.engine.value);
  if (b instanceof Promise) return b;
  return b.get(path(n).join(' '))?.map((l, i) => {
    const [d, unit, s, ...pv] = l.split(' ');
    return { depth: +d, sel: 0, k: i + 1, [unit]: s * (n.ply % 2 ? -1 : 1), nps: 0, pv, book: true };
  });
}

// avy: the wasm build can't take a stop mid search, so a new position kills the worker and starts a fresh one and the
// hash goes with it (keeper aside). a pthreads build with stop would keep one worker. the wait lets arrow keys skim
// through moves without spinning one up for each
function analyse() {
  clearTimeout(timer);
  worker?.terminate();
  worker = null;
  pvs = [];
  el.deeper.hidden = true;
  if (hunting()) hunt(); else unhunt();
  // one still thinking on this position goes on (a picker changed meanwhile)
  if (!keeps() || keeper?.busy && (keeper.busy !== cur || !engineMoves())) unkeep();
  drawEval();
  drawShapes();
  const plays = engineMoves();
  if (edit || gameOver(cur) || !plays && (!el.on.checked || blind() && game.turn() === side)) return;
  timer = setTimeout(function start(tries = 0) {
    if (plays && hunting()) return ask(cur);
    const n = cur, keep = plays && keeps(), engine = el.engine.value, lines = want(), b = booked(n);
    // the book's lines once the book is in, if the position is still up. they show like a search's, and the engine
    // starts loading meanwhile, so it's there when the game leaves the book
    if (b instanceof Promise) return void b.then(() => n === cur && el.engine.value === engine && analyse());
    if (b?.length >= lines) {
      const dir = `/chess/engines/${engine}/`;
      compiled(dir).catch(() => delete wasm[dir]);
      pvs = b.slice(0, lines);
      drawEval();
      drawShapes();
      if (plays) goto(child(n, b[0].pv[0]), true);
      return;
    }
    if (keep && keeper?.busy === n) return;
    const w = keep ? keeper ??= spawn() : worker = spawn(), side = n.ply % 2 ? -1 : 1;
    const mine = () => keep ? w === keeper && w.busy === n : w === worker;
    const drop = () => { if (keep) keeper = null; else worker = null; w.terminate(); };
    let got = [];
    w.onmessage = e => {
      if (!mine()) return;
      // it searches the start position instead, so its lines wouldn't fit this one
      if (e.data.startsWith('info string invalid fen')) { drop(); el.info.textContent = 'the engine refused this position'; return; }
      // a bestmove in analysis means its 30s ran out, the + then lets it search on (el.deeper)
      const info = parse(e.data, n), best = BEST.exec(e.data);
      if (best) { w.busy = null; return plays ? goto(child(n, best[1]), true) : (el.deeper.hidden = false); }
      if (!info || !el.on.checked) return;
      // the lines of a depth come one by one from line 1 and show once they're all in, so depths don't mix. they're in
      // search order, a later one can score a little higher, so they get sorted (RANKED aside)
      if (info.k === 1) got = [];
      got[info.k - 1] = info;
      if (info.k < lines) return;
      pvs = RANKED.includes(engine) ? got : got.sort((a, b) => side * (worth(b) - worth(a)));
      drawEval();
      drawShapes();
    };
    // a failed load (a dropped download of the wasm, cynical's 53 MB on a phone, or too little memory) starts again on
    // the same position, twice, a little later each time. leaving the position clears the timer and the retry with it
    w.onerror = () => {
      if (!mine()) return;
      drop();
      if (tries < 2) timer = setTimeout(start, 2000 * (tries + 1), tries + 1);
      el.info.textContent = tries < 2 ? 'engine failed to load, trying again' : 'engine failed to load, try another move';
    };
    if (keep) {
      if (w.last && w.last !== n.parent?.parent) w.postMessage('ucinewgame');
      w.last = w.busy = n;
    }
    w.postMessage(`setoption name MultiPV value ${lines}`);
    w.postMessage(position(n));
    // a fight move searches as the strength picker says (its values are go args) and within its clock, analysis is
    // capped so an idle tab doesn't spin the fan forever
    w.postMessage(`go ${plays ? limits() : 'movetime 30000'}`);
  }, 150);
}

// the + after analysis stopped: the same worker searches the position again with no limit, its hash gets it back to
// the depth it had in a moment. it runs until you leave the position, the next one is capped again
el.deeper.onclick = () => { el.deeper.hidden = true; worker?.postMessage('go infinite'); };

const reviewing = () => el.reviewBtn.ariaPressed === 'true';
const depth = () => DEPTH[el.engine.value] ?? 12;
const lead = fen => [...fen.split(' ')[0]].reduce((s, c) => s + (VALUE[c.toLowerCase()] ?? 0) * (c < 'a' ? 1 : -1), 0);  // white's material lead
const accuracy = loss => Math.min(100, Math.max(0, 103.1668 * Math.exp(-0.04354 * loss * 50) - 3.1669));  // lichess's, per move

// review: a worker scores the main line position by position. a search to a fixed depth ends by itself, so unlike live
// analysis the worker lives through the whole game and keeps its hash. the next position is always the first unscored
// one, so moves added meanwhile get picked up. a score is white's win chance (-1..1), the engine's cp or mate in white's
// view (null when it gave none), the best move and the line. scored positions then get a second pass (pick):
// doubt: a move that looks bad gets a deeper look before it's called that (sure), one in twenty was fine after all
// alt: the ones whose next move could be great (wantsAlt) are searched for two lines, alt is their win chances (null when
//   it wasn't needed or there's one legal move). not in the first search, two lines split it
// refute: a brilliant move's sacrifice is taken to find the answer that makes it work (its line, [] if there's none)
// threat: the position as if the side to move passed, what the move that led there threatens, a score like the others
//   (null in check, where nobody can pass), and next: the same after the best move where another one was played. both
//   shallower, a threat worth telling shows up early
// each of these starts on an empty hash, or the marks would hang on what was searched before it. that also lets a second
// worker do them while the first still scores, a third off the wait. only gojo gets one (it's the default, and small, the
// cynicals would load 53 MB twice), on a machine with cores to spare. it starts once the opening book is in
function review() {
  if (reviewer) return;
  if (!book) return void loadBook().then(() => reviewing() && review());
  const e = el.engine.value, d = depth(), two = e === 'gojo' && navigator.hardwareConcurrency > 3 && walk(root).filter(n => !n.score).length > 8;
  // the workers, each with the job it's on: the position n, the kind and the lines so far
  const hands = Array.from({ length: two ? 2 : 1 }, () => ({ w: spawn(e, { ...tuned(e), ...FAIR[e] }), n: null, kind: '', lines: [], multi: 1 }));
  const run = reviewer = { terminate: () => hands.forEach(h => h.w.terminate()) };
  // the next job for a worker, only the first one scores. a second look changes the grades of the two moves after it, so
  // those go in order, and what hangs on a grade or a best move waits until everything up to there is settled
  const pick = h => {
    const line = walk(root), open = (n, kind) => !hands.some(x => x.n === n && x.kind === kind), bad = n => BAD.test(n.score.grade) && !n.score.sure && n.score.pv.length;
    let n = h === hands[0] && line.find(n => !n.score);
    if (n) return [n, 'score'];
    let i = line.findIndex(n => !n.score || bad(n));
    if (i < 0) i = line.length;
    if (line[i]?.score && open(line[i], 'doubt')) return [line[i], 'doubt'];
    const sure = line.slice(0, i);
    return (n = sure.find((n, j) => j + 1 < i && open(n, 'alt') && wantsAlt(n))) ? [n, 'alt']
      : (n = sure.find(n => n.score.grade === 'brilliant' && n.score.refute === undefined && open(n, 'refute'))) ? [n, 'refute']
      : (n = line.find(n => n.score && n.score.threat === undefined && open(n, 'threat'))) ? [n, 'threat']
      : (n = sure.find(n => n.score.next === undefined && n.children[0] && open(n, 'next'))) ? [n, 'next'] : null;
  };
  const next = h => {
    const job = pick(h);
    if (!job) {
      // nothing to do yet, or all done
      if (hands.every(h => !h.n)) { run.terminate(); reviewer = null; drawReview(); }
      return;
    }
    const [n, kind] = job, g = new Chess(n.fen), swap = kind === 'next' && n.score.best && n.children[0].uci !== n.score.best;
    if (kind === 'score' && g.isGameOver()) return scored(n, { win: g.isCheckmate() ? (g.turn() === 'w' ? -1 : 1) : 0, cp: null, mate: null, pv: [], alt: null }), next(h);
    if (swap) g.move(uciMove(n.score.best));
    const pass = (kind === 'threat' || swap) && !g.isGameOver() && flip(g.fen(), other(g.turn()));
    if ((kind === 'threat' || kind === 'next') && !pass) return n.score[kind] = null, next(h);
    Object.assign(h, { n, kind, lines: [] });
    const k = kind === 'alt' ? 2 : 1;
    if (kind !== 'score') h.w.postMessage('ucinewgame');
    if (k !== h.multi) h.w.postMessage(`setoption name MultiPV value ${h.multi = k}`);
    h.w.postMessage(kind === 'refute' ? `position fen ${root.fen} moves ${[...path(n), n.score.sac.uci].join(' ')}` : pass ? `position fen ${pass.fen()}` : position(n));
    h.w.postMessage(`go depth ${pass ? Math.max(5, d - 4) : kind === 'doubt' ? d + 2 : d}`);
  };
  const got = (h, data) => {
    const { n, kind, lines } = h;
    if (run !== reviewer || !n) return;
    // with the sacrifice taken or the move passed it's the other side's turn, with the best move played and then passed
    // it's n's again
    const at = kind === 'refute' || kind === 'threat' ? { ply: n.ply + 1 } : n, info = parse(data, at), best = BEST.exec(data);
    if (info) lines[info.k - 1] = info;
    if (!best) return;
    // the last depth's lines, best first (they come in search order, a later one can score a little higher)
    const side = at.ply % 2 ? -1 : 1, [top, alt] = lines.filter(Boolean).sort((a, b) => side * (worth(b) - worth(a)));
    const seen = top && { win: chance(top), cp: top.cp ?? null, mate: top.mate ?? null, pv: top.pv };
    if (kind === 'doubt') {
      const { threat } = n.score;
      if (seen) scored(n, { ...seen, best: best[1], sure: true, ...threat !== undefined && { threat } }); else n.score.sure = true;
      // the next two moves' grades go by this score too
      for (let c = n.children[0], i = 0; c?.score && i < 2; c = c.children[0], i++) {
        const { grade, sac, loss, book, note, ...s } = c.score;
        scored(c, s);
      }
    } else if (kind === 'alt') {
      n.score.alt = top && alt ? { top: chance(top), next: chance(alt) } : null;
      upgrade(n.children[0]);
    } else if (kind === 'refute') {
      n.score.refute = top?.pv ?? [];
      delete n.score.note;
      drawReview();
    } else if (kind === 'threat' || kind === 'next') {
      n.score[kind] = seen ?? null;
      // it's in this move's note (what it threatens) and the next one's (what that does about it)
      for (const x of [n, n.children[0]]) if (x?.score) { delete x.score.note; if (x === cur) drawReview(); }
    } else scored(n, { ...seen ?? { win: n.parent?.score.win ?? 0, cp: null, mate: null, pv: [] }, best: best[1] });
    // this may have given the other one something to do as well
    h.n = null;
    for (const x of hands) if (run === reviewer && !x.n) next(x);
  };
  for (const h of hands) {
    h.w.onmessage = e => got(h, e.data);
    h.w.onerror = () => { if (run === reviewer) stopReview(); el.stats.textContent = 'engine failed to load, press review again'; };
  }
  hands.forEach(h => run === reviewer && next(h));
}

// a scored position needs its two lines when the main line goes on with the engine's move, played from a level or
// better game and not obvious (grade). decided once, the move after the last one waits until it's played
function wantsAlt(n) {
  const c = n.children[0];
  if (n.score.alt !== undefined || !c) return false;
  if (c.uci === n.score.best && (n.ply % 2 ? -1 : 1) * n.score.win >= -.15 && !obvious(c)) return true;
  n.score.alt = null;
  return false;
}

// a move graded nothing that turns out great once its position's two lines are in
function upgrade(n) {
  if (!n?.score || n.score.grade || n.score.book || !great(n)) return;
  n.score.grade = 'great';
  delete n.score.note;
  remark(n);
  drawReview();
}

// a move's badge in the move list, put there or changed
function remark(n) {
  const mv = el.moves.querySelector(`[data-id="${n.id}"]`);
  mv?.querySelector('em.g')?.remove();
  mv?.insertAdjacentHTML('beforeend', mark(n));
}

function scored(n, s) {
  n.score = s;
  if (n.parent) grade(n);
  remark(n);
  drawReview();
}

// the opening book: the named positions of lichess's chess-openings (CC0, github.com/lichess-org/chess-openings), as
// "<the first four fen fields>\t<eco> <name>" in openings.tsv. fetched when a review first starts, empty if that fails
let book = null, booking = null;
const loadBook = () => booking ??= fetch('/chess/openings.tsv' + V).then(r => r.ok ? r.text() : '').catch(() => '')
  .then(t => { book = new Map(t.split('\n').filter(Boolean).map(l => l.split('\t'))); });
const named = n => book.get(n.fen.split(' ', 4).join(' '));
// a book move's opening, '' if it isn't one: it follows book moves from the start position and lands on a named
// position, or on one between two (a named one comes within the next 6 plies of the main line), which keeps the last name
function bookOf(n) {
  const prev = n.parent.parent ? n.parent.score.book : n.parent.fen === START ? '' : null;
  if (prev == null || n.parent.parent && !prev) return '';
  if (named(n)) return named(n);
  const ahead = walk(n).slice(1, 7).find(named);
  return ahead ? prev || named(ahead) : '';
}

const stopReview = () => { reviewer?.terminate(); reviewer = null; };
// scores belong to one engine and one tree
function resetReview() {
  stopReview();
  for (const n of nodes ?? []) delete n.score;
}

// lichess's grades on the win chance the mover gave away. the engine's own move gave nothing away, whatever the next
// search makes of it (a drop there is the engine seeing further, and there's no better move to show).
// brilliant is our take on chess.com's: a sacrifice (sacrifice) that is the engine's move or close to it, by a mover who
// isn't worse after it and wasn't already a rook up (no sacrifice needed then). close is within .04 of the win chance,
// and in a won position, where the win chance hardly moves, also keeping three quarters of the score. a mate the mover
// had has to be kept, so only the engine's move counts.
// book moves get no grade, like chess.com, and stay out of the accuracy.
// missed win, chess.com's miss: the other side's last move was a mistake or blunder that left the mover clearly better,
// and this move gives a mistake's worth or more of it back, but no further than where the game stood before it.
// great comes later, from the second pass (great, upgrade)
function grade(n) {
  const S = n.score, P = n.parent.score, G = n.parent.parent?.score, s = n.parent.ply % 2 ? -1 : 1;
  const before = s * P.win, after = s * S.win, loss = S.loss = n.uci === P.best ? 0 : Math.max(0, before - after);
  if ((S.book = bookOf(n))) return;
  if (loss >= .2 && /mistake|blunder/.test(P.grade) && before >= .3 && G && after >= s * G.win - .15) return S.grade = 'miss';
  if (loss >= .1) return S.grade = loss >= .3 ? 'blunder' : loss >= .2 ? 'mistake' : 'inaccuracy';
  const mating = Math.sign(P.mate ?? 0) === s, cpLoss = P.cp != null && S.cp != null ? s * (P.cp - S.cp) : 0;
  const close = n.uci === P.best || !mating && loss <= .04 && cpLoss <= Math.max(50, Math.abs(P.cp ?? 0) / 4);
  if (close && after > -.2 && s * lead(n.parent.fen) < 5 && (S.sac = sacrifice(n))) S.grade = 'brilliant';
}

// great, chess.com's: the engine's move, when the next best gives up a mistake's worth or more and isn't winning, both
// from the position's two line search, from a game the mover is level in or better. an only move that's plain to see
// doesn't count (obvious)
function great(n) {
  const P = n.parent.score, A = P.alt, s = n.parent.ply % 2 ? -1 : 1;
  return !!A && n.uci === P.best && s * (A.top - A.next) >= .2 && s * A.next <= .5 && s * P.win >= -.15 && !obvious(n);
}

// an only move anyone would find: a way out of check, a mate, taking back on the square the other side just took on,
// a capture that wins material outright (a free pawn too), moving a piece that was hanging out of the way, or quietly
// meeting every threat there was (the other side could win something if the mover passed, and can't after it). a check
// stops every capture for a move, so it isn't meeting threats
function obvious(n) {
  const g = new Chess(n.parent.fen), to = n.uci.slice(2, 4);
  if (g.inCheck()) return true;
  const m = g.move(uciMove(n.uci));
  if (g.isCheckmate()) return true;
  if (n.parent.parent && n.parent.uci.slice(2, 4) === to && new Chess(n.parent.parent.fen).get(to)) return true;
  if (m.captured && took(m) - see(g, to) > 0) return true;
  const pass = flip(n.parent.fen, other(m.color));
  return pass && see(pass, m.from) >= 2 || !!meets(n.parent.fen, g, m);
}

// a sacrifice: after the move the other side can win one of the mover's pieces by taking it (offers), and the mover
// didn't have to allow that. a fork or a trapped piece loses something whatever is played, so it has to give up more
// than the least it could have (forced). it's the piece and the capture that takes it, or null. the engine's own line
// isn't used, a sound sacrifice is usually best declined. the capture is kept as san (by) and uci (for the search of
// what answers it, review)
function sacrifice(n) {
  const g = new Chess(n.parent.fen), [top] = offers(g, g.move(uciMove(n.uci)));
  if (!top || top.net <= forced(n.parent.fen)) return null;
  // a piece that was lost already where it stood and takes something on its way out isn't given up
  const to = n.uci.slice(2, 4), pass = top.sq === to && flip(n.parent.fen, g.turn());
  if (pass && see(pass, n.uci.slice(0, 2)) >= top.net) return null;
  const cap = g.moves({ verbose: true }).filter(m => m.to === top.sq && m.captured).sort((a, b) => cost(a.piece) - cost(b.piece))[0];
  return { ...top, by: cap.san, uci: cap.lan };
}

// the mover's pieces (no king or pawn) that the side to move in g can now win by capturing them, after the mover's move
// m: two points or more and more than m itself took, so trades don't count. the most it nets first
function offers(g, m) {
  const t = took(m), list = [];
  for (const p of g.board().flat()) {
    if (!p || p.color !== m.color || !(VALUE[p.type] > 1) || !g.isAttacked(p.square, g.turn())) continue;
    const gain = see(g, p.square);
    if (gain >= 2 && gain > t) list.push({ piece: p.type, sq: p.square, net: gain - t });
  }
  return list.sort((a, b) => b.net - a.net);
}
// what a move takes, a promotion counted as what it gains
const took = m => (VALUE[m.captured] ?? 0) + (m.promotion ? VALUE[m.promotion] - 1 : 0);

// the least the side to move in fen has to leave up for grabs, over all its moves (0 when one keeps everything)
function forced(fen) {
  const g = new Chess(fen);
  let least = Infinity;
  for (const m of g._moves()) {
    g._makeMove(m);
    least = Math.min(least, offers(g, m)[0]?.net ?? 0);
    g._undoMove();
    if (!least) break;
  }
  return least;
}

// static exchange: what the side to move wins by capturing on sq, both sides taking back with their cheapest piece and
// either free to stop. legal moves only, so a pinned piece can't take and a king can't take a guarded piece. avy:
// chess.js's private move list (_moves, _makeMove, _undoMove), its public moves() makes the san and fens of every move
// and is ~40x slower here
const cost = t => VALUE[t] ?? 99, x88 = sq => (8 - sq[1]) * 16 + FILES.indexOf(sq[0]);
function see(g, sq, at = x88(sq)) {
  const m = g._moves().filter(m => m.to === at && m.captured && (m.promotion ?? 'q') === 'q').sort((a, b) => cost(a.piece) - cost(b.piece))[0];
  if (!m) return 0;
  g._makeMove(m);
  const v = VALUE[m.captured] + (m.promotion ? VALUE.q - 1 : 0) - see(g, sq, at);
  g._undoMove();
  return Math.max(0, v);
}

// a score as text, '' for a finished game
const said = sc => sc.mate != null || sc.cp != null ? fmt(sc) : '';

// a uci line from fen at ply p as san, numbered like the engine lines, up to a move that doesn't fit
function sanLine(fen, p, uci) {
  const g = new Chess(fen), out = [];
  for (const [i, u] of uci.entries()) {
    try { out.push((!i || (p + i) % 2 === 0 ? num(p + i) + ' ' : '') + g.move(uciMove(u)).san); } catch { break; }
  }
  return out;
}

// the material side c gains over a line from fen: its first four moves, then on while they capture, check or answer a
// check, so an exchange or a combination isn't cut in half (one the line itself cuts is played out on its square). pre
// is the exchange going on before it (run), so taking back evens it instead of winning something. net is the points
// since that began, base what they were at fen, got and lost the pieces each side took, k the moves it takes to get
// there: from then on the count never falls short of its end, for whichever side comes out ahead, the points where the
// next move takes back aside. soon is the first gain for c in it that lasts, { k, net, got, lost }, with fresh and
// spent the pieces taken since fen and pushy if c's moves up to there were all captures and checks
function swing(fen, uci, c, pre = []) {
  const g = new Chess(fen), got = [], lost = [], pts = m => took(m) * (m.color === c ? 1 : -1), hard = [], at = [];
  let base = pre.reduce((s, m) => s + pts(m), 0), m, cut = true;
  // c is ahead in it already, so that isn't this line's doing
  if (base > 0) base = 0; else for (const x of pre) if (x.captured) (x.color === c ? got : lost).push(x.captured);
  const G = got.length, T = lost.length, point = net => at.push({ net, open: false, got: got.length, lost: lost.length });
  point(base);
  for (const [i, u] of uci.slice(0, 12).entries()) {
    const evades = g.inCheck();
    let x;
    try { x = g.move(uciMove(u)); } catch { break; }
    if (i >= 4 && !x.captured && !evades && !g.inCheck()) { cut = false; break; }
    if (x.captured && m?.captured && x.to === m.to) at.at(-1).open = true;
    m = x;
    if (m.captured) (m.color === c ? got : lost).push(m.captured);
    if (m.color === c) hard[i] = !!m.captured || g.inCheck();
    point(at.at(-1).net + pts(m));
  }
  const left = cut && m?.captured ? see(g, m.to) : 0;
  if (left) { at.at(-1).open = true; (m.color === c ? lost : got).push(m.piece); point(at.at(-1).net + (m.color === c ? -left : left)); }
  // what it comes to at the very end of the line: a gain that's gone again by then was never one
  let end = at.at(-1).net;
  if (!cut) for (const u of uci.slice(at.length)) {
    try { m = g.move(uciMove(u)); } catch { break; }
    end += pts(m);
  }
  if (!cut && m.captured) end += see(g, m.to) * (m.color === c ? -1 : 1);
  if (Math.abs(at.at(-1).net - base) >= 1 && (end - base) * Math.sign(at.at(-1).net - base) < 1) return { net: base, base, got: got.slice(0, G), lost: lost.slice(0, T), k: 0, soon: null, end };
  const net = at.at(-1).net, s = Math.sign(net - base) || 1, holds = (i, s) => !at[i].open && at.every((p, j) => j < i || p.open || s * p.net >= s * at[i].net);
  const k = at.findIndex((p, i) => s * p.net >= s * net && holds(i, s)), j = at.findIndex((p, i) => i && p.net > base && holds(i, 1));
  return { net, base, got, lost, k, end, soon: j < 0 ? null : { k: j, net: at[j].net, got: got.slice(0, at[j].got), lost: lost.slice(0, at[j].lost),
    fresh: got.slice(G, at[j].got), spent: lost.slice(T, at[j].lost), pushy: hard.slice(0, j).every(h => h !== false) } };
}

// the exchange the move after n is played in: the captures in a row that led there, with the checks among them and
// their answers, oldest first, [] when there's none. more is moves played after n
function run(n, more = []) {
  const l = [...more];
  for (let i = 0; n.parent && i < 16; n = n.parent, i++) l.unshift(new Chess(n.parent.fen).move(uciMove(n.uci)));
  const checks = m => /[+#]/.test(m?.san);
  let i = l.length;
  while (i && (l[i - 1].captured || checks(l[i - 1]) || checks(l[i - 2]))) i--;
  while (i < l.length && !l[i].captured) i++;
  return l.slice(i);
}

// material won in words, from the pieces taken each way: what's left once both sides' takes of the same kind cancel (a
// knight and a bishop count as one kind, a rook for one of them is the exchange), "the queen for a piece". just material
// when that gets long or the points don't add up to it (a promotion)
function amount(net, got = [], lost = []) {
  const kind = t => t === 'b' ? 'n' : t, g = got.map(kind), l = [], sum = x => x.reduce((s, t) => s + VALUE[t], 0);
  if (sum(got) - sum(lost) !== net) return 'material';
  for (const t of lost.map(kind)) {
    const i = g.indexOf(t);
    if (i < 0) l.push(t); else g.splice(i, 1);
  }
  if (g.join() === 'n,n' && l.join() === 'r') return 'two pieces for a rook';
  if (g.includes('r') && l.includes('n')) { g.splice(g.indexOf('r'), 1, 'x'); l.splice(l.indexOf('n'), 1); }
  const names = { q: ['the queen', 'queens'], r: ['a rook', 'rooks'], x: ['the exchange'], n: ['a piece', 'pieces'], p: ['a pawn', 'pawns'] };
  const words = x => Object.keys(names).map(t => [t, x.filter(y => y === t).length]).filter(([, k]) => k)
    .map(([t, k]) => k === 1 ? names[t][0] : `${['two', 'three', 'four'][k - 2] ?? k} ${names[t][1]}`).join(' and ');
  return !g.length || new Set(g).size + new Set(l).size > 3 ? 'material' : words(g) + (l.length ? ` for ${words(l)}` : '');
}

// whether the side to move can take on sq without losing by it, an even trade counts
function takes(g, sq) {
  const at = x88(sq);
  return g._moves().filter(x => x.to === at && x.captured).some(x => {
    g._makeMove(x);
    const v = VALUE[x.captured] - see(g, sq, at);
    g._undoMove();
    return v >= 0;
  });
}
// tactics a move makes, each checked on the board after it (a) against the one before (b). the opposing pieces the
// moved piece hits that are worth more than it or undefended, two or more is a fork, unless it can be taken or traded off
function fork(a, m) {
  const c = m.color, v = cost(m.promotion ?? m.piece);
  const hit = a.board().flat().filter(p => p && p.color !== c && (cost(p.type) > v || VALUE[p.type] > 1)
    && a.attackers(p.square, c).includes(m.to) && (cost(p.type) > v || !a.attackers(p.square, other(c)).length));
  return hit.length > 1 && !takes(a, m.to) ? hit.sort((x, y) => cost(y.type) - cost(x.type)) : null;
}
// another piece of the mover's newly hitting the king, or a queen or rook it can win, the moved one stepped out of its
// way (a queen facing a guarded queen is an offer to trade). castling moves the rook too, so it doesn't count
function discovered(b, a, m) {
  if (/[kq]/.test(m.flags)) return null;
  const c = m.color, big = a.board().flat().filter(p => p && p.color !== c && 'kqr'.includes(p.type)).sort((x, y) => cost(y.type) - cost(x.type));
  for (const p of big) {
    const was = b.attackers(p.square, c), now = a.attackers(p.square, c).filter(s => s !== m.to && !was.includes(s));
    if (now.length && (p.type === 'k' || now.some(s => cost(a.get(s).type) < cost(p.type)) || !a.attackers(p.square, p.color).length))
      return { target: p, by: a.get(now[0]).type, double: a.attackers(p.square, c).includes(m.to) };
  }
  return null;
}
// a bishop, rook or queen move lining up two opposing pieces: a pin when the one behind is worth more (or is the king)
// and would be lost, so it's worth more than the piece pinning it or undefended, a skewer when the front one is the king
// or queen and the one behind a piece that's worth winning, undefended or worth more than the piece skewering it
const RAYS = { b: [[1, 1], [1, -1], [-1, 1], [-1, -1]], r: [[1, 0], [-1, 0], [0, 1], [0, -1]] };
function pin(a, m) {
  const t = m.promotion ?? m.piece, dirs = t === 'q' ? [...RAYS.b, ...RAYS.r] : RAYS[t];
  if (!dirs || see(a, m.to)) return null;
  for (const [df, dr] of dirs) {
    let front = null;
    for (let x = FILES.indexOf(m.to[0]) + df, y = +m.to[1] + dr; x >= 0 && x < 8 && y >= 1 && y <= 8; x += df, y += dr) {
      const sq = FILES[x] + y, p = a.get(sq);
      if (!p) continue;
      if (p.color === m.color) break;
      if (!front) { front = { ...p, square: sq }; continue; }
      const loose = cost(p.type) > cost(t) || !a.attackers(sq, p.color).length;
      if (!'kp'.includes(front.type) && cost(p.type) > cost(front.type) && loose) return { pin: true, front, back: { ...p, square: sq } };
      if ('kq'.includes(front.type) && cost(front.type) > cost(p.type) && VALUE[p.type] >= 3 && loose) return { pin: false, front, back: { ...p, square: sq } };
      break;
    }
  }
  return null;
}
// an opposing piece (a knight or more) the moved piece attacks and can win, whose every move lands where the mover can
// still win it, and that wasn't up for grabs before the move (b, not asked without one): trapped. defending it instead
// isn't looked at
function trapped(b, a, m) {
  const near = a.inCheck() ? [] : a.board().flat().filter(p => p && p.color !== m.color && VALUE[p.type] >= 3 && a.attackers(p.square, m.color).includes(m.to));
  const pass = near.length && flip(a.fen(), m.color);
  return pass && near.find(p => {
    const at = x88(p.square);
    return see(pass, p.square) >= 2 && !(b && see(b, p.square) >= 2) && a._moves().filter(x => x.from === at).every(x => {
      a._makeMove(x);
      const lost = see(a, alg(x.to)) >= 2;
      a._undoMove();
      return lost;
    });
  }) || null;
}

// fen as if the side to move passed and c moved instead (a null move), null when that can't be: the side to move is in
// check, so passing would leave its king to be taken
const alg = i => FILES[i & 7] + (8 - (i >> 4));
function flip(fen, c) {
  const f = fen.split(' ');
  if (f[1] !== c && new Chess(fen).inCheck()) return null;
  f[1] = c;
  f[3] = '-';
  try { return new Chess(f.join(' ')); } catch { return null; }
}
const sanOf = (fen, uci) => new Chess(fen).move(uciMove(uci)).san;
// the threat a quiet move meets: the other side could win something if the mover passed and can't after the move. the
// piece that stood to lose the most, or null
function meets(fen, a, m) {
  const pass = !a.inCheck() && flip(fen, other(m.color));
  if (!pass) return null;
  const mine = h => h.board().flat().filter(p => p && p.color === m.color && p.type !== 'k')
    .map(p => ({ ...p, gain: h.isAttacked(p.square, h.turn()) ? see(h, p.square) : 0 }));
  const was = mine(pass).filter(p => p.gain > 0).sort((x, y) => y.gain - x.gain);
  return was.length && !mine(a).some(p => p.gain > 0) ? was[0] : null;
}

// what side c would do in fen if it could move now, when that's a real threat: a mate, or material its line wins within
// three moves and that the score says it doesn't have already. T is the null move search of fen (review), now its score
// with the other side to move. the move, where its line goes, on the piece it simply takes, null when there's no threat
function menace(fen, T, now, c) {
  const s = c === 'w' ? 1 : -1, F = T?.pv.length && flip(fen, c), g = F && new Chess(F.fen());
  if (!F) return null;
  const m = g.move(uciMove(T.pv[0])), M = { fen: F.fen(), pv: T.pv, uci: T.pv[0], san: m.san, on: null, mate: 0, net: 0 };
  if (Math.sign(T.mate ?? 0) === s) return Math.sign(now.mate ?? 0) === s ? null : { ...M, mate: Math.abs(T.mate) };
  const w = swing(M.fen, T.pv, c).soon;
  if (!w || w.k > (T.pv[3]?.slice(2, 4) === T.pv[2]?.slice(2, 4) ? 4 : 3) || T.cp == null || now.cp == null || s * (T.cp - now.cp) < 100) return null;
  return { ...M, net: w.net, on: m.captured && w.k < 3 && !m.flags.includes('e') ? { type: m.captured, color: other(c), square: m.to } : null };
}
// the tactic in a threat that isn't just a capture, as the fact about its first move
const trick = M => {
  const l = facts(M.fen, M.uci, 0, M.pv).filter(f => f.why);
  return l.find(f => /^(fork|trap|promotes)/.test(f.key)) ?? l[0];
};
// "wins a pawn" as "winning a pawn"
const ing = t => t.replace(/^\w+/, v => (v = v.slice(0, -1)).replace(/e$/, '').replace(/^(win|pin|trap|get)$/, x => x + x.at(-1)) + 'ing');

// how many squares a piece reaches from sq, for lines that open and close
const KNIGHT = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
function room(g, { type, color, square }) {
  let k = 0;
  for (const [df, dr] of type === 'n' ? KNIGHT : type === 'q' ? [...RAYS.b, ...RAYS.r] : RAYS[type] ?? []) {
    for (let x = FILES.indexOf(square[0]) + df, y = +square[1] + dr; x >= 0 && x < 8 && y >= 1 && y <= 8; x += df, y += dr) {
      const p = g.get(FILES[x] + y);
      if (p?.color === color) break;
      k++;
      if (p || type === 'n') break;
    }
  }
  return k;
}
const menOf = (g, c, t) => g.board().flat().filter(p => p && p.color === c && (!t || t.includes(p.type)));
const doubled = (g, c, file) => menOf(g, c, 'p').filter(p => p.square[0] === file).length > 1;
const rights = (g, c) => Object.values(g.getCastlingRights(c)).some(Boolean), queensOn = g => menOf(g, 'w', 'q').length && menOf(g, 'b', 'q').length;
// what side c is ahead by, "a piece", '' when it's level, behind or takes too long to say
function ahead(g, c) {
  const l = c => menOf(g, c).filter(p => p.type !== 'k').map(p => p.type), a = l(c), b = l(other(c)), sum = x => x.reduce((s, t) => s + VALUE[t], 0);
  const t = sum(a) - sum(b) >= 2 ? amount(sum(a) - sum(b), a, b) : '';
  return / for |material|the queen/.test(t) ? '' : t;
}

// what a move does, as phrases after "it", the strongest first. each has a weight, a key (the same thing done by two
// moves has the same one) and why, set on the ones that explain a good or a bad move by themselves: a tactic, material
// or a mate, where an attack, a defence or a trade only says what the move is for. everything is checked on the board
// or by the engine: material and tactics have to pay in its line, attacks and threats, the ones it makes (mine) and the
// ones it was up against (had), have to come out of its threat search (menace). counting captures on the board alone
// got one in ten of those wrong. line is the move and the engine's line after it, p the ply it's played at, pre the
// exchange it's played in (run), also a second line for the same move, from the search before or after it: material is only
// won when it is in both
const the = p => p.type === 'k' ? 'the king' : `the ${NAMES[p.type]} on ${p.square}`, list = l => l.map(the).join(' and ');
function facts(fen, uci, p, line = [uci], pre = [], { mine = null, had = null, also = null } = {}) {
  const b = new Chess(fen), a = new Chess(fen), m = a.move(uciMove(uci)), c = m.color, opp = other(c), check = a.inCheck(), out = [], d = discovered(b, a, m), bare = d?.target.type === 'k';
  const add = (w, key, t, why = false) => out.push({ w, key, t, why });
  if (a.isCheckmate()) return [{ w: 100, key: 'mate', t: 'mates', why: true }];
  const evades = b.inCheck(), tail = check && !bare ? ' with check' : '', men = a.board().flat().filter(Boolean), told = new Set();
  const prev = pre.findLast(x => x.captured && x.color === opp), retaken = !!m.captured && line[1]?.slice(2, 4) === m.to;
  // a piece the mover attacks after the move and didn't before it. asked of the squares, legal moves would call
  // everything new after a check
  const fresh = q => a.attackers(q.square, c).some(s => s === m.to || !b.attackers(q.square, c).includes(s));

  // material: won, taken back or traded. a quiet move only gets the credit for a piece it newly attacks
  let w = swing(fen, line, c, pre);
  const twin = also && w.soon && swing(fen, also, c, pre);
  if (twin && !(twin.soon?.net >= w.soon.net)) w = twin;
  const won = w.soon, then = line[2]?.slice(2, 4), name = m.captured && NAMES[m.captured];
  const last = m.captured && pre.findLast(x => x.color === opp && x.captured && x.to === m.to), back = last && w.base < 0;
  const quick = won?.k <= 2 && m.captured;
  const target = then && a.get(then)?.color === opp && { ...a.get(then), square: then };
  const could = won && !(back && took(m) <= took(last)) && (quick || !back && (won.pushy && (won.k <= 3 || won.net - w.base > 1)
    || (won.k === 3 || won.k === 4 && line[3].slice(2, 4) === then) && target && fresh(target) && (evades || !see(b, then)) && line[1].slice(2, 4) !== then));
  // it could already take there, and takes this first
  const first = (check || m.captured) && !!then && then !== m.to && VALUE[b.get(then)?.type] > 1 && b._moves().some(x => x.to === x88(then));
  const more = quick || !won ? '' : (first && retaken && won.k === 3 ? ' with an in-between move, '
      : ', ') + `${sanLine(fen, p, line.slice(0, won.k > 7 ? 5 : won.k)).join(' ')}${won.k > 7 ? ' …' : ''}`;
  const up = m.captured && m.captured !== 'p' && ahead(b, c), trade = !m.captured ? '' : !retaken && !see(a, m.to) ? `takes the ${name}`
    : (m.piece === m.captured ? `trades ${NAMES[m.piece]}s` : `trades the ${NAMES[m.piece]} for the ${name}`) + (up && m.piece === m.captured
        ? ` while ${up} up` : '');
  if (m.promotion) add(70, 'promotes', `promotes to a ${NAMES[m.promotion]}${tail}${m.captured ? `, taking the ${name}` : ''}`, true);
  else if (could && won.net >= 1) {
    const sum = amount(won.net, won.got, won.lost), one = quick && won.k === 1 && m.captured !== 'p', grab = quick && !retaken && m.captured === 'p' && won.net === 1;
    add(55 + 3 * Math.min(won.net, 9), 'wins' + won.net, (one && (!won.lost.length || sum === `a ${name}`) ? `wins the ${name}${tail}`
      : one ? `takes the ${name}${tail}, winning ${sum}` : `${grab ? 'picks up' : 'wins'} ${sum}${quick ? tail : ''}`), true);
    out[0].more = more;
  } else if (first && prev?.to === then && w.base < 0 && !back) add(46, 'first', `${m.captured ? trade + tail : 'gives check'} before taking back on ${then}`);
  else if (back) add(46, 'back' + m.to, `takes the ${name} back${tail}`);
  else if (m.captured && w.base < 0 && !retaken) add(44, 'back' + m.to, `gets ${amount(took(m), [m.captured])} back${tail}`);
  else if (m.captured) add(26, 'trade' + m.to, trade + tail);
  else if (could && check) { add(44, 'regain', `wins back ${amount(won.net - w.base, won.fresh, won.spent)}`, true); out[0].more = more; }

  // tactics. a fork and a trap have to pay in the line: something falls, for the trap that piece
  const f = fork(a, m), l = pin(a, m), tr = trapped(b, a, m), pays = line.length < 3 || won && won.net - w.base >= 1;
  if (f && pays) { add(58, 'fork' + f.map(q => q.square), `forks ${list(f)}`, true); f.forEach(q => told.add(q.square)); }
  if (d) {
    add(d.target.type === 'k' ? d.double ? 56 : 45 : 52, 'disc' + d.target.square, d.target.type !== 'k' ? `uncovers an attack on ${the(d.target)}${tail}`
      : d.double ? 'gives double check' : `uncovers check from the ${NAMES[d.by]}`, true);
    told.add(d.target.square);
  }
  if (tr && !told.has(tr.square) && (line.length < 3 || w.net - w.base >= 2 && line.slice(2, 7).some((u, i) => i % 2 === 0 && u.slice(2, 4) === tr.square))) {
    add(57, 'trap' + tr.square, `traps ${the(tr)}`, true);
    told.add(tr.square);
  }
  if (l && !told.has(l.front.square)) {
    // a queen or rook that slid along the line had it pinned already
    const q = b.get(l.front.square), old = q?.color === opp && pin(b, { ...m, to: m.from, promotion: undefined });
    if (!(old && old.front.square === l.front.square && old.back.square === l.back.square)) {
      add(l.pin ? 40 : 50, 'pin' + l.front.square, l.pin ? `pins ${the(l.front)} to the ${NAMES[l.back.type]}${tail}`
          : `skewers ${the(l.front)} and ${the(l.back)}`, true);
      told.add(l.front.square);
    }
  }

  // the threat it makes, when it wasn't there before. a piece that's taken back next threatens nothing
  if (mine && !retaken) {
    const q = mine.on, x = !q && !mine.mate && trick(mine);
    if (mine.mate) (!evades || mine.uci.slice(0, 2) === m.to)
        && add(48, 'plot' + mine.uci, `threatens ${mine.mate === 1 ? mine.san : `mate in ${mine.mate}`}`, true);
    else if (q) { if (!told.has(q.square) && (fresh(q) || !evades && see(b, q.square) < mine.net)) add(q.type === 'p' ? 19
        : 29, 'hit' + q.square, `attacks ${the(q)}`); }
    else if (x && !(b._moves().some(y => alg(y.from) + alg(y.to) === mine.uci.slice(0, 4)) && facts(fen, mine.uci, p, mine.pv).some(y => y.key === x.key)))
      add(27, 'plot' + mine.uci, `threatens ${mine.san}${x.key === 'promotes' ? '' : `, ${ing(x.t)}`}`);
  }
  // a piece it newly attacks that the engine then moves away counts too, when the engine had a bigger threat in mind
  const runs = a.get(line[1]?.slice(0, 2)), from = line[1]?.slice(0, 2), pass = !check && !retaken && runs && 'nbrq'.includes(runs.type)
      && !out.some(x => x.key === 'hit' + from) && !told.has(from)
    && fresh({ square: from }) && !(b.isAttacked(from, c) && !evades && see(flip(fen, opp) ?? b, from)) && flip(a.fen(), c);
  if (pass && see(pass, from) >= 1) add(28, 'hit' + from, `attacks ${the({ ...runs, square: from })}`);
  // it steps between a piece it attacks and the one guarding that
  const now = !m.captured && !check && !retaken && flip(a.fen(), c);
  if (now) for (const q of men.filter(q => q.color === opp && 'nbrq'.includes(q.type) && !told.has(q.square) && !out.some(x => x.key === 'hit' + q.square))) {
    const held = a.attackers(q.square, opp), off = b.attackers(q.square, opp).find(d => 'brq'.includes(a.get(d)?.type) && !held.includes(d));
    const gain = off && see(now, q.square);
    if (!(gain >= 1) || see(b, q.square) >= gain) continue;
    add(30, 'cut' + q.square, `cuts ${the({ ...a.get(off), square: off })} off from guarding ${the(q)}`, true);
    told.add(q.square);
    break;
  }
  // the threat it was up against, when that's gone after it and the engine doesn't play it next (or soon, after a check)
  const still = had && !had.mate && line.length > 2 && swing(a.fen(), line.slice(1), opp).soon?.net >= had.net;
  let met = had && !(check ? line.slice(0, 6) : line.slice(0, 2)).includes(had.uci) && parries(b, a, m, had);
  if (met && still && met[1].startsWith('stop')) met = null;
  // taking a piece that's of the kind it saves, or the threatening one itself, says it already
  if (met && !(m.captured && (met[1].startsWith('save') ? m.piece === m.captured : had.uci.slice(0, 2) === m.to))) add(...met);

  // and the plain things, all to be seen on the board
  const count = t => men.filter(q => q.type === t), home = c === 'w' ? '1' : '8', file = q => q.square[0], up1 = c === 'w' ? 1 : -1, queens = count('q');
  const quiet = !m.captured && !check, deep = c === 'w' ? +m.to[1] : 9 - m.to[1];  // deep: the rank it lands on, from the mover's side
  if (evades) add(20, 'evade', m.piece === 'k' ? 'steps out of check' : m.captured ? 'gets out of check' : 'blocks the check');
  if (/[kq]/.test(m.flags)) add(24, 'castle', 'gets the king safe');
  // the king had to move and can't castle anymore
  if (check && rights(a, opp) && queensOn(a) && a.get(line[1]?.slice(0, 2))?.type === 'k'
      && line[1].slice(2, 4) !== m.to) add(21, 'uncastle', `stops ${SIDE[opp]} from castling`);
  const [Q, R] = queens, meet = g => queens.every(q => g.get(q.square)?.type === 'q') && g.attackers(Q.square, R.color).includes(R.square);
  if (queens.length === 2 && Q.color !== R.color && quiet && meet(a) && !meet(b) && !see(a, queens.find(q => q.color === c).square)) {
    const up = ahead(a, c);
    add(25, 'offer', 'offers to trade queens' + (up ? ` while ${up} up` : ''));
  }
  // a pawn that has to take back and doubles its file
  if (retaken && a.get(line[1].slice(0, 2))?.type === 'p' && line[1][0] !== m.to[0]
      && menOf(a, opp, 'p').some(q => file(q) === m.to[0])) add(24, 'double', `doubles ${SIDE[opp]}'s pawns on the ${m.to[0]} file`);
  if ('nb'.includes(m.piece) && !m.captured && deep >= 4 && deep <= 6 && !retaken && !see(a, m.to) && a.attackers(m.to, c).some(q => a.get(q).type === 'p')
    && !count('p').some(q => q.color === opp && Math.abs(FILES.indexOf(file(q)) - FILES.indexOf(m.to[0])) === 1 && (q.square[1] - m.to[1]) * up1 > 0))
    add(23, 'outpost', `puts the ${NAMES[m.piece]} on ${m.to}, where no pawn can chase it`);
  if (p < 30 && !m.captured && ({ n: 'bg', b: 'cf' })[m.piece]?.includes(m.from[0]) && m.from[1] === home && m.to[1] !== home)
    add(15, 'develop' + m.from, `develops the ${NAMES[m.piece]}`);
  if (m.from[1] === home && 'nbq'.includes(m.piece)) for (const [flag, sqs] of [['k', 'fg'], ['q', 'bcd']])
    if (a.getCastlingRights(c)[flag === 'k' ? 'k' : 'q'] && sqs.includes(m.from[0])
        && [...sqs].every(x => !a.get(x + home))) add(14, 'clear', `clears the way to castle${flag === 'q' ? ' queenside' : ''}`);
  const backs = men.find(q => q.color === c && !'kq'.includes(q.type) && q.square !== m.to && a.isAttacked(q.square, opp)
    && a.attackers(q.square, c).includes(m.to) && !b.attackers(q.square, c).includes(m.from));
  if (backs && !met) add(backs.type === 'p' ? 12 : 14, 'backs' + backs.square, `backs up ${the(backs)}`);
  if (m.piece === 'r') {
    const pawns = count('p').filter(q => file(q) === m.to[0]);
    if (deep === 7 && b.get(m.from) && m.from[1] !== m.to[1]) add(17, 'seventh', 'puts the rook on the seventh rank');
    else if (m.from[0] !== m.to[0] && !pawns.some(q => q.color === c)) add(13, 'file' + m.to[0], `takes the ${pawns.length ? 'half-open' : 'open'} ${m.to[0]} file`);
  }
  if (m.piece === 'p') {
    const near = q => Math.abs(FILES.indexOf(file(q)) - FILES.indexOf(m.to[0])) < 2, hits = quiet && count('p').find(q => q.color === opp
        && a.attackers(q.square, c).includes(m.to));
    if (!count('p').some(q => q.color === opp && near(q) && (q.square[1] - m.to[1]) * up1 > 0) && deep >= 5) add(16, 'passed', 'pushes the passed pawn');
    else if (p < 16 && /[de][45]/.test(m.to) && !m.captured) add(14, 'centre', 'takes space in the centre');
    if (hits && !see(a, m.to) && !out.some(x => x.key === 'hit' + hits.square)) add(13, 'break' + hits.square, `challenges ${the(hits)}`);
  }
  if (!check && queensOn(a)) {
    // two or more pieces bearing on the squares around the king, this one new among them
    const k = men.find(q => q.type === 'k' && q.color === opp).square, by = new Set(), was = new Set();
    for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) {
      const sq = (FILES[FILES.indexOf(k[0]) + x] ?? '') + (+k[1] + y);
      if (/^[a-h][1-8]$/.test(sq)) { a.attackers(sq, c).forEach(q => a.get(q).type !== 'p' && by.add(q)); b.attackers(sq, c).forEach(q => was.add(q)); }
    }
    if (!'pk'.includes(m.piece) && by.has(m.to) && !was.has(m.from) && by.size > 2) add(14, 'king', 'joins the attack on the king');
  }
  const line1 = quiet && menOf(a, c, 'b').find(q => q.square !== m.to && b.get(q.square)?.type === q.type && room(a, q) - room(b, { ...q }) >= 3);
  if (line1) add(12, 'opens' + line1.square, `opens the way for ${the(line1)}`);
  // small things for the moves nothing else explains
  const king = men.find(q => q.type === 'k' && q.color === c).square, theirs = flip(b.fen(), opp);
  if (m.piece === 'p') {
    // the squares the pawn guards now and a minor piece that could have come to one
    const near = [-1, 1].map(x => FILES[FILES.indexOf(m.to[0]) + x]).filter(Boolean).map(x => x + (+m.to[1] + up1));
    const guest = !evades && theirs && near.map(sq => theirs.moves({ verbose: true }).find(x => x.to === sq && 'nb'.includes(x.piece) && !x.captured && !see(theirs, x.from) && !b.attackers(sq, c).some(q => b.get(q).type === 'p'))).find(Boolean);
    if (guest && !m.captured) add(12, 'keep' + guest.to, `keeps the ${NAMES[guest.piece]} out of ${guest.to}`);
    if (p < 16 && /[cf][45]/.test(m.to) && !m.captured) add(12, 'flank', 'fights for the centre');
    // a way out for a king shut in on its back rank
    const outs = g => [-1, 0, 1].map(x => (FILES[FILES.indexOf(king[0]) + x] ?? '') + (+home + up1)).filter(sq => sq.length === 2 && !g.get(sq) && !g.isAttacked(sq, opp)).length;
    if (p > 15 && king[1] === home && !'de'.includes(king[0]) && men.some(q => q.color === opp && 'qr'.includes(q.type)) && !outs(b) && outs(a)) add(11, 'luft', 'gives the king an escape square');
  }
  const linked = g => {
    const rs = menOf(g, c, 'r').filter(q => q.square[1] === home).map(q => FILES.indexOf(q.square[0])).sort();
    return rs.length === 2 && [...FILES].slice(rs[0] + 1, rs[1]).every(x => !g.get(x + home));
  };
  if ('nbqk'.includes(m.piece) && !m.captured && linked(a) && !linked(b)) add(11, 'link', 'connects the rooks');
  if (m.piece === 'k' && !evades && !queens.length && men.length <= 20) {
    const far = q => Math.max(Math.abs(FILES.indexOf(q[0]) - 3.5), Math.abs(q[1] - 4.5));
    if (far(m.to) < far(m.from)) add(9, 'middle', 'brings the king toward the middle');
  }
  if (quiet && 'nbrq'.includes(m.piece) && room(a, { type: m.piece, color: c, square: m.to }) - room(b, { type: m.piece, color: c, square: m.from }) >= 3)
    add(8, 'room', `gives the ${NAMES[m.piece]} more room`);
  if (check && !bare && !out.some(x => x.t.endsWith('check') || x.key.startsWith('fork'))) add(10, 'check', 'gives check');
  return out.sort((x, y) => y.w - x.w);
}
// whether move m from b to a deals with the other side's threat H, as the arguments of the fact that says so
function parries(b, a, m, H) {
  const q = H.on, now = a._moves().find(x => alg(x.from) + alg(x.to) === H.uci.slice(0, 4));
  if (H.mate) {
    if (H.mate > 1 || now && new Chess(a.fen()).move(uciMove(H.uci)).san.endsWith('#')) return null;
    return [50, 'stop' + H.uci, `stops ${H.san}`, true];
  }
  if (q && m.from === q.square) return see(a, m.to) < H.net ? [q.type === 'p' ? 22 : 30, 'save' + q.square, `saves the ${NAMES[q.type]}`] : null;
  if (q) {
    const could = flip(b.fen(), other(m.color));
    if (a.get(q.square)?.color !== m.color || now && see(a, q.square) >= Math.min(H.net, could ? see(could, q.square) : 99)) return null;
    return a.attackers(q.square, m.color).length > b.attackers(q.square, m.color).length ? [q.type === 'p' ? 22 : 30, 'save' + q.square, `defends ${the(q)}`]
      : [q.type === 'p' ? 21 : 28, 'stop' + H.uci, `stops ${H.san}`];
  }
  const x = trick(H);
  if (!x || now && facts(a.fen(), H.uci, 0, H.pv).some(y => y.key === x.key)) return null;
  return [26, 'stop' + H.uci, x.key.startsWith('fork') ? `stops the ${H.san} fork` : `stops ${H.san}${x.key === 'promotes' ? '' : ` from ${ing(x.t)}`}`];
}
// the strongest one or two facts as text, or just the ones that explain (why). won material that takes a few moves shows
// them when it's all there is to say
function tell(fs, why = false) {
  const l = why ? fs.filter(f => f.why) : fs, [x, y] = l;
  if (!x) return '';
  // the second only when it adds something: not a check beside a stronger move, and not a weak one beside a big one
  const two = y && y.w >= (x.w >= 40 ? 25 : 13) && !x.t.includes(',') && !(x.key.startsWith('trade') && y.key.startsWith('hit'))
      && !(x.key === 'castle' && y.key === 'clear') && !(x.key.startsWith('wins') && y.t.endsWith('winning ' + x.t.slice(5)));
  if (!two) return x.t + (x.more ?? '');
  if (y.t.startsWith('puts the ') && x.t.endsWith(y.t.split(' ')[2])) return `${x.t} and puts it${y.t.slice(9 + y.t.split(' ')[2].length)}`;
  if (x.t.startsWith('attacks ') && y.t.startsWith('attacks ')) return `${x.t} and ${y.t.slice(8)}`;
  // the tactic comes before what it wins
  return x.key.startsWith('wins') && (x.more || x.late) && (y.why || y.key.startsWith('hit')) || y.key.startsWith('trade') ? `${y.t} and ${x.t}` : `${x.t} and ${y.t}`;
}

// what the played move lets the other side take: a piece or pawn of the mover's that stands where it stood after the
// move, that static exchange says is lost and that the other side's line does take within its first three moves. the one
// that costs the most, null if there's none
function hung(fen, uci, pv) {
  const b = new Chess(fen), a = new Chess(fen), m = a.move(uciMove(uci)), h = new Chess(a.fen());
  const moved = new Set(), pass = flip(fen, other(m.color));
  let most = null;
  for (const [i, u] of pv.slice(0, 5).entries()) {
    let x;
    try { x = h.move(uciMove(u)); } catch { break; }
    const stood = i % 2 === 0 && x.captured && !moved.has(x.to) && a.get(x.to)?.color === m.color, gain = !stood ? 0 : see(a, x.to) - (x.to === m.to
        ? took(m) : 0);
    if (gain > (most?.gain ?? 0)) {
      // it only falls in the end: that's for the line to show, unless the move left its guard
      const type = a.get(x.to).type, was = pass && see(pass, x.to) > 0;
      most = { type, sq: x.to, gain, by: x.san, first: !i, own: x.to === m.to,
        left: !was && b.attackers(x.to, m.color).includes(m.from) && x.to !== m.to };
      if (i && !most.left) most = null;
    }
    moved.add(x.to);
  }
  return most;
}

// the engine's line from the move before n, from here on, when it went this way
function seen(n) {
  const G = n.parent?.score;
  return G?.pv?.[0] === n.uci && G.pv[1] === n.score.best ? G.pv.slice(1) : null;
}
// what playing a line gets: its first move does it, or the move after the answer, or the line as a whole. '' when it's
// nothing to speak of. bs: what the first move does, up: the line's material (swing) when it wins some
function plan(n, line, bs, up) {
  const fen = n.parent.fen, bare = l => l.map(f => ({ ...f, more: '', late: !!f.more })), own = bare(bs.filter(f => f.why || f.w >= 27 && !/^(trade|stop)/.test(f.key) || /^(back[a-h]|first)/.test(f.key)));
  const why = own.some(f => f.why || f.key.startsWith('back')), best = sanOf(fen, line[0]) + (line[2] === n.uci ? ' first' : '');
  if (why && (!up || own.some(f => f.w >= 44))) return `${best}, which ${tell(own)}`;
  if (!up) return '';
  if (line.length > 2 && line[2] !== n.uci) {
    const h = new Chess(fen), two = line.slice(0, 2).map(u => h.move(uciMove(u)));
    const then = tell(bare(facts(h.fen(), line[2], n.parent.ply + 2, line.slice(2), run(n.parent, two)).filter(f => f.w >= 50 && !/^promotes/.test(f.key))), true);
    if (then) return `${best} and then ${sanOf(h.fen(), line[2])}, which ${then}`;
  }
  return `${best}, which ${own.length ? own[0].t + ' and ' : ''}wins ${amount(up.net, up.got, up.lost)}`;
}
// a move's note: what it is, what it does and why, and the engine's line from before it when it played something else
function note(n) {
  const S = n.score, P = n.parent.score, p = n.parent.ply, me = p % 2 ? 'b' : 'w', s = me === 'w' ? 1 : -1, x = s * S.win, was = s * P.win;
  const best = P.best && sanOf(n.parent.fen, P.best), bestLine = P.pv[0] === P.best ? P.pv : [P.best];
  const line = !best || n.uci === P.best ? null : bestLine.slice(0, 10), opp = SIDE[other(me)];
  if (new Chess(n.fen).isCheckmate()) return { text: `${n.san} is checkmate` };
  if (S.book) return { text: `${n.san} is a book move, ${S.book.slice(S.book.indexOf(' ') + 1)}` };
  const pre = run(n.parent), had = menace(n.parent.fen, P.threat, P, other(me));
  const fs = facts(n.parent.fen, n.uci, p, [n.uci, ...S.pv], pre, { mine: menace(n.fen, S.threat, S, me), had, also: n.uci === P.pv[0] ? P.pv
      : null }), does = tell(fs);
  // what the best move does that this one doesn't
  const after = line && new Chess(n.parent.fen);
  if (after) after.move(uciMove(P.best));
  const all = line ? facts(n.parent.fen, P.best, p, bestLine, pre, { mine: menace(after.fen(), P.next, P, me), had, also: seen(n.parent) })
      : [], bs = all.filter(f => !fs.some(g => g.key === f.key || g.key === 'castle' && f.key === 'clear')), bestDoes = tell(bs);
  const mine = Math.sign(S.mate ?? 0) === s, lost = Math.sign(S.mate ?? 0) === -s, N = Math.abs(S.mate ?? 0);
  // a brilliant move says what answers its sacrifice, once that's been searched (review), else how the game stands
  if (S.grade === 'brilliant') {
    const g = new Chess(n.fen), cap = g.move(uciMove(S.sac.uci)), R = S.refute ?? [];
    const answer = R.length ? sanOf(g.fen(), R[0]) : '', why = answer && tell(facts(g.fen(), R[0], n.ply + 1, R, run(n, [cap])), true);
    const stands = x >= .15 ? `${SIDE[me]} is still ${x > .5 ? 'winning' : 'better'}` : `it's still about level`;
    return { text: `${n.san} is brilliant: ${S.sac.by} would win the ${NAMES[S.sac.piece]}, but `
      + (why ? `${answer} ${why}` : mine ? 'it forces mate' : answer ? `after ${answer} ${stands}` : stands) };
  }
  const big = tell(fs.filter(f => f.w > 12));
  if (S.grade === 'great') return { text: `${n.san} is a great move: ${big ? `it ${big}, and ` : ''}nothing else `
    + (was > .5 ? `keeps ${SIDE[me]} winning` : was >= .15 ? `keeps ${SIDE[me]} better` : 'holds the balance') };
  if (S.grade === 'miss') {
    // something small isn't what wins, then the line says it better
    const big = tell(bs.filter(f => f.w > 18 && !/^(stop|evade|castle|outpost|offer)/.test(f.key) && !f.t.startsWith('trades'))), B = swing(n.parent.fen, bestLine, me, pre);
    const wins = plan(n, bestLine, bs, B.net - B.base >= 1 && B.net > swing(n.parent.fen, [n.uci, ...S.pv], me, pre).net && B) || big && `${best}, which ${big}`;
    const now = N && lost ? `, now ${opp} has mate in ${N}` : x <= -.15 ? `, now ${opp} is ${x < -.5 ? 'winning' : 'better'}` : '';
    return { text: `${n.san} is a missed win: ${wins ? wins + ',' : bestLine.length > 2 ? `${best} (${sanLine(n.parent.fen, p, bestLine.slice(0, 3)).join(' ')})`
      : best} would have punished ${opp}'s ${P.grade}${now}`, line };
  }
  if (S.grade) return { text: `${n.san} is ${S.grade === 'inaccuracy' ? 'an' : 'a'} ${S.grade}: ${reason(n, me, best, bestLine, bs, pre, had)}`, line };
  // ungraded: nothing much lost, also when the game was already decided either way
  const only = new Chess(n.parent.fen)._moves().length === 1, is = only ? 'is the only legal move' : 'is the best move';
  if (lost) {
    const end = N === 1 && S.pv[0] ? `${sanOf(n.fen, S.pv[0])} is coming` : `it's mate in ${N}`;
    return line ? { text: `${n.san} allows mate in ${N}, but ${SIDE[me]} was lost anyway`, line } : { text: `${n.san} ${is}, but ${end} either way` };
  }
  if (mine) {
    const next = N === 1 && S.pv[1] ? new Chess(n.fen) : null;
    if (next) next.move(uciMove(S.pv[0]));
    const ends = next ? `${sanOf(next.fen(), S.pv[1])} comes next` : `it's mate in ${N}`;
    return line && Math.sign(P.mate ?? 0) === s && N >= Math.abs(P.mate) ? { text: `${n.san} still mates, ${best} was quicker`, line }
      : { text: line ? `${n.san} forces mate, ${ends}` : `${n.san} ${is}, ${ends}`, line };
  }
  if (!line) return { text: `${n.san} ${is}${does ? `, it ${does}` : ''}` };
  // not the engine's move: what it drops, if the game was decided and that's why it costs nothing, else how close it was
  const drop = hung(n.parent.fen, n.uci, S.pv), gap = P.cp != null && S.cp != null ? s * (P.cp - S.cp) : 99;
  if (drop?.first && Math.abs(was) > .5 && !fs.some(f => /^(wins|back|trade)/.test(f.key)) && gap > 50)
    return { text: `${n.san} gives up the ${NAMES[drop.type]} on ${drop.sq}, but ${SIDE[me]} ${was > 0 ? 'is still winning' : 'was lost anyway'}`, line };
  if (Math.sign(P.mate ?? 0) === s) return { text: `${n.san} is ${gap <= 15 ? 'good' : 'fine'}${does ? `, it ${does}` : ''}, but ${best} was mate in ${Math.abs(P.mate)}`, line };
  const same = does && all[0]?.key === fs[0].key && fs[0].key !== 'evade', it = `${n.san} is ${gap <= 15 ? 'good' : 'fine'}${does ? `, it ${does}` : ''}`;
  if (gap <= 15) return { text: it + (same ? `, and so did the engine's ${best}` : `, about as good as the engine's ${best}`), line };
  return { text: `${it}, but ${best} ` + (same ? 'did that a bit better' : `was a bit better${bestDoes ? `, it ${bestDoes}` : ''}`), line };
}

// how a move turned the game, x and y the mover's win chance before and after
function turned(x, y, me) {
  const opp = SIDE[other(me)], up = v => v > .5 ? 'win' : 'edge';
  if (y <= -.15) return x <= -.15 ? `it lets ${opp}'s lead grow` : x >= .15 ? `it turns the game, ${opp} is ${y < -.5 ? 'winning' : 'better'} now`
    : `it hands ${opp} ${y < -.5 ? 'a winning position' : 'the edge'}`;
  if (x < .15) return `it gives ${opp} a small edge`;
  return y >= .15 ? `it gives away some of ${SIDE[me]}'s lead` : `it throws away ${SIDE[me]}'s ${up(x)}`;
}

// what's wrong with a move that loses nothing in the lines, all to be seen on the board or in them: it lets the other side
// play what it was up to and the best move would have stopped, it gets chased (or lets another piece be), it spoils
// castling, the king's cover, the pawns, or puts one of the mover's own pieces away. '' if none of it fits or the best
// move does the same
function flaw(n, me, best, bestLine) {
  const S = n.score, P = n.parent.score, b = new Chess(n.parent.fen), a = new Chess(n.fen), z = new Chess(n.parent.fen), opp = other(me), p = n.parent.ply;
  const m = new Chess(b.fen()).move(uciMove(n.uci)), t = z.move(uciMove(P.best)), reply = S.pv[0] && new Chess(n.fen).move(uciMove(S.pv[0]));
  if (reply && P.threat?.pv[0] === S.pv[0] && bestLine[1] !== S.pv[0]) {
    const can = z._moves().find(x => alg(x.from) + alg(x.to) === reply.from + reply.to);
    let stops = !can;
    if (can) { z._makeMove(can); stops = see(z, reply.to) >= 2; z._undoMove(); }
    if (stops) return `it lets ${SIDE[opp]} play ${reply.san}, which ${best === reply.san ? `playing ${best} first` : best} would have stopped`;
  }
  if (reply && !reply.captured && bestLine[1] !== S.pv[0] && S.pv[1]) {
    // the reply's piece hits one that then has to go
    const from = S.pv[1].slice(0, 2), q = a.get(from), h = new Chess(reply.after);
    if (q && 'nbrq'.includes(q.type) && h.attackers(from, opp).includes(reply.to) && !a.isAttacked(from, opp) && (cost(reply.piece) < cost(q.type)
        || !h.isAttacked(from, me)))
      return from === m.to ? `${reply.san} just chases the ${NAMES[q.type]} away` : `it lets ${reply.san} chase the ${NAMES[q.type]} on ${from}`;
  }
  const own = g => menOf(g, me), k = a.findPiece({ type: 'k', color: me })[0], home = me === 'w' ? '1' : '8', bad = [];
  const test = (is, text) => is(a, m) && !is(z, t) && bad.push(text);
  if (queensOn(a) && rights(b, me)) test((g, m) => !rights(g, me) && !/[kq]/.test(m.flags), 'it gives up castling');
  if (queensOn(a) && k[1] === home && !'de'.includes(k[0])) test((g, m) => m.piece === 'p' && Math.abs(FILES.indexOf(m.from[0]) - FILES.indexOf(k[0])) < 2
    && Math.abs(m.from[1] - home) === 1, 'it loosens the pawns in front of the king');
  test((g, m) => m.piece === 'p' && m.captured && S.pv[0]?.slice(2, 4) !== m.to && doubled(g, me, m.to[0])
      && !doubled(b, me, m.to[0]), `it doubles its own pawns on the ${m.to[0]} file`);
  for (const q of menOf(b, me, 'b')) if (room(b, q) >= 4) test((g, m) => m.piece === 'p' && g.get(q.square)?.type === 'b'
      && room(g, q) <= 2, `it shuts in ${the(q)}`);
  const idle = menOf(a, me, 'nb').filter(q => q.square[1] === home && (q.type === 'n' ? 'bg' : 'cf').includes(q.square[0])).length;
  if (p < 24 && idle >= 2) test((g, m) => 'nbrq'.includes(m.piece) && !m.captured && (m.from[1] !== home || m.piece === 'q'),
    `it spends a move on the ${NAMES[m.piece]} with ${['two', 'three', 'four'][idle - 2]} pieces still at home`);
  test((g, m) => m.piece === 'n' && !m.captured && room(g, { type: 'n', color: me, square: m.to }) <= 2, `it leaves the knight on ${m.to} with almost nowhere to go`);
  return bad[0] ?? '';
}

// why a graded move is bad. first a mate it allows or misses and a draw it lets in, then the reason that costs the most
// points of: a threat it does nothing about (had), a piece it leaves to be taken (hung), material the other side's line
// wins (by the tactic that starts it or is its second step, else the line), material the best move's line wins, and
// tactics that win nothing in the lines. a line's material only counts against what the other line comes to. with none
// of those, what else is wrong with it (flaw), or how the game turned, and what the best move was for. bs are the best
// move's facts that this one doesn't share
function reason(n, me, best, bestLine, bs, pre, had) {
  const S = n.score, P = n.parent.score, s = me === 'w' ? 1 : -1, end = new Chess(n.fen), opp = other(me), reply = S.pv[0] && sanOf(n.fen, S.pv[0]);
  // the same move, or another one taking the same piece
  const same = u => !!u && !!had && (u === had.uci || had.on?.square === u.slice(2, 4));
  if (Math.sign(S.mate ?? 0) === -s) return had?.mate && same(S.pv[0])
      ? `it does nothing about the threat of ${had.mate === 1 ? had.san : `mate, starting with ${had.san}`}` : Math.abs(S.mate) === 1 ? `it allows ${reply}` : `it allows mate in ${Math.abs(S.mate)}, starting with ${reply}`;
  if (Math.sign(P.mate ?? 0) === s && Math.sign(S.mate ?? 0) !== s) return `it misses mate in ${Math.abs(P.mate)} with ${best}`;
  if (end.isDraw()) return end.isStalemate() ? 'it stalemates' : 'it lets the game end in a draw';
  const why = [], add = (v, t) => t && why.push({ v, t });
  // where the answer was played there's a second line to go by (facts), the one that costs less counts
  const kid = n.children[0], also = kid?.score && kid.uci === S.pv[0] ? [kid.uci, ...kid.score.pv] : null, less = (x, y) => y && y.net < x.net ? y : x;
  const L = [S.pv, also].filter(Boolean).map(l => swing(n.parent.fen, [n.uci, ...l], me, pre)).reduce((x, y) => y.net > x.net ? y
      : x), B = swing(n.parent.fen, bestLine, me, pre);
  const down = L.net < B.net ? L.base - L.net : 0, up = L.net < B.net ? B.net - B.base : 0;
  // the other side's answer, and its move after that in the position two plies on
  const ran = run(n), answer = reply ? tell(facts(n.fen, S.pv[0], n.ply, S.pv, ran, { also }), true) : '';
  let then = '', thenSan = '';
  if (S.pv.length > 2) {
    const h = new Chess(n.fen), two = [];
    try {
      for (const u of S.pv.slice(0, 2)) two.push(h.move(uciMove(u)));
      thenSan = sanOf(h.fen(), S.pv[2]);
      then = tell(facts(h.fen(), S.pv[2], n.ply + 2, S.pv.slice(2), run(n, two)).filter(f => !/^(stop|promotes)/.test(f.key)), true);
    } catch { then = ''; }
  }
  const verb = d => d.split(' ')[0], after = then && !answer.includes(verb(then)) ? `, then ${thenSan} ${then.split(', ')[0]}` : '';
  const tactic = answer ? `it allows ${reply}, which ${answer}` + (answer.includes(',') ? '' : after) : then
      ? `it allows ${reply} and then ${thenSan}, which ${then}` : '';
  const W = less(swing(n.fen, S.pv, opp, ran), also && swing(n.fen, also, opp, ran));
  if (had && !had.mate && same(S.pv[0]) && !same(bestLine[1]) && W.soon?.net >= Math.min(had.net, 2)) {
    const x = had.on ? { t: `wins ${had.net >= VALUE[had.on.type] ? had.on.type === 'p' ? 'a pawn' : `the ${NAMES[had.on.type]}` : had.on.type === 'r' ? 'the exchange' : 'material'}` } : trick(had);
    if (x) add(had.net + .6, `it does nothing about ${reply}, which ${x.t}` + after);
  }
  const h = hung(n.parent.fen, n.uci, S.pv), o = h && hung(n.parent.fen, P.best, bestLine.slice(1));
  if (h && !(o?.sq === h.sq)) {
    const what = h.gain >= VALUE[h.type] ? `the ${NAMES[h.type]} on ${h.sq}` : h.type === 'r' && h.gain === 2 ? 'the exchange' : '';
    if (what) add(h.gain + .5, (h.own || h.gain < VALUE[h.type] ? `it loses ${what} to ${h.by}`
      : h.left ? `it stops guarding ${what}` : `it leaves ${what} hanging`) + (h.first ? after : ''));
  }
  if (down >= 1) add(down + .3, (!/^(wins|picks)/.test(answer) || W.k > 6 || W.soon?.net >= W.net - 1) && tactic || W.net > 0 && W.k > 0
    && `${SIDE[opp]} wins ${amount(W.net, W.got, W.lost)} with ${sanLine(n.fen, n.ply, S.pv.slice(0, W.k)).join(' ')}`);
  const misses = up >= 1 ? plan(n, bestLine, bs, B) : '';
  if (misses) add(up, `it misses ${misses}`);
  add(.9, tactic);
  add(.8, bs.some(f => f.why) && `it misses ${best}, which ${tell(bs, true)}`);
  // a pawn doesn't explain a move that cost five, then how the game turned comes first
  const cost = P.cp != null && S.cp != null ? s * (P.cp - S.cp) : 0, top = why.sort((x, y) => y.v - x.v)[0], x = s * S.win, turn = turned(s * P.win, x, me);
  const small = cost >= 400 && top?.v < 2 && !(top.t === tactic && W.soon?.net >= 2), missed = small && top.t.startsWith('it misses');
  if (top && small && top.t === tactic && answer) return `${turn} after ${reply}, which ${answer}`;
  if (top && !missed) return top.t;
  const bad = flaw(n, me, best, bestLine), mine = also && menace(kid.fen, kid.score.threat, kid.score, opp);
  const replies = reply && bestLine[1] !== S.pv[0] && facts(n.fen, S.pv[0], n.ply, S.pv, ran, { mine }).filter(f => /^(hit|centre|break|outpost|file|seventh|passed|king|double|uncastle|offer|castle)/.test(f.key));
  const how = turn + (replies?.length ? ` after ${reply}, which ${replies[0].t}` : S.pv.length > 2 && bestLine[1] !== S.pv[0] && !missed
    ? ` after ${sanLine(n.fen, n.ply, S.pv.slice(0, 3)).join(' ')}` : '');
  if (missed && misses) return `${how}, and it misses ${misses}`;
  // a weak spot alone doesn't say how much it cost either
  const old = s * P.win, stands = !bad || cost < 200 ? '' : old < -.5 || old <= -.15 && x >= -.5 ? `, and ${SIDE[opp]}'s lead grows` : x <= -.15 ? `, and ${SIDE[opp]} is ${x < -.5 ? 'winning' : 'better'} now`
    : old < .15 ? '' : `, and ${x < .15 ? '' : 'some of '}${SIDE[me]}'s lead is gone`;
  const plain = tell(stands ? bs.slice(0, 1) : bs);
  return (bad ? bad + stands : how) + (best && n.uci !== P.best && !bad.includes(best) ? `${stands ? '.' : ','} ${best} was better${plain ? `: it ${plain}` : ''}` : '');
}

// the eval graph (white's win chance, lichess style: white's area under the line) with the grades as ticks and where
// you are, then per side accuracy (avy: a plain mean of lichess's per move accuracy, lichess weights it by volatility)
// and grade counts. the stats are a live region kept busy while the review runs, so a screen reader hears the result once
function drawReview() {
  drawTag();
  if (!reviewing()) return;
  const line = walk(root);
  el.stats.ariaBusy = !!reviewer;
  if (line.length < 2) {
    el.graph.replaceChildren();
    el.note.replaceChildren();
    el.stats.innerHTML = '<p>play or import a game to review it</p>';
    return;
  }
  const done = line.filter(n => n.score), pts = done.map((n, i) => `${i},${1 - n.score.win}`), here = line.indexOf(cur);
  el.graph.setAttribute('viewBox', `0 0 ${Math.max(line.length - 1, 1)} 2`);
  el.graph.innerHTML = `<line class="mid" x1="0" x2="${line.length}" y1="1" y2="1"/>`
    + (pts.length ? `<path class="area" d="M0,2L${pts.join('L')}L${pts.length - 1},2Z"/><path class="curve" d="M${pts.join('L')}"/>` : '')
    + done.map((n, i) => n.score.grade ? `<line class="${n.score.grade}" x1="${i}" x2="${i}" y1="0" y2=".45"/>` : '').join('')
    + (here < 0 ? '' : `<line class="here" x1="${here}" x2="${here}" y1="0" y2="2"/>`);
  // the opening is the last book move's, its eco code first
  const open = done.findLast(n => n.score.book)?.score.book;
  // a table: the grades' badges on top, then each side's accuracy and how many of each
  el.stats.innerHTML = (open ? `<p class="open"><b>${open.replace(' ', '</b>')}</p>` : '') + '<i></i><i></i>' + Object.keys(GRADES).map(badge).join('')
    + ['white', 'black'].map((name, p) => {
      const moves = done.filter(n => n.parent && n.parent.ply % 2 === p && !n.score.book);
      const acc = moves.length ? Math.round(moves.reduce((s, n) => s + accuracy(n.score.loss), 0) / moves.length) + '%' : '–';
      return `<b>${name}</b><span>${acc}</span>` + Object.keys(GRADES).map(g => {
        const k = moves.filter(n => n.score.grade === g).length;
        return `<span class="n${k ? '' : ' none'}" title="${name}'s ${GRADES[g][1].replace(/y$/, 'ie')}s">${k}</span>`;
      }).join('');
    }).join('') + (!reviewer ? '' : `<p>reviewing at depth ${depth()}, `
      + (done.length < line.length ? `${done.length} of ${line.length} positions</p>` : 'a second look at the key moves</p>'));
  drawNote(here);
}

// the note on the move you're on: what it is and why, the engine's score before and after, and its line from before
// the move when it wanted another (a click on one of its moves goes there, like the engine lines). noteLine is that
// line and where it starts
let noteLine = null;
function drawNote(here) {
  const n = cur, N = here > 0 && n.score && (n.score.note ??= note(n));
  noteLine = N?.line ? { from: n.parent, uci: N.line } : null;
  if (here < 0) return el.note.innerHTML = `<p class="quiet">side lines aren't reviewed, only the main line</p>`;
  if (!N) return el.note.replaceChildren();
  const ev = [n.parent.score, n.score].map(said);
  el.note.innerHTML = (ev.every(Boolean) ? `<span class="ev">${ev.join(' → ')}</span>` : '') + `<p>${mark(n)}${N.text}</p>`
    + (N.line ? `<p class="best"><b>best</b>${sanLine(n.parent.fen, n.parent.ply, N.line).map((s, i) => `<span data-i="${i}">${s}</span>`).join('')}</p>` : '');
}

// move sounds, chess.com's (sounds/, their names). stepping forward onto a move plays it: a check, else a promotion,
// castling or capture, else a plain move (in a fight the engine's moves sound like an opponent's), and the game end
// with it. stepping back plays the move taken back, without the game end. web audio, fetched on the first click or key
// since browsers only play sound after one. a missing file stays silent, a missing move-opponent plays move-self.
// setting a premove has its own (tryMove)
const SOUNDS = ['move-self', 'move-opponent', 'capture', 'castle', 'move-check', 'promote', 'game-end', 'premove'];
let audio = null;
const sounds = {};
function warm() {
  if (audio) return;
  try { audio = new AudioContext(); } catch { return; }
  for (const k of SOUNDS) sounds[k] = fetch(`/chess/sounds/${k}.mp3${V}`).then(r => r.ok ? r.arrayBuffer() : Promise.reject())
    .then(b => audio.decodeAudioData(b)).catch(() => null);
}
for (const t of ['pointerdown', 'keydown']) addEventListener(t, warm, { capture: true, once: true });
const play = k => sounds[k]?.then(b => {
  if (!b) return k === 'move-opponent' && play('move-self');
  const s = audio.createBufferSource();
  s.buffer = b;
  s.connect(audio.destination);
  s.start();
});
function sound(n, back) {
  const m = new Chess(n.parent.fen).move(uciMove(n.uci));
  play(/[+#]/.test(m.san) ? 'move-check' : m.promotion ? 'promote' : /[kq]/.test(m.flags) ? 'castle' : m.captured ? 'capture'
    : mode === 'fight' && m.color !== side ? 'move-opponent' : 'move-self');
  if (!back && gameOver(n)) play('game-end');
}

// fight clocks (the fight bar's picker): minutes + seconds added a move. each side's time left in ms, the side whose
// clock runs (null until the fight's first move and once it's over) and since when, and the side that ran out (flag),
// which ends the fight. a clock only runs while the game is at the end of its line, stepping back through it pauses
// both. the engine's searches keep to its clock (limits)
let ticker = 0;
const running = () => !!clock?.on && !clock.flag && mode === 'fight' && !cur.children.length;
const left = c => clock[c] - (running() && clock.on === c ? performance.now() - clock.since : 0);
function resetClock() {
  const [m, i] = el.clock.value.split('+').map(Number);
  clock = mode === 'fight' && m ? { inc: i * 1000, w: m * 6e4, b: m * 6e4, on: null, since: 0, flag: null } : null;
  pres = [];
  tick();
}
// before a goto: the running clock is charged up to now. a move played (made, not stepped to) adds the mover's
// increment once the clocks have started and hands the clock to the other side, none when the game's over. the move
// is already in the tree by then (child), so the line counts as ended before it if that move is cur's only one
function clockMove(n, made) {
  if (!clock || clock.flag) return;
  const now = performance.now();
  if (clock.on && mode === 'fight' && cur.children.every(c => made && c === n)) clock[clock.on] -= now - clock.since;
  clock.since = now;
  if (!made) return;
  const mover = n.parent.ply % 2 ? 'b' : 'w';
  if (clock.on) clock[mover] += clock.inc;
  clock.on = gameOver(n) ? null : other(mover);
}
// redraws the clocks, a tenth of a second at a time while one runs, and calls it when one runs out
function tick() {
  clearTimeout(ticker);
  drawClocks();
  if (!running()) return;
  if (left(clock.on) <= 0) return flag(clock.on);
  ticker = setTimeout(tick, 100);
}
function flag(c) {
  clock[c] = 0;
  clock.flag = c;
  pres = [];
  play('game-end');
  analyse();
  drawClocks();
  drawBoard();
}
// m:ss, and under ten seconds 0:09.8 like lichess
const hms = t => t >= 1e4 ? `${Math.floor(t / 6e4)}:${String(Math.floor(t / 1e3) % 60).padStart(2, '0')}`
  : `0:0${Math.floor(t / 1e3)}.${Math.floor(t / 100) % 10}`;
function drawClocks() {
  document.body.classList.toggle('clocked', !!clock);
  if (!clock) return;
  for (const [e, c] of [[el.myClock, side], [el.oppClock, other(side)]]) {
    const t = Math.max(0, left(c));
    e.lastChild.textContent = hms(t);
    e.firstChild.textContent = c === clock.flag ? 'out of time' : c === side ? 'you' : el.engine.selectedOptions[0].text;
    e.classList.toggle('on', running() && clock.on === c);
    e.classList.toggle('low', t < 1e4);
    e.classList.toggle('out', c === clock.flag);
  }
}
// the go args for an engine move: the strength picker's, and with a clock also a twenty-fifth of the engine's time plus
// most of the increment, never closer than a second to running out (half of what's left under two)
function limits() {
  const lv = el.level.value;
  if (!clock) return lv;
  const t = left(other(side)), b = Math.round(Math.max(50, Math.min(t / 25 + clock.inc * .8, t > 2e3 ? t - 1e3 : t / 2)));
  return lv.startsWith('movetime') ? `movetime ${Math.min(+lv.split(' ')[1], b)}` : `${lv} movetime ${b}`;
}

// made: a move played on the board or by the engine, rather than stepped to, it runs the clocks. the engine's move
// plays the first queued premove right after it when that's still legal, else the whole queue goes, like chess.com.
// your own moves keep the queue, stepping anywhere drops it
function goto(n, made = false) {
  if (n.parent && n.parent === cur) sound(n);
  else if (cur?.parent && cur.parent === n) sound(cur, true);
  if (mode === 'fight') clockMove(n, made);
  const engine = made && mode === 'fight' && (n.parent.ply % 2 ? 'b' : 'w') !== side;
  if (!made) pres = [];
  cur = n;
  game = new Chess(n.fen);
  const p = pres[0];
  let next = null;
  if (engine && p) {
    const m = game.turn() === side && !n.children.length && !clock?.flag && game.moves({ square: p.from, verbose: true }).find(m => m.to === p.to);
    if (m) next = p.from + p.to + (m.promotion ? 'q' : '');
    else pres = [];
  }
  // a premove about to be played leaves what you hold alone, its own goto looks at it again
  if (!next) hold(made && mode === 'fight' ? sel : null);
  syncPieces();
  drawSquares();
  analyse();
  drawMoves();
  // nothing loaded or played yet: the FEN and PGN boxes are one, empty (chess.html, #io.empty)
  const empty = root.fen === START && !root.children.length;
  el.io.classList.toggle('empty', empty);
  el.fen.value = n.fen;
  if (document.activeElement !== el.pgn) el.pgn.value = empty ? '' : pgn();
  el.fen.classList.remove('bad');
  el.pgn.classList.remove('bad');
  if (reviewing()) review();
  drawReview();
  tick();
  history.replaceState(null, '', n.fen === START ? location.pathname : '#' + n.fen.replaceAll(' ', '_'));
  if (next) setTimeout(() => { if (cur === n && pres[0] === p) { pres = pres.slice(1); goto(child(n, next), true); } });
}

// the piece you're holding or have picked when the position changes. a move landing in a fight, the engine's or a
// premove of yours, keeps it while it's still yours where the board now shows it, like lichess: its legal moves on
// your turn, so a premove picked up becomes a real move, or its premoves on the engine's. else it's let go
function hold(sq) {
  const early = engineMoves(), p = sq && (early && pres.length ? planned() : game).get(sq);
  if (p?.color === side && (early || game.turn() === side && !clock?.flag)) return select(sq, early);
  if (drag) { drag.el.classList.remove('drag'); drag = null; }
  select(null);
}

// fight and edit take over the panel, the same button again goes back to analysis. leaving edit keeps the position
// once it's legal, a changed one starts a fresh tree
function setMode(m) {
  if (edit) {
    const fen = editFen();
    if (fenError(fen)) return;
    if (fen.split(' ', 3).join() !== cur.fen.split(' ', 3).join()) { newRoot(fen); cur = root; }
    edit = null;
  }
  mode = mode === m ? '' : m;
  if (mode === 'fight') { side = flipped ? 'b' : 'w'; drawSide(); }
  resetClock();
  document.body.dataset.mode = mode;
  el.fightBtn.ariaPressed = mode === 'fight';
  el.editBtn.ariaPressed = mode === 'edit';
  for (const b of el.ctrl.querySelectorAll('.nav')) b.disabled = mode === 'edit';
  if (mode === 'edit') { editLoad(cur.fen); analyse(); }
  else goto(cur);
}
const cancelEdit = () => { if (edit) { edit = null; setMode('edit'); } };

// the board shows `edit`, the form holds the side to move and castling
function editLoad(fen) {
  edit = new Chess(fen, { skipValidation: true });
  const [, turn, castle] = edit.fen().split(' '), f = el.editor.elements;
  f.turn.value = turn;
  for (const c of f.castle) c.checked = castle.includes(c.value);
  editDraw();
}

const kindAt = sq => { const p = edit.get(sq); return p ? p.color + p.type : ''; };
const editFen = () => {
  const f = el.editor.elements, castle = [...f.castle].filter(c => c.checked && !c.disabled).map(c => c.value).join('');
  return `${edit.fen().split(' ')[0]} ${f.turn.value} ${castle || '-'} - 0 1`;
};

// why a fen can't be analysed, '' when it can. chess.js checks the kings and pawns, not that the side that just moved
// is out of check. the engine also refuses material a game can't reach, every piece past the starting set needs a
// pawn that promoted
function fenError(fen) {
  let f;
  try { f = legalCastling(new Chess(fen)).fen().split(' '); } catch (e) { return e.message.replace('Invalid FEN: ', ''); }
  if (new Chess([f[0], f[1] === 'w' ? 'b' : 'w', f[2], '-', 0, 1].join(' ')).inCheck()) return 'the side not to move is in check';
  for (const c of 'wb') {
    const n = t => f[0].split(c === 'w' ? t.toUpperCase() : t).length - 1;
    const extra = Object.entries({ q: 1, r: 2, b: 2, n: 2 }).reduce((s, [t, k]) => s + Math.max(0, n(t) - k), 0);
    if (extra > 8 - n('p')) return `more ${c === 'w' ? 'white' : 'black'} pieces than its pawns could promote to`;
  }
  return '';
}

// a castling flag only counts while its king and rook are home
function editDraw() {
  for (const c of el.editor.elements.castle) {
    const [k, r] = CASTLE[c.value], side = c.value < 'a' ? 'w' : 'b';
    c.disabled = kindAt(k) !== side + 'k' || kindAt(r) !== side + 'r';
  }
  const fen = editFen(), err = fenError(fen);
  drawBoard();
  el.fen.value = fen;
  el.fen.classList.toggle('bad', !!err);
  el.editErr.textContent = err;
  el.done.disabled = !!err;
}

// on the board the hand drags pieces around and off it, a palette piece or the eraser paints every square the pointer
// crosses. right click erases, so does the chosen piece again on its own square
function editDown(e, sq) {
  if (!tool && e.button === 0) {
    if (edit.get(sq)) drag = { from: sq, el: el.pieces.querySelector(`.piece:not(.gone)[data-sq="${sq}"]`), x: e.clientX, y: e.clientY };
    return;
  }
  brush = e.button === 2 || tool === 'x' || kindAt(sq) === tool ? '' : tool;
  brushed = null;
  paint(sq);
}

function paint(sq) {
  if (!sq || sq === brushed) return;
  brushed = sq;
  edit.remove(sq);
  // one king a side, a new one moves it
  if (brush[1] === 'k') for (const s of edit.findPiece({ type: 'k', color: brush[0] })) edit.remove(s);
  if (brush) edit.put({ color: brush[0], type: brush[1] }, sq);
  editDraw();
}

el.board.oncontextmenu = e => e.preventDefault();
el.board.onpointerdown = e => {
  const sq = sqAt(e);
  if (!sq) return;
  el.board.setPointerCapture(e.pointerId);
  if (edit) return editDown(e, sq);
  // a right click drops the premoves like chess.com, else it draws
  if (e.button === 2 && pres.length) { pres = []; select(null); return drawBoard(); }
  if (e.button === 2) {
    draw = { from: sq, to: sq, color: 'grby'[(e.shiftKey || e.ctrlKey) + 2 * (e.altKey || e.metaKey)] };
    return drawShapes();
  }
  if (e.button !== 0) return;
  if (cur.shapes.length) { cur.shapes = []; drawShapes(); }
  if (dests.has(sq)) return tryMove(sel, sq);
  // on the engine's turn your pieces pick up as premoves, from where the premoves so far leave them. a click anywhere
  // else drops them all. a fight lost on time takes no more moves
  const early = engineMoves() && (pres.length ? planned() : game).get(sq)?.color === side;
  if (pres.length && !early) { pres = []; drawBoard(); }
  if (!early && (game.get(sq)?.color !== game.turn() || mode === 'fight' && (game.turn() !== side || clock?.flag))) return select(null);
  drag = { from: sq, el: el.pieces.querySelector(`.piece:not(.gone)[data-sq="${sq}"]`), x: e.clientX, y: e.clientY, wasSel: sel === sq };
  select(sq, early);
};
el.board.onpointermove = e => {
  const sq = sqAt(e);
  if (brush !== null) return paint(sq);
  if (draw) {
    if (sq && sq !== draw.to) { draw.to = sq; drawShapes(); }
    return;
  }
  if (!drag || !drag.on && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
  const r = el.board.getBoundingClientRect(), half = r.width / 16;
  drag.on = true;
  drag.el.classList.add('drag');
  drag.el.style.transform = `translate(${e.clientX - r.left - half}px,${e.clientY - r.top - half}px)`;
  if (sq !== drag.over) { drag.over = sq; drawSquares(); }
};
el.board.onpointerup = e => {
  brush = null;
  if (draw) {
    // the same arrow again removes it, another colour replaces it
    const old = cur.shapes.find(s => s.from === draw.from && s.to === draw.to);
    cur.shapes = cur.shapes.filter(s => s !== old);
    if (old?.color !== draw.color) cur.shapes.push(draw);
    draw = null;
    return drawShapes();
  }
  if (!drag) return;
  const d = drag, sq = sqAt(e);
  drag = null;
  d.el.classList.remove('drag');
  if (edit) {
    const p = sq !== d.from && edit.remove(d.from);  // dropped off the board it's gone
    if (p && sq) edit.put(p, sq);
    return editDraw();
  }
  if (sq !== d.from && dests.has(sq)) return tryMove(d.from, sq);
  if (sq === d.from && d.wasSel && !d.on) select(null);
  drawBoard();
};
el.board.onpointercancel = () => {
  drag?.el.classList.remove('drag');
  drag = draw = brush = null;
  drawBoard();
};

const lineEnd = () => walk(cur).at(-1);
const keys = {
  ArrowLeft: () => cur.parent, ArrowRight: () => cur.children[0],
  ArrowUp: () => root, Home: () => root, ArrowDown: lineEnd, End: lineEnd,
  ' ': () => pvs[0] && child(cur, pvs[0].pv[0]),
  f: () => { flipped = !flipped; orient(); drawBoard(true); },
  l: () => el.on.click(),
  p: () => setMode('fight'),
  e: () => setMode('edit'),
  r: () => { el.reviewBtn.ariaPressed = !reviewing(); reviewing() ? review() : stopReview(); drawReview(); },  // off keeps the grades
  Escape: cancelEdit,
};
const press = k => { const n = keys[k](); if (n && !edit) goto(n); };
onkeydown = e => {
  if (!keys[e.key] || e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input, textarea, select')) return;
  e.preventDefault();
  press(e.key);
};
// the buttons take no focus, so space stays "play the best move"
el.ctrl.onmousedown = el.pvMore.onmousedown = el.optBtn.onmousedown = el.deeper.onmousedown = el.sideBtn.onmousedown = e => e.preventDefault();
el.pvMore.onclick = () => { el.pvMore.ariaExpanded = el.pv.classList.toggle('open'); };
el.ctrl.onclick = e => { const k = e.target.closest('button')?.dataset.key; if (k) press(k); };
el.moves.onclick = e => { const id = e.target.closest('[data-id]')?.dataset.id; if (id) goto(nodes[id]); };
el.graph.onclick = e => {
  const r = el.graph.getBoundingClientRect(), line = walk(root);
  goto(line[Math.round((e.clientX - r.left) / r.width * (line.length - 1))]);
};
el.note.onclick = e => {
  const i = e.target.closest('[data-i]')?.dataset.i;
  if (!noteLine || i == null) return;
  let n = noteLine.from;
  for (const u of noteLine.uci.slice(0, +i + 1)) n = child(n, u);
  goto(n);
};
el.pv.onpointermove = e => { if (e.pointerType !== 'touch') { hoverAt = [e.clientX, e.clientY]; preview(); } };
el.pv.onpointerleave = () => { hoverAt = null; preview(); };
el.pv.onclick = e => {
  const { l, i } = e.target.dataset;
  if (!i) return;
  let n = cur;
  for (const u of pvs[l].pv.slice(0, +i + 1)) n = child(n, u);
  goto(n);
};

// switching sides turns the board so yours is at the bottom and starts the clocks over, then the engine moves if it's
// now its turn (or stops)
el.sideBtn.onclick = () => {
  side = side === 'w' ? 'b' : 'w';
  if (flipped !== (side === 'b')) keys.f();
  select(null);
  drawSide();
  resetClock();
  analyse();
};

// the clock picker remembers its choice like the others, and a new one starts the clocks over
try { if ([...el.clock.options].some(o => o.value === localStorage['chess.clock'])) el.clock.value = localStorage['chess.clock']; } catch {}
el.clock.onchange = () => {
  try { localStorage['chess.clock'] = el.clock.value; } catch {}
  el.clock.blur();
  resetClock();
  analyse();
};

el.on.onchange = el.hints.onchange = analyse;
// the engine, lines and strength pickers remember their choice, one that isn't an option any more keeps the default.
// blur so arrow keys go back to the moves. another engine reviews the game again
for (const s of [el.engine, el.multipv, el.level]) {
  try { if ([...s.options].some(o => o.value === localStorage['chess.' + s.id])) s.value = localStorage['chess.' + s.id]; } catch {}
  s.onchange = () => {
    try { localStorage['chess.' + s.id] = s.value; } catch {}
    s.blur();
    if (s === el.engine) {
      // the big ones are 50 to 90 MB each compiled, so only the picked one stays. cache storage still has the rest
      for (const e of Object.keys(BIG)) if (e !== el.engine.value) { delete wasm[`/chess/engines/${e}/`]; loaded.delete(`/chess/engines/${e}/`); }
      resetReview();
      drawOpts();
    }
    goto(cur);
  };
}

// a changed option is saved for that engine (back at its default it's forgotten) and, like another engine, starts the
// search and the review again. the fight workers that last (verity's, keeper) start over too, they only take options
// when they start. an emptied box goes back to the default
el.optBtn.onclick = () => { el.optBtn.ariaExpanded = el.optBtn.ariaExpanded !== 'true'; };
el.optList.onchange = e => {
  const i = e.target, def = +i.dataset.def, t = tuned(el.engine.value);
  const v = i.value === '' ? def : clamp({ min: +i.min, max: +i.max }, +i.value);
  i.value = v;
  if (v === def) delete t[i.name]; else t[i.name] = v;
  retune(el.engine.value, t);
  i.parentNode.classList.toggle('changed', v !== def);
  el.optReset.disabled = !Object.keys(t).length;
  resetReview();
  unhunt();
  unkeep();
  goto(cur);
};
el.optReset.onclick = () => { retune(el.engine.value, {}); drawOpts(); resetReview(); unhunt(); unkeep(); goto(cur); };

// the palette: the hand and eraser are in the page, a row of pieces goes after each
for (const c of 'wb') (c === 'w' ? el.hand : el.eraser).insertAdjacentHTML('afterend', [...'kqrbnp'].map(t =>
  `<button type="button" data-tool="${c + t}" aria-pressed="false" aria-label="${c === 'w' ? 'white' : 'black'} ${NAMES[t]}"
    style="background-image:${img(c + t)}"></button>`).join(''));
el.palette.onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  tool = b.dataset.tool;
  for (const t of el.palette.children) t.ariaPressed = t === b;
};
el.editor.oninput = editDraw;
el.editStart.onclick = () => editLoad(START);
el.editClear.onclick = () => editLoad('8/8/8/8/8/8/8/8 w - - 0 1');
el.done.onclick = () => setMode('edit');
el.cancel.onclick = cancelEdit;

el.fen.onchange = () => {
  const fen = el.fen.value.trim();
  try { if (edit) editLoad(fen); else { newRoot(fen); goto(root); } } catch { el.fen.classList.add('bad'); }
};
// the PGN box loads a FEN too when it looks like one
// avy: chess.js only keeps the main line of a pgn, so side lines don't come in (they do go out, see pgn())
function load(text) {
  try {
    const t = text.trim();
    if (/^([1-8pnbrqk]+\/){7}[1-8pnbrqk]+(\s|$)/i.test(t)) newRoot(t);
    else {
      const g = new Chess();
      g.loadPgn(t);
      const h = g.history({ verbose: true });
      newRoot(h.length ? h[0].before : g.fen());
      let n = root;
      for (const m of h) n = child(n, m.lan);
    }
    goto(root);
    return true;
  } catch { el.pgn.classList.add('bad'); }
}
el.load.onclick = () => load(el.pgn.value);
// drops the game, back to the starting position and the one empty box
el.clear.onclick = () => { newRoot(START); goto(root); };
// as the one box it loads what's pasted straight away, what's typed on enter (shift+enter for a new line). it lets go
// of the focus, so once it splits the PGN shows written out and the arrow keys step through it, and a bad one shows red
const single = () => el.io.classList.contains('empty');
const loadOne = () => { if (el.pgn.value.trim()) { el.pgn.blur(); load(el.pgn.value); } };
el.pgn.onpaste = () => { if (single()) setTimeout(loadOne); };
el.pgn.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && single()) { e.preventDefault(); loadOne(); } };

el.shapes.innerHTML = `<defs>${Object.entries(BRUSH).map(([k, c]) =>
  `<marker id="h-${k}" orient="auto" markerWidth="4" markerHeight="4" refX="2.05" refY="2"><path d="M0,0V4L3,2Z" fill="${c}"/></marker>`).join('')}</defs><g></g>`;
// the board's squares are a whole number of screen pixels, else the squares' pattern (a background the browser rounds
// tile by tile) and the highlights (placed square by square) land up to a pixel apart. the size the css gives (--b) is
// trimmed to fit, again on every resize and zoom, which changes the pixel ratio
const main = document.querySelector('main');
function snap() {
  main.style.removeProperty('--b');
  const b = el.board.getBoundingClientRect().width, d = devicePixelRatio || 1;
  main.style.setProperty('--b', Math.floor(b * d / 8) * 8 / d + 'px');
}
addEventListener('resize', snap);
snap();

try { newRoot(decodeURIComponent(location.hash.slice(1)).replaceAll('_', ' ') || START); } catch { newRoot(START); }
orient();
drawSide();
goto(root);
drawOpts();
