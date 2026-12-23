const envDecrypt = require('../../FallbackEncryption/envDecrypt.js');
// one open cloud key for everything roblox, rblxutils and the rowa2 routes read it from here
const rbxApiKey = envDecrypt(process.env.airKey, process.env.rowaCloudApi)

// a second key with only legacy-asset:manage, for the rowa2 3d avatars. optional, without
// it the page keeps the 2d renders
const assetKey = process.env.rowaCloudApiLegacyAsset
    ? envDecrypt(process.env.airKey, process.env.rowaCloudApiLegacyAsset)
    : null;

// a cache keyed by ids a visitor picks has to stop somewhere, past this the oldest goes. the whole rowa game was
// ~200 saves in 2026-11. an open cloud user carries its bio, 180 to 580 bytes measured, so 10k of them is ~15 MB at worst
const CACHE_MAX = 10000;
function remember(map, key, value) {
    map.set(key, value);
    if (map.size > CACHE_MAX) map.delete(map.keys().next().value);
    return value;
}

// the rowa player datastore, list it or add /<userid> for one entry
const ENTRIES = 'https://apis.roblox.com/cloud/v2/universes/8502229770/data-stores/plrDataV3/scopes/global/entries';
// the ranked board, an ordered datastore of userid -> max(0, round(rating)). the game writes a row when its
// player leaves a server, once they have 5 weight of rated fights, and never removes one. needs the key's
// universe.ordered-data-store.scope.entry:read
const BOARD = 'https://apis.roblox.com/cloud/v2/universes/8502229770/ordered-data-stores/ratingBoardV1/scopes/global/entries';

// the entry value, undefined if roblox has none for that id
async function getPlrData(userid) {
    // digits only, same as idtoname: an id of .. would resolve this url onto another open cloud path with our key
    if (!/^\d+$/.test(String(userid))) return undefined;
    const res = await fetch(`${ENTRIES}/${encodeURIComponent(userid)}`, {
        headers: { 'x-api-key': rbxApiKey },
        signal: AbortSignal.timeout(8000)
    });
    if (res.status === 404) return undefined;
    if (!res.ok) throw new Error(`save ${userid} ${res.status}`);
    return (await res.json()).value;
}

// the cdn urls come back tagged 30DAY so they are stable for ages, and this shares
// the same 1k/min open cloud quota as the rowa board. worth not refetching.
const thumbCache = new Map(); // String(user id) -> image url

async function getThumb(userid) {
    const hit = thumbCache.get(String(userid));
    if (hit) return hit;

    const url = `https://apis.roblox.com/cloud/v2/users/${userid}:generateThumbnail`;
    const rbxApiRes = await fetch(url, {
        headers: { 'x-api-key': rbxApiKey },
        signal: AbortSignal.timeout(8000)
    });
    if (!rbxApiRes.ok) return null;

    // long running operation, no response object until its done
    const data = await rbxApiRes.json();
    const imageUri = data && data.response && data.response.imageUri;
    if (!imageUri) return null;

    return remember(thumbCache, String(userid), imageUri);
};

// raw asset bytes by id (models, meshes, images). keeps the promise so parallel asks share
// one download, and drops the oldest past the cap so big meshes cant pile up in memory
const ASSET_CACHE_MAX = 64 * 1024 * 1024;
const assetCache = new Map(); // id -> { job, size }, size is 0 until it's here
let assetBytes = 0;

function getAsset(id) {
    if (assetCache.has(id)) return assetCache.get(id).job;
    const entry = { size: 0 };
    entry.job = (async () => {
        if (!assetKey) throw new Error('no asset key');
        const meta = await fetch(`https://apis.roblox.com/asset-delivery-api/v1/assetId/${id}`, {
            headers: { 'x-api-key': assetKey },
            signal: AbortSignal.timeout(8000)
        });
        if (!meta.ok) throw new Error(`asset ${id} ${meta.status}`);
        // a short lived cdn link, node fetch handles the gzip
        const { location } = await meta.json();
        const file = await fetch(location, { signal: AbortSignal.timeout(15000) });
        if (!file.ok) throw new Error(`asset ${id} cdn ${file.status}`);
        const buf = Buffer.from(await file.arrayBuffer());

        // only ones that are here can go. waiting on one still downloading, while it waited on this one, hung both
        entry.size = buf.length;
        assetBytes += entry.size;
        for (const [k, v] of assetCache) {
            if (assetBytes <= ASSET_CACHE_MAX) break;
            if (v === entry || !v.size) continue;
            assetCache.delete(k);
            assetBytes -= v.size;
        }
        return buf;
    })();
    assetCache.set(id, entry);
    entry.job.catch(() => assetCache.delete(id));
    return entry.job;
}

// text going into html or svg, quotes included so it's safe in an attribute too
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

module.exports = { rbxApiKey, assetKey, ENTRIES, BOARD, getPlrData, getThumb, getAsset, remember, esc };
