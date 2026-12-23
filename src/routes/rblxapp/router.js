const router = require('express').Router();
const { limiter } = require('../middleware/ratelimit.js');

// the old rowa1 page and its links. /ROWA is a folder in dist, so static adds the slash first
router.get(['/rowa', '/rowa/game.html', '/rowa/leaderboards.html'], (req, res) => res.redirect(301, '/rowa2'));
router.get('/rowa/:userid', require('./routes/rowauser.js'));
// drawing one is about a second of the host's cpu, and a new id is a new card
router.get('/rowa/:userid/card.png', limiter({ windowMs: 60 * 1000, max: 10 }), require('./routes/rowaCard.js'));

module.exports = router;
