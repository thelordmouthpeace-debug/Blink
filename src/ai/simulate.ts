/**
 * Build search states from public observations + sampled hidden hands.
 * The AI search operates ONLY on these determinizations.
 */

import { legalPlays, type GameState, type Move, type Observation, type PlayerState } from '../game/rules';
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

/**
 * All legal decisions available to the AI right now, derived from public information only.
 * Whot cards are expanded into one move per shape call; Goje variants are included.
 */
export function legalMovesFromObservation(obs: Observation): Move[] {
  if (obs.phase !== 'playing' || obs.turn !== obs.me) return [];
  const state = publicStateFor(obs);
  return legalPlays(state, obs.me);
}
