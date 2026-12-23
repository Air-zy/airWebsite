const { rbxApiKey, remember } = require('./rowautils.js');

const roUNameIDcache = new Map(); // String(user id) -> roblox user

// the open cloud key is shared with the rowa board and its saves, and the 1k/min is per key.
// cap the fallback so a bad roproxy day cannot starve them.
// a budget per minute for every request together, so a few requests at once can't spend the whole quota
const OC_FALLBACK_CAP = 200;
let ocLeft = 0, ocResetAt = 0;

// open cloud instead of users.roblox.com, a 1k/min key quota instead of an ip throttle
async function idtoname(userId) {
    // digits only. the router turns %2F back into /, so ..%2F.. walked this url onto any open cloud path with our key
    if (!/^\d+$/.test(String(userId))) throw new Error(`bad user id ${userId}`);
    const cached = roUNameIDcache.get(String(userId));
    if (cached) return cached;

    const response = await fetch(`https://apis.roblox.com/cloud/v2/users/${userId}`, {
        headers: { 'x-api-key': rbxApiKey },
        signal: AbortSignal.timeout(8000)
    });

    if (!response.ok) {
        throw new Error(`Failed to fetch user ${userId}: ${response.status} ${response.statusText}`);
    }

    // shape matches the old endpoint for the fields anyone uses, id name displayName
    return remember(roUNameIDcache, String(userId), await response.json());
}

const wait = ms => new Promise(r => setTimeout(r, ms));

// up to 200 users in one call. one retry only, open cloud takes over in seconds when roproxy throttles
async function askRoproxy(userIds, retry = true) {
    try {
        const res = await fetch("https://users.roproxy.com/v1/users", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ userIds, excludeBannedUsers: false }),
            signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()).data ?? [];
    } catch (err) {
        if (!retry) throw err;
        await wait(600);
        return askRoproxy(userIds, false);
    }
}

// { id: user }, null for one nobody could find
async function fetchUsersByIds(ids) {
    const out = Object.create(null);
    const toFetch = [];
    for (const id of new Set(ids.map(Number).filter(Number.isFinite))) {
        out[id] = roUNameIDcache.get(String(id)) ?? null;
        if (!out[id]) toFetch.push(id);
    }

    try {
        for (let i = 0; i < toFetch.length; i += 200) {
            if (i) await wait(1200);
            for (const u of await askRoproxy(toFetch.slice(i, i + 200))) out[u.id] = remember(roUNameIDcache, String(u.id), u);
        }
    } catch (err) {
        console.error('[names] roproxy batch failed:', err.message);
    }

    // whatever roproxy did not return, ask open cloud one at a time. slower per user but
    // authenticated, so it still works when the shared proxy is refusing everyone.
    const missing = toFetch.filter(id => !out[id]);
    if (missing.length) {
        if (Date.now() > ocResetAt) {
            ocResetAt = Date.now() + 60 * 1000;
            ocLeft = OC_FALLBACK_CAP;
        }
        const take = missing.slice(0, ocLeft);
        ocLeft -= take.length;
        if (missing.length > take.length) {
            console.warn(`[names] ${missing.length} missing, only falling back for ${take.length} to protect the open cloud quota`);
        } else {
            console.log(`[names] roproxy missed ${take.length}, falling back to open cloud`);
        }

        let i = 0;
        await Promise.all(Array.from({ length: Math.min(10, take.length) }, async () => {
            while (i < take.length) {
                const id = take[i++];
                // idtoname shares roUNameIDcache, so these get cached the same way
                const u = await idtoname(id).catch(() => null);
                if (u) out[id] = u;
            }
        }));
    }

    return out;
}

module.exports = { idtoname, fetchUsersByIds };
