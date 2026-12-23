// the map tab: every show with recommendations as a dot, similar ones close together (the anime4 repo lays them out), drawn on a canvas
// you can pan and zoom. clicking a show opens a panel with what it's recommended with

const T = {}; // the palette and font, read once from the css so the canvas and the page agree
const readTheme = () => { for (const k of ['ink', 'ink-2', 'ink-3', 'map', 'base', 'font']) T[k] = css('--' + k); };

const canvas = $('#c'), ctx = canvas.getContext('2d');
let M = null, N = 0, colour = [], ink = [], radius = [], byPop = [], at = new Map(), webs = new Map(), fitS = 1;
let widths = new Map(); // "weight size" -> each title's measured width in that style, NaN until measured
let view = { s: 1, x: 0, y: 0 }; // screen = world * s + (x, y)
let selected = -1, showAdult = false, showRelated = true, showTagged = false, side = null; // side: 'show' | 'about' | null
let started = false, pendingId = null; // pendingId: a show to select once the map has loaded (showOnMap)

// the map loads the first time its tab is shown
function mapShow() {
  if (started) { resize(); return; }
  started = true;
  readTheme(); resize(); load();
  // the canvas doesn't ask for a web font's weights itself: load the three the labels use, then draw again
  Promise.all(['400', '500', '700'].map(w => document.fonts.load(`${w} 12px ${T.font}`))).then(() => { widths = new Map(); draw(); });
}
// from the recommender: switch to the map and select a show there
function showOnMap(id) {
  pendingId = id; setTab('map');
  if (M && at.has(id)) { select(at.get(id), true); pendingId = null; }
}

// the dots come first, the lines between them a moment later with the recommender's own file
async function load() {
  try {
    M = await showsLoaded;
    derive(); legend(); fit();
    if (side === 'about') showAbout();
    if (pendingId !== null && at.has(pendingId)) select(at.get(pendingId), true);
    pendingId = null;
    draw();
    M.top = await graphLoaded;
    webs = web();
    if (selected >= 0) select(selected); else draw();
  } catch (err) { showMessage(`Couldn’t load the map: ${err.message}. Reload the page to try again.`); }
}
function legend() {
  const keyed = Object.keys(GENRE_COLOURS).filter(g => M.genres.includes(g) && (showAdult || g !== 'Hentai')).sort((a, b) => GENRE_WEIGHTS[b] - GENRE_WEIGHTS[a]);
  $('#legend').innerHTML = `<h2>A show’s colour mixes its genres, the ones listed first counting most</h2><ul>${keyed.map(g => `<li><span class="sw" style="background:${hex(GENRE_COLOURS[g])}"></span>${esc(g)}</li>`).join('')}</ul>`;
}
function showMessage(text) { side = 'about'; $('#side').hidden = false; $('#side').innerHTML = `<p>${esc(text)}</p>`; }
// what the drawing needs, again whenever anime are added
function derive() {
  N = M.ids.length; widths = new Map();
  const blended = once(list => blend(list.split(',').map(g => M.genres[g]))); // ~1,400 different lists for 20,000 anime
  colour = M.genreList.map(list => blended(list.join()));
  ink = colour.map(once(c => mix(c, '#ffffff', 0.3))); // a label's colour: its dot's, lifted so the dark genres stay readable
  // area grows with popularity^0.4, as anime3 did with its pair counts: from 1 for a show with a handful of users
  // to ~9 for the most popular, so the famous shows stand out as landmarks
  radius = M.popularity.map((p, i) => Math.max(1, 0.55 * Math.pow(p, 0.2)) * (kind(i) ? 0.6 : 1));
  byPop = [...Array(N).keys()].sort((a, b) => M.popularity[b] - M.popularity[a]);
  at = new Map(M.ids.map((id, i) => [id, i]));
}
// the web of lines: each pair of partners once, at the better of its two ranks, from the show that ranks it better, and
// grouped by that show's colour so a frame strokes one path per colour
function web() {
  const groups = new Map();
  for (let i = 0; i < M.inGraph; i++) M.top[i].forEach((j, k) => {
    const back = M.top[j].indexOf(i); // where i is on j's own list
    if (back >= 0 && j < i) return;   // done when it was j's turn
    const [from, to, rank] = back >= 0 && back < k ? [j, i, back] : [i, j, k];
    if (!groups.has(colour[from])) groups.set(colour[from], { strong: [], weak: [] });
    groups.get(colour[from])[rank < 3 ? 'strong' : 'weak'].push(from, to);
  });
  return new Map([...groups].map(([c, g]) => [c, { strong: Int32Array.from(g.strong), weak: Int32Array.from(g.weak) }]));
}
const partnersOf = i => M.top[i] ?? []; // none yet while the lines load, and none for an entry drawn around another
// with adult titles hidden, a show's own panel and lines leave them out too
const allowed = j => showAdult || !M.adult[j];

// the anime placed by tags, in a file of their own that's only downloaded the first time they're asked for
let tagsAsked = null;
const loadTagged = () => tagsAsked ??= (async () => {
  const status = $('#tagstatus'); status.textContent = 'loading…';
  try {
    const T2 = await loadTags();
    status.textContent = '';
    const before = M.ids.length;
    for (const key of ['ids', 'x', 'y', 'title', 'year', 'type', 'popularity', 'adult', 'genreList']) M[key] = M[key].concat(T2[key]);
    for (const key of ['near', 'tags']) M[key] = Array(before).concat(T2[key]);
    derive();
  } catch { status.textContent = 'couldn’t load'; tagsAsked = null; }
})();

// the part of the window the map shows through: below the bar, left of the panel when it's open
function viewport() {
  const top = $('.bar').offsetHeight, panel = $('#side').hidden || innerWidth <= 760 ? 0 : $('#side').offsetWidth;
  const bottom = !$('#side').hidden && innerWidth <= 760 ? $('#side').offsetHeight : 0;
  return { x0: 0, y0: top, x1: innerWidth - panel, y1: innerHeight - bottom };
}
// the opening view: the middle of the crowd in the middle of the window, sized so 8 in 10 shows fit with room around
// them. medians, so the islands (music videos, the adult titles) and the few shows that drift far out don't pull on it
function fit() {
  const own = [...M.x.keys()].filter(i => i < M.inGraph && allowed(i)), v = viewport();
  const crowd = C => { const l = own.map(i => C[i]).sort((a, b) => a - b), at = q => l[Math.floor(l.length * q)]; return [at(0.5), Math.max(at(0.5) - at(0.1), at(0.9) - at(0.5))]; };
  const [x, dx] = crowd(M.x), [y, dy] = crowd(M.y);
  view.s = fitS = 0.35 * Math.min((v.x1 - v.x0) / dx, (v.y1 - v.y0) / dy);
  lookAt(x, y);
}
const lookAt = (x, y) => { const v = viewport(); view.x = (v.x0 + v.x1) / 2 - x * view.s; view.y = (v.y0 + v.y1) / 2 - y * view.s; };
function centreOn(i) { view.s = Math.max(view.s, 60); lookAt(M.x[i], M.y[i]); }
const sx = i => M.x[i] * view.s + view.x, sy = i => M.y[i] * view.s + view.y;
// 0: a show of the map, placed by votes; 1: a related entry around one; 2: placed by tags
const kind = i => i < M.inGraph ? 0 : i < M.inGraph + M.related ? 1 : 2;
const anchors = i => kind(i) === 1 ? [M.at[i]] : kind(i) === 2 ? M.near[i] : []; // what a placed entry was placed by
const visible = i => allowed(i) && (kind(i) !== 1 || showRelated) && (kind(i) !== 2 || showTagged);

function resize() { const r = devicePixelRatio || 1; canvas.width = innerWidth * r; canvas.height = innerHeight * r; ctx.setTransform(r, 0, 0, r, 0, 0); draw(); }

// how many of the map's own dots (not the related entries) are closer to show a than show b is
function mapRank(a, b) {
  const d = (M.x[a] - M.x[b]) ** 2 + (M.y[a] - M.y[b]) ** 2; let closer = 0;
  for (let i = 0; i < M.inGraph; i++) if (i !== a && i !== b && (M.x[a] - M.x[i]) ** 2 + (M.y[a] - M.y[i]) ** 2 < d) closer++;
  return closer;
}

let frame = 0;
function draw() { if (!frame && !$('#view-map').hidden) frame = requestAnimationFrame(() => { frame = 0; paint(); }); }
const R = i => radius[i] * Math.min(2, Math.max(1, Math.sqrt(view.s / 40)));
function paint() {
  if (!M) return;
  const partners = selected >= 0 ? partnersOf(selected).filter(allowed) : [];
  // with a show selected the rest of the map dims, and only its neighbourhood keeps its colour
  const hood = selected >= 0 ? new Set([selected, ...partners, ...anchors(selected), ...detail?.story ?? []]) : null;
  paintScene(partners, hood);
  paintLabels(partners, hood);
}

// the lines and dots are kept as a picture of their own, since drawing them is most of a frame. while the map is only
// dragged, that picture is moved along (by whole pixels, so it stays sharp) and just the strips that came into view are drawn
const scene = document.createElement('canvas').getContext('2d', { alpha: false });
let sceneOf = [], sceneAt = null; // what the picture was drawn from, and the view.x and y it was drawn at
function paintScene(partners, hood) {
  const W = canvas.width, H = canvas.height, r = devicePixelRatio || 1;
  const now = [view.s, W, H, r, selected, detail, showAdult, showRelated, showTagged, colour, webs];
  let dx = W, dy = H;
  if (now.every((x, k) => x === sceneOf[k])) { dx = Math.round((view.x - sceneAt.x) * r); dy = Math.round((view.y - sceneAt.y) * r); }
  else { scene.canvas.width = W; scene.canvas.height = H; sceneOf = now; }
  const strips = [];
  if (Math.abs(dx) >= W || Math.abs(dy) >= H) { sceneAt = { x: view.x, y: view.y }; strips.push([0, 0, W, H]); }
  else if (dx || dy) {
    sceneAt.x += dx / r; sceneAt.y += dy / r;
    scene.setTransform(1, 0, 0, 1, 0, 0); scene.globalCompositeOperation = 'copy';
    scene.drawImage(scene.canvas, dx, dy);
    scene.globalCompositeOperation = 'source-over';
    if (dx) strips.push([dx > 0 ? 0 : W + dx, 0, Math.abs(dx), H]);
    if (dy) strips.push([0, dy > 0 ? 0 : H + dy, W, Math.abs(dy)]);
  }
  const exact = view;
  view = { s: view.s, ...sceneAt }; // up to half a pixel off, so the strips line up with the rest
  for (const [x, y, sw, sh] of strips) {
    scene.save();
    scene.setTransform(1, 0, 0, 1, 0, 0); scene.beginPath(); scene.rect(x, y, sw, sh); scene.clip();
    scene.setTransform(r, 0, 0, r, 0, 0);
    drawScene(scene, x / r, y / r, (x + sw) / r, (y + sh) / r, partners, hood);
    scene.restore();
  }
  view = exact;
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(scene.canvas, 0, 0); ctx.setTransform(r, 0, 0, r, 0, 0);
}
// the part of the lines and dots between two corners of the window
function drawScene(ctx, left, top, right, bottom, partners, hood) {
  ctx.fillStyle = T.map; ctx.fillRect(left, top, right - left, bottom - top);

  // the web of partner links, in the colour of the show they start from: barely there at the opening view, coming
  // up as you zoom in. a show's 3 strongest links twice as strong as the rest, and links longer than a fifth of the
  // window a third as strong, so the few that cross the map don't hatch over it. left out with a show selected
  if (!hood) {
    const zoomIn = Math.max(0, Math.log2(view.s / fitS)), a = Math.min(0.2, 0.04 + zoomIn * 0.06), far = (Math.min(innerWidth, innerHeight) / 5) ** 2;
    ctx.lineWidth = Math.min(1, 0.5 + zoomIn * 0.12);
    for (const [c, g] of webs) {
      ctx.strokeStyle = c;
      for (const [list, alpha] of [[g.weak, a / 2], [g.strong, a]]) {
        const paths = []; // the short ones, the long ones
        for (let e = 0; e < list.length; e += 2) {
          const i = list[e], j = list[e + 1];
          if (!allowed(i) || !allowed(j)) continue;
          const x0 = sx(i), y0 = sy(i), x1 = sx(j), y1 = sy(j);
          if (x0 < left - 1 && x1 < left - 1 || y0 < top - 1 && y1 < top - 1 || x0 > right + 1 && x1 > right + 1 || y0 > bottom + 1 && y1 > bottom + 1) continue;
          const p = paths[(x1 - x0) ** 2 + (y1 - y0) ** 2 > far ? 1 : 0] ??= new Path2D();
          p.moveTo(x0, y0); p.lineTo(x1, y1);
        }
        paths.forEach((p, long) => { ctx.globalAlpha = long ? alpha / 3 : alpha; ctx.stroke(p); });
      }
    }
    ctx.globalAlpha = 1;
  }

  // the dots: solid, least popular first so the famous ones sit on top. related entries small and faint, and the
  // ones placed by tags small faint squares
  const dot = (i, fill) => {
    const x = sx(i), y = sy(i), r = R(i);
    ctx.fillStyle = fill; ctx.beginPath();
    if (kind(i) === 2) ctx.rect(x - r, y - r, 2 * r, 2 * r); else ctx.arc(x, y, r, 0, 7);
    ctx.fill();
  };
  const reach = i => { const x = sx(i), y = sy(i), r = R(i) + 1; return x + r > left && y + r > top && x - r < right && y - r < bottom; };
  for (let k = N - 1; k >= 0; k--) {
    const i = byPop[k]; if (!visible(i) || hood?.has(i) || !reach(i)) continue;
    ctx.globalAlpha = kind(i) ? 0.45 : 1;
    dot(i, hood ? T.base : colour[i]);
  }
  ctx.globalAlpha = 1;
  if (hood) {
    const line = j => { ctx.beginPath(); ctx.moveTo(sx(selected), sy(selected)); ctx.lineTo(sx(j), sy(j)); ctx.stroke(); };
    // its other seasons and movies: dotted
    if (detail) {
      ctx.strokeStyle = T['ink-2']; ctx.lineWidth = 1.25; ctx.lineCap = 'round'; ctx.setLineDash([0.1, 4]);
      for (const j of detail.story) if (!partners.includes(j)) line(j);
      ctx.setLineDash([]); ctx.lineCap = 'butt';
    }
    // its partners, each in its own colour: thicker the stronger, faint when the partner has only 1 or 2 votes in all
    for (const j of partners) {
      const p = detail?.part.get(j);
      ctx.strokeStyle = colour[j]; ctx.globalAlpha = p && p.total <= 2 ? 0.3 : 0.85; ctx.lineWidth = p ? 0.75 + 2.75 * p.share : 1.25;
      line(j);
    }
    ctx.globalAlpha = 1; ctx.strokeStyle = T['ink-2']; ctx.lineWidth = 1;
    for (const j of anchors(selected)) line(j);
    for (const j of hood) {
      if (j === selected || !visible(j) && !partners.includes(j)) continue;
      ctx.globalAlpha = kind(j) ? 0.7 : 1; dot(j, colour[j]);
    }
    ctx.globalAlpha = 1; dot(selected, colour[selected]);
    ctx.strokeStyle = T.ink; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(sx(selected), sy(selected), R(selected) + 3.5, 0, 7); ctx.stroke();
  }
}
function paintLabels(partners, hood) {
  const w = innerWidth, h = innerHeight;
  // labels, in the dot's colour lifted towards white, each over a thin halo of the ground. the selected show's own
  // first (itself, its partners, what it was placed by, its story), each at the first of right, left, above, below
  // and the diagonals that's free, else left out (the side panel lists them); then the rest, most popular first,
  // above their dot where that's free, else to its right: the first few larger. the highlighted dots count as taken.
  // the space labels take is kept in a grid of 64px cells, and each title's width is measured once per style, so
  // the few thousand tries a frame makes stay cheap
  ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const grid = new Map(), CELL = 64;
  const cells = (x0, y0, x1, y1, f) => {
    for (let a = Math.floor(x0 / CELL); a <= Math.floor(x1 / CELL); a++) for (let b = Math.floor(y0 / CELL); b <= Math.floor(y1 / CELL); b++) if (f((a + 512) * 4096 + b + 512) === false) return false;
    return true;
  };
  const take = (x0, y0, x1, y1) => cells(x0, y0, x1, y1, k => { if (!grid.has(k)) grid.set(k, []); grid.get(k).push([x0, y0, x1, y1]); });
  const fits = (x0, y0, x1, y1) => cells(x0, y0, x1, y1, k => !(grid.get(k) ?? []).some(r => x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]));
  let font = '';
  const label = (i, style, anywhere) => {
    const cx = sx(i), cy = sy(i), r = R(i) + 3, half = style.size * 0.6;
    // most have no room even for a title with no width, which is quicker to find out than how wide theirs is
    const room = (x, y, tw) => x >= 0 && y >= half && x + tw <= w && y <= h - half && fits(x, y - half, x + tw, y + half);
    if (!anywhere && !room(cx, cy - r - half + 1, 0) && !room(cx + r, cy, 0)) return false;
    const key = style.weight + ' ' + style.size;
    if (font !== key) { ctx.font = `${style.weight} ${style.size}px ${T.font}`; font = key; }
    const t = M.title[i].length > 40 ? M.title[i].slice(0, 39) + '…' : M.title[i];
    if (!widths.has(key)) widths.set(key, new Float32Array(N).fill(NaN));
    const known = widths.get(key), tw = Number.isNaN(known[i]) ? (known[i] = ctx.measureText(t).width) : known[i];
    const spots = anywhere ? [[cx + r, cy], [cx - r - tw, cy], [cx - tw / 2, cy - r - half], [cx - tw / 2, cy + r + half],
      [cx + r * 0.7, cy - r - half], [cx + r * 0.7, cy + r + half], [cx - r * 0.7 - tw, cy - r - half], [cx - r * 0.7 - tw, cy + r + half]]
      : [[cx - tw / 2, cy - r - half + 1], [cx + r, cy]];
    for (const [x, y] of spots) {
      if (!room(x, y, tw)) continue;
      take(x, y - half, x + tw, y + half);
      ctx.globalAlpha = style.alpha ?? 1;
      ctx.strokeStyle = T.map; ctx.lineWidth = 3; ctx.strokeText(t, x, y);
      ctx.fillStyle = style.fill ?? ink[i]; ctx.fillText(t, x, y);
      ctx.globalAlpha = 1;
      return true;
    }
    return false;
  };
  const MAJOR = { weight: 500, size: 12 }, MINOR = { weight: 400, size: 11.5, alpha: 0.85 };
  const CONTEXT = { weight: 400, size: 11.5, fill: T['ink-3'] };
  // the bar, panel and legend cover parts of the canvas: no labels under them
  for (const el of [$('.bar'), $('#legend'), $('#side')]) if (!el.hidden) { const b = el.getBoundingClientRect(); take(b.left, b.top, b.right, b.bottom); }
  if (hood) {
    label(selected, { weight: 700, size: 14, fill: T.ink }, true);
    for (const j of hood) { const r = R(j) + 2; take(sx(j) - r, sy(j) - r, sx(j) + r, sy(j) + r); }
    for (const j of [...partners, ...anchors(selected)]) label(j, MAJOR, true);
    for (const j of detail?.story ?? []) label(j, MINOR, true); // most popular first
  }
  let shown = 0;
  for (const i of byPop) {
    if (shown > (hood ? 80 : 220)) break;
    if (!visible(i) || kind(i) || hood?.has(i)) continue;
    if (label(i, hood ? CONTEXT : shown < 24 ? MAJOR : MINOR, false)) shown++;
  }
}

// selecting a show: its partners and how near they landed. the worker adds how strong each partner is, the votes
// behind it and the other dots of its story, so they come a moment later
let ranks = new Map(), detail = null; // both of the selected show
async function fetchDetail(i) {
  const r = await ask('show', i).catch(() => null); // without it the panel just lacks the votes
  if (!r || selected !== i) return;
  const best = Math.max(0, ...r.partners.map(p => p.score)) || 1;
  detail = {
    part: new Map(r.partners.map(p => [p.i, { share: p.score / best, votes: p.votes, total: p.total }])),
    story: r.story.filter(allowed).sort((a, b) => M.popularity[b] - M.popularity[a]),
  };
  showSide(i); draw();
}
function openSide(html, mode) {
  side = mode; const el = $('#side'), wasHidden = el.hidden;
  el.hidden = false; el.innerHTML = html;
  $('#about').setAttribute('aria-expanded', String(mode === 'about'));
  el.querySelectorAll('[data-j]').forEach(b => b.onclick = () => select(Number(b.dataset.j), true));
  el.querySelector('.close')?.addEventListener('click', closeSide);
  // liking or disliking it adds it to the recommender's picks
  el.querySelectorAll('[data-like]').forEach(b => b.onclick = () => {
    const i = selected, w = Number(b.dataset.like);
    Recs.add({ id: M.ids[i], title: M.title[i] }, w);
    el.querySelectorAll('[data-like]').forEach(x => x.setAttribute('aria-pressed', String(Number(x.dataset.like) === w)));
    el.querySelector('.added').innerHTML = `${w > 0 ? 'Liked' : 'Disliked'}, and added to your picks. <button class="link" data-go="recs">See recommendations</button>`;
    el.querySelector('[data-go]').onclick = () => setTab('recs');
  });
  if (wasHidden) draw();
}
function closeSide() { selected = -1; detail = null; side = null; $('#side').hidden = true; $('#about').setAttribute('aria-expanded', 'false'); draw(); }
const link = j => `<button class="link" data-j="${j}">${esc(M.title[j])}</button>`;
function headOf(i) {
  const genres = M.genreList[i].map(g => M.genres[g]);
  const pick = Recs.weightOf(M.ids[i]), canPick = kind(i) !== 2; // the recommender knows nothing about one placed by tags
  return `<div class="head"><h2>${esc(M.title[i])}</h2><button class="icon close" aria-label="Close">${ICON.close}</button></div>
    <div class="meta"><span class="genre"><span class="sw" style="background:${colour[i]}"></span>${genres.length ? esc(genres.join(', ')) : 'No genres'}</span>${metaOf({ type: M.type[i], year: M.year[i], popularity: M.popularity[i] })}</div>
    ${!canPick ? '' : `<div class="acts"><button class="btn" data-like="1" aria-pressed="${pick > 0}">${ICON.like}Like</button><button class="btn" data-like="-1" aria-pressed="${pick < 0}">${ICON.dislike}Dislike</button></div>
    <p class="added" aria-live="polite"></p>`}`;
}
function select(i, centre) {
  selected = i; ranks = new Map(); detail = null;
  if (i < 0) { if (side === 'show') closeSide(); else draw(); return; }
  if (kind(i) === 1) {
    openSide(headOf(i) + `<p>No recommendations of its own, so it’s drawn around a related show that has them: ${link(M.at[i])}, ${M.how[i] === 'relation' ? 'through AniList’s relations (sequel, side story and so on)' : 'through a direct link in the catalogue or on AniList'}.</p>`, 'show');
  } else if (kind(i) === 2) {
    openSide(headOf(i) + `<p>No recommendations and no related show on the map, so it’s placed by its tags. That puts it in roughly the right region, not next to the right shows.</p>
      <h3>Most similar by tags</h3><p>${M.near[i].map(link).join(', ')}</p>
      <h3>Tags</h3><p>${M.tags[i].length ? M.tags[i].map(esc).join(', ') : 'None'}</p>`, 'show');
  } else { showSide(i); fetchDetail(i); }
  const v = viewport(), x = sx(i), y = sy(i);
  if (centre) centreOn(i);
  else if (x < v.x0 || x > v.x1 || y < v.y0 || y > v.y1) lookAt(M.x[i], M.y[i]); // its panel just opened over it
  draw();
}
// the side panel of one of the map's own shows
function showSide(i) {
  let around = 0; for (let k = M.inGraph; k < M.inGraph + M.related; k++) if (M.at[k] === i) around++;
  const ISLAND = { relation: 'by the shows it shares a story with', link: 'by the shows it links to', tags: 'by its tags, so only roughly' };
  const notes = [
    around ? `${num(around)} related ${around === 1 ? 'entry is' : 'entries are'} drawn around it.` : '',
    M.island?.[i] ? `Its group has no recommendations in common with the rest of the map, so the group was moved as a whole, ${ISLAND[M.island[i]]}.` : '',
  ].filter(Boolean).map(t => `<p>${t}</p>`).join('');
  const near = j => { if (!ranks.has(j)) ranks.set(j, mapRank(i, j) + 1); const r = ranks.get(j); return `<td class="n${r > 50 ? ' far' : ''}">${ordinal(r)}</td>`; };
  const votes = p => !p ? '<td class="n"></td>'
    : p.total <= 2 ? `<td class="n"><span class="thin" title="This show has only ${p.total} vote${p.total === 1 ? '' : 's'} on all its recommendations">${p.total} in all</span></td>`
    : p.votes ? `<td class="n">${num(p.votes)}</td>` : '<td class="n"><span class="thin" title="No recommendation pairs them directly: it’s reached through shows they share">indirect</span></td>';
  const partners = partnersOf(i).filter(allowed);
  const STORY_SHOWN = 15, story = detail?.story ?? [];
  openSide(headOf(i) + notes + `
    <h3>Recommended with it</h3>
    <p>Strongest first. On the map, thicker lines are stronger.</p>
    <table class="list"><thead><tr><th scope="col">Show</th><th scope="col" class="n">Nearest</th><th scope="col" class="n">Votes</th></tr></thead>
      <tbody>${partners.map(j => `<tr><td>${link(j)}</td>${near(j)}${votes(detail?.part.get(j))}</tr>`).join('')}</tbody></table>` +
    (story.length ? `
    <h3>Its other seasons and movies</h3>
    <p>Dotted on the map.</p>
    <table class="list"><thead><tr><th scope="col">Show</th><th scope="col" class="n">Nearest</th></tr></thead>
      <tbody>${story.slice(0, STORY_SHOWN).map(j => `<tr><td>${link(j)}</td>${near(j)}</tr>`).join('')}</tbody></table>
    ${story.length > STORY_SHOWN ? `<p class="more">And ${story.length - STORY_SHOWN} more.</p>` : ''}` : ''), 'show');
}
function showAbout() {
  const q = M.quality;
  openSide(`<div class="head"><h2>About this map</h2><button class="icon close" aria-label="Close">${ICON.close}</button></div>
    <p>Each dot is an anime. Shows that AniList users recommend together are pulled close, so dots near each other tend to share an audience. Size is how many people have the show on their list.</p>
    <p>The small faint dots are entries with no recommendations of their own, like specials, movies and music videos, drawn around a related show. The small squares are placed by their tags alone, so they only say roughly where.</p>
    <p>Zoom in to see the lines between each show and the ones it’s recommended with.</p>
    <p>Click a dot to see what it’s recommended with and how near those shows landed.</p>
    <h3>How well it holds</h3>
    <table class="list"><tbody>
      <tr><td>Partners among a show’s 10 nearest dots</td><td class="n">${pct(q.top10InNearest10)}</td></tr>
      <tr><td>The same for the 1,000 most popular shows</td><td class="n">${pct(q.popular.top10InNearest10)}</td></tr>
      <tr><td>Partners among its 50 nearest dots</td><td class="n">${pct(q.top10InNearest50)}</td></tr>
      <tr><td>Distance on the map against steps apart in the recommendations (rank correlation)</td><td class="n">${q.arrangement}</td></tr>
      <tr><td>Farthest partner, as a share of the distance between two random shows</td><td class="n">${q.farthest.mean}</td></tr>
    </tbody></table>
    <p>${num(M.inGraph)} shows, plus ${num(M.related)} related entries around them. Catalogue release ${esc(M.release)}.</p>
    <p class="credit">${CREDIT}</p>`, 'about');
}
$('#about').onclick = () => { if (side === 'about') closeSide(); else { selected = -1; detail = null; showAbout(); draw(); } };

function nearestDot(px, py, reach = 12) {
  let best = -1, bd = reach * reach;
  for (let i = 0; i < N; i++) { if (!visible(i)) continue; const d = (sx(i) - px) ** 2 + (sy(i) - py) ** 2; if (d < bd) { bd = d; best = i; } }
  return best;
}

// moving around: drag with a mouse, finger or pen, zoom with the wheel or two fingers
function zoom(f, x, y) { // f times larger, around a point that stays put
  f = Math.min(Math.max(view.s * f, fitS / 3), fitS * 200) / view.s;
  view.x = x - (x - view.x) * f; view.y = y - (y - view.y) * f; view.s *= f;
}
const held = new Map(); // the pointers down on the map -> [x, y]
let press = null;       // where the first one went down, until it has moved enough to be a drag
// the middle of the pointers held, and how far apart two of them are
const grip = () => { const p = [...held.values()], [a, b] = p; return b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.hypot(a[0] - b[0], a[1] - b[1])] : [...a, 0]; };
canvas.addEventListener('pointerdown', e => {
  if (held.size === 2) return;
  press = held.size ? null : [e.clientX, e.clientY];
  held.set(e.pointerId, [e.clientX, e.clientY]); canvas.setPointerCapture(e.pointerId); canvas.classList.add('dragging');
});
canvas.addEventListener('pointermove', e => {
  if (!M) return;
  if (held.has(e.pointerId)) {
    const [x0, y0, d0] = grip();
    held.set(e.pointerId, [e.clientX, e.clientY]);
    const [x, y, d] = grip();
    if (press && Math.hypot(e.clientX - press[0], e.clientY - press[1]) > (e.pointerType === 'mouse' ? 3 : 8)) press = null;
    view.x += x - x0; view.y += y - y0;
    if (d0 && d) zoom(d / d0, x, y);
    $('#tip').hidden = true; draw(); return;
  }
  if (e.pointerType !== 'mouse') return;
  const i = nearestDot(e.clientX, e.clientY), tip = $('#tip');
  if (i < 0) { tip.hidden = true; return; }
  tip.innerHTML = esc(M.title[i]) + (M.year[i] ? `<span>${M.year[i]}</span>` : '');
  tip.style.left = e.clientX + 14 + 'px'; tip.style.top = e.clientY + 14 + 'px'; tip.hidden = false;
});
canvas.addEventListener('pointerleave', () => { $('#tip').hidden = true; });
const letGo = e => {
  if (!held.delete(e.pointerId)) return;
  if (press && e.type === 'pointerup' && M) select(nearestDot(e.clientX, e.clientY, e.pointerType === 'mouse' ? 12 : 24), false);
  press = null; if (!held.size) canvas.classList.remove('dragging');
};
canvas.addEventListener('pointerup', letGo); canvas.addEventListener('pointercancel', letGo);
canvas.addEventListener('wheel', e => { e.preventDefault(); if (M) { zoom(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); draw(); } }, { passive: false });
addEventListener('resize', () => { if (started) resize(); });
$('#adult').onchange = e => { showAdult = e.target.checked; if (!M) return; legend(); if (side === 'show') select(selected); draw(); };
$('#related').onchange = e => { showRelated = e.target.checked; draw(); };
$('#tagged').onchange = async e => { showTagged = e.target.checked; if (M && showTagged) await loadTagged(); draw(); };

// finding a show on the map
searchBox($('#q'), $('#found'), {
  search: text => ask('search', text, { onMap: true, hideAdult: !showAdult }),
  row: titlesOf,
  pick: a => { select(at.get(a.id), true); $('#q').blur(); },
  none: 'No show on this map by that name',
});
