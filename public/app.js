/* ════════════════════════════════════════════════════════════════
   FLOORED — networked client logic
   One browser = one player. Server holds the game state machine and
   the split (tags→tally→describe). This client renders YOUR console,
   sends your actions, and plays the flood on a crack.
   ════════════════════════════════════════════════════════════════ */
const $ = id => document.getElementById(id);
const screens = ["s-lobby", "s-wait", "s-pick", "s-duel", "s-results"];
// Only jump to top when the SCREEN actually changes — not on every in-screen re-render
// (grounding 27 Jun: the page scrolled up on every state push during the duel).
function show(id) { const changed = show._cur !== id; show._cur = id; screens.forEach(s => $(s).classList.toggle("on", s === id)); if (changed) window.scrollTo(0, 0); }
function err(msg) { const e = $("err"); e.textContent = msg; e.classList.add("on"); clearTimeout(err._t); err._t = setTimeout(() => e.classList.remove("on"), 3500); }

// Skin (version) by URL: ?skin=v2 or ?v=2 → the CREATOR makes that version; default v1. The room's actual
// skin (the creator's) arrives in shared.skin and overrides this for the joiner. Same UI throughout — the
// only visible difference is the version label in the header (and v2's pool renders objects, not images).
const _qp = new URLSearchParams(location.search);
// SINGLE-GAME MERGE (4 Jul 2026): Floored is ONE game (v2). The client always renders v2 so its pool matches
// the v2-only server; ?skin=/?v= params are dead. (v1 code recoverable at tag floored-two-version-pre-merge.)
let URL_SKIN = 'v2';
let POOLS = { v1: [], v2: [] };
let curSkin = URL_SKIN;                         // the skin whose pool is currently rendered
let POOL = [];          // [{img,emoji,cap}] — = POOLS[curSkin]
function setSkin(sk) { sk = (sk === 'v2') ? 'v2' : 'v1'; if (sk === curSkin && POOL.length) return; curSkin = sk; POOL = POOLS[curSkin] || POOL; const vl = document.getElementById('verLabel'); if (vl) vl.textContent = curSkin; applyOnboardSkin(); }

// v2 onboarding = v1's, with the literally-false words swapped (images/work-worlds → things/objects; the
// place/work/friction read-labels → v2's made-of / how-it's-made / reaching-for; example reads updated to the
// coherent whole-gathering voice), plus a subtitle line naming v2 as a different game from v1. Reversible: v1
// restores byte-for-byte. Minimal per V2-HANDOFF; the replacements target exact phrases only. (2 Jul: re-synced
// to the v2 read in server/floored-v2-game.js, which pictures the pile as a little scene of a person doing something.)
let _obOrig = null;
const OB_V2 = [
  ['stuck on what to work on? two players · two screens · you read each other into a direction', "stuck on what to work on? two players · two screens · you read each other into a direction &mdash; <b>v2 plays different from v1</b>: you don't pick a world, you build one out of things, and your partner reads what it's becoming"],
  ['Tap 3 work-worlds that pull at you', 'Gather 3+ things that pull at you'],
  ["kind of work, or the world you'd want to build", "kind of thing, or the world you'd want to make"],
  ['A grid of images; three are picked', 'A set of things; three are picked'],
  ['You never see their images.', 'You never see their things.'],
  ['THE PLACE', 'MADE OF'], ['THE WORK', "HOW IT'S MADE"], ['THE FRICTION', 'REACHING FOR'],
  ['Quiet, enclosed, still places.', 'a cold storm held in polished stone'],
  ['Slow, patient, solitary work.', 'put together slowly, by one pair of hands'],
  ['Lonely &mdash; and never quite finished.', 'the still, wide quiet after a sudden crack'],
  ['Quiet, solitary, patient work.', 'slowly made, by one pair of hands, and kept'],
  ['Keep missing → one more image each time', 'Keep missing → one more thing each time'],
  ['automatically adds <b>one</b> image', 'automatically adds <b>one</b> thing'],
];
// SINGLE-GAME MERGE (4 Jul 2026): one game, one onboarding. index.html already carries the final (v2, iconic)
// walkthrough, so the old v1→v2 runtime text-swap is retired. Kept as a no-op; OB_V2 above is dead reference.
function applyOnboardSkin() { /* no-op — index.html holds the single onboarding */ }
let myId = null;        // my stable identity id (matches server)
let tandem = null;      // the tandem client
let last = null;        // last adapted state
let flooredShown = false;
let draft = "";
let curtainOpen = false;

/* ── boot: who am I, the pool, then open the tandem (Socket.IO) connection ── */
(async function boot() {
  let me, cfg;
  try {
    me = await (await fetch("/me")).json();
    cfg = await (await fetch("/config")).json();
    // fetch BOTH skins' pools so the joiner can render whichever skin the room turns out to be, with no async gap
    POOLS.v1 = await (await fetch("/pool?skin=v1")).json();
    POOLS.v2 = await (await fetch("/pool?skin=v2")).json();
    setSkin(URL_SKIN);
  } catch (e) { location.href = "/login"; return; }
  if (me.error) { location.href = "/login"; return; }
  $("meName").textContent = me.name;
  if (cfg && cfg.grounding) {   // grounding indicator + HONEST logging copy: during grounding it IS logged for tuning, so the "nothing is logged" lines must not lie (Prayas, 5 Jul 2026)
    const g = $("gchip"); if (g) g.hidden = false;
    const ll = $("logNoteLobby"); if (ll) ll.textContent = "This is a grounding session — logged for tuning. The public game logs nothing.";
    const lr = $("logNoteRes"); if (lr) lr.textContent = "This grounding session was logged for tuning. The public game logs nothing.";
  }
  // build stamp: show the running build; poll /config and prompt a refresh if a newer build is deployed.
  const bs = $("buildStamp"), myBuild = cfg && cfg.build;
  if (bs && myBuild) {
    bs.hidden = false; bs.textContent = "build " + String(myBuild).slice(-6);
    setInterval(async () => {
      try { const c = await (await fetch("/config")).json(); if (c.build && c.build !== myBuild) { bs.textContent = "↻ new version — click to refresh"; bs.classList.add("stale"); bs.onclick = () => location.reload(true); } } catch (_) {}
    }, 20000);
  }
  myId = me.id || me.email || me.name;          // matches the server's stable per-session identity id
  tandem = Tandem.connect({
    token: me.token,
    onState: ts => { last = adaptState(ts); render(); },
    onErr: e => {
      if (e === "auth") { err("Session expired — reloading."); setTimeout(() => location.reload(), 1200); }
      else if (e === "connect") { err("Reconnecting…"); }
      else err(e);
    },
  });
})();

// Adapt the tandem payload {code, shared, players:[{id,name,present,pub}], you:{pub,priv}}
// into the flat shape the render functions already expect. (Socket.IO handles reconnect; the
// server reattaches our seat and full-state resyncs, so a flake just re-renders.)
function adaptState(ts) {
  if (ts.shared && ts.shared.skin) setSkin(ts.shared.skin);   // the room's skin (creator's) wins — corrects a joiner who opened a different URL
  const players = ts.players || [];
  const mePub = (ts.you && ts.you.pub) || {}, mePriv = (ts.you && ts.you.priv) || {};
  const oppEntry = players.find(p => p.id !== myId);
  const me = Object.assign({}, mePub, { hand: mePriv.hand || [], picks: mePriv.picks || [] });   // my picks PRIVATE (never displayed)
  const opp = oppEntry ? { name: oppEntry.pub.name, present: oppEntry.present, round: oppEntry.pub.round, flooredCount: oppEntry.pub.flooredCount || 0 } : null;
  // oppPile = the describe-only read of the OPPONENT's pile — my reading material. The FULL read shows (no miss-gating in the brainstorm).
  let oppPile = null;
  if (ts.shared.phase === "duel" && oppEntry && oppEntry.pub.round >= 1) {
    const chunks = oppEntry.pub.pileChunks || [];
    oppPile = { name: oppEntry.pub.name, chunks, reveal: chunks.length, reading: !!oppEntry.pub.pileReading, error: !!oppEntry.pub.pileError };
  }
  const awaitingResponse = !!(oppEntry && oppEntry.pub.pending);   // my read is sitting in their pending, waiting for their response
  let results = null;
  if (ts.shared.phase === "done") results = players.map(p => ({ name: p.pub.name, flooredCount: p.pub.flooredCount || 0, chunks: p.pub.pileChunks || [], picks: p.pub.revealPicks || [], isMe: p.id === myId }));   // picks = revealPicks (set ONLY at the soft close, §pick-privacy lifts post-game)
  return { phase: ts.shared.phase, code: ts.code, me, opp, oppPile, awaitingResponse, results, log: ts.shared.log || [], endReason: ts.shared.endReason, difficulty: ts.shared.difficulty };
}
const sendWS = obj => { if (!tandem) return false; const { t, ...payload } = obj; tandem.send(t, payload); return true; };

/* ── difficulty dial (lobby) — how cross-cutting the pile is (the read stays rich either way) ── */
let selectedDiff = 2;
const DIFF_NAME = { 1: "gentle", 2: "normal", 3: "tough" };
const DIFF_HINTS = {
  1: "gentle — a mixed pile; easiest to read",
  2: "normal — a mildly cross-cutting pile; a fair read",
  3: "tough — a strongly cross-cutting pile, the thread is subtle; hardest (the read is just as rich)",
};
(function () {
  const wrap = $("diffBtns"); if (!wrap) return;
  wrap.querySelectorAll(".diffbtn").forEach(b => b.onclick = () => {
    selectedDiff = parseInt(b.dataset.d, 10) || 2;
    wrap.querySelectorAll(".diffbtn").forEach(x => x.classList.toggle("on", x === b));
    const hint = $("diffHint"); if (hint) hint.textContent = DIFF_HINTS[selectedDiff] || "";
  });
})();

/* ── lobby actions ── */
$("createBtn").onclick = () => tandem && tandem.create({ difficulty: selectedDiff, skin: URL_SKIN });
$("joinBtn").onclick = () => {
  const c = $("codeField").value.trim().toUpperCase();
  if (c.length !== 4) return err("Enter the 4-character code.");
  tandem && tandem.join(c, {});
};
$("codeField").addEventListener("keydown", e => { if (e.key === "Enter") $("joinBtn").click(); });
$("againBtn").onclick = () => sendWS({ t: "rematch" });
$("flooredNext").onclick = () => { $("flooredCard").classList.remove("on"); $("flood").classList.remove("go"); render(); };

/* ── master render off the latest server view ── */
function render() {
  if (!last) return;
  const s = last;

  if (s.phase === "lobby") {
    show("s-wait");
    $("waitCode").textContent = s.code;
    $("waitStatus").textContent = "waiting for the other player…";
    return;
  }
  if (s.phase === "duel") return renderDuel(s);
  if (s.phase === "done") return renderResults(s);
  show("s-lobby");
}

/* ── the reading-BRAINSTORM — one screen: your pile, reading the other (offer), a read of you (respond / floor) ── */
let lastFloored = 0;
function renderDuel(s) {
  const me = s.me, opp = s.opp;

  // a FLOORED moment (non-terminal): a read of ME landed and I accepted. Celebrate briefly, then keep playing.
  if ((me.flooredCount || 0) > lastFloored) {
    lastFloored = me.flooredCount;
    const ev = (s.log || []).slice().reverse().find(e => e.k === "floored" && e.who === me.name);
    $("flooredWho").textContent = "that one got you";
    $("flooredRead").textContent = ev ? "“" + ev.text + "”" : "";
    $("flood").classList.add("go");
    $("flooredCard").classList.add("on");
  }

  show("s-duel");
  $("duelHead").textContent = "Floored";
  // status line — whose move / what's being waited on
  let status;
  if (me.roundOpen) status = "set your pile — tap what pulls at you (at least three)";
  else if (me.pending) status = `${opp ? opp.name : "they"} read you — talk back, or let it floor you`;
  else if (opp && opp.round >= 1 && s.awaitingResponse) status = `waiting · ${opp.name} is responding to your read`;
  else if (opp && opp.round >= 1) status = `read ${opp.name} — offer what you see`;
  else status = `waiting · ${opp ? opp.name : "they"} are setting their pile`;
  $("duelEyebrow").textContent = status;

  let h = "";

  // persistent premise: a read of YOU reflects your OWN picks — recognise, don't match; hold it lightly.
  h += `<div class="premise" style="margin:0 0 14px;padding:10px 12px;border-left:3px solid var(--gold);background:rgba(201,161,74,.07);font-size:.84rem;line-height:1.5;color:#5e7a6a">Your picks already say something about you. A read of <b style="color:#2a3a32">you</b> isn't something to match — it's something to <b style="color:#2a3a32">recognise</b>, or wave off. It's a read of the you of <b style="color:#2a3a32">this moment</b>. Hold it lightly.</div>`;

  // ── the exchange trail — reads offered, responses, floored moments (YOUR bubbles right, theirs left) ──
  h += `<div class="exchange"><div class="blabel" style="margin-bottom:10px">the exchange</div><div class="timeline">`;
  const convo = (s.log || []).filter(e => e.k === "read" || e.k === "respond" || e.k === "floored");
  if (!convo.length) h += `<div class="empty">— set your pile, then read each other —</div>`;
  convo.forEach(ev => {
    let mine, tag, body;
    if (ev.k === "read") {
      mine = ev.from === me.name; tag = mine ? "You read " + esc(ev.to) : esc(ev.from) + " read you";
      body = `<div class="bsaid">“${esc(ev.text)}”</div>`;
    } else if (ev.k === "respond") {
      mine = ev.from === me.name; tag = mine ? "You" : esc(ev.from);
      body = `<div class="bsaid bclue">${esc(ev.text)}</div>`;
    } else if (ev.k === "floored") {
      mine = ev.who === me.name; tag = mine ? "You're floored" : esc(ev.who) + " is floored";
      body = `<div class="bsaid baccept">✦ that one landed — “${esc(ev.text)}”</div>`;
    } else return;
    h += `<div class="msg ${mine ? "me" : "them"}"><div class="bubble"><span class="btag">${tag}</span>${body}</div></div>`;
  });
  h += `</div></div>`;

  // ── your move ──
  h += `<div class="now">`;
  // set your OWN pile — ONCE, free picks (private; only you see them; no grow)
  if (me.roundOpen && me.hand && me.hand.length) {
    const picks = new Set(me.picks);
    const dis = me.round === 0 && me.picks.length < 3;
    h += `<div class="act"><div class="actlabel">set your pile · ${me.picks.length} picks <span style="color:#5e7a6a">— tap the ones that pull at you (private — only you see these)</span></div>
      <div class="pool" id="handBox">` + me.hand.map(i =>
        `<div class="card${picks.has(i) ? " picked" : ""}" data-i="${i}"><div class="pic">${POOL[i].emoji ? `<span class="emoji" style="font-size:68px;line-height:1;display:flex;align-items:center;justify-content:center;height:100%;filter:drop-shadow(0 2px 8px rgba(0,0,0,.45))">${POOL[i].emoji}</span>` : `<img src="demo-assets/${POOL[i].img}" alt="" loading="lazy">`}</div><div class="cap">${esc(POOL[i].cap)}</div></div>`).join("") +
      `</div><div class="row"><button class="btn" id="commitBtn"${dis ? " disabled" : ""}>these are in (${me.picks.length}) ✓</button><button class="btn ghost" id="rerollBtn">shuffle these ↻</button>${dis ? `<span class="statusline">at least three to start</span>` : ""}</div></div>`;
  }
  // read the other — the describe-only read of THEIR pile is your reading material; offer what you see (collaborative).
  if (opp && !me.roundOpen && opp.round >= 1) {
    const op = s.oppPile || {};
    h += `<div class="act"><div class="actlabel"><span class="dirtag t">&rarr; you read ${esc(opp.name)}</span>Your private AI looked at what ${esc(opp.name)} picked — you never see it — and below shows a little scene of a person who does things the way they do. <b>Say what it reminds you of about them</b> — no right answer; they'll talk back, and you refine together.</div>
      <div class="readout"><span class="btag">${esc(opp.name)}&rsquo;s picks &middot; your private AI pictures a person who does things this way</span>${op.error ? '<div class="phrases"><span style="opacity:.7">— your AI couldn&rsquo;t reach the reading service. Check the connection and have ' + esc(opp.name) + ' set their pile again. —</span></div>' : op.reading ? '<div class="phrases"><span style="opacity:.55">— your AI is reading ' + esc(opp.name) + '&rsquo;s pile&hellip; —</span></div>' : renderChunks(op.chunks, op.reveal)}</div>`;
    if (s.awaitingResponse) {
      h += `<div class="statusline" style="margin-top:12px">offered — ${esc(opp.name)} is responding…</div>`;
    } else {
      h += `<div style="margin-top:12px"><div class="actlabel" style="margin-bottom:6px">offer a read of ${esc(opp.name)}</div><div class="ihint" style="margin:-2px 0 8px">That was a little scene of a person doing something. What about ${esc(opp.name)} does it remind you of? Say that.</div><textarea class="rta" id="rta" placeholder="what ${esc(opp.name)} is like — what it reminds you of…">${esc(draft)}</textarea>
        <div class="ihint">A phrase is enough. It's an offering, not a guess — they'll respond, and you refine it together.</div>
        <div class="row"><button class="btn" id="sendBtn">offer to ${esc(opp.name)} &rarr;</button></div></div>`;
    }
    h += `</div>`;
  }
  // a read of YOU — talk back (respond), or let it floor you
  if (me.pending) {
    h += `<div class="act"><div class="actlabel"><span class="dirtag y">&larr; ${esc(opp ? opp.name : "they")} read you</span>${esc(opp ? opp.name : "They")} offered a read of you — from your AI's description of your pile, not your picks. <b>Talk back</b> — what lands, what's off, warmer or colder; guide them. Or, if it lands so well you can't wave it off, <b>let it floor you</b>.</div>
      <div class="inq"><span class="btag" style="color:var(--gold)">${esc(opp ? opp.name : "their")}&rsquo;s read of you</span><div class="inqtext">“${esc(me.pending)}”</div>
      <textarea class="rta" id="respBox" style="min-height:46px" placeholder="talk back — what lands, what's off, guide them…"></textarea>
      <div class="inqbtns" style="margin-top:8px"><button class="btn ghost" id="respBtn">respond &rarr;</button><button class="btn accept" id="acBtn">✦ that got me — floored</button></div></div></div>`;
  }
  // soft close — either player ends the session when it feels done (once both piles are set)
  if (opp && me.round >= 1 && opp.round >= 1) {
    h += `<div class="act" style="text-align:center;padding-top:4px;border:none;background:none;box-shadow:none"><button class="btn ghost" id="closeBtn" style="color:#8fb39e">we're done — close &amp; reveal ↗</button></div>`;
  }
  h += `</div>`; // end now

  $("duelBody").innerHTML = h;

  // wire
  const hb = $("handBox");
  if (hb) hb.querySelectorAll(".card").forEach(cd => cd.onclick = () => sendWS({ t: "pick", i: +cd.dataset.i }));
  const cb = $("commitBtn"); if (cb) cb.onclick = () => sendWS({ t: "commit" });
  const rr = $("rerollBtn"); if (rr) rr.onclick = () => sendWS({ t: "reroll" });
  const ta = $("rta"); if (ta) ta.oninput = () => draft = ta.value;
  const sb = $("sendBtn"); if (sb) sb.onclick = () => { const t = (($("rta") && $("rta").value) || draft || "").trim(); if (t.length < 4) return err("Offer a read first."); if (sendWS({ t: "reading", text: t })) draft = ""; };
  const rp = $("respBtn"); if (rp) rp.onclick = () => { const t = ($("respBox").value || "").trim(); if (t.length < 1) return err("Say something back."); sendWS({ t: "respond", text: t }); };
  const ac = $("acBtn"); if (ac) ac.onclick = () => sendWS({ t: "accept" });
  const cl = $("closeBtn"); if (cl) cl.onclick = () => { if (confirm("Close the game and reveal both piles?")) sendWS({ t: "close" }); };
}

function curtainHTML(pile) {
  const rows = pile.tally.map(x =>
    `<div><span class="r">${"▮".repeat(x[1])}</span> <b>${esc(x[0])}</b> <span style="opacity:.6">×${x[1]}</span></div>`).join("");
  return `<div class="q">Q · curated tags → CODE counts ${pile.total} picks:</div>${rows}
    <div class="l" style="margin-top:7px">L · DESCRIBE re-voices that tally, dominance-first, describe-only.</div>
    <div style="margin-top:6px;color:#5e7a6a">The pattern is NOT here. Finding it is your job.</div>`;
}

/* ── RESULTS — the game-end screen: the full state, resolved (grounding 26 Jun, fixes 2+3; reveal 27 Jun) ──
   Shows: outcome · per-player floored/won (unambiguous) · the idea · BOTH piles now revealed (your own from
   you.priv, the opponent's from pub.revealPicks set only at game end — §3.2 binds during play, lifts post-game,
   Prayas 27 Jun 2026) · both describe-only reads (already crossed) · the exchange trail.
   It DISPLAYS state — a replay, never a machine verdict (§5). */
function renderResults(s) {
  flooredShown = false; draft = ""; lastFloored = 0;   // reset for a fresh game
  const results = s.results || [];
  const meRes = results.find(p => p.isMe);
  const oppRes = results.find(p => !p.isMe);
  const totalFloored = results.reduce((n, p) => n + (p.flooredCount || 0), 0);

  $("resEyebrow").textContent = "that was good";
  $("resHead").textContent = "What you read in each other";
  // headline counts LANDED READS (the sum of both floored tallies), split by direction — "floored each
  // other N times" read as N mutual floorings (Prayas, 9 Jul, first Tanu session: total 4 read as "4 each way")
  const split = meRes && oppRes
    ? ((meRes.flooredCount || 0) === (oppRes.flooredCount || 0)
      ? ` — ${meRes.flooredCount} each way`
      : ` — ${meRes.flooredCount} of you, ${oppRes.flooredCount} of ${oppRes.name}`)
    : "";
  $("resSub").textContent = totalFloored
    ? `${totalFloored} read${totalFloored === 1 ? "" : "s"} landed between you${split}. No score, no winner; the hour was the point.`
    : "No one got floored this time — but you read each other, and that was the point. No score, no winner.";
  $("againBtn").style.display = "";
  $("againBtn").textContent = "play again";

  let h = "";

  // per-player: how many times a read of them landed (they were floored) — a felt tally, never a loss
  results.forEach(p => {
    const you = p.isMe ? " (you)" : "";
    const n = p.flooredCount || 0;
    h += `<div class="result"><div class="who">${esc(p.name)}${you} — ${n ? `<b>floored ${n} time${n === 1 ? "" : "s"}</b>: a read of them landed, that often` : "not floored this time"}</div></div>`;
  });

  h += `<div class="result-note" style="margin-top:14px;font-size:.82rem;line-height:1.5;color:#5e7a6a;font-style:italic">Being floored isn't losing — it's the moment a read of you landed so well you kept it. Each read here was of that person right now, from today's picks. A snapshot to think with, not a verdict to carry.</div>`;

  // ── both piles, revealed now it's over (§3.2 lifts post-game, Prayas 27 Jun 2026) ──
  const pileBoard = picks => `<div class="pool">` + picks.map(i => POOL[i] ? `<div class="card"><div class="pic">${POOL[i].emoji ? `<span class="emoji" style="font-size:68px;line-height:1;display:flex;align-items:center;justify-content:center;height:100%;filter:drop-shadow(0 2px 8px rgba(0,0,0,.45))">${POOL[i].emoji}</span>` : `<img src="demo-assets/${POOL[i].img}" alt="" loading="lazy">`}</div><div class="cap">${esc(POOL[i].cap)}</div></div>` : "").join("") + `</div>`;
  // 1. YOUR OWN picks (from you.priv)
  if (s.me && s.me.picks && s.me.picks.length) {
    h += `<div class="blabel" style="margin:20px 0 8px">your pile — what you picked</div>` + pileBoard(s.me.picks);
  }
  // 1b. the OPPONENT's picks — hidden all game, shown now the duel is over (the payoff: see what you were reading)
  if (oppRes && oppRes.picks && oppRes.picks.length) {
    h += `<div class="blabel" style="margin:20px 0 8px">${esc(oppRes.name)}'s pile — what they picked <span style="color:#5e7a6a;text-transform:none;letter-spacing:0">(hidden all game — revealed now it's over)</span></div>` + pileBoard(oppRes.picks);
  }
  // 2. the describe-only reads of each pile — the FULL read (every chunk, all rounds), not just the last (these
  // already crossed during play — the pile's legitimate public face). renderChunks with no reveal shows them all.
  const hasChunks = r => !!(r && r.chunks && r.chunks.length);
  if (hasChunks(meRes) || hasChunks(oppRes)) {
    h += `<div class="blabel" style="margin:20px 0 8px">the reads of each pile <span style="color:#5e7a6a;text-transform:none;letter-spacing:0">(every round, as it grew)</span></div>`;
    if (hasChunks(meRes)) h += `<div class="readout" style="margin-bottom:8px"><span class="btag">your pile, as it read</span>${renderChunks(meRes.chunks)}</div>`;
    if (hasChunks(oppRes)) h += `<div class="readout"><span class="btag">${esc(oppRes.name)}'s pile, as you read it</span>${renderChunks(oppRes.chunks)}</div>`;
  }
  // 3. the exchange trail — reads offered · responses · floored moments, in order
  const convo = (s.log || []).filter(e => e.k === "read" || e.k === "respond" || e.k === "floored");
  if (convo.length) {
    h += `<div class="blabel" style="margin:20px 0 8px">the exchange</div><div class="timeline">`;
    convo.forEach(ev => {
      let mine, tag, body;
      if (ev.k === "read") { mine = meRes && ev.from === meRes.name; tag = mine ? "You read " + esc(ev.to) : esc(ev.from) + " read you"; body = `<div class="bsaid">“${esc(ev.text)}”</div>`; }
      else if (ev.k === "respond") { mine = meRes && ev.from === meRes.name; tag = esc(ev.from); body = `<div class="bsaid bclue">${esc(ev.text)}</div>`; }
      else if (ev.k === "floored") { mine = meRes && ev.who === meRes.name; tag = esc(ev.who) + " floored"; body = `<div class="bsaid baccept">✦ “${esc(ev.text)}”</div>`; }
      else return;
      h += `<div class="msg ${mine ? "me" : "them"}"><div class="bubble"><span class="btag">${tag}</span>${body}</div></div>`;
    });
    h += `</div>`;
  }

  $("resultsBox").innerHTML = h;
  show("s-results");
}

function esc(t) { return (t == null ? "" : String(t)).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

// Render a describe-only read as three labelled beats — THE PLACE / THE WORK / THE FRICTION.
// describeLLM2 returns three short newline-separated sentences; split, strip any "(1)"/"PLACE —"
// prefixing the model may add, and label them. Falls back to one plain block if it isn't three parts
// (e.g. the deterministic tag-describe). Grounding 27 Jun: the read was read as "one big sentence".
// Render the owner's pile-chunks (progressive facets), labelled, up to `reveal` (reader sees 3 + their misses).
function renderChunks(chunks, reveal) {
  if (!chunks || !chunks.length) return "";
  const n = (reveal == null) ? chunks.length : Math.max(0, Math.min(reveal, chunks.length));
  if (!n) return "";
  return chunks.slice(0, n).map(c => `<div class="beat"><span class="beatlbl">${esc(c.label || "")}</span>${esc(c.text || "")}</div>`).join("");
}
function threeBeats(text) {
  const t = (text == null ? "" : String(text)).trim();
  if (!t) return "";
  let parts = t.split(/\n+/).map(x => x.trim()).filter(Boolean);
  if (parts.length < 3) { const sents = t.split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(Boolean); if (sents.length >= 3) parts = sents; }
  parts = parts.map(p => p.replace(/^\(?\d\)?[.)\-–—:]?\s*/, "").replace(/^(the\s+)?(kind of\s+)?(place|work|friction)\s*[—:–-]\s*/i, "").trim()).filter(Boolean);
  const LBL = ["the place", "the work", "the friction"];
  if (parts.length >= 3) return parts.slice(0, 3).map((p, n) => `<div class="beat"><span class="beatlbl">${LBL[n]}</span>${esc(p)}</div>`).join("");
  return `<div class="phrases">${esc(t)}</div>`;
}

/* ── onboarding (SVG walkthrough) — auto-shows on first visit; re-open via "how to play" ── */
(function () {
  const ob = document.getElementById("onboard");
  if (!ob) return;
  const open = () => { ob.classList.add("on"); window.scrollTo(0, 0); };
  const close = () => { ob.classList.remove("on"); try { localStorage.setItem("floored_onboarded", "1"); } catch (e) {} };
  // Delegate the close click off #onboard itself: applyOnboardSkin() rewrites ob.innerHTML
  // (after the async boot fetches resolve), which replaces the obDone/obSkip nodes and would
  // strip any direct onclick handlers — leaving the panel open with dead buttons. #onboard
  // survives that rewrite, so a delegated listener keeps working.
  ob.addEventListener("click", (e) => { if (e.target.closest("#obDone, #obSkip")) close(); });
  const htp = document.getElementById("htpBtn");
  if (htp) htp.onclick = (e) => { e.preventDefault(); open(); };
  let seen = false; try { seen = !!localStorage.getItem("floored_onboarded"); } catch (e) {}
  if (!seen) open();
})();
