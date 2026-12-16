/**
 * BLINK · WHOT rules engine.
 *
 * A deterministic, seedable state machine that implements Naija Whot:
 *  - match the active card by SHAPE or by NUMBER, or play a Whot (wild) and call a shape
 *  - 1  = Hold On        (the player plays again)
 *  - 2  = Pick Two       (defensible stack: next player plays a 2 or draws 2 per stacked 2)
 *  - 5  = Pick Three     (defensible stack: next player plays a 5 or draws 3 per stacked 5)
 * 8  = Suspension      (next player is skipped; Star 8 skips two in 3+ player games)
 *  - 14 = General Market (every other player draws 1, then the player plays again)
 *  - 20 = Whot           (wild: call the shape the next player must follow)
 *  - Goje (house rule, toggleable): a plain number-match of a different shape can be called
 *    to force the next player to answer the same NUMBER or draw one.
 *  - Check Up (toggleable): the player must declare "Check Up" when playing their last card,
 *    otherwise they draw two and play continues.
 *
 * The AI only ever receives an Observation built by `observe()` — it never touches hidden cards.
 */

import {
  CARD_KIND,
  CARD_NUMBER,
  DECK_SIZE,
  SHAPES,
  isPlainNumberCard,
  specialForNumber,
  type Shape,
} from './cards';

export interface RuleSet {
  name: string;
  startHand: number;
  /** 5 behaves as Pick Three (otherwise a plain 5). */
  pickThree: boolean;
  /** A Star 8 skips two players in games with 3+ players. */
  starEightDoubleSkip: boolean;
  /** 14 General Market: every other player draws one card. */
  generalMarketDraws: boolean;
  /** Goje: force the next player to answer the active NUMBER. */
  goje: boolean;
  /** Last card must be declared with "Check Up", else penalty draw two. */
  checkUp: boolean;
  /** A Whot card may also reverse the direction of play. */
  directionChange: boolean;
}

export const DEFAULT_RULES: RuleSet = {
  name: 'Naija Whot · BLINK Standard',
  startHand: 6,
  pickThree: true,
  starEightDoubleSkip: true,
  generalMarketDraws: true,
  goje: true,
  checkUp: true,
  directionChange: false,
};

export interface PlayerState {
  id: number;
  name: string;
  isAI: boolean;
  hand: number[];
}

export type SignalReason = 'noMatch' | 'pickStack' | 'goje';

/** Public evidence: a player could not (or chose not to) play and drew from the market. */
export interface Signal {
  player: number;
  reason: SignalReason;
  /** Shape the player had to follow at that moment (null when unrestricted). */
  shape: Shape | null;
  /** Number the player had to match at that moment (null when none). */
  number: number | null;
  stackType: 2 | 3 | null;
  gojeNumber: number | null;
  /** True when the player had no legal card at all (strong evidence). */
  forced: boolean;
  turnSeq: number;
}

export interface PlayRecord {
  turnSeq: number;
  player: number;
  kind: 'play' | 'draw' | 'checkUp' | 'penalty';
  cardId?: number;
  call?: Shape | null;
  goje?: boolean;
  note?: string;
  drawn?: number;
}

export interface GameState {
  rules: RuleSet;
  players: PlayerState[];
  /** Market: index 0 is the bottom, last element is the top card drawn next. */
  drawPile: number[];
  /** Face-up pile; the last element is the active card. */
  discard: number[];
  activeCard: number;
  calledShape: Shape | null;
  gojeNumber: number | null;
  turn: number;
  direction: 1 | -1;
  /** Cards owed to the player who must answer a Pick Two / Pick Three stack. */
  drawStack: number;
  drawStackType: 2 | 3 | null;
  phase: 'playing' | 'checkUp' | 'ended';
  winner: number | null;
  checkUpFor: number | null;
  checkUpNextTurn: number | null;
  signals: Signal[];
  plays: PlayRecord[];
  turnSeq: number;
  rngState: number;
  startPlayer: number;
  drawnCount: number[];
  trigger: 'newGame' | 'play' | 'draw' | 'penalty' | 'checkUp' | 'resume';
}

export type Move =
  | { type: 'play'; cardId: number; call?: Shape; goje?: boolean }
  | { type: 'draw' }
  | { type: 'checkUp' }
  | { type: 'missCheckUp' };

export interface NewGameOptions {
  rules?: Partial<RuleSet>;
  names?: string[];
  ai?: boolean[];
  seed?: number;
  startPlayer?: number;
  /** Deal a fixed hand to player 0 (tests / puzzles). */
  presetHands?: number[][];
  presetDrawPile?: number[];
  presetActive?: number;
  presetTurn?: number;
}

export function resolveRules(partial?: Partial<RuleSet>): RuleSet {
  return { ...DEFAULT_RULES, ...partial };
}

// ---------------------------------------------------------------------------
// RNG (mulberry32, state kept inside GameState for reproducible replays)
// ---------------------------------------------------------------------------

export function nextRandom(state: { rngState: number }): number {
  let t = (state.rngState = (state.rngState + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function shuffleInPlace(arr: number[], state: { rngState: number }): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom(state) * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

// ---------------------------------------------------------------------------
// Game construction
// ---------------------------------------------------------------------------

export function createGame(options: NewGameOptions = {}): GameState {
  const rules = resolveRules(options.rules);
  const count = Math.max(2, options.names?.length ?? 2);
  const names = options.names ?? Array.from({ length: count }, (_, i) => (i === 0 ? 'You' : 'BLINK AI'));
  const ai = options.ai ?? Array.from({ length: count }, (_, i) => i !== 0);
  const seed = options.seed ?? 0x9e3779b9;

  const state: GameState = {
    rules,
    players: names.map((name, id) => ({ id, name, isAI: ai[id] ?? false, hand: [] })),
    drawPile: [],
    discard: [],
    activeCard: 0,
    calledShape: null,
    gojeNumber: null,
    turn: 0,
    direction: 1,
    drawStack: 0,
    drawStackType: null,
    phase: 'playing',
    winner: null,
    checkUpFor: null,
    checkUpNextTurn: null,
    signals: [],
    plays: [],
    turnSeq: 0,
    rngState: seed >>> 0 || 1,
    startPlayer: 0,
    drawnCount: names.map(() => 0),
    trigger: 'newGame',
  };

  if (options.presetHands) {
    const used = new Set<number>();
    options.presetHands.forEach((hand, i) => {
      state.players[i].hand = [...hand];
      hand.forEach((id) => used.add(id));
    });
    const rest = [];
    for (let id = 0; id < DECK_SIZE; id++) if (!used.has(id)) rest.push(id);
    if (options.presetDrawPile) {
      const pileSet = new Set(options.presetDrawPile);
      state.drawPile = [...options.presetDrawPile];
      for (const id of rest) if (!pileSet.has(id)) state.discard.push(id);
    } else {
      shuffleInPlace(rest, state);
      state.drawPile = rest;
    }
    const active = options.presetActive ?? state.drawPile.pop() ?? 0;
    state.activeCard = active;
    state.calledShape = null;
    // Face-up discard invariant: the active card is always the last element.
    state.discard = state.discard.filter((id) => id !== active);
    state.discard.push(active);
    state.turn = options.presetTurn ?? 0;
    state.startPlayer = state.turn;
    return state;
  }

  const all: number[] = [];
  for (let id = 0; id < DECK_SIZE; id++) all.push(id);
  shuffleInPlace(all, state);

  let cursor = all.length - 1;
  for (let round = 0; round < rules.startHand; round++) {
    for (const p of state.players) p.hand.push(all[cursor--]);
  }
  // First call card: never start on a Whot card, prefer a plain number card.
  let activeIdx = cursor;
  if (CARD_KIND[all[activeIdx]] === 'whot') {
    let found = -1;
    for (let i = cursor - 1; i >= 0; i--) {
      if (CARD_KIND[all[i]] !== 'whot') {
        found = i;
        break;
      }
    }
    if (found >= 0) {
      const tmp = all[activeIdx];
      all[activeIdx] = all[found];
      all[found] = tmp;
    }
  }
  state.activeCard = all[activeIdx];
  cursor--;
  state.drawPile = all.slice(0, cursor + 1);
  state.discard = [state.activeCard];
  const starter =
    options.startPlayer !== undefined
      ? options.startPlayer
      : options.seed !== undefined
        ? Math.abs(options.seed) % state.players.length
        : 0;
  state.turn = starter;
  state.startPlayer = starter;
  return state;
}

export function cloneState(state: GameState): GameState {
  return {
    ...state,
    rules: state.rules,
    players: state.players.map((p) => ({ ...p, hand: [...p.hand] })),
    drawPile: [...state.drawPile],
    discard: [...state.discard],
    signals: state.signals.map((s) => ({ ...s })),
    plays: state.plays.map((p) => ({ ...p })),
    drawnCount: [...state.drawnCount],
  };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export function playerCount(state: GameState): number {
  return state.players.length;
}

export function nextPlayer(state: GameState, from: number, skip = 0): number {
  const n = state.players.length;
  const capped = Math.min(skip, n - 1);
  let idx = from;
  for (let i = 0; i <= capped; i++) idx = (idx + state.direction + n) % n;
  return idx;
}

/** The shape a player must follow right now (null when the active card is not shape-demanding). */
export function demandedShape(state: GameState): Shape | null {
  if (state.drawStack > 0 || state.gojeNumber !== null) return null;
  const kind = CARD_KIND[state.activeCard];
  if (kind === 'whot') return state.calledShape;
  return kind;
}

/** Card number that answers (or starts) a Pick Two / Pick Three stack. */
export function stackNumber(type: 2 | 3): number {
  return type === 2 ? 2 : 5;
}

/** The number a player must match right now, if any. */
export function demandedNumber(state: GameState): number | null {
  if (state.drawStack > 0) return stackNumber(state.drawStackType ?? 2);
  if (state.gojeNumber !== null) return state.gojeNumber;
  const kind = CARD_KIND[state.activeCard];
  return kind === 'whot' ? null : CARD_NUMBER[state.activeCard];
}

export function canPlayCard(state: GameState, cardId: number): boolean {
  if (state.drawStack > 0) return CARD_NUMBER[cardId] === stackNumber(state.drawStackType ?? 2);
  if (state.gojeNumber !== null) {
    return CARD_NUMBER[cardId] === state.gojeNumber || CARD_KIND[cardId] === 'whot';
  }
  const kind = CARD_KIND[cardId];
  if (kind === 'whot') return true;
  const activeKind = CARD_KIND[state.activeCard];
  if (activeKind === 'whot') return kind === state.calledShape;
  return kind === activeKind || CARD_NUMBER[cardId] === CARD_NUMBER[state.activeCard];
}

/** Goje is available when a plain number card matches the active NUMBER but not its shape. */
export function canGojeCard(state: GameState, cardId: number): boolean {
  if (!state.rules.goje) return false;
  if (state.drawStack > 0 || state.gojeNumber !== null) return false;
  if (!isPlainNumberCard(cardId)) return false;
  const activeKind = CARD_KIND[state.activeCard];
  if (activeKind === 'whot') return false;
  if (CARD_NUMBER[cardId] !== CARD_NUMBER[state.activeCard]) return false;
  return CARD_KIND[cardId] !== activeKind;
}

/**
 * Legal play moves. Whot cards are expanded into one move per shape call so that
 * every legal decision can be evaluated individually.
 */
export function legalPlays(state: GameState, player: number): Move[] {
  if (state.phase !== 'playing' || state.turn !== player) return [];
  const hand = state.players[player].hand;
  const moves: Move[] = [];
  for (const cardId of hand) {
    if (!canPlayCard(state, cardId)) continue;
    if (CARD_KIND[cardId] === 'whot') {
      for (const shape of SHAPES) moves.push({ type: 'play', cardId, call: shape });
    } else {
      moves.push({ type: 'play', cardId });
      if (canGojeCard(state, cardId)) moves.push({ type: 'play', cardId, goje: true });
    }
  }
  return moves;
}

export function hasLegalPlay(state: GameState, player: number): boolean {
  return state.players[player].hand.some((id) => canPlayCard(state, id));
}

// ---------------------------------------------------------------------------
// Low-level actions (mutating, used by both the UI engine and the AI search)
// ---------------------------------------------------------------------------

function removeFromHand(hand: number[], cardId: number): void {
  const idx = hand.indexOf(cardId);
  if (idx >= 0) hand.splice(idx, 1);
}

function reshuffleDiscard(state: GameState): void {
  if (state.discard.length <= 1) return;
  const top = state.discard.pop()!;
  const rest = state.discard;
  state.discard = [top];
  shuffleInPlace(rest, state);
  state.drawPile = rest;
}

export function drawCardsToHand(state: GameState, player: number, count: number): number {
  let drawn = 0;
  for (let i = 0; i < count; i++) {
    if (state.drawPile.length === 0) reshuffleDiscard(state);
    if (state.drawPile.length === 0) break;
    const cardId = state.drawPile.pop()!;
    state.players[player].hand.push(cardId);
    drawn++;
  }
  state.drawnCount[player] += drawn;
  return drawn;
}

function pushSignal(
  state: GameState,
  player: number,
  reason: SignalReason,
  opts: { shape?: Shape | null; number?: number | null; stackType?: 2 | 3 | null; gojeNumber?: number | null; forced: boolean },
): void {
  state.signals.push({
    player,
    reason,
    shape: opts.shape ?? null,
    number: opts.number ?? null,
    stackType: opts.stackType ?? null,
    gojeNumber: opts.gojeNumber ?? null,
    forced: opts.forced,
    turnSeq: state.turnSeq,
  });
}

/** Apply a legal card play in place. Returns true if the move was applied. */
export function applyPlayInPlace(
  state: GameState,
  player: number,
  cardId: number,
  call?: Shape,
  goje?: boolean,
): boolean {
  if (state.phase !== 'playing' || state.turn !== player) return false;
  const hand = state.players[player].hand;
  if (!hand.includes(cardId) || !canPlayCard(state, cardId)) return false;

  const kind = CARD_KIND[cardId];
  const number = CARD_NUMBER[cardId];
  const special = specialForNumber(number);
  if (kind === 'whot' && !call) return false;

  const prevStack = state.drawStack;
  const prevStackType = state.drawStackType;
  const gojeMove = !!goje && canGojeCard(state, cardId);

  removeFromHand(hand, cardId);
  state.discard.push(cardId);
  state.activeCard = cardId;
  state.calledShape = kind === 'whot' ? (call as Shape) : null;
  state.gojeNumber = null;
  state.turnSeq++;
  state.trigger = 'play';

  let nextTurn = nextPlayer(state, player);

  const isPickThree = special === 'pickThree' && state.rules.pickThree;

  if (special === 'pickTwo' || isPickThree) {
    const size = special === 'pickTwo' ? 2 : 3;
    const type: 2 | 3 = size === 2 ? 2 : 3;
    state.drawStack = prevStack > 0 && prevStackType === type ? prevStack + size : size;
    state.drawStackType = type;
    nextTurn = nextPlayer(state, player);
  } else if (special === 'holdOn') {
    state.drawStack = 0;
    state.drawStackType = null;
    nextTurn = player;
  } else if (special === 'suspension') {
    state.drawStack = 0;
    state.drawStackType = null;
    const doubleSkip = kind === 'star' && state.rules.starEightDoubleSkip && state.players.length > 2;
    nextTurn = nextPlayer(state, player, doubleSkip ? 2 : 1);
  } else if (special === 'generalMarket') {
    state.drawStack = 0;
    state.drawStackType = null;
    if (state.rules.generalMarketDraws) {
      for (const p of state.players) {
        if (p.id !== player) drawCardsToHand(state, p.id, 1);
      }
    }
    nextTurn = player;
  } else if (special === 'whot') {
    state.drawStack = 0;
    state.drawStackType = null;
    nextTurn = nextPlayer(state, player);
  } else {
    state.drawStack = 0;
    state.drawStackType = null;
    if (gojeMove) state.gojeNumber = number;
    nextTurn = nextPlayer(state, player);
  }

  let note = '';
  if (kind === 'whot') note = `called ${call}`;
  else if (special === 'pickTwo') note = `pick two ×${state.drawStack}`;
  else if (isPickThree) note = `pick three ×${state.drawStack}`;
  else if (special === 'holdOn') note = 'hold on';
  else if (special === 'suspension') note = 'suspension';
  else if (special === 'generalMarket') note = 'general market';
  else if (gojeMove) note = `goje → answer ${number}`;

  state.plays.push({
    turnSeq: state.turnSeq,
    player,
    kind: 'play',
    cardId,
    call: kind === 'whot' ? (call as Shape) : null,
    goje: gojeMove,
    note,
  });

  // Finish after effects (general market draws still happen before the win check).
  if (hand.length === 0) {
    if (state.rules.checkUp) {
      state.phase = 'checkUp';
      state.checkUpFor = player;
      state.checkUpNextTurn = nextTurn;
      state.turn = player;
      state.trigger = 'play';
      return true;
    }
    state.phase = 'ended';
    state.winner = player;
    state.turn = player;
    return true;
  }

  state.turn = nextTurn;
  return true;
}

/** Apply a draw (forced stack draw, goje penalty or a normal market pick) in place. */
export function applyDrawInPlace(state: GameState, player: number): boolean {
  if (state.phase !== 'playing' || state.turn !== player) return false;

  if (state.drawStack > 0) {
    const stackType = state.drawStackType ?? 2;
    const owed = state.drawStack;
    pushSignal(state, player, 'pickStack', {
      stackType,
      forced: !hasMatchingNumber(state.players[player].hand, stackNumber(stackType)),
    });
    const drawn = drawCardsToHand(state, player, owed);
    state.drawStack = 0;
    state.drawStackType = null;
    state.turnSeq++;
    state.trigger = 'penalty';
    state.plays.push({ turnSeq: state.turnSeq, player, kind: 'penalty', drawn, note: `picked ${drawn}` });
    state.turn = nextPlayer(state, player);
    return true;
  }

  if (state.gojeNumber !== null) {
    const forcedNumber = state.gojeNumber;
    pushSignal(state, player, 'goje', {
      gojeNumber: forcedNumber,
      forced: !state.players[player].hand.some(
        (id) => CARD_NUMBER[id] === forcedNumber || CARD_KIND[id] === 'whot',
      ),
    });
    const drawn = drawCardsToHand(state, player, 1);
    state.gojeNumber = null;
    state.turnSeq++;
    state.trigger = 'penalty';
    state.plays.push({ turnSeq: state.turnSeq, player, kind: 'penalty', drawn, note: `goje penalty · picked ${drawn}` });
    state.turn = nextPlayer(state, player);
    return true;
  }

  const forced = !hasLegalPlay(state, player);
  const activeKind = CARD_KIND[state.activeCard];
  const wantedShape: Shape | null =
    activeKind === 'whot' ? state.calledShape : (activeKind as Shape);
  const wantedNumber = activeKind === 'whot' ? null : CARD_NUMBER[state.activeCard];
  if (forced) {
    pushSignal(state, player, 'noMatch', { shape: wantedShape, number: wantedNumber, forced: true });
  }
  const drawn = drawCardsToHand(state, player, 1);
  state.turnSeq++;
  state.trigger = 'draw';
  state.plays.push({ turnSeq: state.turnSeq, player, kind: 'draw', drawn, note: `picked ${drawn}` });
  state.turn = nextPlayer(state, player);
  return true;
}

function hasMatchingNumber(hand: number[], number: number): boolean {
  for (const id of hand) if (CARD_NUMBER[id] === number) return true;
  return false;
}

export function declareCheckUp(state: GameState, player: number): boolean {
  if (state.phase !== 'checkUp' || state.checkUpFor !== player) return false;
  state.phase = 'ended';
  state.winner = player;
  state.checkUpFor = null;
  state.turnSeq++;
  state.trigger = 'checkUp';
  state.plays.push({ turnSeq: state.turnSeq, player, kind: 'checkUp', note: 'Check Up!' });
  return true;
}

export function missCheckUp(state: GameState, player: number): boolean {
  if (state.phase !== 'checkUp' || state.checkUpFor !== player) return false;
  const nextTurn = state.checkUpNextTurn ?? nextPlayer(state, player);
  state.phase = 'playing';
  state.checkUpFor = null;
  state.checkUpNextTurn = null;
  const drawn = drawCardsToHand(state, player, 2);
  state.turnSeq++;
  state.trigger = 'penalty';
  state.plays.push({ turnSeq: state.turnSeq, player, kind: 'penalty', drawn, note: `missed Check Up · picked ${drawn}` });
  state.turn = nextTurn;
  return true;
}

/** Apply any move in place. Returns false when the move is not legal. */
export function applyMoveInPlace(state: GameState, move: Move): boolean {
  switch (move.type) {
    case 'play':
      return applyPlayInPlace(state, state.turn, move.cardId, move.call, move.goje);
    case 'draw':
      return applyDrawInPlace(state, state.turn);
    case 'checkUp':
      return declareCheckUp(state, state.turn);
    case 'missCheckUp':
      return missCheckUp(state, state.turn);
    default:
      return false;
  }
}

export function applyMove(state: GameState, move: Move): GameState {
  const next = cloneState(state);
  applyMoveInPlace(next, move);
  next.trigger = next.trigger === 'newGame' ? 'resume' : next.trigger;
  return next;
}

// ---------------------------------------------------------------------------
// Observation: the ONLY information the AI is allowed to use.
// ---------------------------------------------------------------------------

export interface Observation {
  rules: RuleSet;
  me: number;
  playersCount: number;
  myHand: number[];
  activeCard: number;
  calledShape: Shape | null;
  gojeNumber: number | null;
  handCounts: number[];
  turn: number;
  direction: 1 | -1;
  drawStack: number;
  drawStackType: 2 | 3 | null;
  drawPileCount: number;
  /** Face-up discard pile (public information); last element is the active card. */
  discard: number[];
  /** Public signals: forced draws and the circumstances around them. */
  signals: Signal[];
  /** Public play log. Draw records contain counts only, never card identities. */
  plays: PlayRecord[];
  turnSeq: number;
  phase: 'playing' | 'checkUp' | 'ended';
  checkUpFor: number | null;
  winner: number | null;
}

/**
 * Build the public observation for `viewer`.
 *
 * SECURITY / FAIRNESS CONTRACT: the observation contains NO hidden information:
 * only the viewer's own hand, face-up cards, public counts and public history.
 * Opponent hands and the draw-pile order are deliberately omitted.
 */
export function observe(state: GameState, viewer: number): Observation {
  return {
    rules: { ...state.rules },
    me: viewer,
    playersCount: state.players.length,
    myHand: [...state.players[viewer].hand],
    activeCard: state.activeCard,
    calledShape: state.calledShape,
    gojeNumber: state.gojeNumber,
    handCounts: state.players.map((p) => p.hand.length),
    turn: state.turn,
    direction: state.direction,
    drawStack: state.drawStack,
    drawStackType: state.drawStackType,
    drawPileCount: state.drawPile.length,
    discard: [...state.discard],
    signals: state.signals.map((s) => ({ ...s })),
    plays: state.plays.map((p) => ({ ...p })),
    turnSeq: state.turnSeq,
    phase: state.phase,
    checkUpFor: state.checkUpFor,
    winner: state.winner,
  };
}
