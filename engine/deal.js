/**
 * Round setup: the money deck deal (MASTER_PROMPT §3.2 "Round setup").
 * @module engine/deal
 */
import { CASINO_COUNT, DEAL_TARGET, MONEY_DECK } from './constants.js';
import { nextInt } from './rng.js';

/**
 * Deal a fresh 10-bill deck to casinos 1→6. For each casino in order, draw
 * random bills one at a time until its total is ≥ $50k or the deck is empty,
 * then sort that casino's bills high→low. Leftover bills are discarded.
 * Advances `draft.rng`.
 * @param {{ rng: number }} draft
 * @returns {{ casinoBills: number[][], leftover: number[] }}
 */
export function dealBills(draft) {
  const deck = MONEY_DECK.slice();
  const casinoBills = [];
  for (let c = 0; c < CASINO_COUNT; c++) {
    const bills = [];
    let total = 0;
    while (total < DEAL_TARGET && deck.length > 0) {
      const idx = nextInt(draft, deck.length);
      const bill = deck.splice(idx, 1)[0];
      bills.push(bill);
      total += bill;
    }
    bills.sort((a, b) => b - a);
    casinoBills.push(bills);
  }
  return { casinoBills, leftover: deck.sort((a, b) => b - a) };
}
