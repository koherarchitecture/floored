/* Floored — the GAME (rules + state), plugged into the `tandem` library.
   Pure game logic; no transport. The tandem lib owns rooms/sockets/reconnect/state-sync.
   PUBLIC per-player state (synced to both): name, round, roundOpen, floored, reading, endRequested,
     pileDescription, pileTotal, pending, descriptions[], clues[], pileTally[].
   PRIVATE per-player state (owner-only — pick-privacy): picks[], hand[]. */
const path = require('path');
const crypto = require('crypto');
const { makeTandemReadGame } = require('./engine/tandem-read-game');
const POOL = require(path.join(__dirname, 'pool.json')).pool;

/* ---- code: tally + describe-only (deterministic + Haiku), identical to prior builds ---- */
function tally(picks) { const c = {}; for (const i of picks) for (const t of POOL[i].tags) c[t] = (c[t] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1]); }
function describe(r, total) {
  if (!r.length) return 'an empty pile';
  const isDom = x => x[1] >= Math.max(2, total * 0.45);
  const dom = r.filter(isDom).map(x => x[1] >= total * 0.7 ? 'almost everything: ' + x[0] : x[0]);
  const strong = r.filter(x => x[1] >= 2 && !isDom(x)).map(x => x[0]);
  const out = r.filter(x => x[1] === 1).map(x => x[0]);
  const s = []; if (dom.length) s.push(dom.join(', ')); if (strong.length) s.push((s.length ? 'a good deal of ' : 'mostly ') + strong.slice(0, 3).join(', '));
  if (out.length) s.push((s.length ? 'and ' : 'a scattered mix — ') + (out.length === 1 ? 'one outlier: ' : '') + out.slice(0, 4).join(', '));
  return s.join('; ') + '.';
}
const FORBIDDEN = ['you want', 'you should', 'you need', "you're", 'you are', 'this means', 'means that', 'the pattern', 'category', 'suggests', 'implies', 'wants to', 'desire', 'founder', 'startup', 'because you', 'tells you', 'you tend', 'reveals'];
// META = the model breaking character / asking for input / refusing — must NEVER become the description.
const META = ['i need', 'i would need', "i'll need", 'could you', 'can you provide', 'provide what', 'provide the', 'provide those', 'to complete this', 'let me know', 'once i have', 'i can write', 'i can then', 'please provide', 'fill in', 'as an ai', 'i cannot', "i can't", 'i do not have', "i don't have", 'no data', 'is missing'];
const guard = t => { t = (t || '').toLowerCase(); return !!t && !FORBIDDEN.some(w => t.includes(w)) && !META.some(w => t.includes(w)); };
// List only what IS present — never empty "[—]" slots, which the model misreads as a form to fill in.
function pileData(r, total) {
  const d = r.filter(x => x[1] >= Math.max(2, total * 0.6)), s = r.filter(x => x[1] >= 2 && !d.includes(x)), o = r.filter(x => x[1] === 1);
  const lines = [];
  if (d.length) lines.push('dominates: ' + d.map(x => `${x[0]} (in ${x[1]})`).join(', '));
  if (s.length) lines.push('recurs: ' + s.map(x => `${x[0]} (in ${x[1]})`).join(', '));
  if (o.length) lines.push('appears once: ' + o.map(x => x[0]).join(', '));
  return lines.join('\n');
}
// Describe model: cheaper than Haiku, validated on Floored's prompt (22 Jun). Same family/pick as
// zetizeti's Anant pilot (gemini-3.1-flash-lite, ~10× cheaper). REASONING OFF is required — Gemini
// "thinking" can waste tokens or return empty otherwise. Override via env; deterministic describe() is
// the safety net if the model errors or trips the guard. (Deliberate divergence from Claude-default,
// matching zetizeti's cost-driven choice.)
const DESCRIBE_MODEL = (process.env.FLOORED_DESCRIBE_MODEL || 'google/gemini-3.1-flash-lite').trim();
const DESCRIBE_FALLBACK = (process.env.FLOORED_DESCRIBE_FALLBACK || 'google/gemini-3-flash-preview').trim();
async function describeLLM(r, total) {
  const KEY = process.env.OPENROUTER_API_KEY || '';
  if (!KEY || !r.length) return describe(r, total);
  const data = pileData(r, total);
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: DESCRIBE_MODEL, models: [DESCRIBE_MODEL, DESCRIBE_FALLBACK], reasoning: { enabled: false }, temperature: 0, max_tokens: 180, messages: [{ role: 'user', content: `A pile of ${total} picked images. Each line below is a quality and how many images carry it:\n${data}\n\nWrite 1 to 2 plain, concrete sentences describing WHAT IS IN this pile. Use direct, matter-of-fact, work-friendly language — NO flowery, decorative, poetic, or "gleam/weave/whisper" phrasing; just state the qualities plainly. Lead with whatever is most present; name the once-only qualities as outliers. If everything appears once, describe it as a varied, mixed pile. Hard rules: describe ONLY — never interpret, never name a want, a pattern, a category, or a verdict; never address or mention any person; never ask for more information. Output the description and nothing else.` }] }) });
    if (!res.ok) return describe(r, total);
    const out = ((await res.json()).choices?.[0]?.message?.content || '').trim();
    return guard(out) ? out : describe(r, total);
  } catch { return describe(r, total); }
}
// ── DIFFICULTY config (A5, 25 Jun; re-scaled 26 Jun after the winnability sim) — the lobby dial is the
// DEAL's CROSS-CUTTING, NEVER describe verbosity. The read stays equally RICH at every level. A single
// monotonic axis: gentle = mixed (uniform, easiest to read), normal = mildly cross-cutting, tough =
// strongly cross-cutting (subtler common thread, hardest). Clustering was tried and DROPPED — the sim
// showed it backfired into 'fast-or-miss', not 'easier'. describe-only guards never change. ──
const RICH = {
  place: 'a few plain words for the feel of the place, and you MAY hint at the general kind of setting (but never the exact job or industry)',
  work: 'clearly name the kind of activity the person does (for example: making things, watching and waiting, deciding quickly, performing for others, fixing, sorting, building, caring for someone, calculating) — be concrete; only say whether it is done alone or with others if the scenes clearly point one way, and never hedge with "sometimes alone, sometimes with others"',
  close: 'Give the reader plenty to go on — describe only, never the want.',
};
const DIFFICULTY = {
  1: { name: 'gentle', density: 0, ...RICH },     // mixed / uniform — easiest
  2: { name: 'normal', density: 1.5, ...RICH },   // mild cross-cut
  3: { name: 'tough', density: 3, ...RICH },      // strong cross-cut — hardest
};
const DEFAULT_DIFFICULTY = Math.min(3, Math.max(1, parseInt(process.env.FLOORED_DIFFICULTY || '2', 10) || 2));
const clampDiff = n => Math.min(3, Math.max(1, parseInt(n, 10) || DEFAULT_DIFFICULTY));

// v2 (24 Jun 2026): synthesise the pile-read from the picked images' DESCRIPTIONS (Claude-written, in
// pool.json), not the tag tally. Describe-only guard still forbids naming a want/verdict — the leap stays
// the human's. `level` (1-3) sets how much the read reveals. Tag-based describe() is the deterministic fallback.
async function describeLLM2(picks, level) {
  const KEY = process.env.OPENROUTER_API_KEY || '';
  const d = DIFFICULTY[clampDiff(level)] || DIFFICULTY[DEFAULT_DIFFICULTY];
  const descs = picks.map(i => POOL[i] && POOL[i].desc).filter(Boolean);
  const fallback = () => describe(tally(picks), picks.length);
  if (!KEY || !descs.length) return fallback();
  const list = descs.map((x, n) => `${n + 1}. ${x}`).join('\n');
  const top = tally(picks).slice(0, 3).map(([t]) => t);   // the pile's strongest qualities — the discriminating signal, fed in so the read leads with THIS pile (not a generic common thread)
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: DESCRIBE_MODEL, models: [DESCRIBE_MODEL, DESCRIBE_FALLBACK], reasoning: { enabled: false }, temperature: 0, max_tokens: 140, messages: [{ role: 'user', content: `A person privately picked these ${descs.length} scenes:\n${list}\n\nThe strongest qualities of THIS pile, most present first, are: ${top.join(', ')}. Let these qualities SHAPE the read and make it specific to THIS pile — but SHOW each one through concrete things a person could see, hear, or touch; do NOT name or list the quality words themselves (for example, never write "these places are plain and high-stakes" — instead picture what such a place actually looks and feels like). Keep the words plain and everyday (a 12-year-old should follow it) — no poetic or literary phrasing. Describe THIS pile in exactly three short parts: (1) THE KIND OF PLACE — ${d.place}; (2) THE WORK — ${d.work}; (3) THE FRICTION — what is hard, strained or wanting, shaped by those qualities (e.g. "lonely and slow", "overloaded and never stops", "high stakes with no room for error"). Two piles whose strongest qualities differ MUST read noticeably differently; never fall back on a generic description that would fit almost any workplace. Hard rules: describe ONLY — never name what the person wants or should build, never a product, solution or verdict; never address or mention any person; never ask for anything; never use the phrase "by hand"; be concrete and physical (name things you could see or touch) and do NOT use vague hedges like "sometimes alone, sometimes with others" or abstract office words like "information", "data", "systems", "growth", "flow" or "process". ${d.close} Output three short plain sentences, one per part, and nothing else.` }] }) });
    if (!res.ok) return fallback();
    const out = ((await res.json()).choices?.[0]?.message?.content || '').trim();
    return guard(out) ? out : fallback();
  } catch { return fallback(); }
}

// ── Progressive facets (28 Jun 2026): the read is built INCREMENTALLY and stays grounded in the actual
// picks. Batch 1 (the first ~3 picks) → 5 facets (place/work/friction/things/people); batch 2 (the
// auto-grow picks) → 2 more (tempo/senses), generated WITH the batch-1 picks in view for continuity and
// APPENDED, never regenerating batch 1. One chunk is revealed to the reader per reject (reveal = 3 +
// reader's misses), so misses buy more REAL detail — each chunk a describe-only read of images that
// exist; if a facet has nothing real in the scenes, it stays spare rather than being invented. ──
const FACETS = [
  { key: 'place',    label: 'the place',    ask: 'a few plain words for the feel of the place — you may hint at the general kind of setting but never the exact job or industry' },
  { key: 'work',     label: 'the work',     ask: 'name the kind of activity (making, watching, deciding, performing, fixing, sorting, building, caring); say alone or with others only if the scenes clearly show it' },
  { key: 'friction', label: 'the friction', ask: 'what is hard, strained, or wanting here (for example "lonely and slow", "overloaded and never stops", "high stakes with no room for error")' },
  { key: 'things',   label: 'the things',   ask: 'the concrete objects, tools, materials, or surfaces a person would actually see or touch' },
  { key: 'people',   label: 'the people',   ask: 'who else is present — alone, in a pair, or in a crowd; who watches, waits, or depends' },
  { key: 'tempo',    label: 'the tempo',    ask: 'the rhythm of time — sudden bursts, a steady pace that never ends, long waits, or repeating cycles' },
  { key: 'senses',   label: 'the senses',   ask: 'what it sounds, smells, and feels like — the air, the light, the temperature' },
];
const stripFacet = s => String(s).replace(/^\(?\d+\)?[.)\-–—:]?\s*/, '').replace(/^(the\s+)?(kind of\s+)?(place|work|friction|things|people|tempo|senses)\b\s*[—:–-]?\s*/i, '').trim();
async function describeFacets(picks, startIdx, count, contextPicks) {
  const facets = FACETS.slice(startIdx, startIdx + count);
  const KEY = process.env.OPENROUTER_API_KEY || '';
  const descs = picks.map(i => POOL[i] && POOL[i].desc).filter(Boolean);
  // Deterministic, rare path: only batch 1 has a stand-in (one tag-read chunk); extra facets are SKIPPED, never invented.
  const detFallback = () => (startIdx === 0 && descs.length) ? [{ label: 'the read', text: describe(tally(picks), picks.length) }] : [];
  if (!KEY || !descs.length) return detFallback();
  const list = descs.map((x, n) => `${n + 1}. ${x}`).join('\n');
  const top = tally(picks).slice(0, 3).map(([t]) => t);
  const ctxDescs = (contextPicks || []).map(i => POOL[i] && POOL[i].desc).filter(Boolean);
  const ctx = ctxDescs.length ? `\n\nEarlier scenes the reader has already been shown (for continuity only — do NOT re-describe these; keep your new lines consistent with them):\n${ctxDescs.map(x => `- ${x}`).join('\n')}` : '';
  const items = facets.map((f, n) => `(${n + 1}) ${f.label.toUpperCase()} — ${f.ask}`).join('; ');
  const content = `A person privately picked these ${descs.length} scene(s):\n${list}${ctx}\n\nThe strongest qualities, most present first, are: ${top.join(', ')}. In plain, warm, human everyday words (a 12-year-old should follow it) — concrete and lived-in, the way someone describes a place they have actually been; never machine-flat (no "systems", "information", "process", "data", "optimise") and never showily poetic (no "gleam", "weave", "whisper", "shimmer") — write exactly ${count} short part(s), one per item below, drawn ONLY from what these scenes actually show. SHOW each through concrete things a person could see, hear, or touch; do NOT name the quality words themselves; never name what the person wants or should build, a product, a solution, or a verdict; never address or mention any person. If a part has nothing real in the scenes to say, keep it to one plain clause rather than inventing. The ${count} part(s), in order: ${items}. Output exactly ${count} line(s), one per part, in order, and nothing else.`;
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: DESCRIBE_MODEL, models: [DESCRIBE_MODEL, DESCRIBE_FALLBACK], reasoning: { enabled: false }, temperature: 0, max_tokens: 60 + 70 * count, messages: [{ role: 'user', content }] }) });
    if (!res.ok) return detFallback();
    const out = ((await res.json()).choices?.[0]?.message?.content || '').trim();
    if (!guard(out)) return detFallback();
    let lines = out.split(/\n+/).map(s => s.trim()).filter(Boolean);
    if (lines.length < count) { const s = out.split(/(?<=[.!?])\s+/).map(x => x.trim()).filter(Boolean); if (s.length >= count) lines = s; }
    const chunks = [];
    for (let n = 0; n < count; n++) { const t = lines[n] ? stripFacet(lines[n]) : ''; if (t && guard(t)) chunks.push({ label: facets[n].label, text: t }); }
    return chunks.length ? chunks : detFallback();
  } catch { return detFallback(); }
}

// 1:1 model (28 Jun 2026): after the opening place/work/friction synthesis (chunks 1–3 from the first 3
// picks), the pile grows ONE image per reject and each new image adds exactly ONE chunk — a describe-only
// read of THAT single scene (qualities, never naming the world or want). image 4 → chunk 4, image 5 → 5, etc.
async function describeOneImage(idx, contextPicks) {
  const c = POOL[idx]; if (!c || !c.desc) return null;
  const KEY = process.env.OPENROUTER_API_KEY || '';
  const fb = () => { const t = (c.tags || []).slice(0, 3).join(', '); return t ? { label: 'also', text: t } : null; };
  if (!KEY) return fb();
  const ctxDescs = (contextPicks || []).map(i => POOL[i] && POOL[i].desc).filter(Boolean);
  const ctx = ctxDescs.length ? `\n\nThe reader has already been shown other scenes from this same pile (context only — do NOT mention or re-describe them):\n${ctxDescs.map(x => `- ${x}`).join('\n')}` : '';
  const content = `One more scene the same person has just added to their pile:\n${c.desc}${ctx}\n\nIn one plain, warm, everyday sentence (a 12-year-old should follow it) — concrete and lived-in, never machine-flat (no "systems", "information", "process") and never showily poetic — describe what is in THIS one scene — SHOW it through concrete things a person could see, hear, or touch. Hard rules: describe ONLY; never name the exact job, industry, or place-name, and never what the person wants or should build, a product, a solution, or a verdict; never address or mention any person. Output one short sentence, nothing else.`;
  try {
    const res = await fetch('https://openrouter.ai/api/v1/chat/completions', { method: 'POST', headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: DESCRIBE_MODEL, models: [DESCRIBE_MODEL, DESCRIBE_FALLBACK], reasoning: { enabled: false }, temperature: 0, max_tokens: 90, messages: [{ role: 'user', content }] }) });
    if (!res.ok) return fb();
    const t = stripFacet(((await res.json()).choices?.[0]?.message?.content || '').trim());
    return (t && guard(t)) ? { label: 'also', text: t } : fb();
  } catch { return fb(); }
}
// reasonOK / BRUSHOFF / MISS_LIMIT / revealBothPiles / oppPicks moved to the engine (./engine/tandem-read-game).
const densityOf = room => (DIFFICULTY[room.difficulty] || DIFFICULTY[DEFAULT_DIFFICULTY]).density;   // A5: difficulty → deal density
// Cross-cut-biased greedy draw (A5; re-scaled 26 Jun) — SHARED by the engine deal and the winnability sim.
// cc = cross-cut strength: 0 = mixed/uniform (easiest to read), higher = favour tag-DIVERSITY (subtler
// thread, harder). Clustering (favouring tag-overlap) was tried and DROPPED — the sim showed it made piles
// 'fast-or-miss', not easier. First pick is always uniform.
function densityDraw(from, k, cc) {
  cc = +cc || 0;
  const out = [], src = from.slice(), chosen = {};
  const score = i => { if (!cc) return 1; let ov = 0; for (const t of (POOL[i].tags || [])) ov += (chosen[t] || 0); return 1 / Math.pow(1 + ov, cc); };
  for (let c = 0; c < k && src.length; c++) {
    let tot = 0; for (const i of src) tot += score(i);
    let r = (crypto.randomInt(1000000) / 1000000) * tot, idx = src.length - 1;
    for (let j = 0; j < src.length; j++) { r -= score(src[j]); if (r <= 0) { idx = j; break; } }
    out.push(src[idx]); for (const t of (POOL[src[idx]].tags || [])) chosen[t] = (chosen[t] || 0) + 1; src.splice(idx, 1);
  }
  return out;
}
// Deal up to 12. opts.exclude = the opponent's committed picks (keep the two piles distinct);
// opts.seen = room-level indices already dealt across the game-series (prefer fresh — grounding 24/25 Jun:
// "images are same as they came earlier"); opts.keep = retain the player's current picks (reroll/refresh).
function dealFor(p, opts) {
  opts = opts || {};
  const exclude = new Set(opts.exclude || []), seen = opts.seen || null, keep = opts.keep ? p.priv.picks.slice() : [], density = opts.density || 'mixed';
  const inPile = new Set(p.priv.picks);
  let pool = POOL.map((_, i) => i).filter(i => !inPile.has(i) && !exclude.has(i));
  if (!pool.length) pool = POOL.map((_, i) => i).filter(i => !inPile.has(i));   // fall back if exclusion empties it
  if (!pool.length) { p.priv.hand = keep; p.pub.roundOpen = true; return; }
  let primary = pool, backup = [];                                              // prefer images not dealt yet
  if (seen) { const ss = new Set(seen); primary = pool.filter(i => !ss.has(i)); backup = pool.filter(i => ss.has(i)); if (!primary.length) { primary = backup; backup = []; } }
  const draw = (from, k) => densityDraw(from, k, density);   // A5 density-biased draw (shared with the sim)
  const want = Math.max(0, Math.min(12, pool.length + keep.length) - keep.length);
  let drawn = draw(primary, want);
  if (drawn.length < want) drawn = drawn.concat(draw(backup, want - drawn.length));
  if (seen) {
    drawn.forEach(i => { if (!seen.includes(i)) seen.push(i); });
    // Rolling "recently seen" window (29 Jun): forget the OLDEST so images recur only after a long span,
    // never within it — hands stay fresh across many games without a huge pool. The old behaviour kept
    // `seen` forever, so a ~36-images-per-game burn exhausted a 65-pool in ~2 games (testers: "images
    // repeat"). Keep >= 24 of the pool free so both openings (2 x 12) stay fresh; repeat-free span ≈
    // WINDOW / ~30-dealt-per-game (e.g. pool 130 → ~3.5 fresh games).
    const WINDOW = Math.max(30, POOL.length - 24);
    if (seen.length > WINDOW) seen.splice(0, seen.length - WINDOW);
  }
  p.priv.hand = keep.concat(drawn); p.pub.roundOpen = true;
}

// growFor moved to the engine (./engine/tandem-read-game).

/* ---- the tandem game config ---- */
// Floored = SKIN #1 — the Floored-specific config the generic engine (./engine/tandem-read-game) composes
// into a tandem game. Behaviour is IDENTICAL to the pre-refactor build (anchor commit e94f462): the engine's
// handlers are the same logic, parameterised by these skin functions. Tunables match the old constants
// (openingMin 3, missLimit 5, growGate 3 → first add on the 3rd miss, growCap 7).
const flooredSkin = {
  pool: POOL,
  tally,
  dealFor,                                                                 // deal over Floored's image pool
  densityOf,                                                               // difficulty → deal density
  clampDiff,
  defaultDifficulty: DEFAULT_DIFFICULTY,
  facetLabels: FACETS.map(f => f.label),                                   // chunk labels by position; grows continue the sequence (the things/the people/...)
  openingStandInLabel: 'the read',
  describeDeterministic: (picks) => describe(tally(picks), picks.length),  // opening stand-in (no model)
  describeOpening: (picks) => describeFacets(picks, 0, 3, null),           // opening read → 3 facets (place/work/friction)
  describeGrow: (newIdx, ctxPicks) => describeOneImage(newIdx, ctxPicks),  // one added image → one chunk
  openingMin: 3, missLimit: 5, growGate: 3, growCap: 7,
};
const flooredGame = makeTandemReadGame(flooredSkin);
module.exports = { flooredGame, flooredSkin, POOL, describeLLM2, describeFacets, describeOneImage, FACETS, describe, tally, densityDraw, DIFFICULTY };  // densityDraw/DIFFICULTY exported so the sim deals exactly as the engine does
