/* Ephemeral-handle identity smoke (10 Jul 2026) — boots the REAL server.js in PUBLIC mode
   (no Google, no site-password, no grounding) and proves the fix for the same-name collision
   Prayas hit in the room: two players who type the IDENTICAL display name must get DISTINCT
   tandem seats (unique per-session id), pair cleanly, and see each other — never collapse to
   one seat. No LLM needed (stops before pick/commit).  Run from server/:  node smoke_ephemeral_identity.js */
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');

const PORT = 2640, BASE = `http://localhost:${PORT}`;
const log = []; let fail = false;
const ok = (c, m) => { log.push((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail = true; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const conn = s => new Promise(r => s.on('connect', r));
const ack = (s, ev, ...a) => new Promise(r => s.emit(ev, ...a, r));

// log in with a display NAME → returns { id, token } for that fresh session (own cookie jar)
async function loginAs(name) {
  const r = await fetch(`${BASE}/auth/dev`, {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `name=${encodeURIComponent(name)}&skin=v2`,
  });
  const setC = (r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')]).filter(Boolean);
  const cookie = setC.map(c => c.split(';')[0]).join('; ');
  const me = await (await fetch(`${BASE}/me`, { headers: { cookie } })).json();
  return { id: me.id, name: me.name, token: me.token };
}

(async () => {
  const srv = spawn('node', ['server.js'], {
    cwd: __dirname,
    env: { ...process.env, PORT: String(PORT), BASE_URL: BASE,
      SESSION_SECRET: 'smoke-secret', OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY || 'sk-test',
      SITE_PASSWORD: '', FLOORED_GROUNDING: '', GOOGLE_OAUTH_CLIENT_ID: '' },
  });
  let up = false;
  srv.stdout.on('data', d => { if (/Floored →/.test(d.toString())) up = true; });
  srv.stderr.on('data', d => process.stderr.write('[srv] ' + d));
  for (let i = 0; i < 60 && !up; i++) await wait(100);
  ok(up, 'server booted in public mode');

  console.log('=== ephemeral-handle identity (two players, SAME name "Jani") ===');
  const a = await loginAs('Jani');
  const b = await loginAs('Jani');
  ok(!!a.id && !!b.id, `both got a session id (a=${a.id}, b=${b.id})`);
  ok(a.id !== b.id, '🔴 same display name → DISTINCT per-session ids (the collision is fixed)');
  ok(a.name === 'Jani' && b.name === 'Jani', 'both keep the typed handle "Jani" as display name');
  ok(/^h_/.test(a.id) && /^h_/.test(b.id), 'ids are ephemeral handles (h_… — not dev:jani, not email)');

  const A = io(BASE, { auth: { token: a.token }, transports: ['websocket'], forceNew: true });
  const B = io(BASE, { auth: { token: b.token }, transports: ['websocket'], forceNew: true });
  const SA = {}, SB = {};
  A.on('state', s => SA.s = s); B.on('state', s => SB.s = s);
  await conn(A); await conn(B);

  const r1 = await ack(A, 'create', {}); const code = r1.code;
  ok(code && code.length === 4, `player A created a room — code ${code}`);
  await ack(B, 'join', code, {}); await wait(400);

  const players = (SA.s && SA.s.players) || [];
  ok(players.length === 2, `🔴 room holds TWO distinct seats (got ${players.length}) — no reattach-to-same-seat`);
  ok(new Set(players.map(p => p.id)).size === 2, 'the two seats carry different ids');
  const opp = players.find(p => p.id !== a.id);
  ok(!!opp, 'player A can find an opponent (self-identification by id works end-to-end)');
  ok(SA.s.shared.phase === 'duel', 'both entered play (paired cleanly)');

  console.log(log.join('\n'));
  console.log(fail ? '\nX IDENTITY SMOKE FAILED' : '\nOK — EPHEMERAL-IDENTITY CHECKS PASSED');
  A.close(); B.close(); srv.kill();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
