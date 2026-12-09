/**
 * High Stakes event cards (MASTER_PROMPT §3.3).
 * All functions here operate on a *draft* (already cloned) state.
 * @module engine/events
 */
import { CARD, EVENT_CARDS, casinoSentenceName, MARKET_STEP, MARKET_DOWN_FLOOR, RENOVATION_MULTIPLIER, EVENT_DAY_MULTIPLIER, AUCTION_DIVISOR } from './constants.js';
import { nextInt, shuffleInPlace } from './rng.js';

const CARD_BY_ID = Object.freeze(Object.fromEntries(EVENT_CARDS.map((c) => [c.id, c])));

/**
 * Look up a card definition.
 * @param {string} cardId
 * @returns {{ id: string, title: string, type: string, copies: number, targetsCasino: boolean, text: string }}
 */
export function getCardDef(cardId) {
  return CARD_BY_ID[cardId];
}

/**
 * Build and shuffle a fresh 17-card event deck. Advances `draft.rng`.
 * The deck is drawn from the end (`pop`).
 * @param {{ rng: number }} draft
 * @returns {string[]}
 */
export function buildEventDeck(draft) {
  const deck = [];
  for (const card of EVENT_CARDS) {
    for (let i = 0; i < card.copies; i++) deck.push(card.id);
  }
  return shuffleInPlace(draft, deck);
}

/**
 * Card text with "{casino}" filled in.
 * With a casino id, the sentence-form name is used: capitalized at the start of
 * a sentence ("The Sakura Tower is renovated!"), lower-case article mid-sentence
 * ("acquires the Sakura Tower!"). With null (immune), "{casino}" becomes "a casino".
 * @param {string} cardId
 * @param {number|null} casinoId
 * @returns {string}
 */
export function cardText(cardId, casinoId) {
  const parts = getCardDef(cardId).text.split('{casino}');
  let out = parts[0];
  for (let i = 1; i < parts.length; i++) {
    const before = out.trimEnd();
    const sentenceStart = before === '' || /[.!?]$/.test(before);
    const name = casinoId == null ? 'a casino' : casinoSentenceName(casinoId, { midSentence: !sentenceStart });
    out += name + parts[i];
  }
  return out;
}

/**
 * Market Down on one bill: −$10k, never below $10k, and never raises a bill
 * (a bill already under $10k, e.g. $5k after an Auction, stays as it is).
 * $20k → $10k, $10k → $10k, $5k → $5k.
 * @param {number} bill
 * @returns {number}
 */
export function marketDownBill(bill) {
  return Math.max(bill - MARKET_STEP, Math.min(bill, MARKET_DOWN_FLOOR));
}

function snapshotBills(draft) {
  return draft.casinos.map((c) => c.bills.slice());
}

function sortBills(casino) {
  casino.bills.sort((a, b) => b - a);
}

/**
 * Draw the top event card for the current player and resolve it, pushing
 * engine events. Handles Immunity, empty deck, and every card effect.
 * @param {object} draft cloned game state
 * @param {object} player draft player (the drawer)
 * @param {object[]} events output event list
 */
export function drawAndResolveEvent(draft, player, events) {
  if (draft.eventDeck.length === 0) {
    events.push({ type: 'eventDeckEmpty', playerId: player.id });
    return;
  }
  const cardId = draft.eventDeck.pop();
  const def = getCardDef(cardId);

  if (player.immunity) {
    player.immunity = false;
    const text = cardText(cardId, null) + ' But you were IMMUNE!';
    draft.lastEvent = { cardId, title: def.title, text, casinoId: null, drawnBy: player.id, immune: true };
    events.push({ type: 'eventDrawn', playerId: player.id, cardId, title: def.title, text, casinoId: null,
      immune: true, deckRemaining: draft.eventDeck.length });
    events.push({ type: 'immunityUsed', playerId: player.id });
    return;
  }

  let casinoId = null;
  if (def.targetsCasino) {
    const open = draft.casinos.filter((c) => !c.closed);
    if (open.length > 0) casinoId = open[nextInt(draft, open.length)].id;
  }
  const text = cardText(cardId, casinoId);
  draft.lastEvent = { cardId, title: def.title, text, casinoId, drawnBy: player.id, immune: false };
  events.push({ type: 'eventDrawn', playerId: player.id, cardId, title: def.title, text, casinoId,
    immune: false, deckRemaining: draft.eventDeck.length });

  const before = snapshotBills(draft);
  const pushBillChanges = () => {
    const changes = [];
    draft.casinos.forEach((c, i) => {
      const prev = before[i];
      const changed = prev.length !== c.bills.length || prev.some((b, j) => b !== c.bills[j]);
      if (changed) changes.push({ casinoId: c.id, before: prev, after: c.bills.slice() });
    });
    events.push({ type: 'billsChanged', cardId, casinoId, changes });
  };
  const target = casinoId ? draft.casinos[casinoId - 1] : null;

  switch (cardId) {
    case CARD.MARKET_UP:
      for (const c of draft.casinos) { c.bills = c.bills.map((b) => b + MARKET_STEP); sortBills(c); }
      pushBillChanges();
      break;
    case CARD.MARKET_DOWN:
      for (const c of draft.casinos) { c.bills = c.bills.map(marketDownBill); sortBills(c); }
      pushBillChanges();
      break;
    case CARD.RENOVATION:
      if (target) { target.bills = target.bills.map((b) => b * RENOVATION_MULTIPLIER); sortBills(target); }
      pushBillChanges();
      break;
    case CARD.EVENT_DAY:
      if (target) { target.bills = target.bills.map((b) => b * EVENT_DAY_MULTIPLIER); sortBills(target); }
      pushBillChanges();
      break;
    case CARD.AUCTION:
      if (target) { target.bills = target.bills.map((b) => Math.floor(b / AUCTION_DIVISOR)); sortBills(target); }
      pushBillChanges();
      break;
    case CARD.CASINO_ACQUIRED: {
      const returned = {};
      if (target) {
        for (const [pid, count] of Object.entries(target.dice)) {
          const owner = draft.players.find((p) => p.id === pid);
          owner.dice += count;
          returned[pid] = count;
        }
        target.dice = {};
        target.closed = true;
      }
      events.push({ type: 'casinoAcquired', casinoId, returned });
      break;
    }
    case CARD.GOLDEN_DIE:
      draft.turn.goldenPending = true;
      events.push({ type: 'goldenGranted', playerId: player.id });
      break;
    case CARD.NORMAL_DAY:
      break;
    default:
      throw new Error('Unknown event card: ' + cardId);
  }
}
