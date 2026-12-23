// the recommend tab: shows you liked or disliked, each with a weight (> 0 liked, < 0 disliked), and the list the
// recommender (recommend.js, in a worker) makes from them. with no picks yet it lists the season's most popular shows instead.
// the address keeps the picks and settings after the #, so a reload or a shared link gives the same list
const Recs = (() => {
  const DEFAULTS = { mode: 'and', beta: 0.5, al: 0.25, ad: 0.5, ds: 3, rec: 0.25, qual: 6, fold: true, adult: true }; // adult: hide them
  const MODES = {
    and: 'Shows that fit all your likes at once come first.',
    or: 'A mix of the shows closest to each like.',
    anime3: 'This page’s old method, to compare with. It ignores weights and dislikes.',
  };
  const KNOBS = ['beta', 'al', 'ad', 'ds', 'rec', 'qual']; // greyed out for anime3, which has its own year and score factors
  let opts = { ...DEFAULTS }, picks = [], runTimer, running = false, again = false, started = false; // picks: { id, w, title, via, banner, picture, genres }

  // a strip's picture: the show's anilist banner, or without one its poster, blurred, since it's small and the wrong
  // shape; with neither, the strip keeps a wash of the show's colour
  const backdrop = a => a.banner || a.picture ? `<img class="backdrop${a.banner ? '' : ' poster'}" src="${esc(a.banner || a.picture)}" loading="lazy" referrerpolicy="no-referrer" alt="">` : '';
  const pictured = a => a.banner || a.picture ? ' pictured' : '';
  const titleOf = id => picks.find(p => p.id === id)?.title ?? '#' + id;
  const weightOf = id => picks.find(p => p.id === id)?.w ?? 0;

  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    for (const k of Object.keys(DEFAULTS)) if (h.has(k)) opts[k] = typeof DEFAULTS[k] === 'boolean' ? h.get(k) === '1' : typeof DEFAULTS[k] === 'number' ? Number(h.get(k)) : h.get(k);
    if (!MODES[opts.mode]) opts.mode = DEFAULTS.mode;
    picks = (h.get('p') ?? '').split(',').filter(Boolean).map(s => { const [id, w] = s.split(':'); return { id: Number(id), w: Number(w) || 1, title: '#' + id }; });
  }
  function writeHash() {
    const h = new URLSearchParams();
    if (picks.length) h.set('p', picks.map(p => `${p.id}:${p.w}`).join(','));
    for (const k of Object.keys(DEFAULTS)) if (opts[k] !== DEFAULTS[k]) h.set(k, typeof opts[k] === 'boolean' ? (opts[k] ? '1' : '0') : opts[k]);
    const s = h.toString().replace(/%3A/g, ':').replace(/%2C/g, ','); // readable: p=5697:1,30997:1
    history.replaceState(null, '', location.pathname + location.search + (s ? '#' + s : ''));
  }

  function add(a, w) {
    const have = picks.find(p => p.id === a.id);
    if (have) have.w = w;
    else picks.push({ id: a.id, w, title: a.english ?? a.title, banner: a.banner, picture: a.picture, genres: a.genres });
    repicked();
  }

  // your picks, each a short strip like the results, a mark for liked or disliked, its weight and a way to take it out
  function renderPicks() {
    $('#picks').innerHTML = picks.map((p, i) => `<li class="pick ${p.w < 0 ? 'neg' : 'pos'}${pictured(p)}" style="--c:${p.genres ? blend(p.genres) : 'var(--surface)'}">
      ${backdrop(p)}
      <span class="mark" title="${p.w < 0 ? 'Disliked' : 'Liked'}">${p.w < 0 ? ICON.dislike : ICON.like}</span>
      <span class="t">${esc(p.title)}${p.via ? `<span class="sub">Counts as ${esc(p.via.title)}, which it’s part of</span>` : ''}</span>
      <input type="number" step="0.5" value="${p.w}" data-i="${i}" aria-label="Weight for ${esc(p.title)}" title="How much it counts: 2 is twice as much, below 0 a dislike">
      <button class="icon" data-x="${i}" aria-label="Remove ${esc(p.title)}">${ICON.close}</button></li>`).join('');
    $('#picks-empty').hidden = picks.length > 0;
    $('#clear').hidden = !picks.length;
    $('#picks').querySelectorAll('input').forEach(inp => inp.onchange = () => {
      const w = Number(inp.value);
      if (w) { picks[inp.dataset.i].w = w; repicked(); } else inp.value = picks[inp.dataset.i].w; // 0 would count for nothing
    });
    $('#picks').querySelectorAll('[data-x]').forEach(b => b.onclick = () => { picks.splice(Number(b.dataset.x), 1); repicked(); });
  }

  function renderControls() {
    document.querySelectorAll('input[name=mode]').forEach(r => { r.checked = r.value === opts.mode; });
    $('#mode-hint').textContent = MODES[opts.mode];
    const off = opts.mode === 'anime3';
    for (const k of KNOBS) {
      $('#' + k).value = opts[k]; $('#' + k + '-v').textContent = opts[k];
      $('#' + k).disabled = off; $('#' + k).closest('.slider').classList.toggle('off', off);
    }
    $('#fold').checked = opts.fold; $('#hide-adult').checked = opts.adult;
  }

  const changed = () => { writeHash(); clearTimeout(runTimer); runTimer = setTimeout(run, 150); };
  const repicked = () => { renderPicks(); changed(); };
  const retuned = () => { renderControls(); changed(); };

  // why a result is there: how far it is from each pick, in steps through the recommendations
  function why(a) {
    const lines = a.why.map(w => {
      const p = esc(titleOf(w.id));
      const text = w.steps < 0 ? `Not connected to ${p}` : w.steps === 1 ? `Recommended with ${p}${w.votes != null ? `, ${num(w.votes)} vote${w.votes === 1 ? '' : 's'}` : ''}` : `${w.steps} steps from ${p}`;
      return `<li class="${w.w > 0 ? 'pos' : 'neg'}">${w.w > 0 ? ICON.like : ICON.dislike}<span>${text}</span></li>`;
    });
    return `<ul class="why">${lines.slice(0, 4).join('')}${lines.length > 4 ? `<li class="more">and ${lines.length - 4} more picks</li>` : ''}</ul>`;
  }

  // the list: each row a long strip with the show's picture behind it, darkened evenly as anime3's were.
  // recommendations say why they're there; the season's list doesn't
  function rows(list) {
    const out = $('#results');
    out.innerHTML = list.map((a, i) => {
      const title = a.english ?? a.title, w = weightOf(a.id);
      return `<li class="rec${pictured(a)}" style="--c:${blend(a.genres)}">
        ${backdrop(a)}
        <span class="rank">${i + 1}</span>
        <div>
          <h3><span class="sw" style="background:${blend(a.genres)}" title="${esc(a.genres.join(', ') || 'No genres')}"></span>${esc(title)}${a.adult ? '<span class="tag">Adult</span>' : ''}</h3>
          ${a.english ? `<p class="alt">${esc(a.title)}</p>` : ''}
          <p class="meta">${metaOf(a)}</p>
          ${a.why ? why(a) : `<p class="genres">${esc(a.genres.join(', '))}</p>`}
          ${a.folded?.length ? `<p class="also">Includes ${a.folded.map(f => esc(f.title)).join(', ')}</p>` : ''}
        </div>
        <div class="acts">
          <button class="icon" data-i="${i}" data-w="1" aria-pressed="${w > 0}" aria-label="Like ${esc(title)}" title="Like">${ICON.like}</button>
          <button class="icon" data-i="${i}" data-w="-1" aria-pressed="${w < 0}" aria-label="Dislike ${esc(title)}" title="Dislike">${ICON.dislike}</button>
          ${a.inGraph ? `<button class="icon" data-map="${a.id}" aria-label="Show ${esc(title)} on the map" title="Show on the map">${ICON.pin}</button>` : ''}
        </div></li>`;
    }).join('');
    out.querySelectorAll('[data-w]').forEach(b => b.onclick = () => add(list[b.dataset.i], Number(b.dataset.w)));
    out.querySelectorAll('[data-map]').forEach(b => b.onclick = () => showOnMap(Number(b.dataset.map)));
  }

  const failed = err => { $('#rnotes').innerHTML = `<p class="error">Couldn’t get recommendations: ${esc(err.message)}. Reload the page to try again.</p>`; };

  // with no picks: the season's most popular shows, to start from
  async function season() {
    $('#rnotes').innerHTML = ''; $('#near').textContent = ''; $('#rhead').hidden = true;
    $('#start').hidden = false;
    let r;
    try { r = await ask('season', { hideAdult: opts.adult }); } catch (err) { return failed(err); }
    if (again || picks.length) return;
    $('#season').textContent = r.season ? `Until then, the most popular shows of ${r.season} ${r.year}:` : '';
    rows(r.results);
  }

  // one list at a time: the worker would finish every one it's asked for, so what changes meanwhile waits for the next
  async function run() {
    if (running) { again = true; return; }
    running = true;
    try { do { again = false; await (picks.length ? recommend() : season()); } while (again); } finally { running = false; }
  }
  async function recommend() {
    const out = $('#results');
    $('#start').hidden = true; out.classList.add('busy');
    let r;
    try {
      r = await ask('recommend', picks.map(p => [p.id, p.w]), {
        mode: opts.mode, beta: opts.beta, alphaLike: opts.al, alphaDislike: opts.ad, dislike: opts.ds, recency: opts.rec, quality: opts.qual,
        fold: opts.fold, hideAdult: opts.adult, limit: 40,
      });
    } catch (err) { return failed(err); } finally { out.classList.remove('busy'); }
    if (again) return;

    // an old link can name an anime that has since been merged into another entry
    const lost = r.unknown.length;
    if (lost) { picks = picks.filter(p => !r.unknown.includes(p.id)); writeHash(); if (!picks.length) { renderPicks(); return season(); } }
    // the recommender knows the titles, stand-ins and banners of picks restored from the address
    for (const p of [...r.ignored, ...r.picks]) Object.assign(picks.find(x => x.id === p.id) ?? {}, p);
    renderPicks();
    const notes = [];
    if (opts.mode === 'anime3') notes.push('anime3’s method leaves out shows with no score.');
    if (lost) notes.push(`${lost === 1 ? 'A pick in this link isn’t' : `${lost} picks in this link aren’t`} in the data any more, so ${lost === 1 ? 'it was' : 'they were'} left out.`);
    if (r.ignored.length) notes.push(`Left out, since neither ${r.ignored.length === 1 ? 'it' : 'they'} nor anything related to ${r.ignored.length === 1 ? 'it' : 'them'} has recommendations: ${r.ignored.map(a => esc(a.title)).join(', ')}.`);
    $('#rnotes').innerHTML = notes.map(n => `<p>${n}</p>`).join('');
    $('#rhead').hidden = false;
    $('#rcount').textContent = r.results.length ? `${r.results.length} recommendations` : 'No recommendations';
    $('#rtime').textContent = `in ${r.ms} ms`;
    rows(r.results);
    $('#near').innerHTML = r.nearPicks.length ? `Left out as part of your picks’ own stories: ${r.nearPicks.map(a => esc(a.title)).join(', ')}.` : '';
  }

  function init() {
    readHash(); renderControls(); renderPicks();
    document.querySelectorAll('input[name=mode]').forEach(r => r.onchange = () => { opts.mode = r.value; retuned(); });
    for (const k of KNOBS) $('#' + k).oninput = e => { opts[k] = Number(e.target.value); retuned(); };
    $('#fold').onchange = e => { opts.fold = e.target.checked; retuned(); };
    $('#hide-adult').onchange = e => { opts.adult = e.target.checked; retuned(); };
    $('#reset').onclick = () => { opts = { ...DEFAULTS }; retuned(); };
    $('#clear').onclick = () => { picks = []; repicked(); };
    $('#tuning').open = localStorage.getItem('tuning') === 'open';
    $('#tuning').ontoggle = () => localStorage.setItem('tuning', $('#tuning').open ? 'open' : 'closed');
    searchBox($('#rq'), $('#rfound'), {
      search: text => ask('search', text, { hideAdult: opts.adult }),
      row: a => `<span class="t">${titlesOf(a)}</span>
        <span class="choose"><button class="icon" data-w="1" tabindex="-1" aria-label="Like" title="Like">${ICON.like}</button><button class="icon" data-w="-1" tabindex="-1" aria-label="Dislike" title="Dislike">${ICON.dislike}</button></span>`,
      pick: (a, w) => add(a, Number(w ?? 1)), // enter likes it; the buttons say which
      none: 'No show by that name has recommendations',
    });
  }
  // the list is made the first time the tab is shown, and after that whenever the picks or settings change
  function show() { if (!started) { started = true; run(); } }

  return { init, show, add, weightOf };
})();
