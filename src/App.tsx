import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CARD_KIND,
  CARD_NUMBER,
  SHAPE_LABEL,
  SHAPE_NICK,
  cardName,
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

const ME = 0;
const AI = 1;
const AI_DELAY_MS = 420;

type PlayMove = Extract<Move, { type: 'play' }>;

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
];

function formatScore(score: number): string {
  if (score > 5000) return 'Forced win';
  if (score < -5000) return 'Forced loss';
  return score.toFixed(1);
}

function feedText(rec: PlayRecord): string {
  const who = rec.player === ME ? 'You' : 'BLINK AI';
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

export default function App() {
  const [difficulty, setDifficulty] = useState<Difficulty>(DEFAULT_DIFFICULTY);
  const [game, setGame] = useState<GameState>(() =>
    createGame({ names: ['You', 'BLINK AI'], ai: [false, true], seed: Date.now() >>> 0 }),
  );
  const [lastDecision, setLastDecision] = useState<AIDecision | null>(null);
  const [aiThinking, setAiThinking] = useState(false);
  const [chooser, setChooser] = useState<{ cardId: number; options: PlayMove[] } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [resultOpen, setResultOpen] = useState(false);
  const [tally, setTally] = useState({ you: 0, ai: 0 });

  const gameNonce = useRef(1);
  const roundId = useRef(1);
  const countedRound = useRef(0);

  const startNewGame = useCallback((nextDifficulty?: Difficulty) => {
    gameNonce.current += 1;
    roundId.current += 1;
    const seed = (Date.now() ^ Math.imul(gameNonce.current, 0x9e3779b1)) >>> 0;
    setGame(createGame({ names: ['You', 'BLINK AI'], ai: [false, true], seed }));
    setLastDecision(null);
    setAiThinking(false);
    setChooser(null);
    setToast(null);
    setResultOpen(false);
    if (nextDifficulty) setDifficulty(nextDifficulty);
  }, []);

  // Round bookkeeping (counted once per round, even in StrictMode double effects).
  useEffect(() => {
    if (game.phase !== 'ended' || game.winner === null) return;
    if (countedRound.current === roundId.current) return;
    countedRound.current = roundId.current;
    setResultOpen(true);
    setAiThinking(false);
    setTally((t) => (game.winner === ME ? { ...t, you: t.you + 1 } : { ...t, ai: t.ai + 1 }));
  }, [game.phase, game.winner]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(timer);
  }, [toast]);

  // ------------------------------------------------------------------
  // BLINK AI turn (public observation only — the AI never sees your hand)
  // ------------------------------------------------------------------
  useEffect(() => {
    if (game.phase === 'ended') return;
    const aiCheckUp = game.phase === 'checkUp' && game.checkUpFor === AI;
    const aiTurn = game.phase === 'playing' && game.turn === AI;
    if (!aiCheckUp && !aiTurn) return;

    const snapshot = game;
    setAiThinking(true);

    const timer = setTimeout(() => {
      if (aiCheckUp) {
        const next = cloneState(snapshot);
        declareCheckUp(next, AI);
        setGame((prev) =>
          prev.phase === 'checkUp' && prev.checkUpFor === AI && prev.turnSeq === snapshot.turnSeq ? next : prev,
        );
        setAiThinking(false);
        return;
      }

      let decision: AIDecision | null = null;
      let nextState: GameState | null = null;
      try {
        const obs = observe(snapshot, AI);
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

      if (decision && nextState) setLastDecision(decision);
      if (nextState) {
        const appliedState = nextState;
        setGame((prev) =>
          prev.phase === 'playing' && prev.turn === AI && prev.turnSeq === snapshot.turnSeq
            ? appliedState
            : prev,
        );
      }
      setAiThinking(false);
    }, AI_DELAY_MS);

    return () => clearTimeout(timer);
  }, [game, difficulty]);

  // ------------------------------------------------------------------
  // Human interaction
  // ------------------------------------------------------------------
  const obsMe = useMemo(() => observe(game, ME), [game]);
  const humanMoves = useMemo(() => legalMovesFromObservation(obsMe), [obsMe]);

  const playableIds = useMemo(() => {
    const set = new Set<number>();
    if (game.phase === 'playing' && game.turn === ME) {
      for (const m of humanMoves) if (m.type === 'play') set.add(m.cardId);
    }
    return set;
  }, [humanMoves, game.phase, game.turn]);

  const myTurn = game.phase === 'playing' && game.turn === ME;
  const myCheckUp = game.phase === 'checkUp' && game.checkUpFor === ME;

  const commit = useCallback(
    (move: Move) => {
      const snapshot = game;
      const next = cloneState(snapshot);
      if (!applyMoveInPlace(next, move)) {
        setToast('That move is not legal in this position.');
        return;
      }
      setChooser(null);
      setToast(null);
      setGame((prev) => (prev.turnSeq === snapshot.turnSeq ? next : prev));
    },
    [game],
  );

  const onCardClick = (cardId: number) => {
    if (!myTurn || aiThinking) return;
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
    setChooser({ cardId, options });
  };

  const onDraw = () => {
    if (!myTurn || aiThinking) return;
    commit({ type: 'draw' });
  };

  const onCheckUp = () => {
    const next = cloneState(game);
    if (declareCheckUp(next, ME)) setGame(next);
  };

  const onMissCheckUp = () => {
    const next = cloneState(game);
    if (missCheckUp(next, ME)) setGame(next);
  };

  // ------------------------------------------------------------------
  // Derived view data
  // ------------------------------------------------------------------
  const activeKind = CARD_KIND[game.activeCard];
  const aiCount = game.players[AI].hand.length;
  const myHand = game.players[ME].hand;
  const diffInfo = DIFFICULTY_INFO[difficulty];

  const banner = useMemo((): { text: string; tone: 'turn' | 'penalty' | 'wait' } => {
    if (game.phase === 'ended') return { text: 'Round over', tone: 'wait' };
    if (game.phase === 'checkUp') {
      return {
        text: game.checkUpFor === ME ? 'You emptied your hand — call Check Up!' : 'BLINK AI went out — Check Up pending…',
        tone: 'penalty',
      };
    }
    if (game.drawStack > 0 && game.drawStackType) {
      const nm = game.drawStackType === 2 ? 'Pick Two' : 'Pick Three';
      return {
        text: `${nm} ×${game.drawStack} — answer with a ${game.drawStackType === 2 ? 2 : 5}, or pick ${game.drawStack} from the market.`,
        tone: 'penalty',
      };
    }
    if (game.gojeNumber !== null) {
      return { text: `Goje! Answer number ${game.gojeNumber} (or play a Whot) or pick 1.`, tone: 'penalty' };
    }
    if (game.turn === AI) {
      return {
        text: `BLINK AI’s turn${aiThinking ? ' — thinking…' : ''} · ${aiCount} card${aiCount === 1 ? '' : 's'} left`,
        tone: 'wait',
      };
    }
    const shapeName = activeKind === 'whot'
      ? (game.calledShape ? SHAPE_LABEL[game.calledShape] : 'any shape')
      : SHAPE_LABEL[activeKind as Shape];
    const num = activeKind === 'whot' ? null : CARD_NUMBER[game.activeCard];
    return {
      text: num !== null ? `Your turn — match ${shapeName} or number ${num}.` : `Your turn — match the called shape: ${shapeName}.`,
      tone: 'turn',
    };
  }, [game, aiThinking, aiCount, activeKind]);

  const feed = useMemo(() => [...game.plays].reverse().slice(0, 12), [game.plays]);

  const decisionCandidates = useMemo(() => {
    if (!lastDecision) return [];
    return [...lastDecision.candidates].sort((a, b) => b.score - a.score);
  }, [lastDecision]);

  const maxAbsScore = useMemo(() => {
    let m = 1;
    for (const c of decisionCandidates) m = Math.max(m, Math.abs(c.score));
    return m;
  }, [decisionCandidates]);

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------
  return (
    <div className="app">
      <div className="shell">
        <header className="topbar">
          <div className="brand">
            <span className="brand__mark" aria-hidden="true">◆</span>
            <div>
              <div className="brand__title">BLINK · WHOT</div>
              <div className="brand__sub">Naija Whot against BLINK AI</div>
            </div>
          </div>
          <div className="topbar__controls">
            <span className="diff-tag">AI: {diffInfo.label}</span>
            <select
              className="btn btn--ghost"
              aria-label="AI difficulty"
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value as Difficulty)}
            >
              {DIFFICULTY_ORDER.map((d) => (
                <option key={d} value={d}>
                  {DIFFICULTY_INFO[d].label}
                </option>
              ))}
            </select>
            <button className="btn btn--ghost" onClick={() => setRulesOpen(true)}>
              Rules
            </button>
            <button className="btn btn--primary" onClick={() => startNewGame()}>
              New game
            </button>
          </div>
        </header>

        <div className="tally" aria-label="Score">
          <span className="tally__pill">You {tally.you}</span>
          <span className="tally__pill">BLINK AI {tally.ai}</span>
        </div>

        <main className="table">
          <div className="arena">
            {/* ---------------- Opponent seat ---------------- */}
            <section className="seat seat--opponent" aria-label="Opponent">
              <div className="seat__meta">
                <span className={"ai-badge" + (aiThinking ? "" : " ai-badge--idle")}>
                  <span className={"ai-badge__dot" + (aiThinking ? "" : " ai-badge__dot--idle")} />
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

            {/* ---------------- Center table ---------------- */}
            <section className="center-row" aria-label="Table">
              <div className="pile">
                <div className="pile__label">Market · {game.drawPile.length}</div>
                <button
                  className="market-btn"
                  onClick={onDraw}
                  disabled={!myTurn || aiThinking}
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

            {game.phase === 'checkUp' && game.checkUpFor === AI && (
              <div className="banner banner--penalty">
                BLINK AI emptied its hand — waiting for its Check Up call…
              </div>
            )}

            {/* ---------------- Player hand ---------------- */}
            <section className="hand-area" aria-label="Your hand">
              <div className="seat__meta">
                <span className="chip chip--active">You</span>
                <span className="count-pill">{myHand.length} cards</span>
              </div>
              <div className="hand" role="group" aria-label="Your cards">
                {myHand.map((id) => (
                  <CardView
                    key={id}
                    cardId={id}
                    playable={playableIds.has(id)}
                    blocked={myTurn && !playableIds.has(id)}
                    selected={chooser?.cardId === id}
                    onClick={() => onCardClick(id)}
                  />
                ))}
                {myHand.length === 0 && <span className="hand__empty">Hand empty</span>}
              </div>
              <div className="action-bar">
                <button className="btn btn--ghost" onClick={onDraw} disabled={!myTurn || aiThinking}>
                  Pick from market
                </button>
                <div className="hint">
                  {myTurn
                    ? playableIds.size > 0
                      ? 'Tap a glowing card to play it.'
                      : 'No legal card — pick from the market.'
                    : game.phase === 'playing'
                      ? 'BLINK AI is playing…'
                      : ''}
                </div>
              </div>
            </section>
          </div>

          {/* ---------------- AI thinking panel ---------------- */}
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
                      className={"candidate" + (c.best ? " candidate--chosen" : "")}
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
                    className={"feed__item " + (rec.player === ME ? "feed__item--me" : "feed__item--ai")}
                  >
                    {feedText(rec)}
                  </li>
                ))}
              </ol>
            </details>
          </aside>
        </main>
      </div>

      {/* ---------------- Chooser modal (Whot call / Goje) ---------------- */}
      {chooser && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Choose how to play this card">
          <div className="modal">
            <div className="modal__title">Play {cardName(chooser.cardId)}</div>
            <p className="modal__text">
              {chooser.options.some((o) => o.call)
                ? 'This Whot is wild — call the shape the next player must follow.'
                : 'Choose how you want to play this card.'}
            </p>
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
      {myCheckUp && !resultOpen && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Call Check Up">
          <div className="modal">
            <div className="modal__title">You went out! 🎉</div>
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

      {/* ---------------- Round result modal ---------------- */}
      {resultOpen && game.phase === 'ended' && game.winner !== null && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Round result">
          <div className="modal">
            <div className="result-emoji" aria-hidden="true">{game.winner === ME ? '🏆' : '🤖'}</div>
            <div className="result-title">{game.winner === ME ? 'You win!' : 'BLINK AI wins'}</div>
            <p className="result-sub">
              {game.winner === ME
                ? 'You emptied your hand first and called Check Up.'
                : 'BLINK AI emptied its hand first — it used every rule to get there.'}
            </p>
            <div className="tally">
              <span className="tally__pill">You {tally.you}</span>
              <span className="tally__pill">BLINK AI {tally.ai}</span>
            </div>
            <div className="modal__actions">
              <button className="btn btn--primary" onClick={() => startNewGame()}>
                Play again
              </button>
              <button className="btn btn--ghost" onClick={() => setResultOpen(false)}>
                View table
              </button>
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
              BLINK AI plays by exactly these rules and only ever sees the public table.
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
