/**
 * Build search states from public observations + sampled hidden hands.
 * The AI search operates ONLY on these determinizations.
 */

import type { GameState, Observation, PlayerState } from '../game/rules';
import type { Determinization } from './belief';

export function buildStateFromObservation(obs: Observation, det: Determinization): GameState {
  const players: PlayerState[] = obs.handCounts.map((_, id) => ({
    id,
    name: id === obs.me ? 'Me' : `Opponent ${id}`,
    isAI: id !== obs.me,
    hand: id === obs.me ? [...obs.myHand] : [...(det.hands[id] ?? [])],
  }));

  return {
    rules: { ...obs.rules },
    players,
    drawPile: [...det.drawPile],
    discard: [...obs.discard],
    activeCard: obs.activeCard,
    calledShape: obs.calledShape,
    gojeNumber: obs.gojeNumber,
    turn: obs.turn,
    direction: obs.direction,
    drawStack: obs.drawStack,
    drawStackType: obs.drawStackType,
    phase: 'playing',
    winner: null,
    checkUpFor: null,
    checkUpNextTurn: null,
    signals: [],
    plays: [],
    turnSeq: obs.turnSeq,
    rngState: 1,
    startPlayer: obs.turn,
    drawnCount: obs.handCounts.map(() => 0),
    trigger: 'resume',
  };
}

/** State used only for legality checks on public info (opponent hands intentionally empty). */
export function publicStateFor(obs: Observation): GameState {
  const hands: number[][] = obs.handCounts.map(() => []);
  hands[obs.me] = [...obs.myHand];
  return buildStateFromObservation(obs, { hands, drawPile: [] });
}
