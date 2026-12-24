# airWebsite

Monolith personal site on Node and Express. Portfolio, plus a bunch of tools and demos (chess analysis board with its own engines, roblox portfolio, a map of anime with a recommender, connect 4 AI, ROWA leaderboards). Runs at [airzy.ca](https://airzy.ca).

Firestore for most data, one postgres db for the guestbook. Assets get minified from `src/public` into `src/dist` at boot. Secrets are stored encrypted with AES-128-CBC, `src/FallbackEncryption/envDecrypt.js` opens them with `node:crypto`.

No auth, session, validation or oauth library. All hand rolled on node builtins to keep deps down.

Diagrams of the request path, auth and boot are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Setup

Needs node 20.6+ (the dev script uses `--env-file`).

```sh
npm install
cp .env.example .env    # then fill it in
npm run dev             # local, reads .env
npm start               # prod, env comes from the host
```

Serves on 3000 or `PORT`. First request waits for the minify pass to finish.

Most env values are encrypted with `airKey`, not plaintext. See `.env.example` for the full list. The ones worth calling out:

| var | |
| --- | --- |
| `airKey` | master key the other values are encrypted with, everything else depends on it |
| `sessionSecret` | signs session cookies. required, server wont boot without it |
| `googleClientId`, `googleClientSecret` | optional. continue with google, see Auth below |
| `airWebToken` | the cluster peer list (`/api/cluster-units`) |
| `UTIL_DB` | encrypted neon postgres url, for the guestbook |

`sessionSecret` is fatal on purpose. A signing key falling back to a default means forgeable cookies, so it crashes at boot instead.

## Layout

```
src/
├── server.js               middleware stack, five router mounts, 404, error handler
├── config/                 site.js, the one copy of the socials, skills and nav. default.json, the log path
├── DATABASE/               postgres, the guestbook
├── FallbackEncryption/     envDecrypt, AES-128-CBC through node:crypto
├── firebase/               firestore, two projects: the main one, avy's for my status
├── heartSystem/            keeps external services warm
├── modules/                account service, minifier, precompress, my discord status
├── public/                 frontend source
└── routes/
    ├── pagesRouter.js      static pages
    ├── rootRouter.js       top level endpoints
    ├── cli.js              the site as text, curl and the /cli terminal page
    ├── api/apiRouter.js    /api
    ├── auth/authRouter.js  /auth
    ├── rblxapp/            roblox
    ├── middleware/         auth, rate limit, request log, cookies, curl and agent cards
    ├── webhooks/           discord
    └── classes/            address registry, api clients
```

Every route lives in a `Router()`. `server.js` only mounts them, it declares none itself.

## Auth

Sessions are a stateless signed cookie, no server side state:

```
airzy_session = <uid>.<loginAt>.<expiresAt>.<hmac-sha256 of the above>
```

Signed with `sessionSecret`, checked with `timingSafeEqual`, `httpOnly` + `sameSite=Lax`. Seven day window that slides when you show up past the halfway mark, up to 30 days from the login. Survives redeploys and costs no db read to verify.

Two ways in, a username and password, or continue with google. No email anywhere, so there is no password reset.
A forgotten password on a password account is fixed by hand in the firestore console.

Google is plain openid connect with no library. `/auth/google` sets a random value in a cookie and sends it to google as both
`state` and `nonce`, the callback checks both, swaps the code for an id token and checks `iss`, `aud` and `exp`.
No signature check, the token comes straight from google over https with our secret, which google says is enough.
Accounts are keyed on google's `sub` through a `google:<sub>` index doc, never on email.
New google accounts get their first name as a username, plus random digits if its taken, and can rename from the profile page.
They have no password, so password login and change password dont apply to them.

To turn it on, make a web oauth client in google cloud console, add `https://airzy.ca/auth/google/callback`
(and `http://localhost:3000/auth/google/callback` for dev) as redirect uris, then put the id and secret in `.env` encrypted with `airKey`.

One ceiling, deliberate: no per token revocation. rotating `sessionSecret` is the break glass and logs everyone out.
add a `tokenVersion` on the account doc if per device logout is ever wanted.

| route | |
| --- | --- |
| `POST /auth/register` | create account, logs you in |
| `POST /auth/login` | log in |
| `POST /auth/logout` | clear cookie |
| `GET /auth/google` | start continue with google, redirects to google |
| `GET /auth/google/callback` | google sends you back here, logs you in or makes the account |
| `GET /auth/me` | current user |
| `POST /auth/password` | change password, needs the current one |
| `POST /auth/username` | rename, the old name is free straight away |
| `GET /auth/account/:uid` | public lookup, name and join date only |

Machine to machine endpoints use a bearer token instead, a different env var per caller (the auth surface in
[ARCHITECTURE.md](ARCHITECTURE.md) says which), see `routes/middleware/requireToken.js`.

## Weird bits

Things that look wrong at a glance but arent, so nobody "fixes" them:

- `/encryption` is a hand written AES-128-CBC that runs in the browser (`public/encryption`). Its output opens on the
  server, which uses `node:crypto` with the same format, a 16 byte iv then pkcs7 padded cbc blocks, so it can encrypt env
  values and a change to one has to match the other. Sessions use hmac, passwords use argon2.
- `envDecrypt` reads its own stack trace and warns if the caller isnt under `src/`. Tripwire for a dependency that starts asking for secrets.
- Build runs at server start. Free hosts redeploy from source with no build step, so minify happens at boot behind a promise gate.
- Heartbeat pings a gist for its peer list. Keeps sleepy free containers awake, jittered 2 to 10 min with a rotating UA so it doesnt read as a bot.
- `middleware/terminal.js` sits before `express.static` on purpose. It has to, or `index.html` answers `/` first.
  curl and wget get an ascii card instead of html, `Accept: text/html` opts back out.
  Agents get a plain one: they ask for `text/markdown`, sign with `Signature-Agent`, carry an AI fetcher's name, or send
  a modern browser's UA without the `Sec-Fetch-Mode` every such browser sends over https. The crawlers keep the homepage.
- Cloudflare's Always Use HTTPS is off, because curl doesn't follow redirects and `curl airzy.ca` has to work on plain http.
  `httpsUnlessTerminal` in the same file sends everyone else to https, going by Cloudflare's `cf-visitor` header.
- `/cli` serves the same text to both. curl gets it raw, browsers get `cli.html`, a terminal that fetches `/cli/<command>`
  and paints the ansi codes as spans. `routes/cli.js` reads its page list back out of `pagesRouter.stack` so the list only exists once.
- The `/c` fingerprint beacon is injected into every page at minify time. Self hosted analytics, no third party script.
  No page carries its own copy, that sends it twice.
- `/chess`, `/roblox`, `/c4`, `/journal` and `/encryption` 301 to a trailing slash. `express.static` does that
  for any url that names a folder in `dist`, before `pagesRouter` sees it, so the sitemap lists the slash urls.
- Socials, skills, the nav, the about text and the copyright live once, in `config/site.js`. The minifier swaps `<!--#socialLinks-->` and friends for real markup on the
  way to `dist`, so `index.html` holds tokens instead of link lists and `cli.js` reads the same array. A typo'd token kills the
  build for that page on purpose, `removeComments` would have eaten it silently.
  The about lines use `{phrase|role}` (accent, name or tech, the `.hl-` colours in `main.css`) so the page can tint a phrase and the cli can drop the braces.
  `{phrase|role|url}` makes the phrase a link too, so the lines never hold html. The "here to grow" line is not in there on purpose, `main.js` animates it by id.
- User agents get string compressed before storage (`Mozilla` to `Mzila`) to keep the address registry small.
- The flower on the home page is [nonflowers](https://github.com/LingDong-/nonflowers) by Lingdong Huang (MIT, the notice is
  in `js/flower/nonflowers.js`), a new plant every visit, `?seed=` brings one back. It runs in a web worker
  (`js/flower/worker.js`) because it patches `Array.prototype` and `Math.random`, which stays inside the worker.

## Notes

- `/api/logs` is the raw request log, owner only (`ADMIN_UID` in `auth.js`).
- The guestbook (`/api/notes`) is public to read and needs an account to sign. Anyone can write one, a 401 on send opens
  `/auth/` in a popup iframe that posts `signed-in` back instead of redirecting. Google cannot be framed so it takes the tab,
  the note waits in sessionStorage until it lands back on `/home#guestbook`. Writers can delete their own, the owner pins and deletes any from the page,
  pinning is also the sort, the last pin sits on top. Notes store the uid, names are looked up in one batched firestore read
  and cached in memory so renames show on old notes.
- The boot brotlis every page and asset once (`modules/precompress.js`), except files over 10 MB, which `compression` skips
  too. The Cynicals' wasm (53 to 92 MB) only shrinks to 83-91%, and squeezing one was most of the boot's memory peak on a 512 MB box.
- `/anime` does everything in the browser, the recommender in a worker. Its data is made every monday by the anime4 repo's
  weekly job on alwaysdata. `/api/anime` looks there every hour, keeps the last two sets in memory and hands them on
  (`api/anime.js`), so a new week needs no deploy. `animeSource` points it at a folder instead, `C:/anime4/data/site` say.
- Older accounts still have an `email` field and `email:<address>` index docs in firestore. Nothing reads them, safe to delete.
- `/api/cluster-units` needs an `Authorization` header, cluster nodes send `airWebToken`.
- `/api/roblox-stats` is the live game count and visits in "how i started", and every number on `/roblox`. It asks roblox at
  most every 6 hours, and only counts my own games plus the groups i build in (`GROUPS` in `api_robloxStats.js`). `years` is
  how many games i made each year, `?ids=` adds the visits of those games (`/roblox` sends the ones it lists). Both pages ship
  with the last numbers, so a failed fetch still reads fine.
- `/roblox` loads home's `css/main.css` and `js/dither.js`, its own `roblox/roblox.css` only adds what's new there. The game
  list is written by hand in `roblox.html`, with roblox's icons saved in `roblox/icons/<universe id>.webp` (their links expire).
  The avatar is rowa2's figure: `roblox/avatar.webp` is its first frame, and once the page is idle `ROWA/r6.js`'s turntable
  runs in `roblox/figure.worker.js` on an OffscreenCanvas, so its ~0.8s of shader compiling never blocks the page. Its recipe
  and files are saved in `roblox/figure/` (meshes as .bin so the boot brotlis them, images as webp, ~0.5 MB), so it never
  asks the rig route or roblox. A new avatar means saving those again and a new still.
- No test framework. A few files have a self check you run directly:
  `node --env-file=.env src/routes/middleware/auth.js`, same for `middleware/terminal.js`, `routes/cli.js`, `routes/api/notes.js`,
  `routes/auth/google.js` and `modules/account/accountsManager.js`,
  and `node src/config/site.js` (no env needed, it checks the tokens in index.html still line up).
  `node src/routes/middleware/requireToken.js` checks the bearer token gate and `node src/routes/api/cached.js` the 30s
  firestore cache, no env for either.
  `node src/routes/api/api_robloxStats.js` checks the visit sums, no network needed.
  `node src/modules/myStatus/status.test.js` checks the status log and forecast, `node src/public/ugi/rec.test.js` the ugi recommender.
  `node src/config/blueNoise.js` regenerates the background dither tile (`js/dither.js`) and checks it, same png every run.
  `/js/flower/check.html` in a browser checks the flower: same seed same plant, nothing cut off, inside the time budget.
