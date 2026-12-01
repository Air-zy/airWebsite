// /ROWA/<id>/card.png, the picture a shared /ROWA/<id> link unfurls with: their full body render, name, flag,
// rank, playstyle and numbers, drawn from an svg by resvg. one card costs ~70 ms of cpu on a desktop, half of it the
// figure, and the host is ~17x slower, so each player's card is drawn once and kept until something on it changes,
// one at a time
const fs = require('fs');
const path = require('path');
// native, so a host it has no build for would take the whole server down here. without it there are no
// cards and shared links keep the headshot
let resvg = null;
try { resvg = require('@resvg/resvg-js'); } catch (err) { console.error('[rowa card] no resvg, no cards:', err.message); }
const { idtoname } = require('../rblxutils');
const { esc } = require('../rowautils');
const { playerSave, players } = require('../../api/rowa2/board.js');
const { cardFigure } = require('./avatarLookup.js');

// the pages' own playstyle code, so the card names the style the profile does. it's an es module and this is
// commonjs, a data: url imports it on any node
const playstyle = fs.promises.readFile(path.join(__dirname, '../../../public/ROWA/playstyle.js'), 'utf8')
  .then(src => import('data:text/javascript;base64,' + Buffer.from(src).toString('base64')));

// the name of the playstyle group a save falls in, worked out against the board the way loadBoard does. the
// groups are built once per board list, players() hands back the same one until it refreshes. null without one
let built = null; // { list, styles }
async function styleFor(value) {
  const [{ buildStyles, styleVecOf }, list] = await Promise.all([playstyle, players()]);
  if (built?.list !== list) built = { list, styles: buildStyles(list, p => styleVecOf(p.value?.plrStats)) };
  const { styles } = built;
  return styles?.groups[styles.groupOf({ value })]?.title ?? null;
}

const W = 1200, H = 630;
const FONT_DIR = path.join(__dirname, '../../../config/card');
const DISPLAY = path.join(FONT_DIR, 'ArchivoBlack-Regular.ttf');
const REGULAR = path.join(FONT_DIR, 'Archivo-Regular.ttf');
const BOLD = path.join(FONT_DIR, 'Archivo-Bold.ttf');
const FONTS = {
  font: {
    fontFiles: [DISPLAY, REGULAR, BOLD],
    loadSystemFonts: false, defaultFontFamily: 'Archivo'
  },
  fitTo: { mode: 'original' }
};

// rowa.css's colours. the top three wear their podium metal, like the profile does
const C = { bg: '#131110', text: '#fbf5ea', muted: '#b0a896', accent: '#bfa173', border: '#322d25' };
const METAL = { 1: '#e8c771', 2: '#cfd3da', 3: '#c98a5a' };

const ordinal = n => n + ((n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th');

// the flag the game saved (clientPlace's, '' for none), as twemoji's svg, the same art as the page's flag font.
// resvg can't draw colour fonts, so the svg itself goes in. fetched once per country, null when it won't load
const TWEMOJI = 'https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg/';
const flags = new Map(); // '1f1e8-1f1e6' -> promise of a data uri or null
function flagImage(flag) {
  if (!flag) return Promise.resolve(null);
  const code = [...flag].map(c => c.codePointAt(0).toString(16)).join('-');
  if (!flags.has(code)) {
    flags.set(code, fetch(TWEMOJI + code + '.svg', { signal: AbortSignal.timeout(5000) })
      .then(r => r.ok ? r.text() : null)
      .then(svg => svg && 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'))
      .catch(() => null)
      .then(uri => { if (!uri) flags.delete(code); return uri; }));
  }
  return flags.get(code);
}

// the figure's png (cardFigure's url) inlined, resvg won't fetch anything itself
async function figureImage(url) {
  if (!url) return null;
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r?.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.length < 4e6 ? 'data:image/png;base64,' + buf.toString('base64') : null;
}

// how wide a string sets in a font, off its own advance widths (cmap format 4 + hmtx), so the flag can
// follow the name and the stats can sit side by side. kerning is left out, a few px at most
function metrics(file) {
  const b = fs.readFileSync(file);
  const tables = {};
  for (let i = 0, n = b.readUInt16BE(4); i < n; i++) tables[b.toString('latin1', 12 + i * 16, 16 + i * 16)] = b.readUInt32BE(20 + i * 16);
  const upm = b.readUInt16BE(tables.head + 18);
  const nMetrics = b.readUInt16BE(tables.hhea + 34);
  const advance = g => b.readUInt16BE(tables.hmtx + 4 * Math.min(g, nMetrics - 1));
  // the windows unicode bmp subtable
  let sub = 0;
  for (let i = 0, c = tables.cmap, n = b.readUInt16BE(c + 2); i < n; i++) {
    const r = c + 4 + i * 8;
    if (b.readUInt16BE(r) === 3 && b.readUInt16BE(r + 2) === 1) sub = c + b.readUInt32BE(r + 4);
  }
  const segs = b.readUInt16BE(sub + 6) / 2;
  const end = sub + 14, start = end + segs * 2 + 2, delta = start + segs * 2, range = delta + segs * 2;
  const glyph = cp => {
    for (let i = 0; i < segs; i++) {
      if (cp > b.readUInt16BE(end + i * 2)) continue;
      if (cp < b.readUInt16BE(start + i * 2)) return 0;
      const ro = b.readUInt16BE(range + i * 2);
      const g = ro ? b.readUInt16BE(range + i * 2 + ro + (cp - b.readUInt16BE(start + i * 2)) * 2) : cp;
      return g && (g + b.readInt16BE(delta + i * 2)) & 0xffff;
    }
    return 0;
  };
  return (s, size) => [...String(s)].reduce((w, ch) => w + advance(glyph(ch.codePointAt(0))), 0) * size / upm;
}
const widthBlack = metrics(DISPLAY), widthBold = metrics(BOLD), widthRegular = metrics(REGULAR);

// a number with its label 36px under it, the label 24px at the same scale k. face is the number's font
const BLACK = 'font-family="Archivo Black"', BOLD_WEIGHT = 'font-weight="700"';
const pair = (x, y, value, label, face, size, fill, k = 1) =>
  `<text x="${x.toFixed(1)}" y="${y}" ${face} font-size="${size.toFixed(1)}" fill="${fill}">${value}</text>` +
  `<text x="${x.toFixed(1)}" y="${y + 36}" font-size="${(24 * k).toFixed(1)}" fill="${C.muted}">${label}</text>`;

function cardSvg({ name, rank, rating, wins, loss, hours, style, figure, flag }) {
  const x0 = 640, colW = W - 50 - x0, right = W - 50;
  const games = wins + loss;
  const winrate = games ? (wins / games * 100).toFixed(1) + '%' : '–';
  const metal = METAL[rank] || C.accent;

  // the name and its flag share one line, the flag 0.8 of the name's size after a quarter em gap.
  // a long name shrinks until both fit the column
  const at100 = widthBlack(name, 100);
  const size = Math.min(76, 100 * colW / (at100 + (flag ? 105 : 0)));
  const nameY = 168, flagS = size * 0.8;
  const flagEl = flag
    ? `<image href="${flag}" x="${(x0 + at100 * size / 100 + size * 0.25).toFixed(1)}" y="${(nameY - size * 0.36 - flagS / 2).toFixed(1)}" width="${flagS.toFixed(1)}" height="${flagS.toFixed(1)}"/>` : '';

  // the big number, the rating or off the board their record, with the playstyle's name beside it on the same
  // line, labelled the same way. a long record gives up room before the style does
  const [bigValue, bigLabel, bigFill] = rank ? [String(rating), 'rating', metal] : [`${wins}–${loss}`, 'wins–losses', C.text];
  const styleW = style ? Math.max(widthBlack(style, 48), widthRegular('playstyle', 24)) : 0;
  const gap = 56;
  const bigRoom = style ? colW - gap - Math.min(styleW, colW * 0.5) : colW;
  const bigSize = Math.min(80, 80 * bigRoom / widthBlack(bigValue, 80));
  const bigW = Math.max(widthBlack(bigValue, bigSize), widthRegular(bigLabel, 24));
  let big = pair(x0, 362, bigValue, bigLabel, BLACK, bigSize, bigFill);
  if (style) {
    const sx = x0 + bigW + gap, k = Math.min(1, (right - sx) / styleW);
    big += pair(sx, 362, esc(style), 'playstyle', BLACK, 48 * k, C.text, k);
  }

  // the small stats side by side, each as wide as its number or label, 44px apart. 4 digit records
  // shrink the row rather than run into the next one. off the board the record is the big number already
  const row = [...(rank ? [[`${wins}–${loss}`, 'wins–losses']] : []), [winrate, 'win rate'], [hours, 'played']];
  const widths = row.map(([v, l]) => Math.max(widthBold(v, 40), widthRegular(l, 24)));
  const rowK = Math.min(1, (colW - 44 * (row.length - 1)) / widths.reduce((a, w) => a + w, 0));
  let x = x0;
  const stats = row.map(([v, l], i) => {
    const el = pair(x, 492, v, l, BOLD_WEIGHT, 40 * rowK, C.text, rowK);
    x += widths[i] * rowK + 44;
    return el;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs><radialGradient id="stage" cx="300" cy="300" r="330" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#fff" stop-opacity="0.07"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
  </radialGradient></defs>
  <rect width="${W}" height="${H}" fill="${C.bg}"/>
  <rect width="${W}" height="${H}" fill="url(#stage)"/>
  ${figure ? `<image href="${figure}" x="10" y="15" width="600" height="600"/>` : ''}
  <text x="${x0}" y="${nameY}" font-family="Archivo Black" font-size="${size.toFixed(1)}" fill="${C.text}">${esc(name)}</text>
  ${flagEl}
  <text x="${x0}" y="222" font-size="30" fill="${C.muted}">${rank ? `Ranked <tspan font-weight="700" fill="${metal}">${ordinal(rank)}</tspan>` : 'Not ranked yet'}</text>
  <line x1="${x0}" y1="262" x2="${right}" y2="262" stroke="${C.border}" stroke-width="2"/>
  ${big}
  ${stats}
</svg>`;
}

// one render at a time, so a burst of new links can't stack seconds of cpu on top of each other.
// past a few waiting the rest get a 503, discord tries again
const QUEUE_MAX = 6;
let queue = Promise.resolve(), waiting = 0;
function queued(fn) {
  waiting++;
  const job = queue.then(fn).finally(() => { waiting--; });
  queue = job.catch(() => {});
  return job;
}

// a card is ~260 KB, so this stops at about 12 MB. keyed on everything drawn, so a new rating or
// avatar draws a new one
const CARD_MAX = 48;
const cards = new Map(); // id -> { key, png: promise of a buffer }

module.exports = async (req, res, next) => {
  const id = String(req.params.userid || '');
  if (!resvg || !/^\d+$/.test(id)) return next();

  try {
    // the save first, so an id with none costs no name or avatar lookups
    const { value, board } = await playerSave(id);
    if (!value) return res.status(404).end();
    const [user, figureUrl, style, { clientPlace }] = await Promise.all([
      idtoname(id).catch(() => null),
      cardFigure(id),
      styleFor(value).catch(err => { console.error('[rowa card] style', err.message); return null; }),
      playstyle
    ]);
    const p = {
      name: user?.name || id,
      rank: board?.rank || null,
      rating: board?.rating ?? null,
      wins: Number(value.wins) || 0,
      loss: Number(value.loss) || 0,
      hours: ((value.meta?.totalPlaytime || 0) / 3600).toFixed(1) + 'h',
      flag: clientPlace(value.meta?.clientInfo).flag,
      style
    };
    const key = JSON.stringify([p.name, p.rank, p.rating, p.wins, p.loss, p.hours, p.flag, style, figureUrl]);

    let hit = cards.get(id);
    if (hit?.key !== key) {
      if (waiting >= QUEUE_MAX) return res.set('Retry-After', '10').status(503).end();
      // the downloads start now, so only the drawing holds the one-at-a-time slot. the empty catch keeps a
      // failed one from counting as unhandled while the job still waits its turn, the job still sees it fail
      const assets = Promise.all([figureImage(figureUrl), flagImage(p.flag)]);
      assets.catch(() => {});
      const job = queued(async () => {
        const [figure, flag] = await assets;
        return (await resvg.renderAsync(cardSvg({ ...p, figure, flag }), FONTS)).asPng();
      });
      hit = { key, png: job };
      cards.delete(id); // to the back, so the card drawn longest ago goes first
      cards.set(id, hit);
      if (cards.size > CARD_MAX) cards.delete(cards.keys().next().value);
      job.catch(() => { if (cards.get(id) === hit) cards.delete(id); });
    }

    const png = await hit.png;
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' }).send(png);
  } catch (err) {
    console.error('[rowa card]', err.message);
    res.status(502).end();
  }
};

// whether cards can be drawn here at all, rowauser.js only points og:image at one when they can
module.exports.available = !!resvg;
