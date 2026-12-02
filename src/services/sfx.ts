// Short synthesised sounds for a tile tap, a matched pair, a right or wrong answer, a streak and
// the end of a lesson (contract 6). Web Audio only: no sound files and no vibration (iPhone has
// no navigator.vibrate). Every call is synchronous, returns at once and never throws; it does
// nothing when the Sound effects setting is off (read at call time) or the browser has no Web Audio.
//
// iPhone: one shared AudioContext, created and resumed inside the tap that first makes a sound.
// A sound asked for outside a tap while the context is not running is dropped, never played late
// on the learner's next tap.
import { store } from '../state/store';

interface Note {
  /** Frequency in Hz. */
  f: number;
  /** Start, in seconds after the sound begins. */
  at: number;
  /** Decay after the attack, in seconds (120-250 ms). */
  decay: number;
  /** Peak level of this note before the master gain (0-1). */
  level: number;
  type?: OscillatorType;
}

/** Overall loudness: quiet next to the voice clips. */
const MASTER_GAIN = 0.15;
const ATTACK = 0.005;
/** A resume that takes longer than this is no longer "now": the sound is dropped. */
const LATE_MS = 250;

type ACtor = typeof AudioContext;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function enabled(): boolean {
  try {
    return store.getState().settings.soundEffects !== false;
  } catch {
    return false;
  }
}

function audioContextCtor(): ACtor | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as { AudioContext?: ACtor; webkitAudioContext?: ACtor };
  return w.AudioContext ?? w.webkitAudioContext;
}

/** true / false when the browser can tell whether we are inside a tap; undefined when it can't. */
function inTap(): boolean | undefined {
  try {
    const ua = typeof navigator !== 'undefined' ? (navigator as unknown as { userActivation?: { isActive?: boolean } }).userActivation : undefined;
    return typeof ua?.isActive === 'boolean' ? ua.isActive : undefined;
  } catch {
    return undefined;
  }
}

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function schedule(c: AudioContext, notes: Note[]): void {
  const out = master ?? c.destination;
  const t0 = c.currentTime + 0.01;
  for (const n of notes) {
    const o = c.createOscillator();
    const g = c.createGain();
    const start = t0 + n.at;
    const end = start + ATTACK + n.decay;
    o.type = n.type ?? 'sine';
    o.frequency.setValueAtTime(n.f, start);
    g.gain.setValueAtTime(0.0001, start);
    g.gain.linearRampToValueAtTime(n.level, start + ATTACK);
    g.gain.exponentialRampToValueAtTime(0.0001, end);
    // Separate connect calls: older Safari's connect() returns nothing to chain on.
    o.connect(g);
    g.connect(out);
    o.onended = () => {
      try {
        o.disconnect();
        g.disconnect();
      } catch {
        /* already gone */
      }
    };
    o.start(start);
    o.stop(end + 0.02);
  }
}

function play(notes: Note[]): void {
  try {
    if (!enabled()) return;
    const AC = audioContextCtor();
    if (!AC) return;
    const tap = inTap();
    if (!ctx) {
      // Never create the context outside a tap: on iPhone it would stay silent.
      if (tap === false) return;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = MASTER_GAIN;
      master.connect(ctx.destination);
    }
    const c = ctx;
    if (c.state === 'running') {
      schedule(c, notes);
      return;
    }
    if (c.state === 'closed') {
      ctx = null;
      master = null;
      return;
    }
    // Suspended (before the first tap, or after the app was in the background) or interrupted.
    if (tap === false) return;
    const asked = now();
    const p = c.resume() as Promise<void> | undefined;
    if (!p || typeof p.then !== 'function') {
      if ((c.state as string) === 'running') schedule(c, notes);
      return;
    }
    p.then(() => {
      try {
        if ((c.state as string) === 'running' && now() - asked <= LATE_MS) schedule(c, notes);
      } catch {
        /* ignore */
      }
    }).catch(() => undefined);
  } catch {
    /* a sound effect is never essential */
  }
}

const note = (f: number, at: number, decay: number, level: number, type?: OscillatorType): Note => ({ f, at, decay, level, type });

export const sfx: { tap(): void; pair(): void; correct(): void; wrong(): void; streak(): void; complete(): void } = {
  /** One quiet tick (a tile or English card with no word to speak). */
  tap: () => play([note(1320, 0, 0.12, 0.3, 'triangle')]),
  /** Two quick rising notes (a matched pair). */
  pair: () => play([note(784, 0, 0.12, 0.55), note(1047, 0.07, 0.14, 0.55)]),
  /** Two rising notes (a right answer). */
  correct: () => play([note(659.25, 0, 0.16, 0.8), note(987.77, 0.1, 0.24, 0.8)]),
  /** Two soft falling sine notes (a wrong answer). */
  wrong: () => play([note(330, 0, 0.2, 0.5, 'sine'), note(247, 0.15, 0.25, 0.5, 'sine')]),
  /** Three rising notes (a streak milestone). */
  streak: () => play([note(659.25, 0, 0.14, 0.6), note(830.61, 0.08, 0.14, 0.6), note(987.77, 0.16, 0.22, 0.7)]),
  /** A short rising fanfare (lesson complete). */
  complete: () =>
    play([
      note(523.25, 0, 0.14, 0.6, 'triangle'),
      note(659.25, 0.1, 0.14, 0.6, 'triangle'),
      note(783.99, 0.2, 0.14, 0.6, 'triangle'),
      note(1046.5, 0.3, 0.22, 0.7, 'triangle'),
      note(1318.5, 0.42, 0.25, 0.5, 'sine'),
    ]),
};
