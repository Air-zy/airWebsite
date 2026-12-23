// the files /anime runs on, made every monday on alwaysdata by the anime4 repo's server/weekly.sh (its src/export.js says
// what's in them). the page does all the work in the browser, this only hands them on, brotlied as they came.
// the files point into each other, so a set of them has one version and is kept and swapped as a whole. the version is
// in the address, so browsers and cloudflare (which caches .bin) can keep a file for good
const fs = require('fs/promises');
const path = require('path');
const { promisify } = require('util');
const unbrotli = promisify(require('zlib').brotliDecompress);
const router = require('express').Router();
const cached = require('./cached.js');

const SOURCE = process.env.animeSource || 'https://airzy.alwaysdata.net/anime'; // or a folder

async function read(file) {
  if (!/^https?:/.test(SOURCE)) return fs.readFile(path.join(SOURCE, file));
  const res = await fetch(`${SOURCE}/${file}`, { signal: AbortSignal.timeout(15e3) });
  if (!res.ok) throw new Error(`${file}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// the last two sets, so a page opened just before a new one can still get the rest of its own
const sets = new Map(); // version -> its files, name -> bytes
const newest = cached('anime', async () => {
  const { version, files } = JSON.parse(await read('now.json'));
  if (!sets.has(version)) {
    const set = new Map(await Promise.all(files.map(async f => [f, await read(`${version}/${f}`)])));
    if (sets.size > 1) sets.delete(sets.keys().next().value);
    sets.set(version, set);
  }
  return version;
}, 3600e3, { wait: false });
newest().catch(() => {}); // at boot, so the first visitor doesn't wait for it

router.get('/now', async (req, res) => {
  res.set('Cache-Control', 'no-cache').json({ version: await newest() });
});

router.get('/:version/:file', async (req, res, next) => {
  await newest();
  const bytes = sets.get(req.params.version)?.get(req.params.file);
  if (!bytes) return next();
  res.vary('Accept-Encoding').set('Cache-Control', 'public, max-age=31536000, immutable').type('bin');
  if (req.acceptsEncodings('br')) return res.set('Content-Encoding', 'br').send(bytes);
  res.send(await unbrotli(bytes)); // a client without brotli, rare enough to unpack each time
});

module.exports = router;
