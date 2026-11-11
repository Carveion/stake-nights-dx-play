/**
 * Sharp bot (MASTER_PROMPT §9): Monte Carlo lookahead.
 *
 * For every candidate action it simulates many random completions of the
 * current round (ai/sim.js) and picks the action with the best average
 * utility (this round's money gain relative to the opponents, blended with
 * winning chances in the final round). Rollouts use the bot's own RNG (a
 * separate seed), common random numbers across candidates for a fair
 * comparison, and never read the game RNG or the event deck order.
 *
 * The search is incremental: `createSharpSearch(...).step(ms)` does at most
 * `ms` of work, so the UI can think in small slices per frame and never
 * blocks (MASTER_PROMPT §9 / brief M3: 300 ms budget, no frame > 50 ms).
 * @module ai/bot-sharp
 */
import { ACTION, POWER, ROUNDS, STAGE } from '../engine/constants.js';
import { applyAction, getLegalActions, powerCost } from '../engine/engine.js';
import { createRng } from '../engine/rng.js';
import { cloneSim, fromEngineState, nextPlayer, playOutRound, simBuy, simPlace } from './sim.js';

export const SHARP_DEFAULTS = Object.freeze({
  timeMs: 300,          // per decision
  rollouts: 400,        // per candidate (upper bound; time may stop it earlier)
  minRollouts: 24,      // per candidate before the time budget may stop the search
  epsilon: 0.1,         // rollout policy randomness (share of random placements)
  dieCost: 0.6,         // rollout policy per-die cost factor (× money on board / dice in hands)
  denial: 1,            // rollout policy weight of payout denied to an opponent
  buyMin: 60000,        // rollout policy Buy Casino threshold
  others: 1,            // weight of the opponents' average gain in the utility
  finalWin: 400000,     // round 4: bonus for finishing first (in dollars of utility)
});

const now = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

/**
 * Apply a root action to a sim state for player `me`. Mirrors engine semantics.
 * @returns {boolean} false if the action is a no-op (failing heist)
 */
function applyRoot(sim, state, me, action) {
  const roll = state.turn.roll;
  const n = roll.length;
  if (action.type === ACTION.PLACE) {
    const count = roll.filter((v) => v === action.value).length;
    simPlace(sim, me, action.value, count);
  } else if (action.type === ACTION.BUY_CASINO) {
    simBuy(sim, me, action.casinoId - 1, powerCost(POWER.BUY_CASINO, sim.pools[me]));
  } else if (action.type === ACTION.POWER && action.power === POWER.DIRECTOR) {
    sim.immunity[me] = true;
    sim.pools[me] -= powerCost(POWER.DIRECTOR, sim.pools[me]);
  } else if (action.type === ACTION.POWER && action.power === POWER.DICE_HEIST) {
    const ti = state.players.findIndex((p) => p.id === action.targetId);
    if (ti < 0 || sim.pools[ti] < 1) return false;
    sim.pools[ti] -= 1;
    sim.pools[me] += 1;
  } else if (action.type === ACTION.POWER && action.power === POWER.SHIFT_BET) {
    const P = sim.P;
    const f = (action.fromCasinoId - 1) * P + me; const t = (action.toCasinoId - 1) * P + me;
    sim.dice[t] += sim.dice[f]; sim.dice[f] = 0;
    sim.pools[me] -= powerCost(POWER.SHIFT_BET, sim.pools[me]);
  } else {
    return false;
  }
  return true;
}

/**
 * Build the candidate list. In the Golden Die stage each candidate is a pair
 * (SET_GOLDEN value, follow-up action); the search returns the SET_GOLDEN.
 */
function buildCandidates(state, playerId, legal) {
  const me = state.players.findIndex((p) => p.id === playerId);
  const out = [];
  const addFrom = (st, acts, first) => {
    for (const a of acts) {
      const sim = fromEngineState(st);
      if (!applyRoot(sim, st, me, a)) continue;
      out.push({ action: first || a, follow: a, base: sim, start: nextPlayer(sim, me), total: 0, n: 0 });
    }
  };
  if (state.turn.stage === STAGE.GOLDEN) {
    for (const g of legal) {
      const after = applyAction(state, g).state;
      addFrom(after, getLegalActions(after, playerId), g);
    }
  } else {
    addFrom(state, legal, null);
  }
  return { me, candidates: out };
}

function utility(state, me, gains, opts) {
  const P = gains.length;
  let others = 0;
  for (let i = 0; i < P; i++) if (i !== me) others += gains[i];
  let u = gains[me] - opts.others * (others / (P - 1));
  if (state.round >= ROUNDS) {
    const mine = state.players[me].money + gains[me];
    let best = -Infinity;
    for (let i = 0; i < P; i++) if (i !== me) best = Math.max(best, state.players[i].money + gains[i]);
    if (mine > best) u += opts.finalWin;
    else if (mine === best) u += opts.finalWin / 2;
  }
  return u;
}

/**
 * Create an incremental Monte Carlo search for `playerId`.
 * @param {object} state engine state
 * @param {string} playerId
 * @param {{ rng: () => number } & Partial<typeof SHARP_DEFAULTS>} opts
 * @returns {{ step: (ms: number) => boolean, done: () => boolean, result: () => object, stats: () => object }}
 */
export function createSharpSearch(state, playerId, opts) {
  const o = { ...SHARP_DEFAULTS, ...opts };
  const legal = getLegalActions(state, playerId);
  let decided = null;
  if (legal.length === 0) decided = null;
  else if (legal[0].type === ACTION.ROLL || legal[0].type === ACTION.CONFIRM_NEXT_ROUND) decided = legal[0];
  let candidates = [];
  let me = -1;
  if (decided === null && legal.length > 0) {
    ({ me, candidates } = buildCandidates(state, playerId, legal));
    if (candidates.length === 0) decided = legal[0];
    else if (candidates.length === 1) decided = candidates[0].action;
  }
  let iterations = 0;
  let spentMs = 0;
  const finished = () => decided !== null || legal.length === 0 || iterations >= o.rollouts
    || (spentMs >= o.timeMs && iterations >= o.minRollouts);

  function pickBest() {
    let best = candidates[0];
    for (const c of candidates) if (c.total / Math.max(1, c.n) > best.total / Math.max(1, best.n)) best = c;
    return best.action;
  }

  return {
    /** Do up to `ms` of work. @returns {boolean} true when the decision is ready */
    step(ms) {
      if (finished()) return true;
      const t0 = now();
      while (!finished()) {
        const seed = Math.floor(o.rng() * 4294967296);
        for (const c of candidates) {
          const sim = cloneSim(c.base);
          playOutRound(sim, c.start, createRng(seed), o);
          c.total += utility(state, me, sim.gains, o);
          c.n += 1;
        }
        iterations += 1;
        const t = now();
        if (t - t0 >= ms) { spentMs += t - t0; return finished(); }
      }
      spentMs += now() - t0;
      return true;
    },
    done: finished,
    /** @returns {object|null} the chosen legal action */
    result() {
      if (decided !== null || legal.length === 0) return decided;
      return pickBest();
    },
    stats() {
      return { iterations, spentMs, candidates: candidates.map((c) => ({ action: c.action, follow: c.follow, mean: c.total / Math.max(1, c.n), n: c.n })) };
    },
  };
}

/**
 * Synchronous Sharp decision (runs the whole budget at once).
 * @param {object} state
 * @param {object[]} legal legal actions for this player
 * @param {() => number} rng bot RNG
 * @param {Partial<typeof SHARP_DEFAULTS>} [opts]
 * @returns {object}
 */
export function chooseSharpAction(state, legal, rng, opts = {}) {
  const search = createSharpSearch(state, legal[0].playerId, { ...opts, rng });
  search.step(Infinity);
  return search.result();
}
