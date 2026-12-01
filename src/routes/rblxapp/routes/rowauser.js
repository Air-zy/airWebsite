const path = require('path');
const { readFile } = require('fs').promises;
const { getThumb, esc } = require('../rowautils');
const { idtoname } = require('../rblxutils');
const { playerSave } = require('../../api/rowa2/board.js');
const cards = require('./rowaCard.js');

// the page itself is public/ROWA/player.html, built into dist at boot like every other page. read once, the
// build only changes with a restart. a failed read is dropped so the next visit tries again
const PAGE = path.join(__dirname, '../../../dist/ROWA/player.html');
let page = null;
const template = () => (page ??= readFile(PAGE, 'utf8').catch(err => { page = null; throw err; }));

module.exports = async (req, res, next) => {
  const num_id = Number(req.params.userid);
  if (!Number.isInteger(num_id)) {
    return next();
  }

  const id = String(req.params.userid || '');
  let loss = '0', wins = '0';
  let displayName = id;

  // the same calls /api/rowa/:id and /api/roblox-user/:id make, without a round trip back into this server.
  // the save only has the fight log a rating is solved from, the number itself comes off the board. a ranked
  // player's save is the board's cached copy
  const [rowaRes, robloxRes, thumbRes] = await Promise.allSettled([playerSave(id), idtoname(id), getThumb(id)]);

  if (rowaRes.status === 'fulfilled') {
    const data = rowaRes.value.value || {}; // no datastore entry for this id
    loss = String(data.loss ?? loss);
    wins = String(data.wins ?? wins);
  } else {
    console.log('rowa fetch err', rowaRes.reason);
  }
  const ranked = rowaRes.value?.board;
  const rating = ranked ? `rating: ${ranked.rating} (#${ranked.rank})` : 'unranked';

  if (robloxRes.status === 'fulfilled') {
    const rdata = robloxRes.value;
    displayName = String(rdata.displayName) + " @" + String(rdata.name);
  } else {
    console.log('roblox fetch err', robloxRes.reason);
  }

  const truncate = (s, n = 200) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  const title = displayName;
  const desc = truncate(`${rating} \nwins: ${wins} \nlost: ${loss}`, 200);

  if (thumbRes.status === 'rejected') console.log("rowautils thumbErr:", thumbRes.reason);
  const userThumbnail = thumbRes.value;

  // the page gets the board, which holds a ranked player's save. anyone else's goes in the page, already read
  // above, < escaped so nothing in it can close the script tag. a failed read sends none, the page says so
  const save = !ranked && rowaRes.status === 'fulfilled'
    ? `\n<script type="application/json" id="pfSave">${JSON.stringify({ value: rowaRes.value.value ?? null }).replace(/</g, '\\u003c')}</script>` : '';

  try {
    let meta = `<meta property="og:title" content="${esc(title)}">`;

    // a player with a save unfurls with their card, big, and no description since the card says it all. the ?v=
    // is their rank, rating and record, so discord and cloudflare fetch a new one when those change (a new avatar
    // or playstyle alone waits for the next one). anyone else keeps the headshot and the text. trust proxy is on,
    // so req.protocol is the https the visitor used
    if (cards.available && rowaRes.status === 'fulfilled' && rowaRes.value.value) {
        const card = `${req.protocol}://${req.get('host')}/ROWA/${id}/card.png?v=${ranked ? `${ranked.rank}-${ranked.rating}` : 'u'}-${wins}-${loss}`;
        meta += `\n<meta property="og:image" content="${esc(card)}">`;
        meta += `\n<meta property="og:image:width" content="1200">`;
        meta += `\n<meta property="og:image:height" content="630">`;
        meta += `\n<meta property="og:image:alt" content="${esc(title)}">`;
        meta += `\n<meta name="twitter:card" content="summary_large_image">`;
        meta += `\n<meta name="twitter:image" content="${esc(card)}">`;
    } else {
        meta += `\n<meta name="description" content="${esc(desc)}">`;
        meta += `\n<meta property="og:description" content="${esc(desc)}">`;
        if (userThumbnail) {
            meta += `\n<meta property="og:image" content="${esc(userThumbnail)}">`;
            meta += `\n<meta name="twitter:image" content="${esc(userThumbnail)}">`;
            meta += `\n<link rel="image_src" href="${esc(userThumbnail)}">`;
            meta += `\n<meta property="og:image:alt" content="${esc(title)}">`;
        }
    }

    // the page's own title is a placeholder, theirs goes in its place and the preview tags after it
    const html = (await template()).replace(/<title>[^<]*<\/title>/i, () => `<title>${esc(title)}</title>\n${meta}${save}`);
    res.send(html);
  } catch (err) {
    console.log("injectile meta on rowa player html err:", err)
    res.status(500).end();
  }
};
