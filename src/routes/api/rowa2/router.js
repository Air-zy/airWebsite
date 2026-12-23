const router = require('express').Router();

router.get('/board', require('./board.js'));
router.get('/cards', require('./cards.js').cards);
router.get('/abilities', require('./cards.js').abilities);
router.get('/weapons', require('./cards.js').weapons);

module.exports = router;