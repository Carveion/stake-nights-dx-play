/**
 * Fast rest-of-round simulator for the Sharp bot's Monte Carlo rollouts.
 *
 * It mirrors the engine's round rules (turn order and skipping, event cards,
 * Immunity, Golden Die, Casino Acquired, Buy Casino, payouts) on a compact,
 * allocation-light representation, because cloning the full engine state per
 * action is far too slow for thousands of rollouts.
 *
 * Fairness (MASTER_PROMPT §9, "never cheat"): the simulator never reads
 * `state.rng`, and it never uses the event deck's order. It only takes the
 * multiset of cards still in the deck (public: 17 minus the cards already
 * shown this round) and reshuffles it with the bot's own RNG every rollout.
 * Future dice come from the bot's own RNG too.
 * @module ai/sim
 */
import { CARD, MODES } from '../engine/constants.js';

const PAYOUT_TMP_COUNTS = new Int32Array(8);

/**
 * Snapshot the public parts of an engine state into a compact simulation state.
 * @param {object} state engine state (phase 'playing')
 * @returns {object} sim state (see fields below)
 */
export function fromEngineState(state) {
  const P = state.players.length;
  const dice = new Int32Array(6 * P);
  state.casinos.forEach((c, ci) => {
    state.players.forEach((p, pi) => { dice[ci * P + pi] = c.dice[p.id] || 0; });
  });
  return {
    P,
    hs: state.config.mode === MODES.HIGH_STAKES,
    pools: Int32Array.from(state.players.map((p) => p.dice)),
    dice,
    bills: state.casinos.map((c) => c.bills.slice()),
    closed: state.casinos.map((c) => c.closed),
    immunity: state.players.map((p) => p.immunity),
    gains: new Float64Array(P),
    // Order-free multiset of the remaining event cards (public information).
    deck: state.eventDeck.slice().sort(),
    current: state.current,
    rolls: state.rollsThisRound,
  };
}

/**
 * Deep-copy a sim state.
 * @param {object} s
 * @returns {object}
 */
export function cloneSim(s) {
  return {
    P: s.P, hs: s.hs,
    pools: s.pools.slice(), dice: s.dice.slice(),
    bills: s.bills.map((b) => b.slice()), closed: s.closed.slice(), immunity: s.immunity.slice(),
    gains: s.gains.slice(), deck: s.deck.slice(), current: s.current, rolls: s.rolls,
  };
}

function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
}

/**
 * Payout of one casino for player `pi` in sim state `s` given dice counts.
 * @returns {number[]} award per player index (0 if none)
 */
export function casinoAwards(s, ci, out) {
  const P = s.P;
  for (let i = 0; i < P; i++) out[i] = 0;
  const bills = s.bills[ci];
  if (bills.length === 0) return out;
  // Distinct counts, high to low, with multiplicity.
  const counts = PAYOUT_TMP_COUNTS;
  let n = 0;
  for (let i = 0; i < P; i++) {
    const c = s.dice[ci * P + i];
    if (c > 0) { counts[n++] = c; }
  }
  if (n === 0) return out;
  let billIdx = 0;
  let prev = Infinity;
  while (billIdx < bills.length) {
    // Next lower distinct count below prev.
    let best = 0;
    for (let k = 0; k < n; k++) if (counts[k] < prev && counts[k] > best) best = counts[k];
    if (best === 0) break;
    let who = -1;
    let mult = 0;
    for (let i = 0; i < P; i++) if (s.dice[ci * P + i] === best) { who = i; mult++; }
    if (mult === 1) out[who] = bills[billIdx++];
    prev = best;
  }
  return out;
}

/** Apply end-of-round payouts into s.gains. */
export function settle(s) {
  const tmp = new Array(s.P);
  for (let ci = 0; ci < 6; ci++) {
    casinoAwards(s, ci, tmp);
    for (let i = 0; i < s.P; i++) s.gains[i] += tmp[i];
  }
}

function openCasinoIndex(s, rng) {
  let n = 0;
  for (let i = 0; i < 6; i++) if (!s.closed[i]) n++;
  if (n === 0) return -1;
  let k = Math.floor(rng() * n);
  for (let i = 0; i < 6; i++) if (!s.closed[i]) { if (k === 0) return i; k--; }
  return -1;
}

/** Draw + resolve one event for player pi. @returns {boolean} golden granted */
function drawEvent(s, pi, rng) {
  if (s.deck.length === 0) return false;
  const card = s.deck.pop();
  if (s.immunity[pi]) { s.immunity[pi] = false; return false; }
  switch (card) {
    case CARD.MARKET_UP: for (const b of s.bills) for (let j = 0; j < b.length; j++) b[j] += 10000; return false;
    case CARD.MARKET_DOWN: for (const b of s.bills) for (let j = 0; j < b.length; j++) b[j] = Math.max(b[j] - 10000, Math.min(b[j], 10000)); return false;
    case CARD.RENOVATION: { const c = openCasinoIndex(s, rng); if (c >= 0) s.bills[c] = s.bills[c].map((x) => x * 2); return false; }
    case CARD.EVENT_DAY: { const c = openCasinoIndex(s, rng); if (c >= 0) s.bills[c] = s.bills[c].map((x) => x * 5); return false; }
    case CARD.AUCTION: { const c = openCasinoIndex(s, rng); if (c >= 0) s.bills[c] = s.bills[c].map((x) => Math.floor(x / 2)); return false; }
    case CARD.CASINO_ACQUIRED: {
      const c = openCasinoIndex(s, rng);
      if (c >= 0) {
        for (let i = 0; i < s.P; i++) { s.pools[i] += s.dice[c * s.P + i]; s.dice[c * s.P + i] = 0; }
        s.closed[c] = true;
      }
      return false;
    }
    case CARD.GOLDEN_DIE: return true;
    default: return false;
  }
}

/** Index of the next player with dice after `from`, or -1 when the round is over. */
export function nextPlayer(s, from) {
  for (let step = 1; step <= s.P; step++) {
    const i = (from + step) % s.P;
    if (s.pools[i] > 0) return i;
  }
  return -1;
}

/** Place all dice showing `v` (counts[v]) for player pi. */
export function simPlace(s, pi, v, count) {
  s.dice[(v - 1) * s.P + pi] += count;
  s.pools[pi] -= count;
}

/** Take casino ci's top bill for player pi and spend `rollSize` dice. */
export function simBuy(s, pi, ci, rollSize) {
  s.gains[pi] += s.bills[ci].shift();
  s.pools[pi] -= rollSize;
}

const AWARD_BEFORE = [0, 0, 0, 0, 0];
const AWARD_AFTER = [0, 0, 0, 0, 0];

/**
 * Greedy score for placing `count` dice of value v: change in this player's
 * payout at that casino, plus `denial` × the largest payout loss it causes an
 * opponent, minus `count × dieCost`.
 */
export function valueScore(s, pi, v, count, dieCost, denial = 0) {
  const ci = v - 1;
  const P = s.P;
  casinoAwards(s, ci, AWARD_BEFORE);
  s.dice[ci * P + pi] += count;
  casinoAwards(s, ci, AWARD_AFTER);
  s.dice[ci * P + pi] -= count;
  let loss = 0;
  if (denial) {
    for (let i = 0; i < P; i++) if (i !== pi && AWARD_BEFORE[i] - AWARD_AFTER[i] > loss) loss = AWARD_BEFORE[i] - AWARD_AFTER[i];
  }
  return AWARD_AFTER[pi] - AWARD_BEFORE[pi] + denial * loss - count * dieCost;
}

/** Dynamic per-die cost: k × (money on the board / dice still in hands). */
function dynamicDieCost(s, k) {
  let money = 0;
  for (const b of s.bills) for (let j = 0; j < b.length; j++) money += b[j];
  let dice = 0;
  for (let i = 0; i < s.P; i++) dice += s.pools[i];
  return dice > 0 ? (k * money) / dice : 0;
}

/**
 * Rollout policy: greedy-with-noise placement. Picks the best valueScore with
 * probability (1 - epsilon), else a uniformly random rolled value.
 */
function policyPick(s, pi, counts, rng, epsilon, dieCost, denial) {
  if (rng() < epsilon) {
    let nVals = 0;
    for (let v = 1; v <= 6; v++) if (counts[v] > 0) nVals++;
    let k = Math.floor(rng() * nVals);
    for (let v = 1; v <= 6; v++) if (counts[v] > 0) { if (k === 0) return v; k--; }
  }
  let bestV = 0;
  let bestScore = -Infinity;
  for (let v = 1; v <= 6; v++) {
    if (counts[v] === 0) continue;
    const score = valueScore(s, pi, v, counts[v], dieCost, denial) + rng() * 1000;
    if (score > bestScore) { bestScore = score; bestV = v; }
  }
  return bestV;
}

/**
 * Play the rest of the round from "player `start` is about to roll".
 * Mutates `s`; finishes with payouts settled into `s.gains`.
 * @param {object} s sim state
 * @param {number} start player index to act next (or -1 if the round is over)
 * @param {() => number} rng
 * @param {{ epsilon?: number }} [opts]
 */
export function playOutRound(s, start, rng, opts = {}) {
  const epsilon = opts.epsilon === undefined ? 0.25 : opts.epsilon;
  const dieK = opts.dieCost === undefined ? 0.6 : opts.dieCost;
  const denial = opts.denial === undefined ? 1 : opts.denial;
  const buyMin = opts.buyMin === undefined ? 60000 : opts.buyMin;
  if (s.hs) shuffle(s.deck, rng);
  const counts = [0, 0, 0, 0, 0, 0, 0];
  let pi = start;
  let guard = 0;
  while (pi >= 0 && guard++ < 500) {
    let golden = false;
    const dieCost = dynamicDieCost(s, dieK);
    if (s.hs && s.rolls > 0) golden = drawEvent(s, pi, rng);
    s.rolls++;
    const n = s.pools[pi];
    for (let v = 1; v <= 6; v++) counts[v] = 0;
    let sum = 0;
    for (let d = 0; d < n; d++) {
      const v = golden && d === n - 1 ? 0 : 1 + Math.floor(rng() * 6);
      if (v) { counts[v]++; sum += v; }
    }
    if (golden) {
      // Golden Die: pick the value whose placement scores best.
      let bestV = 1;
      let best = -Infinity;
      for (let v = 1; v <= 6; v++) {
        const score = valueScore(s, pi, v, counts[v] + 1, dieCost, denial);
        if (score > best) { best = score; bestV = v; }
      }
      counts[bestV]++;
      sum += bestV;
    }
    let acted = false;
    if (s.hs && sum >= 30) {
      // Buy Casino in rollouts when the best open top bill is large.
      let bestCi = -1;
      let bestBill = 0;
      for (let ci = 0; ci < 6; ci++) {
        if (!s.closed[ci] && s.bills[ci].length && s.bills[ci][0] > bestBill) { bestBill = s.bills[ci][0]; bestCi = ci; }
      }
      if (bestCi >= 0 && bestBill >= buyMin) { simBuy(s, pi, bestCi, n); acted = true; }
    }
    if (!acted) {
      const v = policyPick(s, pi, counts, rng, epsilon, dieCost, denial);
      simPlace(s, pi, v, counts[v]);
    }
    pi = nextPlayer(s, pi);
  }
  settle(s);
}
