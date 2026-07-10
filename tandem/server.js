/* ⚠ VENDORED COPY — canonical: tools-dev/tandem/. Edit there and re-run sync.sh. Do NOT edit this copy. */
/* tandem — v0.1 — internal real-time library for Koher's TANDEM games (Floored, Sounding, limn…).
   ★ CANONICAL HOME: tools-dev/tandem/ (shared infra, un-numbered). Games VENDOR a copy via ./sync.sh
     — edit it HERE, then re-sync each game. Do not edit a game's vendored copy.

   Built on Socket.IO (mature transport + reconnection). Encapsulates the pattern every tandem game needs:
     • code-based rooms (4-letter), ≤N players
     • per-player PUBLIC state (synced to the room) + PRIVATE state (owner-only — pick-privacy)
     • identity-based reconnect: a flake/reload reattaches to the same seat and FULL-STATE resyncs
     • grace window before a room is reaped
   A game plugs in via a small config (onCreateRoom / onPlayerInit / onBothJoined / handlers).
   The library owns the transport + rooms + state-sync; the game owns the rules.

   USAGE
     const { attachTandem } = require('./tandem/server');
     attachTandem(httpServer, {
       auth(token) { return { id, name } | null },     // validate; id must be STABLE per person (reconnect key)
       maxPlayers: 2, graceMs: 120000,
       onCreateRoom() { return {...shared} },
       onPlayerInit(identity, opts) { return { pub:{...}, priv:{...} } },
       onBothJoined(ctx) { ... },                       // bootstrap when room fills
       handlers: { type: (ctx, payload) => void|Promise },
     });
   Each connected client receives, on every change:  { code, shared, players:[{id,name,present,pub}], you:{pub,priv} }
   ctx (in handlers): { room(=shared), me, opponent, players, broadcast(), end(reason,extra), err(msg) }
   Requires the consuming game to have `socket.io` in its dependencies. */
const { Server } = require('socket.io');
const crypto = require('crypto');

function attachTandem(httpServer, cfg) {
  const maxPlayers = cfg.maxPlayers || 2;
  const graceMs = cfg.graceMs == null ? 120000 : cfg.graceMs;
  const io = new Server(httpServer, {
    connectionStateRecovery: { maxDisconnectionDuration: graceMs },   // socket.io's own session recovery
    cors: { origin: true, credentials: true }, maxHttpBufferSize: 1e6,
  });
  const rooms = new Map();         // code -> { code, shared, players:Map<id,player>, reapTimer }
  const playerRoom = new Map();    // identity.id -> code (so a reconnect finds its seat)
  // Optional grounding log seam: a game passes cfg.log(event) ONLY in an explicit grounding mode.
  // Default (product) = no log function = NO LOGGING (the binding rule). Never log by default.
  const glog = typeof cfg.log === 'function' ? cfg.log : null;
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const newCode = () => { let c; do { c = Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join(''); } while (rooms.has(c)); return c; };

  const view = (room, p) => ({
    code: room.code, shared: room.shared,
    players: [...room.players.values()].map(x => ({ id: x.id, name: x.name, present: x.present, pub: x.pub })),
    you: p ? { pub: p.pub, priv: p.priv } : null,
  });
  function broadcast(room) {
    for (const p of room.players.values()) for (const sid of p.sockets) io.to(sid).emit('state', view(room, p));
  }
  function ctxFor(room, me, socket) {
    const others = [...room.players.values()].filter(p => p.id !== me.id);
    return {
      room: room.shared, me, players: [...room.players.values()], opponent: others[0] || null,
      broadcast: () => broadcast(room),
      end: (reason, extra) => { room.shared.phase = 'done'; room.shared.endReason = reason; if (extra) Object.assign(room.shared, extra); },
      err: (msg) => socket && socket.emit('err', msg),
      // grounding-only seam: a handler can log a server-generated event (e.g. the describe text). No-op in product.
      glog: glog ? (ev) => glog({ ts: Date.now(), t: 'game', code: room.code, ...ev }) : () => {},
    };
  }
  function addPlayer(room, socket, opts) {
    const { pub, priv } = cfg.onPlayerInit(socket.identity, opts || {});
    pub.name = pub.name || socket.identity.name;
    const p = { id: socket.identity.id, name: pub.name, pub, priv, present: true, sockets: new Set([socket.id]) };
    room.players.set(p.id, p); playerRoom.set(p.id, room.code); socket.room = room.code;
    return p;
  }
  function reapLater(room) {
    clearTimeout(room.reapTimer);
    room.reapTimer = setTimeout(() => {
      if ([...room.players.values()].every(p => !p.present)) { for (const p of room.players.values()) playerRoom.delete(p.id); rooms.delete(room.code); }
    }, graceMs);
  }

  io.on('connection', socket => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    const identity = cfg.auth ? cfg.auth(token) : { id: socket.id, name: 'Player' };
    if (!identity) { socket.emit('err', 'auth'); return socket.disconnect(true); }
    socket.identity = identity;

    // auto-reattach: if this person already holds a seat, rejoin it and full-state resync (covers flake + reload)
    const code = playerRoom.get(identity.id);
    if (code && rooms.has(code)) {
      const room = rooms.get(code), p = room.players.get(identity.id);
      if (p) { clearTimeout(room.reapTimer); p.sockets.add(socket.id); p.present = true; socket.room = code; socket.emit('joined', { code }); broadcast(room); }
    }

    socket.on('create', (opts, cb) => {
      const c = newCode(); const room = { code: c, shared: cfg.onCreateRoom(), players: new Map(), reapTimer: null };
      rooms.set(c, room); addPlayer(room, socket, opts);
      if (glog) glog({ ts: Date.now(), t: 'create', code: c, id: identity.id, name: identity.name });
      socket.emit('joined', { code: c }); if (cb) cb({ code: c }); broadcast(room);
    });
    socket.on('join', (rawCode, opts, cb) => {
      const c = String(rawCode || '').toUpperCase().trim(); const room = rooms.get(c);
      if (!room) { socket.emit('err', 'No game with that code.'); return cb && cb({ error: 'nocode' }); }
      if (room.players.has(identity.id)) {       // reattach (same person)
        const p = room.players.get(identity.id); clearTimeout(room.reapTimer); p.sockets.add(socket.id); p.present = true; socket.room = c;
        socket.emit('joined', { code: c }); broadcast(room); return cb && cb({ code: c });
      }
      if (room.players.size >= maxPlayers) { socket.emit('err', 'That game is full.'); return cb && cb({ error: 'full' }); }
      addPlayer(room, socket, opts);
      if (glog) glog({ ts: Date.now(), t: 'join', code: c, id: identity.id, name: identity.name });
      socket.emit('joined', { code: c }); if (cb) cb({ code: c });
      if (room.players.size === maxPlayers && cfg.onBothJoined) cfg.onBothJoined(ctxFor(room, room.players.get(identity.id), socket));
      broadcast(room);
    });
    socket.on('msg', async (m) => {
      const room = socket.room && rooms.get(socket.room); if (!room || !m) return;
      const me = room.players.get(identity.id); if (!me) return;
      const h = cfg.handlers[m.type]; if (!h) return;
      if (glog) glog({ ts: Date.now(), t: 'action', code: room.code, id: identity.id, name: me.name, type: m.type, payload: m.payload, phase: room.shared.phase });
      try { await h(ctxFor(room, me, socket), m.payload); } catch (e) { /* per-room error, don't crash */ }
      broadcast(room);
    });
    socket.on('disconnect', () => {
      const room = socket.room && rooms.get(socket.room); if (!room) return;
      const p = room.players.get(identity.id); if (p) { p.sockets.delete(socket.id); if (p.sockets.size === 0) p.present = false; }
      if (glog) glog({ ts: Date.now(), t: 'leave', code: room.code, id: identity.id, name: identity.name });
      if ([...room.players.values()].every(x => !x.present)) reapLater(room); else broadcast(room);
    });
  });

  return { io, rooms };
}
module.exports = { attachTandem };
