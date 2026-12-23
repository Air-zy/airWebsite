// shared by the map and the recommender: small helpers, a show's colour, and the icons

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = x => Math.round(x * 100) + '%';
const num = x => x.toLocaleString('en');
const ordinal = n => { const t = n % 100, u = n % 10; return num(n) + (t >= 11 && t <= 13 ? 'th' : u === 1 ? 'st' : u === 2 ? 'nd' : u === 3 ? 'rd' : 'th'); };
const FORMAT = { TV: 'TV series', MOVIE: 'Movie', OVA: 'OVA', ONA: 'Web series', SPECIAL: 'Special', UNKNOWN: '' };
// f's answers, each worked out once
const once = f => { const m = new Map(); return x => { if (!m.has(x)) m.set(x, f(x)); return m.get(x); }; };
const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

// anime3's colours: a show's colour is the weighted mean of its genres'
// colours, light genres like Fantasy and Adventure counting for little and telling ones like Horror and Mystery for
// a lot. Mecha, Mahou Shoujo and Thriller have none and are left out of the mean; a show with nothing left is grey
const GENRE_COLOURS = {
  Comedy: [255, 235, 59], Sports: [0, 180, 255], Action: [255, 165, 0], Drama: [156, 39, 176], Mystery: [33, 150, 243],
  Psychological: [106, 92, 195], Romance: [255, 105, 180], Ecchi: [255, 105, 180], Supernatural: [0, 188, 212],
  'Sci-Fi': [135, 155, 255], 'Slice of Life': [139, 195, 74], Horror: [78, 19, 122], Fantasy: [149, 117, 205],
  Adventure: [2, 182, 14], Hentai: [255, 20, 147], Music: [0, 229, 255],
};
const GENRE_WEIGHTS = {
  Action: 0.3, Comedy: 0.6, Drama: 0.9, Romance: 0.8, Sports: 0.9, Mystery: 1.2, Psychological: 1.2, Supernatural: 0.8,
  Ecchi: 0.7, 'Sci-Fi': 0.4, 'Slice of Life': 1.0, Horror: 1.4, Fantasy: 0.2, Adventure: 0.2, Hentai: 0.7, Music: 0.6,
};
const hex = rgb => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
function blend(names) {
  let r = 0, g = 0, b = 0, sum = 0;
  for (const n of names) { const c = GENRE_COLOURS[n]; if (!c) continue; const w = GENRE_WEIGHTS[n]; r += c[0] * w; g += c[1] * w; b += c[2] * w; sum += w; }
  return sum ? hex([r / sum, g / sum, b / sum]) : '#b4b4b4';
}
const mix = (a, b, t) => {
  const rgb = h => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16)), x = rgb(a), y = rgb(b);
  return hex(x.map((v, k) => v + (y[k] - v) * t));
};

// the icons, one stroke and size throughout. thumbs and pin are lucide's (lucide.dev, ISC licence)
const svg = body => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICON = {
  close: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  like: svg('<path d="M7 10v12"/><path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z"/>'),
  dislike: svg('<path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/>'),
  pin: svg('<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>'),
};

// a show in words: its format and year, its score and how many people have it, and its titles for a search row
const metaOf = a => [[FORMAT[a.type] ?? a.type, a.year].filter(Boolean).join(', '), a.score ? a.score + '%' : '', a.popularity ? num(a.popularity) + ' users' : '']
  .filter(Boolean).map(b => `<span>${esc(b)}</span>`).join('');
const titlesOf = a => esc(a.english ?? a.title) + (a.english ? `<span class="alt">${esc(a.title)}</span>` : '');

// both sources ask to be named, so this is on both tabs
const CREDIT = `Recommendations, genres, scores and popularity from <a href="https://anilist.co">AniList</a>. Contains data from <a href="https://github.com/cedya77/anime-offline-database">anime-offline-database</a> (cedya77, manami-project), <a href="https://opendatacommons.org/licenses/odbl/1-0/">ODbL 1.0</a>.`;

// a search box with a list under it: type, then arrows and enter, or click. escape clears it, then leaves it.
// search(text) returns the shows to list, row(a) a row's inner html, pick(a, key event or null) what choosing does
function searchBox(input, list, { search, row, pick, none }) {
  let timer, found = [], active = -1, seq = 0;
  const render = () => {
    list.innerHTML = found === null ? `<li class="none">${esc(none)}</li>`
      : found.map((a, k) => `<li role="option" id="${list.id}-${k}" aria-selected="${k === active}" data-k="${k}">${row(a)}</li>`).join('');
    input.setAttribute('aria-expanded', String(!!list.innerHTML));
    input.setAttribute('aria-activedescendant', active >= 0 ? `${list.id}-${active}` : '');
    list.querySelectorAll('[data-k]').forEach(li => li.onmousedown = e => {
      e.preventDefault();
      const a = found[Number(li.dataset.k)], w = e.target.closest('[data-w]')?.dataset.w;
      choose(a, w);
    });
  };
  const close = () => { found = []; active = -1; render(); };
  const choose = (a, w) => { if (!a) return; pick(a, w); input.value = ''; close(); };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(async () => {
    const text = input.value.trim(), me = ++seq;
    const shows = text ? await search(text).catch(() => []) : [];
    if (me !== seq) return;
    found = text && !shows.length ? null : shows; active = shows.length ? 0 : -1; render();
  }, 120); });
  input.addEventListener('keydown', e => {
    const n = found?.length ?? 0;
    if (e.key === 'ArrowDown' && n) { active = (active + 1) % n; render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && n) { active = (active - 1 + n) % n; render(); e.preventDefault(); }
    else if (e.key === 'Enter' && n) { choose(found[Math.max(0, active)], null); e.preventDefault(); }
    else if (e.key === 'Escape') { if (input.value || n) { input.value = ''; close(); } else input.blur(); e.stopPropagation(); }
  });
  input.addEventListener('blur', () => setTimeout(close, 100));
}
