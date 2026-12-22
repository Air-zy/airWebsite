const envDecrypt = require('../../../FallbackEncryption/envDecrypt.js');

// what talent cards, abilities and weapons are called, and what the first two do and their tier, pulled from
// the game's registries so a new one shows up here as soon as it is pushed. the repo is private, so it takes a
// token. github gets asked for each at most once an hour
const REPO = 'https://api.github.com/repos/ROWA-dev/Changelog/contents/';
// head opens an entry and holds its key, a card's or weapon's id or an ability's module name, and a weapon's
// module name after it. nothing past end is an entry
const LISTS = {
  cards: { file: 'Cards/registry.luau', head: /\[(\d+)\]\s*=\s*\{/g, end: 'table.freeze(cardList)' },
  abilities: { file: 'Abilities/registry.luau', head: /\[manifold\.(\w+)\]\s*=\s*\{/g, end: 'table.freeze(abilityMeta)' },
  weapons: { file: 'Weps/registry.luau', head: /\[(\d+)\]\s*=\s*manifold\.(?:\w+\.)*(\w+)/g, end: 'table.freeze(wepList)' },
};

// a quoted luau string field inside one entry, "..." or '...'. the page drops these into html,
// so angle brackets never make it out
const field = (src, key) => {
  const m = src.match(new RegExp(`\\b${key}\\s*=\\s*(["'])((?:\\\\.|(?!\\1).)*)\\1`));
  return m ? m[2].replace(/\\(.)/g, '$1').replace(/[<>]/g, '') : undefined;
};

// each header owns the text up to the next one, so nested req tables need no brace counting
function parse(text, { head, end }) {
  const body = text.split(end)[0];
  const heads = [...body.matchAll(head)];
  const out = {};
  heads.forEach((h, i) => {
    const src = body.slice(h.index + h[0].length, heads[i + 1]?.index);
    // an ability has no name field, its module's name is the one saves hold. a weapon is only its module
    const name = field(src, 'name') || h[2] || (/\D/.test(h[1]) && h[1]);
    if (!name) return;
    out[h[1]] = {
      name,
      desc: field(src, 'desc') || '',
      tier: (src.match(/\btier\s*=\s*DraftTiers\.(\w+)/)?.[1] || 'common').toLowerCase(),
    };
  });
  return out;
}

async function load(list) {
  // decrypted here and not at boot, so a missing token only costs the names and tiers
  const token = envDecrypt(process.env.airKey, process.env.rowaRepoPat);
  const res = await fetch(`${REPO}${list.file}?ref=main`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.raw+json', 'User-Agent': 'airzy.ca' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`github ${res.status}`);
  return parse(await res.text(), list);
}

// the promise is the cache, and the last good copy covers a github hiccup
const serve = kind => {
  let cache = null, good = null;
  return async (req, res) => {
    if (!cache || Date.now() - cache.at > 3600e3) cache = { at: Date.now(), data: load(LISTS[kind]) };
    try {
      res.json(good = await cache.data);
    } catch (err) {
      cache = null;
      console.warn(`[rowa ${kind}]`, err.message);
      good ? res.json(good) : res.status(502).send(`${kind} registry unavailable`);
    }
  };
};
module.exports = { cards: serve('cards'), abilities: serve('abilities'), weapons: serve('weapons') };

// node src/routes/api/rowa2/cards.js
if (require.main === module) {
  const a = require('assert');
  const cards = parse(`
    local cardList:clType = {
      [1] = { name = "Underdog", desc = "take 15% less", innate = true },
      [10] = {
        name = "Haki",
        desc = "+10% weapon \\"damage\\"<b>",
        req = { strength = 6, Or = { {hvy = 2}, {med = 2} } },
        tier = DraftTiers.RARE,
      },
      [18] = { name = 'Side Shotgun', req = { card = 17 }, replaces = 17 },
    }
    table.freeze(cardList)
    local x = { [99] = { name = "not a card" } }
  `, LISTS.cards);
  a.deepStrictEqual(Object.keys(cards), ['1', '10', '18']);
  a.deepStrictEqual(cards[10], { name: 'Haki', desc: '+10% weapon "damage"b', tier: 'rare' });
  a.strictEqual(cards[18].tier, 'common');
  const abilities = parse(`
    [7] = manifold.Fulminate,
    local abilityMeta: {[ModuleScript]: meta} = {
      [manifold.StrongLeft] = { desc = "hook", req = { strength = 1 } },
      [manifold.flameDash] = { desc = "dash", req = { Or = { {med = 2}, {lht = 2} } }, tier = DraftTiers.EPIC },
    }
    table.freeze(abilityMeta)
  `, LISTS.abilities);
  a.deepStrictEqual(abilities, {
    StrongLeft: { name: 'StrongLeft', desc: 'hook', tier: 'common' },
    flameDash: { name: 'flameDash', desc: 'dash', tier: 'epic' },
  });
  const weapons = parse(`
    [2] = manifold.Medium.Swords.Katana,
    [17] = manifold.Heavy.GreatAxe.StarkAxe2
    }
    table.freeze(wepList)
    DEFAULT = 1, [3] = manifold.Nope
  `, LISTS.weapons);
  a.deepStrictEqual(Object.entries(weapons).map(([id, w]) => [id, w.name]), [['2', 'Katana'], ['17', 'StarkAxe2']]);
  console.log('cards ok');
}
