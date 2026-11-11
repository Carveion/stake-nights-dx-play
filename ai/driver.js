/**
 * Bot driver: owns bot pacing for both the offline store and the online room
 * server. When a bot must act it picks a think time of 400–900 ms, announces
 * it (a `botThinking` event: playerId, seat, difficulty, durationMs), and acts
 * only after the delay. Sharp's Monte Carlo search runs in small slices
 * during that pause, so nothing blocks.
 * @module ai/driver
 */
import { chooseBotAction, createSharpSearch } from './index.js';

/** Bot think time range (ms), the same for every difficulty, offline and online. */
export const BOT_THINK_MS = Object.freeze({ min: 400, max: 900 });

/**
 * Draw a think time in [min, max] ms.
 * @param {() => number} rng
 * @param {{ min: number, max: number }} [range]
 * @returns {number}
 */
export function randomThinkMs(rng, range = BOT_THINK_MS) {
  return range.min + Math.floor(rng() * (range.max - range.min + 1));
}

/** Think-time multipliers for the game speed setting (offline only; server bots always use 1×). */
export const SPEED_SCALE = Object.freeze({ normal: 1, fast: 0.5, instant: 0 });

/**
 * Multiplier for a speed setting; unknown values count as Normal.
 * @param {string} speed 'normal' | 'fast' | 'instant'
 * @returns {number}
 */
export function speedScale(speed) {
  return Object.prototype.hasOwnProperty.call(SPEED_SCALE, speed) ? SPEED_SCALE[speed] : 1;
}

/** Default timers: real clock. */
export function realTimers() {
  const now = typeof performance !== 'undefined' && performance.now ? () => performance.now() : () => Date.now();
  return {
    now,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  };
}

/**
 * Create a bot driver.
 * @param {object} o
 * @param {() => object} o.getState current engine state
 * @param {(state: object) => ({ playerId: string, difficulty: string } | null)} o.pendingBot bot that must act now
 * @param {(action: object) => void} o.act apply the bot's action (dispatch)
 * @param {(event: object) => void} o.onThinking called with the botThinking event when a delay starts
 * @param {() => number} o.decisionRng bot decision RNG (separate from the game RNG)
 * @param {() => number} o.thinkRng RNG for think times
 * @param {{ now: () => number, setTimeout: Function, clearTimeout: Function }} [o.timers]
 * @param {{ min: number, max: number }} [o.thinkRange]
 * @param {() => number} [o.getThinkScale] read at the start of every think: 1 = 400–900 ms, 0.5 = 200–450 ms,
 *   0 = instant (no delay and no botThinking event). Default 1.
 * @param {number} [o.sliceMs] Sharp work per tick (default 8 ms)
 * @param {object} [o.sharp] Sharp options override
 * @returns {{ kick: () => void, cancel: () => void, pause: () => void, resume: () => void, skip: () => void, thinking: () => object|null, dispose: () => void }}
 */
export function createBotDriver(o) {
  const timers = o.timers || realTimers();
  const range = o.thinkRange || BOT_THINK_MS;
  const sliceMs = o.sliceMs || 8;
  let job = null;
  let paused = false;
  let disposed = false;

  function cancel() {
    if (job && job.timer !== null) timers.clearTimeout(job.timer);
    job = null;
  }

  function schedule(ms) {
    if (!job || paused || disposed) return;
    job.timer = timers.setTimeout(tick, Math.max(0, ms));
  }

  function tick() {
    if (!job) return;
    job.timer = null;
    if (paused || disposed) return;
    const state = o.getState();
    if (state !== job.state) { cancel(); kick(); return; }
    if (job.search && !job.search.done()) {
      job.search.step(sliceMs);
      if (!job.search.done()) { schedule(0); return; }
    }
    const remaining = job.durationMs - (timers.now() - job.startedAt) - job.skippedMs;
    if (remaining > 0) { schedule(remaining); return; }
    const action = job.search
      ? job.search.result()
      : chooseBotAction(state, job.playerId, { difficulty: job.difficulty, rng: o.decisionRng, sharp: o.sharp });
    job = null;
    if (action) o.act(action);
  }

  function kick() {
    if (paused || disposed) return;
    const state = o.getState();
    if (job && job.state === state) return;
    const bot = o.pendingBot(state);
    // Round summary: other players confirming doesn't change what the bot will do
    // (confirm), so keep its current think timer instead of restarting the shake.
    if (bot && job && job.playerId === bot.playerId && state.phase === 'roundEnd' && job.state.phase === 'roundEnd') {
      job.state = state;
      return;
    }
    cancel();
    if (!bot) return;
    const player = state.players.find((p) => p.id === bot.playerId);
    const scale = o.getThinkScale ? Math.max(0, Number(o.getThinkScale()) || 0) : 1;
    const drawn = randomThinkMs(o.thinkRng, range); // always drawn, so the think stream doesn't depend on speed changes
    const instant = scale === 0;
    const durationMs = instant ? 0 : Math.round(drawn * scale);
    job = {
      state, playerId: bot.playerId, difficulty: bot.difficulty, durationMs, instant, startedAt: timers.now(), skippedMs: 0, timer: null,
      search: bot.difficulty === 'sharp' ? createSharpSearch(state, bot.playerId, { ...(o.sharp || {}), rng: o.decisionRng }) : null,
    };
    if (!instant) o.onThinking({ type: 'botThinking', playerId: bot.playerId, seat: player ? player.seat : null, difficulty: bot.difficulty, durationMs });
    schedule(job.search ? 0 : durationMs);
  }

  return {
    kick,
    cancel,
    /** Stop the clock (pause menu). A pending job resumes with its remaining time. */
    pause() {
      if (paused) return;
      paused = true;
      if (job) {
        if (job.timer !== null) timers.clearTimeout(job.timer);
        job.timer = null;
        job.pausedAt = timers.now();
      }
    },
    resume() {
      if (!paused) return;
      paused = false;
      if (job) {
        job.startedAt += timers.now() - (job.pausedAt || timers.now());
        schedule(0);
      } else kick();
    },
    /** Finish the current think delay now (click to skip). Sharp still completes its search first. */
    skip() {
      if (!job) return;
      job.skippedMs = job.durationMs;
      if (job.timer !== null) timers.clearTimeout(job.timer);
      job.timer = null;
      schedule(0);
    },
    /** @returns {{ playerId: string, seat: number, difficulty: string, durationMs: number, remainingMs: number } | null} */
    thinking() {
      if (!job || job.instant) return null;
      const state = o.getState();
      const player = state.players.find((p) => p.id === job.playerId);
      const elapsed = (paused && job.pausedAt ? job.pausedAt : timers.now()) - job.startedAt + job.skippedMs;
      return { playerId: job.playerId, seat: player ? player.seat : null, difficulty: job.difficulty, durationMs: job.durationMs,
        remainingMs: Math.max(0, job.durationMs - elapsed) };
    },
    dispose() { cancel(); disposed = true; },
  };
}
