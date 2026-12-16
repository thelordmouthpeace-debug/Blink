import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_ORDER,
  SEARCH_LIMITS,
  decideMove,
  type Difficulty,
} from '../src/ai/decision';
import { Rng } from '../src/ai/random';
import { type Shape, cardIdOf, cardsOfNumber, WHOT_NUMBER } from '../src/game/cards';
import {
  applyMoveInPlace,
  cloneState,
  createGame,
  declareCheckUp,
  legalPlays,
  observe,
  type GameState,
  type Move,
} from '../src/game/rules';

type Seat = 'RANDOM' | Difficulty;

const C = (kind: Shape, n: number) => cardIdOf(kind, n);
const SEED_MASK = 0x51ed;

function assertTrue(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

interface SimResult {
  winner: number;
  turns: number;
  /** Decision times (ms) for the AI seats only. */
  latencies: number[];
}

/**
 * Plays a complete game. `seats` assigns each seat either an AI difficulty or
 * the RANDOM baseline (uniformly legal moves). Every AI move is checked against
 * the rules engine's legal move list.
 */
function playGame(seats: Seat[], seed: number, startPlayer: number): SimResult {
  const game = createGame({
    names: seats.map((_, i) => (i === 0 ? 'You' : `BLINK AI ${i}`)),
    ai: seats.map((seat) => seat !== 'RANDOM'),
    seed,
    startPlayer,
  });
  const rng = new Rng((seed ^ SEED_MASK) >>> 0);
  const latencies: number[] = [];
  let turns = 0;

  while (game.phase !== 'ended') {
    if (++turns > 5000) throw new Error(`simulation did not finish (seed ${seed})`);
    if (game.phase === 'checkUp') {
      const ok = declareCheckUp(game, game.checkUpFor!);
      assertTrue(ok, `declareCheckUp failed (seed ${seed})`);
      continue;
    }

    const player = game.turn;
    const seat = seats[player];
    let move: Move;

    if (seat === 'RANDOM') {
      const legal = legalPlays(game, player);
      move = legal.length > 0 ? legal[rng.int(legal.length)] : { type: 'draw' };
    } else {
      const decision = decideMove(observe(game, player), { difficulty: seat });
      move = decision.move;
      latencies.push(decision.latencyMs);

      const legal = legalPlays(game, player);
      if (move.type === 'draw') {
        expect(legal, `AI drew despite legal plays (seed ${seed}, seat ${player})`).toHaveLength(0);
      } else {
        expect(move.type, `unexpected move type ${move.type} (seed ${seed})`).toBe('play');
        expect(legal, `illegal AI move ${JSON.stringify(move)} (seed ${seed})`).toContainEqual(move);
      }
    }

    const applied = applyMoveInPlace(game, move);
    assertTrue(
      applied,
      `applyMoveInPlace rejected ${JSON.stringify(move)} (phase=${game.phase}, turn=${game.turn}, seed=${seed})`,
    );
  }

  expect(game.winner, `game finished without a winner (seed ${seed})`).not.toBeNull();
  return { winner: game.winner!, turns, latencies };
}

interface MatchResult {
  winsA: number;
  winsB: number;
  rate: number;
  latencies: number[];
}

/** Head-to-head match with seats and starting player alternated across games. */
function match(a: Seat, b: Seat, games: number, baseSeed: number): MatchResult {
  let winsA = 0;
  let winsB = 0;
  const latencies: number[] = [];
  for (let i = 0; i < games; i++) {
    const seats: Seat[] = i % 2 === 0 ? [a, b] : [b, a];
    const startPlayer = Math.floor(i / 2) % 2;
    const result = playGame(seats, baseSeed + i, startPlayer);
    const seatA = i % 2 === 0 ? 0 : 1;
    if (result.winner === seatA) winsA++;
    else winsB++;
    latencies.push(...result.latencies);
  }
  return { winsA, winsB, rate: winsA / games, latencies };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

describe('BLINK AI — configuration and fairness', () => {
  it('defaults to PROFESSIONAL and offers EASY, MEDIUM and PROFESSIONAL', () => {
    expect(DEFAULT_DIFFICULTY).toBe('PROFESSIONAL');
    expect(DIFFICULTY_ORDER).toEqual(['EASY', 'MEDIUM', 'PROFESSIONAL']);

    // Higher difficulty levels search deeper with more determinizations.
    expect(SEARCH_LIMITS.PROFESSIONAL.depth).toBeGreaterThan(SEARCH_LIMITS.MEDIUM.depth);
    expect(SEARCH_LIMITS.PROFESSIONAL.samples).toBeGreaterThan(SEARCH_LIMITS.MEDIUM.samples);
    expect(SEARCH_LIMITS.PROFESSIONAL.maxNodes).toBeGreaterThan(SEARCH_LIMITS.MEDIUM.maxNodes);

    const game = createGame({ names: ['You', 'BLINK AI'], ai: [false, true], seed: 42, startPlayer: 1 });
    const decision = decideMove(observe(game, game.turn));
    expect(decision.difficulty).toBe('PROFESSIONAL');
    expect(decision.latencyMs).toBeGreaterThanOrEqual(0);
    expect(decision.reasons.length).toBeGreaterThan(0);
  });

  it('rejects decisions for another player’s Check Up or an ended game', () => {
    const game = createGame({
      names: ['You', 'BLINK AI'],
      ai: [false, true],
      presetHands: [[C('circle', 4)], [C('circle', 7), C('triangle', 7)]],
      presetActive: C('circle', 3),
      presetTurn: 0,
      presetDrawPile: [],
    });
    assertTrue(applyMoveInPlace(game, { type: 'play', cardId: C('circle', 4) }), 'final card play');
    expect(game.phase).toBe('checkUp');

    // Referee decides the Check Up declaration for the finisher.
    expect(() => decideMove(observe(game, 1))).toThrow(/Check Up belongs/);

    // The finisher receives the Check Up move at every difficulty.
    for (const difficulty of DIFFICULTY_ORDER) {
      const decision = decideMove(observe(game, 0), { difficulty });
      expect(decision.move).toEqual({ type: 'checkUp' });
      expect(decision.difficulty).toBe(difficulty);
    }

    expect(declareCheckUp(game, 0)).toBe(true);
    expect(() => decideMove(observe(game, 0))).toThrow(/already ended/);
  });

  it('never uses hidden information: same public state, same decision despite different opponent hands and draw order', () => {
    const whot = cardsOfNumber(WHOT_NUMBER)[0];
    const game = createGame({
      names: ['You', 'BLINK AI'],
      ai: [false, true],
      presetHands: [
        [C('circle', 1), C('circle', 10)],
        [C('circle', 7), C('triangle', 7), whot],
      ],
      presetActive: C('circle', 3),
      presetTurn: 1,
      presetDrawPile: [C('star', 4), C('star', 5), C('cross', 10), C('cross', 11), C('square', 10)],
    });
    const obsA = observe(game, 1);

    // Same public state, different hidden opponent hand and reversed draw pile.
    const altered: GameState = cloneState(game);
    altered.players[0].hand = [C('triangle', 10), C('square', 10)];
    altered.drawPile = [...altered.drawPile].reverse();
    const obsB = observe(altered, 1);

    expect(obsB).toEqual(obsA);

    for (const difficulty of DIFFICULTY_ORDER) {
      const a = decideMove(obsA, { difficulty });
      const b = decideMove(obsB, { difficulty });
      expect(b.move).toEqual(a.move);
      expect(b.moveLabel).toBe(a.moveLabel);
      expect(b.confidence).toBe(a.confidence);
      expect(b.candidates.map((c) => c.score)).toEqual(a.candidates.map((c) => c.score));
    }
  });
});

describe('WHOT rules smoke', () => {
  it('legalPlays returns only rules-legal moves', () => {
    const game = createGame({
      names: ['You', 'BLINK AI'],
      ai: [false, true],
      presetHands: [
        [C('circle', 2), C('circle', 14), C('cross', 13), C('triangle', 10)],
        [C('circle', 7), C('triangle', 7)],
      ],
      presetActive: C('square', 13),
      presetTurn: 0,
      presetDrawPile: [],
    });
    const moves = legalPlays(game, 0);
    expect(moves).toEqual([
      { type: 'play', cardId: C('cross', 13) },
      { type: 'play', cardId: C('cross', 13), goje: true },
    ]);
    expect(moves.some((m) => m.type === 'play' && m.cardId === C('circle', 2))).toBe(false);
    expect(moves.some((m) => m.type === 'play' && m.cardId === C('triangle', 10))).toBe(false);
  });
});

describe('BLINK AI — full-game legality', () => {
  it('plays only legal moves and finishes games across all difficulties and player counts', () => {
    const scenarios: Array<{ seats: Seat[]; seed: number; reps: number }> = [
      { seats: ['EASY', 'RANDOM'], seed: 101, reps: 4 },
      { seats: ['MEDIUM', 'RANDOM'], seed: 202, reps: 3 },
      { seats: ['PROFESSIONAL', 'RANDOM'], seed: 303, reps: 2 },
      { seats: ['PROFESSIONAL', 'MEDIUM'], seed: 404, reps: 2 },
      { seats: ['RANDOM', 'EASY', 'MEDIUM', 'PROFESSIONAL'], seed: 505, reps: 2 },
      { seats: ['PROFESSIONAL', 'RANDOM', 'EASY'], seed: 606, reps: 2 },
      { seats: ['EASY', 'EASY', 'EASY', 'EASY'], seed: 707, reps: 2 },
    ];

    for (const { seats, seed, reps } of scenarios) {
      for (let i = 0; i < reps; i++) {
        const result = playGame(seats, seed + i * 17, i % seats.length);
        expect(result.turns).toBeGreaterThan(0);
        expect(result.latencies.length).toBeGreaterThan(0);
        for (const latency of result.latencies) {
          expect(latency).toBeGreaterThanOrEqual(0);
          expect(Number.isFinite(latency)).toBe(true);
        }
      }
    }
  }, 120_000);
});

describe('BLINK AI — playing strength', () => {
  it('PROFESSIONAL clearly outplays the random baseline and EASY over 60-game matches', () => {
    const vsRandom = match('PROFESSIONAL', 'RANDOM', 60, 1000);
    expect(vsRandom.winsA, `PROFESSIONAL vs RANDOM: ${vsRandom.winsA}-${vsRandom.winsB}`).toBeGreaterThan(
      vsRandom.winsB,
    );
    expect(vsRandom.rate).toBeGreaterThanOrEqual(0.65);

    const vsEasy = match('PROFESSIONAL', 'EASY', 60, 3000);
    expect(vsEasy.winsA, `PROFESSIONAL vs EASY: ${vsEasy.winsA}-${vsEasy.winsB}`).toBeGreaterThan(
      vsEasy.winsB,
    );
    expect(vsEasy.rate).toBeGreaterThanOrEqual(0.65);
  }, 120_000);

  it('PROFESSIONAL outperforms MEDIUM head-to-head over 60 games', () => {
    const result = match('PROFESSIONAL', 'MEDIUM', 60, 2000);
    expect(result.winsA, `PROFESSIONAL vs MEDIUM: ${result.winsA}-${result.winsB}`).toBeGreaterThan(
      result.winsB,
    );
    expect(result.rate).toBeGreaterThanOrEqual(0.55);
  }, 120_000);

  it('MEDIUM outscores the RANDOM baseline over 60 games', () => {
    const result = match('MEDIUM', 'RANDOM', 60, 5000);
    expect(result.winsA, `MEDIUM vs RANDOM: ${result.winsA}-${result.winsB}`).toBeGreaterThan(result.winsB);
    expect(result.rate).toBeGreaterThanOrEqual(0.55);
  }, 120_000);
});

describe('BLINK AI — decision speed', () => {
  it('decides quickly at PROFESSIONAL level during full games', () => {
    const result = match('PROFESSIONAL', 'RANDOM', 40, 7000);
    const latencies = result.latencies;
    expect(latencies.length).toBeGreaterThan(100);

    const mean = latencies.reduce((total, value) => total + value, 0) / latencies.length;
    const p95 = percentile(latencies, 0.95);
    const max = Math.max(...latencies);
    console.log(
      `PROFESSIONAL latency over ${latencies.length} decisions: mean=${mean.toFixed(2)}ms p95=${p95.toFixed(2)}ms max=${max.toFixed(2)}ms`,
    );

    expect(mean).toBeLessThan(25);
    expect(p95).toBeLessThan(150);
    expect(max).toBeLessThan(2000);
  }, 120_000);
});
