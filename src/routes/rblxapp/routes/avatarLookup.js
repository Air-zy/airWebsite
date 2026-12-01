// full body renders for the rowa2 podium. open cloud only does headshots, so this is the
// public thumbnails api through roproxy, same proxy as the username batch, no key needed.
// ?kind=headshot is the leaderboard's faces, one call for the lot instead of /roblox-thumb each
const { remember } = require('../rowautils.js');

const MAX_IDS = 100;   // what one upstream call takes

// the cdn urls come back tagged 30DAY, same reasoning as the headshot cache. 60px is a face's
// 30 css px on a 2x screen
const KINDS = {
  avatar:   { path: 'avatar', size: '420x420', cache: new Map() }, // user id -> image url
  headshot: { path: 'avatar-headshot', size: '60x60', cache: new Map() },
};
// the share card's figure, bigger than the podium's. not a ?kind, only the card asks for it
const CARD = { path: 'avatar', size: '720x720', cache: new Map() };

// true if roblox is still rendering some of them
async function fetchAvatars(ids, { path, size, cache }) {
  const url = `https://thumbnails.roproxy.com/v1/users/${path}?userIds=${ids.join(',')}&size=${size}&format=Png&isCircular=false`;
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('thumbnails ' + r.status);

  const { data = [] } = await r.json();
  for (const t of data) {
    if (t.state === 'Completed' && t.imageUrl) remember(cache, t.targetId, t.imageUrl);
  }
  return data.some(t => t.state === 'Pending');
}

module.exports = async (req, res) => {
  const ids = [...new Set(String(req.query.ids || '').split(',').map(Number))]
    .filter(n => Number.isInteger(n) && n > 0);
  if (!ids.length || ids.length > MAX_IDS) return res.status(400).json({ error: `need 1 to ${MAX_IDS} ids` });
  // own keys only, ?kind=constructor would find Object's
  const name = String(req.query.kind || 'avatar');
  const kind = Object.hasOwn(KINDS, name) && KINDS[name];
  if (!kind) return res.status(400).json({ error: 'kind is avatar or headshot' });
  const { cache } = kind;

  // whatever is cached still goes out, the page falls back to headshots for the rest
  await lookup(ids, kind).catch(err => console.error('[avatars]', err.message));
  res.json(Object.fromEntries(ids.filter(id => cache.has(id)).map(id => [id, cache.get(id)])));
};

// fills kind's cache for ids. an avatar nobody has asked for in a while comes back Pending first,
// one retry usually lands it
async function lookup(ids, kind) {
  const missing = () => ids.filter(id => !kind.cache.has(id));
  if (missing().length && await fetchAvatars(missing(), kind)) {
    await new Promise(r => setTimeout(r, 1500));
    await fetchAvatars(missing(), kind);
  }
}

// one player's 720px full body url for the share card, null when roblox has none yet
module.exports.cardFigure = async id => {
  await lookup([Number(id)], CARD).catch(err => console.error('[avatars]', err.message));
  return CARD.cache.get(Number(id)) ?? null;
};
