/**
 * BLINK · AI decision API.
 *
 * decideMove() is the single entry point used by the game:
 *   - EASY          : rule-aware novice (no look-ahead, a touch of unpredictability)
 *   - MEDIUM        : card tracking + shallow adversarial search
 *   - PROFESSIONAL  : belief-weighted simulations + deep adversarial search (default)
 *
 * The AI receives ONLY a public Observation (own hand, face-up cards, public
 * counts and history, rules). It can never see opponents' hidden cards.
 */

import { CARD_KIND, CARD_NUMBER, SHAPE_LABEL, cardName, type Shape } from '../game/cards';
import { stackNumber, type Move, type Observation } from '../game/rules';
import { buildBelief, type Belief } from './belief';
import { Rng, hashObservation } from './random';
import { moveLabel, runSearch, type SearchCandidate, type SearchLimits, type SearchOutcome } from './search';
import { legalMovesFromObservation } from './simulate';

export type Difficulty = 'EASY' | 'MEDIUM' | 'PROFESSIONAL';

export const DIFFICULTY_ORDER: Difficulty[] = ['EASY', 'MEDIUM', 'PROFESSIONAL'];
export const DEFAULT_DIFFICULTY: Difficulty = 'PROFESSIONAL';

export interface DifficultyInfo {
  label: string;
  tagline: string;
  description: string;
}

export const DIFFICULTY_INFO: Record<Difficulty, DifficultyInfo> = {
  EASY: {
    label: 'Easy',
    tagline: 'Knows the rules',
    description: 'Rule-aware novice: plays sensible legal cards, recognises specials and going out, with a dash of unpredictability. No look-ahead.',
  },
  MEDIUM: {
    label: 'Medium',
    tagline: 'Tracks cards',
    description: 'Card tracking and shallow look-ahead: punishes mistakes, forces picks when you are close to winning, and manages its specials.',
  },
  PROFESSIONAL: {
    label: 'Professional',
    tagline: 'Full strategic engine',
    description: 'Belief-weighted simulations, deep adversarial search, pick-stack and Goje tactics, endgame precision and risk management.',
  },
};

export const SEARCH_LIMITS: Record<'MEDIUM' | 'PROFESSIONAL', SearchLimits> = {
  MEDIUM: { depth: 3, maxNodes: 4500, samples: 3 },
  PROFESSIONAL: { depth: 6, maxNodes: 26000, samples: 6 },
};

export interface DecisionCandidate {
  label: string;
  score: number;
  winRate: number;
  best: boolean;
}

export interface AIDecision {
  difficulty: Difficulty;
  move: Move;
  moveLabel: string;
  /** One-line strategic summary of the chosen move. */
  thought: string;
  /** Detailed reasoning bullets shown to the player ("AI thinking" panel). */
  reasons: string[];
  /** Ranked alternatives that were compared (best first). */
  candidates: DecisionCandidate[];
  /** Search effort actually spent. */
  nodes: number;
  samples: number;
  depth: number;
  /** Decision wall-clock time in milliseconds. */
  latencyMs: number;
  /** 0..1 self-assessment of how clearly the chosen move dominates. */
  confidence: number;
}

export interface DecideOptions {
  difficulty?: Difficulty;
  /** Deterministic seed for reproducible decisions (tests). */
  seed?: number;
}

const clock = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

/** All legal decisions available to the AI right now, from public information only. */
export function legalMoves(obs: Observation): Move[] {
  return legalMovesFromObservation(obs);
}

function nextSeat(obs: Observation): number {
  const n = obs.playersCount;
  if (n <= 1) return obs.me;
  return (((obs.me + obs.direction) % n) + n) % n;
}

function minOpponentCount(obs: Observation): number {
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < obs.handCounts.length; i++) {
    if (i === obs.me) continue;
    if (obs.handCounts[i] < min) min = obs.handCounts[i];
  }
  return Number.isFinite(min) ? min : 0;
}

function countShape(hand: readonly number[], shape: Shape, ignore?: number): number {
  let n = 0;
  for (const c of hand) {
    if (c === ignore) continue;
    if (CARD_KIND[c] === shape) n++;
  }
  return n;
}

function countReserve(hand: readonly number[], ignore: number): number {
  let n = 0;
  for (const c of hand) {
    if (c === ignore) continue;
    const num = CARD_NUMBER[c];
    const kind = CARD_KIND[c];
    if (kind === 'whot' || num === 1 || num === 2 || num === 5 || num === 8 || num === 14) n++;
  }
  return n;
}

/** Public evidence that `player` failed to follow `shape` (picked instead). */
function failedOnShape(obs: Observation, player: number, shape: Shape): number {
  let n = 0;
  for (const s of obs.signals) {
    if (s.player !== player) continue;
    if (s.reason === 'noMatch' && s.shape === shape && s.forced) n++;
  }
  return n;
}

/** Public evidence that `player` could not answer a pick-stack of `stackType`. */
function failedOnStack(obs: Observation, player: number, stackType: 2 | 3): number {
  let n = 0;
  for (const s of obs.signals) {
    if (s.player !== player) continue;
    if (s.reason === 'pickStack' && s.stackType === stackType) n++;
  }
  return n;
}

/** Public evidence that `player` could not answer a Goje of `number`. */
function failedOnGoje(obs: Observation, player: number, number: number): number {
  let n = 0;
  for (const s of obs.signals) {
    if (s.player !== player) continue;
    if (s.reason === 'goje' && s.gojeNumber === number) n++;
  }
  return n;
}

// ---------------------------------------------------------------------------
// EASY: rule-aware novice selector
// ---------------------------------------------------------------------------

/** Intuitive 1-move heuristic used by EASY (also useful as a baseline). Higher = better. */
export function easyScore(obs: Observation, move: Move): number {
  if (move.type === 'draw') return -4;
  if (move.type === 'checkUp') return 1000;
  if (move.type !== 'play') return 0;
  const c = move.cardId;
  const num = CARD_NUMBER[c];
  const kind = CARD_KIND[c];
  const myLen = obs.myHand.length;
  let s = 10;
  if (myLen === 1) s += 300;
  if (kind === 'whot') s += 4;
  if (num === 1) s += 9;
  if (num === 8) s += 7;
  if (num === 2 || num === 5) {
    s += 6;
    if (obs.drawStack > 0) s += 12;
    if (minOpponentCount(obs) <= 2) s += 6;
  }
  if (num === 14) s += 3;
  if (move.goje) s += 3;
  s += num * 0.1;
  return s;
}

function decideEasy(obs: Observation, seed: number, legal: Move[]): AIDecision {
  const started = clock();
  const rng = new Rng(seed);
  const myLen = obs.myHand.length;
  const scored = legal.map((m, i) => ({ m, i, score: easyScore(obs, m) + rng.next() * 6 }));
  scored.sort((a, b) => b.score - a.score || a.i - b.i);

  let chosen = scored[0];
  // A novice sometimes overlooks the best play, but never misses a winning final card.
  if (myLen > 1 && scored.length > 1 && rng.next() < 0.22) {
    chosen = scored[rng.int(scored.length)];
  }

  // Order candidates with the chosen move first, then by score.
  const ordered = [chosen, ...scored.filter((s) => s !== chosen)];
  const candidates: SearchCandidate[] = ordered.map((s) => ({
    move: s.m,
    label: moveLabel(s.m),
    score: Math.round(s.score * 10) / 10,
    winRate: 0,
    visits: 0,
  }));

  const belief = buildBelief(obs);
  const outcome: SearchOutcome = {
    move: chosen.m,
    score: candidates[0].score,
    candidates,
    nodes: 0,
    samples: 1,
    depth: 1,
  };
  const { thought, reasons } = buildExplain(obs, belief, outcome, 'EASY');
  reasons.push('Easy mode: quick rules-based choice without look-ahead.');

  return {
    difficulty: 'EASY',
    move: chosen.m,
    moveLabel: moveLabel(chosen.m),
    thought,
    reasons,
    candidates: toDecisionCandidates(candidates),
    nodes: 0,
    samples: 1,
    depth: 1,
    latencyMs: clock() - started,
    confidence: candidates.length === 1 ? 0.9 : Math.max(0.35, Math.min(0.9, 0.55 + (candidates[0].score - candidates[1].score) / 150)),
  };
}

// ---------------------------------------------------------------------------
// Explanation builder (shared by all difficulties)
// ---------------------------------------------------------------------------

function buildExplain(
  obs: Observation,
  belief: Belief | null,
  outcome: SearchOutcome,
  difficulty: Difficulty,
): { thought: string; reasons: string[] } {
  const move = outcome.move;
  const myLen = obs.myHand.length;
  const minOpp = minOpponentCount(obs);
  const next = nextSeat(obs);
  const nextOppCards = obs.handCounts[next] ?? 0;
  const reasons: string[] = [];
  let main = '';

  if (move.type === 'draw') {
    main = 'No legal card in hand — BLINK AI must pick from the market.';
    if (obs.drawStack > 0) {
      main = `No ${stackNumber(obs.drawStackType ?? 2)} to answer the stack — picking ${obs.drawStack} card(s) from the market.`;
    } else if (obs.gojeNumber !== null) {
      main = `No ${obs.gojeNumber} and no Whot to answer the Goje — picking from the market.`;
    }
    reasons.push(main);
  } else if (move.type === 'checkUp') {
    main = 'Check Up! — declaring the last card so the win counts.';
    reasons.push(main);
  } else if (move.type === 'play') {
    const c = move.cardId;
    const num = CARD_NUMBER[c];
    const kind = CARD_KIND[c];
    const totalAfter = obs.drawStack + num;

    if (myLen === 1) {
      main = obs.rules.checkUp
        ? `Final card ${cardName(c)}: playing it and calling Check Up to win.`
        : `Final card ${cardName(c)}: playing it to win immediately.`;
      reasons.push(main);
      if (kind === 'whot' && move.call) main = `Final card Whot — calling ${SHAPE_LABEL[move.call]} and Check Up to win.`;
    } else if (num === 2 || num === 5) {
      const size = num === 2 ? 2 : 5;
      const label = num === 2 ? 'Pick Two' : 'Pick Three';
      if (obs.drawStack > 0) {
        main = `${label} stacks the penalty to ${obs.drawStack + size} card(s) — the next player must answer with a ${num} or draw them all.`;
        reasons.push(main);
      } else if (nextOppCards > 0 && nextOppCards <= 2) {
        main = `${label} targets the opponent on ${nextOppCards} card(s): they must answer with a ${num} or draw ${size} and lose the turn.`;
        reasons.push(main);
      } else {
        main = `${label}: the next player must answer with a ${num} or draw ${size}, handing me the move again.`;
        reasons.push(main);
      }
      const stackEvidence = failedOnStack(obs, next, num === 2 ? 2 : 3);
      if (stackEvidence > 0) reasons.push(`Card tracking: the next player already picked on a ${num} ${stackEvidence} time(s) this game.`);
      if (totalAfter >= 4) reasons.push(`Stack pressure: ${totalAfter} cards owed if unanswered.`);
    } else if (num === 1) {
      main = 'Hold On: I play again immediately, keeping the initiative.';
      reasons.push(main);
    } else if (num === 8) {
      const extra = kind === 'star' && obs.rules.starEightDoubleSkip && obs.playersCount >= 3;
      main = extra
        ? 'Suspension (Star 8): skips the next two seats in this 3+ player game — I play again.'
        : 'Suspension: the next player loses their turn — I play again immediately.';
      reasons.push(main);
    } else if (num === 14) {
      main = 'General Market: every other player draws one card, and I keep the move.';
      reasons.push(main);
    } else if (kind === 'whot') {
      const call = move.call ?? 'circle';
      const backup = countShape(obs.myHand, call, c);
      const evidence = failedOnShape(obs, next, call);
      if (totalAfter > obs.drawStack) {
        main = `${cardName(c)} (Pick ${num}) stacks the penalty to ${totalAfter} — the next player must answer with a ${num} or draw.`;
      } else if (backup > 0) {
        main = `Whot calls ${SHAPE_LABEL[call]}: I still hold ${backup} ${SHAPE_LABEL[call]} card(s) to follow up.`;
      } else {
        main = `Whot calls ${SHAPE_LABEL[call]}: a shape I cannot back up, chosen to give the next player the least help.`;
      }
      reasons.push(main);
      if (evidence > 0) reasons.push(`Public history: the next player picked on ${SHAPE_LABEL[call]} ${evidence} time(s) — the call attacks their weakest shape.`);
      if (belief) {
        for (const ob of belief.opponents) {
          if (ob.player !== next) continue;
          if (ob.expByShape[call] < 0.5) reasons.push(`Estimate: the next player likely holds fewer than one ${SHAPE_LABEL[call]}.`);
        }
      }
      if (myLen === 1 && !obs.rules.checkUp) reasons.push('');
    } else if (move.goje) {
      main = `Goje on ${num}: the next player must answer number ${num} or draw.`;
      reasons.push(main);
      const evidence = failedOnGoje(obs, next, num);
      if (evidence > 0) reasons.push(`Card tracking: the next player already failed a Goje on ${num} — the pressure is repeatable.`);
    } else {
      const reserve = countReserve(obs.myHand, c);
      main = `Tempo play on ${cardName(c)}: no special spent, ${reserve} control card(s) kept in reserve.`;
      reasons.push(main);
    }
  }

  if (move.type === 'play' && myLen > 1 && minOpp > 0 && minOpp <= 2) {
    const isBlock = move.type === 'play' && (CARD_NUMBER[move.cardId] === 1 || CARD_NUMBER[move.cardId] === 2 || CARD_NUMBER[move.cardId] === 5 || CARD_NUMBER[move.cardId] === 8 || CARD_NUMBER[move.cardId] === 14 || CARD_KIND[move.cardId] === 'whot');
    reasons.push(
      isBlock
        ? `Threat: an opponent is down to ${minOpp} card(s) — this control move denies them the turn.`
        : `Threat: an opponent is down to ${minOpp} card(s) — the search still chose this line as the fastest career finish.`,
    );
  }

  if (belief) {
    let patterns: string[] = [];
    for (const ob of belief.opponents) {
      if (ob.player === next) patterns = ob.patterns;
    }
    if (patterns.length > 0) reasons.push(`Read on the next player: ${patterns[0]}`);
  }

  if (outcome.candidates.length > 1 && difficulty !== 'EASY') {
    const gap = outcome.candidates[0].score - outcome.candidates[1].score;
    if (Number.isFinite(gap) && gap > 0.5) {
      reasons.push(`Compared ${outcome.candidates.length} legal move(s): ${moveLabel(move)} finished ${gap.toFixed(1)} eval points ahead of the runner-up (${outcome.candidates[1].label}).`);
    }
  }

  if (difficulty !== 'EASY') {
    reasons.push(`Search: ${outcome.samples} hidden-hand simulation(s) × depth ${outcome.depth}, ${outcome.nodes.toLocaleString('en-US')} positions evaluated.`);
  }

  reasons.length = Math.min(reasons.length, 7);
  return { thought: main, reasons: reasons.filter((r) => r.trim().length > 0) };
}

function toDecisionCandidates(cands: SearchCandidate[]): DecisionCandidate[] {
  const top = cands[0]?.score ?? 0;
  const out: DecisionCandidate[] = [];
  for (let i = 0; i < cands.length && i < 8; i++) {
    const c = cands[i];
    out.push({
      label: c.label,
      score: Number.isFinite(c.score) ? Math.round(c.score * 10) / 10 : Number.NEGATIVE_INFINITY,
      winRate: c.winRate,
      best: i === 0,
    });
  }
  // Keep the top candidates, always including any candidate close to the best.
  const close = cands.slice(8).filter((c) => Number.isFinite(c.score) && c.score >= top - 1);
  for (const c of close.slice(0, 4)) {
    out.push({ label: c.label, score: Math.round(c.score * 10) / 10, winRate: c.winRate, best: false });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Main decision entry point
// ---------------------------------------------------------------------------

/**
 * Choose the AI's move from public information alone.
 *
 * Throws if it is not this AI's decision or if phase is 'ended'.
 */
export function decideMove(obs: Observation, options: DecideOptions = {}): AIDecision {
  const started = clock();
  const difficulty = options.difficulty ?? DEFAULT_DIFFICULTY;

  if (obs.phase === 'ended') throw new Error('decideMove: the game has already ended');
  if (obs.phase === 'checkUp') {
    if (obs.checkUpFor !== obs.me) throw new Error('decideMove: Check Up belongs to another player');
    return {
      difficulty,
      move: { type: 'checkUp' },
      moveLabel: 'Check Up!',
      thought: 'Check Up! — declaring the last card so the win counts.',
      reasons: ['Always declare Check Up immediately when going out — it seals the win.'],
      candidates: [{ label: 'Check Up!', score: 1, winRate: 1, best: true }],
      nodes: 0,
      samples: 0,
      depth: 0,
      latencyMs: clock() - started,
      confidence: 1,
    };
  }
  if (obs.turn !== obs.me) throw new Error('decideMove: it is not this AI turn');

  const seed = options.seed ?? hashObservation(obs);
  const legal = legalMovesFromObservation(obs);

  if (legal.length === 0) {
    // Forced pick from the market (no legal card at all).
    const belief = buildBelief(obs);
    const outcome: SearchOutcome = {
      move: { type: 'draw' },
      score: 0,
      candidates: [{ move: { type: 'draw' }, label: 'Pick from market', score: 0, winRate: 0, visits: 1 }],
      nodes: 0,
      samples: 1,
      depth: 1,
    };
    const { thought, reasons } = buildExplain(obs, belief, outcome, difficulty);
    return {
      difficulty,
      move: { type: 'draw' },
      moveLabel: 'Pick from market',
      thought,
      reasons,
      candidates: toDecisionCandidates(outcome.candidates),
      nodes: 0,
      samples: 1,
      depth: 1,
      latencyMs: clock() - started,
      confidence: 1,
    };
  }

  if (legal.length === 1) {
    // Only one legal decision: play it immediately (still fully explained).
    const belief = buildBelief(obs);
    const only = legal[0];
    const outcome: SearchOutcome = {
      move: only,
      score: 0,
      candidates: [{ move: only, label: moveLabel(only), score: 0, winRate: 0, visits: 1 }],
      nodes: 0,
      samples: 1,
      depth: 1,
    };
    const { thought, reasons } = buildExplain(obs, belief, outcome, difficulty);
    return {
      difficulty,
      move: only,
      moveLabel: moveLabel(only),
      thought,
      reasons: [...reasons, 'Only legal move available.'],
      candidates: toDecisionCandidates(outcome.candidates),
      nodes: 0,
      samples: 1,
      depth: 1,
      latencyMs: clock() - started,
      confidence: 0.95,
    };
  }

  if (difficulty === 'EASY') return decideEasy(obs, seed, legal);

  const belief = buildBelief(obs);
  const limits = SEARCH_LIMITS[difficulty];
  const outcome = runSearch(obs, belief, limits, seed);
  const { thought, reasons } = buildExplain(obs, belief, outcome, difficulty);

  const top = outcome.candidates[0];
  let confidence: number;
  if (top.visits > 0 && top.winRate >= 0.99) confidence = 0.98;
  else {
    const second = outcome.candidates[1];
    const gap = second && Number.isFinite(second.score) ? top.score - second.score : 50;
    confidence = Math.max(0.35, Math.min(0.96, 0.5 + gap / 120));
  }

  return {
    difficulty,
    move: outcome.move,
    moveLabel: moveLabel(outcome.move),
    thought,
    reasons,
    candidates: toDecisionCandidates(outcome.candidates),
    nodes: outcome.nodes,
    samples: outcome.samples,
    depth: outcome.depth,
    latencyMs: clock() - started,
    confidence,
  };
}
