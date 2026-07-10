/* tandem-read-game — the engine for the two-player "read each other from described picks" game.
   A skin supplies its pool, deal, describe layer, facet labels, and tunables; the engine supplies the
   state machine + handlers (pick / commit / reading / respond / accept / reroll / close / rematch) and the
   game-end reveal. Plugged into the `tandem` Socket.IO library (rooms/sockets/reconnect/state-sync).

   🔴 REFRAMED 5 July 2026 — the reading-BRAINSTORM (spec §1–§10). Floored is no longer a win/lose duel.
   It is a scoreless reading-brainstorm: you read each other through the describe-only pile, you TALK about
   what you see (respond), and if a read of you lands so well you concede it you ACCEPT — you're *floored*:
   a MARKED, NON-TERMINAL moment with NO score. The game never ends on a floored; it ends only when either
   player soft-CLOSEs. REMOVED vs the old duel: first-accept-ends, five-miss-end, reject-with-a-required-clue,
   the miss-streak, and the auto-grow. The tandem transport, pick-privacy, the describe-only SDC split, and
   the end-reveal are unchanged. (Pre-brainstorm duel preserved at tag floored-duel-pre-brainstorm.)

   THE SKIN INTERFACE (S):
     S.tally(picks) -> [[tag,count],…]
     S.dealFor(p, opts)                  — deal a hand over the skin's pool (sets p.priv.hand, p.pub.roundOpen)
     S.densityOf(room) -> density        — deal density for the room's difficulty
     S.clampDiff(n) -> n                 — clamp a requested difficulty
     S.defaultDifficulty                 — default difficulty for a new room
     S.describeOpening(picks) -> Promise<[{label,text}]>  — the opening read (chunks)
     S.openingMin   (default 3)          — min picks to start
     (S.describeDeterministic / S.openingStandInLabel / S.missLimit / S.growGate / S.growCap / S.describeGrow are no
      longer used — the brainstorm has no deterministic stand-in and no grow: the read is the model's, or an error.)
*/

function makeTandemReadGame(S) {
  const OPENING_MIN  = S.openingMin ?? 3;

  // GAME-END reveal: once the session is closed the read-blind mechanic is complete, so both players' actual
  // picks are revealed as the payoff. Pick-privacy binds DURING PLAY only — never call before the game ends.
  const revealBothPiles = ctx => ctx.players.forEach(p => { p.pub.revealPicks = p.priv.picks.slice(); });
  const oppPicks = ctx => { const o = ctx.opponent; return o ? o.priv.picks : []; };

  return {
    maxPlayers: 2,
    // log[] = the chronological back-and-forth (shared): pile-sets, reads offered, responses, floored moments.
    // Only describe-only text + the human reads/responses that already cross between players — never picks.
    onCreateRoom: () => ({ phase: 'lobby', endReason: '', winnerName: '', log: [], difficulty: S.defaultDifficulty, seen: [] }),
    onPlayerInit: (identity, opts) => ({
      // pileDescription/pileChunks = the describe-only read of YOUR pile — PUBLIC, because the OPPONENT reads it
      // (that IS the mechanic). Your raw picks/hand/tally stay PRIVATE (pick-privacy): during play the images
      // never cross — only the described qualities do. At GAME END both piles are revealed via pub.revealPicks.
      // flooredCount = how many times a read of ME landed (I conceded) — a felt tally, no score, never a loss.
      pub: { name: identity.name, round: 0, roundOpen: false, reading: '', pending: '', pileDescription: '', pileChunks: [], flooredCount: 0, pileReading: false, pileError: false, revealPicks: null },
      priv: { picks: [], hand: [], pileTally: [], wantDiff: opts && opts.difficulty },
    }),
    onBothJoined: (ctx) => { ctx.room.phase = 'duel'; ctx.room.difficulty = S.clampDiff((ctx.players[0] && ctx.players[0].priv.wantDiff) || ctx.room.difficulty); ctx.room.seen = ctx.room.seen || []; ctx.players.forEach(p => { const o = ctx.players.find(x => x !== p); S.dealFor(p, { exclude: o ? o.priv.picks : [], seen: ctx.room.seen, density: S.densityOf(ctx.room) }); }); },
    handlers: {
      // pick / commit — set your pile ONCE (free picks, whatever pulls). No grow: rejecting/responding never re-picks.
      pick: (ctx, m) => { const p = ctx.me; if (ctx.room.phase !== 'duel' || !p.pub.roundOpen) return; const i = (m && m.i) | 0; if (!p.priv.hand.includes(i)) return; const s = new Set(p.priv.picks); s.has(i) ? s.delete(i) : s.add(i); p.priv.picks = [...s]; },
      commit: (ctx) => {
        const p = ctx.me; if (ctx.room.phase !== 'duel' || !p.pub.roundOpen) return;
        if (p.pub.round === 0 && p.priv.picks.length < OPENING_MIN) return ctx.err('Pick at least three to start.');
        p.pub.round += 1; p.pub.roundOpen = false; p.priv.hand = [];
        const total = p.priv.picks.length;
        p.priv.pileTally = S.tally(p.priv.picks);
        ctx.room.log.push({ k: 'set', who: p.name, round: p.pub.round, count: total });
        const myRound = p.pub.round;                                     // stamp: drop a result from a SUPERSEDED round
        // The pile → opening facets, a synthesis of the whole pile. NO deterministic stand-in: while the model
        // reads we show only a "reading…" state, and if the model can't be reached we show an ERROR — never
        // robotic template text (Prayas, 6 Jul). SDC split: code tallies, model re-voices, human reads.
        const opening = p.priv.picks.slice();
        p.pub.pileReading = true;
        p.pub.pileError = false;
        p.pub.pileChunks = [];
        p.pub.pileDescription = '';
        ctx.glog({ t: 'describe', who: p.name, round: p.pub.round, opening: opening.slice(), total });
        // ANTI-DRIFT (8 Jul, Prayas): feed this game's generation history so the read does NOT repeat the
        // other player's scene (twins), and on a re-commit EVOLVES this player's own prior scene (continuity).
        // RAM-only, per-room, no logging; the scenes carry no picks, so this leaks nothing.
        const hist = ctx.room.readHistory || (ctx.room.readHistory = []);
        const avoid = hist.filter(e => e.who !== p.name).map(e => e.text);
        const mine = [...hist].reverse().find(e => e.who === p.name);
        const failRead = () => { if (p.pub.round !== myRound) return; p.pub.pileReading = false; p.pub.pileError = true; ctx.broadcast(); };
        S.describeOpening(opening, { avoid, evolve: mine ? mine.text : '' }).then(chunks => {
          if (p.pub.round !== myRound) return;                          // stale — player committed again
          if (!chunks || !chunks.length) return failRead();             // no connection / model failed → error, no stand-in
          p.pub.pileReading = false;
          p.pub.pileError = false;
          p.pub.pileChunks = chunks;
          p.pub.pileDescription = chunks.map(c => c.text).join('\n');
          hist.push({ who: p.name, text: chunks.map(c => c.text).join(' / ') });   // record this scene for anti-drift
          ctx.glog({ t: 'describe-facets', who: p.name, round: p.pub.round, chunks }); ctx.broadcast();
        }).catch(failRead);
      },
      // reading — offer a read of the OTHER player (an offering, not a scored guess). One pending per direction.
      reading: (ctx, m) => { const o = ctx.opponent; if (ctx.room.phase !== 'duel' || !o) return; if (o.pub.round < 1) return ctx.err(`${o.name} hasn't set their pile yet.`); if (o.pub.pending) return ctx.err(`Wait for ${o.name} to respond to your last read.`); const t = String((m && m.text) || '').trim().slice(0, 280); if (t.length < 4) return ctx.err('Write your read first.'); o.pub.pending = t; ctx.room.log.push({ k: 'read', from: ctx.me.name, to: o.name, text: t }); },
      // respond — the read-person TALKS BACK: what lands, what's off, warmer/colder, in their own words. This is
      // the collaborative guidance (the successor to the old reject-clue), and it clears the pending so the reader
      // can refine. NO miss, NO grow, NO game-end — it is just a message back. Free text; any real content is fine.
      respond: (ctx, m) => {
        const p = ctx.me; if (ctx.room.phase !== 'duel' || !p.pub.pending) return;
        const t = String((m && (m.text || m.clue || m.reason)) || '').trim().slice(0, 280);
        if (t.length < 1) return ctx.err('Say something back.');
        ctx.room.log.push({ k: 'respond', from: p.name, to: ctx.opponent ? ctx.opponent.name : '', text: t });
        p.pub.pending = '';
      },
      // accept — the read of ME landed so well I concede it: I'm FLOORED. A marked, NON-TERMINAL moment, NO score.
      // The game does NOT end; I keep playing. The read that floored me is kept in the shared log as the gift.
      accept: (ctx) => {
        const p = ctx.me; if (ctx.room.phase !== 'duel' || !p.pub.pending) return;
        const text = p.pub.pending; p.pub.pending = '';
        p.pub.flooredCount = (p.pub.flooredCount || 0) + 1;
        ctx.room.log.push({ k: 'floored', who: p.name, by: ctx.opponent ? ctx.opponent.name : '', text });
      },
      // close — SOFT CLOSE: either player ends the session when it feels done. Reveals both piles + reads.
      close: (ctx) => { if (ctx.room.phase !== 'duel') return; revealBothPiles(ctx); ctx.end('closed', { winnerName: '' }); },
      // reroll MY current hand before I commit — keeps any tiles I've already picked.
      reroll: (ctx) => { const p = ctx.me; if (ctx.room.phase !== 'duel' || !p.pub.roundOpen) return; S.dealFor(p, { exclude: oppPicks(ctx), seen: ctx.room.seen, keep: true, density: S.densityOf(ctx.room) }); },
      rematch: (ctx) => { ctx.players.forEach(p => { Object.assign(p.pub, { round: 0, roundOpen: false, reading: '', pending: '', pileDescription: '', pileChunks: [], flooredCount: 0, pileReading: false, pileError: false, revealPicks: null }); p.priv.picks = []; p.priv.hand = []; p.priv.pileTally = []; }); ctx.room.endReason = ''; ctx.room.winnerName = ''; ctx.room.log = []; ctx.room.seen = ctx.room.seen || []; if (ctx.players.length === 2) { ctx.room.phase = 'duel'; ctx.players.forEach(p => { const o = ctx.players.find(x => x !== p); S.dealFor(p, { exclude: o ? o.priv.picks : [], seen: ctx.room.seen, density: S.densityOf(ctx.room) }); }); } else ctx.room.phase = 'lobby'; },
    },
  };
}

module.exports = { makeTandemReadGame };
