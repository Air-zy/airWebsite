// the recommender and the searches behind /anime, all in the browser. S is shows.bin and D graph.bin, what they hold is
// at the top of src/export.js in the anime4 repo. a show is its index in S everywhere in here, ids only come in and go out.
//
// the graph is anilist's recommendation pairs, each as strong as the square root of its votes. every pick gets a
// personalised pagerank: a walk that starts at the pick, follows pairs in proportion to their strength and jumps back
// with chance alpha at each step. how much of the walk lands on a show is how close it is to the pick.
// - 'and' puts shows in between all the likes first (a weighted geometric mean of the walks), 'or' mixes each like's
//   own neighbours. beta is how much a well connected show is held back: 0 not at all, 1 fully
// - a dislike pushes a show down by how tied it is to the disliked one, with a walk that stays closer to home
// - 'anime3' is the old page's method: shortest paths summed over the likes, then year and score. no weights or dislikes
export function recommender(S, D) {
  const n = S.inGraph;
  const at = new Map(S.ids.map((id, i) => [id, i]));
  const adult = new Set(S.adult);

  // the pairs as flat arrays: show u's are off[u] .. off[u + 1], each to nbr[e] with votes[e]. deg is a show's strength in all
  const off = new Int32Array(n + 1);
  const ends = f => { let e = 0; for (let i = 0; i < n; i++) for (let k = 0, j = i; k < D.count[i]; k++, e++) f(i, j += D.gap[e], D.votes[e]); };
  ends((i, j) => { off[i + 1]++; off[j + 1]++; });
  for (let i = 0; i < n; i++) off[i + 1] += off[i];
  const nbr = new Int32Array(off[n]), votes = new Int32Array(off[n]), strength = new Float64Array(off[n]), fill = off.slice(0, n);
  ends((i, j, v) => { for (const [a, b] of [[i, j], [j, i]]) { nbr[fill[a]] = b; votes[fill[a]] = v; strength[fill[a]++] = Math.sqrt(v); } });
  const deg = new Float64Array(n);
  for (let u = 0; u < n; u++) for (let e = off[u]; e < off[u + 1]; e++) deg[u] += strength[e];
  const logDeg = deg.map(Math.log);

  // the relations that make a story, seasons and the rest, both ways
  const links = l => {
    const m = new Map(), add = (a, b) => { if (!m.has(a)) m.set(a, []); m.get(a).push(b); };
    let a = 0; l.a.forEach((gap, k) => { a += gap; add(a, a + l.b[k]); add(a + l.b[k], a); });
    return m;
  };
  const seasons = links(D.seasons), others = links(D.others);
  // a show's story: its whole chain of seasons, plus what's one relation away from any of them (a movie, a side
  // story). no further, or a crossover would join two franchises
  function story(i) {
    const chain = new Set([i]);
    for (const x of chain) for (const y of seasons.get(x) ?? []) chain.add(y); // a set's loop also visits what's added on the way
    const all = new Set(chain);
    for (const x of chain) for (const y of others.get(x) ?? []) all.add(y);
    return all;
  }

  // the last few answers of f(...args), so adding a pick only walks from that one
  const kept = (f, most) => {
    const m = new Map();
    return (...args) => {
      const key = args.join();
      if (!m.has(key)) { if (m.size >= most) m.delete(m.keys().next().value); m.set(key, f(...args)); }
      return m.get(key);
    };
  };
  const walk = kept((src, alpha) => {
    let p = new Float64Array(n), q = new Float64Array(n);
    p[src] = 1;
    for (let round = 0; round < 1000; round++) {
      q.fill(0); q[src] = alpha;
      for (let u = 0; u < n; u++) {
        if (!p[u]) continue;
        const m = (1 - alpha) * p[u] / deg[u];
        for (let e = off[u]; e < off[u + 1]; e++) q[nbr[e]] += m * strength[e];
      }
      let moved = 0; for (let u = 0; u < n; u++) moved += Math.abs(q[u] - p[u]);
      [p, q] = [q, p];
      if (moved < 1e-10) break;
    }
    return p;
  }, 100);
  // steps from one show to every other, for saying why something came up
  const steps = kept(src => {
    const h = new Int16Array(n).fill(-1), queue = [src];
    h[src] = 0;
    for (const u of queue) for (let e = off[u]; e < off[u + 1]; e++) if (h[nbr[e]] < 0) { h[nbr[e]] = h[u] + 1; queue.push(nbr[e]); }
    return h;
  }, 100);

  // a pick without pairs of its own (a movie, a special) counts as the related show it's drawn around
  const standsFor = i => i < n ? i : i < n + S.related ? S.at[i - n] : null;

  // when each show started, in years (2024.5 is summer 2024), and its score out of 100, the mean where it has none
  const aired = Float64Array.from({ length: n }, (_, i) => S.year[i] ? S.year[i] + Math.max(0, S.season[i] - 1) / 4 : NaN);
  const rated = Float64Array.from({ length: n }, (_, i) => S.score[i] || S.otherScore[i]);
  const known = rated.filter(x => x > 0), mean = known.reduce((t, x) => t + x, 0) / known.length;
  for (let i = 0; i < n; i++) rated[i] ||= mean;

  // anime3: eigenvector centrality, then dijkstra where a step costs 1 + 1 / (1 + strength) + the next show's centrality,
  // summed over the likes, x (1 + 0.02 per year old) / (score / 80). a show with no score is left out, one with no year counts as
  // year 0 and ends up last
  let centrality = null;
  function central() {
    let c = new Float64Array(n).fill(1 / n);
    for (let round = 0; round < 1000; round++) {
      const next = new Float64Array(n);
      for (let u = 0; u < n; u++) for (let e = off[u]; e < off[u + 1]; e++) next[nbr[e]] += c[u] * (1 + strength[e]);
      const norm = Math.sqrt(next.reduce((t, x) => t + x * x, 0)) || 1;
      let moved = 0; for (let u = 0; u < n; u++) { next[u] /= norm; moved += Math.abs(next[u] - c[u]); }
      c = next;
      if (moved < 1e-6) break;
    }
    return c;
  }
  function paths(src) {
    const dist = new Float64Array(n).fill(Infinity), hd = [0], hn = [src]; // a binary heap as two arrays, distance and show
    dist[src] = 0;
    const swap = (a, b) => { [hd[a], hd[b]] = [hd[b], hd[a]]; [hn[a], hn[b]] = [hn[b], hn[a]]; };
    while (hd.length) {
      const du = hd[0], u = hn[0], ld = hd.pop(), ln = hn.pop();
      if (hd.length) {
        hd[0] = ld; hn[0] = ln;
        for (let i = 0; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < hd.length && hd[l] < hd[m]) m = l; if (r < hd.length && hd[r] < hd[m]) m = r; if (m === i) break; swap(i, m); i = m; }
      }
      if (du !== dist[u]) continue;
      for (let e = off[u]; e < off[u + 1]; e++) {
        const v = nbr[e], t = du + 1 + 1 / (1 + strength[e]) + centrality[v];
        if (t >= dist[v]) continue;
        dist[v] = t; hd.push(t); hn.push(v);
        for (let i = hd.length - 1; i;) { const p = (i - 1) >> 1; if (hd[p] <= hd[i]) break; swap(i, p); i = p; }
      }
    }
    return dist;
  }
  function anime3(likes) {
    centrality ??= central();
    const total = new Float64Array(n);
    for (const p of likes) { const d = paths(p.g); for (let i = 0; i < n; i++) total[i] += d[i]; }
    const newest = S.year.reduce((a, b, i) => i < n && b > a ? b : a, 0);
    return total.map((t, i) => {
      const v = S.score[i] ? t * (1 + (newest - S.year[i]) * 0.02) / (S.score[i] / 80) : Infinity;
      return v < Infinity ? -v : -Infinity;
    });
  }

  // a log score for every show with pairs, higher is better
  function scores(used, { mode, beta, alphaLike, alphaDislike, dislike, recency, quality }) {
    const likes = used.filter(p => p.w > 0), W = likes.reduce((t, p) => t + p.w, 0);
    if (mode === 'anime3') return likes.length ? anime3(likes) : new Float64Array(n).fill(-Infinity);
    const score = new Float64Array(n);
    // how close every show is to a pick, held back by beta, the closest one counting 1
    const closeness = (p, alpha, beta) => {
      const c = walk(p.g, alpha).map((x, i) => x * Math.exp(-beta * logDeg[i]));
      let most = 0; for (let i = 0; i < n; i++) if (i !== p.g && c[i] > most) most = c[i];
      return c.map(x => x / most);
    };
    if (!likes.length) for (let i = 0; i < n; i++) score[i] = (1 - beta) * logDeg[i]; // only dislikes: well connected shows
    else if (mode === 'or') {
      for (const p of likes) { const c = closeness(p, alphaLike, beta); for (let i = 0; i < n; i++) score[i] += p.w / W * c[i]; }
      for (let i = 0; i < n; i++) score[i] = Math.log(score[i] + 1e-300);
    } else {
      for (const p of likes) { const v = walk(p.g, alphaLike); for (let i = 0; i < n; i++) score[i] += p.w / W * Math.log(v[i] + 1e-300); }
      for (let i = 0; i < n; i++) score[i] -= beta * logDeg[i];
    }
    for (const p of used) if (p.w < 0) { const c = closeness(p, alphaDislike, 1); for (let i = 0; i < n; i++) score[i] += dislike * p.w * c[i]; }
    const today = new Date(), now = today.getUTCFullYear() + today.getUTCMonth() / 12;
    if (recency) for (let i = 0; i < n; i++) if (aired[i] < now) score[i] -= recency * Math.log1p(now - aired[i]);
    if (quality) for (let i = 0; i < n; i++) score[i] += quality * Math.log(rated[i] / 100);
    return score;
  }

  const between = (a, b) => { for (let e = off[a]; e < off[a + 1]; e++) if (nbr[e] === b) return votes[e]; return null; }; // null: no pair
  const name = i => S.english[i] || S.title[i];
  const card = i => ({
    id: S.ids[i], title: S.title[i], english: S.english[i] || null, year: S.year[i] || null, type: S.types[S.type[i]],
    picture: S.picture[i] || null, banner: S.banner[i] || null, adult: adult.has(i), popularity: S.popularity[i],
    score: S.score[i] || Math.round(S.otherScore[i]) || null, inGraph: i < n, genres: S.genreList[i].map(g => S.genres[g]),
  });

  // picks: [[id, weight]], above 0 liked, below 0 disliked
  function recommend(picks, o) {
    const started = performance.now(), used = [], ignored = [], unknown = [];
    for (const [id, w] of picks) {
      const i = at.get(id), g = i === undefined ? null : standsFor(i);
      if (i === undefined) unknown.push(id); // placed by tags, or merged into another entry since the link was made
      else if (g === null) ignored.push(i);
      else used.push({ i, w, g });
    }
    const score = scores(used, o);

    // best first without the picks. a show whose story is already listed folds under it, and the picks' own stories
    // go in a list of their own
    const picked = new Set(used.flatMap(p => [p.i, p.g])), own = new Set(o.fold ? [...picked].flatMap(i => [...story(i)]) : []);
    const order = [];
    for (let i = 0; i < n; i++) if (score[i] > -Infinity && !picked.has(i) && !(o.hideAdult && adult.has(i))) order.push(i);
    order.sort((a, b) => score[b] - score[a]);
    const groups = [], groupOf = new Map(), nearPicks = [];
    for (const i of order) {
      if (groups.length >= o.limit) break;
      if (own.has(i)) { if (nearPicks.length < 30) nearPicks.push(i); continue; }
      if (groupOf.has(i)) { groupOf.get(i).push(i); continue; }
      const folded = [];
      groups.push([i, folded]);
      if (o.fold) for (const x of story(i)) if (!groupOf.has(x)) groupOf.set(x, folded);
    }

    const named = i => ({ id: S.ids[i], title: name(i) });
    return {
      picks: used.map(p => ({ ...named(p.i), via: p.i === p.g ? null : named(p.g), banner: S.banner[p.i] || null, picture: S.picture[p.i] || null, genres: card(p.i).genres })),
      ignored: ignored.map(named), unknown,
      results: groups.map(([i, folded]) => ({
        ...card(i), folded: folded.map(named),
        why: used.map(p => ({ id: S.ids[p.i], w: p.w, steps: steps(p.g)[i], votes: between(p.g, i) })),
      })),
      nearPicks: nearPicks.map(named), ms: Math.round(performance.now() - started),
    };
  }

  // the most popular shows of the season under way, for when there are no picks. one with fewer than 10 has only just
  // begun and gives way to the one before
  function season({ hideAdult = false } = {}) {
    const date = new Date();
    for (let k = date.getUTCFullYear() * 4 + Math.floor(date.getUTCMonth() / 3), tries = 0; tries < 4; k--, tries++) {
      const year = Math.floor(k / 4), list = [];
      for (let i = 0; i < S.ids.length; i++) if (S.year[i] === year && S.season[i] === k % 4 + 1 && S.popularity[i] && !(hideAdult && adult.has(i))) list.push(i);
      if (list.length >= 10) return { season: ['winter', 'spring', 'summer', 'fall'][k % 4], year, results: list.sort((a, b) => S.popularity[b] - S.popularity[a]).slice(0, 40).map(card) };
    }
    return { season: null, results: [] };
  }

  // for the picks it looks through the page's shows, for the map through what's on it, the ones placed by tags too once
  // they're loaded. an exact title first, then a match at the start of a word, then inside one, the most popular first in each
  const entry = (T, adult, i) => ({ id: T.ids[i], title: T.title[i], english: T.english[i] || null, popularity: T.popularity[i], adult: adult.has(i), lower: [T.title[i].toLowerCase(), (T.english[i] || '').toLowerCase()] });
  const titles = S.ids.map((id, i) => ({ ...entry(S, adult, i), i }));
  function search(text, { hideAdult = false, onMap = false } = {}) {
    const q = text.toLowerCase(), start = new RegExp(`(^|[^\\p{L}\\p{N}])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u'), hits = [];
    for (const t of titles) {
      if (hideAdult && t.adult || (onMap ? t.i >= n + S.related : t.i === undefined)) continue;
      const rank = Math.min(...t.lower.map(s => s === q ? 0 : !s.includes(q) ? 3 : start.test(s) ? 1 : 2));
      if (rank < 3) hits.push([rank, t]);
    }
    return hits.sort((a, b) => a[0] - b[0] || b[1].popularity - a[1].popularity).slice(0, 8)
      .map(([, t]) => t.i === undefined ? { id: t.id, title: t.title, english: t.english } : card(t.i));
  }
  function addTagged(T) {
    const adult = new Set(T.adult);
    T.ids.forEach((id, i) => { if (!at.has(id)) titles.push(entry(T, adult, i)); });
  }

  // one map show, when it's selected: how strong each partner is (the walk's score the map ranked them by, by forward
  // push as there: a full walk takes 25 times as long), the votes on the pair (null: they're tied through other shows), the partner's
  // votes in all, and the other dots of its story. all map indices
  const storyDots = new Map(D.stories.flatMap(l => l.map(i => [i, l])));
  const allVotes = i => { let t = 0; for (let e = off[i]; e < off[i + 1]; e++) t += votes[e]; return t; };
  function show(src) {
    const { alpha, eps, beta, tau } = D.walk, p = new Map(), r = new Map([[src, 1]]), queue = [src], queued = new Set(queue);
    while (queue.length) {
      const u = queue.pop(), ru = r.get(u); queued.delete(u);
      if (ru <= eps * deg[u]) continue;
      p.set(u, (p.get(u) ?? 0) + alpha * ru); r.set(u, 0);
      const m = (1 - alpha) * ru / deg[u];
      for (let e = off[u]; e < off[u + 1]; e++) {
        const v = nbr[e], rv = (r.get(v) ?? 0) + m * strength[e];
        r.set(v, rv);
        if (rv > eps * deg[v] && !queued.has(v)) { queued.add(v); queue.push(v); }
      }
    }
    const t = tau === 'mean' ? deg.reduce((a, b) => a + b, 0) / n : Number(tau ?? 0);
    return {
      partners: D.top[src].map(i => ({ i, score: (p.get(i) ?? 0) / Math.pow(deg[i] + t, beta), votes: between(src, i), total: allVotes(i) })),
      story: (storyDots.get(src) ?? []).filter(i => i !== src),
    };
  }

  return { recommend, season, search, addTagged, show };
}
