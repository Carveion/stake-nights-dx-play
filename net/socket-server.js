/**
 * Socket.IO binding for the room manager (Node only). One event name, "vn",
 * carries every protocol envelope `{ v, type, payload }` in both directions.
 * @module net/socket-server
 */
import { createHash, randomBytes } from 'node:crypto';
import { createRoomManager } from './rooms.js';
import { MAX_MESSAGE_BYTES, PROTOCOL_VERSION, REJOIN_GRACE_MS, S2C } from './protocol.js';

export const EVENT_NAME = 'vn';

/**
 * Attach the online room server to an existing http.Server.
 * @param {import('node:http').Server} httpServer
 * @param {{ graceMs?: number, thinkRange?: { min: number, max: number }, sharp?: object, log?: (s: string) => void }} [opts]
 * @returns {Promise<{ io: object, manager: object, close: () => Promise<void> }>}
 */
export async function attachOnline(httpServer, opts = {}) {
  const { Server } = await import('socket.io');
  const io = new Server(httpServer, {
    maxHttpBufferSize: MAX_MESSAGE_BYTES * 4,
    serveClient: true,
    pingInterval: 10000,
    pingTimeout: 8000,
    // Desktop (Steam) build loads the game from app://stake-nights-dx and connects here cross-origin.
    // Extra origins: SNX_ALLOWED_ORIGINS="https://a.example,https://b.example". Same-origin browsers are unaffected.
    cors: { origin: ['app://stake-nights-dx', ...String(process.env.SNX_ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean)] },
  });
  const timers = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };
  const manager = createRoomManager({
    send: (connId, type, payload) => io.to(connId).emit(EVENT_NAME, { v: PROTOCOL_VERSION, type, payload }),
    timers,
    random: () => randomBytes(6).readUIntBE(0, 6) / 2 ** 48,
    randomToken: () => randomBytes(16).toString('base64url'),
    sha256: (s) => createHash('sha256').update(s).digest('hex'),
    graceMs: opts.graceMs,
    thinkRange: opts.thinkRange,
    sharp: opts.sharp,
    log: opts.log,
  });
  // A fresh id per server process: clients that reconnect to a different
  // instance know their room is gone (rooms live in memory) and stop retrying.
  const instanceId = randomBytes(9).toString('base64url');
  io.on('connection', (socket) => {
    manager.connect(socket.id, socket.handshake.address);
    socket.emit(EVENT_NAME, { v: PROTOCOL_VERSION, type: S2C.HELLO, payload: { instanceId, protocolVersion: PROTOCOL_VERSION, graceMs: opts.graceMs === undefined ? REJOIN_GRACE_MS : opts.graceMs } });
    socket.on(EVENT_NAME, (msg) => {
      let size = 0;
      try { size = JSON.stringify(msg).length; } catch (e) { size = MAX_MESSAGE_BYTES + 1; }
      try {
        manager.handle(socket.id, msg, size);
      } catch (e) {
        // A bug in one room must never take the whole server down.
        (opts.log || console.error)('handler error: ' + (e && e.stack || e));
        socket.emit(EVENT_NAME, { v: PROTOCOL_VERSION, type: 'error', payload: { code: 'server_error', text: 'Something went wrong on the server.' } });
      }
    });
    socket.on('disconnect', () => {
      try { manager.disconnect(socket.id); } catch (e) { (opts.log || console.error)('disconnect error: ' + (e && e.stack || e)); }
    });
  });
  return {
    io,
    manager,
    instanceId,
    close: () => new Promise((resolve) => { manager.closeAll(); io.close(() => resolve()); }),
  };
}
