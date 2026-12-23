// a rowa2 player's profile, and everything it needs, for both pages that show one: the popup on /rowa2
// and the page of its own at /ROWA/<id>. one copy, so the two never drift apart. the page loads this
// with ?v=, and r6.js below gets the same one, so a changed r6.js comes with a changed url here too
import Chart from 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/auto/+esm';
import { decompress as zstdDecompress } from 'https://esm.sh/fzstd@0.1.1';
// helpers, where they play from, combat stats, playstyles and the rating's error, shared with the server.
// the pages' import map adds the ?v
import {
  sum, mean, median, cap, clientPlace, statLabels, DEF_LABELS, ATK_LABELS, combatDmg, combatShares, feintCounts, feintRate, hasCombatData,
  expected, START, parseLog, ratingError, STYLE_TOP, STYLE_STATS, styleVecOf, styleAvg as styleAvgOf, buildStyles
} from '/ROWA/playstyle.js';

const V = new URL(import.meta.url).searchParams.get('v') || '';

// everyone on the ranked board in the server's order, rating less its error, each with their rank on it. loadBoard fills it, the same
// array everywhere since an import is live
const players = [];
const byId = new Map();

const nowSecs = Math.floor(Date.now() / 1000);
const DAY = 86400;
const daysAgo = t => Math.max(0, Math.floor((nowSecs - t) / DAY));
// a ping's colour, the same cut everywhere one is shown
const pingClass = ms => ms <= 80 ? 'ping-good' : ms <= 150 ? 'ping-ok' : 'ping-bad';
// their fights against each other, off both logs. a kill sits in the winner's log as a win and in
// the loser's as a loss at the same second, so a fight is one time and one winner, from a's side.
// either log can still hold one the other dropped. [a's wins, b's wins, the fights newest first as { time, aWon }]
function headToHead(a, b) {
  const fights = new Map();
  for (const r of a.log?.fights || []) if (r.opp === b.id) fights.set(`${r.time}:${r.win}`, { time: r.time, aWon: r.win });
  for (const r of b.log?.fights || []) if (r.opp === a.id) fights.set(`${r.time}:${!r.win}`, { time: r.time, aWon: !r.win });
  const list = [...fights.values()].sort((x, y) => y.time - x.time);
  const aWon = list.filter(f => f.aWon).length;
  return [aWon, list.length - aWon, list];
}

// charts read the same tokens as the css
const rootStyle = getComputedStyle(document.documentElement);
const tok = name => rootStyle.getPropertyValue(name).trim();

// charts draw straight in and jump to new data, no easing, on every page that loads this
Chart.defaults.animation = false;

Chart.defaults.color = tok('--muted');
Chart.defaults.borderColor = tok('--border');
Chart.defaults.font.family = 'Archivo, system-ui, sans-serif';
Object.assign(Chart.defaults.plugins.tooltip, {
  backgroundColor: tok('--panel'), borderColor: tok('--border'), borderWidth: 1, cornerRadius: 2,
  padding: 10, titleColor: tok('--text'), bodyColor: tok('--text'), boxPadding: 4
});

// hairline at the hovered x, so a reader aims at a date and not at a 2px line
const crosshair = {
  id: 'crosshair',
  afterDatasetsDraw(chart) {
    const el = chart.tooltip?.getActiveElements()[0];
    if (!el) return;
    const { ctx, chartArea } = chart;
    ctx.save();
    ctx.strokeStyle = tok('--muted');
    ctx.beginPath();
    ctx.moveTo(el.element.x, chartArea.top);
    ctx.lineTo(el.element.x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  }
};

function parseNum(v) {
  if (v == null) return NaN;
  if (typeof v === 'number') return v;
  const s = String(v).replace(/[^\d\.\-]/g, '');
  return s === '' ? NaN : Number(s);
}

const combatVec = p => statLabels.map(k => p.flatData[`plrStats.${k}.Pct`]);
// the biggest single gap between two stat profiles
const maxDelta = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
// saturated but a bit dark, so they read heavy rather than pastel
const STAT_COLORS = ['#dcab3c', '#5697e6', '#52c47d', '#de4f4f'];

// emoteData is equipped emote ids, numbers but not stats. rating is the fight log, the number comes off
// the board, and elo is what a few saves still carry from before it
const SKIP_KEYS = new Set(['slots', 'meta', 'keybindData', 'followedIds', 'touchData', 'extra', 'flags', 'seed', 'version', 'emoteData', 'rating', 'elo']);

function flattenObject(obj, prefix = '') {
  const result = {};
  for (const key in obj) {
    if (SKIP_KEYS.has(key)) continue;

    const val = obj[key];
    const newKey = prefix ? `${prefix}.${key}` : key;
    
    if (key === 'plrStats' && Array.isArray(val)) {
      // 0-3 as a share of hits on them, 4-7 as a share of their hits
      const shares = combatShares(val);
      statLabels.forEach((lbl, i) => { result[`plrStats.${lbl}.Pct`] = shares[i]; });
      if (typeof val[8] === 'number') result['plrStats.FeintedBasic'] = val[8];
      if (typeof val[9] === 'number') result['plrStats.FeintedAbility'] = val[9];
    } else if (typeof val === 'number' || (typeof val === 'string' && isFinite(parseNum(val)))) {
      // a number saved as a string like "1500" still makes the axis list
      result[newKey] = typeof val === 'number' ? val : parseNum(val);
    } else if (typeof val === 'object' && val !== null) {
      Object.assign(result, flattenObject(val, newKey));
    }
  }
  return result;
}

const b64Bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
// a saved luau buffer's bytes: zbase64 when roblox compressed it on the way into the datastore, base64 raw
const bufBytes = buf => buf.zbase64 ? zstdDecompress(b64Bytes(buf.zbase64)) : b64Bytes(buf.base64);

// slots are json the game zstd compresses itself, inside the buffer
function decodeBuffer(bufObj) {
  if (!bufObj) return null;
  try {
    const text = new TextDecoder().decode(zstdDecompress(bufBytes(bufObj)));
    try { return JSON.parse(text); } catch { return text; }
  } catch (err) {
    return `[Decode Error: ${err.message}]`;
  }
}

// flags and talent cards are a SparseBitSet from rblxUtils: 16 bits of count, 6 bits of L,
// padded to 3 bytes, then the elias fano low bits and the unary high bits. bits are read
// lowest first, the way luau's buffer.readbits does
function decodeBitSet(bufObj) {
  let b;
  try { b = bufBytes(bufObj); } catch { return []; }
  if (b.length < 3) return [];
  const k = b[0] | b[1] << 8, L = b[2] & 63;
  const bit = i => (b[i >> 3] >> (i & 7)) & 1;
  const ids = [];
  for (let pos = 24 + k * L, high = 0; ids.length < k; pos++) {
    // truncated, no set beats a wrong one
    if (pos >= b.length * 8) return [];
    if (!bit(pos)) { high++; continue; }
    let low = 0;
    for (let j = 0; j < L; j++) low |= bit(24 + ids.length * L + j) << j;
    ids.push(high << L | low);
  }
  return ids;
}
console.assert(decodeBitSet({ base64: 'CQACIf9SrRQ=' }).join() === '9,12,18,20,23,27,31,39,42', 'bitset decode broke');

// the save's rating field, the game's fight log, see parseLog. null when it is missing or broken
function decodeLog(bufObj) {
  try { return parseLog(bufBytes(bufObj)); } catch { return null; }
}
console.assert(JSON.stringify(decodeLog({ base64: 'AgAAAAEAAADAovA810EUBAVWAAdrwAD0/w==' }).fights) ===
  '[{"opp":"1559478923","oppRating":1044,"oppFights":5,"time":1795620950,"win":true,"weight":64,"handicap":0,"before":-12}]', 'fight log decode broke');

// a fresh 20-0 against 1000s settles where 20 wins balance the 2 draws, a 21 / 22 chance a fight
console.assert(ratingError({ carried: 0, carriedWeight: 0, fights: Array(20).fill({ weight: 127, oppFights: 99, handicap: 0, oppRating: 1000 }) },
  1000 - 400 * Math.log10(1 / 21)) === 178, 'rating error broke');


// a save as the pages read it. rating is the board's number, null for anyone off the board: the save
// only holds the fight log the game solves it from. rank stays null until loadBoard puts them on it
function makePlayer(id, rating, value) {
  const v = value || {};
  const wins = parseNum(v.wins) || 0;
  const loss = parseNum(v.loss) || 0;
  const games = wins + loss;
  const winrate = games ? (wins / games) * 100 : 0;

  const meta = v.meta || {};
  const clientInfo = meta.clientInfo || 'Unknown, Unknown';
  const { os, country, flag } = clientPlace(clientInfo);
  const playtimeHrs = (meta.totalPlaytime || 0) / 3600;

  const regions = Object.entries(meta.regionsData || {}).map(([r, d]) => ({ r, t: d.playTime || 0, ping: d.ping || 0 }));
  const totalRegionTime = sum(regions.map(x => x.t));
  // most hours, unless a ping pick below replaces it
  let primaryRegion = regions.reduce((a, x) => x.t > a.t ? x : a, { r: 'Unknown', t: 0 }).r;

  // an Unknown region drags the ping average toward a number that means nothing.
  // only fall back to it when its all the player has.
  const withPing = regions.filter(x => x.ping > 0);
  const known = withPing.filter(x => !isUnknownSeg(x.r));
  const pingFrom = known.length ? known : withPing;
  const pingTime = sum(pingFrom.map(x => x.t));
  const weightedPing = pingTime > 0 ? Math.round(sum(pingFrom.map(x => x.ping * x.t)) / pingTime) : 0;

  // home region is the best ping, not the most hours. the 10% floor stops one brief session deciding it
  const best = known.filter(x => !totalRegionTime || x.t >= totalRegionTime * 0.10)
    .reduce((a, x) => !a || x.ping < a.ping ? x : a, null);
  if (best) {
    primaryRegion = best.r;
    // nobody feels 10ms, so hours break a near tie
    const alt = known.filter(x => x !== best && x.ping - best.ping <= 10 && x.t > best.t * 2)
      .reduce((a, x) => !a || x.t > a.t ? x : a, null);
    if (alt) primaryRegion = alt.r;
  }

  const hasValidCombatData = hasCombatData(v.plrStats);

  const flatData = flattenObject(v);
  if (rating != null) flatData.rating = rating;
  flatData._calcWinrate = winrate;
  flatData._calcTotalGames = games;
  if (weightedPing > 0) flatData._calcWeightedPing = weightedPing;

  // per 100 attacks thrown, see feintRate
  const feints = feintCounts(v.plrStats);
  const rate = feintRate(v.plrStats);
  if (rate !== undefined) {
    flatData._calcFeintRate = rate;
    flatData._calcFeintBasicPct = feints.fb / feints.total * 100;
  }

  // raw first/last timestamps plot as unix seconds, the day counts say the same thing readably
  if (meta.first) flatData._calcAccountAgeDays = daysAgo(meta.first);
  if (meta.last) flatData._calcDaysSinceLastSeen = daysAgo(meta.last);

  const log = decodeLog(v.rating);
  const err = rating != null ? ratingError(log, rating) : null;
  if (err) flatData._calcRatingError = err;

  return {
    id, rank: null, rating, winrate, wins, loss, clientInfo, os, country, flag, primaryRegion, weightedPing, playtimeHrs, hasValidCombatData,
    dmg: Array.isArray(v.plrStats) ? combatDmg(v.plrStats) : null, feints,
    decodedSlots: decodeBuffer(v.slots),
    decodedFlags: decodeBitSet(v.flags),
    log, err,
    flatData, raw: v, synthesized: []
  };
}

// the board into players and byId, best first. throws when the board can't be had
async function loadBoard() {
  // { id, rating, value } with value the save, null when the server could not get it
  const res = await fetch('/api/rowa/board');
  if (!res.ok) throw new Error('fetch failed ' + res.status);
  for (const { id, rating, value } of await res.json()) players.push(makePlayer(id, rating, value));
  players.forEach((p, i) => { p.rank = i + 1; byId.set(p.id, p); });
  synthesizeMissingData();
  styles = buildStyles(players, styleVec);
}

function synthesizeMissingData() {
  const features = ['rating', 'winrate', 'playtimeHrs'];
  const minMax = {};
  
  features.forEach(f => {
    const vals = players.map(p => p[f]).filter(v => typeof v === 'number' && isFinite(v));
    minMax[f] = { min: Math.min(...vals), max: Math.max(...vals) };
  });

  const getVec = p => features.map(f => {
    const { min, max } = minMax[f];
    return max === min ? 0 : (p[f] - min) / (max - min);
  });

  const validVecs = players.filter(p => p.weightedPing > 0).map(p => ({ vec: getVec(p), ping: p.weightedPing }));
  if (!validVecs.length) return;

  // median ping of the 5 players nearest on rating, win rate and hours
  for (const p of players) {
    if (p.weightedPing > 0) continue;
    const tVec = getVec(p);
    const nearest = validVecs
      .map(v => ({ d: sum(v.vec.map((x, i) => (x - tVec[i]) ** 2)), ping: v.ping }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 5);
    p.weightedPing = Math.round(median(nearest.map(c => c.ping)));
    p.flatData._calcWeightedPing = p.weightedPing;
    p.synthesized.push('weightedPing');
  }
}

// roblox usernames. ids are what the datastore gives us, nobody wants to read those.
const nameMap = {};

function playerLabel(id) {
  return nameMap[id] || id;
}

// anything rendered before names landed carries data-uid, swap the id for the name
function applyNames() {
  document.querySelectorAll('[data-uid]').forEach(el => {
    if (nameMap[el.dataset.uid]) el.textContent = nameMap[el.dataset.uid];
  });
}

// stand in when a full body render is missing
const thumbs = {};
const thumbUrl = id => thumbs[id] ??= fetch(`/api/roblox-thumb/${id}`)
  .then(r => r.ok ? r.json() : null)
  .then(d => d && d.imageUri)
  .catch(() => null);

let r6;
const loadR6 = () => (r6 ??= import(`/ROWA/r6.js?v=${V}`));

// roblox's own full body png, cropped to the figure. a headshot beats an empty block when roproxy is having a moment
const flats = {};
const flatFigure = id => (flats[id] ??= fetch(`/api/roblox-avatars?ids=${id}`)
  .then(r => r.ok ? r.json() : {})
  .catch(() => ({}))
  .then(m => m[id] || thumbUrl(id))
  .then(src => loadR6().then(m => m.trimmed(src), () => src)));

// how each place renders a body. the podium shares one scale so a big hat stands taller
// instead of shrinking the body, 100px a stud covers its ~50 css px on a 2x screen
const LOOKS = { tile: {}, podium: { stud: 100, shadows: true } };

// posed 3d r6 first, the flat png if the rig route is off or anything in it breaks
const figures = {};
const figure = (id, look = 'tile') => (figures[`${id}:${look}`] ??= loadR6()
  .then(m => m.renderR6(id, LOOKS[look]))
  .catch(err => { console.warn('r6 fell back to png', id, err); return null; })
  .then(src => src || flatFigure(id)));

// runs fn the first time el comes into view
const onceVisible = (el, fn, opts) => new IntersectionObserver((entries, io) => {
  if (!entries[0].isIntersecting) return;
  io.disconnect();
  fn();
}, opts).observe(el);

// fills once the section is close, a chapter of r6 renders up front would slow the first paint
const fillWhenNear = el => onceVisible(el, () => fillFigures(el), { rootMargin: '400px' });

// every img[data-body] under root
function fillFigures(root, look) {
  root.querySelectorAll('img[data-body]').forEach(img => figure(img.dataset.body, look).then(src => {
    if (!src) return;
    img.src = src;
    img.hidden = false;
  }));
}

// one request for the whole page, the server batches upstream and caches. an id already asked about
// is not asked again, a profile opened mid-load or a deleted account would otherwise repeat it
const asked = new Set();
async function loadNames(ids) {
  const missing = [...new Set(ids)].filter(id => !nameMap[id] && !asked.has(id));
  if (!missing.length) return false;
  missing.forEach(id => asked.add(id));

  try {
    const res = await fetch('/api/roblox-users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: missing })
    });
    if (!res.ok) throw new Error(res.status);
    Object.assign(nameMap, await res.json());
    return true;
  } catch (err) {
    // names are a nicety, ids still render fine without them. a failed ask can be tried again
    console.warn('name lookup failed', err);
    missing.forEach(id => asked.delete(id));
    return false;
  }
}

// headshot urls by id, { id: url }. a request per 100 ids (the route's most) and not one a player: the site
// allows 30 api calls a half minute, and a headshot each had a reload getting 429s. an id is only asked once
const heads = {};
function headshots(ids) {
  ids = [...new Set(ids.map(String))];
  const want = ids.filter(id => !(id in heads));
  for (let i = 0; i < want.length; i += 100) {
    const part = want.slice(i, i + 100);
    const job = fetch(`/api/roblox-avatars?kind=headshot&ids=${part.join(',')}`).then(r => r.ok ? r.json() : {}).catch(() => ({}));
    for (const id of part) heads[id] = job.then(m => m[id]);
  }
  return Promise.all(ids.map(id => heads[id])).then(urls => Object.fromEntries(ids.map((id, i) => [id, urls[i]])));
}

// ---- player highlights ----
// metric, label, and whether a high value is the good end. high: which end rank 1 sits at,
// top/bottom name each end so "1st" has a direction
const RANKED = [
  { key: 'rating',   label: 'rating',       high: true,  top: 'highest', bottom: 'lowest', get: p => p.rating },
  // zero wins / zero win rate is not worth a line, it just reads as piling on
  { key: 'wins',     label: 'wins',         high: true,  top: 'most',    bottom: 'fewest', hideZero: true, get: p => p.wins },
  { key: 'winrate',  label: 'win rate',     high: true,  top: 'highest', bottom: 'lowest', hideZero: true, get: p => p.winrate, fmt: v => v.toFixed(1) + '%' },
  { key: 'games',    label: 'games played', high: true,  top: 'most',    bottom: 'fewest', get: p => p.wins + p.loss },
  { key: 'playtime', label: 'hours played', high: true,  top: 'most',    bottom: 'fewest', get: p => p.playtimeHrs, fmt: v => v.toFixed(1) + 'h' },
  // most losses is the notable end, and fewest losses is not an achievement worth listing
  { key: 'loss',     label: 'losses',       high: true,  top: 'most',    bottom: null,     get: p => p.loss },
  { key: 'ping',     label: 'ping',         high: false, top: 'lowest',  bottom: 'highest', get: p => p.weightedPing, fmt: v => Math.round(v) + 'ms' },

  // style, not skill, so bottom is null. feinting less than everyone is not a flaw.
  { key: 'feintRate', label: 'feints per 100 attacks', high: true, top: 'most', bottom: null,
    get: p => p.flatData['_calcFeintRate'], fmt: v => v.toFixed(1) },

  // shares of the players own total, so top means leaning on that option most, not playing more.
  // `only` keeps zeroed players out. good: true is the flattering end, damage is what got
  // past parry/block/dodge so a high share is bad
  ...[
    ['Parried',     'parried %',      true],
    ['Blocked',     'blocked %',      true],
    ['Dodged',      'dodged %',       true],
    ['DamageTaken', 'damage taken %', false],
    ['ParriedBy',   'parried by %',   false],
    ['BlockedBy',   'blocked by %',   false],
    ['DodgedBy',    'dodged by %',    false],
    ['DamageDealt', 'damage dealt %', true]
  ].map(([stat, label, good]) => ({
    key: stat, label,
    high: good,
    top: good ? 'highest' : 'lowest',
    bottom: good ? 'lowest' : 'highest',
    only: hasCombatVolume,
    get: p => p.flatData[`plrStats.${stat}.Pct`],
    fmt: v => v.toFixed(1) + '%'
  }))
];

// hasValidCombatData only means "not all zero". 1000 each way is about the lower quartile
const MIN_COMBAT_DMG = 1000;

function hasCombatVolume(p) {
  return !!p.dmg && sum(p.dmg.slice(0, 4)) >= MIN_COMBAT_DMG && sum(p.dmg.slice(4)) >= MIN_COMBAT_DMG;
}

// beside a rating wherever there is room, see ratingError
const pm = p => p.err ? `<span class="pm" title="give or take, how sure the game is of this rating">±${p.err}</span>` : '';

// a quarter of the board, capped at most. it is what "top ten" and "bottom three" shrink to while the board
// is too small for ten to mean anything, and how many players the combat slider averages
const quarter = (n, most) => Math.min(most, Math.ceil(n / 4));

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// rank 1 is always the good end of the metric
function rankPlayer(me, pool) {
  const out = [];
  for (const m of RANKED) {
    if (m.only && !m.only(me)) continue;
    const mine = m.get(me);
    if (!isFinite(mine)) continue;
    if (m.hideZero && mine === 0) continue;

    const from = m.only ? pool.filter(m.only) : pool;
    const vals = from.map(m.get).filter(isFinite);
    if (vals.length < 2) continue;

    const better = vals.filter(v => m.high ? v > mine : v < mine).length;
    const rank = better + 1;
    // ties share a rank, so first place is only worth a crown when nobody matches it
    const sharing = vals.filter(v => v === mine).length;
    const avg = mean(vals);
    const fmt = m.fmt || (v => Math.round(v).toLocaleString());

    out.push({
      label: m.label, top: m.top, bottom: m.bottom, high: m.high,
      rank, total: vals.length, value: mine, avg,
      sole: rank === 1 && sharing === 1,
      pct: rank / vals.length,
      beatsAvg: m.high ? mine > avg : mine < avg,
      text: fmt(mine), avgText: fmt(avg)
    });
  }
  return out;
}

function renderFeints(p) {
  const el = $('pfFeints');
  const { fb, fa, total, attacks } = p.feints;
  if (!total) { el.hidden = true; return; }
  const games = p.wins + p.loss;

  // per attack is cleanest, per game is the fallback for players with no counts
  let rate;
  if (attacks > 0) {
    const per = attacks / total;
    rate = per >= 1 ? `1 every ${per.toFixed(1)} attacks` : `${(total / attacks).toFixed(1)} per attack`;
  } else if (games > 0) {
    rate = `${(total / games).toFixed(1)} per game`;
  } else {
    rate = `${total.toLocaleString()} total`;
  }

  const bPct = fb / total * 100;
  // round once and derive the other, else 87.5 and 12.5 both round up and print 101%
  const bShown = Math.round(bPct);
  el.hidden = false;
  el.innerHTML = `
    <div class="feint-head"><span>Feints</span><b>${rate}</b></div>
    <div class="fs-bar">
      <span style="width:${bPct}%;background:#a9a396" title="basic ${fb.toLocaleString()}"></span>
      <span style="width:${100 - bPct}%;background:#5f5a52" title="ability ${fa.toLocaleString()}"></span>
    </div>
    <div class="fs-key">
      <span>${bShown}% basic</span>
      <span>${100 - bShown}% ability</span>
    </div>`;
}

// one key reads for both sides of a split, hovering a segment gives its exact name.
// the bars keep their spans so widths slide between players
const keyHtml = labels => labels.map((l, i) => `<span><i style="background:${STAT_COLORS[i]}"></i>${l}</span>`).join('');
const SPLIT_KEY = keyHtml(['Parried', 'Blocked', 'Dodged', 'Landed']);

function fillCombatBar(el, vals, labels) {
  if (!el.children.length) el.innerHTML = labels.map((_, i) => `<span style="background:${STAT_COLORS[i]}"></span>`).join('');
  const total = sum(vals);

  [...el.children].forEach((s, i) => {
    const pct = total ? vals[i] / total * 100 : 0;
    s.style.width = pct + '%';
    s.textContent = pct >= 8 ? Math.round(pct) + '%' : '';
    s.title = `${labels[i]}: ${Math.round(vals[i]).toLocaleString()} dmg (${pct.toFixed(1)}%)`;
  });
}

function renderCombat(p) {
  const section = $('pfCombat');
  if (!p.dmg?.some(Boolean)) { section.hidden = true; return; }

  section.hidden = false;
  fillCombatBar($('pfDef'), p.dmg.slice(0, 4), DEF_LABELS);
  fillCombatBar($('pfAtk'), p.dmg.slice(4), ATK_LABELS);
  renderFeints(p);
  const sim = $('pfSimilar');
  sim.innerHTML = similarList(p);
  fillFigures(sim);
}

// how often and which kind, both roughly 0-100 so they join the same max delta measure
function feintMetrics(p) {
  const { fb, total, attacks } = p.feints;
  if (!total || !attacks) return null;
  return { per100: total / attacks * 100, basicPct: fb / total * 100 };
}

// same max delta measure the side panel uses, but matched against this player
// instead of the slider profile
function similarPlayers(me, n = 4) {
  if (!me.hasValidCombatData) return [];
  const mine = combatVec(me);
  const myFeints = feintMetrics(me);

  return players
    .filter(p => p.hasValidCombatData && p.id !== me.id)
    .map(p => {
      // only compare feints when both sides have them, otherwise a player with no
      // feint data would be scored as maximally different rather than unknown
      const theirs = myFeints && feintMetrics(p);
      const delta = theirs
        ? maxDelta([...combatVec(p), theirs.per100, theirs.basicPct], [...mine, myFeints.per100, myFeints.basicPct])
        : maxDelta(combatVec(p), mine);
      return { p, delta };
    })
    .sort((a, b) => a.delta - b.delta)
    .slice(0, n);
}

// avatar tile, fillFigures paints the body in once it is on the page
const playerTile = (p, extra = '', cls = 'sim') => `<button type="button" class="${cls}" data-pid="${p.id}">
    <span class="fig"><img alt="" data-body="${p.id}" hidden></span>
    <span class="sim-name" data-uid="${p.id}">${playerLabel(p.id)}</span>
    <span class="muted">${p.rating} rating</span>
    ${extra && `<span class="sim-delta">${extra}</span>`}
  </button>`;

function similarList(me) {
  const hits = similarPlayers(me, 4);
  if (!hits.length) return '';

  return `<div class="similar">
    <div class="similar-title">Fights most like</div>
    <div class="sim-grid">${hits.map(h => playerTile(h.p, `within ${h.delta.toFixed(1)}%`)).join('')}</div>
  </div>`;
}

// Windows/MacOS/Linux vs Android/iOS, so a phone player can win something even when
// there are only a couple of them
const DEVICE_CLASS = { Windows: 'PC', MacOS: 'PC', Linux: 'PC', Android: 'mobile', iOS: 'mobile' };

const isUnknownSeg = s => !s || /^unknown$/i.test(String(s).trim());

function regionTable(p) {
  const rd = p.raw.meta?.regionsData || {};
  const rows = Object.keys(rd)
    .filter(name => !isUnknownSeg(name))
    .map(name => ({ name, hrs: (rd[name].playTime || 0) / 3600, ping: rd[name].ping || 0 }))
    .filter(r => r.hrs > 0 || r.ping > 0)
    .sort((a, b) => b.hrs - a.hrs);
  // home is the best ping and not the most hours, so it is not always the top row
  const where = [
    !isUnknownSeg(p.primaryRegion) && `plays from ${esc(p.primaryRegion)}`,
    !isUnknownSeg(p.os) && `on ${esc(p.os)}`
  ].filter(Boolean).join(' ');

  if (!rows.length && !where) return '';
  const most = rows[0]?.hrs || 1;

  return `<div class="hl-group"><h3>Regions</h3>${where && `<div class="small hl-lead">${cap(where)}</div>`}${rows.map(r => `
    <div class="reg-row">
      <span>${esc(r.name)}</span>
      <span class="reg-bar"><span style="width:${r.hrs / most * 100}%"></span></span>
      <span class="muted">${r.hrs.toFixed(1)}h</span>
      <span class="reg-ping ${r.ping ? pingClass(r.ping) : 'muted'}">${r.ping ? r.ping + 'ms' : 'n/a'}</span>
    </div>`).join('')}</div>`;
}

// rating ranked inside a slice of the pool. these are category awards rather than claims
// about the whole field, so the group size is always printed alongside.
function segmentAwards(me, pool) {
  const out = [];
  const key = q => String(q || '').trim().toLowerCase();

  const seen = new Set();

  const add = (seg, segOf) => {
    if (isUnknownSeg(seg)) return;
    const group = pool.filter(q => key(segOf(q)) === key(seg));
    if (group.length < 3) return;              // top of two is not an award

    // a segment holding most of the pool just restates the global rank
    if (group.length > pool.length * 0.6) return;

    // platform and device class often cover the same people, only award it once
    const members = group.map(q => q.id).sort().join(',');
    if (seen.has(members)) return;
    seen.add(members);

    const rank = group.filter(q => q.rating > me.rating).length + 1;
    if (rank > 3) return;

    const sharing = group.filter(q => q.rating === me.rating).length;
    out.push({
      label: `rating in ${esc(seg)}`, top: 'highest', bottom: null, high: true,
      rank, total: group.length,
      sole: rank === 1 && sharing === 1,
      pct: rank / group.length, beatsAvg: false,
      text: me.rating.toLocaleString(), avgText: ''
    });
  };

  add(me.primaryRegion, q => q.primaryRegion);
  add(me.os, q => q.os);

  const dev = DEVICE_CLASS[me.os];
  if (dev) add(dev, q => DEVICE_CLASS[q.os]);

  return out;
}

// places on the board, so only for someone on it. a player off it is not held against the ranked ones
function buildHighlights(p) {
  if (!p.rank) return regionTable(p);
  const ranks = rankPlayer(p, players);

  // top ten or top 10%, a percentage alone only reaches rank 4 on a small pool. outright wins lead,
  // then shared firsts, then the rest
  const best = ranks.filter(r => r.rank <= quarter(r.total, 10) || r.pct <= 0.1)
    .concat(segmentAwards(p, players))
    .sort((a, b) => (b.sole - a.sole) || a.rank - b.rank || a.pct - b.pct);
  const worst = ranks.filter(r => r.bottom && !best.includes(r) && (r.rank > r.total - quarter(r.total, 3) || r.pct >= 0.9))
    .sort((a, b) => b.rank - a.rank);
  // 15 metrics means this bucket can get long, keep it to the strongest few
  const okay = ranks.filter(r => !best.includes(r) && !worst.includes(r) && r.beatsAvg)
    .sort((a, b) => a.pct - b.pct)
    .slice(0, 6);

  // rank 1 is whichever end `top` names, so say the word instead of a bare ordinal
  const topRow = r => `<div class="hl-row${r.sole ? ' sole' : ''}">
      <span>${r.sole ? `<span title="first and the only one">${CROWN}</span>` : ''}${ordinal(r.rank)} ${r.top} ${r.label} <span class="muted">${r.text}</span></span>
      <span class="rank">of ${r.total}</span>
    </div>`;

  const bottomRow = r => `<div class="hl-row">
      <span>${ordinal(r.total - r.rank + 1)} ${r.bottom} ${r.label} <span class="muted">${r.text}</span></span>
      <span class="rank">of ${r.total}</span>
    </div>`;

  // beating the average means sitting BELOW it on damage taken, ping and the "by" stats
  const okayRow = r => `<div class="hl-row">
      <span>${r.label} <span class="muted">${r.text}</span></span>
      <span class="rank">${r.high ? 'above' : 'below'} the ${r.avgText} average</span>
    </div>`;

  const one = best[0];
  const name = playerLabel(p.id);
  // "top 60%" off 3rd of 5 reads like a dig, so past a quarter the rows speak for themselves
  const lead = !one ? ''
    : one.sole ? `${name} has the ${one.top} ${one.label} here, outright. Nobody else even matches it.`
    : one.rank === 1 ? `${name} is tied for the ${one.top} ${one.label} here.`
    : one.pct <= 0.25 ? `Top ${Math.max(1, Math.round(one.pct * 100))}% for ${one.top} ${one.label}.`
    : '';
  const group = (title, rows, intro = '') => rows.length ? `<div class="hl-group"><h3>${title}</h3>${intro}${rows.join('')}</div>` : '';

  let html = group('Highlights', best.map(topRow), lead && `<div class="small hl-lead">${lead}</div>`) +
    group('Not so much', worst.map(bottomRow)) +
    group('Better than average', okay.map(okayRow));

  if (!html) html = `<div class="hl-empty">Not enough data on this player to compare.</div>`;

  html += regionTable(p);

  // combat bars live in renderCombat, out of here so they can slide between players
  return html;
}

let figToken = 0, stopSpin = null;
// a closed profile stops turning, and one still loading never starts
function stopFigure() {
  figToken++;
  stopSpin?.();
  stopSpin = null;
}

// the biggest figure on the page, live so it can spin. the flat png when there is no rig, which is
// everyone off the board. decoration, never block the profile on it
async function loadFigure(p) {
  const fig = $('pfFigure'), spin = $('pfSpin');
  stopFigure();
  const mine = figToken;
  fig.hidden = spin.hidden = true;
  fig.removeAttribute('src');

  try {
    // the head has already put the rank's metal on the box
    const stop = await (await loadR6()).turntable(p.id, spin, getComputedStyle(spin).getPropertyValue('--metal').trim());
    // jumping between players starts several of these, only the newest may show
    if (mine !== figToken) return stop();
    stopSpin = stop;
    spin.setAttribute('aria-label', playerLabel(p.id));
    spin.hidden = false;
  } catch (err) {
    console.warn('turntable fell back to png', p.id, err.message);
    const src = await flatFigure(p.id);
    if (mine !== figToken || !src) return;
    fig.onerror = () => { fig.hidden = true; };
    fig.src = src;
    fig.alt = playerLabel(p.id);
    fig.hidden = false;
  }
}

// board position and the basics, so nobody has to dig through highlights for their rating
function renderProfileHead(p) {
  const { rank } = p;
  const box = $('pf');
  const top = rank && rank <= 3;
  box.classList.remove('rank-1', 'rank-2', 'rank-3');
  if (top) box.classList.add(`rank-${rank}`);
  $('pfFigure').parentElement.classList.toggle('laurel', top);

  // off the board the game still has a rating for them, it just isn't listed until enough rated
  // fights. a save with no log at all predates ratings (version 53) and they haven't been back since
  const fights = p.log?.results || 0;
  $('pfSub').innerHTML = rank ? `Ranked <b>${ordinal(rank)}</b>`
    : !p.raw.rating ? 'Not on the ranked board, last played before ratings came in'
    : fights ? `Not on the ranked board yet, ${fights} rated ${fights === 1 ? 'fight' : 'fights'} so far`
    : 'Not on the ranked board yet, no rated fights so far';

  const stat = (v, label, cls = '') => `<div class="pf-stat ${cls}"><b>${v}</b><span>${label}</span></div>`;
  const guessedPing = p.synthesized.includes('weightedPing');
  $('pfStats').innerHTML =
    (rank ? stat(p.rating + pm(p), 'rating', 'rating') : '') +
    stat(`${p.wins}–${p.loss}`, 'wins–losses') +
    stat(p.winrate.toFixed(1) + '%', 'win rate') +
    stat(p.playtimeHrs.toFixed(1) + 'h', 'played') +
    (p.weightedPing ? stat(p.weightedPing + 'ms', guessedPing ? 'ping, estimated' : 'ping') : '');
}

// ---- rating history, off the fight log ----
// a death to three attackers is three records with one time and one rating going in, so one step
function ratingSteps(p) {
  // a version 1 log has no ratings going in, the game fills them in on the player's next join
  if (!(p.log?.version >= 2)) return [];
  const steps = [];
  for (const r of p.log.fights) {
    const last = steps.at(-1);
    if (last && last.time === r.time && last.before === r.before) last.vs.push(r);
    else steps.push({ time: r.time, before: r.before, vs: [r] });
  }
  return steps;
}

const dayFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const whenFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const oppName = id => id === '0' ? 'someone anonymous' : playerLabel(id);

// the log holds the rating going into each fight, so the line steps through those and ends on the
// board's number, which is where the last fight left them. off the board there is no such number,
// so the line stops going into their last fight
let ratingChart = null;
function renderRating(p) {
  const section = $('pfRating');
  const steps = ratingSteps(p);
  section.hidden = steps.length < 2;
  if (section.hidden) return;

  const ranked = !!p.rank;
  const points = steps.map((s, i) => ({ x: i, y: s.before, s }));
  if (ranked) points.push({ x: steps.length, y: p.rating });
  const won = steps.filter(s => s.vs.some(r => r.win)).length;
  const change = points.at(-1).y - steps[0].before;
  const from = dayFmt.format(steps[0].time * 1000);
  // the game keeps 64 fights and 8 against any one opponent, so this is not every fight since then
  $('pfRatingNote').textContent = (ranked ? `${change >= 0 ? 'Up' : 'Down'} ${Math.abs(change)} since ${from}`
    : `From ${steps[0].before} on ${from} to ${points.at(-1).y} going into their last fight`) +
    `, with ${won} won and ${steps.length - won} lost of the ${steps.length} fights the game still keeps.`;

  // opponents off the board have no name yet. the tooltip reads nameMap as it opens, so no redraw
  loadNames(steps.flatMap(s => s.vs.map(r => r.opp)).filter(id => id !== '0'));

  if (ratingChart) {
    ratingChart.data.datasets[0].data = points;
    ratingChart.update();
    return;
  }
  const who = list => list.map(r => `${oppName(r.opp)} (${r.oppRating})`).join(', ');
  ratingChart = new Chart($('pfRatingChart'), {
    type: 'line',
    data: { datasets: [{ data: points, borderColor: tok('--series-1'), backgroundColor: tok('--series-1') }] },
    plugins: [crosshair],
    options: {
      responsive: true, maintainAspectRatio: false,
      elements: { point: { radius: 0, hoverRadius: 4, hoverBorderWidth: 2, hoverBorderColor: tok('--bg') }, line: { borderWidth: 2, borderJoinStyle: 'round' } },
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          displayColors: false,
          callbacks: {
            title: ([c]) => c.raw.s ? whenFmt.format(c.raw.s.time * 1000) : 'Now',
            label: ({ raw: { s, y } }) => {
              if (!s) return `${y}`;
              const beat = s.vs.filter(r => r.win), lost = s.vs.filter(r => !r.win);
              return [`${y} going in`, beat.length && `beat ${who(beat)}`, lost.length && `lost to ${who(lost)}`].filter(Boolean);
            }
          }
        }
      },
      // fight order rather than time, a night of thirty fights would otherwise be one vertical smear
      scales: {
        x: { type: 'linear', display: false },
        y: { grid: { color: 'rgba(255,255,255,0.03)' } }
      }
    }
  });
}

const CROWN = '<svg class="crown" viewBox="0 0 34 22" aria-hidden="true"><path fill="currentColor" d="M2 5l8 7 7-11 7 11 8-7-3 17H5z"/></svg>';

// "UnitedStates" or "bloodChain" from the game into words, anything but letters and digits dropped first
const words = s => String(s || '').replace(/\W/g, '').replace(/^./, c => c.toUpperCase()).replace(/([a-z])([A-Z])/g, '$1 $2');

// ---- playstyles, worked out in playstyle.js ----
const styleVec = p => styleVecOf(p.raw.plrStats);
const styleAvg = list => styleAvgOf(list, styleVec);
// loadBoard works it out once the board is in. null on a board too small to split
let styles = null;
// the playstyle group a player falls in, undefined when there is none
const styleOf = p => styles?.groups[styles.groupOf(p)];

function renderStyleLine(p) {
  const el = $('pfStyle');
  const s = styleOf(p);
  el.hidden = !s;
  if (!s) return;
  const mates = s.top.filter(q => q !== p).slice(0, 2);
  el.innerHTML = `Playstyle: <b>${s.title}</b> (${s.traits})` +
    (mates.length ? `, like ${mates.map(q => `<span data-uid="${q.id}">${playerLabel(q.id)}</span>`).join(' and ')}` : '');
}

// draft tiers from lowest to highest, coloured by the --tier-s in rowa.css. one the game adds later is dark grey till its there
const TIERS = ['common', 'rare', 'epic', 'ultimate'];
const tierColor = t => tok(`--tier-${t}`) || tok('--context');

// card and weapon names, and what cards and abilities do and their tier, come off the game's registries on github, through the server's cache
const info = { cards: {}, abilities: {}, weapons: {} };
const infoReady = Promise.all(Object.keys(info).map(k =>
  fetch('/api/rowa/' + k).then(r => r.ok ? r.json() : {}).catch(() => ({})).then(d => { info[k] = d; })));

// the module names words() can't tidy up on its own
const WEAPON_LABELS = { StarkAxe2: 'Stark Axe', bostaff: 'Bo Staff' };

// fav is [power on their share, floor under everyone else's] for favorites, see there. weapons have their own, favoriteWeapon
const LOADOUTS = {
  abilities: {
    one: 'ability', many: 'abilities', noun: 'hotbars', axis: 'Hotbars carrying it', fav: [0.25, 0.3],
    // id 3 is an ability, the other hotbar keys hold the weapon
    items: slot => (slot?.hotbar?.s || []).filter(([, h]) => h?.id === 3 && h.name)
      .map(([, h]) => ({ name: words(h.name), tier: info.abilities[h.name]?.tier || 'common', desc: info.abilities[h.name]?.desc }))
  },
  talents: {
    one: 'talent', many: 'talents', noun: 'characters', axis: 'Characters holding it', fav: [1, 0.5],
    // an id the registry no longer has still counts, named the way the game names it
    items: slot => decodeBitSet(slot?.cards).map(id => ({ name: info.cards[id]?.name || `unknown #${id}`, tier: info.cards[id]?.tier || 'common', desc: info.cards[id]?.desc }))
  },
  weapons: {
    one: 'weapon', many: 'weapons', noun: 'characters', axis: 'Characters wielding it',
    // id 2 is a weapon and wl marks a wielded one, the rest are only carried. two of the same count once
    items: slot => [...new Set([...(slot?.hotbar?.s || []), ...(slot?.inventory?.s || [])].filter(([, h]) => h?.id === 2 && h.wl).map(([, h]) => h.wId))]
      .map(id => { const n = info.weapons[id]?.name; return { name: n ? WEAPON_LABELS[n] || words(n) : `unknown #${id}`, tier: 'common' }; })
  }
};

// ---- favorites, what a player runs more than everyone else does ----
// share of their characters with each item, each counted by its wins over its losses, so the builds
// they actually win with lead
function loadoutShares(p, kind) {
  const built = (Array.isArray(p.decodedSlots) ? p.decodedSlots : [])
    .map(s => ({ items: LOADOUTS[kind].items(s), w: Math.max(0, (s.wins || 0) - (s.loss || 0)) + 1, games: (s.wins || 0) + (s.loss || 0) }))
    .filter(c => c.items.length);
  const total = sum(built.map(c => c.w)), out = new Map();
  for (const c of built) {
    for (const item of c.items) {
      const a = out.get(item.name) || out.set(item.name, { ...item, share: 0, games: 0 }).get(item.name);
      a.share += c.w / total;
      a.games += c.games;
    }
  }
  return out;
}

// every share summed over everyone who has any, so a player can be held against the rest
const pooled = {};
function pooledShares(kind) {
  if (pooled[kind]) return pooled[kind];
  const all = players.map(p => loadoutShares(p, kind)).filter(m => m.size), sums = new Map();
  for (const m of all) for (const [name, a] of m) sums.set(name, (sums.get(name) || 0) + a.share);
  return (pooled[kind] = { sums, people: all.length });
}

// plain frequency hands everyone the same staples, so it is their share over everyone else's.
// the power on their share stops a pick they barely run winning on rarity alone, the floor
// caps how much rarity counts. abilities lean on rarity, talents barely, half the players
// hold haki. avy: fitted by hand on ~30 players so ballistic gets prediction and toshi
// counter, blaze blood chain and andrik haki and frontliner, with the fewest one off picks.
// refit as it grows
// someone off the board is not in the sums, so everyone else is the whole board
function favorites(p, kind, n = 4) {
  const { sums, people } = pooledShares(kind), [power, floor] = LOADOUTS[kind].fav;
  const shares = loadoutShares(p, kind), mine = p.rank ? 1 : 0;
  return [...shares.values()]
    .map(a => {
      const others = ((sums.get(a.name) || 0) - a.share * mine) / Math.max(1, people - mine);
      return { ...a, others, score: a.share ** power / (others + floor) };
    })
    .sort((x, y) => y.score - x.score)
    .slice(0, n);
}

// the weapon they've had the most fights with. a character wields one, so there are no staples to hold it
// against like favorites does. a save only marks what is wielded now, so every fight a character ever had
// counts for that weapon, and the few wielding several split theirs between them
function favoriteWeapon(p) {
  const fights = new Map();
  let total = 0;
  for (const s of Array.isArray(p.decodedSlots) ? p.decodedSlots : []) {
    const games = (s.wins || 0) + (s.loss || 0), wielded = LOADOUTS.weapons.items(s);
    if (!games || !wielded.length) continue;
    total += games;
    for (const { name } of wielded) fights.set(name, (fights.get(name) || 0) + games / wielded.length);
  }
  const [name, n] = [...fights].sort((a, b) => b[1] - a[1])[0] || [];
  return name && { name, share: n / total };
}

// one pick, what it does and anything else worth knowing on hover. rare and up keep their chart colour
const itemTag = (a, one, ...more) => {
  const tier = a.tier && a.tier !== 'common';
  const why = [tier && `${cap(a.tier)} ${one}`, a.desc, ...more].filter(Boolean).join('\n');
  return `<span class="fav"${tier ? ` style="border-color:${tierColor(a.tier)}"` : ''}${why ? ` title="${esc(why)}"` : ''}>${esc(a.name)}</span>`;
};
const tagRow = (title, tags) => tags.length ? `<div class="fav-row"><span class="cbar-title">${title}</span><div>${tags.join('')}</div></div>` : '';

async function renderFavorites(p) {
  await infoReady;
  if (current !== p) return;
  const pct = v => Math.round(v * 100) + '%';
  const row = (kind, title) => tagRow(title, favorites(p, kind).map(a =>
    itemTag(a, LOADOUTS[kind].one, `${pct(a.share)} of their builds, ${pct(a.others)} for everyone else`)));
  const wep = favoriteWeapon(p);
  const rows = tagRow('Weapon', wep ? [itemTag(wep, 'weapon', `${pct(wep.share)} of their fights`)] : []) +
    row('talents', 'Talents') + row('abilities', 'Abilities');
  const el = $('pfFavorites');
  el.hidden = !rows;
  el.innerHTML = rows && `<h3>Favorites</h3>${rows}`;
}

// ---- full builds: a character's points and every pick, and whoever runs the closest one ----
// where the points went, in the save's order. bstats and wstats pack 4 bits a stat, lowest first, and elems
// is a list. nothing says the order: it is the one where every saved pick meets the requirement it was drafted on
const BASE_STATS = ['mind', 'dexterity', 'fortitude', 'strength'], WEAPON_STATS = ['light weapons', 'medium weapons', 'heavy weapons'];
const ELEMENTS = ['flame', 'ice', 'earth', 'wind', 'blood', 'creation', 'light', 'dark', 'lightning'];
const pointsOf = s => new Map([
  ...BASE_STATS.map((k, i) => [k, s.bstats >> 4 * i & 15]),
  ...WEAPON_STATS.map((k, i) => [k, s.wstats >> 4 * i & 15]),
  ...ELEMENTS.map((k, i) => [k, s.elems?.[i] || 0])
].filter(([, n]) => n));
console.assert([...pointsOf({ bstats: 0x6846, wstats: 0x222, elems: [0, 3] })].join() ===
  'mind,6,dexterity,4,fortitude,8,strength,6,light weapons,2,medium weapons,2,heavy weapons,2,ice,3', 'points decode broke');

// a player's characters that have picked anything, most fights first. char is its place in the save, for links.
// kept, since looking for the closest build asks for everyone's
const builds = new Map();
function buildsOf(p) {
  if (builds.has(p)) return builds.get(p);
  const once = items => [...new Map(items.map(a => [a.name, a])).values()];
  const list = (Array.isArray(p.decodedSlots) ? p.decodedSlots : []).map((s, char) => {
    // abilities the hotbar has no room for are in the inventory
    const abilities = once([...LOADOUTS.abilities.items(s), ...LOADOUTS.abilities.items({ hotbar: s.inventory })]);
    const talents = once(LOADOUTS.talents.items(s));
    return {
      p, char, name: s.name || `Character #${char + 1}`, lvl: s.lvl || 1, wins: s.wins || 0, loss: s.loss || 0,
      points: pointsOf(s), weapons: LOADOUTS.weapons.items(s), talents, abilities,
      picks: new Set([...talents, ...abilities].map(a => a.name))
    };
  }).filter(b => b.picks.size).sort((a, b) => b.wins + b.loss - a.wins - a.loss || b.lvl - a.lvl);
  builds.set(p, list);
  return list;
}

// the character of anyone else on the board with the most in common: the share of these picks it also has
// plus the share of these points it also put in the same place
function closestBuild(b) {
  const total = sum([...b.points.values()]);
  let best = null;
  for (const q of players) {
    if (q.id === b.p.id) continue;
    for (const o of buildsOf(q)) {
      const picks = [...b.picks].filter(x => o.picks.has(x)).length;
      const points = sum([...b.points].map(([k, n]) => Math.min(n, o.points.get(k) || 0)));
      const score = picks / b.picks.size + points / (total || 1);
      if (!best || score > best.score) best = { o, picks, points, total, score };
    }
  }
  return best;
}

function buildHtml(b) {
  const count = (n, k) => `<span class="pt"><b>${n}</b> ${k}</span>`;
  const points = [...b.points].sort((x, y) => y[1] - x[1]).map(([k, n]) => count(n, k));
  const record = [count(b.wins, b.wins === 1 ? 'win' : 'wins'), count(b.loss, b.loss === 1 ? 'loss' : 'losses')];
  const near = closestBuild(b);
  return (b.lvl < 15 ? tagRow('Level', [count(b.lvl, 'of 15')]) : '') + tagRow('Record', record) + tagRow('Points', points) +
    ['weapons', 'talents', 'abilities'].map(kind =>
      tagRow(kind === 'weapons' && b.weapons.length === 1 ? 'Weapon' : cap(kind), b[kind].map(a => itemTag(a, LOADOUTS[kind].one)))).join('') +
    (near?.picks ? `<div class="twin">Closest build on the board: <button type="button" class="link" data-pid="${near.o.p.id}" data-char="${near.o.char}"><span data-uid="${near.o.p.id}">${playerLabel(near.o.p.id)}</span>'s ${esc(near.o.name)}</button>,
      with ${near.picks} of these ${b.picks.size} picks and ${near.points} of these ${near.total} points.</div>` : '');
}

// closed until asked for, it is long. char opens it on that character, their most fought with one otherwise
async function renderBuild(p, char) {
  await infoReady;
  if (current !== p) return;
  const list = buildsOf(p), el = $('pfBuild');
  el.hidden = !list.length;
  if (!list.length) return;
  const show = c => list.find(b => c != null && b.char === Number(c)) || list[0];
  const first = show(char);
  el.innerHTML = `<details${char != null ? ' open' : ''}><summary><h3>Full build</h3></summary>
    <select class="build-pick" aria-label="Character">${list.map(b =>
      `<option value="${b.char}"${b === first ? ' selected' : ''}>${esc(b.name)}</option>`).join('')}</select>
    <div></div></details>`;
  const pick = el.querySelector('select'), body = pick.nextElementSibling;
  body.innerHTML = buildHtml(first);
  pick.addEventListener('change', () => { body.innerHTML = buildHtml(show(pick.value)); });
}

// ---- the profile itself ----
const $ = id => document.getElementById(id);
// players name their characters, so those never go into html as they are
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// the figure on the left and the stats beside it. the rating chart and the combat bars sit outside
// #pfHighlights on purpose: that gets its innerHTML replaced on every open, which would reset the
// chart and stop the bars sliding to the next player. #pfHeadMore, #pfMore and #pfFootStart are each page's own
// on a page of its own the name is an h1 on the stage above the figure, in the popup an h2 beside it
const profileHtml = page => {
  const heading = page ? 'h1' : 'h2';
  const head = `<div class="pf-head">
        <${heading} id="pfName"></${heading}>
        <div id="pfSub" class="pf-sub"></div>
        <div id="pfHeadMore"></div>
      </div>`;
  return `<div class="pf" id="pf">
    <div class="pf-side">${page ? head : ''}<span class="fig pf-fig"><img id="pfFigure" alt="" hidden><canvas id="pfSpin" role="img" hidden></canvas></span></div>
    <div class="pf-main">
      ${page ? '' : head}
      <div id="pfStats" class="pf-stats"></div>
      <div id="pfRating" class="hl-group" hidden>
        <h3>Rating</h3>
        <div class="small hl-lead" id="pfRatingNote"></div>
        <div class="chartWrap rating-chart"><canvas id="pfRatingChart"></canvas></div>
      </div>
      <div id="pfHighlights"></div>
      <div id="pfCombat" class="hl-group" hidden>
        <h3>Combat breakdown</h3>
        <div id="pfStyle" class="small" hidden></div>
        <div class="ckey">${SPLIT_KEY}</div>
        <div class="cbar-title">On defence</div>
        <div id="pfDef" class="cbar"></div>
        <div class="cbar-title">On attack</div>
        <div id="pfAtk" class="cbar"></div>
        <!-- feints are bare counts with no damage attached, so they cannot join the
             composition above. separate line, separately normalised. -->
        <div id="pfFeints" class="feints" hidden></div>
        <div id="pfSimilar"></div>
      </div>
      <div id="pfFavorites" class="hl-group" hidden></div>
      <div id="pfBuild" class="hl-group" hidden></div>
      <div id="pfMore"></div>
      <pre id="pfJson" hidden></pre>
      <div class="pf-foot">
        <span id="pfFootStart"></span>
        <button type="button" id="pfJsonToggle" class="btn json-toggle">show json</button>
      </div>
    </div>
  </div>`;
};

// puts an empty profile into host, page is true on a page of its own and false in the popup
function mountProfile(host, { page = false } = {}) {
  host.innerHTML = profileHtml(page);
  $('pfJsonToggle').addEventListener('click', e => {
    const pre = $('pfJson');
    pre.hidden = !pre.hidden;
    e.currentTarget.textContent = pre.hidden ? 'show json' : 'hide json';
  });
}

// the player the profile shows, live for the page that imports it
let current = null;

// char is which of their characters the full build opens on, see renderBuild
function renderProfile(p, char) {
  current = p;
  // the name opens their roblox profile in a new tab. data-uid so applyNames swaps in the name if it lands late
  $('pfName').innerHTML = `<a href="https://www.roblox.com/users/${p.id}/profile" target="_blank" rel="noopener" data-uid="${p.id}"></a>`;
  $('pfName').firstChild.textContent = playerLabel(p.id);
  // windows has no flag emoji of its own, so .pf-flag brings a font for them
  if (p.flag) {
    const f = document.createElement('span');
    f.className = 'pf-flag';
    f.setAttribute('role', 'img');
    f.setAttribute('aria-label', words(p.country) || 'their country');
    f.title = words(p.country);
    f.textContent = p.flag;
    $('pfName').append(f);
  }
  renderProfileHead(p);
  renderRating(p);
  $('pfHighlights').innerHTML = buildHighlights(p);
  renderCombat(p);
  renderStyleLine(p);
  renderFavorites(p);
  renderBuild(p, char);
  loadFigure(p);

  const displayObj = {
    id: p.id, rating: p.rating, wins: p.wins, loss: p.loss, clientInfo: p.clientInfo,
    primaryRegion: p.primaryRegion, weightedPing: p.weightedPing,
    decodedSlots: p.decodedSlots, decodedFlags: p.decodedFlags, fightLog: p.log, raw: p.raw
  };
  if (p.synthesized.length) displayObj._synthesized = p.synthesized;
  const pre = $('pfJson');
  pre.textContent = JSON.stringify(displayObj, null, 2);
  pre.hidden = true;
  $('pfJsonToggle').textContent = 'show json';
}

export {
  Chart, $, esc, players, byId, current, mountProfile, renderProfile, stopFigure, loadBoard, makePlayer,
  // names, faces and figures
  playerLabel, applyNames, loadNames, headshots, onceVisible, fillWhenNear, fillFigures, playerTile,
  // numbers
  tok, sum, mean, median, expected, START, daysAgo, pingClass, headToHead,
  statLabels, combatVec, maxDelta, DEF_LABELS, ATK_LABELS, STAT_COLORS, SPLIT_KEY, fillCombatBar,
  pm, quarter, ordinal, isUnknownSeg, CROWN, words, cap,
  // what people run and how they fight
  TIERS, tierColor, infoReady, LOADOUTS, loadoutShares, styles, styleOf, styleAvg, STYLE_TOP, STYLE_STATS
};
