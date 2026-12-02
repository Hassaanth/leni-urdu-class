// Sound effects (contract 6): Web Audio only, never throws, respects the Sound effects setting,
// never vibrates and never loads a file.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

class FakeParam {
  value = 0;
  events: [string, number, number][] = [];
  setValueAtTime(v: number, t: number) {
    this.events.push(['set', v, t]);
    this.value = v;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.events.push(['linear', v, t]);
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    this.events.push(['exp', v, t]);
  }
}
class FakeNode {
  connected: unknown[] = [];
  connect(n: unknown) {
    this.connected.push(n);
    return n;
  }
  disconnect() {}
}
class FakeOsc extends FakeNode {
  type = 'sine';
  frequency = new FakeParam();
  onended: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
}
class FakeGain extends FakeNode {
  gain = new FakeParam();
}
class FakeCtx {
  static made: FakeCtx[] = [];
  static startState: string = 'running';
  state: string = FakeCtx.startState;
  currentTime = 0;
  destination = new FakeNode();
  oscs: FakeOsc[] = [];
  gains: FakeGain[] = [];
  resumes = 0;
  constructor() {
    FakeCtx.made.push(this);
  }
  createOscillator() {
    const o = new FakeOsc();
    this.oscs.push(o);
    return o;
  }
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  resume() {
    this.resumes++;
    this.state = 'running';
    return Promise.resolve();
  }
}

async function load(opts: { soundEffects?: boolean } = {}) {
  vi.resetModules();
  const { store } = await import('../src/state/store');
  store.update((s) => ({ ...s, settings: { ...s.settings, soundEffects: opts.soundEffects ?? true } }));
  return (await import('../src/services/sfx')).sfx;
}

const NAMES = ['tap', 'pair', 'correct', 'wrong', 'streak', 'complete'] as const;

/** A bare window with just what the store and sfx look at. */
const win = (extra: Record<string, unknown> = {}) => ({ addEventListener() {}, removeEventListener() {}, ...extra });

beforeEach(() => {
  FakeCtx.made = [];
  FakeCtx.startState = 'running';
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sound effects', () => {
  it('exports exactly the six sounds, all synchronous', async () => {
    const mod = await import('../src/services/sfx');
    expect(Object.keys(mod)).toEqual(['sfx']);
    expect(Object.keys(mod.sfx).sort()).toEqual([...NAMES].sort());
    for (const n of NAMES) expect(typeof mod.sfx[n]).toBe('function');
  });

  it('never throws and does nothing without Web Audio', async () => {
    vi.stubGlobal('window', win());
    const sfx = await load();
    for (const n of NAMES) expect(sfx[n]()).toBeUndefined();
  });

  it('never throws when the AudioContext itself fails', async () => {
    vi.stubGlobal(
      'window',
      win({
        AudioContext: class {
          constructor() {
            throw new Error('no audio hardware');
          }
        },
      }),
    );
    const sfx = await load();
    for (const n of NAMES) expect(() => sfx[n]()).not.toThrow();
  });

  it('does nothing when the Sound effects setting is off (read at call time)', async () => {
    vi.stubGlobal('window', win({ AudioContext: FakeCtx }));
    const sfx = await load({ soundEffects: false });
    for (const n of NAMES) sfx[n]();
    expect(FakeCtx.made).toHaveLength(0);
    // switched on later: the next call plays
    const { store } = await import('../src/state/store');
    store.update((s) => ({ ...s, settings: { ...s.settings, soundEffects: true } }));
    sfx.correct();
    expect(FakeCtx.made).toHaveLength(1);
  });

  it('shares one AudioContext, with 1-5 short notes per sound under a quiet master gain', async () => {
    vi.stubGlobal('window', win({ AudioContext: FakeCtx }));
    const sfx = await load();
    const counts: Record<string, number> = {};
    for (const n of NAMES) {
      const ctx = FakeCtx.made[0];
      const before = ctx ? ctx.oscs.length : 0;
      sfx[n]();
      counts[n] = FakeCtx.made[0].oscs.length - before;
    }
    expect(FakeCtx.made).toHaveLength(1);
    for (const n of NAMES) {
      expect(counts[n], n).toBeGreaterThanOrEqual(1);
      expect(counts[n], n).toBeLessThanOrEqual(5);
    }
    expect(counts.tap).toBe(1);
    expect(counts.pair).toBe(2);
    expect(counts.correct).toBe(2);
    expect(counts.wrong).toBe(2);
    expect(counts.streak).toBe(3);
    expect(counts.complete).toBeGreaterThanOrEqual(4);
    const ctx = FakeCtx.made[0];
    const master = ctx.gains[0];
    expect(master.gain.value).toBeGreaterThan(0.1);
    expect(master.gain.value).toBeLessThanOrEqual(0.2);
    expect(master.connected).toContain(ctx.destination);
    // every note: ~5 ms attack, then a 120-250 ms decay
    for (const g of ctx.gains.slice(1)) {
      const [set, lin, exp] = g.gain.events;
      expect(set[0]).toBe('set');
      expect(lin[0]).toBe('linear');
      expect(exp[0]).toBe('exp');
      expect(lin[2] - set[2]).toBeCloseTo(0.005, 4);
      expect(exp[2] - lin[2]).toBeGreaterThanOrEqual(0.12 - 1e-9);
      expect(exp[2] - lin[2]).toBeLessThanOrEqual(0.25 + 1e-9);
    }
  });

  it('correct rises (about 659 then 988 Hz); wrong falls softly on sine notes (about 330 then 247 Hz)', async () => {
    vi.stubGlobal('window', win({ AudioContext: FakeCtx }));
    const sfx = await load();
    sfx.correct();
    const ctx = FakeCtx.made[0];
    const [a, b] = ctx.oscs.map((o) => o.frequency.events[0][1]);
    expect(a).toBeCloseTo(659, 0);
    expect(b).toBeCloseTo(988, 0);
    sfx.wrong();
    const [c, d] = ctx.oscs.slice(2);
    expect(c.frequency.events[0][1]).toBeCloseTo(330, 0);
    expect(d.frequency.events[0][1]).toBeCloseTo(247, 0);
    expect(c.type).toBe('sine');
    expect(d.type).toBe('sine');
    // the second note of each starts after the first
    expect(ctx.oscs[1].start.mock.calls[0][0]).toBeGreaterThan(ctx.oscs[0].start.mock.calls[0][0]);
    expect(d.start.mock.calls[0][0]).toBeGreaterThan(c.start.mock.calls[0][0]);
  });

  it('outside a tap, never creates the context or plays late on a suspended one', async () => {
    vi.stubGlobal('window', win({ AudioContext: FakeCtx }));
    vi.stubGlobal('navigator', { userActivation: { isActive: false } });
    const sfx = await load();
    sfx.correct();
    expect(FakeCtx.made).toHaveLength(0);
    // inside a tap: the context is made, resumed and the notes play
    FakeCtx.startState = 'suspended';
    vi.stubGlobal('navigator', { userActivation: { isActive: true } });
    sfx.correct();
    expect(FakeCtx.made).toHaveLength(1);
    const ctx = FakeCtx.made[0];
    expect(ctx.resumes).toBe(1);
    await Promise.resolve();
    await Promise.resolve();
    expect(ctx.oscs).toHaveLength(2);
    // suspended again (app in the background), asked outside a tap: dropped, not queued
    ctx.state = 'suspended';
    vi.stubGlobal('navigator', { userActivation: { isActive: false } });
    sfx.wrong();
    await Promise.resolve();
    expect(ctx.resumes).toBe(1);
    expect(ctx.oscs).toHaveLength(2);
  });

  it('a resume that comes too late is dropped instead of sounding later', async () => {
    let clock = 0;
    vi.stubGlobal('performance', { now: () => clock });
    let release: () => void = () => undefined;
    class SlowCtx extends FakeCtx {
      resume() {
        this.resumes++;
        return new Promise<void>((r) => {
          release = () => {
            this.state = 'running';
            r();
          };
        });
      }
    }
    FakeCtx.startState = 'suspended';
    vi.stubGlobal('window', win({ AudioContext: SlowCtx }));
    const sfx = await load();
    sfx.correct();
    clock = 1000; // the context only woke up a second later
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeCtx.made[0].oscs).toHaveLength(0);
  });

  it('uses no vibration and loads no sound files', () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'services', 'sfx.ts'), 'utf8');
    const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/vibrate/);
    expect(code).not.toMatch(/fetch\(|new Audio\(|decodeAudioData|XMLHttpRequest|\.mp3|\.wav|\.ogg/);
  });
});
