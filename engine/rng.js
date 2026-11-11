/**
 * Seeded RNG: mulberry32. The RNG state is a plain uint32 stored inside the
 * game state (`state.rng`), so the engine stays pure and JSON-serializable.
 * @module engine/rng
 */

/**
 * Normalize any number into a uint32 seed.
 * @param {number} seed
 * @returns {number}
 */
export function normalizeSeed(seed) {
  const n = Number(seed);
  if (!Number.isFinite(n)) return 1;
  return (Math.floor(Math.abs(n)) >>> 0);
}

/**
 * Advance a mulberry32 state by one step.
 * @param {number} rngState uint32 state
 * @returns {{ value: number, next: number }} value in [0, 1) and the new state
 */
export function mulberry32Step(rngState) {
  const next = (rngState + 0x6D2B79F5) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, next };
}

/**
 * Draw a float in [0, 1) from a draft state, advancing `draft.rng`.
 * Only call on a draft (cloned) state.
 * @param {{ rng: number }} draft
 * @returns {number}
 */
export function nextFloat(draft) {
  const { value, next } = mulberry32Step(draft.rng);
  draft.rng = next;
  return value;
}

/**
 * Draw an integer in [0, n) from a draft state.
 * @param {{ rng: number }} draft
 * @param {number} n
 * @returns {number}
 */
export function nextInt(draft, n) {
  return Math.floor(nextFloat(draft) * n);
}

/**
 * Roll one six-sided die (1..6) from a draft state.
 * @param {{ rng: number }} draft
 * @returns {number}
 */
export function rollDie(draft) {
  return nextInt(draft, 6) + 1;
}

/**
 * Fisher-Yates shuffle in place using the draft's RNG.
 * @template T
 * @param {{ rng: number }} draft
 * @param {T[]} arr
 * @returns {T[]} the same array, shuffled
 */
export function shuffleInPlace(draft, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = nextInt(draft, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * A standalone mulberry32 generator (closure). Used by bots and tools, never
 * by the engine's own game RNG, so bots cannot influence or peek at it.
 * @param {number} seed
 * @returns {() => number} function returning floats in [0, 1)
 */
export function createRng(seed) {
  let s = normalizeSeed(seed);
  return function rng() {
    const { value, next } = mulberry32Step(s);
    s = next;
    return value;
  };
}
