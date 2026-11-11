/**
 * Every number the rules page states, read from the engine constants (never retyped).
 * The plain-language rules page (ui/screens/howto.js) should build its sentences from
 * getRulesFacts() / formatRuleNumbers() so a constant change can never leave stale text.
 * Pure, no DOM. Tested by tests/rules-facts.test.js (which also scans the rules page for
 * hard-coded rule numbers that match no constant).
 * @module engine/rules-facts
 */
import {
  MIN_PLAYERS, MAX_PLAYERS, MAX_NAME_LENGTH, ROUNDS, DICE_PER_PLAYER, CASINO_COUNT, DEAL_TARGET, MONEY_DECK, CASINOS,
  PLAYER_COLORS, EVENT_CARDS, EVENT_DECK_SIZE, MARKET_STEP, MARKET_DOWN_FLOOR, RENOVATION_MULTIPLIER, EVENT_DAY_MULTIPLIER,
  AUCTION_DIVISOR, BUY_CASINO_MIN_SUM, DICE_HEIST_SIXES, DIRECTOR_FIVES, DIRECTOR_COST, SHIFT_BET_COST, DICE_HEIST_COST,
} from './constants.js';
import { formatMoney, formatMoneyShort } from './format.js';

/** Plain data: every rule number, frozen. */
export function getRulesFacts() {
  const deckTotal = MONEY_DECK.reduce((a, b) => a + b, 0);
  return Object.freeze({
    players: { min: MIN_PLAYERS, max: MAX_PLAYERS, maxNameLength: MAX_NAME_LENGTH, colors: PLAYER_COLORS.slice() },
    rounds: ROUNDS,
    dicePerPlayer: DICE_PER_PLAYER,
    dieFaces: 6,
    casinos: { count: CASINO_COUNT, names: CASINOS.map((c) => ({ id: c.id, name: c.name })) },
    money: { deck: MONEY_DECK.slice(), deckSize: MONEY_DECK.length, deckTotal, dealTarget: DEAL_TARGET, highest: Math.max(...MONEY_DECK), lowest: Math.min(...MONEY_DECK) },
    events: {
      deckSize: EVENT_DECK_SIZE,
      cards: EVENT_CARDS.map((c) => ({ id: c.id, title: c.title, copies: c.copies })),
      marketStep: MARKET_STEP, marketDownFloor: MARKET_DOWN_FLOOR,
      renovationMultiplier: RENOVATION_MULTIPLIER, eventDayMultiplier: EVENT_DAY_MULTIPLIER, auctionDivisor: AUCTION_DIVISOR,
    },
    powers: { buyCasinoMinSum: BUY_CASINO_MIN_SUM, diceHeistSixes: DICE_HEIST_SIXES, directorFives: DIRECTOR_FIVES, directorCost: DIRECTOR_COST, shiftBetCost: SHIFT_BET_COST, diceHeistCost: DICE_HEIST_COST, shiftBetCasinos: CASINO_COUNT },
  });
}

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
/** "four" for 4 (up to ten), else the digits. */
export const numberWord = (n) => WORDS[n] || String(n);

/**
 * Ready-made strings for the rules page, e.g. f.buyCasino = "Roll a total of 30+".
 * Money uses the engine's own formatters ($90,000 / $90k).
 */
export function formatRuleNumbers() {
  const f = getRulesFacts();
  return Object.freeze({
    players: `${f.players.min} to ${f.players.max} players`,
    rounds: `${f.rounds} rounds`,
    dice: `${f.dicePerPlayer} dice`,
    casinos: `${f.casinos.count} casinos (numbered 1 to ${f.casinos.count})`,
    moneyDeck: f.money.deck.map(formatMoneyShort).join(', '),
    moneyDeckTotal: formatMoneyShort(f.money.deckTotal),
    dealTarget: formatMoneyShort(f.money.dealTarget),
    eventDeck: `${f.events.deckSize}-card event deck`,
    marketUp: `+${formatMoneyShort(f.events.marketStep)} on every bill`,
    marketDown: `-${formatMoneyShort(f.events.marketStep)} on every bill, never below ${formatMoneyShort(f.events.marketDownFloor)}`,
    renovation: `every bill ×${f.events.renovationMultiplier}`,
    eventDay: `every bill ×${f.events.eventDayMultiplier}`,
    auction: f.events.auctionDivisor === 2 ? 'every bill halved, rounded down' : `every bill ÷${f.events.auctionDivisor}, rounded down`,
    buyCasino: `Roll a total of ${f.powers.buyCasinoMinSum}+ · pay half your dice`,
    diceHeist: `Roll ${numberWord(f.powers.diceHeistSixes)} 6s · ${f.powers.diceHeistCost ? 'pay ' + f.powers.diceHeistCost + ' dice' : 'free'}`,
    director: `Roll ${numberWord(f.powers.directorFives)} 5s for Immunity · pay ${f.powers.directorCost} dice`,
    shiftBet: `Dice on all ${f.powers.shiftBetCasinos} casinos · pay ${f.powers.shiftBetCost} die`,
    money: (n) => formatMoney(n),
  });
}

/**
 * Every number a rules text may legitimately contain (for drift tests): the facts above, die
 * faces and casino numbers 1..6, section numbers are the caller's business.
 * @returns {Set<number>}
 */
export function allowedRuleNumbers() {
  const f = getRulesFacts();
  const s = new Set([...Array(f.dieFaces + 1).keys()]);
  const add = (v) => { if (typeof v === 'number') s.add(v); else if (Array.isArray(v)) v.forEach(add); else if (v && typeof v === 'object') Object.values(v).forEach(add); };
  add(f);
  for (const m of [...f.money.deck, f.money.deckTotal, f.money.dealTarget, f.events.marketStep, f.events.marketDownFloor]) s.add(m / 1000); // "$90k"
  // Worked examples the rules text derives from the constants, and table row numbers.
  const k = (v) => v / 1000;
  s.add(k(Math.floor(f.money.highest / f.events.auctionDivisor))); s.add(k(Math.floor(f.money.lowest / f.events.auctionDivisor)));
  s.add(k(f.money.highest * f.events.renovationMultiplier * f.events.eventDayMultiplier));
  for (let i = 1; i <= f.events.cards.length; i++) s.add(i);
  return s;
}
