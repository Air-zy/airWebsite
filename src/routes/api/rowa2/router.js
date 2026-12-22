const router = require('express').Router();

router.get('/board', require('./board.js'));
// above /:userid, or "cards" would be read as a user id
router.get('/cards', require('./cards.js').cards);
router.get('/abilities', require('./cards.js').abilities);
router.get('/weapons', require('./cards.js').weapons);
router.get('/:userid', require('./plrData.js'));

module.exports = router;