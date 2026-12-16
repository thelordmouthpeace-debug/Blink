/**
 * BLINK · optional game sound effects (zero dependencies).
 *
 * Uses the Web Audio API to synthesise short, pleasant card-table blips.
 * Everything is wrapped in try/catch so the game never breaks when audio
 * is unavailable or blocked by the browser. The mute preference is stored
 * in localStorage under "blink.sound".
 */

let enabled = true;
try {
  const saved = window.localStorage.getItem('blink.sound');
  if (saved === 'off') enabled = false;
} catch {
  // localStorage may be unavailable (private modes, embeds) — default to on.
}

export function soundEnabled(): boolean {
  return enabled;
}

export function setSoundEnabled(on: boolean): void {
  enabled = on;
  try {
    window.localStorage.setItem('blink.sound', on ? 'on' : 'off');
  } catch {
    // Ignore storage failures — the toggle still works for this session.
  }
}

let ctx: AudioContext | null = null;

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };

function ensureContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!ctx) {
      const Ctor = window.AudioContext || (window as AudioWindow).webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(
  freq: number,
  startOffset: number,
  duration: number,
  type: OscillatorType,
  volume: number,
): void {
  if (!enabled) return;
  const audio = ensureContext();
  if (!audio) return;
  try {
    const t0 = audio.currentTime + startOffset;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.03);
  } catch {
    // Audio is pure polish — never let it interrupt the game.
  }
}

export const sfx = {
  /** A card hitting the pile. */
  card(): void {
    tone(520, 0, 0.09, 'triangle', 0.055);
    tone(780, 0.05, 0.1, 'triangle', 0.045);
  },
  /** A card drawn from the market. */
  draw(): void {
    tone(280, 0, 0.09, 'sine', 0.07);
  },
  /** A button press / UI tick. */
  click(): void {
    tone(640, 0, 0.045, 'square', 0.02);
  },
  /** Round or match won. */
  win(): void {
    tone(523.25, 0, 0.14, 'triangle', 0.06);
    tone(659.25, 0.11, 0.14, 'triangle', 0.06);
    tone(783.99, 0.22, 0.24, 'triangle', 0.07);
  },
  /** Round or match lost to BLINK AI. */
  lose(): void {
    tone(311.13, 0, 0.16, 'sine', 0.06);
    tone(246.94, 0.14, 0.26, 'sine', 0.06);
  },
};
