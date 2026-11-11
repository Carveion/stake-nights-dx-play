/**
 * High Stakes powers: conditions and targeting (MASTER_PROMPT §3.4).
 * Pure read-only helpers; the state changes live in engine.js.
 * @module engine/powers
 */
import { BUY_CASINO_MIN_SUM, CASINOS, DICE_HEIST_COST, DICE_HEIST_SIXES, DIRECTOR_COST, DIRECTOR_FIVES, POWER, SHIFT_BET_COST } from './constants.js';

/**
 * Sum and face counts of a fully resolved roll (null = unset Golden Die, ignored).
 * @param {(number|null)[]} roll
 * @returns {{ sum: number, counts: number[] }} counts[v] = number of dice showing v (index 1..6)
 */
export function analyzeRoll(roll) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (const v of roll || []) {
    if (v == null) continue;
    counts[v] += 1;
    sum += v;
  }
  return { sum, counts };
}

/**
 * Whether a roll meets a power's condition (ignores mode/stage).
 * @param {string} power power id
 * @param {(number|null)[]} roll
 * @returns {boolean}
 */
export function rollQualifies(power, roll) {
  const { sum, counts } = analyzeRoll(roll);
  switch (power) {
    case POWER.BUY_CASINO: return sum >= BUY_CASINO_MIN_SUM;
    case POWER.DICE_HEIST: return counts[6] >= DICE_HEIST_SIXES;
    case POWER.DIRECTOR: return counts[5] >= DIRECTOR_FIVES;
    case POWER.SHIFT_BET: return false; // board-based, see powerQualifies()
    default: return false;
  }
}

/**
 * Open casinos with ≥1 bill: the Buy Casino chooser list.
 * @param {object} state
 * @returns {{ casinoId: number, name: string, topBill: number }[]}
 */
export function buyCasinoOptions(state) {
  return state.casinos
    .filter((c) => !c.closed && c.bills.length > 0)
    .map((c) => ({ casinoId: c.id, name: CASINOS[c.id - 1].name, topBill: c.bills[0] }));
}

/**
 * Total dice a player has placed on the board (all casinos) this round.
 * @param {object} state
 * @param {string} playerId
 * @returns {number}
 */
export function placedDice(state, playerId) {
  let n = 0;
  for (const c of state.casinos) n += c.dice[playerId] || 0;
  return n;
}

/**
 * Dice cost of a power for a player with `pool` dice.
 * Buy Casino = half the pool rounded up; Director 2; Shift Bet 1; Dice Heist 0.
 * @param {string} power
 * @param {number} pool
 * @returns {number}
 */
export function powerCost(power, pool) {
  switch (power) {
    case POWER.BUY_CASINO: return Math.ceil(pool / 2);
    case POWER.DIRECTOR: return DIRECTOR_COST;
    case POWER.SHIFT_BET: return SHIFT_BET_COST;
    case POWER.DICE_HEIST: return DICE_HEIST_COST;
    default: return Infinity;
  }
}

/** Whether the current player has ≥1 die on every one of the 6 casinos. */
export function onEveryCasino(state, playerId) {
  return state.casinos.every((c) => (c.dice[playerId] || 0) > 0);
}

/**
 * Whether the current player's state meets a power's unlock condition (roll or board),
 * ignoring cost and stage.
 */
export function powerQualifies(state, power) {
  if (power === POWER.SHIFT_BET) return onEveryCasino(state, state.players[state.current].id);
  return rollQualifies(power, state.turn.roll);
}

/** Whether the current player can afford a power (pool ≥ cost). */
export function canAfford(state, power) {
  const p = state.players[state.current];
  return p.dice >= powerCost(power, p.dice);
}

/**
 * Dice Heist targets: every other player with ≥1 die in their pool.
 * @returns {{ playerId: string, name: string, pool: number, placed: number }[]}
 */
export function heistTargets(state) {
  const actor = state.players[state.current];
  return state.players.filter((p) => p.id !== actor.id && p.dice > 0)
    .map((p) => ({ playerId: p.id, name: p.name, pool: p.dice, placed: placedDice(state, p.id) }));
}

/**
 * Shift Bet moves: every (from, to) pair where the player has dice on `from` and to ≠ from.
 * @returns {{ fromCasinoId: number, toCasinoId: number, count: number }[]}
 */
export function shiftBetOptions(state) {
  const me = state.players[state.current].id;
  const out = [];
  for (const f of state.casinos) {
    const n = f.dice[me] || 0;
    if (!n) continue;
    for (const t of state.casinos) if (t.id !== f.id) out.push({ fromCasinoId: f.id, toCasinoId: t.id, count: n });
  }
  return out;
}

/**
 * Suggested Dice Heist target (UI hint / legacy helper): the target with the biggest pool,
 * ties → later seat. Null when nobody can be robbed.
 */
export function heistTarget(state) {
  let best = null;
  for (const t of heistTargets(state)) if (!best || t.pool >= best.pool) best = t;
  return best ? { ...best, wouldFail: false } : null;
}
