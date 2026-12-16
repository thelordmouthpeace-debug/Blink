/**
 * BLINK · WHOT card model.
 *
 * Deck: standard 54-card Nigerian Whot pack.
 *  - Circles: 1,2,3,4,5,7,8,10,11,12,13,14
 *  - Triangles: 1,2,3,4,5,7,8,10,11,12,13,14
 *  - Crosses: 1,2,3,5,7,10,11,13,14
 *  - Squares: 1,2,3,5,7,10,11,13,14
 *  - Stars: 1,2,3,4,5,7,8
 *  - Five wild "Whot" cards numbered 20
 *  Total: 12 + 12 + 9 + 9 + 7 + 5 = 54 cards.
 */

export const SHAPES = ['circle', 'triangle', 'cross', 'square', 'star'] as const;
export type Shape = (typeof SHAPES)[number];
export type CardKind = Shape | 'whot';

export const WHOT_NUMBER = 20;

export const SHAPE_LABEL: Record<CardKind, string> = {
  circle: 'Circle',
  triangle: 'Triangle',
  cross: 'Cross',
  square: 'Square',
  star: 'Star',
  whot: 'Whot',
};

export const SHAPE_NICK: Record<Shape, string> = {
  circle: 'Ball',
  triangle: 'Angle',
  cross: 'Cross',
  square: 'Carpet',
  star: 'Star',
};

const DECK_SPEC: Record<Shape, readonly number[]> = {
  circle: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
  triangle: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
  cross: [1, 2, 3, 5, 7, 10, 11, 13, 14],
  square: [1, 2, 3, 5, 7, 10, 11, 13, 14],
  star: [1, 2, 3, 4, 5, 7, 8],
};

export const WHOT_COPIES = 5;
export const DECK_SIZE = 54;

export interface Card {
  id: number;
  kind: CardKind;
  number: number;
}

function buildDeck(): Card[] {
  const cards: Card[] = [];
  let id = 0;
  for (const kind of SHAPES) {
    for (const number of DECK_SPEC[kind]) {
      cards.push({ id: id++, kind, number });
    }
  }
  for (let i = 0; i < WHOT_COPIES; i++) {
    cards.push({ id: id++, kind: 'whot', number: WHOT_NUMBER });
  }
  return cards;
}

export const DECK: readonly Card[] = buildDeck();
export const CARD_KIND: readonly CardKind[] = DECK.map((c) => c.kind);
export const CARD_NUMBER: readonly number[] = DECK.map((c) => c.number);
export const ALL_CARD_IDS: readonly number[] = DECK.map((c) => c.id);

const CARD_ID_BY_KEY = new Map<string, number>();
for (const c of DECK) CARD_ID_BY_KEY.set(`${c.kind}:${c.number}`, c.id);

/** Deterministic id lookup — used by tests and card construction helpers. */
export function cardIdOf(kind: CardKind, number: number): number {
  const id = CARD_ID_BY_KEY.get(`${kind}:${number}`);
  if (id === undefined) throw new Error(`No WHOT card ${kind} ${number} exists in the deck`);
  return id;
}

export function cardsOfShape(kind: CardKind): number[] {
  const out: number[] = [];
  for (const c of DECK) if (c.kind === kind) out.push(c.id);
  return out;
}

export function cardsOfNumber(number: number): number[] {
  const out: number[] = [];
  for (const c of DECK) if (c.number === number) out.push(c.id);
  return out;
}

export type RawSpecial =
  | 'holdOn'
  | 'pickTwo'
  | 'pickThree'
  | 'suspension'
  | 'generalMarket'
  | 'whot'
  | null;

export function specialForNumber(number: number): RawSpecial {
  switch (number) {
    case 1:
      return 'holdOn';
    case 2:
      return 'pickTwo';
    case 5:
      return 'pickThree';
    case 8:
      return 'suspension';
    case 14:
      return 'generalMarket';
    case WHOT_NUMBER:
      return 'whot';
    default:
      return null;
  }
}

export const RAW_SPECIAL: readonly RawSpecial[] = DECK.map((c) => specialForNumber(c.number));

/** Point value in classic Whot scoring: stars count double, Whot cards count 20. */
export function cardPoints(id: number): number {
  const kind = CARD_KIND[id];
  if (kind === 'whot') return 20;
  if (kind === 'star') return CARD_NUMBER[id] * 2;
  return CARD_NUMBER[id];
}

export function cardName(id: number): string {
  const kind = CARD_KIND[id];
  if (kind === 'whot') return 'Whot (wild)';
  return `${SHAPE_LABEL[kind]} ${CARD_NUMBER[id]}`;
}

export function isPlainNumberCard(id: number): boolean {
  return RAW_SPECIAL[id] === null;
}

export function handPoints(hand: readonly number[]): number {
  return hand.reduce((sum, id) => sum + cardPoints(id), 0);
}
