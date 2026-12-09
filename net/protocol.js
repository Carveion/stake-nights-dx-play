/**
 * Online room protocol: shared constants, message validation, and state
 * redaction. Pure (no sockets, no DOM). See docs/NET_PROTOCOL.md.
 *
 * This module is NOT imported by the offline game (ui/, index.html bundle).
 * The M3 room server (net/rooms.js, server-side) and the online client
 * (net/client.js) will both import it.
 * @module net/protocol
 */
import { ACTION, MAX_NAME_LENGTH, MAX_PLAYERS, MODES, POWER } from '../engine/constants.js';

export const PROTOCOL_VERSION = 1;
export const REJOIN_GRACE_MS = 60000;
export const MAX_MESSAGE_BYTES = 1024;
export const MAX_ROOMS_PER_IP = 5;
export const RATE_LIMIT = Object.freeze({ messages: 20, perMs: 1000 });
/** Room codes: 4 characters from an unambiguous alphabet (no 0/O, 1/I/L). */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 4;

/** Client → server message types. */
export const C2S = Object.freeze({
  CREATE: 'room:create',
  JOIN: 'room:join',
  REJOIN: 'room:rejoin',
  LEAVE: 'room:leave',
  READY: 'lobby:ready',
  SET_BOT: 'lobby:setBot',
  START: 'lobby:start',
  ACTION: 'game:action',
  PLAY_AGAIN: 'game:playAgain',
  BACK_TO_LOBBY: 'game:backToLobby',
  REACT: 'game:react',
});

/** Server → client message types. */
export const S2C = Object.freeze({
  HELLO: 'server:hello',
  WELCOME: 'room:welcome',
  LOBBY: 'room:lobby',
  NOTICE: 'room:notice',
  SNAPSHOT: 'game:snapshot',
  EVENTS: 'game:events',
  REJECTED: 'game:rejected',
  SEAT_STATUS: 'seat:status',
  BOT_THINKING: 'game:botThinking',
  REVEAL: 'game:reveal',
  ERROR: 'error',
  REACT: 'game:react',
});

const ACTION_TYPES = new Set(Object.values(ACTION));
const POWER_IDS = new Set([POWER.DICE_HEIST, POWER.DIRECTOR, POWER.SHIFT_BET]);
const MODE_IDS = new Set(Object.values(MODES));
const DIFFICULTIES = new Set(['easy', 'normal', 'sharp']);

/**
 * Normalize a room code typed by a player ("ab c3" → "ABC3"), or null if invalid.
 * @param {unknown} code
 * @returns {string|null}
 */
export function normalizeRoomCode(code) {
  if (typeof code !== 'string') return null;
  const c = code.toUpperCase().replace(/[\s-]/g, '');
  if (c.length !== ROOM_CODE_LENGTH) return null;
  for (const ch of c) if (!ROOM_CODE_ALPHABET.includes(ch)) return null;
  return c;
}

/**
 * Generate a room code from a random source.
 * @param {() => number} random returns [0, 1) (server: crypto-backed)
 * @returns {string}
 */
export function generateRoomCode(random) {
  let s = '';
  for (let i = 0; i < ROOM_CODE_LENGTH; i++) s += ROOM_CODE_ALPHABET[Math.floor(random() * ROOM_CODE_ALPHABET.length)];
  return s;
}

/**
 * Clean a display name: trim, collapse whitespace, strip control characters.
 * @param {unknown} name
 * @returns {string|null} null if empty or longer than 12 characters after cleaning
 */
export function sanitizeName(name) {
  if (typeof name !== 'string') return null;
  const n = name.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (n.length === 0 || [...n].length > MAX_NAME_LENGTH) return null;
  return isBlockedName(n) ? 'Player' : n;
}

/**
 * Basic profanity screen for public room names (Steam / rating requirement for user-generated text).
 * Folds case, common leetspeak and separators, then looks for blocked stems. Deliberately small:
 * it stops the obvious cases without rejecting ordinary names.
 */
const BLOCKED_STEMS = ['fuck', 'shit', 'cunt', 'bitch', 'nigg', 'faggot', 'retard', 'whore', 'slut', 'rapist', 'nazi', 'hitler', 'pussy', 'penis', 'vagina', 'porn', 'twat', 'wank', 'kike', 'chink'];
export function isBlockedName(name) {
  const folded = String(name).toLowerCase()
    .replace(/[@4]/g, 'a').replace(/[3]/g, 'e').replace(/[1!|]/g, 'i').replace(/[0]/g, 'o').replace(/[5$]/g, 's').replace(/[7]/g, 't')
    .replace(/[^a-z]/g, '');
  return BLOCKED_STEMS.some((w) => folded.includes(w));
}

function isObj(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const fail = (error) => ({ ok: false, error });

/**
 * Validate an engine action coming from a client, and bind it to the sender.
 * The client's own `playerId` is ignored: the server always uses the seat
 * bound to the socket. Extra fields are dropped.
 * @param {unknown} action
 * @param {string} senderId player id bound to the connection
 * @returns {{ ok: true, action: object } | { ok: false, error: string }}
 */
export function sanitizeAction(action, senderId) {
  if (!isObj(action) || typeof action.type !== 'string' || !ACTION_TYPES.has(action.type)) return fail('bad action type');
  const out = { type: action.type, playerId: senderId };
  switch (action.type) {
    case ACTION.SET_GOLDEN:
    case ACTION.PLACE:
      if (!isInt(action.value, 1, 6)) return fail('value must be an integer 1 to 6');
      out.value = action.value;
      break;
    case ACTION.POWER:
      if (!POWER_IDS.has(action.power)) return fail('unknown power');
      out.power = action.power;
      if (action.power === POWER.DICE_HEIST) {
        if (typeof action.targetId !== 'string' || action.targetId.length > 64) return fail('diceHeist needs a targetId');
        out.targetId = action.targetId;
      } else if (action.power === POWER.SHIFT_BET) {
        if (!isInt(action.fromCasinoId, 1, 6) || !isInt(action.toCasinoId, 1, 6)) return fail('shiftBet needs fromCasinoId and toCasinoId 1 to 6');
        if (action.fromCasinoId === action.toCasinoId) return fail('shiftBet casinos must differ');
        out.fromCasinoId = action.fromCasinoId; out.toCasinoId = action.toCasinoId;
      }
      break;
    case ACTION.BUY_CASINO:
      if (!isInt(action.casinoId, 1, 6)) return fail('casinoId must be an integer 1 to 6');
      out.casinoId = action.casinoId;
      break;
    default:
      break;
  }
  return { ok: true, action: out };
}

/**
 * Validate any client → server message envelope `{ v, type, payload }`.
 * Checks protocol version, size, type whitelist, and per-type payload shape.
 * Game-rule legality is NOT checked here: the engine's applyAction does that.
 * @param {unknown} msg parsed JSON
 * @param {number} [byteLength] raw size if known
 * @returns {{ ok: true, type: string, payload: object } | { ok: false, error: string }}
 */
export function validateClientMessage(msg, byteLength = 0) {
  if (byteLength > MAX_MESSAGE_BYTES) return fail('message too large');
  if (!isObj(msg)) return fail('message must be an object');
  if (msg.v !== PROTOCOL_VERSION) return fail('unsupported protocol version');
  const p = msg.payload === undefined ? {} : msg.payload;
  if (!isObj(p)) return fail('payload must be an object');
  switch (msg.type) {
    case C2S.CREATE:
    case C2S.JOIN: {
      const name = sanitizeName(p.name);
      if (!name) return fail('name must be 1 to 12 characters');
      const avatar = p.avatar === undefined ? 0 : p.avatar;
      if (!isInt(avatar, 0, 5)) return fail('avatar must be 0 to 5');
      const out = { name, avatar };
      if (msg.type === C2S.JOIN) {
        const code = normalizeRoomCode(p.code);
        if (!code) return fail('bad room code');
        out.code = code;
      }
      return { ok: true, type: msg.type, payload: out };
    }
    case C2S.REJOIN: {
      const code = normalizeRoomCode(p.code);
      if (!code) return fail('bad room code');
      if (typeof p.token !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(p.token)) return fail('bad rejoin token');
      return { ok: true, type: msg.type, payload: { code, token: p.token } };
    }
    case C2S.READY:
      if (typeof p.ready !== 'boolean') return fail('ready must be true or false');
      return { ok: true, type: msg.type, payload: { ready: p.ready } };
    case C2S.SET_BOT: {
      if (!isInt(p.seat, 1, MAX_PLAYERS)) return fail('seat must be 1 to 5');
      if (p.difficulty !== null && !DIFFICULTIES.has(p.difficulty)) return fail('difficulty must be easy, normal, sharp or null');
      return { ok: true, type: msg.type, payload: { seat: p.seat, difficulty: p.difficulty } };
    }
    case C2S.START:
      if (!MODE_IDS.has(p.mode)) return fail('mode must be classic or highStakes');
      return { ok: true, type: msg.type, payload: { mode: p.mode } };
    case C2S.ACTION: {
      if (!isInt(p.expectedIndex, 0, 1e6)) return fail('expectedIndex must be a non-negative integer');
      if (!isObj(p.action)) return fail('action must be an object');
      return { ok: true, type: msg.type, payload: { expectedIndex: p.expectedIndex, action: p.action } };
    }
    case C2S.REACT: {
      const emoji = typeof p.emoji === 'string' ? p.emoji : '';
      if (!['🔥', '💰', '😂', '😱', '👏', '💎'].includes(emoji)) return fail('unknown reaction');
      return { ok: true, type: msg.type, payload: { emoji } };
    }
    case C2S.LEAVE:
    case C2S.PLAY_AGAIN:
    case C2S.BACK_TO_LOBBY:
      return { ok: true, type: msg.type, payload: {} };
    default:
      return fail('unknown message type');
  }
}

/**
 * Remove hidden information before a state leaves the server: the RNG state
 * (would reveal every future die and card) and the event deck contents/order
 * (masked as "hidden" entries so only its size is public). The seed is
 * withheld until the game is over.
 * @param {object} state engine state
 * @returns {object} a client-safe copy
 */
export function redactState(state) {
  const { rng, eventDeck, config, ...rest } = state;
  const over = state.phase === 'gameOver';
  return {
    ...JSON.parse(JSON.stringify(rest)),
    config: { mode: config.mode, enableShiftBet: config.enableShiftBet, seed: over ? config.seed : null },
    // Same length as the real deck (the UI shows "N left"), but every entry is masked.
    eventDeck: eventDeck.map(() => 'hidden'),
    eventDeckCount: eventDeck.length,
    redacted: true,
  };
}

/**
 * A token bucket rate limiter (per connection).
 * @param {() => number} clock ms
 * @returns {() => boolean} call per message; false = over the limit
 */
export function createRateLimiter(clock, limit = RATE_LIMIT) {
  let tokens = limit.messages;
  let last = clock();
  return function allow() {
    const t = clock();
    tokens = Math.min(limit.messages, tokens + ((t - last) * limit.messages) / limit.perMs);
    last = t;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}
