// the page's data. it's made ahead of time in the anime4 repo and handed on by /api/anime. the recommender works in
// worker.js, since ten picks take a phone over a second. this side downloads the files and asks the worker things
const worker = new Worker('/anime/worker.js' + new URL(document.currentScript.src).search, { type: 'module' });
const waiting = new Map(); // question number -> [resolve, reject]
let asked = 0;
worker.onmessage = ({ data: { id, out, error } }) => {
  const [ok, no] = waiting.get(id);
  waiting.delete(id);
  if (error) no(new Error(error)); else ok(out);
};
worker.onerror = () => { for (const [, no] of waiting.values()) no(new Error('the recommender didn’t start')); waiting.clear(); };
const tell = (call, args, handOver = []) => new Promise((ok, no) => {
  waiting.set(++asked, [ok, no]);
  worker.postMessage({ id: asked, call, args }, handOver);
});

// the files point into each other, so they all come from the one version /now names
const got = r => { if (!r.ok) throw new Error(`the server answered ${r.status}`); return r; };
const version = fetch('/api/anime/now').then(got).then(r => r.json()).then(r => r.version);
const file = async name => got(await fetch(`/api/anime/${await version}/${name}.bin`)).arrayBuffer();
const hand = (name, file, ready) => Promise.all([file, ready]).then(([bytes]) => tell(name, [bytes], [bytes]));

// one after the other: at the same time they'd share the line, and the dots only need the first
const shows = file('shows'), graph = shows.then(() => file('graph'));
const showsLoaded = hand('shows', shows);              // -> what the map draws, all but the lines
const graphLoaded = hand('graph', graph, showsLoaded); // -> each map show's partners, best first
const loadTags = () => hand('tags', file('tags'), graphLoaded);
const ask = async (call, ...args) => { await graphLoaded; return tell(call, args); };
