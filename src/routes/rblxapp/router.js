const router = require('express').Router();

// the old rowa1 page and its links. /ROWA is a folder in dist, so static adds the slash first
router.get(['/rowa', '/rowa/game.html', '/rowa/leaderboards.html'], (req, res) => res.redirect(301, '/rowa2'));
router.get('/rowa/:userid', require('./routes/rowauser.js'));
router.get('/rowa/:userid/card.png', require('./routes/rowaCard.js'));

module.exports = router;
