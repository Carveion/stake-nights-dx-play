/**
 * Replays: a game is fully reproducible from `{ config, actions[] }`.
 * @module engine/replay
 */
import { applyAction, createGameWithEvents } from './engine.js';

/**
 * Rebuild a game by applying recorded actions to a fresh game.
 * @param {{ config: object, actions: object[] }} replay
 * @returns {{ state: object, events: object[] }} final state and the full event log
 * @throws {Error} if any recorded action is rejected
 */
export function replayGame(replay) {
  const created = createGameWithEvents(replay.config);
  let state = created.state;
  const events = created.events.slice();
  replay.actions.forEach((action, i) => {
    const res = applyAction(state, action);
    if (!res.ok) throw new Error('Replay action #' + i + ' rejected: ' + res.error);
    state = res.state;
    for (const e of res.events) events.push(e);
  });
  return { state, events };
}

/**
 * Record helper: wraps a game so every accepted action is appended to a log.
 * @param {object} config
 * @returns {{ state: object, actions: object[], apply: (action: object) => object }}
 */
export function createRecorder(config) {
  const rec = {
    state: createGameWithEvents(config).state,
    actions: [],
    apply(action) {
      const res = applyAction(rec.state, action);
      if (res.ok) {
        rec.state = res.state;
        rec.actions.push(JSON.parse(JSON.stringify(action)));
      }
      return res;
    },
  };
  return rec;
}
