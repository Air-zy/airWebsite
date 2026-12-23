// the recommender off the page's own thread. data.js sends { id, call, args } and gets { id, out } or { id, error } back.
// the version in this file's own address goes on to recommend.js, or cloudflare could pair a new one with an old one
const code = import('./recommend.js' + location.search);
const json = bytes => JSON.parse(new TextDecoder().decode(bytes));
let S, rec; // shows.bin, and the recommender once graph.bin is in. data.js asks for nothing before that

// the columns the map draws from, for shows.bin or tags.bin
function drawn(C, count) {
  const adult = new Set(C.adult);
  return {
    ids: C.ids.slice(0, count), title: C.title.slice(0, count).map((t, i) => C.english[i] || t), year: C.year.slice(0, count),
    type: C.type.slice(0, count).map(t => S.types[t]), popularity: C.popularity.slice(0, count), genreList: C.genreList.slice(0, count), adult: C.ids.slice(0, count).map((_, i) => adult.has(i)),
  };
}

const calls = {
  // the map's shows, then the ones drawn around a related show: `at` is that show and `how` they're related
  shows(bytes) {
    S = json(bytes);
    const own = S.inGraph, how = k => S.how[k - 1] ?? null, spot = (C, d) => S.at.map((a, k) => C[a] + d[k] / 1e4);
    return {
      release: S.release, genres: S.genres, quality: S.quality, inGraph: own, related: S.related, ...drawn(S, own + S.related),
      x: [...S.x, ...spot(S.x, S.dx)], y: [...S.y, ...spot(S.y, S.dy)],
      at: [...S.x.map(() => -1), ...S.at], how: [...S.x.map(() => null), ...S.why.map(how)], island: S.island.map(how), top: [],
    };
  },
  async graph(bytes) {
    const D = json(bytes), { recommender } = await code;
    rec = recommender(S, D);
    return D.top;
  },
  tags(bytes) {
    const T = json(bytes);
    rec.addTagged(T);
    return { ...drawn(T, T.ids.length), x: T.x, y: T.y, near: T.near, tags: T.tags.map(l => l.map(t => T.tagNames[t])) };
  },
};

onmessage = async ({ data: { id, call, args } }) => {
  try { postMessage({ id, out: await (calls[call] ?? rec[call])(...args) }); }
  catch (err) { postMessage({ id, error: err.message }); }
};
