/**
 * BLINK · Determinized adversarial search.
 *
 * Before every move the engine:
 *  1. builds a public-information belief over the hidden cards (belief.ts),
 *  2. samples several consistent determinizations (never looking at real hidden hands),
 *  3. runs an alpha-beta search on each determinization, where the AI maximizes
 *     its own evaluation and every opponent minimizes it,
 *  4. averages the root move values across all determinizations (expectimax
 *     style) and returns the strongest move plus full candidate ranking.
 */

import { CARD_KIND, CARD_NUMBER, SHAPE_LABEL, cardName } from '../game/cards';
import {
  applyMoveInPlace,
  cloneState,
  legalPlays,
  type GameState,
  type Move,
  type Observation,
} from '../game/rules';
import { sampleDeterminization, type Belief, type Determinization } from './belief';
import { MATE, evaluate } from './evaluate';
import { Rng } from './random';
import { buildStateFromObservation, legalMovesFromObservation } from './simulate';

export interface SearchLimits {
  /** Search depth in plies. */
  depth: number;
  /** Total node budget across all determinizations. */
  maxNodes: number;
  /** Number of determinizations to sample. */
  samples: number;
}

export interface SearchCandidate {
  move: Move;
  label: string;
  /** Mean minimax value across determinizations. */
  score: number;
  /** Fraction of determinizations in which the move forces a win within the horizon. */
  winRate: number;
  /** Number of determinizations in which this move was searched. */
  visits: number;
}

export interface SearchOutcome {
  move: Move;
  score: number;
  candidates: SearchCandidate[];
  nodes: number;
  samples: number;
  depth: number;
}

/** Human-readable label for a decision (used in the UI and explanations). */
export function moveLabel(move: Move): string {
  if (move.type === 'draw') return 'Pick from market';
  if (move.type === 'checkUp') return 'Check Up!';
  if (move.type === 'missCheckUp') return 'Miss Check Up';
  const c = move.cardId;
  const num = CARD_NUMBER[c];
  const kind = CARD_KIND[c];
  if (kind === 'whot') return `Whot → call ${SHAPE_LABEL[move.call ?? 'circle']}`;
  const base = cardName(c);
  if (move.goje) return `${base} · Goje (force ${num})`;
  if (num === 1) return `${base} · Hold On`;
  if (num === 2) return `${base} · Pick Two`;
  if (num === 5) return `${base} · Pick Three`;
  if (num === 8) return `${base} · Suspension`;
  if (num === 14) return `${base} · General Market`;
  return base;
}

/**
 * Quick ordering score (higher first) used to try promising moves first so
 * alpha-beta prunes aggressively. Never used to choose the final move.
 */
function orderScore(state: GameState, move: Move): number {
  if (move.type === 'draw' || move.type === 'missCheckUp') return -1;
  if (move.type === 'checkUp') return 5000;
  const c = move.cardId;
  const num = CARD_NUMBER[c];
  const kind = CARD_KIND[c];
  const hand = state.players[state.turn].hand;
  let s = 1;
  if (hand.length === 1) s += 2000;
  if (num === 1) s += 26;
  if (num === 8) s += 24;
  if (num === 2 || num === 5) {
    s += 30;
    if (state.drawStack > 0) s += 26;
  }
  if (num === 14) s += 18;
  if (kind === 'whot') {
    s += 20;
    if (move.call) {
      let count = 0;
      for (const other of hand) if (CARD_KIND[other] === move.call) count++;
      s += 3 * count;
    }
  }
  if (move.goje) s += 8;
  s += num * 0.05;
  return s;
}

interface SearchCtx {
  me: number;
  nodes: number;
  maxNodes: number;
}

/** Alpha-beta search. Max nodes are the AI, min nodes are all opponents. */
function alphaBeta(state: GameState, depth: number, alpha: number, beta: number, ply: number, ctx: SearchCtx): number {
  if (state.phase === 'ended' || state.phase === 'checkUp') {
    const winner = state.phase === 'ended' ? state.winner : state.checkUpFor;
    const v = MATE - ply;
    return winner === ctx.me ? v : -v;
  }
  if (depth <= 0 || ctx.nodes >= ctx.maxNodes) return evaluate(state, ctx.me);
  ctx.nodes++;

  const moves = legalPlays(state, state.turn);
  if (moves.length === 0) moves.push({ type: 'draw' });
  if (moves.length > 1) {
    const scored = moves.map((m) => ({ m, k: orderScore(state, m) }));
    scored.sort((a, b) => b.k - a.k);
    for (let i = 0; i < scored.length; i++) moves[i] = scored[i].m;
  }

  const maximizing = state.turn === ctx.me;
  let best = maximizing ? -Infinity : Infinity;

  for (let i = 0; i < moves.length; i++) {
    const child = cloneState(state);
    if (!applyMoveInPlace(child, moves[i])) continue;
    const v = alphaBeta(child, depth - 1, alpha, beta, ply + 1, ctx);
    if (maximizing) {
      if (v > best) best = v;
      if (v > alpha) alpha = v;
    } else {
      if (v < best) best = v;
      if (v < beta) beta = v;
    }
    if (alpha >= beta) break;
    if (ctx.nodes >= ctx.maxNodes) break;
  }

  if (best === Infinity || best === -Infinity) return evaluate(state, ctx.me);
  return best;
}

/**
 * Run the search for the AI's current decision.
 * `obs` must be a public observation with `obs.turn === obs.me` and phase 'playing'.
 */
export function runSearch(obs: Observation, belief: Belief, limits: SearchLimits, seed: number): SearchOutcome {
  const rootMoves = legalMovesFromObservation(obs);
  if (rootMoves.length === 0) throw new Error('runSearch: no legal moves');

  // Endgame refinement: when any opponent is close to going out, spend more
  // determinizations and a deeper horizon so blocking/racing lines are exact.
  let minOpp = Number.POSITIVE_INFINITY;
  for (let i = 0; i < obs.handCounts.length; i++) {
    if (i === obs.me) continue;
    if (obs.handCounts[i] < minOpp) minOpp = obs.handCounts[i];
  }
  const endgame = !Number.isFinite(minOpp) ? false : minOpp <= 2;
  const sampleCount = endgame ? Math.min(18, Math.max(limits.samples, 12)) : limits.samples;
  const depth = endgame ? limits.depth + 1 : limits.depth;

  const samples: Determinization[] = [];
  for (let k = 0; k < sampleCount; k++) {
    const rng = new Rng((seed ^ Math.imul(k + 1, 0x9e3779b1)) >>> 0);
    samples.push(sampleDeterminization(obs, belief, rng));
  }

  const n = rootMoves.length;
  const totals = new Array<number>(n).fill(0);
  const counts = new Array<number>(n).fill(0);
  const wins = new Array<number>(n).fill(0);
  let nodes = 0;
  const perSampleBudget = Math.max(200, Math.floor(limits.maxNodes / sampleCount));

  for (let s = 0; s < samples.length; s++) {
    const state = buildStateFromObservation(obs, samples[s]);

    // Visit root moves in running-mean order (unvisited first in original order).
    const order: number[] = [];
    const visited: number[] = [];
    for (let i = 0; i < n; i++) {
      if (counts[i] > 0) visited.push(i);
      else order.push(i);
    }
    visited.sort((a, b) => totals[b] / counts[b] - totals[a] / counts[a] || a - b);
    const idxOrder = order.concat(visited);

    const ctx: SearchCtx = { me: obs.me, nodes: 0, maxNodes: perSampleBudget };
    let alpha = -Infinity;
    let searched = 0;
    for (const i of idxOrder) {
      if (searched > 2 && ctx.nodes >= ctx.maxNodes) break;
      const child = cloneState(state);
      if (!applyMoveInPlace(child, rootMoves[i])) continue;
      const v = alphaBeta(child, depth - 1, alpha, Infinity, 1, ctx);
      totals[i] += v;
      counts[i] += 1;
      searched++;
      if (v > alpha) alpha = v;
      if (v >= MATE - 1000) wins[i] += 1;
    }
    nodes += ctx.nodes;
  }

  const candidates: SearchCandidate[] = [];
  for (let i = 0; i < n; i++) {
    const visits = counts[i];
    candidates.push({
      move: rootMoves[i],
      label: moveLabel(rootMoves[i]),
      score: visits > 0 ? totals[i] / visits : -Infinity,
      winRate: visits > 0 ? wins[i] / visits : 0,
      visits,
    });
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.winRate !== a.winRate) return b.winRate - a.winRate;
    return 0;
  });

  // In an endgame where a determinization revealed a forced win, prefer the
  // move that wins in the most worlds (guards against alpha-beta averaging distortion).
  if (endgame) {
    const anyWinning = candidates.some((c) => c.winRate > 0 && c.visits > 0);
    if (anyWinning) {
      const winning = candidates
        .filter((c) => c.winRate > 0 && c.visits > 0)
        .sort((a, b) => {
          if (b.winRate !== a.winRate) return b.winRate - a.winRate;
          if (b.score !== a.score) return b.score - a.score;
          return 0;
        });
      // Only override the top move if its win rate is strictly lower.
      if (winning[0] !== candidates[0] && winning[0].winRate > candidates[0].winRate + 0.05) {
        const rest = candidates.filter((c) => c !== winning[0]);
        candidates.length = 0;
        candidates.push(winning[0], ...rest);
      }
    }
  }

  return {
    move: candidates[0].move,
    score: Number.isFinite(candidates[0].score) ? candidates[0].score : 0,
    candidates,
    nodes,
    samples: sampleCount,
    depth,
  };
}
