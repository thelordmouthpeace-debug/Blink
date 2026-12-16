import { describe, expect, it } from 'vitest';
import {
  CARD_KIND,
  CARD_NUMBER,
  DECK,
  DECK_SIZE,
  SHAPES,
  WHOT_COPIES,
  WHOT_NUMBER,
  cardIdOf,
  cardsOfNumber,
  cardsOfShape,
  type Shape,
} from '../src/game/cards';
import {
  applyMoveInPlace,
  canGojeCard,
  canPlayCard,
  cloneState,
  createGame,
  declareCheckUp,
  legalPlays,
  missCheckUp,
  observe,
  type GameState,
  type Move,
  type RuleSet,
} from '../src/game/rules';

const C = (kind: Shape, n: number) => cardIdOf(kind, n);
const WHOTS = cardsOfNumber(WHOT_NUMBER);
const WHOT_A = WHOTS[0];

function table(
  hands: number[][],
  active: number,
  opts: { turn?: number; drawPile?: number[]; rules?: Partial<RuleSet> } = {},
): GameState {
  return createGame({
    names: hands.map((_, i) => (i === 0 ? 'You' : `BLINK AI ${i}`)),
    ai: hands.map((_, i) => i !== 0),
    presetHands: hands,
    presetActive: active,
    presetTurn: opts.turn ?? 0,
    presetDrawPile: opts.drawPile ?? [],
    rules: opts.rules,
  });
}

function accept(state: GameState, move: Move): void {
  const ok = applyMoveInPlace(state, move);
  expect(ok, `expected move ${JSON.stringify(move)} to be accepted`).toBe(true);
}

describe('WHOT deck', () => {
  it('is the standard 54-card deck with five Whot cards and the five shape families', () => {
    expect(DECK_SIZE).toBe(54);
    expect(DECK).toHaveLength(54);
    expect(new Set(DECK.map((c) => c.id)).size).toBe(54);
    expect(SHAPES).toEqual(['circle', 'triangle', 'cross', 'square', 'star']);

    const numbers = (kind: Shape) =>
      cardsOfShape(kind)
        .map((id) => CARD_NUMBER[id])
        .sort((a, b) => a - b);

    expect(numbers('circle')).toEqual([1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14]);
    expect(numbers('triangle')).toEqual([1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14]);
    expect(numbers('cross')).toEqual([1, 2, 3, 5, 7, 10, 11, 13, 14]);
    expect(numbers('square')).toEqual([1, 2, 3, 5, 7, 10, 11, 13, 14]);
    expect(numbers('star')).toEqual([1, 2, 3, 4, 5, 7, 8]);

    expect(cardsOfNumber(WHOT_NUMBER)).toHaveLength(WHOT_COPIES);
    for (const id of WHOTS) {
      expect(CARD_KIND[id]).toBe('whot');
      expect(CARD_NUMBER[id]).toBe(WHOT_NUMBER);
    }
    expect(DECK.filter((c) => c.kind !== 'whot')).toHaveLength(49);

    for (const kind of SHAPES) {
      for (const id of cardsOfShape(kind)) {
        expect(cardIdOf(kind, CARD_NUMBER[id])).toBe(id);
      }
    }
  });
});

describe('special cards', () => {
  it('Hold On (1) keeps the turn with the player who played it', () => {
    const game = table(
      [
        [C('circle', 1), C('circle', 4)],
        [C('circle', 7), C('triangle', 7)],
      ],
      C('circle', 3),
    );
    accept(game, { type: 'play', cardId: C('circle', 1) });
    expect(game.turn).toBe(0);
    expect(game.players[0].hand).toEqual([C('circle', 4)]);
    expect(game.players[1].hand).toHaveLength(2);
  });

  it('Pick Two (2) forces the next player to stack a 2 or draw the whole pile', () => {
    const game = table(
      [
        [C('circle', 2), C('circle', 4)],
        [C('triangle', 2), C('cross', 7)],
      ],
      C('circle', 3),
    );
    accept(game, { type: 'play', cardId: C('circle', 2) });
    expect(game.drawStack).toBe(2);
    expect(game.drawStackType).toBe(2);
    expect(game.turn).toBe(1);

    expect(legalPlays(game, 1)).toEqual([{ type: 'play', cardId: C('triangle', 2) }]);
    expect(canPlayCard(game, C('cross', 7))).toBe(false);
    // Out-of-turn plays are rejected.
    expect(applyMoveInPlace(game, { type: 'play', cardId: C('cross', 7) })).toBe(false);

    accept(game, { type: 'play', cardId: C('triangle', 2) });
    expect(game.drawStack).toBe(4);
    expect(game.turn).toBe(0);

    expect(legalPlays(game, 0)).toHaveLength(0);
    const before = game.players[0].hand.length;
    accept(game, { type: 'draw' });
    expect(game.players[0].hand).toHaveLength(before + 4);
    expect(game.drawStack).toBe(0);
    expect(game.turn).toBe(1);
  });

  it('Pick Three (5) forces the next player to stack a 5 or draw the whole pile', () => {
    const game = table(
      [
        [C('circle', 5), C('circle', 4)],
        [C('triangle', 5), C('cross', 7)],
      ],
      C('circle', 3),
    );
    accept(game, { type: 'play', cardId: C('circle', 5) });
    expect(game.drawStack).toBe(3);
    expect(game.drawStackType).toBe(3);
    expect(game.turn).toBe(1);

    expect(legalPlays(game, 1)).toEqual([{ type: 'play', cardId: C('triangle', 5) }]);
    expect(canPlayCard(game, C('cross', 7))).toBe(false);

    accept(game, { type: 'play', cardId: C('triangle', 5) });
    expect(game.drawStack).toBe(6);
    expect(game.turn).toBe(0);

    const before = game.players[0].hand.length;
    accept(game, { type: 'draw' });
    expect(game.players[0].hand).toHaveLength(before + 6);
    expect(game.drawStack).toBe(0);
  });

  it('Pick Three behaves as a plain card when the rule is disabled', () => {
    const game = table(
      [
        [C('circle', 5), C('circle', 4)],
        [C('triangle', 5), C('cross', 7)],
      ],
      C('circle', 3),
      { rules: { pickThree: false } },
    );
    accept(game, { type: 'play', cardId: C('circle', 5) });
    expect(game.drawStack).toBe(0);
    expect(game.turn).toBe(1);
  });

  it('Suspension (8) skips the next player', () => {
    const game = table(
      [
        [C('square', 8), C('square', 11)],
        [C('circle', 7), C('triangle', 7)],
      ],
      C('square', 3),
    );
    accept(game, { type: 'play', cardId: C('square', 8) });
    expect(game.turn).toBe(0);
    expect(legalPlays(game, 0)).toEqual([{ type: 'play', cardId: C('square', 11) }]);
    expect(legalPlays(game, 1)).toHaveLength(0);
  });

  it('General Market (14) makes every other player draw one card and keeps the turn', () => {
    const game = table(
      [
        [C('cross', 14), C('circle', 4)],
        [C('circle', 7), C('triangle', 7)],
        [C('circle', 10), C('square', 10)],
      ],
      C('cross', 3),
    );
    expect(game.players.map((p) => p.hand.length)).toEqual([2, 2, 2]);
    accept(game, { type: 'play', cardId: C('cross', 14) });
    expect(game.players.map((p) => p.hand.length)).toEqual([1, 3, 3]);
    expect(game.turn).toBe(0);
    expect(game.drawStack).toBe(0);
  });

  it('Goje lets a matching number of the wrong shape demand that number', () => {
    const gojeCard = C('cross', 13);
    const game = table(
      [
        [gojeCard, C('circle', 4)],
        [C('circle', 13), C('circle', 7)],
      ],
      C('square', 13),
    );
    expect(canGojeCard(game, gojeCard)).toBe(true);
    expect(canPlayCard(game, gojeCard)).toBe(true);
    expect(legalPlays(game, 0)).toEqual(
      expect.arrayContaining([
        { type: 'play', cardId: gojeCard },
        { type: 'play', cardId: gojeCard, goje: true },
      ]),
    );

    accept(game, { type: 'play', cardId: gojeCard, goje: true });
    expect(game.gojeNumber).toBe(13);
    expect(game.turn).toBe(1);

    // Only a card of the demanded number (or a Whot) answers a Goje.
    expect(canPlayCard(game, C('circle', 7))).toBe(false);
    expect(legalPlays(game, 1)).toEqual([{ type: 'play', cardId: C('circle', 13) }]);

    accept(game, { type: 'play', cardId: C('circle', 13) });
    expect(game.gojeNumber).toBeNull();
    expect(game.turn).toBe(0);
  });

  it('Goje costs the next player one card when they cannot answer', () => {
    const game = table(
      [
        [C('cross', 13), C('circle', 4)],
        [C('triangle', 7), C('circle', 7)],
      ],
      C('square', 13),
    );
    accept(game, { type: 'play', cardId: C('cross', 13), goje: true });
    expect(legalPlays(game, 1)).toHaveLength(0);
    accept(game, { type: 'draw' });
    expect(game.players[1].hand).toHaveLength(3);
    expect(game.gojeNumber).toBeNull();
    expect(game.turn).toBe(0);
  });

  it('Whot is wild and the called shape must be followed by the next player', () => {
    const game = table(
      [
        [C('circle', 4), WHOT_A],
        [C('star', 7), C('circle', 7)],
      ],
      C('circle', 3),
    );
    const whotMoves = legalPlays(game, 0).filter((m) => m.type === 'play' && m.cardId === WHOT_A);
    expect(whotMoves).toHaveLength(SHAPES.length);

    accept(game, { type: 'play', cardId: WHOT_A, call: 'star' });
    expect(game.activeCard).toBe(WHOT_A);
    expect(game.calledShape).toBe('star');
    expect(game.turn).toBe(1);

    expect(canPlayCard(game, C('circle', 7))).toBe(false);
    expect(legalPlays(game, 1)).toEqual([{ type: 'play', cardId: C('star', 7) }]);
  });

  it('a player may not play a card that matches neither shape nor number', () => {
    const game = table(
      [
        [C('triangle', 10), C('circle', 4)],
        [C('circle', 7), C('triangle', 7)],
      ],
      C('circle', 3),
    );
    expect(canPlayCard(game, C('triangle', 10))).toBe(false);
    expect(applyMoveInPlace(game, { type: 'play', cardId: C('triangle', 10) })).toBe(false);
    expect(legalPlays(game, 0)).toEqual([{ type: 'play', cardId: C('circle', 4) }]);
  });

  it('a player who cannot match draws one card and the turn passes', () => {
    const game = table(
      [
        [C('triangle', 10), C('square', 10)],
        [C('circle', 7), C('triangle', 7)],
      ],
      C('circle', 3),
    );
    expect(legalPlays(game, 0)).toHaveLength(0);
    accept(game, { type: 'draw' });
    expect(game.players[0].hand).toHaveLength(3);
    expect(game.turn).toBe(1);
  });
});

describe('Check Up', () => {
  it('requires declaring after the last card is played', () => {
    const game = table(
      [[C('circle', 4)], [C('circle', 7), C('triangle', 7)]],
      C('circle', 3),
    );
    accept(game, { type: 'play', cardId: C('circle', 4) });
    expect(game.phase).toBe('checkUp');
    expect(game.checkUpFor).toBe(0);
    expect(game.winner).toBeNull();

    expect(declareCheckUp(game, 1)).toBe(false);
    expect(declareCheckUp(game, 0)).toBe(true);
    expect(game.phase).toBe('ended');
    expect(game.winner).toBe(0);
  });

  it('penalises a player who fails to declare Check Up with two cards', () => {
    const game = table(
      [[C('circle', 4)], [C('circle', 7), C('triangle', 7)]],
      C('circle', 3),
    );
    accept(game, { type: 'play', cardId: C('circle', 4) });
    expect(missCheckUp(game, 0)).toBe(true);
    expect(game.phase).toBe('playing');
    expect(game.checkUpFor).toBeNull();
    expect(game.winner).toBeNull();
    expect(game.players[0].hand).toHaveLength(2);
    expect(game.turn).toBe(1);
  });

  it('ends the game immediately when the Check Up rule is disabled', () => {
    const game = table(
      [[C('circle', 4)], [C('circle', 7), C('triangle', 7)]],
      C('circle', 3),
      { rules: { checkUp: false } },
    );
    accept(game, { type: 'play', cardId: C('circle', 4) });
    expect(game.phase).toBe('ended');
    expect(game.winner).toBe(0);
  });
});

describe('AI observation (hidden information)', () => {
  it('contains only public information and no opponent hands or draw pile', () => {
    const game = table(
      [
        [C('circle', 1), C('circle', 10)],
        [C('circle', 7), C('triangle', 7), C('square', 7)],
      ],
      C('circle', 3),
      { turn: 1, drawPile: [C('star', 4), C('star', 5), C('cross', 10), C('cross', 11)] },
    );
    const obs = observe(game, 1);

    expect(obs.me).toBe(1);
    expect(obs.myHand).toEqual([C('circle', 7), C('triangle', 7), C('square', 7)]);
    expect(obs.handCounts).toEqual([2, 3]);
    expect(obs.drawPileCount).toBe(4);
    expect(obs.discard[obs.discard.length - 1]).toBe(C('circle', 3));

    expect(obs).not.toHaveProperty('players');
    expect(obs).not.toHaveProperty('drawPile');
    expect(Object.keys(obs).sort()).toEqual(
      [
        'activeCard',
        'calledShape',
        'checkUpFor',
        'direction',
        'discard',
        'drawPileCount',
        'drawStack',
        'drawStackType',
        'gojeNumber',
        'handCounts',
        'me',
        'myHand',
        'phase',
        'playersCount',
        'plays',
        'rules',
        'signals',
        'turn',
        'turnSeq',
        'winner',
      ].sort(),
    );
  });

  it('does not change when hidden opponent cards or the draw-pile order change', () => {
    const game = table(
      [
        [C('circle', 1), C('circle', 10)],
        [C('circle', 7), C('triangle', 7), C('square', 7)],
      ],
      C('circle', 3),
      { turn: 1, drawPile: [C('star', 4), C('star', 5), C('cross', 10), C('cross', 11)] },
    );
    const obs = observe(game, 1);

    const changed = cloneState(game);
    changed.players[0].hand = [C('triangle', 10), C('square', 10)];
    changed.drawPile = [...changed.drawPile].reverse();

    // Same number of opponent cards, completely different hidden cards and draw order.
    expect(changed.players[0].hand).not.toEqual(game.players[0].hand);
    expect(changed.drawPile).not.toEqual(game.drawPile);
    expect(observe(changed, 1)).toEqual(obs);
  });
});
