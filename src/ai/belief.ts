/**
 * BLINK · Opponent belief model & card tracking.
 *
 * The AI never sees hidden cards. It keeps a public-information belief:
 *  - which cards are still unseen (deck minus own hand minus face-up discard),
 *  - which unseen cards are more or less likely to sit in each opponent's hand,
 *    based on forced-draw signals ("you drew on Triangle twice") with recency decay,
 *  - observed playing patterns (revealed plays, Whot calls, control-card usage),
 *  - weighted determinizations (samples of plausible opponent hands) for search.
 *
 * All reasoning is probabilistic; nothing pretends to know hidden cards.
 */

import { CARD_KIND, CARD_NUMBER, DECK_SIZE, SHAPES, type Shape } from '../game/cards';
import { stackNumber, type Observation, type Signal } from '../game/rules';
import type { Rng } from './random';

type ShapeCounts = Record<Shape, number>;

function zeroShapes(): ShapeCounts {
  return { circle: 0, triangle: 0, cross: 0, square: 0, star: 0 };
}

export interface OpponentBelief {
  player: number;
  handSize: number;
  /** Per-card likelihood weight (0..1). Cards outside the unseen pool have weight 0. */
  weights: number[];
  /** Estimated probability (0..1) that this player holds each card. */
  probs: number[];
  expByShape: ShapeCounts;
  expWhot: number;
  /** Expected count held, indexed by card number 1..20. */
  expByNumber: number[];
  /** Expected number of cards this player can legally play right now. */
  expPlayable: number;
  /** Human-readable inferences from public history. */
  patterns: string[];
}

export interface Belief {
  unseen: number[];
  byShape: ShapeCounts;
  /** Unseen card counts indexed by number 1..20. */
  byNumber: number[];
  whot: number;
  opponents: OpponentBelief[];
}

/** Can this card be played right now, given only public information? */
export function playableFromObservation(obs: Observation, cardId: number): boolean {
  if (obs.drawStack > 0) return CARD_NUMBER[cardId] === stackNumber(obs.drawStackType ?? 2);
  if (obs.gojeNumber !== null) {
    return CARD_NUMBER[cardId] === obs.gojeNumber || CARD_KIND[cardId] === 'whot';
  }
  const kind = CARD_KIND[cardId];
  if (kind === 'whot') return true;
  const activeKind = CARD_KIND[obs.activeCard];
  if (activeKind === 'whot') return kind === obs.calledShape;
  return kind === activeKind || CARD_NUMBER[cardId] === CARD_NUMBER[obs.activeCard];
}

/** Would `cardId` have been excluded by a forced signal (i.e. the player could not answer)? */
export function matchesExcludedSignal(signal: Signal, cardId: number): boolean {
  const kind = CARD_KIND[cardId];
  const num = CARD_NUMBER[cardId];
  if (signal.reason === 'pickStack') return num === stackNumber(signal.stackType ?? 2);
  if (signal.reason === 'goje') return num === signal.gojeNumber || kind === 'whot';
  // 'noMatch': legal cards were shape-match OR number-match OR Whot
  return kind === 'whot' || (signal.shape !== null && kind === signal.shape) || (signal.number !== null && num === signal.number);
}

function drawsSince(obs: Observation, player: number, turnSeq: number): number {
  let drawn = 0;
  for (const rec of obs.plays) {
    if (rec.turnSeq <= turnSeq) continue;
    if (rec.player !== player) continue;
    if (rec.kind === 'draw' || rec.kind === 'penalty') drawn += rec.drawn ?? 0;
  }
  return drawn;
}

/**
 * Recency/decay factor for forced evidence: a player who has drawn cards since
 * the failed answer may well have picked up an answer, so the exclusion softens.
 */
function evidenceDiscount(drawsAfter: number): number {
  return Math.min(1, 0.06 * Math.pow(2, drawsAfter));
}

export function buildBelief(obs: Observation): Belief {
  const seen = new Uint8Array(DECK_SIZE);
  for (const c of obs.myHand) seen[c] = 1;
  for (const c of obs.discard) seen[c] = 1;
  const unseen: number[] = [];
  for (let c = 0; c < DECK_SIZE; c++) if (!seen[c]) unseen.push(c);

  const byShape = zeroShapes();
  const byNumber: number[] = new Array(21).fill(0);
  let whot = 0;
  for (const c of unseen) {
    const kind = CARD_KIND[c];
    if (kind === 'whot') whot++;
    else byShape[kind]++;
    byNumber[CARD_NUMBER[c]]++;
  }

  // Revealed plays per player (public): shape frequencies, Whot calls, control usage.
  const revealed: Record<number, { counts: ShapeCounts; total: number; calls: ShapeCounts; control: number }> = {};
  for (let p = 0; p < obs.playersCount; p++) {
    revealed[p] = { counts: zeroShapes(), total: 0, calls: zeroShapes(), control: 0 };
  }
  for (const rec of obs.plays) {
    if (rec.kind !== 'play' || rec.cardId === undefined) continue;
    const r = revealed[rec.player];
    if (!r) continue;
    r.total++;
    const kind = CARD_KIND[rec.cardId];
    if (kind === 'whot') {
      if (rec.call) r.calls[rec.call]++;
    } else {
      r.counts[kind]++;
    }
    const num = CARD_NUMBER[rec.cardId];
    if (num === 1 || num === 2 || num === 5 || num === 8 || num === 14 || kind === 'whot') r.control++;
  }

  const opponents: OpponentBelief[] = [];
  for (let p = 0; p < obs.playersCount; p++) {
    if (p === obs.me) continue;

    const weights = new Array<number>(DECK_SIZE).fill(0);
    for (const c of unseen) weights[c] = 1;

    // Forced-draw evidence, applied chronologically with recency decay.
    const forced = obs.signals.filter((s) => s.player === p && s.forced);
    const failedShapes: Record<string, number> = {};
    const failedNumbers: Record<string, number> = {};
    for (const s of forced) {
      const d = evidenceDiscount(drawsSince(obs, p, s.turnSeq));
      if (d >= 0.999) continue;
      for (const c of unseen) {
        if (matchesExcludedSignal(s, c)) weights[c] *= d;
      }
      if (d < 0.5) {
        if (s.reason === 'noMatch' && s.shape) failedShapes[s.shape] = (failedShapes[s.shape] ?? 0) + 1;
        if (s.reason === 'noMatch' && s.number) failedNumbers[String(s.number)] = (failedNumbers[String(s.number)] ?? 0) + 1;
        if (s.reason === 'pickStack' && s.stackType) {
          const failureNumber = String(stackNumber(s.stackType));
          failedNumbers[failureNumber] = (failedNumbers[failureNumber] ?? 0) + 1;
        }
        if (s.reason === 'goje' && s.gojeNumber) failedNumbers[String(s.gojeNumber)] = (failedNumbers[String(s.gojeNumber)] ?? 0) + 1;
      }
    }

    // "General market / voluntary draw" events: soft signal that the player was short of answers.
    // (Recorded as non-forced signals only when a draw happened with legal plays available.)

    let z = 0;
    for (const c of unseen) z += weights[c];
    if (z < 1e-9) {
      for (const c of unseen) weights[c] = 1;
      z = unseen.length || 1;
    }

    const h = obs.handCounts[p];
    const probs = new Array<number>(DECK_SIZE).fill(0);
    const expByShape = zeroShapes();
    const expByNumber: number[] = new Array(21).fill(0);
    let expWhot = 0;
    let expPlayable = 0;
    for (const c of unseen) {
      let pr = (h * weights[c]) / z;
      if (pr > 0.98) pr = 0.98;
      if (pr < 0) pr = 0;
      probs[c] = pr;
      const kind = CARD_KIND[c];
      const num = CARD_NUMBER[c];
      if (kind === 'whot') expWhot += pr;
      else expByShape[kind] += pr;
      expByNumber[num] += pr;
      if (playableFromObservation(obs, c)) expPlayable += pr;
    }

    const patterns: string[] = [];
    const failedShapeEntries = Object.entries(failedShapes).sort((a, b) => b[1] - a[1]);
    if (failedShapeEntries.length > 0) {
      const [shape, count] = failedShapeEntries[0];
      patterns.push(
        `${obs.playersCount === 2 ? 'You have' : `Player ${p} has`} picked on ${shape[0].toUpperCase()}${shape.slice(1)} ${count}× — thin in ${shape[0].toUpperCase()}${shape.slice(1)}.`,
      );
    }
    const failedNumberEntries = Object.entries(failedNumbers).sort((a, b) => b[1] - a[1]);
    if (failedNumberEntries.length > 0) {
      const [num, count] = failedNumberEntries[0];
      patterns.push(`Could not answer number ${num} ${count}× — unlikely to hold a ${num}.`);
    }
    const callEntries = (Object.entries(revealed[p].calls) as [Shape, number][]).sort((a, b) => b[1] - a[1]);
    if (callEntries.length > 0) {
      const [shape, count] = callEntries[0];
      patterns.push(`Calls ${shape[0].toUpperCase()}${shape.slice(1)} with Whot (${count}×).`);
    }
    const rv = revealed[p];
    if (rv.total >= 3) {
      const shapeEntries = (Object.entries(rv.counts) as [Shape, number][]).sort((a, b) => b[1] - a[1]);
      if (shapeEntries[0][1] / Math.max(1, rv.total - Object.values(rv.calls).reduce((a, b) => a + b, 0)) > 0.45) {
        const shape = shapeEntries[0][0];
        patterns.push(`Leans on ${shape[0].toUpperCase()}${shape.slice(1)} (${shapeEntries[0][1]} revealed).`);
      }
      if (rv.control / rv.total >= 0.4) patterns.push('Spends control cards early.');
    }

    opponents.push({
      player: p,
      handSize: h,
      weights,
      probs,
      expByShape,
      expWhot,
      expByNumber,
      expPlayable,
      patterns: patterns.slice(0, 3),
    });
  }

  return { unseen, byShape, byNumber, whot, opponents };
}

// ---------------------------------------------------------------------------
// Weighted determinization (hidden-hand sampling)
// ---------------------------------------------------------------------------

export interface Determinization {
  hands: number[][];
  drawPile: number[];
}

/**
 * Draw a plausible hidden layout consistent with public information:
 * opponent hand sizes are exact; card assignment is weighted by the belief.
 * The remaining unseen cards become the (shuffled) market.
 */
export function sampleDeterminization(obs: Observation, belief: Belief, rng: Rng): Determinization {
  const pool = [...belief.unseen];
  const hands: number[][] = obs.handCounts.map(() => []);
  hands[obs.me] = [...obs.myHand];

  const opponents = belief.opponents;
  const order = [...opponents].sort((a, b) => b.handSize - a.handSize || a.player - b.player);

  for (const ob of order) {
    const need = Math.min(ob.handSize, pool.length);
    for (let k = 0; k < need; k++) {
      let total = 0;
      for (const c of pool) total += ob.weights[c];
      let chosen = -1;
      if (total > 0) {
        let r = rng.next() * total;
        let lastPositive = -1;
        for (let i = 0; i < pool.length; i++) {
          const w = ob.weights[pool[i]];
          if (w <= 0) continue;
          lastPositive = i;
          r -= w;
          if (r <= 0) {
            chosen = i;
            break;
          }
        }
        if (chosen < 0) chosen = lastPositive >= 0 ? lastPositive : 0;
      } else {
        chosen = rng.int(pool.length);
      }
      hands[ob.player].push(pool[chosen]);
      pool.splice(chosen, 1);
    }
  }

  // Market order is unknown: shuffle it.
  for (let i = pool.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const tmp = pool[i];
    pool[i] = pool[j];
    pool[j] = tmp;
  }

  return { hands, drawPile: pool };
}

/** Public summary of how many cards of each shape are still unseen. */
export function unseenShapeSummary(belief: Belief): string[] {
  return SHAPES.map((s) => `${s}:${belief.byShape[s]}`).filter(Boolean);
}
