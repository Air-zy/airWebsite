const path = require('path');
const router = require('express').Router();

const PRODUCTION_PUBLIC_DIRECTORY = path.join(__dirname, '../dist');
// the page's .br from the boot (modules/precompress.js), or the page itself until that's written
const page = file => require('../modules/precompress.js').page(file, PRODUCTION_PUBLIC_DIRECTORY);

// / and /home are the same page on purpose, same for /change and /coinsort
router.get('/',           page('/index.html'));
router.get('/home',       page('/index.html'));
router.get('/c4',         page('/c4/connect4.html'));
router.get('/roblox',     page('/roblox/roblox.html'));
router.get('/avyTos',     page('/avyTOS.html'));
router.get('/avyprivacy', page('/avyPrivacy.html'));
router.get('/change',     page('/change.html'));
router.get('/quad',       page('/quadratic.html'));
router.get('/coinsort',   page('/change.html'));
router.get('/journal',    page('/journal/journal.html'));
router.get('/encryption', page('/encryption/cbc.html'));
router.get('/trafic',     page('/api.html'));
router.get('/rowa2',      page('/ROWA/rowa2.html'));
router.get('/rowa2/tourny', page('/ROWA/tourny.html'));
router.get('/posing',     page('/ROWA/posing.html'));
router.get('/chess',      page('/chess.html'));
// the map is /anime/, its folder's index.html. this is the same page with its other tab open
router.get('/anime/recommend', page('/anime/index.html'));
// the page before it, for old links
router.get(['/anime3', '/anime3/main.html'], (req, res) => res.redirect(301, '/anime/'));

module.exports = router;
