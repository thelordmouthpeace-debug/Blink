/**
 * BLINK · Static position evaluation (always from the AI's own perspective).
 *
 * The evaluation scores a WHOT position for `me` using strategic factors:
 *  - the race (how many cards I hold vs each opponent — the dominant factor),
 *  - hand flexibility (distinct shapes/numbers keep future plays alive),
 *  - retained control cards (Hold On, Pick Two, Pick Three, Suspension, General Market, Whot),
 *  - deadwood risk (points still in hand, stars count double),
 *  - tempo and playability of the side to move,
 *  - pick-stack / Goje pressure,
 *  - danger when an opponent is about to go out.
 *
 * The heuristic is designed to be fast: O(hand) with no allocations.
 */

import { CARD_KIND, CARD_NUMBER, SHAPES, cardPoints } from '../game/cards';
import { canPlayCard, stackNumber, type GameState } from '../game/rules';

export const MATE = 100000;

export interface EvalWeights {
  /** Race weight per card of difference against the closest opponent. */
  race: number;
  /** Extra weight per card of difference against the average opponent. */
  avgRace: number;
  /** Value of holding a distinct shape. */
  shapeFlex: number;
  /** Value of holding a distinct number. */
  numberFlex: number;
  /** Value of a numbered control card kept in hand. */
  control: number;
  /** Extra value of a Whot card kept in hand (flexible wild). */
  wild: number;
  /** Risk penalty per 10 points of deadwood still held. */
  heavy: number;
  /** Value per immediately playable card for the side to move. */
  playable: number;
  /** Tempo value of having the move. */
  tempo: number;
  /** Value of going out on the next move (beyond the search horizon). */
  winNext: number;
  /** Penalty per card of an unanswered pick stack. */
  stackPenalty: number;
  /** Penalty for an unanswered Goje demand. */
  gojePenalty: number;
  /** Extra danger per missing card when an opponent holds 1-2 cards. */
  nearWin: number;
}

export const EVAL_WEIGHTS: EvalWeights = {
  race: 46,
  avgRace: 6,
  shapeFlex: 3.2,
  numberFlex: 1.4,
  control: 2.2,
  wild: 4.5,
  heavy: 0.8,
  playable: 2.6,
  tempo: 6,
  winNext: 180,
  stackPenalty: 44,
  gojePenalty: 30,
  nearWin: 10,
};

const SHAPE_INDEX: Record<string, number> = {
  circle: 0,
  triangle: 1,
  cross: 2,
  square: 3,
  star: 4,
};

/** Number of cards in `player`'s hand that are currently legal to play. */
export function countPlayable(state: GameState, player: number): number {
  let n = 0;
  for (const c of state.players[player].hand) if (canPlayCard(state, c)) n++;
  return n;
}

/**
 * Evaluate `state` for `me`. Positive = good for me.
 * Terminal positions return ±MATE; `checkUp` is treated as a win for the
 * player who went out (both sides are assumed to declare Check Up correctly).
 */
export function evaluate(state: GameState, me: number, w: EvalWeights = EVAL_WEIGHTS): number {
  if (state.phase === 'ended' || state.phase === 'checkUp') {
    const winner = state.phase === 'ended' ? state.winner : state.checkUpFor;
    return winner === me ? MATE : -MATE;
  }

  const players = state.players;
  const my = players[me].hand;
  const myLen = my.length;

  let minOpp = Number.POSITIVE_INFINITY;
  let sumOpp = 0;
  let opponents = 0;
  for (let i = 0; i < players.length; i++) {
    if (i === me) continue;
    const len = players[i].hand.length;
    if (len < minOpp) minOpp = len;
    sumOpp += len;
    opponents++;
  }
  if (opponents === 0) return 0;
  const oppAvg = sumOpp / opponents;

  let score = w.race * (minOpp - myLen) + w.avgRace * (oppAvg - myLen);

  // Hand structure (allocation-free masks).
  let shapeMask = 0;
  let numberMask = 0;
  let distinctShapes = 0;
  let distinctNumbers = 0;
  let control = 0;
  let wild = 0;
  let points = 0;

  for (let i = 0; i < myLen; i++) {
    const c = my[i];
    const kind = CARD_KIND[c];
    const num = CARD_NUMBER[c];
    if (kind !== 'whot') {
      const bit = 1 << SHAPE_INDEX[kind];
      if ((shapeMask & bit) === 0) {
        shapeMask |= bit;
        distinctShapes++;
      }
    }
    const nbit = 1 << num;
    if ((numberMask & nbit) === 0) {
      numberMask |= nbit;
      distinctNumbers++;
    }
    if (kind === 'whot') wild++;
    else if (num === 1 || num === 2 || num === 5 || num === 8 || num === 14) control++;
    points += cardPoints(c);
  }

  score += w.shapeFlex * distinctShapes + w.numberFlex * distinctNumbers;
  score += w.control * control + w.wild * wild;
  score -= w.heavy * (points / 10);

  // Tempo and dynamic terms for the side to move.
  if (state.turn === me) {
    score += w.tempo;
    const playable = countPlayable(state, me);
    score += w.playable * playable;
    if (myLen === 1 && playable > 0) score += w.winNext;
    if (state.drawStack > 0) {
      let canDefend = false;
      for (const c of my) {
        if (CARD_NUMBER[c] === stackNumber(state.drawStackType ?? 2)) {
          canDefend = true;
          break;
        }
      }
      if (!canDefend) score -= w.stackPenalty * state.drawStack;
    }
    if (state.gojeNumber !== null) {
      let canAnswer = false;
      for (const c of my) {
        if (CARD_NUMBER[c] === state.gojeNumber || CARD_KIND[c] === 'whot') {
          canAnswer = true;
          break;
        }
      }
      if (!canAnswer) score -= w.gojePenalty;
    }
  } else {
    const opp = players[state.turn];
    const oh = opp.hand;
    const playable = countPlayable(state, state.turn);
    score -= w.tempo;
    score -= w.playable * playable;
    if (oh.length === 1 && playable > 0) score -= w.winNext;
    if (state.drawStack > 0) {
      let canDefend = false;
      for (const c of oh) {
        if (CARD_NUMBER[c] === stackNumber(state.drawStackType ?? 2)) {
          canDefend = true;
          break;
        }
      }
      if (!canDefend) score += w.stackPenalty * state.drawStack;
    }
    if (state.gojeNumber !== null) {
      let canAnswer = false;
      for (const c of oh) {
        if (CARD_NUMBER[c] === state.gojeNumber || CARD_KIND[c] === 'whot') {
          canAnswer = true;
          break;
        }
      }
      if (!canAnswer) score += w.gojePenalty;
    }
    for (let i = 0; i < players.length; i++) {
      if (i === me) continue;
      const len = players[i].hand.length;
      if (len <= 2) score -= w.nearWin * (3 - len);
    }
  }

  return score;
}

/** Sanity helper used by tests: number of cards of each shape held. */
export function shapeHolding(hand: readonly number[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of SHAPES) out[s] = 0;
  for (const c of hand) {
    const k = CARD_KIND[c];
    if (k !== 'whot') out[k]++;
  }
  return out;
}
