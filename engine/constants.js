/**
 * Rules constants for STAKE NIGHTS DX (MASTER_PROMPT §3.1, §3.3, §3.4).
 * @module engine/constants
 */

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 5;
export const MAX_NAME_LENGTH = 12;
export const ROUNDS = 4;
export const DICE_PER_PLAYER = 8;
export const CASINO_COUNT = 6;
/** Deal target: draw bills until a casino holds at least this much. */
export const DEAL_TARGET = 50000;

export const MODES = Object.freeze({ CLASSIC: 'classic', HIGH_STAKES: 'highStakes' });

/** Seat colors in order (rules constants). */
export const PLAYER_COLORS = Object.freeze(['#E83B3B', '#4D9BE6', '#1EBC73', '#F9C22B', '#A884F3']);
/** Colorblind markers by seat: Red ●, Blue ■, Green ▲, Yellow ◆, Purple ★. */
export const PLAYER_MARKERS = Object.freeze(['circle', 'square', 'triangle', 'diamond', 'star']);
export const PLAYER_MARKER_GLYPHS = Object.freeze(['●', '■', '▲', '◆', '★']);

/**
 * Casinos. `name` is the label (§3.1). `sentenceName` is the form used inside
 * sentences (event cards, Buy Casino announcement), capitalized for the start
 * of a sentence; use casinoSentenceName() for mid-sentence ("the Sakura Tower").
 */
export const CASINOS = Object.freeze([
  Object.freeze({ id: 1, name: 'Neon Koi', short: 'Koi', sentenceName: 'The Neon Koi' }),
  Object.freeze({ id: 2, name: 'Roma Royale', short: 'Roma', sentenceName: 'The Roma Royale' }),
  Object.freeze({ id: 3, name: 'Jade Tiger', short: 'Tiger', sentenceName: 'The Jade Tiger' }),
  Object.freeze({ id: 4, name: 'Grand Lagoon', short: 'Lagoon', sentenceName: 'The Grand Lagoon' }),
  Object.freeze({ id: 5, name: 'Sun Temple', short: 'Temple', sentenceName: 'The Sun Temple' }),
  Object.freeze({ id: 6, name: 'Sakura Tower', short: 'Sakura', sentenceName: 'The Sakura Tower' }),
]);

/**
 * Sentence-form casino name.
 * @param {number} casinoId 1..6
 * @param {{ midSentence?: boolean }} [opts] midSentence → leading "The" becomes "the" ("acquires the Sakura Tower")
 * @returns {string} e.g. "The Sakura Tower", "the Sakura Tower"
 */
export function casinoSentenceName(casinoId, opts = {}) {
  const s = CASINOS[casinoId - 1].sentenceName;
  return opts.midSentence && s.startsWith('The ') ? 'the' + s.slice(3) : s;
}

/** The fresh 10-bill money deck built every round (total $500k). */
export const MONEY_DECK = Object.freeze([90000, 80000, 70000, 60000, 50000, 50000, 40000, 30000, 20000, 10000]);

/** Event card ids. */
export const CARD = Object.freeze({
  MARKET_UP: 'marketUp',
  RENOVATION: 'renovation',
  EVENT_DAY: 'eventDay',
  GOLDEN_DIE: 'goldenDie',
  MARKET_DOWN: 'marketDown',
  AUCTION: 'auction',
  CASINO_ACQUIRED: 'casinoAcquired',
  NORMAL_DAY: 'normalDay',
});

/**
 * The 17-card High Stakes event deck. `text` may contain "{casino}".
 * `targetsCasino` = the card picks a random open casino.
 */
export const EVENT_CARDS = Object.freeze([
  Object.freeze({ id: CARD.MARKET_UP, title: 'Market Up', type: 'Market Up', copies: 2, targetsCasino: false,
    text: 'Bull market! All casinos gain +$10k on each money card.' }),
  Object.freeze({ id: CARD.RENOVATION, title: 'Renovation!', type: 'Casino Renovated', copies: 2, targetsCasino: true,
    text: '{casino} is renovated! Its total value is DOUBLED.' }),
  Object.freeze({ id: CARD.EVENT_DAY, title: 'Event Day!', type: 'Event Day', copies: 1, targetsCasino: true,
    text: "It's showtime! {casino}'s value is multiplied by 5!" }),
  Object.freeze({ id: CARD.GOLDEN_DIE, title: 'Golden Die', type: 'Golden Die', copies: 1, targetsCasino: false,
    text: 'Lady Luck smiles! You get a Golden Die on your next roll.' }),
  Object.freeze({ id: CARD.MARKET_DOWN, title: 'Market Down', type: 'Market Down', copies: 2, targetsCasino: false,
    text: 'Bear market! All casinos lose -$10k on each money card.' }),
  Object.freeze({ id: CARD.AUCTION, title: 'Auction!', type: 'Casino Auctioned', copies: 2, targetsCasino: true,
    text: '{casino} is auctioned off! Its total value is HALVED.' }),
  Object.freeze({ id: CARD.CASINO_ACQUIRED, title: 'Casino Acquired', type: 'Casino Acquired', copies: 2, targetsCasino: true,
    text: 'A mystery buyer acquires {casino}! It is closed for the round.' }),
  Object.freeze({ id: CARD.NORMAL_DAY, title: 'Market Unchanged', type: 'Normal Day', copies: 5, targetsCasino: false,
    text: 'A quiet day on the strip. The market holds steady.' }),
]);

export const EVENT_DECK_SIZE = 17;

/** Power ids. */
export const POWER = Object.freeze({
  BUY_CASINO: 'buyCasino',
  DICE_HEIST: 'diceHeist',
  DIRECTOR: 'director',
  SHIFT_BET: 'shiftBet',
});

/** Power panel copy (MASTER_PROMPT §3.4), in display order. */
export const POWERS = Object.freeze([
  Object.freeze({ id: POWER.BUY_CASINO, label: 'Buy Casino', condition: 'Roll a total of 30+ · pay half your dice' }),
  Object.freeze({ id: POWER.DICE_HEIST, label: 'Dice Heist', condition: 'Roll three 6s · free' }),
  Object.freeze({ id: POWER.DIRECTOR, label: 'Immunity', condition: 'Roll three 5s for Immunity · pay 2 dice' }),
  Object.freeze({ id: POWER.SHIFT_BET, label: 'Shift Bet', condition: 'Dice on all 6 casinos · pay 1 die' }),
]);

/** Event-card effects (§3.3). */
export const MARKET_STEP = 10000;
export const MARKET_DOWN_FLOOR = 10000;
export const RENOVATION_MULTIPLIER = 2;
export const EVENT_DAY_MULTIPLIER = 5;
export const AUCTION_DIVISOR = 2;

export const BUY_CASINO_MIN_SUM = 30;
export const DICE_HEIST_SIXES = 3;
/** Dice costs per power (Buy Casino = half the pool, rounded up). */
export const DIRECTOR_COST = 2;
export const SHIFT_BET_COST = 1;
export const DICE_HEIST_COST = 0;
export const DIRECTOR_FIVES = 3;

export const WAITING_FOR_FIRST_TURN = 'Waiting for the first turn.';
export const NO_PAYOUT_TEXT = 'No casino paid out this round.';
export const IMMUNITY_ACTIVE_TEXT = 'Immunity Active';
export const SHIFT_BET_UNLOCKED_TEXT = 'Shift Bet Unlocked';
export const CLOSED_BADGE_TEXT = 'ACQUIRED · new bets open';

export const PHASE = Object.freeze({ PLAYING: 'playing', ROUND_END: 'roundEnd', GAME_OVER: 'gameOver' });
export const STAGE = Object.freeze({ ROLL: 'roll', GOLDEN: 'golden', CHOOSE: 'choose' });

export const ACTION = Object.freeze({
  ROLL: 'ROLL',
  SET_GOLDEN: 'SET_GOLDEN',
  PLACE: 'PLACE',
  POWER: 'POWER',
  BUY_CASINO: 'BUY_CASINO',
  CONFIRM_NEXT_ROUND: 'CONFIRM_NEXT_ROUND',
});
