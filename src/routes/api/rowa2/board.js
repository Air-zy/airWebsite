const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { rbxApiKey, BOARD, getPlrData } = require('../../rblxapp/rowautils.js');

// the pages' own save code (public/ROWA/playstyle.js), so the board ranks on the error a profile shows and a
// share card names the style a profile does. it's an es module and this is commonjs, a data: url imports it on
// any node
const shared = fs.promises.readFile(path.join(__dirname, '../../../public/ROWA/playstyle.js'), 'utf8')
  .then(src => import('data:text/javascript;base64,' + Buffer.from(src).toString('base64')));

// the ranked board and the save of each player on it, best first. players off the board are
// never fetched. a row and its save both change when that player leaves a server, so a save is
// only fetched again once its rating moves, or after an hour for anything else in it
const BOARD_TTL = 5 * 60 * 1000;
const SAVE_TTL = 60 * 60 * 1000;

// a page is up to 100 rows, so this is one call until the board passes 100 players
async function listBoard() {
  const rows = [];
  let pageToken = '';
  do {
    // built by hand, URLSearchParams would send the space as + and roblox wants %20
    const url = `${BOARD}?orderBy=value%20desc&maxPageSize=100` + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
    const res = await fetch(url, { headers: { 'x-api-key': rbxApiKey }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`board ${res.status} ${(await res.text()).slice(0, 200)}`);
    const body = await res.json();
    for (const e of body.orderedDataStoreEntries || []) rows.push({ id: String(e.id), rating: Number(e.value) });
    pageToken = body.nextPageToken || '';
  } while (pageToken);
  return rows;
}

// the promise is the cache, so two people loading at once share one call. a failed one is dropped,
// unless a newer one already took its place
let list = null;
function rows() {
  if (!list || Date.now() - list.at > BOARD_TTL) {
    const data = listBoard();
    list = { at: Date.now(), data };
    data.catch(() => { if (list?.data === data) list = null; });
  }
  return list.data;
}

// 8 at a time, the first load after a boot asks for every save at once
let active = 0;
const queue = [];
function pump() {
  while (active < 8 && queue.length) {
    active++;
    queue.shift()().finally(() => { active--; pump(); });
  }
}
const limited = fn => new Promise((resolve, reject) => { queue.push(() => fn().then(resolve, reject)); pump(); });

const saves = new Map(); // userid -> { rating, at, job }
function save({ id, rating }) {
  let s = saves.get(id);
  if (!s || s.rating !== rating || Date.now() - s.at > SAVE_TTL) {
    const job = limited(() => getPlrData(id));
    s = { rating, at: Date.now(), job };
    saves.set(id, s);
    job.catch(() => { if (saves.get(id) === s) saves.delete(id); });
  }
  return s.job;
}

// a save's fight log, null when it has none or it won't read
function logOf({ parseLog }, value) {
  const r = value?.rating;
  if (!r) return null;
  try {
    return parseLog(r.zbase64 ? zlib.zstdDecompressSync(Buffer.from(r.zbase64, 'base64')) : Buffer.from(r.base64, 'base64'));
  } catch { return null; }
}

// the rows with their saves joined on, once per list, best first. the game's board goes by the rating
// alone, this goes by the rating less its error, the bottom of the I on /rowa2, so a rating the game is
// still unsure of sits under a lower one it is surer of. a tie keeps the game's order. a save that fails
// keeps its row, with no stats and so no error, on its rating alone until the next list
let joined = null;
function players() {
  const from = rows();
  if (joined?.from !== from) {
    joined = {
      from,
      data: Promise.all([from, shared]).then(async ([list, code]) => {
        const out = await Promise.all(list.map(async row => ({
          ...row,
          value: await save(row).catch(err => { console.error('[rowa board]', err.message); return null; })
        })));
        const sure = new Map(out.map(p => [p, p.rating - (code.ratingError(logOf(code, p.value), p.rating) || 0)]));
        return out.sort((a, b) => sure.get(b) - sure.get(a));
      })
    };
  }
  return joined.data;
}

module.exports = async (req, res) => {
  try {
    res.json(await players());
  } catch (err) {
    console.error('[rowa board]', err.message);
    res.status(502).json({ error: 'board unavailable' });
  }
};

// the board best first, each row { id, rating, value } with value its save or null. the share card works
// out playstyles from it, with the same shared code
module.exports.players = players;
module.exports.shared = shared;

// where one player sits, null when they are not on the board or it is down. the rig route only
// builds avatars for players on it. the order needs everyone's save, cached as above
module.exports.rankOf = async id => {
  const list = await players().catch(() => []);
  const i = list.findIndex(p => p.id === String(id));
  return i < 0 ? null : { rank: i + 1, rating: list[i].rating };
};

// { value, board }: a player's save, undefined when roblox has none, and where they sit or null. a ranked
// player's save comes off this cache, so their profile costs roblox nothing, anyone else's is read fresh.
// rejects only when roblox does
module.exports.playerSave = async id => {
  const board = await module.exports.rankOf(id);
  const cached = board && await save({ id: String(id), rating: board.rating }).catch(() => undefined);
  return { value: cached ?? await getPlrData(id), board };
};
