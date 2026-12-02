// Audio playback: bundled neural Pakistani Urdu voice files (see scripts/gen_audio.py) when a
// line has one, otherwise the device's Urdu text-to-speech voice if one exists. Never throws.
//
// iPhone: every clip plays through ONE shared <audio> element. iOS lets an element play without
// a fresh tap only after it has been started once inside a tap, so the learner's first tap
// anywhere (unlock(), wired up in main.tsx) starts a short silent clip on it; after that, clips
// can play in sequences and from timers. A play the browser refuses (NotAllowedError) reports
// 'blocked' and is played on the learner's next tap. It never falls back to device speech, which
// has no Urdu voice on iPhone.
import { normalizeUrdu } from '../lib/text';
import { silentWavDataUri } from '../platform/silence';

export type AudioSource = 'recording' | 'synth' | 'none';
export type PlayResult = 'played' | 'unavailable' | 'error' | 'interrupted' | 'blocked';

export interface Playable {
  urdu: string;
  roman?: string;
  /** Recorded audio file relative to ./content/audio/ */
  audio?: string;
  /** Character id whose voice should say this (falls back to Leni, then any voice). */
  voice?: string;
}

type Listener = () => void;

interface ActivePlay {
  id: number;
  /** The element's src for this play (absolute), to ignore events from other clips. */
  src: string;
  rate: number;
  started: boolean;
  settled: boolean;
  resolve: (r: PlayResult) => void;
  guard?: ReturnType<typeof setTimeout>;
}

const AUDIO_BASE = './content/audio/';
/** Give up on a clip that has not started after this long (stalled network). */
const START_TIMEOUT_MS = 15000;
/** A blocked clip is replayed on the next tap only if that tap comes within this time. */
const PENDING_TTL_MS = 60000;
/** A tap on "Tap to hear" right after the pending replay started joins it instead of restarting. */
const REPLAY_JOIN_MS = 1500;
const WARM_CONCURRENCY = 3;
/**
 * Events that count as a tap for starting audio. pointerup and keydown are the standard ones;
 * touchend and click are listed too because older iOS versions only honour those. Handling the
 * same tap twice is harmless (unlock() does nothing the second time).
 */
export const GESTURE_EVENTS = ['pointerup', 'touchend', 'click', 'keydown'] as const;

function saveDataOn(): boolean {
  const c = (typeof navigator !== 'undefined' ? (navigator as unknown as { connection?: { saveData?: boolean } }).connection : undefined) ?? undefined;
  return c?.saveData === true;
}

class AudioService {
  private el: HTMLAudioElement | null = null;
  private active: ActivePlay | null = null;
  private nextId = 0;
  private pending: { url: string; rate: number; at: number } | null = null;
  private replay: { url: string; rate: number; at: number; promise: Promise<PlayResult> } | null = null;
  private gestureArmed = false;
  private unlocking = false;
  private listeners = new Set<Listener>();
  private voicesLoaded = false;
  private files = new Map<string, Map<string, string>>(); // voice id (or 'w' for single words) -> text -> file
  private indexReady: Promise<void> = Promise.resolve();
  private warmed = new Set<string>();
  private warmQueue: string[] = [];
  private warmRunning = 0;
  /** True once any play on the shared element has started (the element is usable without a tap). */
  unlocked = false;
  speaking = false;
  preferredVoiceURI: string | null = null;
  rate = 0.85;

  constructor() {
    if (typeof fetch !== 'undefined' && typeof window !== 'undefined') {
      this.indexReady = fetch(AUDIO_BASE + 'index.json')
        .then((r) => (r.ok ? r.json() : {}))
        .then((idx: { voices?: Record<string, Record<string, string>>; w?: Record<string, string> }) => {
          const put = (sec: string, entries: Record<string, string>) =>
            this.files.set(sec, new Map(Object.entries(entries).map(([t, f]) => [normalizeUrdu(t), f])));
          for (const [sec, entries] of Object.entries(idx.voices ?? {})) put(sec, entries);
          put('w', idx.w ?? {});
          this.emit();
        })
        .catch(() => undefined);
    }
    if (this.ttsSupported) {
      const synth = window.speechSynthesis;
      const onVoices = () => {
        this.voicesLoaded = true;
        this.emit();
      };
      synth.addEventListener?.('voiceschanged', onVoices);
      // Some browsers populate voices synchronously.
      if (synth.getVoices().length) this.voicesLoaded = true;
    }
  }

  get ttsSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  }

  subscribe(l: Listener) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private emit() {
    this.listeners.forEach((l) => l());
  }

  get ready() {
    return this.voicesLoaded;
  }

  urduVoices(): SpeechSynthesisVoice[] {
    if (!this.ttsSupported) return [];
    return window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith('ur'));
  }

  voice(): SpeechSynthesisVoice | null {
    const voices = this.urduVoices();
    if (!voices.length) return null;
    return voices.find((v) => v.voiceURI === this.preferredVoiceURI) ?? voices.find((v) => /pk/i.test(v.lang)) ?? voices[0];
  }

  /** Bundled audio file for a line. Latin words (a learner's name in a {name} slot) match the slot. */
  fileFor(item: Playable): string | undefined {
    if (item.audio) return item.audio;
    const key = normalizeUrdu(item.urdu);
    const slotKey = key.replace(/[A-Za-z][A-Za-z' -]*[A-Za-z]|[A-Za-z]/g, '{name}');
    const order = [...new Set([item.voice ?? 'leni', 'leni', 'w', ...this.files.keys()])];
    for (const sec of order) {
      const m = this.files.get(sec);
      const f = m?.get(key) ?? m?.get(slotKey);
      if (f) return f;
    }
    return undefined;
  }

  sourceFor(item: Playable): AudioSource {
    if (this.fileFor(item)) return 'recording';
    return this.voice() ? 'synth' : 'none';
  }

  /**
   * Fetch the clips for upcoming items so they play instantly (and offline: the service worker
   * keeps every clip it fetches). At most 3 downloads at a time; errors are ignored; does nothing
   * when the browser asks to save data.
   */
  warm(items: Playable[]): void {
    if (typeof fetch === 'undefined' || saveDataOn() || !items.length) return;
    void this.indexReady.then(() => {
      for (const it of items) {
        const f = this.fileFor(it);
        if (f && !this.warmed.has(f)) {
          this.warmed.add(f);
          this.warmQueue.push(f);
        }
      }
      this.pumpWarm();
    });
  }

  private pumpWarm() {
    while (this.warmRunning < WARM_CONCURRENCY && this.warmQueue.length) {
      const f = this.warmQueue.shift()!;
      this.warmRunning++;
      fetch(AUDIO_BASE + f)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .catch(() => this.warmed.delete(f)) // allow a later retry
        .finally(() => {
          this.warmRunning--;
          this.pumpWarm();
        });
    }
  }

  /** The single audio element every clip plays through (created on first use). */
  private element(): HTMLAudioElement | null {
    if (this.el) return this.el;
    if (typeof Audio === 'undefined') return null;
    let el: HTMLAudioElement;
    try {
      el = new Audio();
    } catch {
      return null;
    }
    el.preload = 'auto';
    el.addEventListener('playing', () => {
      const a = this.active;
      if (a && !a.settled && el.src === a.src) {
        a.started = true;
        // Some Safari versions reset the rate while loading: re-apply it.
        if (el.playbackRate !== a.rate) el.playbackRate = a.rate;
      }
    });
    el.addEventListener('loadedmetadata', () => {
      const a = this.active;
      if (a && !a.settled && el.src === a.src && el.playbackRate !== a.rate) el.playbackRate = a.rate;
    });
    el.addEventListener('ended', () => {
      const a = this.active;
      // `el.ended` is false again once a newer clip has been loaded, so a late event is ignored.
      if (a && el.ended && el.src === a.src) this.settle(a, 'played');
    });
    el.addEventListener('error', () => {
      const a = this.active;
      // Loading a new src clears `el.error`, so an error from an earlier clip is ignored.
      if (a && el.error && el.src === a.src) this.settle(a, 'error');
    });
    el.addEventListener('pause', () => {
      const a = this.active;
      // Only a pause of a clip that really started counts (screen lock, call, another app).
      if (a && a.started && el.paused && !el.ended && el.src === a.src) this.settle(a, 'interrupted');
    });
    this.el = el;
    return el;
  }

  private settle(a: ActivePlay, r: PlayResult) {
    if (a.settled) return;
    a.settled = true;
    clearTimeout(a.guard);
    if (this.active === a) {
      this.active = null;
      if (this.speaking) {
        this.speaking = false;
        this.emit();
      }
    }
    a.resolve(r);
  }

  /**
   * Call on every user gesture until a play has succeeded (main.tsx does this). Plays a clip
   * that was blocked earlier, or else a silent clip so later plays work without a tap.
   */
  unlock(): void {
    const el = this.element();
    if (!el) return;
    const p = this.pending;
    this.pending = null;
    if (p && Date.now() - p.at < PENDING_TTL_MS) {
      const promise = this.playFile(p.url, p.rate);
      this.replay = { url: p.url, rate: p.rate, at: Date.now(), promise };
      return;
    }
    if (this.unlocked || this.unlocking || this.active || !el.paused) return;
    this.unlocking = true;
    try {
      el.src = silentWavDataUri();
      el.playbackRate = 1;
      Promise.resolve(el.play())
        .then(() => {
          this.unlocked = true;
        })
        .catch(() => undefined)
        .finally(() => {
          this.unlocking = false;
        });
    } catch {
      this.unlocking = false;
    }
  }

  /** Make sure the next tap replays a blocked clip, even after main.tsx stopped listening. */
  private armGesture() {
    if (this.gestureArmed || typeof document === 'undefined') return;
    this.gestureArmed = true;
    const handler = () => {
      GESTURE_EVENTS.forEach((t) => document.removeEventListener(t, handler, true));
      this.gestureArmed = false;
      this.unlock();
    };
    GESTURE_EVENTS.forEach((t) => document.addEventListener(t, handler, true));
  }

  /** A tap on "Tap to hear" just after the blocked clip was replayed by that same tap: join it. */
  private joinReplay(url: string, rate: number): Promise<PlayResult> | null {
    const r = this.replay;
    if (r && r.url === url && r.rate === rate && Date.now() - r.at < REPLAY_JOIN_MS && this.active && !this.active.settled) return r.promise;
    return null;
  }

  stop() {
    this.pending = null;
    this.replay = null;
    const a = this.active;
    if (a) this.settle(a, 'interrupted');
    try {
      if (this.el && !this.el.paused) this.el.pause();
    } catch {
      /* ignore */
    }
    if (this.ttsSupported) window.speechSynthesis.cancel();
    if (this.speaking) {
      this.speaking = false;
      this.emit();
    }
  }

  async play(item: Playable, opts: { slow?: boolean } = {}): Promise<PlayResult> {
    const file = this.fileFor(item);
    const url = file ? AUDIO_BASE + file : null;
    const rate = opts.slow ? 0.75 : 1;
    if (url) {
      const joined = this.joinReplay(url, rate);
      if (joined) return joined;
    }
    this.stop();
    if (url) {
      const res = await this.playFile(url, rate);
      // A bundled file exists: report its result rather than falling back to a device voice.
      if (res !== 'error' || !this.voice()) return res;
    }
    return this.speak(item.urdu, opts.slow ? Math.max(0.4, this.rate * 0.65) : this.rate);
  }

  /** Play any URL (e.g. the learner's own recording as a blob: URL) on the shared element. */
  playUrl(url: string): Promise<PlayResult> {
    const joined = this.joinReplay(url, 1);
    if (joined) return joined;
    this.stop();
    return this.playFile(url, 1);
  }

  private playFile(url: string, rate: number): Promise<PlayResult> {
    const el = this.element();
    if (!el) return Promise.resolve('error');
    if (this.active) this.settle(this.active, 'interrupted');
    if (this.ttsSupported) window.speechSynthesis.cancel();
    return new Promise<PlayResult>((resolve) => {
      const a: ActivePlay = { id: ++this.nextId, src: '', rate, started: false, settled: false, resolve };
      this.active = a;
      try {
        let abs = url;
        try {
          abs = new URL(url, document.baseURI).href;
        } catch {
          /* keep as is */
        }
        if (el.src === abs && !el.error && el.readyState >= 1) {
          // Same clip again (Listen, then Slow): rewind instead of reloading.
          if (!el.paused) el.pause();
          el.currentTime = 0;
        } else {
          el.src = url;
        }
        a.src = el.src;
        el.defaultPlaybackRate = rate;
        el.playbackRate = rate;
        const pitch = el as HTMLAudioElement & { preservesPitch?: boolean; webkitPreservesPitch?: boolean };
        pitch.preservesPitch = true;
        pitch.webkitPreservesPitch = true;
        this.speaking = true;
        this.emit();
        a.guard = setTimeout(() => {
          if (!a.started && !a.settled) {
            try {
              el.pause();
            } catch {
              /* ignore */
            }
            this.settle(a, 'error');
          }
        }, START_TIMEOUT_MS);
        const p = el.play();
        if (p && typeof p.then === 'function') {
          p.then(
            () => {
              this.unlocked = true;
              if (!a.settled) a.started = true;
            },
            (e: unknown) => {
              if (a.settled) return;
              const name = (e as { name?: string })?.name;
              if (name === 'NotAllowedError') {
                // iPhone before the first tap: keep the clip and play it on the next tap.
                this.pending = { url, rate, at: Date.now() };
                this.armGesture();
                this.settle(a, 'blocked');
              } else if (name === 'AbortError') {
                // Superseded by another clip or stopped.
                this.settle(a, 'interrupted');
              } else {
                this.settle(a, 'error');
              }
            },
          );
        }
      } catch {
        this.settle(a, 'error');
      }
    });
  }

  private speak(text: string, rate: number): Promise<PlayResult> {
    const voice = this.voice();
    if (!this.ttsSupported || !voice) return Promise.resolve('unavailable');
    return new Promise((resolve) => {
      try {
        const u = new SpeechSynthesisUtterance(text);
        u.voice = voice;
        u.lang = voice.lang;
        u.rate = rate;
        let settled = false;
        const finish = (r: PlayResult) => {
          if (settled) return;
          settled = true;
          clearTimeout(guard);
          this.speaking = false;
          this.emit();
          resolve(r);
        };
        // Some engines never fire "end"; don't leave the UI stuck.
        const guard = setTimeout(() => finish('played'), Math.max(4000, text.length * 220));
        u.onend = () => finish('played');
        u.onerror = (e) => finish(e.error === 'interrupted' || e.error === 'canceled' ? 'interrupted' : 'error');
        this.speaking = true;
        this.emit();
        window.speechSynthesis.speak(u);
      } catch {
        resolve('error');
      }
    });
  }
}

export const audio = new AudioService();
