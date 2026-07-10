/* ════════════════════════════════════════════════════════════════
   FLOORED — networked two-player server (beta)
   Tandem tool: two real people, each their own browser. The AI (here a
   local describe-only stand-in; Haiku seam below) describes the OTHER
   player's pile; the human finds the pattern and says it aloud. The
   voice BETWEEN the two people stays human — the server never connects
   them with machine speech, only relays human readings.

   🔴 NO GAME LOGGING. Rooms are in-memory and ephemeral. No database, no
   file writes of picks/readings, no telemetry, no analytics — this open
   release phones home to nothing. When a room empties it is dropped.
   Sign-in is an ephemeral per-session handle (no account, nothing stored)
   for pairing only; no session is persisted.

   Split honoured:  TAGS (curation) → CODE tallies → DESCRIBE (language,
   describe-only) → HUMANS find the pattern, reject/accept, decide.
   ════════════════════════════════════════════════════════════════ */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const { attachTandem } = require('./tandem/server');
const { flooredGame } = require('./floored-game');
const { v2Game, V2POOL } = require('./floored-v2-game');
// Skins live SIDE BY SIDE on one server; the room's skin is chosen by the CREATOR's URL (?skin=v2 / ?v=2),
// inherited by the joiner, and dispatched PER-ROOM. v1 is the default and delegates VERBATIM to flooredGame —
// byte-identical behaviour. (V2-HANDOFF: a sibling skin; the engine + transport are untouched; the dispatcher
// below only ROUTES to the already-built game objects, it does not change either one.)
const SKINS = { v1: flooredGame, v2: v2Game };
const POOLS = { v1: JSON.parse(fs.readFileSync(path.join(__dirname, 'pool.json'), 'utf8')).pool, v2: V2POOL };
// SINGLE-GAME MERGE (4 Jul 2026): Floored is ONE game now — v2 is canonical, v1 retired from routing
// (code kept & git-recoverable at tag floored-two-version-pre-merge). Every room is v2 regardless of any
// ?skin=/?v= param; that param and the version badges are dead. Engine callbacks below stay skin-independent.
const skinKey = () => 'v2';
let tandem = null;   // set by attachTandem below; read by versionFor (grounding tags) — closure runs after assignment
const versionFor = code => { const r = tandem && tandem.rooms && tandem.rooms.get(code); if (!r) return undefined; const s = (r.shared && r.shared.skin) || (r.players && [...r.players.values()][0] && [...r.players.values()][0].priv && [...r.players.values()][0].priv._skin) || 'v1'; return skinKey(s); };
// The dispatcher game config: each engine callback routes to the room's skin. onCreateRoom/onPlayerInit are
// skin-independent (the engine's are identical across skins); the skin is decided at onBothJoined from the
// CREATOR's chosen skin (players[0]) and stamped on shared.skin, then every handler dispatches by it.
const handlerTypes = Object.keys(SKINS.v1.handlers);
const dispatchGame = {
  maxPlayers: 2,
  onCreateRoom: () => SKINS.v1.onCreateRoom(),
  onPlayerInit: (identity, opts) => { const st = SKINS.v1.onPlayerInit(identity, opts); if (opts && SKINS[opts.skin]) st.priv._skin = opts.skin; return st; },
  onBothJoined: (ctx) => { ctx.room.skin = skinKey(ctx.players[0] && ctx.players[0].priv && ctx.players[0].priv._skin); return SKINS[ctx.room.skin].onBothJoined(ctx); },
  handlers: Object.fromEntries(handlerTypes.map(type => [type, (ctx, payload) => SKINS[skinKey(ctx.room && ctx.room.skin)].handlers[type](ctx, payload)])),
};
const { OAuth2Client } = require('google-auth-library');

const PORT = process.env.PORT || 8040;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(24).toString('hex');

// Google OAuth — SAME env names as Sounding (tools-dev/2-sounding/backend/auth.py),
// so one Google OAuth app can serve both tools.
const GOOGLE_CLIENT_ID = process.env.GOOGLE_OAUTH_CLIENT_ID || '';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_OAUTH_CLIENT_SECRET || '';
const REDIRECT_URI = process.env.GOOGLE_OAUTH_REDIRECT_URI || `${BASE_URL}/auth/google/callback`;

// OAuth is the sole gate (no Turnstile — a login wall is itself the abuse mitigation;
// Turnstile is the no-login diagnostics' substitute for login, redundant here).
// Invite allowlist (beta): empty = any signed-in Google account; set = only these emails.
// Gates the Google sign-in path only; the dev-login fallback is local and ungated.
const ALLOWED = (process.env.ALLOWED_EMAILS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
// Dev-login fallback mirrors Sounding: active ONLY when Google OAuth is not configured,
// so a real deployment (creds set) requires OAuth.
const DEV_AUTH = !GOOGLE_CLIENT_ID;

const oauth = GOOGLE_CLIENT_ID
  ? new OAuth2Client(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, REDIRECT_URI)
  : null;

// (pools live in POOLS{v1,v2} above; /pool serves the requested skin's pool per-request)

// BUILD id = the NEWEST source-file mtime in the image (not just app.js), so it bumps whenever ANY
// deployed file changes — frontend OR backend. (Docker COPY preserves file mtimes from the tar, so this
// reflects the real deployed code.) Earlier it tracked only app.js, so backend-only deploys never moved
// the build stamp. The client stores this at load and polls /config; a change → prompt refresh.
const latestMtimeMs = (dir) => {
  let max = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'grounding-logs' || ent.name === '.git') continue;
    const p = path.join(dir, ent.name);
    try { max = Math.max(max, ent.isDirectory() ? latestMtimeMs(p) : fs.statSync(p).mtimeMs); } catch (_) {}
  }
  return max;
};
const BUILD = (() => { try { return String(Math.floor(latestMtimeMs(__dirname))); } catch { return String(Date.now()); } })();

/* ─────────────── grounding logging (off by default = NO LOGGING) ───────────────
   🔴 NO LOGGING is the PRODUCT rule. GROUNDING-ONLY CARVE-OUT (Prayas, 24 Jun 2026):
   when FLOORED_GROUNDING=on (private, invited, dev phase) events are PERSISTED to ONE
   daily file per day, SECTIONED per game, on FLOORED_GROUNDING_DIR (point at the CapRover
   persistent volume in prod). Public drop (flag off) = no log function = nothing written.
   Defined HERE (above the app routes) so the API-key archive download can mount BEFORE the
   login gate (otherwise an external puller would need a login session too). */
const GROUNDING = ['on', '1', 'true', 'yes'].includes((process.env.FLOORED_GROUNDING || '').toLowerCase());
const GROUNDING_DIR = process.env.FLOORED_GROUNDING_DIR || path.join(__dirname, 'grounding-logs');
const GROUNDING_KEY = process.env.FLOORED_GROUNDING_API_KEY || '';   // pull the persisted archive with this key
const groundingEvents = [];          // live session, RAM only, for the /grounding-log in-session download
// ONE daily file: <GROUNDING_DIR>/YYYY-MM-DD.jsonl. Each new game (room code) opens a banner
// "# ===== GAME <code> | <ISO ts> | <names> =====". Every data line is JSON tagged with code, so
// games stay groupable even when concurrent playtests interleave. Lines starting with "#" are
// banners — skip them when parsing JSON.
const gSessions = new Map();          // code -> { names }  (banner label only)
const gSan = s => String(s || 'anon').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 32).toLowerCase() || 'anon';
const gDay = ms => { const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`; };
let gCurDay = null;
const gHeadered = new Set();          // room codes already given a banner today (reset at UTC midnight)
function groundingPersist(e) {
  try {
    fs.mkdirSync(GROUNDING_DIR, { recursive: true });
    const ts = e.ts || Date.now();
    const day = gDay(ts);
    if (day !== gCurDay) { gCurDay = day; gHeadered.clear(); }
    const code = e.code || 'nocode';
    let s = gSessions.get(code);
    if (!s) { s = { names: [] }; gSessions.set(code, s); }
    if ((e.t === 'create' || e.t === 'join') && e.name && !s.names.includes(e.name)) s.names.push(e.name);
    let out = '';
    if (!gHeadered.has(code)) {
      gHeadered.add(code);
      const who = s.names.length ? s.names.map(gSan).join(' & ') : 'anon';
      out += `\n# ===== GAME ${code} | ${e.version || 'v1'} | ${new Date(ts).toISOString()} | ${who} =====\n`;
    }
    out += JSON.stringify(e) + '\n';   // banner + event in ONE append so the banner can't reorder ahead of its event
    fs.appendFile(path.join(GROUNDING_DIR, `${day}.jsonl`), out, () => {});
  } catch (err) { console.error('[floored] grounding persist:', err.message); }
}
console.log(`[floored] grounding mode: ${GROUNDING ? `ON — daily logs PERSISTED to ${GROUNDING_DIR} (archive API ${GROUNDING_KEY ? 'ON' : 'OFF — set FLOORED_GROUNDING_API_KEY'})` : 'off — NO LOGGING (product)'}`);

/* ─────────────────────────────── app + auth ─────────────────────── */
const app = express();
app.set('trust proxy', 1);

// ── Domain gate (grounding): a simple shared admin password in front of the WHOLE site,
// so the grounding domain can't be reached without it. Set SITE_PASSWORD to enable; unset to
// disable (e.g. at the public drop, §9b Phase 3). Sits before everything — /login, static, all. ──
const SITE_USER = process.env.SITE_USER || 'admin';
const SITE_PASSWORD = process.env.SITE_PASSWORD || '';
if (SITE_PASSWORD) {
  app.use((req, res, next) => {
    const h = req.headers.authorization || '';
    if (h.startsWith('Basic ')) {
      const dec = Buffer.from(h.slice(6), 'base64').toString();
      const i = dec.indexOf(':');
      if (dec.slice(0, i) === SITE_USER && dec.slice(i + 1) === SITE_PASSWORD) return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="Floored grounding"');
    return res.status(401).send('Floored - enter the access password.');
  });
}

app.use(express.urlencoded({ extended: false }));
app.use(express.json());
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 6 } // 6h, ephemeral
}));

// wsToken -> {id,name}.  In-memory, dropped on restart. (No logging.)
const wsTokens = new Map();
function issueToken(user) {
  const tok = crypto.randomBytes(18).toString('hex');
  wsTokens.set(tok, user);
  return tok;
}

// Ephemeral play handle — an evocative, non-identifying default the player can keep or type over.
const HANDLE_ADJ = ['quiet','warm','odd','slow','bright','soft','lone','wry','deep','stray','calm','keen','wild','far','dusk'];
const HANDLE_NOUN = ['otter','ember','moth','kite','fern','wren','tide','loom','vane','reed','crow','sable','opal','heron','lark'];
const randomHandle = () =>
  `${HANDLE_ADJ[crypto.randomInt(HANDLE_ADJ.length)]}-${HANDLE_NOUN[crypto.randomInt(HANDLE_NOUN.length)]}`;
function allow(email) {
  return ALLOWED.length === 0 || ALLOWED.includes((email || '').toLowerCase());
}
// the skin (version) carried by the URL — ?skin=v2 or ?v=2 (from query or, on POST, the form body). Default v1.
const skinParam = req => skinKey((req.query && (req.query.skin || (req.query.v ? 'v' + req.query.v : ''))) || (req.body && req.body.skin) || '');
const skinQS = () => '';   // single-game merge: no version param to preserve (every room is v2)

function authed(req, res, next) {
  if (req.session && req.session.user) return next();
  if (req.accepts('html')) return res.redirect('/login' + skinQS(skinParam(req)));   // preserve the chosen version through the login redirect
  return res.status(401).json({ error: 'not_authed' });
}

app.get('/config', (req, res) =>
  res.json({ devAuth: DEV_AUTH, google: !!oauth, allowlist: ALLOWED.length > 0, grounding: GROUNDING, build: BUILD }));

app.get('/login', (req, res) => {
  res.type('html').send(loginPage(skinParam(req)));
});
app.get('/about', (req, res) => {
  res.type('html').send(aboutPage());
});

// ---- Google OAuth (authorization-code flow) ----
app.get('/auth/google', (req, res) => {
  if (!oauth) return res.redirect('/login');
  const state = crypto.randomBytes(12).toString('hex');
  req.session.oauthState = state;
  req.session.postLoginSkin = skinParam(req);   // carry the chosen version across the Google round-trip
  const url = oauth.generateAuthUrl({
    access_type: 'online',
    scope: ['openid', 'email', 'profile'],
    state,
    prompt: 'select_account'
  });
  res.redirect(url);
});

app.get('/auth/google/callback', async (req, res) => {
  try {
    if (!oauth) return res.redirect('/login');
    const { code, state } = req.query;
    if (!code || !state || state !== req.session.oauthState)
      return res.status(400).send('Bad OAuth state. <a href="/login">Try again</a>.');
    delete req.session.oauthState;
    const { tokens } = await oauth.getToken(code);
    const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: GOOGLE_CLIENT_ID });
    const p = ticket.getPayload();
    if (!allow(p.email))
      return res.status(403).send(`This game is invite-only — ${p.email} isn't on the list yet. <a href="/login">Back</a>.`);
    req.session.user = { email: p.email, name: p.name || (p.email || '').split('@')[0] };
    const sk = req.session.postLoginSkin; delete req.session.postLoginSkin;
    res.redirect('/' + skinQS(skinKey(sk)));
  } catch (e) {
    console.error('oauth callback error', e.message);
    res.status(500).send('Sign-in failed. <a href="/login">Try again</a>.');
  }
});

// ---- Ephemeral handle sign-in (the public path — no Google, no account) ----
// A UNIQUE per-session id, so two players who pick the SAME display name never collide in the
// tandem identity (the reconnect key). The old `dev:<name>` id crossed cookies — same name = same
// seat, which leaked state between two players. No email, no account, nothing stored: the id lives
// only in this session (cookie) and is gone on logout / when the session expires.
app.post('/auth/dev', (req, res) => {
  if (!DEV_AUTH) return res.status(404).end();
  const name = (req.body.name || '').toString().trim().slice(0, 18) || randomHandle();
  req.session.user = { id: 'h_' + crypto.randomBytes(9).toString('hex'), name, dev: true };
  res.redirect('/' + skinQS(skinParam(req)));   // land back on the chosen version
});

app.get('/logout', (req, res) => { req.session.destroy(() => res.redirect('/login')); });

app.get('/me', authed, (req, res) => {
  const token = issueToken(req.session.user);
  const u = req.session.user;
  // `id` is the stable per-session identity the tandem seat uses — the client matches itself by it.
  res.json({ id: u.id || u.email || u.name, name: u.name, dev: !!u.dev, token });
});

app.get('/pool', authed, (req, res) => {
  const skin = skinKey(req.query.skin || (req.query.v ? 'v' + req.query.v : ''));   // ?skin=v2 or ?v=2
  res.json(POOLS[skin].map(c => ({ img: c.img, emoji: c.emoji, cap: c.cap || c.world }))); // v1 worlds use `world` as caption + `img`; v2 objects carry `emoji`; tags stay server-side
});

// Brand assets served WITHOUT app-login (only behind the site password) so the /login page,
// the favicon, and the footer logo all load before a session exists.
app.get(['/favicon.svg', '/favicon.ico', '/favicon-32.png', '/koher-logo.svg'], (req, res) =>
  res.sendFile(path.join(__dirname, 'public', path.basename(req.path))));

// 📦 Grounding archive — pull the PERSISTED daily files by API key (grounding-only).
// Mounted BEFORE the app-login gate, so an external puller needs only the key (+ the site
// password if SITE_PASSWORD is set). The site gate owns the Authorization header, so the key
// travels as ?key=… (or the X-Grounding-Key header). Absent in product (flag or key off).
if (GROUNDING && GROUNDING_KEY) {
  const { spawn } = require('child_process');
  const keyOk = (req) => {
    const given = String(req.query.key || req.get('x-grounding-key') || '');
    if (!given) return false;
    const a = Buffer.from(given), b = Buffer.from(GROUNDING_KEY);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  app.use('/grounding/archive', (req, res, next) => (keyOk(req) ? next() : res.status(404).end()));
  app.get('/grounding/archive', (req, res) => {
    fs.mkdirSync(GROUNDING_DIR, { recursive: true });
    const files = fs.readdirSync(GROUNDING_DIR).filter(f => f.endsWith('.jsonl')).map(f => {
      const st = fs.statSync(path.join(GROUNDING_DIR, f));
      return { file: f, bytes: st.size, modified: st.mtime.toISOString() };
    });
    res.json({ dir: GROUNDING_DIR, files });
  });
  app.get('/grounding/archive/all.tar.gz', (req, res) => {
    fs.mkdirSync(GROUNDING_DIR, { recursive: true });
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="floored-grounding-${gDay(Date.now())}.tar.gz"`);
    const tar = spawn('tar', ['-czf', '-', '-C', GROUNDING_DIR, '.']);
    tar.stdout.pipe(res); tar.on('error', () => { try { res.status(500).end(); } catch {} });
  });
  app.get('/grounding/archive/:name', (req, res) => {
    const name = path.basename(req.params.name);                 // block path traversal
    if (!name.endsWith('.jsonl')) return res.status(404).end();
    const fp = path.join(GROUNDING_DIR, name);
    if (!fs.existsSync(fp)) return res.status(404).end();
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    fs.createReadStream(fp).pipe(res);
  });
}

app.use('/', authed, express.static(path.join(__dirname, 'public')));
app.get('/', authed, (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

/* ───────────────── realtime — tandem (Socket.IO) ─────────────────
   The hand-rolled ws server/rooms/heartbeat is retired. The reusable `tandem` library
   (rooms by code, per-player public+private state, identity reconnect + full-state resync)
   runs the transport; Floored's rules live in floored-game.js. */
const server = http.createServer(app);

// 🔬 Grounding logging is defined ABOVE (near BUILD) so the API-key archive route mounts before the
// login gate. The tandem `log` seam is wired below; nothing logs unless FLOORED_GROUNDING=on.

tandem = attachTandem(server, {
  auth: (token) => { const u = wsTokens.get(token); return u ? { id: u.id || u.email || u.name, name: u.name } : null; },
  graceMs: 180000,
  ...dispatchGame,
  // every grounding event is tagged with the room's skin version (v1/v2) so logs say which skin was played.
  log: GROUNDING ? (e => { e.version = versionFor(e.code) || e.version || 'v1'; groundingEvents.push(e); groundingPersist(e); }) : null,   // null = product = NO LOGGING
});

// Download the live in-memory log (convenience). The authoritative copies are the per-session files in
// GROUNDING_DIR (persistent). Grounding-only; behind the site-password + login.
if (GROUNDING) {
  app.get('/grounding-log', authed, (req, res) => {
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Content-Disposition', `attachment; filename="floored-grounding-${Date.now()}.jsonl"`);
    res.send(groundingEvents.map(e => JSON.stringify(e)).join('\n') + (groundingEvents.length ? '\n' : ''));
  });
}

/* ─────────────────────────── login page ─────────────────────────── */
function loginPage(skin) {
  skin = skinKey(skin);   // v1 / v2 — carried from the URL, preserved through the form/redirect
  const googleBtn = oauth
    ? `<a class="btn google" href="/auth/google${skinQS(skin)}">Continue with Google</a>`
    : '';
  const handleForm = DEV_AUTH
    ? `<form method="post" action="/auth/dev" class="handleform">
         <input type="hidden" name="skin" value="${skin}">
         <label class="muted hlabel" for="hname">pick a handle to play as</label>
         <input id="hname" name="name" value="${randomHandle()}" maxlength="18" required autocomplete="off" spellcheck="false">
         <button class="btn" type="submit">Enter</button>
       </form>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Floored — sign in</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="alternate icon" href="/favicon.ico">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Khand:wght@400;500;600;700&family=Azeret+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
 :root{--ground:#08140e;--cream:#f1e7d2;--red:#e8261c;--gold:#edb73a;--mint:#5fe0c0;--muted:#8fb39e;--ink:#04100a;}
 html,body{background:var(--ground);margin:0;color:var(--cream);font-family:'Khand',system-ui,sans-serif;}
 .wrap{max-width:520px;margin:0 auto;padding:9vh 22px;}
 .eyebrow{font-family:'Azeret Mono',monospace;font-size:12px;letter-spacing:.22em;text-transform:uppercase;color:var(--gold);}
 .beta{color:var(--red);}
 h1{font-weight:700;font-size:clamp(54px,16vw,120px);line-height:.86;margin:.2em 0 0;}
 h1 .o{color:#d83860;}   /* magenta — match the in-app wordmark (koher-ui-prayas.css --red-hot) */
 p.tag{color:var(--muted);font-size:20px;max-width:34ch;}
 h1 .vtag{font-size:clamp(20px,5vw,38px);color:var(--mint);vertical-align:super;letter-spacing:.04em;}
 .eyebrow .vbadge{color:var(--mint);}
 .btn{display:inline-block;font-family:'Khand',sans-serif;font-weight:600;font-size:19px;cursor:pointer;border:none;
   background:var(--gold);color:var(--ink);padding:12px 28px;margin-top:8px;text-decoration:none;
   clip-path:polygon(2% 6%,99% 0,100% 92%,1% 100%);}
 .muted{color:var(--muted);font-family:'Azeret Mono',monospace;font-size:12px;letter-spacing:.04em;}
 .handleform{margin-top:26px;display:flex;flex-wrap:wrap;gap:10px;align-items:center;}
 .hlabel{width:100%;text-transform:uppercase;letter-spacing:.16em;}
 input{font-family:'Khand',sans-serif;font-size:20px;background:#040c08;color:var(--cream);border:none;
   box-shadow:inset 0 0 0 1.5px #1c8a52;padding:10px 16px;width:200px;}
 .note{margin-top:40px;font-family:'Azeret Mono',monospace;font-size:11px;color:#5e7a6a;line-height:1.7;border-top:1px solid #15281d;padding-top:14px;}
 .kfoot{margin-top:44px;text-align:center;} .kfoot img{height:44px;border-radius:9px;opacity:.92;}
 .kfoot .ftag{display:block;margin-top:8px;font-family:'Azeret Mono',monospace;font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:#5e7a6a;}
</style></head><body>
<div class="wrap">
 <div class="eyebrow">a reading game · two players</div>
 <h1>FL<span class="o">OO</span>RED</h1>
 <p class="tag">Pick a handle to make or join a game. You'll get a code to share with the person you're playing with.</p>
 ${googleBtn}${handleForm}
 <p class="note">The handle is for pairing only &mdash; not an account.${GROUNDING ? ' This is a grounding session &mdash; logged for tuning; the public game logs nothing.' : ' Nothing you do in the game is logged or stored.'} The room lives in memory and vanishes when you leave.</p>
 <p style="margin:18px 0 0"><a href="/about" style="color:var(--mint);font-size:16px;text-decoration:underline">what is Floored? — concept, rules &amp; why &rarr;</a></p>
 <footer class="kfoot"><a href="https://koher.app" target="_blank" rel="noopener"><img src="/koher-logo.svg" alt="Koher"></a><span class="ftag">a <a href="https://koher.app" target="_blank" rel="noopener" style="color:inherit">Koher</a> game</span></footer>
</div></body></html>`;
}

function aboutPage() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Floored — about</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="alternate icon" href="/favicon.ico">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Khand:wght@400;500;600;700&family=Azeret+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
 :root{--ground:#08140e;--cream:#f1e7d2;--red:#e8261c;--gold:#edb73a;--mint:#5fe0c0;--muted:#8fb39e;}
 html,body{background:var(--ground);margin:0;color:var(--cream);font-family:'Khand',system-ui,sans-serif;line-height:1.5;}
 .wrap{max-width:660px;margin:0 auto;padding:7vh 24px 4vh;}
 a{color:var(--mint);}
 .top{font-family:'Azeret Mono',monospace;font-size:12px;letter-spacing:.1em;}
 .top a{color:var(--mint);text-decoration:underline;}
 .eyebrow{font-family:'Azeret Mono',monospace;font-size:12px;letter-spacing:.22em;text-transform:uppercase;color:var(--gold);margin-top:20px;}
 h1{font-weight:700;font-size:clamp(40px,9vw,72px);line-height:.9;margin:.15em 0 0;} h1 .o{color:#d83860;}   /* magenta — match the in-app wordmark (koher-ui-prayas.css --red-hot) */
 h2{font-weight:600;font-size:24px;margin:34px 0 8px;}
 p,li{font-size:18px;color:#d8cdb6;max-width:60ch;} ul{padding-left:20px;} li{margin:7px 0;}
 b{color:var(--cream);} i{color:var(--cream);font-style:italic;}
 .lead{font-size:21px;color:var(--cream);}
 .kfoot{margin-top:52px;text-align:center;border-top:1px solid #15281d;padding-top:22px;}
 .kfoot img{height:44px;border-radius:9px;opacity:.92;}
 .kfoot .ftag{display:block;margin-top:8px;font-family:'Azeret Mono',monospace;font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:#5e7a6a;}
</style></head><body>
<div class="wrap">
 <div class="top"><a href="/">&larr; play</a></div>
 <div class="eyebrow">about</div>
 <h1>FL<span class="o">OO</span>RED</h1>
 <p class="lead">A two-player reading brainstorm. You don't say who you are — you get <i>read</i>. Each of you gathers things that pull at you; your private AI pictures a person who does things the way the other does, and you read each other and talk it out. When a read of you lands so well you keep it, you're <i>floored</i>. Scoreless — the point is the two of you.</p>

 <h2>The concept</h2>
 <p>You pick things that pull at you, and the other player reads you from a little scene of a person who does things the way you do — offering, out loud, what it reminds them of about you. You talk back; they refine; you read each other together. No right answer, no score. And if a read of you lands so well you can't wave it off, you keep it — you're <i>floored</i>.</p>

 <h2>The rules</h2>
 <ul>
  <li>Two people, two devices, one shared 4-letter code.</li>
  <li>You're shown <b>12 things</b> — a mix of pictures and emoji. Tap the ones that pull at you; they set your pile. The other player never sees which you picked.</li>
  <li>A private AI <b>pictures a person who does things the way you do</b> — only describes the scene, never says what it means. The read comes in three parts (<i>what they're doing · how they go about it · where it's heading</i>), a single little scene, not three things.</li>
  <li>You <b>offer a read</b> of the other — what the scene reminds you of about them. An offering, not a scored guess.</li>
  <li>They <b>respond</b>: mostly they just talk — what lands, what's off, warmer or colder — guiding you as you refine. The reading is something you do <b>together</b>.</li>
  <li>Or, if a read of them lands so well they can't wave it off, they <b>accept</b> — they're <i>floored</i>. A marked moment, <b>no score</b>: it doesn't end the game, and they keep the read that got them.</li>
  <li>Light turns; either player <b>closes</b> when you're both done, and both piles are revealed as the payoff.</li>
  <li>No score, no winner.${GROUNDING ? ' Logged for tuning while we ground this &mdash; the public game logs nothing.' : ' No game logging &mdash; nothing you do in the game is stored.'} The room vanishes when you leave.</li>
 </ul>

 <h2>Why it's built this way</h2>
 <p>A machine reading you alone is a mirror — it hands your own view back at high fidelity, and a mirror is worth nothing. The other player is a <b>real outside</b>: a second person who sees your picks from a vantage you can't take yourself. That's the whole point — being read by someone real, and reading them back. It's the one thing a chatbot, however clever, structurally cannot be.</p>
 <p>And being floored isn't losing — it's the moment a read of you landed so well you kept it. There's no score to protect, so no reason to hide being seen. You lose your cover, not a point; the surrender is the gift.</p>

 <h2>The trick of it</h2>
 <p>Hold a read of yourself <b>loosely</b>. Too fixed — demanding the exact thing already in your head — and nothing anyone offers will fit. Too open and you nod at the first vague thing: the obvious, not the real. A read lands somewhere in between — open enough to be surprised, sure enough to know when one is truly yours.</p>
 <p>And to read the <i>other</i> player, put your own taste down. Read them through what <b>they</b> picked, not through what you'd have picked — or you'll only ever hand them a mirror of yourself.</p>

 <footer class="kfoot"><a href="https://koher.app" target="_blank" rel="noopener"><img src="/koher-logo.svg" alt="Koher"></a><span class="ftag">a <a href="https://koher.app" target="_blank" rel="noopener" style="color:inherit">Koher</a> game</span></footer>
</div></body></html>`;
}

server.listen(PORT, () => {
  console.log(`\nFloored → ${BASE_URL}`);
  console.log(`  auth:  ${oauth ? 'Google OAuth (sole gate, no Turnstile)' : 'ephemeral handle (no account, unique per-session id)'}`);
  console.log(`  limit: ${ALLOWED.length ? ALLOWED.length + ' invited email(s) (invite allowlist)' : 'any signed-in account'}`);
  console.log(`  logging: NONE · rooms in-memory · ephemeral\n`);
});
