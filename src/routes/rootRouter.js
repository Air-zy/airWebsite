const router = require('express').Router();

const envDecrypt = require('../FallbackEncryption/envDecrypt.js');
const requireToken = require('./middleware/requireToken.js');
const makeWebhook = require('./webhooks/webhook.js');
const { limiter } = require('./middleware/ratelimit.js');

const whookPass = envDecrypt(process.env.airKey, process.env.whookPass);
const clusterAcolyteToken = process.env.airClusterAcolyteToken;

router.use('/cli',         require('./cli.js')         ); // the whole site as text, for curl and the terminal page
router.get('/info',        require('./info.js')        );
router.get('/cookies',     require('./cookies.js')     );

router.post('/webhook',    requireToken(whookPass), makeWebhook(process.env.dwebhook)    );
router.post('/webhook2',   requireToken(whookPass), makeWebhook(process.env.wn_dwebhook) );

// one per page view, and a new ip is a new entry in the visitor registry for good
router.post('/c',          limiter({ windowMs: 60 * 60 * 1000, max: 120 }), require('./c.js') );
router.post('/validate-me', require('./validate_me.js') );

// nfetch decrypts the header instead of comparing it raw
router.post('/nfetch',
  requireToken(clusterAcolyteToken, h => envDecrypt(process.env.publicClusterKey, h)),
  require('./nfetch.js')
);

module.exports = router;
