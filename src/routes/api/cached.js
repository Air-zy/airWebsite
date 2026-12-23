// something slow read at most every ttl (30s unless told), one read at a time. a failed read serves the last good copy
// and tries again in 30s, only a first read that fails throws. get.set(value) swaps in what a save just wrote.
// with { wait: false } only the first read is waited for, later ones happen behind the last copy
const RETRY = 30 * 1000;
module.exports = (name, read, ttl = RETRY, { wait = true } = {}) => {
  let data = null;
  let fetchedAt = 0;
  let reading = null;
  let saves = 0; // a read that was out when a save landed may hold the copy from before it, so it's dropped

  async function get() {
    if (!data || Date.now() - fetchedAt > ttl) {
      const savesAtStart = saves;
      reading ??= read()
        .then(d => {
          if (saves !== savesAtStart) return;
          data = d;
          fetchedAt = Date.now();
        })
        .catch(err => {
          if (!data) throw err;
          fetchedAt = Date.now() - ttl + RETRY;
          console.error(`[${name}] read failed, serving the last copy:`, err.message);
        })
        .finally(() => { reading = null; });
      if (wait || !data) await reading;
    }
    return data;
  }

  get.set = next => {
    saves++;
    data = next;
    fetchedAt = Date.now();
    return next;
  };
  return get;
};

// node src/routes/api/cached.js
if (require.main === module) {
  const a = require('assert');
  (async () => {
    let reads = 0, down = false;
    const get = module.exports('test', async () => {
      reads++;
      if (down) throw new Error('down');
      return { n: reads };
    });

    const [x, y] = await Promise.all([get(), get()]);
    a.strictEqual(reads, 1, 'two at once share one read');
    a.strictEqual(x, y);
    await get();
    a.strictEqual(reads, 1, 'fresh for 30s');
    get.set({ n: 'saved' });
    a.deepStrictEqual(await get(), { n: 'saved' }, 'a save shows straight away');

    const now = Date.now;
    Date.now = () => now() + 31 * 1000;
    down = true;
    a.deepStrictEqual(await get(), { n: 'saved' }, 'a failed read serves the last copy');
    a.strictEqual(reads, 2);
    await get();
    a.strictEqual(reads, 2, 'and waits before trying again');
    Date.now = now;

    let long = 0;
    const slowly = module.exports('test', async () => ++long, 3600e3);
    await slowly();
    Date.now = () => now() + 59 * 60e3;
    a.strictEqual(await slowly(), 1, 'an hour long ttl holds for the hour');
    Date.now = () => now() + 61 * 60e3;
    a.strictEqual(await slowly(), 2);
    Date.now = now;

    let n = 0;
    const behind = module.exports('test', async () => ++n, 3600e3, { wait: false });
    a.strictEqual(await behind(), 1, 'the first read is waited for');
    Date.now = () => now() + 61 * 60e3;
    a.strictEqual(await behind(), 1, 'a later one is not');
    await new Promise(setImmediate);
    a.strictEqual(await behind(), 2, 'but is there the next time');
    Date.now = now;

    let release;
    const slow = module.exports('test', () => new Promise(r => { release = r; }));
    const out = slow();
    slow.set({ n: 'saved' });
    release({ n: 'from before the save' });
    a.deepStrictEqual(await out, { n: 'saved' }, 'a read that was out during a save does not undo it');
    a.deepStrictEqual(await slow(), { n: 'saved' });

    await a.rejects(module.exports('test', async () => { throw new Error('down'); })(), /down/, 'nothing to serve yet, so it throws');
    console.log('cached ok');
  })();
}
