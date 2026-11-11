/**
 * Easy bot (MASTER_PROMPT §9): places a random legal value; uses a power only
 * when the condition is met and a coin flip says so. Uses only public state
 * and its own RNG, never the game RNG.
 * @module ai/bot-easy
 */
import { ACTION } from '../engine/constants.js';

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

/**
 * Choose an action for `playerId` from the legal actions.
 * @param {object} state engine state
 * @param {object[]} legal legal actions for this player (non-empty)
 * @param {() => number} rng bot RNG returning [0, 1)
 * @returns {object} one of `legal`
 */
export function chooseEasyAction(state, legal, rng) {
  const places = legal.filter((a) => a.type === ACTION.PLACE);
  const powers = legal.filter((a) => a.type === ACTION.POWER || a.type === ACTION.BUY_CASINO);
  if (places.length === 0 && powers.length === 0) return pick(rng, legal);
  if (powers.length > 0 && rng() < 0.5) {
    // Pick a power kind first so Shift Bet's many from/to options don't crowd the others out.
    const kinds = [...new Set(powers.map((a) => a.power || 'buyCasino'))];
    const kind = pick(rng, kinds);
    return pick(rng, powers.filter((a) => (a.power || 'buyCasino') === kind));
  }
  if (places.length > 0) return pick(rng, places);
  return pick(rng, powers);
}
