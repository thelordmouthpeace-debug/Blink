import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CARD_KIND,
  CARD_NUMBER,
  SHAPE_LABEL,
  SHAPE_NICK,
  cardName,
  handPoints,
  type Shape,
} from './game/cards';
import {
  applyMoveInPlace,
  cloneState,
  createGame,
  declareCheckUp,
  missCheckUp,
  observe,
  type GameState,
  type Move,
  type PlayRecord,
} from './game/rules';
import {
  DEFAULT_DIFFICULTY,
  DIFFICULTY_INFO,
  DIFFICULTY_ORDER,
  decideMove,
  type AIDecision,
  type Difficulty,
} from './ai/decision';
import { legalMovesFromObservation } from './ai/simulate';
import { hashObservation } from './ai/random';
import { CardBack, CardView, ShapeIcon } from './ui/CardView';
import { setSoundEnabled, soundEnabled, sfx } from './ui/sfx';

const AI_DELAY_MS = 420;
const AI_NAMES = ['You', 'BLINK AI'];
const DEFAULT_NAMES = ['Player 1', 'Player 2', 'Player 3', 'Player 4'];

type GameMode = 'ai' | 'local';

interface MatchConfig {
  mode: GameMode;
  names: string[];
  ai: boolean[];
  difficulty: Difficulty;
  target: number;
}

interface RoundResult {
  winner: number;
  gained: number;
  remaining: number[];
}

type PlayMove = Extract<Move, { type: 'play' }>;

const MATCH_TARGETS: Array<{ value: number; label: string }> = [
  { value: 25, label: 'First to 25 points' },
  { value: 50, label: 'First to 50 points' },
  { value: 100, label: 'First to 100 points' },
  { value: 0, label: 'Free play — rounds forever' },
];

const RULES_ROWS: Array<{ key: string; text: string }> = [
  { key: 'Match', text: 'Play a card matching the active card’s shape or its number. Whot cards are wild: play one and call the next shape.' },
  { key: '1 · Hold On', text: 'You keep the turn and play again immediately.' },
  { key: '2 · Pick Two', text: 'The next player must answer with a 2 or pick 2 cards. Every stacked 2 adds 2 more to the pick.' },
  { key: '5 · Pick Three', text: 'The next player must answer with a 5 or pick 3 cards. Every stacked 5 adds 3 more to the pick.' },
  { key: '8 · Suspension', text: 'The next player loses their turn. A Star 8 skips two players.' },
  { key: '14 · General Market', text: 'Every other player picks one card from the market — then it is your turn again.' },
  { key: 'Goje', text: 'Play the same number as the active card as Goje: the next player must answer that exact number (or play a Whot) or pick 1. No free pick.' },
  { key: '20 · Whot', text: 'Wild card. Call a shape: the next player must follow the called shape (or play another Whot).' },
  { key: 'Check Up', text: 'Playing your last card? You must call Check Up to win. Hesitate and you pick 2 cards while play continues.' },
  { key: 'Scoring', text: 'The round winner scores the points left in every other hand — stars count double and a Whot counts 20. First to the match target wins.' },
];

function formatScore(score: number): string {
  if (score > 5000) return 'Forced win';
  if (score < -5000) return 'Forced loss';
  return score.toFixed(1);
}

function feedText(rec: PlayRecord, label: (seat: number) => string): string {
  const who = label(rec.player);
  switch (rec.kind) {
    case 'play': {
      if (rec.cardId === undefined) return `${who} played a card`;
      let t = cardName(rec.cardId);
      if (rec.call) t += ` — called ${SHAPE_LABEL[rec.call]}`;
      if (rec.goje) t += ' — GOJE!';
      return `${who} played ${t}`;
    }
    case 'draw':
      return `${who} picked from the market${rec.note ? ` (${rec.note})` : ''}`;
    case 'penalty':
      return `${who} picked ${rec.drawn ?? 0}${rec.note ? ` — ${rec.note}` : ''}`;
    case 'checkUp':
      return `${who} called CHECK UP!`;
    default:
      return '';
  }
}

function optionCopy(m: Move): { label: string; hint: string } {
  if (m.type !== 'play') return { label: 'Continue', hint: '' };
  const base = cardName(m.cardId);
  if (m.call) return { label: `${base} → call ${SHAPE_LABEL[m.call]}`, hint: SHAPE_NICK[m.call] };
  if (m.goje) {
    return { label: `GOJE! — force number ${CARD_NUMBER[m.cardId]}`, hint: 'Next player must answer that number or pick 1 · no free pick' };
  }
  return { label: base, hint: 'Play normally' };
}

function chooserCopy(options: PlayMove[]): string {
  if (options.some((o) => o.call)) {
    return 'This Whot is wild — call the shape the next player must follow.';
  }
  if (options.some((o) => o.goje)) {
    return 'Play it normally, or call GOJE to force the next player to answer that number or pick 1 (no free pick).';
  }
  return 'Choose how you want to play this card.';
}

export default function App() {
  // ------------------------------------------------------------------
  // Screen / match configuration
  // ------------------------------------------------------------------
  const [screen, setScreen] = useState<'menu' | 'game'>('menu');
  const [config, setConfig] = useState<MatchConfig>(() => ({
    mode: 'ai',
    names: [...AI_NAMES],
    ai: [false, true],
    difficulty: DEFAULT_DIFFICULTY,
    target: 50,
  }));
  const [difficulty, setDifficulty] = useState<Difficulty>(DEFAULT_DIFFICULTY);
  const [game, setGame] = useState<GameState>(() =>
    createGame({ names: AI_NAMES, ai: [false, true], seed: Date.now() >>> 0, startPlayer: 0 }),
  );
  const [roundNumber, setRoundNumber] = useState(1);
  const [roundWins, setRoundWins] = useState<number[]>(() => [0, 0]);
  const [points, setPoints] = useState<number[]>(() => [0, 0]);
  const [roundResult, setRoundResult] = useState<RoundResult | null>(null);
  const [lastDecision, setLastDecision] = useState<AIDecision | null>(null);
  const [aiThinking, setAiThinking] = useState(false);
  const [chooser, setChooser] = useState<{ cardId: number; options: PlayMove[] } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);
  const [revealedSeat, setRevealedSeat] = useState<number | null>(null);
  const [soundOn, setSoundOn] = useState<boolean>(() => soundEnabled());

  // Menu drafts (kept in sync when opening the menu).
  const [menuMode, setMenuMode] = useState<GameMode>('ai');
  const [menuDifficulty, setMenuDifficulty] = useState<Difficulty>(DEFAULT_DIFFICULTY);
  const [menuTarget, setMenuTarget] = useState(50);
  const [menuLocalCount, setMenuLocalCount] = useState(2);
  const [menuNames, setMenuNames] = useState<string[]>(DEFAULT_NAMES);

  const gameNonce = useRef(1);
  const roundId = useRef(1);
  const countedRound = useRef(0);

  // ------------------------------------------------------------------
  // Match lifecycle
  // ------------------------------------------------------------------
  const buildConfigFromMenu = useCallback((): MatchConfig => {
    if (menuMode === 'ai') {
      return {
        mode: 'ai',
        names: [...AI_NAMES],
        ai: [false, true],
        difficulty: menuDifficulty,
        target: menuTarget,
      };
    }
    const count = Math.min(4, Math.max(2, menuLocalCount));
    const names = Array.from({ length: count }, (_, i) => {
      const raw = (menuNames[i] ?? '').trim().slice(0, 16);
      return raw || `Player ${i + 1}`;
    });
    return {
      mode: 'local',
      names,
      ai: names.map(() => false),
      difficulty: menuDifficulty,
      target: menuTarget,
    };
  }, [menuMode, menuDifficulty, menuTarget, menuLocalCount, menuNames]);

  const startMatch = useCallback((cfg: MatchConfig) => {
    gameNonce.current += 1;
    roundId.current += 1;
    const seed = (Date.now() ^ Math.imul(gameNonce.current, 0x9e3779b1)) >>> 0;
    const next = createGame({ names: cfg.names, ai: cfg.ai, seed, startPlayer: 0 });
    setConfig(cfg);
    setDifficulty(cfg.difficulty);
    setGame(next);
    setRoundNumber(1);
    setRoundWins(cfg.names.map(() => 0));
    setPoints(cfg.names.map(() => 0));
    setRoundResult(null);
    setLastDecision(null);
    setAiThinking(false);
    setChooser(null);
    setToast(null);
    setResultOpen(false);
    setRevealedSeat(null);
    setScreen('game');
  }, []);

  const startFromMenu = () => {
    sfx.click();
    startMatch(buildConfigFromMenu());
  };

  const startNextRound = useCallback(() => {
    gameNonce.current += 1;
    roundId.current += 1;
    const nextRoundNumber = roundNumber + 1;
    const seed = (Date.now() ^ Math.imul(gameNonce.current, 0x9e3779b1)) >>> 0;
    const next = createGame({
      names: config.names,
      ai: config.ai,
      seed,
      startPlayer: (nextRoundNumber - 1) % config.names.length,
    });
    setRoundNumber(nextRoundNumber);
    setGame(next);
    setRoundResult(null);
    setLastDecision(null);
    setAiThinking(false);
    setChooser(null);
    setToast(null);
    setResultOpen(false);
    setRevealedSeat(null);
  }, [config, roundNumber]);

  const openMenu = useCallback(() => {
    setMenuMode(config.mode);
    setMenuDifficulty(config.difficulty);
    setMenuTarget(config.target);
    if (config.mode === 'local') {
      setMenuLocalCount(config.names.length);
      setMenuNames((prev) => config.names.map((n, i) => n || prev[i] || `Player ${i + 1}`));
    }
    setChooser(null);
    setToast(null);
    setResultOpen(false);
    setAiThinking(false);
    setRevealedSeat(null);
    setScreen('menu');
  }, [config]);

  const toggleSound = () => {
    const next = !soundOn;
    setSoundOn(next);
    setSoundEnabled(next);
    if (next) sfx.click();
  };

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  // ------------------------------------------------------------------
  // BLINK AI turn (public observation only — the AI never sees hidden hands)
  // ------------------------------------------------------------------
  useEffect(() => {
    if (screen !== 'game' || game.phase === 'ended') return;
    const seat = game.phase === 'checkUp' ? game.checkUpFor : game.phase === 'playing' ? game.turn : null;
    if (seat === null) return;
    const player = game.players[seat];
    if (!player || !player.isAI) return;

    const snapshot = game;
    setAiThinking(true);

    const timer = setTimeout(() => {
      if (snapshot.phase === 'checkUp') {
        const next = cloneState(snapshot);
        declareCheckUp(next, seat);
        setGame((prev) =>
          prev.phase === 'checkUp' && prev.checkUpFor === seat && prev.turnSeq === snapshot.turnSeq ? next : prev,
        );
        setAiThinking(false);
        return;
      }

      let decision: AIDecision | null = null;
      let nextState: GameState | null = null;
      try {
        const obs = observe(snapshot, seat);
        const seed =
          (hashObservation(obs) ^
            Math.imul(snapshot.turnSeq + 1, 0x9e3779b1) ^
            Math.imul(gameNonce.current, 0x85ebca6b)) >>>
          0;
        decision = decideMove(obs, { difficulty, seed });

        const candidate = cloneState(snapshot);
        if (!applyMoveInPlace(candidate, decision.move)) {
          throw new Error(`AI returned an illegal move: ${decision.moveLabel}`);
        }
        nextState = candidate;
      } catch (err) {
        console.error('BLINK AI failure', err);
        const fallback = cloneState(snapshot);
        if (applyMoveInPlace(fallback, { type: 'draw' })) nextState = fallback;
        setToast('BLINK AI hit an unexpected snag — it picked from the market to keep play moving.');
      }

      if (decision && nextState) {
        setLastDecision(decision);
        if (decision.move.type === 'play') sfx.card();
        else sfx.draw();
      }
      if (nextState) {
        const appliedState = nextState;
        setGame((prev) =>
          prev.phase === 'playing' && prev.turn === seat && prev.turnSeq === snapshot.turnSeq
            ? appliedState
            : prev,
        );
      }
      setAiThinking(false);
    }, AI_DELAY_MS);

    return () => clearTimeout(timer);
  }, [game, difficulty, screen]);

  // ------------------------------------------------------------------
  // Round bookkeeping (counted once per round, even in StrictMode double effects)
  // ------------------------------------------------------------------
  useEffect(() => {
    if (screen !== 'game') return;
    if (game.phase !== 'ended' || game.winner === null) return;
    if (countedRound.current === roundId.current) return;
    countedRound.current = roundId.current;

    const winner = game.winner;
    const remaining = game.players.map((p, i) => (i === winner ? 0 : handPoints(p.hand)));
    const gained = remaining.reduce((a, b) => a + b, 0);

    setRoundResult({ winner, gained, remaining });
    setRoundWins((prev) => prev.map((v, i) => (i === winner ? v + 1 : v)));
    setPoints((prev) => prev.map((v, i) => (i === winner ? v + gained : v)));
    setResultOpen(true);
    setAiThinking(false);

    if (game.players[winner]?.isAI) sfx.lose();
    else sfx.win();
  }, [game, screen]);

  // ------------------------------------------------------------------
  // Active seat / derived turn state
  // ------------------------------------------------------------------
  const activeSeat: number | null =
    game.phase === 'playing' ? game.turn : game.phase === 'checkUp' ? game.checkUpFor : null;
  const activePlayer = activeSeat !== null ? game.players[activeSeat] ?? null : null;
  const humanActive = screen === 'game' && activeSeat !== null && activePlayer !== null && !activePlayer.isAI;
  const handoffPending =
    screen === 'game' && config.mode === 'local' && humanActive && revealedSeat !== activeSeat;
  const humanCanAct = humanActive && !handoffPending;
  const humanCheckUp = humanActive && game.phase === 'checkUp';
  const humanTurn = humanCanAct && game.phase === 'playing' && game.turn === activeSeat;

  const labelFor = useCallback(
    (seat: number): string => {
      if (config.mode === 'ai') return seat === 1 ? 'BLINK AI' : 'You';
      return game.players[seat]?.name ?? `Player ${seat + 1}`;
    },
    [config.mode, game.players],
  );

  // ------------------------------------------------------------------
  // Human interaction
  // ------------------------------------------------------------------
  const obsActive = useMemo(
    () => (activeSeat !== null && humanActive && game.phase === 'playing' ? observe(game, activeSeat) : null),
    [game, activeSeat, humanActive],
  );
  const humanMoves = useMemo(() => (obsActive ? legalMovesFromObservation(obsActive) : []), [obsActive]);

  const playableIds = useMemo(() => {
    const set = new Set<number>();
    if (humanTurn) {
      for (const m of humanMoves) if (m.type === 'play') set.add(m.cardId);
    }
    return set;
  }, [humanMoves, humanTurn]);

  const commit = useCallback(
    (move: Move) => {
      const snapshot = game;
      if (snapshot.phase === 'ended') {
        setChooser(null);
        return;
      }
      const next = cloneState(snapshot);
      if (!applyMoveInPlace(next, move)) {
        setToast('That move is not legal in this position.');
        return;
      }
      setChooser(null);
      setToast(null);
      if (move.type === 'play') sfx.card();
      else if (move.type === 'draw') sfx.draw();
      setGame((prev) => (prev.turnSeq === snapshot.turnSeq ? next : prev));
    },
    [game],
  );

  const onCardClick = (cardId: number) => {
    if (!humanTurn) return;
    const options = humanMoves.filter(
      (m): m is PlayMove => m.type === 'play' && m.cardId === cardId,
    );
    if (options.length === 0) {
      setToast('Not legal — match the active card’s shape or number.');
      return;
    }
    if (options.length === 1) {
      commit(options[0]);
      return;
    }
    sfx.click();
    setChooser({ cardId, options });
  };

  const onDraw = () => {
    if (!humanTurn) return;
    commit({ type: 'draw' });
  };

  const onCheckUp = () => {
    if (!humanCheckUp || game.checkUpFor === null) return;
    const next = cloneState(game);
    if (declareCheckUp(next, game.checkUpFor)) {
      sfx.click();
      setGame(next);
    }
  };

  const onMissCheckUp = () => {
    if (!humanCheckUp || game.checkUpFor === null) return;
    const next = cloneState(game);
    if (missCheckUp(next, game.checkUpFor)) {
      sfx.click();
      setGame(next);
    }
  };

  // ------------------------------------------------------------------
  // Derived view data
  // ------------------------------------------------------------------
  const activeKind = CARD_KIND[game.activeCard];
  const diffInfo = DIFFICULTY_INFO[difficulty];
  const handSeat = config.mode === 'ai' ? 0 : activeSeat ?? game.winner ?? 0;
  const handPlayer = game.players[handSeat] ?? game.players[0];
  const handCards = handPlayer.hand;
  const viewSeat = activeSeat ?? game.winner ?? 0;
  const aiCount = game.players[1]?.hand.length ?? 0;

  const matchWinnerSeat = config.target > 0 ? points.findIndex((p) => p >= config.target) : -1;
  const matchOver = game.phase === 'ended' && matchWinnerSeat >= 0;

  const banner = ((): { text: string; tone: 'turn' | 'penalty' | 'wait' } => {
    if (game.phase === 'ended') return { text: 'Round over', tone: 'wait' };
    const seat = activeSeat ?? 0;
    const nm = labelFor(seat);
    const youView = config.mode === 'ai' && seat === 0;

    if (game.phase === 'checkUp') {
      return {
        text: youView ? 'You emptied your hand — call Check Up!' : `${nm} went out — Check Up pending…`,
        tone: 'penalty',
      };
    }
    if (game.drawStack > 0 && game.drawStackType) {
      const nmStack = game.drawStackType === 2 ? 'Pick Two' : 'Pick Three';
      return {
        text: `${nmStack} ×${game.drawStack} — ${youView ? 'you' : nm} must answer with a ${game.drawStackType === 2 ? 2 : 5}, or pick ${game.drawStack} from the market.`,
        tone: 'penalty',
      };
    }
    if (game.gojeNumber !== null) {
      return {
        text: `Goje! ${youView ? 'You' : nm} must answer number ${game.gojeNumber} (or play a Whot) or pick 1.`,
        tone: 'penalty',
      };
    }
    const player = game.players[seat];
    if (player?.isAI) {
      const count = player.hand.length;
      return {
        text: `${nm}’s turn${aiThinking ? ' — thinking…' : ''} · ${count} card${count === 1 ? '' : 's'} left`,
        tone: 'wait',
      };
    }
    const shapeName = activeKind === 'whot'
      ? (game.calledShape ? SHAPE_LABEL[game.calledShape] : 'any shape')
      : SHAPE_LABEL[activeKind as Shape];
    const num = activeKind === 'whot' ? null : CARD_NUMBER[game.activeCard];
    const lead = config.mode === 'ai' ? 'Your turn' : `${nm}’s turn`;
    return {
      text: num !== null ? `${lead} — match ${shapeName} or number ${num}.` : `${lead} — match the called shape: ${shapeName}.`,
      tone: 'turn',
    };
  })();

  const feed = [...game.plays].reverse().slice(0, 12);

  const decisionCandidates = useMemo(() => {
    if (!lastDecision) return [];
    return [...lastDecision.candidates].sort((a, b) => b.score - a.score);
  }, [lastDecision]);
  const maxAbsScore = useMemo(() => {
    let m = 1;
    for (const c of decisionCandidates) m = Math.max(m, Math.abs(c.score));
    return m;
  }, [decisionCandidates]);

  // Result modal copy
  let winTitle = '';
  let winSub = '';
  if (resultOpen && roundResult && game.winner !== null) {
    const w = game.winner;
    const youWon = config.mode === 'ai' && w === 0;
    if (matchOver) winTitle = youWon ? 'You win the match!' : `${labelFor(w)} wins the match!`;
    else winTitle = youWon ? 'You win the round!' : `${labelFor(w)} wins the round!`;

    winSub = roundResult.gained > 0
      ? `Earned ${roundResult.gained} point${roundResult.gained === 1 ? '' : 's'} from the remaining hands.`
      : 'A clean finish — nobody had points left in hand.';
    if (config.target > 0) {
      winSub += matchOver
        ? ` First to ${config.target} points — match complete.`
        : ` ${youWon ? 'You need' : `${labelFor(w)} needs`} ${Math.max(0, config.target - (points[w] ?? 0))} more to take the match.`;
    } else {
      winSub += ' Free play — keep going as long as you like.';
    }
  }

  const soundButton = (
    <button
      type="button"
      className="btn btn--ghost"
      onClick={toggleSound}
      aria-label={soundOn ? 'Mute sounds' : 'Enable sounds'}
    >
      {soundOn ? '🔊 Sound' : '🔇 Muted'}
    </button>
  );

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  return (
    <div className="app">
      <div className="shell">
        {screen === 'menu' ? (
          // ============================================================
          // MAIN MENU
          // ============================================================
          <section className="menu" aria-label="Main menu">
            <header className="topbar">
              <div className="brand">
                <span className="brand__mark" aria-hidden="true">◆</span>
                <div>
                  <div className="brand__title">BLINK · WHOT</div>
                  <div className="brand__sub">Naija Whot — the classic card game</div>
                </div>
              </div>
              <div className="topbar__controls">
                {soundButton}
                <button className="btn btn--ghost" onClick={() => setRulesOpen(true)}>
                  Rules
                </button>
              </div>
            </header>

            <div className="menu__panel">
              <div className="menu__hero">
                <div className="menu__kicker">54 cards · 5 shapes · 2–4 players</div>
                <h1 className="menu__title">Play a full game of WHOT</h1>
                <p className="menu__lead">
                  Take on the BLINK AI professional engine, or share one screen with friends in Pass &amp; Play.
                  Classic points scoring, Check Up, Goje and every special card.
                </p>
              </div>

              <div className="menu__modes" role="group" aria-label="Game mode">
                <button
                  type="button"
                  className={'mode-card' + (menuMode === 'ai' ? ' mode-card--active' : '')}
                  aria-pressed={menuMode === 'ai'}
                  onClick={() => {
                    sfx.click();
                    setMenuMode('ai');
                  }}
                >
                  <span className="mode-card__icon" aria-hidden="true">🧠</span>
                  <span className="mode-card__title">Play vs BLINK AI</span>
                  <span className="mode-card__desc">
                    Professional strategic engine — tracks cards, simulates hidden hands and plays by exactly your rules.
                  </span>
                </button>
                <button
                  type="button"
                  className={'mode-card' + (menuMode === 'local' ? ' mode-card--active' : '')}
                  aria-pressed={menuMode === 'local'}
                  onClick={() => {
                    sfx.click();
                    setMenuMode('local');
                  }}
                >
                  <span className="mode-card__icon" aria-hidden="true">👥</span>
                  <span className="mode-card__title">Pass &amp; Play</span>
                  <span className="mode-card__desc">
                    2–4 friends on one device. A privacy screen passes play between turns so nobody sees a hidden hand.
                  </span>
                </button>
              </div>

              {menuMode === 'ai' ? (
                <div className="menu__options">
                  <label className="menu__field">
                    <span className="menu__label">BLINK AI strength</span>
                    <select
                      className="menu__select"
                      aria-label="BLINK AI strength"
                      value={menuDifficulty}
                      onChange={(e) => setMenuDifficulty(e.target.value as Difficulty)}
                    >
                      {DIFFICULTY_ORDER.map((d) => (
                        <option key={d} value={d}>
                          {DIFFICULTY_INFO[d].label} — {DIFFICULTY_INFO[d].tagline}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="menu__field">
                    <span className="menu__label">Match length</span>
                    <select
                      className="menu__select"
                      aria-label="Match length"
                      value={menuTarget}
                      onChange={(e) => setMenuTarget(Number(e.target.value))}
                    >
                      {MATCH_TARGETS.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              ) : (
                <div className="menu__options menu__options--stack">
                  <div className="menu__field">
                    <span className="menu__label">Players</span>
                    <div className="count-row" role="group" aria-label="Number of players">
                      {[2, 3, 4].map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={'chip' + (menuLocalCount === n ? ' chip--active' : '')}
                          aria-pressed={menuLocalCount === n}
                          onClick={() => {
                            sfx.click();
                            setMenuLocalCount(n);
                          }}
                        >
                          {n} players
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="menu__field">
                    <span className="menu__label">Player names</span>
                    <div className="name-grid">
                      {Array.from({ length: menuLocalCount }).map((_, i) => (
                        <input
                          key={i}
                          className="name-input"
                          aria-label={`Player ${i + 1} name`}
                          value={menuNames[i] ?? ''}
                          maxLength={16}
                          placeholder={`Player ${i + 1}`}
                          onChange={(e) =>
                            setMenuNames((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))
                          }
                        />
                      ))}
                    </div>
                  </div>
                  <label className="menu__field">
                    <span className="menu__label">Match length</span>
                    <select
                      className="menu__select"
                      aria-label="Match length"
                      value={menuTarget}
                      onChange={(e) => setMenuTarget(Number(e.target.value))}
                    >
                      {MATCH_TARGETS.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}

              <div className="menu__actions">
                <button type="button" className="btn btn--primary btn--big" onClick={startFromMenu}>
                  Start game
                </button>
                <span className="menu__rules-note">
                  Check Up · Goje · Pick Two · Pick Three · Hold On · Suspension · General Market · Whot
                </span>
              </div>
            </div>
          </section>
        ) : (
          // ============================================================
          // GAME TABLE
          // ============================================================
          <>
            <header className="topbar">
              <div className="brand">
                <span className="brand__mark" aria-hidden="true">◆</span>
                <div>
                  <div className="brand__title">BLINK · WHOT</div>
                  <div className="brand__sub">
                    {config.mode === 'ai' ? 'Naija Whot vs BLINK AI' : `Pass & Play · ${config.names.length} players`}
                  </div>
                </div>
              </div>
              <div className="topbar__controls">
                <span className="diff-tag">
                  {config.mode === 'ai' ? `AI: ${diffInfo.label}` : `Pass & Play · ${config.names.length}P`}
                </span>
                {config.mode === 'ai' && (
                  <select
                    className="btn btn--ghost"
                    aria-label="AI difficulty"
                    value={difficulty}
                    onChange={(e) => {
                      const d = e.target.value as Difficulty;
                      setDifficulty(d);
                      setConfig((c) => ({ ...c, difficulty: d }));
                    }}
                  >
                    {DIFFICULTY_ORDER.map((d) => (
                      <option key={d} value={d}>
                        {DIFFICULTY_INFO[d].label}
                      </option>
                    ))}
                  </select>
                )}
                {soundButton}
                <button className="btn btn--ghost" onClick={() => setRulesOpen(true)}>
                  Rules
                </button>
                <button className="btn btn--ghost" onClick={openMenu}>
                  Menu
                </button>
                <button className="btn btn--primary" onClick={() => startMatch(config)}>
                  New game
                </button>
              </div>
            </header>

            <div className="tally" aria-label="Score">
              {game.players.map((p, i) => (
                <span
                  key={p.id}
                  className={
                    'tally__pill' +
                    (i === activeSeat ? ' tally__pill--active' : '') +
                    (i === game.winner ? ' tally__pill--winner' : '')
                  }
                >
                  <strong>{labelFor(i)}</strong> {roundWins[i] ?? 0}W · {points[i] ?? 0} pts
                </span>
              ))}
              <span className="tally__meta">
                {config.target > 0
                  ? `Round ${roundNumber} · first to ${config.target} pts`
                  : `Round ${roundNumber} · free play`}
              </span>
            </div>

            <main className="table">
              <div className="arena">
                <div className="arena">
                  {/* ---------------- Opponent seat(s) ---------------- */}
                  {config.mode === 'ai' ? (
                    <section className="seat seat--opponent" aria-label="Opponent">
                      <div className="seat__meta">
                        <span className={'ai-badge' + (aiThinking ? '' : ' ai-badge--idle')}>
                          <span className={'ai-badge__dot' + (aiThinking ? '' : ' ai-badge__dot--idle')} />
                          BLINK AI
                        </span>
                        <span className="count-pill">{aiCount} cards left</span>
                      </div>
                      <div className="opponent-hand" aria-hidden="true">
                        {Array.from({ length: Math.min(aiCount, 6) }).map((_, i) => (
                          <CardBack key={i} small />
                        ))}
                        {aiCount === 0 && <span className="hand__empty">No cards left</span>}
                      </div>
                      <div className="hint">
                        {aiThinking
                          ? 'BLINK AI is analysing the position…'
                          : `Strength: ${diffInfo.label} — ${diffInfo.tagline}`}
                      </div>
                    </section>
                  ) : (
                    <section className="seat seat--opponent seat--multi" aria-label="Other players">
                      <div className="opponents-grid">
                        {game.players.map((p, i) =>
                          i === viewSeat ? null : (
                            <div
                              key={p.id}
                              className={'opponent-tile' + (i === activeSeat ? ' opponent-tile--active' : '')}
                            >
                              <div className="opponent-tile__head">
                                <span className="opponent-tile__name">{p.name}</span>
                                <span className="count-pill">{p.hand.length} cards</span>
                              </div>
                              <div className="opponent-hand" aria-hidden="true">
                                {Array.from({ length: Math.min(p.hand.length, 5) }).map((_, k) => (
                                  <CardBack key={k} small />
                                ))}
                                {p.hand.length === 0 && <span className="hand__empty">No cards left</span>}
                              </div>
                            </div>
                          ),
                        )}
                      </div>
                    </section>
                  )}

                  {/* ---------------- Center table ---------------- */}
                  <section className="center-row" aria-label="Table">
                    <div className="pile">
                      <div className="pile__label">Market · {game.drawPile.length}</div>
                      <button
                        className="market-btn"
                        onClick={onDraw}
                        disabled={!humanTurn}
                        aria-label={`Pick from the market (${game.drawPile.length} cards left)`}
                      >
                        <CardBack />
                        <span className="market-btn__count">{game.drawPile.length}</span>
                      </button>
                    </div>

                    <div className="pile">
                      <div className="pile__label">Active card</div>
                      <div className="discard-slot">
                        <CardView cardId={game.activeCard} />
                        {activeKind === 'whot' && game.calledShape && (
                          <span className="discard-call">
                            <ShapeIcon kind={game.calledShape} size={12} />
                            {SHAPE_LABEL[game.calledShape]}
                          </span>
                        )}
                      </div>
                    </div>
                  </section>

                  <div className="banner-stack">
                    <div className={`banner banner--${banner.tone}`} role="status">
                      {banner.text}
                    </div>
                  </div>

                  {/* ---------------- Player hand ---------------- */}
                  <section className="hand-area" aria-label={config.mode === 'ai' ? 'Your hand' : `${handPlayer.name}’s hand`}>
                    <div className="seat__meta">
                      <span className="chip chip--active">{config.mode === 'ai' ? 'You' : handPlayer.name}</span>
                      <span className="count-pill">{handCards.length} cards</span>
                    </div>
                    <div className="hand" role="group" aria-label={config.mode === 'ai' ? 'Your cards' : `${handPlayer.name}’s cards`}>
                      {handoffPending ? (
                        <span className="hand__empty">
                          Hands hidden — pass the device to {activePlayer?.name ?? 'the next player'}.
                        </span>
                      ) : (
                        handCards.map((id) => (
                          <CardView
                            key={id}
                            cardId={id}
                            playable={playableIds.has(id)}
                            blocked={humanTurn && !playableIds.has(id)}
                            selected={chooser?.cardId === id}
                            onClick={() => onCardClick(id)}
                          />
                        ))
                      )}
                      {!handoffPending && handCards.length === 0 && <span className="hand__empty">Hand empty</span>}
                    </div>
                    <div className="action-bar">
                      {game.phase === 'ended' ? (
                        <>
                          <button
                            className="btn btn--primary"
                            onClick={matchWinnerSeat >= 0 ? () => startMatch(config) : startNextRound}
                          >
                            {matchWinnerSeat >= 0 ? 'Rematch' : 'Next round'}
                          </button>
                          <div className="hint">Round complete.</div>
                        </>
                      ) : (
                        <>
                          <button className="btn btn--ghost" onClick={onDraw} disabled={!humanTurn}>
                            Pick from market
                          </button>
                          <div className="hint">
                            {humanCanAct
                              ? game.phase === 'checkUp'
                                ? 'Call Check Up to seal the win.'
                                : playableIds.size > 0
                                  ? 'Tap a glowing card to play it.'
                                  : 'No legal card — pick from the market.'
                              : activeSeat !== null && activePlayer?.isAI && game.phase === 'playing'
                                ? `${labelFor(activeSeat)} is playing…`
                                : ''}
                          </div>
                        </>
                      )}
                    </div>
                  </section>
                </div>

                {/* ---------------- Side panel ---------------- */}
                {config.mode === 'ai' ? (
                  <aside className="panel think" aria-label="BLINK AI analysis">
                    <div className="think__head">
                      <div className="think__title">
                        <span className="think__title-icon" aria-hidden="true">🧠</span>
                        BLINK AI · {diffInfo.label}
                      </div>
                      <span className="diff-tag">{diffInfo.description}</span>
                    </div>

                    {!lastDecision ? (
                      <div className="think__empty">
                        BLINK AI is warming up. Its reasoning, candidate moves and search statistics will appear here after its first move.
                      </div>
                    ) : (
                      <>
                        <div className="think__section-title">Last decision · {lastDecision.moveLabel}</div>
                        <div className="think__thought">{lastDecision.thought}</div>

                        <div className="think__section-title">Why this move</div>
                        <ul className="think__reasons">
                          {lastDecision.reasons.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>

                        <div className="stats-row">
                          <div className="stat">
                            <span className="stat__label">Confidence</span>
                            <span className="stat__value">{Math.round(lastDecision.confidence * 100)}%</span>
                          </div>
                          <div className="stat">
                            <span className="stat__label">Depth</span>
                            <span className="stat__value">{lastDecision.depth}</span>
                          </div>
                          <div className="stat">
                            <span className="stat__label">Sim worlds</span>
                            <span className="stat__value">{lastDecision.samples}</span>
                          </div>
                          <div className="stat">
                            <span className="stat__label">Nodes</span>
                            <span className="stat__value">{lastDecision.nodes.toLocaleString()}</span>
                          </div>
                          <div className="stat">
                            <span className="stat__label">Speed</span>
                            <span className="stat__value">{Math.max(1, Math.round(lastDecision.latencyMs))} ms</span>
                          </div>
                        </div>

                        <div className="think__section-title">Candidate moves</div>
                        <div className="candidates">
                          {decisionCandidates.slice(0, 7).map((c, i) => (
                            <div
                              key={`${c.label}-${i}`}
                              className={'candidate' + (c.best ? ' candidate--chosen' : '')}
                              title={c.winRate > 0 ? `Won ${Math.round(c.winRate * 100)}% of simulated worlds` : undefined}
                            >
                              <span className="candidate__rank">{i + 1}</span>
                              <div className="candidate__body">
                                <span className="candidate__label">{c.label}</span>
                                <div className="candidate__bar">
                                  <div
                                    className="candidate__fill"
                                    style={{
                                      width: `${Math.max(4, Math.round((Math.abs(c.score) / maxAbsScore) * 100))}%`,
                                    }}
                                  />
                                </div>
                              </div>
                              <span className="candidate__score">{formatScore(c.score)}</span>
                            </div>
                          ))}
                        </div>
                      </>
                    )}

                    <details className="feed">
                      <summary className="feed__summary">Table feed ({game.plays.length} plays)</summary>
                      <ol className="feed__list">
                        {feed.map((rec, i) => (
                          <li
                            key={`${rec.turnSeq}-${i}`}
                            className={'feed__item ' + (rec.player === 0 ? 'feed__item--me' : 'feed__item--ai')}
                          >
                            {feedText(rec, labelFor)}
                          </li>
                        ))}
                      </ol>
                    </details>
                  </aside>
                ) : (
                  <aside className="panel think" aria-label="Table feed">
                    <div className="think__head">
                      <div className="think__title">
                        <span className="think__title-icon" aria-hidden="true">📋</span>
                        Pass &amp; Play
                      </div>
                      <span className="diff-tag">{config.names.length} players</span>
                    </div>

                    <div className="think__section-title">How the match works</div>
                    <ul className="think__reasons">
                      <li>Match the active card’s shape or number — a Whot is wild and calls the next shape.</li>
                      <li>Empty your hand and call Check Up to win the round.</li>
                      <li>
                        The winner scores the points left in every other hand.
                        {config.target > 0 ? ` First to ${config.target} points takes the match.` : ' Free play never ends.'}
                      </li>
                    </ul>

                    <div className="think__section-title">Table feed ({game.plays.length} plays)</div>
                    <ol className="feed__list">
                      {feed.map((rec, i) => (
                        <li
                          key={`${rec.turnSeq}-${i}`}
                          className={'feed__item ' + (rec.player === 0 ? 'feed__item--me' : 'feed__item--ai')}
                        >
                          {feedText(rec, labelFor)}
                        </li>
                      ))}
                    </ol>
                  </aside>
                )}
              </div>
            </main>
          </>
        )}
      </div>

      {/* ---------------- Pass-and-play privacy screen ---------------- */}
      {handoffPending && activeSeat !== null && activePlayer && (
        <div className="overlay overlay--handoff" role="dialog" aria-modal="true" aria-label="Pass the device">
          <div className="modal modal--handoff">
            <div className="result-emoji" aria-hidden="true">🃏</div>
            <div className="modal__title">Pass the device to {activePlayer.name}</div>
            <p className="modal__text">
              Hands stay private. Only {activePlayer.name} should look at the screen now.
            </p>
            <div className="modal__actions modal__actions--center">
              <button
                className="btn btn--primary btn--big"
                onClick={() => {
                  sfx.click();
                  setRevealedSeat(activeSeat);
                }}
              >
                I'm ready
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- Chooser modal (Whot call / Goje) ---------------- */}
      {screen === 'game' && chooser && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Choose how to play this card">
          <div className="modal">
            <div className="modal__title">Play {cardName(chooser.cardId)}</div>
            <p className="modal__text">{chooserCopy(chooser.options)}</p>
            <div className="choice-list">
              {chooser.options.map((m, i) => {
                const copy = optionCopy(m);
                return (
                  <button key={i} className="choice-btn" onClick={() => commit(m)}>
                    <span>{copy.label}</span>
                    {copy.hint && <span className="choice-btn__hint">{copy.hint}</span>}
                  </button>
                );
              })}
            </div>
            <div className="modal__actions">
              <button className="btn btn--ghost" onClick={() => setChooser(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- Check Up modal (player went out) ---------------- */}
      {humanCheckUp && !resultOpen && !handoffPending && activeSeat !== null && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Call Check Up">
          <div className="modal">
            <div className="modal__title">{labelFor(activeSeat)} went out! 🎉</div>
            <p className="modal__text">
              Call <strong>Check Up!</strong> right now to seal the win. If you hesitate, you pick 2 cards and play continues.
            </p>
            <div className="modal__actions">
              <button className="btn btn--primary" onClick={onCheckUp}>
                Check Up!
              </button>
              <button className="btn btn--ghost" onClick={onMissCheckUp}>
                Hesitate (pick 2)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- Round / match result modal ---------------- */}
      {screen === 'game' && resultOpen && game.phase === 'ended' && game.winner !== null && roundResult && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Round result">
          <div className="modal">
            <div className="result-emoji" aria-hidden="true">
              {matchOver ? '🏆' : config.mode === 'ai' && game.winner === 1 ? '🤖' : '🏆'}
            </div>
            <div className="result-title">{winTitle}</div>
            <p className="result-sub">{winSub}</p>

            {game.players.some((_, i) => i !== game.winner && (roundResult.remaining[i] ?? 0) > 0) && (
              <div className="result-breakdown">
                {game.players.map((p, i) =>
                  i !== game.winner && (roundResult.remaining[i] ?? 0) > 0 ? (
                    <div key={p.id} className="result-breakdown__row">
                      <span>{labelFor(i)}’s hand</span>
                      <span>{roundResult.remaining[i]} pts</span>
                    </div>
                  ) : null,
                )}
              </div>
            )}

            <div className="tally">
              {game.players.map((p, i) => (
                <span key={p.id} className="tally__pill">
                  <strong>{labelFor(i)}</strong> {roundWins[i] ?? 0}W · {points[i] ?? 0} pts
                </span>
              ))}
            </div>

            <div className="modal__actions">
              {matchOver ? (
                <>
                  <button className="btn btn--primary" onClick={() => startMatch(config)}>
                    Rematch
                  </button>
                  <button className="btn btn--ghost" onClick={openMenu}>
                    Main menu
                  </button>
                </>
              ) : (
                <>
                  <button className="btn btn--primary" onClick={startNextRound}>
                    Next round
                  </button>
                  <button className="btn btn--ghost" onClick={() => setResultOpen(false)}>
                    View table
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ---------------- Rules modal ---------------- */}
      {rulesOpen && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Whot rules">
          <div className="modal modal--wide">
            <div className="modal__title">Naija Whot — how it plays</div>
            <p className="modal__text">
              54-card deck across Circles, Triangles, Crosses, Squares and Stars, plus five wild Whot cards.
              Every player — human or BLINK AI — plays by exactly these rules, and the AI only ever sees the public table.
            </p>
            <div className="rules-grid">
              {RULES_ROWS.map((r) => (
                <div key={r.key} className="rule-row">
                  <span className="rule-row__key">{r.key}</span>
                  <span>{r.text}</span>
                </div>
              ))}
            </div>
            <div className="modal__actions">
              <button className="btn btn--primary" onClick={() => setRulesOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className="toast" role="alert">
          {toast}
        </div>
      )}
    </div>
  );
}
