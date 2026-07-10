/* Floored reading-BRAINSTORM smoke test (5 Jul 2026) — drives the pivoted game over real Socket.IO:
   pair → deal 12 (emoji+image mix) → pick → commit → describe-only 3-facet read → reading (offer) →
   respond (talk-back, NO miss/grow/end) → reading (refine) → accept (FLOORED — marked, NON-TERMINAL,
   game continues) → close (soft-close → reveal both piles). Verifies the duel machinery is gone.
   Run from server/:  node smoke_brainstorm.js */
require('dotenv').config();
const http = require('http');
const { attachTandem } = require('./tandem/server');
const { v2Game, V2POOL } = require('./floored-v2-game');
const { io } = require('socket.io-client');

const log = []; let fail = false;
const ok = (c, m) => { log.push((c ? '  PASS ' : '  FAIL ') + m); if (!c) fail = true; };
const wait = ms => new Promise(r => setTimeout(r, ms));
const conn = s => new Promise(r => s.on('connect', r));
const ack = (s, ev, ...a) => new Promise(r => s.emit(ev, ...a, r));
const SETTINGS = ['kitchen', 'station', 'garden', 'office', 'temple', 'library', 'gym', 'studio', 'laboratory', 'market', 'clinic', 'theatre', 'gallery', 'railway'];

(async () => {
  const server = http.createServer();
  attachTandem(server, { auth: t => ({ id: t, name: t }), graceMs: 60000, ...v2Game });
  await new Promise(r => server.listen(2621, r));
  const URL = 'http://localhost:2621';
  const mk = token => io(URL, { auth: { token }, transports: ['websocket'], forceNew: true });
  const A = mk('Asha'), B = mk('Ravi'); const SA = {}, SB = {};
  A.on('state', s => SA.s = s); B.on('state', s => SB.s = s);
  await conn(A); await conn(B);

  console.log('=== Floored reading-brainstorm over Socket.IO ===');
  const r1 = await ack(A, 'create', {}); const code = r1.code;
  ok(code && code.length === 4, `room created — code ${code}`);
  await ack(B, 'join', code, {}); await wait(400);
  ok(SA.s && SA.s.shared.phase === 'duel', 'both entered play');

  const hand = SA.s.you.priv.hand;
  ok(hand.length === 12, `dealt 12 tiles (got ${hand.length})`);
  ok(hand.some(i => V2POOL[i].emoji) && hand.some(i => V2POOL[i].img && !V2POOL[i].emoji), 'hand mixes emoji + images');

  // both free-pick 3 + commit
  for (const [C, S] of [[A, SA], [B, SB]]) { for (const i of S.s.you.priv.hand.slice(0, 3)) C.emit('msg', { type: 'pick', payload: { i } }); await wait(120); C.emit('msg', { type: 'commit' }); }
  await wait(3500);
  const bPile = SA.s.players.find(p => p.name === 'Ravi');
  const chunks = (bPile && bPile.pub.pileChunks) || [];
  ok(chunks.length === 3, `A sees a describe-only 3-facet read of Ravi's pile (got ${chunks.length})`);
  ok(/they're doing|how they go about it|where it's heading/.test(chunks.map(c => c.label).join(' / ')), 'read uses the person-doing facet labels');
  ok(SETTINGS.every(s => !chunks.map(c => c.text).join(' ').toLowerCase().includes(s)), 'no setting/world named in the read (describe-only holds)');
  ok(!('picks' in bPile.pub) && !('hand' in bPile.pub), 'pick-privacy: only the read crosses, never the picks');

  // A offers a read of Ravi → Ravi RESPONDS (talk-back). No miss, no grow, no game-end.
  A.emit('msg', { type: 'reading', payload: { text: 'something warm and hand-made, meant to be kept' } }); await wait(250);
  ok(SB.s.you.pub.pending, 'A\'s read landed in Ravi\'s pending');
  B.emit('msg', { type: 'respond', payload: { text: 'the warm part lands, but it feels more still-forming than kept' } }); await wait(250);
  ok(!SB.s.you.pub.pending, 'respond cleared the pending (Ravi talked back)');
  ok(!('missStreak' in SA.s.you.pub) && !('misses' in SA.s.you.pub), 'no miss/missStreak state — the miss machinery is gone');
  ok(SA.s.shared.phase === 'duel', 'responding did NOT end the game');
  const responded = (SA.s.shared.log || []).some(e => e.k === 'respond');
  ok(responded, 'the response is in the shared log (the collaborative guidance)');

  // A refines → Ravi ACCEPTS → FLOORED: marked, non-terminal, game continues.
  A.emit('msg', { type: 'reading', payload: { text: 'a slow, hand-made thing, still forming, meant to last' } }); await wait(250);
  B.emit('msg', { type: 'accept' }); await wait(300);
  const flooredEv = (SA.s.shared.log || []).find(e => e.k === 'floored');
  ok(!!flooredEv && flooredEv.who === 'Ravi', 'Ravi got FLOORED — logged as a marked moment');
  ok(SA.s.shared.phase === 'duel', '🔴 accept is NON-TERMINAL — the game did NOT end on a floored');
  const ravi = SA.s.players.find(p => p.name === 'Ravi');
  ok((ravi.pub.flooredCount || 0) === 1, `Ravi's flooredCount = 1 (a felt tally, no score) — got ${ravi.pub.flooredCount}`);
  ok(!('winnerName' in SA.s.shared) || !SA.s.shared.winnerName, 'no winner — scoreless');

  // play continues: Ravi can still read A after being floored
  B.emit('msg', { type: 'reading', payload: { text: 'you reach for the loud, seen, built-for-a-crowd things' } }); await wait(250);
  ok(SA.s.you.pub.pending, 'a floored player keeps playing — Ravi read A after being floored');
  A.emit('msg', { type: 'respond', payload: { text: 'ha, closer than I\'d admit' } }); await wait(200);

  // SOFT CLOSE → reveal both piles
  A.emit('msg', { type: 'close' }); await wait(300);
  ok(SA.s.shared.phase === 'done' && SA.s.shared.endReason === 'closed', 'soft close ended the session (endReason "closed")');
  const revealed = SA.s.players.every(p => Array.isArray(p.pub.revealPicks) && p.pub.revealPicks.length >= 3);
  ok(revealed, 'both piles revealed at the soft close (the payoff)');

  console.log(log.join('\n'));
  console.log(fail ? '\nX BRAINSTORM SMOKE FAILED' : '\nOK — ALL BRAINSTORM CHECKS PASSED');
  A.close(); B.close(); server.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
