/**
 * Text formatting helpers shared by the engine and UI.
 * @module engine/format
 */

/**
 * Format dollars with thousands separators: 90000 → "$90,000".
 * @param {number} amount
 * @returns {string}
 */
export function formatMoney(amount) {
  const sign = amount < 0 ? '-' : '';
  const digits = String(Math.abs(Math.trunc(amount)));
  return sign + '$' + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Short money format: 90000 → "$90k", 45000 → "$45k", 5000 → "$5k", 900000 → "$900k".
 * Non-round thousands keep one decimal ("$2.5k").
 * @param {number} amount
 * @returns {string}
 */
export function formatMoneyShort(amount) {
  const k = amount / 1000;
  const body = Number.isInteger(k) ? String(k) : String(Math.round(k * 10) / 10);
  return '$' + body + 'k';
}

/**
 * Join names in English: ["A"] → "A", ["A","B"] → "A and B", ["A","B","C"] → "A, B and C".
 * @param {string[]} names
 * @returns {string}
 */
export function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}
