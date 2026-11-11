/**
 * Normal bot (MASTER_PROMPT §9): a greedy heuristic using public state only.
 *
 * For each legal placement it scores the change in this player's payout at
 * that casino if the round ended now (take the lead, avoid creating ties),
 * plus money denied to the current money leader, minus a cost for the dice it
 * uses (so it prefers placing fewer dice early when values are close). In High Stakes it buys a casino
 * when the top bill beats the best placement, uses Director when holding few
 * dice late in the round, and uses Dice Heist on small rolls.
 * Parameters were tuned with `node tools/simulate.mjs --h2h` style self-play
 * (see CHANGELOG M3).
 * @module ai/bot-normal
 */
import { ACTION, POWER } from '../engine/constants.js';
import { powerCost } from '../engine/powers.js';
import { resolveCasinoPayout } from '../engine/payout.js';

/** Tuned heuristic weights. */
export const NORMAL_PARAMS = Object.freeze({
  denial: 1.0,        // weight of money taken from the current money leader (M1: 0.3)
  dieCost: 0.6,       // per-die cost = dieCost × (bills on board / dice in hands) (M1: 0.35)
  lateDieBonus: 1.4,  // per-die cost multiplier when this player has ≤ 3 dice
  heistMinPool: 1,    // Dice Heist (free): use when the best placement is worth less than this many dice
  directorMinPool: 4, // use Director only when holding at least this many dice (it costs 2)
});

function payoutsFor(bills, diceMap) {
  const contenders = Object.entries(diceMap).map(([playerId, count]) => ({ playerId, count }));
  const { awards } = resolveCasinoPayout(bills, contenders);
  const out = {};
  for (const a of awards) out[a.playerId] = a.amount;
  return out;
}

/** Rough dollar value of one die still in hand. */
function dieValue(state, me, p) {
  const totalBills = state.casinos.reduce((s, c) => s + c.bills.reduce((a, b) => a + b, 0), 0);
  const diceInHands = state.players.reduce((s, x) => s + x.dice, 0) || 1;
  return (totalBills / diceInHands) * p.dieCost * (me.dice <= 3 ? p.lateDieBonus : 1);
}

/**
 * Score placing `value` (from state.turn.roll) for player `me`.
 * @param {object} state
 * @param {object} me player
 * @param {number} value
 * @param {object} [p] params (defaults to NORMAL_PARAMS)
 * @returns {number}
 */
export function scorePlacement(state, me, value, p = NORMAL_PARAMS) {
  const count = state.turn.roll.filter((v) => v === value).length;
  const casino = state.casinos[value - 1];
  const before = payoutsFor(casino.bills, casino.dice);
  const after = payoutsFor(casino.bills, { ...casino.dice, [me.id]: (casino.dice[me.id] || 0) + count });
  const gainNow = (after[me.id] || 0) - (before[me.id] || 0);
  const leader = state.players.filter((x) => x.id !== me.id).sort((a, b) => b.money - a.money)[0];
  const denial = leader ? Math.max(0, (before[leader.id] || 0) - (after[leader.id] || 0)) * p.denial : 0;
  return gainNow + denial - count * dieValue(state, me, p);
}

/**
 * Choose an action from the legal actions.
 * @param {object} state engine state
 * @param {object[]} legal legal actions for this player (non-empty)
 * @param {() => number} rng bot RNG (tie-breaking only)
 * @param {object} [p] params (defaults to NORMAL_PARAMS)
 * @returns {object} one of `legal`
 */
export function chooseNormalAction(state, legal, rng, p = NORMAL_PARAMS) {
  const first = legal[0];
  if (first.type === ACTION.ROLL || first.type === ACTION.CONFIRM_NEXT_ROUND) return first;
  const me = state.players.find((x) => x.id === first.playerId);

  if (first.type === ACTION.SET_GOLDEN) {
    let best = legal[0];
    let bestScore = -Infinity;
    for (const a of legal) {
      const roll = state.turn.roll.slice();
      roll[state.turn.goldenIndex] = a.value;
      const trial = { ...state, turn: { ...state.turn, roll } };
      const s = scorePlacement(trial, me, a.value, p);
      if (s > bestScore) { bestScore = s; best = a; }
    }
    return best;
  }

  let bestPlace = null;
  let bestScore = -Infinity;
  for (const a of legal) {
    if (a.type !== ACTION.PLACE) continue;
    const s = scorePlacement(state, me, a.value, p) + rng();
    if (s > bestScore) { bestScore = s; bestPlace = a; }
  }

  // Powers cost dice from the pool and pass the turn (the rest of the roll goes back).
  const dv = dieValue(state, me, p);
  let bestBuy = null;
  let bestBill = -1;
  for (const a of legal) {
    if (a.type !== ACTION.BUY_CASINO) continue;
    const bill = state.casinos[a.casinoId - 1].bills[0];
    if (bill > bestBill) { bestBill = bill; bestBuy = a; }
  }
  if (bestBuy && bestBill - powerCost(POWER.BUY_CASINO, me.dice) * dv > bestScore) return bestBuy;

  // Shift Bet: the move that most improves this player's payout, minus its 1-die cost.
  let bestShift = null;
  let shiftGain = -Infinity;
  for (const a of legal) {
    if (a.type !== ACTION.POWER || a.power !== POWER.SHIFT_BET) continue;
    const f = state.casinos[a.fromCasinoId - 1];
    const t = state.casinos[a.toCasinoId - 1];
    const n = f.dice[me.id] || 0;
    const fd = { ...f.dice }; delete fd[me.id];
    const td = { ...t.dice, [me.id]: (t.dice[me.id] || 0) + n };
    const g = ((payoutsFor(f.bills, fd)[me.id] || 0) + (payoutsFor(t.bills, td)[me.id] || 0))
      - ((payoutsFor(f.bills, f.dice)[me.id] || 0) + (payoutsFor(t.bills, t.dice)[me.id] || 0)) + rng();
    if (g > shiftGain) { shiftGain = g; bestShift = a; }
  }
  if (bestShift && shiftGain - powerCost(POWER.SHIFT_BET, me.dice) * dv > Math.max(bestScore, 0)) return bestShift;

  // Dice Heist (free): rob the opponent with the most money (then biggest pool) when placing is weak.
  const heists = legal.filter((a) => a.type === ACTION.POWER && a.power === POWER.DICE_HEIST);
  if (heists.length && bestScore < dv * p.heistMinPool) {
    const pl = (id) => state.players.find((x) => x.id === id);
    heists.sort((a, b) => (pl(b.targetId).money - pl(a.targetId).money) || (pl(b.targetId).dice - pl(a.targetId).dice));
    return heists[0];
  }
  const director = legal.find((a) => a.type === ACTION.POWER && a.power === POWER.DIRECTOR);
  if (director && !me.immunity && me.dice >= p.directorMinPool && bestScore < 2 * dv) return director;
  return bestPlace || legal[0];
}
