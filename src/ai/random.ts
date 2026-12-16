/** Deterministic, fast PRNG utilities for the BLINK AI (mulberry32). */

export class Rng {
  private s: number;

  constructor(seed: number) {
    this.s = (seed >>> 0) || 0x9e3779b9;
  }

  next(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  pick<T>(arr: readonly T[]): T {
    return arr[this.int(arr.length)];
  }
}

/** FNV-1a 32-bit hash of a string. */
export function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Hash of a public observation. Used as the default decision seed so that a
 * decision is a pure function of public information + seed (never of hidden cards).
 */
export function hashObservation(obs: unknown): number {
  let h = 0x811c9dc5;
  const visit = (value: unknown): void => {
    if (value === null || value === undefined) {
      h ^= 0x1f;
      h = Math.imul(h, 0x01000193);
    } else if (typeof value === 'number') {
      h ^= value | 0;
      h = Math.imul(h, 0x01000193);
    } else if (typeof value === 'string') {
      for (let i = 0; i < value.length; i++) {
        h ^= value.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      h ^= 0x2f;
      h = Math.imul(h, 0x01000193);
    } else if (typeof value === 'boolean') {
      h ^= value ? 0x3 : 0x5;
      h = Math.imul(h, 0x01000193);
    } else if (Array.isArray(value)) {
      h ^= 0x11;
      h = Math.imul(h, 0x01000193);
      for (const item of value) visit(item);
      h ^= 0x13;
      h = Math.imul(h, 0x01000193);
    } else if (typeof value === 'object') {
      h ^= 0x17;
      h = Math.imul(h, 0x01000193);
      const record = value as Record<string, unknown>;
      for (const key of Object.keys(record)) {
        visit(key);
        visit(record[key]);
      }
      h ^= 0x19;
      h = Math.imul(h, 0x01000193);
    }
  };
  visit(obs);
  return h >>> 0;
}
