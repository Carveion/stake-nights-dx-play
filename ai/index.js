/**
 * Bot entry point. Bots read getLegalActions and pick one; they never touch
 * the game RNG or hidden information (the event deck order).
 * @module ai
 */
import { getLegalActions } from '../engine/engine.js';
import { chooseEasyAction } from './bot-easy.js';
import { chooseNormalAction } from './bot-normal.js';
import { chooseSharpAction, createSharpSearch, SHARP_DEFAULTS } from './bot-sharp.js';

export { createSharpSearch, SHARP_DEFAULTS } from './bot-sharp.js';

/** Difficulties implemented in this build. */
export const BOT_DIFFICULTIES = Object.freeze(['easy', 'normal', 'sharp']);

/**
 * Choose the next action for a bot player (synchronous).
 * For Sharp this runs the whole think budget at once (default 300 ms); the UI
 * should prefer the time-sliced `createSharpSearch` (see ui/store.js
 * `stepBotSliced`) so frames never block.
 * @param {object} state engine state
 * @param {string} playerId the bot's player id
 * @param {{ difficulty?: string, rng: () => number, sharp?: object }} opts bot RNG must be separate from the game RNG;
 *   `sharp` overrides SHARP_DEFAULTS (e.g. `{ timeMs: Infinity, rollouts: 200 }` for deterministic headless runs)
 * @returns {object|null} a legal action, or null if this player has nothing to do
 */
export function chooseBotAction(state, playerId, opts) {
  const legal = getLegalActions(state, playerId);
  if (legal.length === 0) return null;
  const difficulty = (opts && opts.difficulty) || 'easy';
  const rng = opts && opts.rng ? opts.rng : Math.random;
  if (difficulty === 'easy') return chooseEasyAction(state, legal, rng);
  if (difficulty === 'sharp') return chooseSharpAction(state, legal, rng, { ...SHARP_DEFAULTS, ...((opts && opts.sharp) || {}) });
  return chooseNormalAction(state, legal, rng);
}
