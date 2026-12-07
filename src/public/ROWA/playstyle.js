// what the pages and the server both read off a save: where they play from, their combat stats, the
// playstyle groups those make and their rating's give or take. no dom in here: the pages get it through
// profile.js, and the server imports it (routes/api/rowa2/board.js), so the board ranks on the same error
// the pages show and a share card names the same style a profile does. the server loads it from a data:
// url, so it can't import anything itself

export const sum = a => a.reduce((s, x) => s + x, 0);
export const mean = a => a.length ? sum(a) / a.length : 0;
export function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
export const cap = s => s[0].toUpperCase() + s.slice(1);

// clientInfo reads "Windows, UnitedStates / 🇺🇸". flag is '' unless it really is two regional letters
export function clientPlace(s) {
  const [os = '', where = ''] = String(s || '').split(',');
  const [country = '', flag = ''] = where.split('/').map(x => x.trim());
  return { os: os.trim(), country, flag: /^\p{Regional_Indicator}{2}$/u.test(flag) ? flag : '' };
}

// plrStats slots 0-7, the datastore names. 0-3 are hits on this player, 4-7 are their hits
export const statLabels = ['Parried', 'Blocked', 'Dodged', 'DamageTaken', 'ParriedBy', 'BlockedBy', 'DodgedBy', 'DamageDealt'];
// what people read for the same slots
export const DEF_LABELS = ['Parried', 'Blocked', 'Dodged', 'Hits taken'];
export const ATK_LABELS = ['Got parried', 'Got blocked', 'Got dodged', 'Hits landed'];

// [i][0] is the event count and [i][1] the damage, damage is what every share is of
export const combatDmg = s => statLabels.map((_, i) => Array.isArray(s[i]) ? s[i][1] || 0 : 0);
// 0-3 as a share of hits on them, 4-7 as a share of their hits
export function combatShares(s) {
  const dmg = combatDmg(s);
  const totals = [sum(dmg.slice(0, 4)), sum(dmg.slice(4))];
  return dmg.map((d, i) => totals[i < 4 ? 0 : 1] ? d / totals[i < 4 ? 0 : 1] * 100 : 0);
}
// 8 and 9 are basic and ability feints, attacks thrown are the 4-7 counts
export function feintCounts(s) {
  if (!Array.isArray(s)) return { fb: 0, fa: 0, total: 0, attacks: 0 };
  const fb = typeof s[8] === 'number' ? s[8] : 0;
  const fa = typeof s[9] === 'number' ? s[9] : 0;
  const attacks = sum([4, 5, 6, 7].map(i => Array.isArray(s[i]) ? s[i][0] || 0 : 0));
  return { fb, fa, total: fb + fa, attacks };
}
// raw FeintedBasic/FeintedAbility track games played at r=0.99, so on their own they rank playtime.
// per 100 attacks thrown drops that correlation to 0.04. under 50 attacks the rate is noise, undefined
export function feintRate(s) {
  const f = feintCounts(s);
  return f.total && f.attacks >= 50 ? f.total / f.attacks * 100 : undefined;
}
// not all zero
export const hasCombatData = s => Array.isArray(s) && s.flat().some(x => x > 0);

// ---- rating: the fight log and how sure the game is of the number it solves from it ----
// the chance the 400 curve gives a over b, the curve the game's rating solver fits
export const expected = (a, b) => 1 / (1 + 10 ** ((b - a) / 400));
// where a new player's rating starts, and what the solver pulls it back toward
export const START = 1000;

// the save's rating field is the game's fight log (ReplicatedStorage/Modules/rating), little endian, here
// its bytes once unzipped. 6 bytes of header: u8 version, i16 elo carried over, u8 its weight, u16 lifetime
// results. then records oldest first, at most 64 and at most 8 against any one opponent: f64 opponent id
// (0 anonymous), i16 their rating, u8 their fights, u32 unix time, u8 result in bit 7 and weight below,
// i8 team handicap / 4, and from version 2 on an i16 of their own rating going in. ratings are signed,
// they can go below 0
export function parseLog(b) {
  if (b.length < 6) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const size = b[0] >= 2 ? 19 : 17;
  const fights = [];
  for (let o = 6; o + size <= b.length; o += size) {
    fights.push({
      opp: String(dv.getFloat64(o, true)),
      oppRating: dv.getInt16(o + 8, true),
      oppFights: b[o + 10],
      time: dv.getUint32(o + 11, true),
      win: !!(b[o + 15] & 128),
      weight: b[o + 15] & 127,
      handicap: dv.getInt8(o + 16) * 4,
      before: size === 19 ? dv.getInt16(o + 17, true) : null
    });
  }
  return { version: b[0], carried: dv.getInt16(1, true), carriedWeight: b[3], results: dv.getUint16(4, true), fights };
}

// how sure the game is of a rating, one standard error. the solver fits the 400 curve to the log, each
// fight at its weight, the team handicap on their own side, and a fight against someone under 10 fights
// in counting for that share of one. on top sits a pull worth 2 drawn fights toward START, or toward the
// carried elo worth 2 + its weight, the extra fading out over the first 30 fights. none of that is
// written down anywhere: replaying the logs' stored ratings pinned it, and it gives the handover's own
// +-178 for a fresh 20-0. the error is 400 / ln 10 over the root of the information at the rating.
// the board ranks on the rating less this, see players in routes/api/rowa2/board.js
export function ratingError(log, rating) {
  if (!log?.fights.length) return null;
  let info = 0;
  for (const f of log.fights) {
    const e = expected(rating + f.handicap, f.oppRating);
    info += f.weight / 127 * Math.min(1, f.oppFights / 10) * e * (1 - e);
  }
  const toward = log.carriedWeight ? log.carried : START;
  const pull = 2 + log.carriedWeight * Math.max(0, 1 - log.fights.length / 30);
  const e = expected(rating, toward);
  info += pull * e * (1 - e);
  return Math.round(400 / Math.LN10 / Math.sqrt(info));
}

// ---- playstyles: the top 16 cut in half twice, each time on the combat stat they differ on most ----
export const STYLE_TOP = 16;
// the same numbers "fights most like" matches on. everyone else is sorted by the same cut-offs
export const STYLE_STATS = [...DEF_LABELS, ...ATK_LABELS, 'Feints'];
// a save's plrStats as those 9 numbers, null without combat data. feints can be undefined
export const styleVecOf = s => hasCombatData(s) ? [...combatShares(s), feintRate(s)] : null;

// what each side of a cut reads as, low then high
const STYLE_WORDS = [
  ['parries little', 'parries a lot'], ['rarely blocks', 'blocks a lot'], ['rarely dodges', 'dodges a lot'],
  ['takes few hits', 'takes a lot of hits'], ['rarely gets parried', 'gets parried a lot'], ['rarely gets blocked', 'gets blocked a lot'],
  ['rarely gets dodged', 'gets dodged a lot'], ['lands few clean hits', 'lands a lot of clean hits'], ['rarely feints', 'feints a lot']
];
// the cuts move with the data, so a group is named for what it does rather than which cut made it.
// a signature is +1 for high, -1 for low, keyed by STYLE_STATS index
const ARCHETYPES = {
  Duelist: { 0: 1, 3: -1 },        // parries, rarely gets hit
  Phantom: { 2: 1, 3: -1 },        // dodges, rarely gets hit
  Bulwark: { 1: 1, 3: -1 },        // blocks, rarely gets hit
  Striker: { 7: 1, 3: -1 },        // lands clean and stays clean
  Brawler: { 3: 1, 7: 1 },         // trades hits
  Juggernaut: { 3: 1, 7: -1 },     // eats hits and keeps coming
  Trickster: { 8: 1 },             // feints
  Berserker: { 4: 1, 5: 1, 6: 1 }  // swings into guards
};
const styleFmt = (i, v) => i === 8 ? `${v.toFixed(1)} per 100 attacks` : `${v.toFixed(1)}%`;

// vec is a player's 9 numbers or null. one stat across a list, skipping anyone without a number for it
const styleCol = (list, i, vec) => list.map(p => vec(p)?.[i]).filter(x => x != null);
export const styleAvg = (list, vec) => STYLE_STATS.map((_, i) => mean(styleCol(list, i, vec)));

// each group's average against the whole ranked field in standard deviations, then the
// best scoring archetype and group pair takes its name, again until all four are named
function nameGroups(pool, groupOf, vec) {
  const mu = styleAvg(pool, vec);
  const sd = STYLE_STATS.map((_, i) => Math.sqrt(mean(styleCol(pool, i, vec).map(x => (x - mu[i]) ** 2))) || 1);
  const z = [0, 1, 2, 3].map(g => styleAvg(pool.filter(p => groupOf(p) === g), vec).map((x, i) => (x - mu[i]) / sd[i]));

  const pairs = [];
  for (const [name, sig] of Object.entries(ARCHETYPES)) {
    const keys = Object.keys(sig);
    z.forEach((zg, g) => pairs.push({ name, g, score: keys.reduce((s, k) => s + sig[k] * zg[k], 0) / keys.length }));
  }
  const names = [], used = new Set();
  for (const { name, g } of pairs.sort((a, b) => b.score - a.score)) {
    if (names[g] || used.has(name)) continue;
    names[g] = name;
    used.add(name);
  }
  return names;
}

// players is the ranked board best first, vecOf gives each their 9 numbers. null on a board too small to split
export function buildStyles(players, vecOf) {
  // worked out once for each player on the board, the cuts below ask for them ~100 times each. anyone else
  // (the card's groupOf on one save) is worked out fresh and not kept
  const vecs = new Map(players.map(p => [p, vecOf(p)]));
  const vec = p => vecs.has(p) ? vecs.get(p) : vecOf(p);
  const pool = players.filter(vec);
  const top = pool.slice(0, STYLE_TOP);
  if (top.length < STYLE_TOP) return null;

  // the stat this list spreads furthest on, cut at its median so each side keeps half
  const cut = (list, skip) => {
    const spread = i => {
      const v = list.map(p => vec(p)[i]);
      const m = mean(v);
      return sum(v.map(x => (x - m) ** 2));
    };
    const i = STYLE_STATS.map((_, i) => i).filter(i => i !== skip && list.every(p => vec(p)[i] != null))
      .sort((x, y) => spread(y) - spread(x))[0];
    return { i, at: median(list.map(p => vec(p)[i])) };
  };
  const root = cut(top);
  const kids = [0, 1].map(side => cut(top.filter(p => (vec(p)[root.i] >= root.at) === !!side), root.i));

  // -1 when a cut lands on a stat this player has no number for
  const groupOf = p => {
    const v = vec(p);
    if (v?.[root.i] == null) return -1;
    const side = +(v[root.i] >= root.at), kid = kids[side];
    return v[kid.i] == null ? -1 : side * 2 + +(v[kid.i] >= kid.at);
  };
  // "takes few hits (under 53.5%)"
  const trait = (i, hi, at) => `${STYLE_WORDS[i][hi]} (${hi ? `${styleFmt(i, at)} or more` : `under ${styleFmt(i, at)}`})`;
  const names = nameGroups(pool, groupOf, vec);
  const groups = [0, 1, 2, 3].map(g => {
    const s = g >> 1, hi = g & 1, kid = kids[s];
    return {
      title: names[g],
      traits: `${STYLE_WORDS[root.i][s]}, ${STYLE_WORDS[kid.i][hi]}`,
      rule: cap(`${trait(root.i, s, root.at)}, ${trait(kid.i, hi, kid.at)}`),
      top: top.filter(p => groupOf(p) === g),
      members: players.filter(p => groupOf(p) === g)
    };
  });
  return { root, kids, groupOf, groups };
}
