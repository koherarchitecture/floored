/* Floored v2 — SKIN #2 on the same engine (./engine/tandem-read-game). A SIBLING of flooredSkin, NOT a
   replacement. Per V2-HANDOFF.md: identical to v1 in EVERY way EXCEPT the selection step is swapped for the
   object-composition combining logic, and the describe layer reads the assemblage instead of work-scenes.
   Everything else — the engine loop (accept/reject volley, two-miss-gate 1:1 grow, rolling-seen window,
   game-end reveal, describe-only SDC split), the tunables (openingMin 3 / missLimit 5 / growGate 3 /
   growCap 7), the gates/auth/onboarding — is unchanged (lives in the engine + server.js + public/, untouched).

   The single intended difference: v1 deals 12 work-WORLD images to pick 3+ that pull → v2 deals a palette of
   meaningful OBJECTS to COMPOSE a small world; and the read is of the assemblage (the materials / the making /
   the mood …) not a work-scene (the place / the work / the friction). The read-target the human reaches for is
   the made thing + the person's DIRECTION ("what is being made here? what is this person reaching toward?"),
   never the person's identity (Prayas, 29 Jun — the personality-test/ZMET register is the thing to avoid).

   🔴 READ REWRITE (2 Jul 2026, Prayas — "make the stories coherent and aligned to the guess; the description
   reads like code, not human language"). The read no longer describes the picks one-by-one as de-named riddles.
   The 24-Jun instruction ("refer to them only as one/another/the third… NOT 'the pill is chalky' but 'one is a
   dry chalky disc pressed dense and smooth'") forced the model to invent unrelated objects and produced
   incoherent gibberish — the 1 Jul grounding with Nikhil confirmed it: every v2 game stalled with zero guesses,
   because a de-named object-inventory gives the reader no coherent thing to read. The read now speaks of the
   WHOLE gathering as ONE made thing, in plain everyday words, and — when the picks pull two ways — names that
   as a tension (option (a), 2 Jul). The guess-target is unchanged: still 29 Jun's "what is being made / reaching
   toward", NOT the person's identity (that register stays avoided). The three opening beats are relabelled to
   tell that one story: what it's made of / how it comes together / what it's reaching for.

   Grounding: Gosling "A Room With a Cue" (assemblages are read with real consensus + accuracy) + Belk
   "Possessions and the Extended Self" (what you assemble is genuinely yours → the read can land or MISS).
   SDC unchanged: code tallies tags, the model re-voices describe-only, the HUMAN makes the leap. */

const crypto = require('crypto');
const { makeTandemReadGame } = require('./engine/tandem-read-game');

/* ── the object palette (curated, hand-tagged on the 8 sensibility axes — semiotic-square.md).
      cap = the object's name (the thumbnail caption); emoji = how it renders (the frontend draws emoji
      when an entry has no image). A couple of cross-cutting objects (both poles of one axis) are the
      divergence engine — the complex term. ── */
const V2POOL = require('./pool-v2.json').pool;   // 700 curated made-thing objects, hand-axis-tagged (emoji+cap+tags+desc); see pool-v2.json

/* ── 🔴 IMAGE + EMOJI MIX (Prayas, 4 Jul 2026) ──────────────────────────────────────────────
   Fold the v1 world-IMAGES (pool.json, 127 real images in public/demo-assets/) into the pool so every
   dealt hand mixes emoji objects with world images. A v1 entry carries img+world+desc+tags (NO emoji, NO
   story), so the frontend renders it as an <img> (the `emoji ? <span> : <img>` branch) and the describe
   pipeline uses its `desc` exactly like an object's. Appended AFTER the 700 emoji objects (so the story
   structure below is unaffected — v1 entries have no `stories`, so storyDraw skips them); their pool indices
   are recorded so dealFor can blend a few into each hand. Normalised: `cap` = the world name for the caption. */
const V1_IMAGE_POOL = require('./pool.json').pool
  .filter(o => o.img)
  .map(o => ({ img: o.img, cap: o.cap || o.world, desc: o.desc, tags: o.tags || [] }));
const IMAGE_START = V2POOL.length;
V2POOL.push(...V1_IMAGE_POOL);
const IMAGE_IDX = V1_IMAGE_POOL.map((_, k) => IMAGE_START + k);   // pool indices that are world-images
const IMG_PER_HAND = 4;                                            // ~4 of 12 tiles are world-images (rest emoji)

/* ── difficulty (same scheme as v1: deal density is the dial, 0 / 1.5 / 3) ── */
// cluster strength per level (v2 clusters, so HIGHER = tighter family = EASIER to read): gentle = tight, tough = loose.
// 🔴 STORY-DRIVEN DEAL (30 Jun, Prayas: "make sure random selection is not scattered — there should be many
// 'story' vars on the base of which the 12 selection is done"). Every object belongs to 1–4 story-WORLDS
// (pool-v2.json `stories`). A deal picks ONE world and draws the 12 from it, blending NEIGHBOUR worlds by
// difficulty so several readings live inside each hand. This replaces the uniform/tag-cluster draw, which left
// a 700-object pool too scattered to compose or read (sim 30 Jun: "mount fuji + door + dress" → ~5–12% per-read).
// difficulty `blend` = how many neighbour worlds bleed in (gentle 0 = one coherent world = easiest to read;
// normal 1; tough 2 = subtler). 🔴 GIVEAWAY is NOT prevented by blend — it is prevented by the describe-only
// SETTING-GUARD (the read never names the world; even a pure-world pile reads as "cold steel, rivets, vibration",
// not "a train station", so the leap is always required — verified 30 Jun, Prayas: "ensure stories not giveaway").
// Blend is tuned for WINNABILITY: the sim showed blend 0–2 keeps the per-read rate in band; blend 3 over-scatters.
const DIFFICULTY = { 1: { density: 0 }, 2: { density: 1 }, 3: { density: 2 } };
const DEFAULT_DIFFICULTY = 2;
const clampDiff = n => (DIFFICULTY[+n] ? +n : DEFAULT_DIFFICULTY);
const densityOf = room => (DIFFICULTY[room.difficulty] || DIFFICULTY[DEFAULT_DIFFICULTY]).density;

// build story→members and story adjacency (by shared-member count) once at load
const STORY_MEMBERS = {};
V2POOL.forEach((o, i) => (o.stories || []).forEach(s => { (STORY_MEMBERS[s] = STORY_MEMBERS[s] || []).push(i); }));
const MIN_PRIMARY = 14;   // a world needs enough members to seed a coherent 12
const STORY_LIST = Object.keys(STORY_MEMBERS).filter(s => STORY_MEMBERS[s].length >= MIN_PRIMARY);
const STORY_ADJ = {};     // neighbours = worlds sharing the most objects (kitchen↔dining↔breakfast…)
for (const s of Object.keys(STORY_MEMBERS)) {
  const mine = new Set(STORY_MEMBERS[s]), shared = {};
  for (const t of Object.keys(STORY_MEMBERS)) { if (t === s) continue; let c = 0; for (const i of STORY_MEMBERS[t]) if (mine.has(i)) c++; if (c) shared[t] = c; }
  STORY_ADJ[s] = Object.entries(shared).sort((a, b) => b[1] - a[1]).map(x => x[0]);
}
const rnd = n => crypto.randomInt(n);
const pickPrimary = () => STORY_LIST[rnd(STORY_LIST.length)];

function tally(picks) { const c = {}; for (const i of picks) for (const t of V2POOL[i].tags) c[t] = (c[t] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1]); }

// Deal a 12-hand from a STORY (+ `blend` neighbour worlds). Story members weight 3, neighbours weight 1, so the
// hand is world-dominant with a neighbour sprinkle → coherent yet multi-readable. Weighted sample w/o replacement.
// Returns the indices; the chosen story is remembered on the player so a GROW stays in the same world.
function storyDraw(story, blend, excludeSet, seen) {
  const worlds = [story, ...(STORY_ADJ[story] || []).slice(0, blend)];
  const weight = {};
  worlds.forEach((w, wi) => (STORY_MEMBERS[w] || []).forEach(i => { if (!excludeSet.has(i)) weight[i] = Math.max(weight[i] || 0, wi === 0 ? 3 : 1); }));
  let pool = Object.keys(weight).map(Number);
  if (seen) { const ss = new Set(seen); const fresh = pool.filter(i => !ss.has(i)); if (fresh.length >= 12) pool = fresh; }   // prefer unseen when there's room
  const out = [];
  while (out.length < 12 && pool.length) {
    let tot = 0; for (const i of pool) tot += weight[i];
    let r = (crypto.randomInt(1000000) / 1000000) * tot, idx = pool.length - 1;
    for (let j = 0; j < pool.length; j++) { r -= weight[pool[j]]; if (r <= 0) { idx = j; break; } }
    out.push(pool[idx]); pool.splice(idx, 1);
  }
  return out;
}

function dealFor(p, opts) {
  opts = opts || {};
  const exclude = new Set(opts.exclude || []), seen = opts.seen || null, keep = opts.keep ? p.priv.picks.slice() : [], blend = opts.density || 0;
  p.priv.picks.forEach(i => exclude.add(i));
  // fresh opening (no picks, not a reroll) → pick a NEW world; grow/reroll → stay in the player's current world
  let story;
  if (!opts.keep && p.priv.picks.length === 0) { story = pickPrimary(); p.priv.dealStory = story; }
  else { story = (p.priv.dealStory && STORY_MEMBERS[story = p.priv.dealStory]) ? p.priv.dealStory : pickPrimary(); p.priv.dealStory = story; }
  let drawn = storyDraw(story, blend, exclude, seen);
  if (drawn.length < 12) {   // backfill from the EMOJI pool if a world ran dry (rare) — image blend happens after
    const have = new Set([...exclude, ...drawn]); const rest = V2POOL.map((_, i) => i).filter(i => !have.has(i) && i < IMAGE_START);
    while (drawn.length < 12 && rest.length) drawn.push(rest.splice(rnd(rest.length), 1)[0]);
  }
  // 🔴 MIX: swap a few slots for random world-images so every hand shows emoji + images (Prayas, 4 Jul 2026).
  // Replace from the back (keeps the story-coherent emoji front for the seen-window logic), then SHUFFLE the
  // whole hand so the images land in RANDOM grid positions — otherwise every player's images cluster in the
  // same bottom slots and the position leaks "this tile is a world-image" (Prayas, 5 Jul 2026).
  if (IMAGE_IDX.length && drawn.length) {
    const avail = IMAGE_IDX.filter(i => !exclude.has(i) && !drawn.includes(i) && !keep.includes(i));
    for (let k = 0; k < IMG_PER_HAND && avail.length && k < drawn.length; k++) {
      drawn[drawn.length - 1 - k] = avail.splice(rnd(avail.length), 1)[0];
    }
    for (let i = drawn.length - 1; i > 0; i--) { const j = rnd(i + 1); const t = drawn[i]; drawn[i] = drawn[j]; drawn[j] = t; }   // Fisher–Yates scatter
  }
  if (seen) { drawn.forEach(i => { if (!seen.includes(i)) seen.push(i); }); const WINDOW = Math.max(40, V2POOL.length - 60); if (seen.length > WINDOW) seen.splice(0, seen.length - WINDOW); }
  p.priv.hand = keep.concat(drawn.filter(i => !keep.includes(i))).slice(0, Math.max(12, keep.length));
  p.pub.roundOpen = true;
}

/* ── describe-only (deterministic + LLM), same guard + model + reasoning-off as v1; reads the ASSEMBLAGE ── */
const FORBIDDEN = ['you want', 'you should', 'you need', "you're", 'you are', 'this means', 'means that', 'the pattern', 'category', 'suggests', 'implies', 'desire', 'founder', 'startup', 'because you', 'tells you', 'you tend', 'reveals'];
const META = ['i need', 'i would need', "i'll need", 'could you', 'can you provide', 'provide what', 'to complete this', 'let me know', 'once i have', 'i can write', 'please provide', 'fill in', 'as an ai', 'i cannot', "i can't", 'i do not have', "i don't have", 'no data', 'is missing'];
// "want" is a VERDICT only when it is about the PERSON or a make/build/business action — those are blocked;
// a describe-only object-want ("the fabric wants to be kept", "part of this wants to be used up") is allowed.
// (2 Jul, game 5GCA: the old blanket 'wants to' ban collapsed legit tension reads. Safer bias — any
// person-subject want, making-verb want, or "wants to be a <role>" identity is still blocked.)
const WANT_VERDICT = [
  /\b(?:you|the (?:person|maker|owner|user|designer|founder|builder|creator|artist)|someone|whoever)\b[^.?!]*?\bwant/,   // a person wants …
  /\bwant(?:s|ing|ed)?\s+to\s+(?:build|make|create|design|develop|launch|sell|start|found|produce|open|run|ship|market|monetis\w*|scale|solve|fix|invent|construct|craft)\b/, // want + a make/build/business verb
  /\bwant(?:s|ing|ed)?\s+to\s+be\s+(?:a|an|the)\b/,                                                                       // "wants to be a founder / the best" — identity verdict
];
const guard = t => { t = (t || '').toLowerCase(); return !!t && !FORBIDDEN.some(w => t.includes(w)) && !META.some(w => t.includes(w)) && !WANT_VERDICT.some(re => re.test(t)); };
const stripFacet = s => String(s).replace(/^\(?\d+\)?[.)\-–—:]?\s*/, '').replace(/^(the\s+)?(what they'?re doing|how they go about it|where it'?s heading|what it'?s made of|how it'?s made|how it comes together|what it'?s turning into|what it'?s reaching for|materials|making|mood|odd one|odd-one|odd|company|lifespan|texture)\b\s*[—:–-]?\s*/i, '').trim();

// 🔴 REGISTER = "a person doing something" (8 Jul 2026, Prayas). The made-thing/object register (before)
// read as a mystery-object riddle — a low-comprehension player could not picture it or say anything from it
// (rung-zero cold-read, 8 Jul). A blind test of four registers → "an imaginary person doing an ORDINARY
// everyday thing with the same FEEL" won decisively (understandable AND actionable at the low-IQ bar; the
// "name the leanings/tension" register came dead last — its hedges cancel to nothing for a weak reader).
// The reader watches the little scene, then (UI nudge, app.js) says what it reminds them of about their
// friend — the human makes the read; the AI never states what the friend is like (SDC). Opening = first 3
// beats; beats 4–7 stay as-is (unused in the live flow).
const FACETS = [
  { label: "what they're doing",   ask: 'the plain, easily-pictured everyday thing an imaginary person is doing (walking somewhere, cooking a meal, tidying a room, fixing a latch, waiting for someone, carrying a load, packing a bag, watering plants, folding washing) — chosen FRESH to share the FEEL of these things, NEVER their real use, and NOT defaulting to sorting things into piles' },
  { label: "how they go about it",  ask: 'their pace and manner as they do it — alone or with others, slow and careful or quick and restless, keeping things or using them up, calm or loud' },
  { label: "where it's heading",    ask: 'where the scene is going as they carry on — the ending direction given in the hard rules, done in a way true to the feel of the things; never a verdict about anyone' },
  { label: 'the odd one',   ask: 'the single thing that sits apart from the rest, if there is one' },
  { label: 'the company',   ask: 'whether this leans toward one person or many; solitary or shared' },
  { label: 'the lifespan',  ask: 'whether these are kept and made to last, or used up and replaced' },
  { label: 'the texture',   ask: 'how it would feel and sound — the weight, the surfaces, the hush or the noise' },
];

// 🔴 ENDING BEAT — CODE-SAMPLED (9 Jul 2026). Prompt-menu warnings only relocate the ending tic: the 8 Jul
// "don't reach the farthest thing" produced settle-and-look twins (first Tanu session), and the 9 Jul
// "don't settle" warning produced knock-at-the-door/gust-of-wind in 16/20 sim endings, 6/10 games twinned.
// So the VARIETY judgement moves to code (SDC: code decides the beat, the model only voices it): one beat
// is sampled per opening describe, and when the other player's scene already exists in this game, its
// regex-classified beat is EXCLUDED from the draw — two scenes in a game cannot share an ending beat.
const ENDING_BEATS = [
  { key: 'settle',   ask: 'the scene settles — a pause, a small quiet moment, stepping back to look' },
  { key: 'arrive',   ask: 'someone or something else enters the scene — a voice, an arrival, a knock, the weather' },
  { key: 'setoff',   ask: 'they finish enough and set off toward the next thing' },
  { key: 'halfdone', ask: 'they leave it half-done and step away, unbothered — it will keep' },
  { key: 'paceup',   ask: 'the pace picks up — quicker, surer, more of it at once' },
  { key: 'openup',   ask: 'it opens up — the scene widens, a new direction or a bigger space appears' },
];
const BEAT_RX = {
  settle:   /quiet|settl|pause|still\b|steps? back|stops? to look|looks? at the|calm|rest(s|ing)?\b/i,
  arrive:   /gust|\bwinds?\b|breeze|knock|neighbo|door (swings|clicks|opens)|calls? out|walks? in|arriv|whistle|voices|rings|enters/i,
  setoff:   /sets? off|head(s|ing) (toward|to|inside|out)|walks? (away|out)|starts? (his|her|their) walk|turn(s)? to go|toward the next/i,
  halfdone: /half-?(done|full|way|empty|folded)|unfinished|leav(es?|ing) (it|the (rest|last|remaining))|for (tomorrow|later)/i,
  paceup:   /quick(er|ly)?|faster|picks? up the pace|hurr/i,
  openup:   /opens? up|widen|brighten|new (idea|direction)|bigger/i,
};
const beatOf = t => { for (const k of Object.keys(BEAT_RX)) if (BEAT_RX[k].test(t)) return k; return ''; };
const sampleBeat = (avoidTexts) => {
  const used = new Set((avoidTexts || []).map(s => beatOf(String(s).split('/').pop() || '')).filter(Boolean));
  const pool = ENDING_BEATS.filter(b => !used.has(b.key));
  const from = pool.length ? pool : ENDING_BEATS;
  return from[crypto.randomInt(from.length)];
};

// 🔴 The deterministic tag→text generators (describe() and detFacets()) were REMOVED 8 Jul 2026.
// Rule (Prayas): the read is the model's, or it is an error — never a robotic template stand-in.
// describeFacets() returns [] on model failure and the engine shows a visible error; there is no
// deterministic back-fill anywhere in the live path. Do not reintroduce a stand-in generator here.

const DESCRIBE_MODEL = (process.env.FLOORED_DESCRIBE_MODEL || 'google/gemini-3.1-flash-lite').trim();
const DESCRIBE_FALLBACK = (process.env.FLOORED_DESCRIBE_FALLBACK || 'google/gemini-3-flash-preview').trim();
// Warmth/variety lever (Prayas, 6 Jul): temp 0 made every pile collapse to the same phrasing mould
// ("one pair of hands", "memory of how it felt to hold") — formulaic sameness that reads as robotic.
// This is the NARRATION layer (code already tallied), so non-zero temp adds voice-variety without
// touching judgement. Env-tunable; default 0.8.
const DESCRIBE_TEMP = Number.isFinite(Number(process.env.FLOORED_DESCRIBE_TEMP)) ? Number(process.env.FLOORED_DESCRIBE_TEMP) : 0.8;

async function describeFacets(picks, startIdx, count, ctxPicks, opts) {
  const facets = FACETS.slice(startIdx, startIdx + count);
  const KEY = process.env.OPENROUTER_API_KEY || '';
  // feed each object's concrete describe-only description (pool desc) so the read is grounded in the real things,
  // not just the bare names — "candle: a wax candle with a soft flame" reads richer than "candle".
  const objLine = i => { const o = V2POOL[i]; if (!o) return null; return o.desc ? `${o.cap} — ${o.desc}` : o.cap; };
  const names = picks.map(objLine).filter(Boolean);
  // NO deterministic stand-in (Prayas, 6 Jul): if the model can't be reached, return [] so the engine shows
  // an error instead of robotic template text. A dropped/guard-failed facet line is omitted, never back-filled.
  if (!KEY || !names.length) return [];
  const top = tally(picks).slice(0, 3).map(([t]) => t);
  const ctxNames = (ctxPicks || []).map(i => V2POOL[i] && V2POOL[i].cap).filter(Boolean);
  const ctx = ctxNames.length ? `\n\nThings the reader has already been shown (continuity only — do NOT re-describe):\n- ${ctxNames.join(', ')}` : '';
  // 🔴 ANTI-DRIFT / anti-twin (8 Jul, Prayas): the engine passes this game's generation history so gemini
  // does not repeat the other player's scene (twins) or restart on a re-commit. Scenes carry NO picks, so
  // using them as context leaks nothing; each player still receives only their own read.
  const avoid = ((opts && opts.avoid) || []).filter(Boolean);
  const evolve = (opts && opts.evolve) || '';
  const oneLine = s => String(s).replace(/\s*\n+\s*/g, ' ').trim();
  const avoidBlock = avoid.length ? `\n\n🔴 Already shown in THIS game — do NOT repeat their ACTIVITY or their SHAPE; make yours clearly different (a different everyday activity AND a different situation — busy vs waiting vs deciding vs stopping — AND a different ENDING: your ending direction is given in the hard rules; never imitate how theirs closes, and do NOT reuse the earlier scene's distinctive imagery — if theirs has wind, weather, doors, windows or a visitor, yours must not):\n${avoid.map(s => '• ' + oneLine(s)).join('\n')}` : '';
  const evolveBlock = evolve ? `\n\n🔴 This CONTINUES an earlier read of the SAME person: "${oneLine(evolve)}". Keep the same imaginary person and the same activity, and evolve it only a little to take in the new additions — do NOT start a fresh, unrelated scene.` : '';
  const items = facets.map((f, n) => `(${n + 1}) ${f.label.toUpperCase()} — ${f.ask}`).join('; ');
  // code-sampled ending beat (opening describes only) — excluded from beats already used in this game
  const beat = (startIdx === 0 && count >= 3) ? sampleBeat(avoid) : null;
  const content = `A person quietly chose these things:\n${names.map(s => '- ' + s).join('\n')}.${ctx}\n\nThe strongest qualities running through them are: ${top.join(', ')}.\n\nYour job: picture ONE imaginary person whose way of doing an ORDINARY, everyday thing has the SAME feel as these — their pace, their manner, alone or with others, careful or quick, keeping things or using them up — and describe THAT PERSON in plain, warm, everyday words a 12-year-old would follow. Write exactly ${count} short parts, one per line, in this order: ${items}. Read together they must make ONE clear little scene of a single person doing something, never ${count} separate notes.\n\nHard rules:\n- Keep the activity plain and easy to picture, and CHOOSE IT FRESH to fit the feel — do NOT default to sorting or stacking things into piles (that habit makes every read the same). Range widely: walking somewhere, cooking a meal, tidying a room, waiting for someone, carrying a load, packing a bag, fixing a latch, watering plants, folding washing, setting a table. NEVER a special trade or craft, and NEVER the real use of the things — the invented activity only BORROWS the feeling, so the reader can never work out what was actually chosen.\n- ONE activity, held across all three lines: the last line must finish the SAME activity the first line named — never begin one thing and drift into another (no "sorting" that becomes "building a wall").\n- One clear scene, easy to follow (usually one person; two only if it stays one simple scene). VARY THE SHAPE, not just the activity — a person busy, or waiting, or deciding, or stopping halfway, or just starting; finishing, or nowhere near done. Do NOT always default to "one person doing a repeating chore until everything is finished". If the feel pulls two ways, show it in HOW they move (careful and slow with some, quick and careless with the rest).\n${beat ? `- The third line MUST end the scene this way: ${beat.ask} — done in a way true to the feel of the things, never "reaching the last / final / farthest thing". Land THIS ending direction, not another.` : '- Vary how the scene ENDS (the third line): do NOT always end on "reaching the last / final / farthest thing" — it can settle, pause, change mood, stop, step back, or open up.'}\n- Plain and lived-in: no machine words ("systems", "information", "process", "data", "optimise") and no showy-poetic words ("gleam", "weave", "whisper", "shimmer", "shadows", "held in the dark").\n- Describe only. Describe the imaginary person's DOING. NEVER say what the real chooser wants, should build, or is like as a person — no verdict, no read of their character or personality.\n- 🔴 NEVER name the setting, place, room, shop, world, or the real activity these things belong to (never "a kitchen", "a workshop", "a night sky"). 🔴 NEVER name the individual things chosen or an obvious synonym — the reader must not learn what was picked.${avoidBlock}${evolveBlock}\n\nOutput exactly ${count} line(s), one per part, in order, and nothing else.`;
  const body = JSON.stringify({ model: DESCRIBE_MODEL, models: [DESCRIBE_MODEL, DESCRIBE_FALLBACK], reasoning: { enabled: false }, temperature: DESCRIBE_TEMP, max_tokens: 60 + 70 * count, messages: [{ role: 'user', content }] });
  let out = '';
  for (let attempt = 0; attempt < 2 && !out; attempt++) {   // one retry — a transient 5xx / empty body must not collapse the read
    try {
      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }, body });
      if (res.ok) out = ((await res.json()).choices?.[0]?.message?.content || '').trim();
    } catch { /* transient — retry */ }
  }
  if (!out) return [];                                       // model failed after retries → error, no deterministic
  const lines = out.split(/\n+/).map(s => s.trim()).filter(Boolean);
  // Return only the LLM lines that are present AND describe-safe; a dropped or guard-rejected line is OMITTED
  // (no deterministic back-fill). If nothing survives, the empty array makes the engine show the error state.
  return facets.map((f, n) => {
    const t = lines[n] ? stripFacet(lines[n]) : '';
    return (t && guard(t)) ? { label: f.label, text: t } : null;
  }).filter(Boolean);
}

async function describeOneObject(idx, ctxPicks) {
  const c = V2POOL[idx]; if (!c) return null;
  const KEY = process.env.OPENROUTER_API_KEY || '';
  const fb = () => { const t = (c.tags || []).slice(0, 3).join(', '); return t ? { label: 'also', text: t } : null; };
  if (!KEY) return fb();
  const ctxNames = (ctxPicks || []).map(i => V2POOL[i] && V2POOL[i].cap).filter(Boolean);
  const ctx = ctxNames.length ? `\n\nAlready in the gathering (context only — do NOT re-describe):\n- ${ctxNames.join(', ')}` : '';
  const content = `Someone is quietly putting something together out of a gathering of things, and has just added one more to it: ${c.cap}${c.desc ? ' — ' + c.desc : ''} (qualities: ${(c.tags || []).join(', ')}).${ctx}\n\nIn ONE plain, warm, everyday sentence a 12-year-old would follow, say how this new addition changes what is being made — which way it nudges the whole thing. Hard rules: describe only, no verdict; never say what the person wants, should build, or is like as a person; 🔴 never name the setting, place, world, activity or use; 🔴 never name the thing itself or an obvious synonym — speak only of what it adds to the whole and how that feels. Output one short sentence, nothing else.`;
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: DESCRIBE_MODEL, models: [DESCRIBE_MODEL, DESCRIBE_FALLBACK], reasoning: { enabled: false }, temperature: DESCRIBE_TEMP, max_tokens: 90, messages: [{ role: 'user', content }] }) });
    if (!res.ok) return fb();
    const t = stripFacet(((await res.json()).choices?.[0]?.message?.content || '').trim());
    return (t && guard(t)) ? { label: 'also', text: t } : fb();
  } catch { return fb(); }
}

/* ── the v2 skin — same shape as flooredSkin; only pool/deal/describe differ ── */
const v2Skin = {
  pool: V2POOL,
  tally,
  dealFor,
  densityOf,
  clampDiff,
  defaultDifficulty: DEFAULT_DIFFICULTY,
  facetLabels: FACETS.map(f => f.label),
  describeOpening: (picks, opts) => describeFacets(picks, 0, 3, null, opts),   // opening → 3 facets; opts.avoid/opts.evolve carry the anti-drift history
  describeGrow: (newIdx, ctxPicks) => describeOneObject(newIdx, ctxPicks),
  openingMin: 3, missLimit: 5, growGate: 3, growCap: 7,             // identical tunables to v1
};
const v2Game = makeTandemReadGame(v2Skin);

module.exports = { v2Game, v2Skin, V2POOL, describeFacets, describeOneObject, tally, FACETS, DIFFICULTY, storyDraw, STORY_LIST, STORY_MEMBERS, pickPrimary, guard };  // story deal exported so the v2 sim deals exactly as the engine; guard exported for tests
