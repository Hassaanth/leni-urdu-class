// A lesson in progress survives an app restart (an iPhone home-screen app is often killed in the
// background). Saved under its own key — never inside the progress save 'bolo-urdu:v1' — so a
// broken or old session can never harm saved progress. Every storage access is guarded.
import type { Skill } from './progress';

export const SESSION_KEY = 'bolo-urdu:session';
/** A saved lesson is offered for 12 hours. */
export const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export interface SessionStats {
  graded: number;
  firstTry: number;
  speaking: number;
  missed: Set<string>;
  practiced: Set<string>;
  skills: Partial<Record<Skill, { right: number; total: number }>>;
  /** Misses per phrase, to find the trickiest word. */
  misses: Record<string, number>;
}

export interface SavedSession<Q = unknown> {
  /** What was running, e.g. "lesson:w1". */
  key: string;
  /** The exercise queue (plain data). */
  queue: Q[];
  pos: number;
  stats: Omit<SessionStats, 'missed' | 'practiced'> & { missed: string[]; practiced: string[] };
  combo: number;
  savedAt: number;
  /** Steps the progress bar counts to (the starting queue's length). Missing in sessions saved by older builds. */
  goal?: number;
  /** Steps passed so far, as the progress bar counts them. */
  cleared?: number;
  /** Time on task so far, in seconds. */
  seconds?: number;
}

type KV = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(s?: KV): KV | null {
  if (s) return s;
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function emptyStats(): SessionStats {
  return { graded: 0, firstTry: 0, speaking: 0, missed: new Set(), practiced: new Set(), skills: {}, misses: {} };
}

export function packStats(s: SessionStats): SavedSession['stats'] {
  return { ...s, missed: [...s.missed], practiced: [...s.practiced], skills: { ...s.skills }, misses: { ...s.misses } };
}

export function unpackStats(s: SavedSession['stats']): SessionStats {
  return {
    graded: s.graded ?? 0,
    firstTry: s.firstTry ?? 0,
    speaking: s.speaking ?? 0,
    missed: new Set(s.missed ?? []),
    practiced: new Set(s.practiced ?? []),
    skills: { ...(s.skills ?? {}) },
    misses: { ...(s.misses ?? {}) },
  };
}

export function saveSession<Q>(session: Omit<SavedSession<Q>, 'savedAt'> & { savedAt?: number }, store?: KV): void {
  const st = storage(store);
  if (!st) return;
  try {
    st.setItem(SESSION_KEY, JSON.stringify({ ...session, savedAt: session.savedAt ?? Date.now() }));
  } catch {
    /* storage full or blocked: the lesson just can't be resumed */
  }
}

/** The saved session for this key, if there is one younger than maxAge. */
export function loadSession<Q = unknown>(key: string, opts: { maxAgeMs?: number; now?: number; store?: KV } = {}): SavedSession<Q> | null {
  const st = storage(opts.store);
  if (!st) return null;
  try {
    const raw = st.getItem(SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as SavedSession<Q>;
    if (!s || s.key !== key || !Array.isArray(s.queue) || typeof s.pos !== 'number' || typeof s.savedAt !== 'number') return null;
    if ((opts.now ?? Date.now()) - s.savedAt > (opts.maxAgeMs ?? SESSION_MAX_AGE_MS)) return null;
    if (s.pos < 0 || s.pos >= s.queue.length) return null;
    return s;
  } catch {
    return null;
  }
}

/** Any saved session (for the "Continue" card on the home screen). */
export function peekSession(opts: { maxAgeMs?: number; now?: number; store?: KV } = {}): SavedSession | null {
  const st = storage(opts.store);
  if (!st) return null;
  try {
    const raw = st.getItem(SESSION_KEY);
    const s = raw ? (JSON.parse(raw) as SavedSession) : null;
    return s && typeof s.key === 'string' ? loadSession(s.key, opts) : null;
  } catch {
    return null;
  }
}

/** Forget the saved session (only the one for `key`, when given). */
export function clearSession(key?: string, store?: KV): void {
  const st = storage(store);
  if (!st) return;
  try {
    if (key) {
      const raw = st.getItem(SESSION_KEY);
      const s = raw ? (JSON.parse(raw) as { key?: string }) : null;
      if (s && s.key !== key) return;
    }
    st.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

// ---------- Progress bar and time on task (pure, so they can be tested) ----------

/** Where an empty progress bar starts, so the first step already shows a sliver of colour. */
export const BAR_START = 0.06;
/** A step counts at most this long towards time on task (the app left open is not practice). */
export const STEP_SECONDS_CAP = 60;

const count = (n: unknown): number | undefined => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined);

/** Goal, cleared steps and seconds of a saved session; sessions saved by older builds fall back to queue length and position. */
export function resumeCounts(s: Pick<SavedSession, 'queue' | 'pos' | 'goal' | 'cleared' | 'seconds'>): { goal: number; cleared: number; seconds: number } {
  const goal = count(s.goal) || s.queue.length;
  return { goal, cleared: Math.min(count(s.cleared) ?? s.pos, goal), seconds: count(s.seconds) ?? 0 };
}

/**
 * Progress bar value: BAR_START + the rest in proportion to the steps cleared. Below 100% until the
 * session has ended, and never below `floor` (the value already shown), so it never moves back.
 */
export function barValue(cleared: number, goal: number, opts: { ended?: boolean; floor?: number } = {}): number {
  if (opts.ended) return 1;
  const raw = goal > 0 ? BAR_START + (1 - BAR_START) * (Math.max(0, cleared) / goal) : BAR_START;
  return Math.max(opts.floor ?? 0, Math.min(0.99, raw));
}

/**
 * Does moving past this step move the bar? Not for Leni's re-teach card, and not for a wrong answer
 * that will be asked again (the re-ask counts once it is finally passed).
 */
export function clearsStep(exId: string, outcome: { correct: boolean; queued: boolean } | null): boolean {
  if (exId.endsWith(':reteach')) return false;
  return !(outcome && !outcome.correct && outcome.queued);
}

/** Seconds a step counts for: the time it was on screen, at most STEP_SECONDS_CAP. */
export function stepSeconds(ms: number): number {
  return Math.min(STEP_SECONDS_CAP, Math.max(0, ms / 1000));
}
