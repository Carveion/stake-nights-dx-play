/**
 * Online room manager (server side): lobby, host migration, authoritative
 * game, bot seats, disconnect grace and rejoin, bot takeover, replay reveal.
 * Transport-agnostic and deterministic given its injected dependencies, so it
 * is unit-testable with fake clocks and fake connections. The Socket.IO
 * binding lives in net/socket-server.js. Protocol: docs/NET_PROTOCOL.md.
 * Never imported by the offline game.
 * @module net/rooms
 */
import { applyAction, createGameWithEvents } from '../engine/engine.js';
import { MAX_PLAYERS, PHASE } from '../engine/constants.js';
import { createRng } from '../engine/rng.js';
import { createBotDriver, BOT_THINK_MS } from '../ai/driver.js';
import {
  C2S, MAX_ROOMS_PER_IP, PROTOCOL_VERSION, REJOIN_GRACE_MS, S2C, createRateLimiter, generateRoomCode,
  redactState, sanitizeAction, validateClientMessage,
} from './protocol.js';

const BOT_NAMES = ['Bot Bea', 'Bot Cy', 'Bot Dot', 'Bot Eli', 'Bot Fox'];

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Create a room manager.
 * @param {object} deps
 * @param {(connId: string, type: string, payload: object) => void} deps.send deliver a message to one connection
 * @param {{ now: () => number, setTimeout: Function, clearTimeout: Function }} deps.timers
 * @param {() => number} deps.random float in [0, 1) (crypto-backed in production)
 * @param {() => string} deps.randomToken 128-bit base64url token
 * @param {(s: string) => string} deps.sha256 hex digest
 * @param {number} [deps.graceMs] rejoin grace (default 60 s)
 * @param {{ min: number, max: number }} [deps.thinkRange] bot think time (default 400–900 ms)
 * @param {object} [deps.sharp] Sharp bot options override
 * @param {(msg: string) => void} [deps.log]
 * @returns {{ connect: Function, disconnect: Function, handle: Function, rooms: Map, stats: Function, closeAll: Function }}
 */
export function createRoomManager(deps) {
  const timers = deps.timers;
  const graceMs = deps.graceMs === undefined ? REJOIN_GRACE_MS : deps.graceMs;
  const thinkRange = deps.thinkRange || BOT_THINK_MS;
  const log = deps.log || (() => {});
  /** @type {Map<string, object>} */
  const rooms = new Map();
  /** connId → { ip, roomCode, playerId, allow } */
  const conns = new Map();

  const send = (connId, type, payload) => { if (connId) deps.send(connId, type, payload); };
  const errorTo = (connId, code, text) => send(connId, S2C.ERROR, { code, text });

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------
  function newCode() {
    for (let i = 0; i < 1000; i++) {
      const c = generateRoomCode(deps.random);
      if (!rooms.has(c)) return c;
    }
    throw new Error('no free room code');
  }

  function humans(room) { return room.seats.filter((s) => !s.bot); }
  function seatOf(room, playerId) { return room.seats.find((s) => s.playerId === playerId) || null; }
  function isBotControlled(seat) { return Boolean(seat.bot) || seat.botControlled; }

  function lobbyPayload(room) {
    return {
      code: room.code,
      hostId: room.hostId,
      phase: room.phase,
      mode: room.mode,
      seats: room.seats.map((s, i) => ({
        seat: i + 1, playerId: s.playerId, name: s.name, avatar: s.avatar, ready: s.bot ? true : s.ready,
        bot: s.bot || null, connected: s.bot ? true : Boolean(s.connId), botControlled: s.botControlled,
        graceEndsAt: s.graceEndsAt,
      })),
      canStart: canStart(room),
    };
  }

  function broadcast(room, type, payload) {
    for (const s of room.seats) if (!s.bot && s.connId) send(s.connId, type, payload);
  }
  function broadcastLobby(room) { broadcast(room, S2C.LOBBY, lobbyPayload(room)); }
  function notice(room, text) { broadcast(room, S2C.NOTICE, { text }); }

  function canStart(room) {
    return room.phase === 'lobby' && room.seats.length >= 2 && room.seats.every((s) => s.bot || (s.ready && s.connId));
  }

  function seatStatus(room, s) {
    return { playerId: s.playerId, connected: s.bot ? true : Boolean(s.connId), botControlled: isBotControlled(s), graceEndsAt: s.graceEndsAt };
  }

  function migrateHost(room) {
    const host = seatOf(room, room.hostId);
    if (host && !host.bot && host.connId) return;
    const next = room.seats.find((s) => !s.bot && s.connId && !s.botControlled);
    if (next && next.playerId !== room.hostId) {
      room.hostId = next.playerId;
      notice(room, next.name + ' is now the host.');
    }
  }

  function deleteRoomIfEmpty(room) {
    const alive = room.seats.some((s) => !s.bot && !s.botControlled && (s.connId || s.graceTimer !== null));
    if (alive) return false;
    for (const s of room.seats) if (s.graceTimer !== null) timers.clearTimeout(s.graceTimer);
    if (room.driver) room.driver.dispose();
    rooms.delete(room.code);
    log('room ' + room.code + ' closed');
    return true;
  }

  function uniqueBotName(room) {
    return BOT_NAMES.find((n) => !room.seats.some((s) => s.name === n)) || 'Bot';
  }

  function newSeat(room, fields) {
    room.nextId += 1;
    return { playerId: 'p' + room.nextId, name: fields.name, avatar: fields.avatar || 0, ready: false, bot: fields.bot || null,
      connId: fields.connId || null, token: fields.bot ? null : deps.randomToken(), graceTimer: null, graceEndsAt: null, botControlled: false };
  }

  function welcome(room, seat) {
    send(seat.connId, S2C.WELCOME, {
      code: room.code, playerId: seat.playerId, seat: room.seats.indexOf(seat) + 1, token: seat.token,
      isHost: room.hostId === seat.playerId, graceMs,
    });
  }

  // -------------------------------------------------------------------------
  // Game
  // -------------------------------------------------------------------------
  function snapshotFor(room) {
    const g = room.game;
    return {
      state: redactState(g.state), actionIndex: g.actions.length, seedCommit: g.seedCommit,
      seats: room.seats.map((s) => seatStatus(room, s)), thinking: room.driver ? room.driver.thinking() : null,
    };
  }

  function pendingBot(room, state) {
    if (state.phase === PHASE.PLAYING) {
      const p = state.players[state.current];
      const seat = seatOf(room, p.id);
      return seat && isBotControlled(seat) ? { playerId: p.id, difficulty: seat.bot || 'normal' } : null;
    }
    if (state.phase === PHASE.ROUND_END) {
      for (const p of state.players) {
        const seat = seatOf(room, p.id);
        if (!p.confirmed && seat && isBotControlled(seat)) return { playerId: p.id, difficulty: seat.bot || 'normal' };
      }
    }
    return null;
  }

  function commit(room, action, events) {
    const g = room.game;
    g.actions.push(action);
    broadcast(room, S2C.EVENTS, { actionIndex: g.actions.length, action, events, state: redactState(g.state) });
    if (g.state.phase === PHASE.GAME_OVER) {
      room.phase = 'results';
      if (room.driver) { room.driver.dispose(); room.driver = null; }
      broadcast(room, S2C.REVEAL, { config: g.config, seed: g.seed, salt: g.salt, actions: g.actions });
      broadcastLobby(room);
      return;
    }
    if (room.driver) room.driver.kick();
  }

  function startGame(room, mode) {
    const seed = Math.floor(deps.random() * 4294967296) >>> 0;
    const salt = deps.randomToken();
    const config = {
      mode,
      players: room.seats.map((s) => ({ id: s.playerId, name: s.name, avatar: s.avatar, isBot: Boolean(s.bot), difficulty: s.bot || undefined })),
    };
    const { state } = createGameWithEvents({ ...config, seed });
    room.game = { config, seed, salt, seedCommit: deps.sha256(salt + ':' + seed), state, actions: [] };
    room.phase = 'game';
    room.mode = mode;
    const botRng = createRng(Math.floor(deps.random() * 4294967296));
    const thinkRng = createRng(Math.floor(deps.random() * 4294967296));
    room.driver = createBotDriver({
      getState: () => room.game.state,
      pendingBot: (st) => pendingBot(room, st),
      act: (action) => {
        const res = applyAction(room.game.state, action);
        if (!res.ok) { log('bot action rejected in ' + room.code + ': ' + res.error); return; }
        room.game.state = res.state;
        commit(room, action, res.events);
      },
      onThinking: (event) => broadcast(room, S2C.BOT_THINKING, event),
      decisionRng: botRng,
      thinkRng,
      timers,
      thinkRange,
      sharp: deps.sharp,
    });
    broadcastLobby(room);
    for (const s of room.seats) if (!s.bot && s.connId) send(s.connId, S2C.SNAPSHOT, { ...snapshotFor(room), you: s.playerId });
    room.driver.kick();
    log('room ' + room.code + ' started ' + mode + ' with ' + room.seats.length + ' seats');
  }

  function toLobby(room, byName) {
    if (room.driver) { room.driver.dispose(); room.driver = null; }
    room.phase = 'lobby';
    room.game = null;
    // Seats whose humans left during the game (bot takeover) are removed; everyone else is un-readied.
    room.seats = room.seats.filter((s) => s.bot || !s.botControlled);
    for (const s of room.seats) s.ready = false;
    migrateHost(room);
    if (byName) notice(room, byName + ' went back to the lobby.');
    broadcastLobby(room);
  }

  // -------------------------------------------------------------------------
  // Disconnect / grace / takeover
  // -------------------------------------------------------------------------
  function removeSeat(room, seat, text) {
    room.seats = room.seats.filter((s) => s !== seat);
    if (seat.graceTimer !== null) timers.clearTimeout(seat.graceTimer);
    if (text) notice(room, text);
    if (deleteRoomIfEmpty(room)) return;
    migrateHost(room);
    broadcastLobby(room);
  }

  function takeOver(room, seat, text) {
    if (seat.graceTimer !== null) timers.clearTimeout(seat.graceTimer);
    seat.graceTimer = null;
    seat.graceEndsAt = null;
    seat.botControlled = true;
    seat.token = null;
    seat.connId = null;
    notice(room, text);
    if (deleteRoomIfEmpty(room)) return;
    migrateHost(room);
    broadcast(room, S2C.SEAT_STATUS, seatStatus(room, seat));
    broadcastLobby(room);
    if (room.driver) { room.driver.cancel(); room.driver.kick(); }
  }

  function onGraceExpired(room, seat) {
    seat.graceTimer = null;
    if (!rooms.has(room.code) || !room.seats.includes(seat)) return;
    if (room.phase === 'game') takeOver(room, seat, seat.name + "'s seat is now played by a bot.");
    else removeSeat(room, seat, seat.name + ' has left the table.');
  }

  // -------------------------------------------------------------------------
  // Message handlers
  // -------------------------------------------------------------------------
  function roomsOwnedByIp(ip) {
    let n = 0;
    for (const r of rooms.values()) if (r.creatorIp === ip) n++;
    return n;
  }

  const handlers = {
    [C2S.CREATE](c, connId, p) {
      if (c.roomCode) return errorTo(connId, 'already_in_room', 'You are already in a room.');
      if (roomsOwnedByIp(c.ip) >= MAX_ROOMS_PER_IP) return errorTo(connId, 'too_many_rooms', 'Too many rooms from this address.');
      const room = { code: newCode(), creatorIp: c.ip, phase: 'lobby', mode: null, seats: [], hostId: null, game: null, driver: null, nextId: 0 };
      const seat = newSeat(room, { name: p.name, avatar: p.avatar, connId });
      room.seats.push(seat);
      room.hostId = seat.playerId;
      rooms.set(room.code, room);
      c.roomCode = room.code;
      c.playerId = seat.playerId;
      welcome(room, seat);
      broadcastLobby(room);
      log('room ' + room.code + ' created');
    },
    [C2S.JOIN](c, connId, p) {
      if (c.roomCode) return errorTo(connId, 'already_in_room', 'You are already in a room.');
      const room = rooms.get(p.code);
      if (!room) return errorTo(connId, 'no_room', 'No room with that code.');
      if (room.phase !== 'lobby') return errorTo(connId, 'in_progress', 'Game in progress.');
      if (room.seats.length >= MAX_PLAYERS) return errorTo(connId, 'full', 'Room is full.');
      let name = p.name;
      if (room.seats.some((s) => s.name === name)) {
        for (let k = 2; k <= 9; k++) {
          const cand = (name.slice(0, 10) + ' ' + k).slice(0, 12);
          if (!room.seats.some((s) => s.name === cand)) { name = cand; break; }
        }
      }
      const seat = newSeat(room, { name, avatar: p.avatar, connId });
      room.seats.push(seat);
      c.roomCode = room.code;
      c.playerId = seat.playerId;
      welcome(room, seat);
      broadcastLobby(room);
    },
    [C2S.REJOIN](c, connId, p) {
      if (c.roomCode) return errorTo(connId, 'already_in_room', 'You are already in a room.');
      const room = rooms.get(p.code);
      if (!room) return errorTo(connId, 'room_closed', 'That room is closed.');
      const seat = room.seats.find((s) => !s.bot && s.token && safeEqual(s.token, p.token));
      if (!seat || seat.botControlled) return errorTo(connId, 'rejoin_failed', 'That seat is no longer available.');
      if (seat.connId && conns.has(seat.connId)) {
        // Same token from a new connection while the old one is alive: the new one wins.
        const old = conns.get(seat.connId);
        old.roomCode = null;
        old.playerId = null;
        send(seat.connId, S2C.ERROR, { code: 'replaced', text: 'This seat was opened in another window.' });
      }
      if (seat.graceTimer !== null) timers.clearTimeout(seat.graceTimer);
      seat.graceTimer = null;
      seat.graceEndsAt = null;
      seat.connId = connId;
      seat.token = deps.randomToken(); // single-use: a fresh token for the next reconnection
      c.roomCode = room.code;
      c.playerId = seat.playerId;
      welcome(room, seat);
      broadcastLobby(room);
      broadcast(room, S2C.SEAT_STATUS, seatStatus(room, seat));
      if (room.game) send(connId, S2C.SNAPSHOT, { ...snapshotFor(room), you: seat.playerId });
      if (room.phase === 'results') send(connId, S2C.REVEAL, { config: room.game.config, seed: room.game.seed, salt: room.game.salt, actions: room.game.actions });
      migrateHost(room);
    },
    [C2S.LEAVE](c, connId, _p, room, seat) {
      c.roomCode = null;
      c.playerId = null;
      seat.connId = null;
      if (room.phase === 'game') takeOver(room, seat, seat.name + ' has left the table.');
      else removeSeat(room, seat, seat.name + ' has left the table.');
    },
    [C2S.READY](c, connId, p, room, seat) {
      if (room.phase !== 'lobby') return errorTo(connId, 'not_lobby', 'Not in the lobby.');
      seat.ready = p.ready;
      broadcastLobby(room);
    },
    [C2S.SET_BOT](c, connId, p, room, seat) {
      if (room.phase !== 'lobby') return errorTo(connId, 'not_lobby', 'Not in the lobby.');
      if (room.hostId !== seat.playerId) return errorTo(connId, 'not_host', 'Only the host can do that.');
      const idx = p.seat - 1;
      if (idx === room.seats.length) {
        if (p.difficulty === null) return errorTo(connId, 'bad_seat', 'No bot in that seat.');
        if (room.seats.length >= MAX_PLAYERS) return errorTo(connId, 'full', 'Room is full.');
        room.seats.push(newSeat(room, { name: uniqueBotName(room), avatar: room.seats.length % 6, bot: p.difficulty }));
      } else {
        const target = room.seats[idx];
        if (!target || !target.bot) return errorTo(connId, 'bad_seat', 'That seat is not a bot seat.');
        if (p.difficulty === null) room.seats.splice(idx, 1);
        else target.bot = p.difficulty;
      }
      broadcastLobby(room);
    },
    [C2S.START](c, connId, p, room, seat) {
      if (room.phase !== 'lobby') return errorTo(connId, 'not_lobby', 'Not in the lobby.');
      if (room.hostId !== seat.playerId) return errorTo(connId, 'not_host', 'Only the host can do that.');
      if (!canStart(room)) return errorTo(connId, 'not_ready', 'Need at least 2 players and everyone ready.');
      startGame(room, p.mode);
    },
    [C2S.ACTION](c, connId, p, room, seat) {
      if (room.phase !== 'game' || !room.game) return send(connId, S2C.REJECTED, { expectedIndex: p.expectedIndex, error: 'No game in progress' });
      if (seat.botControlled) return send(connId, S2C.REJECTED, { expectedIndex: p.expectedIndex, error: 'Your seat is played by a bot' });
      if (p.expectedIndex !== room.game.actions.length) return send(connId, S2C.REJECTED, { expectedIndex: p.expectedIndex, error: 'stale' });
      const clean = sanitizeAction(p.action, seat.playerId);
      if (!clean.ok) return send(connId, S2C.REJECTED, { expectedIndex: p.expectedIndex, error: clean.error });
      const res = applyAction(room.game.state, clean.action);
      if (!res.ok) return send(connId, S2C.REJECTED, { expectedIndex: p.expectedIndex, error: res.error });
      room.game.state = res.state;
      commit(room, clean.action, res.events);
    },
    [C2S.PLAY_AGAIN](c, connId, p, room, seat) {
      if (room.phase !== 'results') return errorTo(connId, 'not_results', 'The game is not over.');
      toLobby(room, seat.name);
    },
    [C2S.REACT](c, connId, p, room, seat) {
      if (room.phase !== 'game') return;
      broadcast(room, S2C.REACT, { emoji: p.emoji, name: seat.name, playerId: seat.playerId });
    },
    [C2S.BACK_TO_LOBBY](c, connId, p, room, seat) {
      if (room.phase !== 'results') return errorTo(connId, 'not_results', 'The game is not over.');
      toLobby(room, seat.name);
    },
  };

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------
  return {
    rooms,
    /** Register a new connection. */
    connect(connId, ip = 'unknown') {
      conns.set(connId, { ip, roomCode: null, playerId: null, allow: createRateLimiter(timers.now) });
    },
    /** A connection dropped: start the seat's rejoin grace period. */
    disconnect(connId) {
      const c = conns.get(connId);
      conns.delete(connId);
      if (!c || !c.roomCode) return;
      const room = rooms.get(c.roomCode);
      if (!room) return;
      const seat = seatOf(room, c.playerId);
      if (!seat || seat.connId !== connId) return;
      seat.connId = null;
      seat.graceEndsAt = timers.now() + graceMs;
      seat.graceTimer = timers.setTimeout(() => onGraceExpired(room, seat), graceMs);
      broadcast(room, S2C.SEAT_STATUS, seatStatus(room, seat));
      broadcastLobby(room);
      if (room.hostId === seat.playerId && room.phase === 'lobby') migrateHost(room);
      deleteRoomIfEmpty(room);
    },
    /**
     * Handle one raw client message `{ v, type, payload }`.
     * @param {string} connId
     * @param {unknown} msg
     * @param {number} [byteLength]
     */
    handle(connId, msg, byteLength = 0) {
      const c = conns.get(connId);
      if (!c) return;
      if (!c.allow()) return errorTo(connId, 'rate_limited', 'Slow down.');
      const v = validateClientMessage(msg, byteLength);
      if (!v.ok) return errorTo(connId, 'bad_message', v.error);
      const h = handlers[v.type];
      if ([C2S.CREATE, C2S.JOIN, C2S.REJOIN].includes(v.type)) return h(c, connId, v.payload);
      const room = c.roomCode ? rooms.get(c.roomCode) : null;
      const seat = room ? seatOf(room, c.playerId) : null;
      if (!room || !seat || seat.connId !== connId) return errorTo(connId, 'not_in_room', 'Join a room first.');
      return h(c, connId, v.payload, room, seat);
    },
    /** @returns {{ rooms: number, connections: number }} */
    stats() { return { rooms: rooms.size, connections: conns.size }; },
    /** Stop all timers (server shutdown / tests). */
    closeAll() {
      for (const room of rooms.values()) {
        for (const s of room.seats) if (s.graceTimer !== null) timers.clearTimeout(s.graceTimer);
        if (room.driver) room.driver.dispose();
      }
      rooms.clear();
    },
    protocolVersion: PROTOCOL_VERSION,
  };
}
