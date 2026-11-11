/**
 * End-of-round payout resolution (MASTER_PROMPT §3.2 "Payout").
 * @module engine/payout
 */

/**
 * @typedef {{ kind: 'tieCancel', playerIds: string[], count: number }
 *         | { kind: 'paid', playerId: string, count: number, amount: number }} PayoutStep
 */

/**
 * Resolve one casino's payout. Pure.
 * Contenders sorted by dice count, highest first. While contenders and bills
 * remain: if two or more are tied at the highest remaining count, all of them
 * are eliminated (ties cancel); otherwise the single highest takes the highest
 * remaining bill and leaves. Unclaimed bills are discarded.
 * @param {number[]} bills bills, high→low
 * @param {{ playerId: string, count: number }[]} contenders players with ≥1 die (any order)
 * @returns {{ steps: PayoutStep[], awards: { playerId: string, amount: number }[], discarded: number[] }}
 */
export function resolveCasinoPayout(bills, contenders) {
  const remainingBills = bills.slice().sort((a, b) => b - a);
  const groups = new Map();
  for (const c of contenders) {
    if (c.count < 1) continue;
    if (!groups.has(c.count)) groups.set(c.count, []);
    groups.get(c.count).push(c.playerId);
  }
  const counts = [...groups.keys()].sort((a, b) => b - a);
  const steps = [];
  const awards = [];
  for (const count of counts) {
    if (remainingBills.length === 0) break;
    const ids = groups.get(count);
    if (ids.length >= 2) {
      steps.push({ kind: 'tieCancel', playerIds: ids.slice(), count });
    } else {
      const amount = remainingBills.shift();
      steps.push({ kind: 'paid', playerId: ids[0], count, amount });
      awards.push({ playerId: ids[0], amount });
    }
  }
  return { steps, awards, discarded: remainingBills };
}
