/**
 * STAKE NIGHTS DX rules engine: a pure, deterministic state machine.
 *
 *   createGame(config)            → state
 *   createGameWithEvents(config)  → { state, events }
 *   getLegalActions(state, pid?)  → action[]
 *   applyAction(state, action)    → { state, events, ok, error? }
 *
 * The engine never mutates its input. State is plain JSON. All randomness
 * comes from the mulberry32 state stored in `state.rng`.
 * See docs/ENGINE_API.md for the full contract.
 * @module engine/engine
 */
import {
  ACTION, CASINOS, CLOSED_BADGE_TEXT, DICE_PER_PLAYER, MAX_NAME_LENGTH, MAX_PLAYERS, MIN_PLAYERS, MODES,
  NO_PAYOUT_TEXT, PHASE, casinoSentenceName, PLAYER_COLORS, PLAYER_MARKERS, POWER, POWERS, ROUNDS, STAGE, WAITING_FOR_FIRST_TURN,
} from './constants.js';
import { normalizeSeed, rollDie } from './rng.js';
import { dealBills } from './deal.js';
import { buildEventDeck, drawAndResolveEvent } from './events.js';
import { resolveCasinoPayout } from './payout.js';
import { analyzeRoll, buyCasinoOptions, canAfford, heistTarget, heistTargets, placedDice, powerCost, powerQualifies, rollQualifies, shiftBetOptions } from './powers.js';
import { formatMoney, formatMoneyShort, joinNames } from './format.js';

export { formatMoney, formatMoneyShort, joinNames } from './format.js';
export { analyzeRoll, rollQualifies, placedDice, powerCost, powerQualifies, heistTargets, shiftBetOptions } from './powers.js';
export { resolveCasinoPayout } from './payout.js';
export { casinoSentenceName } from './constants.js';
export { marketDownBill } from './events.js';

export const ENGINE_VERSION = 1;
const BOT_DIFFICULTY_VALUES = ['easy', 'normal', 'sharp'];

function clone(value) {
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function isHighStakes(state) {
  return state.config.mode === MODES.HIGH_STAKES;
}

function casinoName(id) {
  return CASINOS[id - 1].name;
}

function playerById(state, id) {
  return state.players.find((p) => p.id === id) || null;
}

function diceWord(n) {
  return n === 1 ? '1 die' : n + ' dice';
}

/**
 * Validate and normalize a game config. Throws on invalid input.
 * @param {object} config
 * @returns {{ mode: string, seed: number, enableShiftBet: boolean, players: object[] }}
 */
export function normalizeConfig(config) {
  if (!config || typeof config !== 'object') throw new Error('createGame: config object required');
  const mode = config.mode === undefined ? MODES.CLASSIC : config.mode;
  if (mode !== MODES.CLASSIC && mode !== MODES.HIGH_STAKES) {
    throw new Error('createGame: mode must be "classic" or "highStakes"');
  }
  const players = Array.isArray(config.players) ? config.players : [];
  if (players.length < MIN_PLAYERS) throw new Error('createGame: at least 2 players are required');
  if (players.length > MAX_PLAYERS) throw new Error('createGame: at most 5 players are allowed');
  const ids = new Set();
  const normPlayers = players.map((p, i) => {
    const id = p && p.id !== undefined ? String(p.id) : 'p' + (i + 1);
    if (ids.has(id)) throw new Error('createGame: duplicate player id "' + id + '"');
    ids.add(id);
    const name = p && typeof p.name === 'string' ? p.name.trim() : '';
    if (name.length === 0) throw new Error('createGame: player ' + (i + 1) + ' needs a name');
    if (name.length > MAX_NAME_LENGTH) throw new Error('createGame: name "' + name + '" is longer than 12 characters');
    const isBot = Boolean(p.isBot);
    const difficulty = isBot ? (p.difficulty || 'easy') : null;
    if (isBot && !BOT_DIFFICULTY_VALUES.includes(difficulty)) {
      throw new Error('createGame: unknown bot difficulty "' + difficulty + '"');
    }
    const avatar = Number.isInteger(p.avatar) ? p.avatar : i;
    return { id, name, isBot, difficulty, avatar };
  });
  return {
    mode,
    seed: normalizeSeed(config.seed === undefined ? 1 : config.seed),
    enableShiftBet: true, // kept for older clients; Shift Bet is always on
    players: normPlayers,
  };
}

function freshTurn() {
  return { stage: STAGE.ROLL, roll: null, goldenIndex: null, goldenPending: false, heistFailed: false };
}

/** Round setup (§3.2): empty casinos, deal, reset dice and statuses, seat 1 starts. */
function startRound(draft, round, events) {
  draft.phase = PHASE.PLAYING;
  draft.round = round;
  const { casinoBills, leftover } = dealBills(draft);
  draft.casinos = CASINOS.map((c, i) => ({ id: c.id, name: c.name, sentenceName: c.sentenceName, bills: casinoBills[i], dice: {}, closed: false }));
  draft.leftoverBills = leftover;
  for (const p of draft.players) {
    p.dice = DICE_PER_PLAYER;
    p.roundMoney = 0;
    p.immunity = false;
    p.shiftBetUnlocked = false;
    p.confirmed = false;
  }
  draft.current = 0;
  draft.turn = freshTurn();
  draft.rollsThisRound = 0;
  draft.eventDeck = isHighStakes(draft) ? buildEventDeck(draft) : [];
  draft.lastEvent = null;
  draft.roundPayouts = [];
  draft.powerPayouts = [];
  draft.roundSummary = null;
  events.push({
    type: 'roundStarted',
    round,
    casinos: draft.casinos.map((c) => ({ id: c.id, bills: c.bills.slice() })),
    leftoverBills: leftover.slice(),
  });
  events.push({ type: 'turnStarted', playerId: draft.players[0].id, round });
}

/**
 * Create a new game, already in round 1, seat 1 to roll.
 * @param {object} config `{ mode, seed, enableShiftBet, players:[{id?, name, avatar?, isBot?, difficulty?}] }`
 * @returns {{ state: object, events: object[] }}
 * @throws {Error} on invalid config (player count, names, mode)
 */
export function createGameWithEvents(config) {
  const cfg = normalizeConfig(config);
  const draft = {
    version: ENGINE_VERSION,
    config: { mode: cfg.mode, seed: cfg.seed, enableShiftBet: true },
    rng: cfg.seed,
    phase: PHASE.PLAYING,
    round: 1,
    players: cfg.players.map((p, i) => ({
      id: p.id, seat: i + 1, name: p.name, color: PLAYER_COLORS[i], marker: PLAYER_MARKERS[i],
      avatar: p.avatar, isBot: p.isBot, difficulty: p.difficulty,
      dice: DICE_PER_PLAYER, money: 0, moneyCards: 0, roundMoney: 0,
      immunity: false, shiftBetUnlocked: false, confirmed: false,
    })),
    casinos: [],
    current: 0,
    turn: freshTurn(),
    rollsThisRound: 0,
    eventDeck: [],
    lastEvent: null,
    leftoverBills: [],
    roundPayouts: [],
    powerPayouts: [],
    roundSummary: null,
    history: [],
    result: null,
    actionCount: 0,
  };
  const events = [{
    type: 'gameStarted',
    mode: cfg.mode,
    players: draft.players.map((p) => ({ id: p.id, name: p.name, seat: p.seat, color: p.color })),
  }];
  startRound(draft, 1, events);
  return { state: draft, events };
}

/**
 * Create a new game. See {@link createGameWithEvents}.
 * @param {object} config
 * @returns {object} state
 */
export function createGame(config) {
  return createGameWithEvents(config).state;
}

// ---------------------------------------------------------------------------
// Legal actions
// ---------------------------------------------------------------------------

/** Whether the current player may use `power` right now (stage, condition, cost). */
function powerAllowed(state, power) {
  if (!isHighStakes(state)) return false;
  if (state.phase !== PHASE.PLAYING || state.turn.stage !== STAGE.CHOOSE) return false;
  return powerQualifies(state, power) && canAfford(state, power);
}

/**
 * List every action `applyAction` would accept right now.
 * @param {object} state
 * @param {string} [playerId] only actions for this player
 * @returns {object[]} actions, each with `type` and `playerId`
 */
export function getLegalActions(state, playerId) {
  const out = [];
  if (state.phase === PHASE.ROUND_END) {
    for (const p of state.players) {
      if (!p.confirmed) out.push({ type: ACTION.CONFIRM_NEXT_ROUND, playerId: p.id });
    }
  } else if (state.phase === PHASE.PLAYING) {
    const pid = state.players[state.current].id;
    const { stage, roll } = state.turn;
    if (stage === STAGE.ROLL) {
      out.push({ type: ACTION.ROLL, playerId: pid });
    } else if (stage === STAGE.GOLDEN) {
      for (let v = 1; v <= 6; v++) out.push({ type: ACTION.SET_GOLDEN, playerId: pid, value: v });
    } else if (stage === STAGE.CHOOSE) {
      const { counts } = analyzeRoll(roll);
      for (let v = 1; v <= 6; v++) if (counts[v] > 0) out.push({ type: ACTION.PLACE, playerId: pid, value: v });
      if (isHighStakes(state)) {
        if (powerAllowed(state, POWER.BUY_CASINO)) {
          for (const o of buyCasinoOptions(state)) out.push({ type: ACTION.BUY_CASINO, playerId: pid, casinoId: o.casinoId });
        }
        if (powerAllowed(state, POWER.DICE_HEIST)) {
          for (const t of heistTargets(state)) out.push({ type: ACTION.POWER, playerId: pid, power: POWER.DICE_HEIST, targetId: t.playerId });
        }
        if (powerAllowed(state, POWER.DIRECTOR) && !state.players[state.current].immunity) {
          out.push({ type: ACTION.POWER, playerId: pid, power: POWER.DIRECTOR });
        }
        if (powerAllowed(state, POWER.SHIFT_BET)) {
          for (const o of shiftBetOptions(state)) out.push({ type: ACTION.POWER, playerId: pid, power: POWER.SHIFT_BET, fromCasinoId: o.fromCasinoId, toCasinoId: o.toCasinoId });
        }
      }
    }
  }
  return playerId === undefined ? out : out.filter((a) => a.playerId === playerId);
}

// ---------------------------------------------------------------------------
// applyAction
// ---------------------------------------------------------------------------

function reject(state, error) {
  return { state, events: [], ok: false, error };
}

/**
 * Apply one action. Pure: returns a new state; the input is untouched.
 * Illegal actions return `{ ok:false, error, state:<same object>, events:[] }`.
 * @param {object} state
 * @param {{ type: string, playerId: string, value?: number, power?: string, casinoId?: number }} action
 * @returns {{ state: object, events: object[], ok: boolean, error?: string }}
 */
export function applyAction(state, action) {
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') {
    return reject(state, 'Malformed action');
  }
  if (state.phase === PHASE.GAME_OVER) return reject(state, 'The game is over');
  const actor = playerById(state, action.playerId);
  if (!actor) return reject(state, 'Unknown player');

  if (action.type === ACTION.CONFIRM_NEXT_ROUND) {
    if (state.phase !== PHASE.ROUND_END) return reject(state, 'Not at the end of a round');
    if (actor.confirmed) return reject(state, 'Already confirmed');
    return finish(state, (draft, events) => confirmNextRound(draft, draft.players[state.players.indexOf(actor)], events));
  }

  if (state.phase !== PHASE.PLAYING) return reject(state, 'Not in a turn');
  const current = state.players[state.current];
  if (actor.id !== current.id) return reject(state, 'Not your turn');
  const stage = state.turn.stage;

  switch (action.type) {
    case ACTION.ROLL:
      if (stage !== STAGE.ROLL) return reject(state, 'You already rolled');
      return finish(state, doRoll);
    case ACTION.SET_GOLDEN: {
      if (stage !== STAGE.GOLDEN) return reject(state, 'No Golden Die to set');
      const v = action.value;
      if (!Number.isInteger(v) || v < 1 || v > 6) return reject(state, 'Golden Die value must be 1 to 6');
      return finish(state, (d, e) => doSetGolden(d, v, e));
    }
    case ACTION.PLACE: {
      if (stage === STAGE.GOLDEN) return reject(state, 'Set the Golden Die first');
      if (stage !== STAGE.CHOOSE) return reject(state, 'Roll first');
      const v = action.value;
      if (!Number.isInteger(v) || v < 1 || v > 6) return reject(state, 'Value must be 1 to 6');
      if (!state.turn.roll.includes(v)) return reject(state, 'That value is not in your roll');
      return finish(state, (d, e) => doPlace(d, v, e));
    }
    case ACTION.POWER: {
      if (!isHighStakes(state)) return reject(state, 'Powers are only in High Stakes');
      if (stage === STAGE.GOLDEN) return reject(state, 'Set the Golden Die first');
      if (stage !== STAGE.CHOOSE) return reject(state, 'Roll first');
      const power = action.power;
      if (power === POWER.BUY_CASINO) return reject(state, 'Use BUY_CASINO with a casinoId');
      if (![POWER.DICE_HEIST, POWER.DIRECTOR, POWER.SHIFT_BET].includes(power)) return reject(state, 'Unknown power');
      if (!powerQualifies(state, power)) {
        return reject(state, power === POWER.SHIFT_BET ? 'Shift Bet needs your dice on all 6 casinos' : 'Your roll does not qualify for that power');
      }
      if (!canAfford(state, power)) return reject(state, 'Not enough dice to pay for that power');
      if (power === POWER.DIRECTOR && current.immunity) return reject(state, 'You already have Immunity');
      if (power === POWER.DICE_HEIST) {
        const target = playerById(state, action.targetId);
        if (!target || target.id === current.id) return reject(state, 'Pick another player to rob');
        if (target.dice < 1) return reject(state, 'That player has no dice left to steal');
      }
      if (power === POWER.SHIFT_BET) {
        const f = action.fromCasinoId; const t = action.toCasinoId;
        if (!Number.isInteger(f) || f < 1 || f > 6 || !Number.isInteger(t) || t < 1 || t > 6) return reject(state, 'Unknown casino');
        if (f === t) return reject(state, 'Pick two different casinos');
        if (!(state.casinos[f - 1].dice[current.id] > 0)) return reject(state, 'You have no dice on that casino');
      }
      return finish(state, (d, e) => doPower(d, action, e));
    }
    case ACTION.BUY_CASINO: {
      if (!isHighStakes(state)) return reject(state, 'Buy Casino is only in High Stakes');
      if (stage === STAGE.GOLDEN) return reject(state, 'Set the Golden Die first');
      if (stage !== STAGE.CHOOSE) return reject(state, 'Roll first');
      if (!rollQualifies(POWER.BUY_CASINO, state.turn.roll)) return reject(state, 'Buy Casino needs a roll total of 30+');
      if (!canAfford(state, POWER.BUY_CASINO)) return reject(state, 'Not enough dice to pay for that power');
      const cid = action.casinoId;
      if (!Number.isInteger(cid) || cid < 1 || cid > 6) return reject(state, 'Unknown casino');
      const casino = state.casinos[cid - 1];
      if (casino.closed) return reject(state, 'That casino is closed (acquired)');
      if (casino.bills.length === 0) return reject(state, 'That casino has no bills left');
      return finish(state, (d, e) => doBuyCasino(d, cid, e));
    }
    default:
      return reject(state, 'Unknown action type');
  }
}

function finish(state, mutate) {
  const draft = clone(state);
  const events = [];
  mutate(draft, events);
  draft.actionCount += 1;
  return { state: draft, events, ok: true };
}

function doRoll(draft, events) {
  const player = draft.players[draft.current];
  if (isHighStakes(draft) && draft.rollsThisRound > 0) {
    drawAndResolveEvent(draft, player, events);
  }
  draft.rollsThisRound += 1;
  const roll = [];
  for (let i = 0; i < player.dice; i++) roll.push(rollDie(draft));
  let goldenIndex = null;
  if (draft.turn.goldenPending) {
    goldenIndex = roll.length - 1;
    roll[goldenIndex] = null;
    draft.turn.goldenPending = false;
  }
  draft.turn.roll = roll;
  draft.turn.goldenIndex = goldenIndex;
  draft.turn.heistFailed = false;
  draft.turn.stage = goldenIndex === null ? STAGE.CHOOSE : STAGE.GOLDEN;
  events.push({ type: 'rolled', playerId: player.id, dice: roll.slice(), goldenIndex });
}

function doSetGolden(draft, value, events) {
  const player = draft.players[draft.current];
  draft.turn.roll[draft.turn.goldenIndex] = value;
  draft.turn.stage = STAGE.CHOOSE;
  events.push({ type: 'goldenSet', playerId: player.id, value, dice: draft.turn.roll.slice() });
}

function doPlace(draft, value, events) {
  const player = draft.players[draft.current];
  const count = draft.turn.roll.filter((v) => v === value).length;
  const casino = draft.casinos[value - 1];
  casino.dice[player.id] = (casino.dice[player.id] || 0) + count;
  player.dice -= count;
  events.push({
    type: 'placed', playerId: player.id, value, casinoId: casino.id, count,
    casinoTotal: casino.dice[player.id], diceLeft: player.dice,
    text: player.name + ' placed ' + diceWord(count) + ' on ' + casino.name,
  });
  endTurn(draft, events);
}

/** Pay a power's dice cost from the pool; the rest of the roll goes back to the pool. */
function payCost(draft, player, power) {
  const cost = powerCost(power, player.dice);
  player.dice -= cost;
  return cost;
}

function doPower(draft, action, events) {
  const power = action.power;
  const player = draft.players[draft.current];
  const spent = payCost(draft, player, power);
  if (power === POWER.DICE_HEIST) {
    const targetPlayer = playerById(draft, action.targetId);
    targetPlayer.dice -= 1;
    player.dice += 1;
    const text = 'Dice Heist! ' + player.name + ' stole a die from ' + targetPlayer.name + '!';
    events.push({ type: 'powerUsed', playerId: player.id, power, spent, text });
    events.push({ type: 'diceHeist', playerId: player.id, targetId: targetPlayer.id, text });
  } else if (power === POWER.DIRECTOR) {
    player.immunity = true;
    const text = 'Immunity! ' + player.name + ' paid ' + diceWord(spent) + ' to dodge the next event!';
    events.push({ type: 'powerUsed', playerId: player.id, power, spent, text });
    events.push({ type: 'immunityGained', playerId: player.id });
  } else if (power === POWER.SHIFT_BET) {
    const from = draft.casinos[action.fromCasinoId - 1];
    const to = draft.casinos[action.toCasinoId - 1];
    const count = from.dice[player.id] || 0;
    delete from.dice[player.id];
    to.dice[player.id] = (to.dice[player.id] || 0) + count;
    const text = 'Shift Bet! ' + player.name + ' moved ' + diceWord(count) + ' from ' + casinoSentenceName(from.id, { midSentence: true }) + ' to ' + casinoSentenceName(to.id, { midSentence: true }) + '!';
    events.push({ type: 'powerUsed', playerId: player.id, power, spent, text });
    events.push({ type: 'shiftBet', playerId: player.id, fromCasinoId: from.id, toCasinoId: to.id, count, text });
  }
  endTurn(draft, events);
}

function doBuyCasino(draft, casinoId, events) {
  const player = draft.players[draft.current];
  const casino = draft.casinos[casinoId - 1];
  const amount = casino.bills.shift();
  player.money += amount;
  player.roundMoney += amount;
  draft.powerPayouts.push({ casinoId, playerId: player.id, amount });
  const spent = payCost(draft, player, POWER.BUY_CASINO);
  const text = 'Casino Bought! ' + player.name + ' bought out ' + casinoSentenceName(casinoId, { midSentence: true }) + ' for ' + formatMoneyShort(amount) + '!';
  events.push({ type: 'powerUsed', playerId: player.id, power: POWER.BUY_CASINO, spent, text });
  events.push({ type: 'casinoBought', playerId: player.id, casinoId, amount, text });
  endTurn(draft, events);
}

/** End the current turn: pass clockwise, skipping players with 0 dice; end the round if nobody has dice. */
function endTurn(draft, events) {
  const player = draft.players[draft.current];
  events.push({ type: 'turnEnded', playerId: player.id, diceLeft: player.dice });
  draft.turn = freshTurn();
  const n = draft.players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (draft.current + step) % n;
    if (draft.players[idx].dice > 0) {
      draft.current = idx;
      events.push({ type: 'turnStarted', playerId: draft.players[idx].id, round: draft.round });
      return;
    }
  }
  endRound(draft, events);
}

function endRound(draft, events) {
  events.push({ type: 'roundEnded', round: draft.round });
  const casinoResults = [];
  for (const casino of draft.casinos) {
    const contenders = draft.players
      .filter((p) => (casino.dice[p.id] || 0) > 0)
      .map((p) => ({ playerId: p.id, count: casino.dice[p.id] }))
      .sort((a, b) => b.count - a.count);
    const { steps, awards, discarded } = resolveCasinoPayout(casino.bills, contenders);
    for (const award of awards) {
      const p = playerById(draft, award.playerId);
      p.money += award.amount;
      p.roundMoney += award.amount;
      p.moneyCards += 1;
      draft.roundPayouts.push({ casinoId: casino.id, playerId: p.id, amount: award.amount });
    }
    const result = {
      type: 'payoutCasino', casinoId: casino.id, name: casino.name, closed: casino.closed,
      bills: casino.bills.slice(), contenders, steps, discarded,
    };
    casinoResults.push(result);
    events.push(result);
  }
  const nameOf = (id) => playerById(draft, id).name;
  const summary = {
    round: draft.round,
    title: 'Round ' + draft.round + ' of ' + ROUNDS + ' complete',
    rows: draft.players.map((p) => ({ playerId: p.id, name: p.name, thisRound: p.roundMoney, total: p.money })),
    payouts: draft.roundPayouts.map((x) => ({
      ...x, text: casinoName(x.casinoId) + ' paid ' + nameOf(x.playerId) + ' ' + formatMoney(x.amount),
    })),
    payoutEmptyText: draft.roundPayouts.length === 0 ? NO_PAYOUT_TEXT : null,
    powerPayouts: draft.powerPayouts.map((x) => ({
      ...x, text: nameOf(x.playerId) + ' took ' + formatMoney(x.amount) + ' from ' + casinoName(x.casinoId),
    })),
    casinoResults: casinoResults.map(({ type, ...rest }) => rest),
  };
  draft.roundSummary = summary;
  draft.history.push(summary);
  draft.phase = PHASE.ROUND_END;
  events.push({ type: 'roundSummary', summary });
  if (draft.round >= ROUNDS) {
    draft.phase = PHASE.GAME_OVER;
    draft.result = computeResult(draft.players);
    events.push({ type: 'gameOver', result: draft.result });
  }
}

function confirmNextRound(draft, player, events) {
  player.confirmed = true;
  const waitingFor = draft.players.filter((p) => !p.confirmed).map((p) => p.id);
  events.push({ type: 'confirmed', playerId: player.id, waitingFor });
  if (waitingFor.length === 0) startRound(draft, draft.round + 1, events);
}

/**
 * Final standings (§3.2 "Game end"): money desc, then money cards desc;
 * identical (money, cards) share a rank and share the win.
 * @param {object[]} players state players
 * @returns {{ standings: object[], winners: string[], banner: string, tiebreakNote: string|null }}
 */
export function computeResult(players) {
  const sorted = players
    .map((p) => ({ playerId: p.id, name: p.name, seat: p.seat, money: p.money, moneyCards: p.moneyCards }))
    .sort((a, b) => b.money - a.money || b.moneyCards - a.moneyCards || a.seat - b.seat);
  const standings = [];
  sorted.forEach((row, i) => {
    const prev = standings[i - 1];
    const rank = prev && prev.money === row.money && prev.moneyCards === row.moneyCards ? prev.rank : i + 1;
    standings.push({ rank, playerId: row.playerId, name: row.name, money: row.money, moneyCards: row.moneyCards, winner: rank === 1 });
  });
  const winnerRows = standings.filter((s) => s.winner);
  const winners = winnerRows.map((s) => s.playerId);
  // Grammar: the human seat is named "You" → "You win!", everyone else "Bea wins!".
  const wins = (name) => (/^you$/i.test(String(name).trim()) ? ' win' : ' wins');
  const banner = winnerRows.length === 1
    ? winnerRows[0].name + wins(winnerRows[0].name) + '!'
    : "It's a tie. " + joinNames(winnerRows.map((s) => s.name)) + ' share the win';
  let tiebreakNote = null;
  if (winnerRows.length === 1) {
    const top = winnerRows[0];
    const runnerUp = standings.find((s) => !s.winner && s.money === top.money);
    if (runnerUp) tiebreakNote = top.name + wins(top.name) + ' on money cards (' + top.moneyCards + ' to ' + runnerUp.moneyCards + ')';
  }
  return { standings, winners, banner, tiebreakNote };
}

// ---------------------------------------------------------------------------
// UI helpers (read-only)
// ---------------------------------------------------------------------------

/**
 * Power panel status for the current state (High Stakes). Classic → all hidden.
 * @param {object} state
 * @returns {{ power: string, label: string, condition: string, qualifies: boolean, enabled: boolean, hidden: boolean }[]}
 */
export function getPowerStatus(state) {
  const hs = isHighStakes(state);
  const inRoll = state.phase === PHASE.PLAYING && state.turn.roll !== null;
  const choosing = state.phase === PHASE.PLAYING && state.turn.stage === STAGE.CHOOSE;
  return POWERS.map((p) => {
    const hidden = !hs;
    const qualifies = hs && inRoll && powerQualifies(state, p.id);
    const me = state.phase === PHASE.PLAYING ? state.players[state.current] : null;
    const cost = me ? powerCost(p.id, me.dice) : 0;
    const affordable = !!me && me.dice >= cost;
    let enabled = !hidden && choosing && qualifies && affordable;
    if (enabled && p.id === POWER.DICE_HEIST && heistTargets(state).length === 0) enabled = false;
    if (enabled && p.id === POWER.DIRECTOR && me.immunity) enabled = false;
    if (enabled && p.id === POWER.BUY_CASINO && buyCasinoOptions(state).length === 0) enabled = false;
    return { power: p.id, label: p.label, condition: p.condition, qualifies, enabled, hidden, cost, affordable };
  });
}

/**
 * Buy Casino chooser entries: open casinos with ≥1 bill, labelled by top bill.
 * @param {object} state
 * @returns {{ casinoId: number, name: string, topBill: number }[]}
 */
export function getBuyCasinoOptions(state) {
  return buyCasinoOptions(state);
}

/**
 * Who a Dice Heist by the current player would target.
 * @param {object} state
 * @returns {{ playerId: string, placed: number, pool: number, wouldFail: boolean } | null}
 */
export function getHeistTarget(state) {
  if (state.phase !== PHASE.PLAYING) return null;
  return heistTarget(state);
}

/** Dice Heist chooser: other players with ≥1 die in their pool. */
export function getHeistTargets(state) {
  if (state.phase !== PHASE.PLAYING) return [];
  return heistTargets(state);
}

/** Shift Bet chooser: legal (from, to) casino moves for the current player. */
export function getShiftBetOptions(state) {
  if (state.phase !== PHASE.PLAYING) return [];
  return shiftBetOptions(state);
}

/**
 * Hover preview for placing `value` from the current roll.
 * standing compares the current player's new count to every other player's count there.
 * @param {object} state
 * @param {number} value 1..6
 * @returns {{ casinoId: number, name: string, count: number, newCount: number, standing: 'lead'|'tie'|'trail' } | null}
 */
export function previewPlacement(state, value) {
  if (state.phase !== PHASE.PLAYING || !state.turn.roll) return null;
  const count = state.turn.roll.filter((v) => v === value).length;
  if (count === 0) return null;
  const me = state.players[state.current];
  const casino = state.casinos[value - 1];
  const newCount = (casino.dice[me.id] || 0) + count;
  let best = 0;
  for (const [pid, n] of Object.entries(casino.dice)) if (pid !== me.id && n > best) best = n;
  const standing = newCount > best ? 'lead' : newCount === best ? 'tie' : 'trail';
  return { casinoId: value, name: casino.name, count, newCount, standing };
}

/**
 * "Waiting for Bob, Carol…" during the round-end confirmation, or null.
 * @param {object} state
 * @returns {string|null}
 */
export function waitingText(state) {
  if (state.phase !== PHASE.ROUND_END) return null;
  const names = state.players.filter((p) => !p.confirmed).map((p) => p.name);
  if (names.length === 0) return null;
  return 'Waiting for ' + names.join(', ') + '…';
}

/**
 * Event panel line: "Renovation! The Sakura Tower is renovated! ... (Drawn by Alice)" or the
 * round-start text "Waiting for the first turn...".
 * @param {object} state
 * @returns {string}
 */
export function lastEventDisplay(state) {
  const e = state.lastEvent;
  if (!e) return WAITING_FOR_FIRST_TURN;
  const drawer = playerById(state, e.drawnBy);
  return e.title + ' ' + e.text + ' (Drawn by ' + (drawer ? drawer.name : e.drawnBy) + ')';
}

/**
 * Active Powers panel lines for a player ("Immunity Active", "Shift Bet Unlocked").
 * @param {object} state
 * @param {string} playerId
 * @returns {string[]}
 */
export function activePowers(state, playerId) {
  const p = playerById(state, playerId);
  if (!p) return [];
  const out = [];
  if (p.immunity) out.push('Immunity Active');
  
  return out;
}

/**
 * Badge text for a casino ("ACQUIRED · new bets open" when closed, Q2 faithful) or null.
 * @param {object} casino
 * @returns {string|null}
 */
export function casinoBadge(casino) {
  return casino.closed ? CLOSED_BADGE_TEXT : null;
}

/**
 * The current player object, or null outside a turn.
 * @param {object} state
 * @returns {object|null}
 */
export function currentPlayer(state) {
  return state.phase === PHASE.PLAYING ? state.players[state.current] : null;
}
