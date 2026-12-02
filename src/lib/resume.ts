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
