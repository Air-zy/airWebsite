const crypto = require('crypto');
const envDecrypt = require('../../FallbackEncryption/envDecrypt.js');

// throws at boot if sessionSecret is missing, which is what we want.
// never fall back to a default, a guessable signing key means forgeable cookies.
const SECRET = envDecrypt(process.env.airKey, process.env.sessionSecret);

const NAME = 'airzy_session';
const DAY = 24 * 60 * 60 * 1000;
const MAX_AGE = 7 * DAY;
// renewing stops this long after the login, so a stolen cookie can't be kept alive forever
const MAX_SESSION = 30 * DAY;

function sign(data) {
  return crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
}

// ponytail: no per token revocation before expiry. rotating sessionSecret logs everyone out.
// if per device logout is ever needed, add a tokenVersion int to the account doc and mix it into the signature
function makeToken(data) {
  return `${data}.${sign(data)}`;
}

// returns the data string or null. last dot separated field must be the expiry.
function readToken(token) {
  if (typeof token !== 'string') return null;

  const i = token.lastIndexOf('.');
  if (i < 1) return null;

  const data = token.slice(0, i);
  const got = Buffer.from(token.slice(i + 1), 'base64url');
  const want = Buffer.from(sign(data), 'base64url');

  // timingSafeEqual throws on length mismatch so check that first
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;

  const parts = data.split('.');
  if (!(Number(parts[parts.length - 1]) > Date.now())) return null;

  return data;
}

function setAuthCookie(req, res, uid, loginAt = Date.now()) {
  const maxAge = Math.min(MAX_AGE, loginAt + MAX_SESSION - Date.now());
  res.cookie(NAME, makeToken(`${uid}.${loginAt}.${Date.now() + maxAge}`), {
    httpOnly: true,
    secure: req.secure, // https in prod via trust proxy, off on localhost
    sameSite: 'Lax',
    maxAge
  });
}

function clearAuthCookie(req, res) {
  res.clearCookie(NAME, { httpOnly: true, secure: req.secure, sameSite: 'Lax' });
}

function attachUser(req, res, next) {
  const data = readToken(req.cookies?.[NAME]);
  if (data) {
    // a cookie from before loginAt was in it is just uid.expiresAt, its 30 days start when it's next renewed
    const parts = data.split('.').map(Number);
    const uid = parts[0], expiresAt = parts.at(-1), loginAt = parts.length > 2 ? parts[1] : Date.now();
    req.user = { uid, expiresAt };
    // slide the window so active users dont get logged out every week, until the login is MAX_SESSION old
    if (expiresAt - Date.now() < MAX_AGE / 2 && expiresAt < loginAt + MAX_SESSION) setAuthCookie(req, res, uid, loginAt);
  } else {
    req.user = null;
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'not-authenticated' });
  next();
}

// uid 3 is me. a hardcoded compare beats a roles system for one admin.
const ADMIN_UID = 3;

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'not-authenticated' });
  if (req.user.uid !== ADMIN_UID) return res.status(403).json({ error: 'forbidden' });
  next();
}

module.exports = {
  ADMIN_UID,
  setAuthCookie, clearAuthCookie, attachUser, requireAuth, requireAdmin
};

// run directly to check the signing logic: node --env-file=.env src/routes/middleware/auth.js
if (require.main === module) {
  const a = require('assert');
  const future = Date.now() + 60000;

  const t = makeToken(`7.${future}`);
  a.strictEqual(readToken(t), `7.${future}`);
  a.strictEqual(readToken(t.slice(0, -1) + 'x'), null);        // tampered signature
  a.strictEqual(readToken(makeToken(`7.${Date.now() - 1}`)), null); // expired
  a.strictEqual(readToken('garbage'), null);
  a.strictEqual(readToken(''), null);
  a.strictEqual(readToken(undefined), null);

  // what attachUser makes of a cookie: the user, and the renewed cookie when there is one
  const visit = data => {
    let renewed = null;
    const req = { cookies: { [NAME]: makeToken(data) } };
    attachUser(req, { cookie: (name, token, opts) => { renewed = { data: readToken(token), maxAge: opts.maxAge }; } }, () => {});
    return { user: req.user, renewed };
  };
  const now = Date.now(), near = (x, y) => Math.abs(x - y) < 5000;
  a.strictEqual(visit(`7.${now - DAY}.${now + 6 * DAY}`).renewed, null, 'fresh, left alone');
  const slid = visit(`7.${now - 5 * DAY}.${now + 2 * DAY}`);
  a.strictEqual(slid.user.uid, 7);
  a.ok(slid.renewed.data.startsWith(`7.${now - 5 * DAY}.`) && near(slid.renewed.maxAge, MAX_AGE), 'renewed for a week, the login time kept');
  a.ok(near(visit(`7.${now - 28 * DAY}.${now + DAY}`).renewed.maxAge, 2 * DAY), 'never past 30 days from the login');
  const end = visit(`7.${now - 29 * DAY}.${now + DAY}`);
  a.ok(end.user.uid === 7 && !end.renewed, 'at the end it still works but is not renewed');
  a.ok(near(Number(visit(`7.${now + DAY}`).renewed.data.split('.')[1]), now), 'an old cookie starts its 30 days now');

  console.log('auth ok');
  process.exit(0);
}
