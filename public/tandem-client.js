/* ⚠ VENDORED COPY — canonical: tools-dev/tandem/. Edit there and re-run sync.sh. Do NOT edit this copy. */
/* tandem — browser client (v0.1). Thin wrapper over socket.io-client.
   ★ CANONICAL HOME: tools-dev/tandem/client.js. Vendored into each game's public/ as tandem-client.js
     via ../tandem/sync.sh — edit HERE, then re-sync. Do not edit a game's vendored copy.
   Reconnection is Socket.IO's (auto); on reconnect the server reattaches the seat and full-state resyncs.
   Requires socket.io-client to be loaded first (the game serves it at /socket.io/socket.io.js).
   window.Tandem.connect({ token, onState, onErr, onJoined }) -> { socket, create, join, send } */
window.Tandem = {
  connect(opts) {
    const socket = io({ auth: { token: opts.token }, transports: ['websocket', 'polling'], reconnection: true, reconnectionDelayMax: 4000 });
    socket.on('state', s => opts.onState && opts.onState(s));
    socket.on('err', e => opts.onErr && opts.onErr(e));
    socket.on('joined', j => opts.onJoined && opts.onJoined(j));
    socket.on('connect_error', () => opts.onErr && opts.onErr('connect'));
    return {
      socket,
      create: (o, cb) => socket.emit('create', o || {}, cb),
      join: (code, o, cb) => socket.emit('join', code, o || {}, cb),
      send: (type, payload) => socket.emit('msg', { type, payload }),
    };
  }
};
