import { CARD_KIND, CARD_NUMBER, SHAPE_LABEL, cardName, type CardKind } from '../game/cards';

export const SHAPE_COLOR: Record<CardKind, string> = {
  circle: '#f6b21b',
  triangle: '#27c281',
  cross: '#ff5d5d',
  square: '#4ea3ff',
  star: '#b78cff',
  whot: '#ffb020',
};

/** Short labels for the special numbers (Pick Three when the rule is on). */
export function specialChip(number: number, pickThree: boolean): string {
  switch (number) {
    case 1:
      return 'HOLD ON';
    case 2:
      return 'PICK TWO';
    case 5:
      return pickThree ? 'PICK 3' : '';
    case 8:
      return 'SUSPEND';
    case 14:
      return 'MARKET';
    case 20:
      return 'WHOT';
    default:
      return '';
  }
}

export function cardAria(cardId: number, pickThree = true): string {
  const num = CARD_NUMBER[cardId];
  const kind = CARD_KIND[cardId];
  if (kind === 'whot') return 'Whot wild card (20)';
  const chip = specialChip(num, pickThree);
  return chip ? `${cardName(cardId)} — ${chip}` : cardName(cardId);
}

export function ShapeIcon({ kind, size = 34 }: { kind: CardKind; size?: number }) {
  const color = SHAPE_COLOR[kind];
  const common = { width: size, height: size, viewBox: '0 0 32 32', 'aria-hidden': true as const };
  switch (kind) {
    case 'circle':
      return (
        <svg {...common}>
          <circle cx="16" cy="16" r="12" fill={color} />
          <circle cx="16" cy="16" r="6.5" fill="none" stroke="rgba(28,18,56,.35)" strokeWidth="2" />
        </svg>
      );
    case 'triangle':
      return (
        <svg {...common}>
          <polygon points="16,3 29,28 3,28" fill={color} />
          <polygon points="16,11 23,24 9,24" fill="none" stroke="rgba(28,18,56,.35)" strokeWidth="2" />
        </svg>
      );
    case 'cross':
      return (
        <svg {...common}>
          <path d="M7 4l9 9 9-9 3 3-9 9 9 9-3 3-9-9-9 9-3-3 9-9-9-9z" fill={color} />
        </svg>
      );
    case 'square':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="24" height="24" rx="4" fill={color} />
          <rect x="10" y="10" width="12" height="12" rx="2" fill="none" stroke="rgba(28,18,56,.35)" strokeWidth="2" />
        </svg>
      );
    case 'star':
      return (
        <svg {...common}>
          <polygon points="16,2 20,12 31,12 22,19 25,30 16,23 7,30 10,19 1,12 12,12" fill={color} />
        </svg>
      );
    case 'whot':
      return (
        <svg {...common}>
          <circle cx="16" cy="16" r="13" fill={color} stroke="#e0447c" strokeWidth="2.5" />
          <text x="16" y="21" textAnchor="middle" fontSize="12" fontWeight="800" fill="#1a0b2e" fontFamily="system-ui, sans-serif">
            W
          </text>
        </svg>
      );
  }
}

interface CardViewProps {
  cardId: number;
  /** undefined = static display (no click handler). */
  onClick?: () => void;
  playable?: boolean;
  blocked?: boolean;
  selected?: boolean;
  small?: boolean;
  chipOverride?: string | null;
  pickThree?: boolean;
}

/** One face-up Whot card. */
export function CardView({ cardId, onClick, playable = false, blocked = false, selected = false, small = false, chipOverride, pickThree = true }: CardViewProps) {
  const num = CARD_NUMBER[cardId];
  const kind = CARD_KIND[cardId];
  const isWhot = kind === 'whot';
  const chip = isWhot ? 'WHOT' : (chipOverride ?? specialChip(num, pickThree));

  const classes = ['card'];
  if (small) classes.push('card--sm');
  if (playable) classes.push('card--playable');
  if (blocked) classes.push('card--blocked');
  if (selected) classes.push('card--selected');
  if (!onClick) classes.push('card--static');

  const center = (
    <>
      {isWhot ? (
        <span className="card__whot">WHOT</span>
      ) : (
        <>
          <ShapeIcon kind={kind} size={small ? 28 : 34} />
          <span className="card__shape">{SHAPE_LABEL[kind]}</span>
        </>
      )}
    </>
  );

  if (!onClick) {
    return (
      <div className={classes.join(' ')} data-card={cardId} aria-label={cardAria(cardId, pickThree)} role="img">
        <span className="card__corner">{num}</span>
        <span className="card__center">{center}</span>
        {chip && <span className="card__chip">{chip}</span>}
      </div>
    );
  }

  return (
    <button
      type="button"
      className={classes.join(' ')}
      data-card={cardId}
      aria-label={cardAria(cardId, pickThree)}
      onClick={onClick}
    >
      <span className="card__corner">{num}</span>
      <span className="card__center">{center}</span>
      {chip && <span className="card__chip">{chip}</span>}
    </button>
  );
}

/** Face-down card back. */
export function CardBack({ small = false }: { small?: boolean }) {
  return <div className={`cardback ${small ? 'cardback--sm' : ''}`} aria-hidden="true"><span>BLINK</span></div>;
}
