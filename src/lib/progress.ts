// Learner progress model and pure update functions (no React, no storage — easy to test).
import { addDays, currentStreak, diffDays, lastNDays, type DateKey } from './dates';
import { grade, newCard, type SrsCard } from './srs';

export interface Settings {
  showEnglish: boolean;
  showRoman: boolean;
  showUrdu: boolean;
  learnerName: string;
  /** Used to show the right verb endings (raha/rahi) first. Both forms are always accepted. */
  learnerGender: 'masculine' | 'feminine';
  dailyGoalMinutes: 5 | 10 | 15 | 20;
  speechRate: number;
  voiceURI: string | null;
  /** Consent for browser speech recognition, which may send audio to the browser vendor's service. */
  recognitionConsent: 'unset' | 'granted' | 'declined';
  recognitionLang: 'ur-PK' | 'ur-IN';
  /** Keep recognised text in practice history (text only, never audio). */
  keepTranscripts: boolean;
  textScale: 1 | 1.15 | 1.3;
  motion: 'system' | 'reduce';
  qaMode: 'beginner' | 'intermediate' | 'challenge';
  soundEffects: boolean;
  onboarded: boolean;
  /** Kept for old saves only; lessons no longer change with a learning style. */
  learnStyle: LearnStyle;
  /** Pace chosen by hand (used when paceAuto is false). */
  pace: Pace;
  /** Pace follows first-try accuracy in recent lessons. undefined = true. */
  paceAuto?: boolean;
  /** Whether the learner has been asked which verb endings to learn (asked when the first gendered form arrives). */
  genderAsked?: boolean;
  goal: Goal;
}

export type LearnStyle = 'listen' | 'see' | 'speak';
export type Pace = 'relaxed' | 'steady' | 'fast';
export type Goal = 'family' | 'friends' | 'travel' | 'work' | 'curious';
export type Skill = 'listening' | 'reading' | 'writing' | 'speaking';

export const DEFAULT_SETTINGS: Settings = {
  showEnglish: true,
  showRoman: true,
  showUrdu: true,
  learnerName: '',
  learnerGender: 'masculine',
  dailyGoalMinutes: 5,
  speechRate: 0.85,
  voiceURI: null,
  recognitionConsent: 'unset',
  recognitionLang: 'ur-PK',
  keepTranscripts: false,
  textScale: 1,
  motion: 'system',
  qaMode: 'beginner',
  soundEffects: true,
  onboarded: false,
  learnStyle: 'listen',
  pace: 'steady',
  goal: 'family',
};

export interface DayStats {
  xp: number;
  seconds: number;
  exercises: number;
  correct: number;
  lessons: number;
  reviews: number;
  speakingAttempts: number;
  /** Unique phrase keys spoken aloud today. */
  spoken: string[];
}

export type SpeechOutcome =
  | 'match' // recogniser heard the target
  | 'partial'
  | 'different'
  | 'empty' // nothing recognised
  | 'error' // technical failure (network, mic, permission)
  | 'self-good' // learner self-assessed: said it well
  | 'self-retry' // learner self-assessed: needs more practice
  | 'practiced'; // spoke / recorded without any assessment

export interface SpeakingLogEntry {
  at: string; // ISO time
  key: string; // phrase key (id or roman text)
  label: string; // roman text, for display
  outcome: SpeechOutcome;
  transcript?: string;
}

export interface PhraseSpeaking {
  label: string;
  attempts: number;
  recognized: number;
  days: DateKey[];
  lastOn: DateKey;
  /** Speaking attempts today, for XP caps. */
  todayCount: number;
}

export interface ProgressState {
  version: 1;
  settings: Settings;
  xp: number;
  lessons: Record<string, { completedOn: DateKey; bestAccuracy: number; times: number; testedOut?: boolean }>;
  days: Record<DateKey, DayStats>;
  cards: Record<string, SrsCard>;
  speaking: {
    byPhrase: Record<string, PhraseSpeaking>;
    sessions: number;
    recognitionAttempts: number;
    recognitionMatches: number;
    recognitionErrors: number;
    selfGood: number;
    selfRetry: number;
    log: SpeakingLogEntry[];
  };
  achievements: Record<string, DateKey>;
  conversations: Record<string, { completedOn: DateKey; times: number; bestChoices: number }>;
  dailyChallenge: Record<DateKey, string[]>;
  /** Right / total answers per skill, used to give more practice where the learner struggles. */
  skills: Record<Skill, { right: number; total: number }>;
  /** Unit tests and the placement test. */
  tests: Record<string, TestRecord>;
  placement?: { date: DateKey; level: number };
  /** First-try accuracy of the last few lessons (newest last), used to set the pace. */
  recent?: RecentLesson[];
  /** The word or phrase missed most in the last lesson; the next lesson starts with it. */
  lastHardest?: { phraseId: string; on: DateKey };
  /** Lessons taught in several short sittings: how many parts are done, out of how many. Cleared when the lesson is finished. */
  lessonParts?: Record<string, { done: number; of: number }>;
  /** Word units whose unit review has been finished, and when. */
  unitReviews?: Record<string, DateKey>;
}

export interface RecentLesson {
  id: string;
  acc: number;
  on: DateKey;
}

/** How many recent lessons are remembered for pacing. */
export const RECENT_LESSONS = 5;

export interface TestRecord {
  date: DateKey;
  score: number;
  right: number;
  total: number;
  passed: boolean;
  best?: number;
  skills: Partial<Record<Skill, { right: number; total: number }>>;
  missed: string[];
}

export function initialState(): ProgressState {
  return {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    xp: 0,
    lessons: {},
    days: {},
    cards: {},
    speaking: {
      byPhrase: {},
      sessions: 0,
      recognitionAttempts: 0,
      recognitionMatches: 0,
      recognitionErrors: 0,
      selfGood: 0,
      selfRetry: 0,
      log: [],
    },
    achievements: {},
    conversations: {},
    dailyChallenge: {},
    skills: { listening: { right: 0, total: 0 }, reading: { right: 0, total: 0 }, writing: { right: 0, total: 0 }, speaking: { right: 0, total: 0 } },
    tests: {},
  };
}

const emptyDay = (): DayStats => ({ xp: 0, seconds: 0, exercises: 0, correct: 0, lessons: 0, reviews: 0, speakingAttempts: 0, spoken: [] });

function withDay(s: ProgressState, today: DateKey, fn: (d: DayStats) => DayStats): ProgressState {
  return { ...s, days: { ...s.days, [today]: fn(s.days[today] ?? emptyDay()) } };
}

export const XP = {
  correctFirstTry: 10,
  correctRetry: 5,
  lessonComplete: 20,
  /** A part of a lesson that is not its last part. */
  sittingComplete: 10,
  perfectLesson: 10,
  speakAttempt: 3,
  speakRecognizedBonus: 2,
  speakDailyCapPerPhrase: 5,
  review: 4,
  conversation: 25,
  dailyChallenge: 20,
} as const;

export function addXp(s: ProgressState, amount: number, today: DateKey): ProgressState {
  if (amount <= 0) return s;
  return withDay({ ...s, xp: s.xp + amount }, today, (d) => ({ ...d, xp: d.xp + amount }));
}

/** Record a graded (confirmed) answer for one or more phrases. */
export function recordAnswer(
  s: ProgressState,
  opts: { phraseIds: string[]; correct: boolean; firstTry: boolean; review?: boolean; skill?: Skill },
  today: DateKey,
): ProgressState {
  const cards = { ...s.cards };
  for (const id of opts.phraseIds) cards[id] = grade(cards[id] ?? newCard(id, today), opts.correct, today);
  let next: ProgressState = { ...s, cards };
  if (opts.skill && opts.firstTry) {
    const k = next.skills[opts.skill];
    next = { ...next, skills: { ...next.skills, [opts.skill]: { right: k.right + (opts.correct ? 1 : 0), total: k.total + 1 } } };
  }
  next = withDay(next, today, (d) => ({
    ...d,
    exercises: d.exercises + 1,
    correct: d.correct + (opts.correct ? 1 : 0),
    reviews: d.reviews + (opts.review ? 1 : 0),
  }));
  if (opts.correct) next = addXp(next, opts.review ? XP.review : opts.firstTry ? XP.correctFirstTry : XP.correctRetry, today);
  return next;
}

/**
 * A slip inside an exercise that is never failed (a wrong pair in tap the pairs): a miss for the
 * review schedule only. No XP, and no day, exercise or skill counts change.
 */
export function recordSlip(s: ProgressState, phraseIds: string[], today: DateKey): ProgressState {
  const ids = [...new Set(phraseIds)];
  if (!ids.length) return s;
  const cards = { ...s.cards };
  for (const id of ids) cards[id] = grade(cards[id] ?? newCard(id, today), false, today);
  return { ...s, cards };
}

/** Make sure phrases a learner has seen exist as review cards (due today). */
export function introducePhrases(s: ProgressState, ids: string[], today: DateKey): ProgressState {
  const missing = ids.filter((id) => !s.cards[id]);
  if (!missing.length) return s;
  const cards = { ...s.cards };
  for (const id of missing) cards[id] = newCard(id, today);
  return { ...s, cards };
}

/**
 * Record a finished lesson. `hardest` is the phrase missed most in it (null = nothing missed):
 * the next lesson opens with it.
 */
export function completeLesson(
  s: ProgressState,
  lessonId: string,
  accuracy: number,
  today: DateKey,
  opts: { hardest?: string | null } = {},
): { state: ProgressState; xpEarned: number } {
  const prev = s.lessons[lessonId];
  const first = !prev;
  let earned = first ? XP.lessonComplete : Math.round(XP.lessonComplete / 2);
  if (accuracy >= 1) earned += XP.perfectLesson;
  let lessonParts = s.lessonParts;
  if (lessonParts && lessonId in lessonParts) {
    lessonParts = { ...lessonParts };
    delete lessonParts[lessonId];
  }
  let next: ProgressState = {
    ...s,
    ...(lessonParts !== s.lessonParts ? { lessonParts } : {}),
    lessons: {
      ...s.lessons,
      [lessonId]: { completedOn: today, bestAccuracy: Math.max(prev?.bestAccuracy ?? 0, accuracy), times: (prev?.times ?? 0) + 1 },
    },
    recent: [...(s.recent ?? []), { id: lessonId, acc: accuracy, on: today }].slice(-RECENT_LESSONS),
  };
  if (opts.hardest !== undefined) {
    next = { ...next, lastHardest: opts.hardest ? { phraseId: opts.hardest, on: today } : undefined };
  }
  next = withDay(next, today, (d) => ({ ...d, lessons: d.lessons + 1 }));
  next = addXp(next, earned, today);
  return { state: next, xpEarned: earned };
}

/**
 * Record a finished part of a lesson that is not its last part (the last one is completeLesson):
 * the learner's place in the lesson is kept, the lesson is not marked done.
 */
export function completeSitting(s: ProgressState, lessonId: string, of: number, today: DateKey): { state: ProgressState; xpEarned: number } {
  const total = Math.max(1, Math.floor(of) || 1);
  const prev = s.lessonParts?.[lessonId];
  const done = Math.min(total, (prev && prev.of === total ? prev.done : 0) + 1);
  const next: ProgressState = { ...s, lessonParts: { ...(s.lessonParts ?? {}), [lessonId]: { done, of: total } } };
  return { state: addXp(next, XP.sittingComplete, today), xpEarned: XP.sittingComplete };
}

/** Forget how far a lesson's parts had got (Redo lesson starts at part 1). */
export function resetSittings(s: ProgressState, lessonId: string): ProgressState {
  if (!s.lessonParts || !(lessonId in s.lessonParts)) return s;
  const lessonParts = { ...s.lessonParts };
  delete lessonParts[lessonId];
  return { ...s, lessonParts };
}

/** A unit review was finished today. */
export function completeUnitReview(s: ProgressState, unitId: string, today: DateKey): ProgressState {
  return { ...s, unitReviews: { ...(s.unitReviews ?? {}), [unitId]: today } };
}

/**
 * Record a speaking attempt. Rewards genuine attempts (capped per phrase per day) — never requires
 * a perfect transcription. Recognition problems are counted separately and never touch mastery.
 */
export function recordSpeaking(
  s: ProgressState,
  attempt: { key: string; label: string; outcome: SpeechOutcome; transcript?: string; usedRecognition: boolean; /** A self-rating of an attempt already logged. */ ratingOnly?: boolean; /** Counted and logged, but earns no XP (the step it belongs to already did). */ noXp?: boolean },
  today: DateKey,
  now: Date = new Date(),
): { state: ProgressState; xpEarned: number } {
  const prev = s.speaking.byPhrase[attempt.key];
  if (attempt.ratingOnly) {
    const sp = s.speaking;
    return {
      state: {
        ...s,
        speaking: { ...sp, selfGood: sp.selfGood + (attempt.outcome === 'self-good' ? 1 : 0), selfRetry: sp.selfRetry + (attempt.outcome === 'self-retry' ? 1 : 0) },
      },
      xpEarned: 0,
    };
  }
  const isTechnical = attempt.outcome === 'error';
  const countedBefore = prev && prev.lastOn === today ? prev.todayCount : 0;
  const todayCount = countedBefore + (isTechnical ? 0 : 1);
  const recognized = attempt.outcome === 'match';
  const byPhrase: PhraseSpeaking = {
    label: attempt.label,
    attempts: (prev?.attempts ?? 0) + (isTechnical ? 0 : 1),
    recognized: (prev?.recognized ?? 0) + (recognized ? 1 : 0),
    days: isTechnical ? (prev?.days ?? []) : [...new Set([...(prev?.days ?? []), today])].slice(-60),
    lastOn: today,
    todayCount,
  };
  const sp = s.speaking;
  const entry: SpeakingLogEntry = {
    at: now.toISOString(),
    key: attempt.key,
    label: attempt.label,
    outcome: attempt.outcome,
    transcript: s.settings.keepTranscripts ? attempt.transcript : undefined,
  };
  let next: ProgressState = {
    ...s,
    speaking: {
      ...sp,
      byPhrase: { ...sp.byPhrase, [attempt.key]: byPhrase },
      recognitionAttempts: sp.recognitionAttempts + (attempt.usedRecognition && !isTechnical ? 1 : 0),
      recognitionMatches: sp.recognitionMatches + (recognized ? 1 : 0),
      recognitionErrors: sp.recognitionErrors + (isTechnical ? 1 : 0),
      selfGood: sp.selfGood + (attempt.outcome === 'self-good' ? 1 : 0),
      selfRetry: sp.selfRetry + (attempt.outcome === 'self-retry' ? 1 : 0),
      log: [...sp.log, entry].slice(-300),
    },
  };
  if (isTechnical) return { state: next, xpEarned: 0 };
  next = withDay(next, today, (d) => ({
    ...d,
    speakingAttempts: d.speakingAttempts + 1,
    spoken: d.spoken.includes(attempt.key) ? d.spoken : [...d.spoken, attempt.key],
  }));
  let earned = 0;
  if (!attempt.noXp && todayCount <= XP.speakDailyCapPerPhrase) earned = XP.speakAttempt + (recognized ? XP.speakRecognizedBonus : 0);
  next = addXp(next, earned, today);
  return { state: next, xpEarned: earned };
}

export function startSpeakingSession(s: ProgressState): ProgressState {
  return { ...s, speaking: { ...s.speaking, sessions: s.speaking.sessions + 1 } };
}

export function addPracticeTime(s: ProgressState, seconds: number, today: DateKey): ProgressState {
  if (seconds <= 0) return s;
  return withDay(s, today, (d) => ({ ...d, seconds: d.seconds + seconds }));
}

export function completeConversation(s: ProgressState, id: string, bestChoices: number, today: DateKey): { state: ProgressState; xpEarned: number } {
  const prev = s.conversations[id];
  const earned = prev ? Math.round(XP.conversation / 2) : XP.conversation;
  const next = {
    ...s,
    conversations: { ...s.conversations, [id]: { completedOn: today, times: (prev?.times ?? 0) + 1, bestChoices: Math.max(prev?.bestChoices ?? 0, bestChoices) } },
  };
  return { state: addXp(next, earned, today), xpEarned: earned };
}

export function markDailyChallenge(s: ProgressState, phraseKey: string, today: DateKey, total: number): { state: ProgressState; finished: boolean } {
  const done = s.dailyChallenge[today] ?? [];
  if (done.includes(phraseKey)) return { state: s, finished: done.length >= total };
  const list = [...done, phraseKey];
  let next: ProgressState = { ...s, dailyChallenge: { ...s.dailyChallenge, [today]: list } };
  const finished = list.length >= total;
  if (finished && done.length < total) next = addXp(next, XP.dailyChallenge, today);
  return { state: next, finished };
}

// ---------- Derived stats ----------

export function isActiveDay(d: DayStats | undefined): boolean {
  return !!d && (d.xp > 0 || d.speakingAttempts > 0 || d.seconds >= 60);
}

export function practiceStreak(s: ProgressState, today: DateKey): number {
  return currentStreak(
    Object.entries(s.days)
      .filter(([, d]) => isActiveDay(d))
      .map(([k]) => k),
    today,
  );
}

export interface StripDay {
  date: DateKey;
  /** Practised that day (same rule as the practice streak). */
  active: boolean;
  today: boolean;
  /** Tomorrow: drawn dashed, as an invitation. */
  tomorrow: boolean;
}

/** The results screen's week strip: the last six days, today, then tomorrow. */
export function weekStrip(s: ProgressState, today: DateKey): StripDay[] {
  const days = lastNDays(today, 7).map((date) => ({ date, active: isActiveDay(s.days[date]), today: date === today, tomorrow: false }));
  return [...days, { date: addDays(today, 1), active: false, today: false, tomorrow: true }];
}

/** A word for a lesson's first-try accuracy (0-1): Perfect, Great, Good or Keep going. */
export function accuracyWord(accuracy: number): string {
  const pct = Math.round(accuracy * 100);
  if (pct >= 100) return 'Perfect';
  if (pct >= 90) return 'Great';
  if (pct >= 75) return 'Good';
  return 'Keep going';
}

/** Seconds as m:ss (e.g. 2:05). */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function speakingStreak(s: ProgressState, today: DateKey): number {
  return currentStreak(
    Object.entries(s.days)
      .filter(([, d]) => d.speakingAttempts > 0)
      .map(([k]) => k),
    today,
  );
}

export function goalProgress(s: ProgressState, today: DateKey): { minutes: number; goal: number; done: boolean } {
  const d = s.days[today];
  const minutes = Math.floor((d?.seconds ?? 0) / 60);
  return { minutes, goal: s.settings.dailyGoalMinutes, done: minutes >= s.settings.dailyGoalMinutes };
}

/** Merge persisted data over defaults so older saves keep working when fields are added. */
export function migrate(raw: unknown): ProgressState {
  const base = initialState();
  if (typeof raw !== 'object' || raw === null) return base;
  const r = raw as Partial<ProgressState>;
  if (r.version !== 1) return base;
  const settings: Settings = { ...base.settings, ...(isPlainObject(r.settings) ? r.settings : {}) };
  // Learners who finished the old onboarding already chose their verb endings there.
  if (settings.onboarded && settings.genderAsked === undefined) settings.genderAsked = true;
  // A damaged save (a record that is null, an array or a string) must never crash the app: every
  // record that is not a plain object falls back to its default.
  const rec = <T,>(v: unknown, fallback: Record<string, T>): Record<string, T> => {
    if (!isPlainObject(v)) return fallback;
    const out: Record<string, T> = {};
    for (const [k, x] of Object.entries(v)) if (x !== null && x !== undefined) out[k] = x as T;
    return out;
  };
  const objects = <T,>(v: unknown): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [k, x] of Object.entries(rec<T>(v, {}))) if (isPlainObject(x)) out[k] = x;
    return out;
  };
  const sp = isPlainObject(r.speaking) ? (r.speaking as Partial<ProgressState['speaking']>) : {};
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  const skills = { ...base.skills };
  if (isPlainObject(r.skills)) {
    for (const k of Object.keys(skills) as Skill[]) {
      const v = (r.skills as Record<string, unknown>)[k];
      if (isPlainObject(v)) skills[k] = { right: num(v.right, 0), total: num(v.total, 0) };
    }
  }
  const cards: Record<string, SrsCard> = {};
  for (const [k, c] of Object.entries(objects<SrsCard>(r.cards))) {
    if (typeof c.due !== 'string') continue;
    cards[k] = { ...newCard(k, c.due), ...c, id: k, recent: Array.isArray(c.recent) ? c.recent : [] };
  }
  const days: Record<DateKey, DayStats> = {};
  for (const [k, d] of Object.entries(objects<DayStats>(r.days))) days[k] = { ...emptyDay(), ...d, spoken: Array.isArray(d.spoken) ? d.spoken : [] };
  const lessonParts: NonNullable<ProgressState['lessonParts']> = {};
  for (const [k, v] of Object.entries(objects<{ done: number; of: number }>(r.lessonParts))) {
    if (Number.isInteger(v.done) && Number.isInteger(v.of) && v.of > 1 && v.done >= 1 && v.done < v.of) lessonParts[k] = { done: v.done, of: v.of };
  }
  const dailyChallenge: Record<DateKey, string[]> = {};
  for (const [k, v] of Object.entries(rec<unknown>(r.dailyChallenge, {}))) if (Array.isArray(v)) dailyChallenge[k] = v.filter((x): x is string => typeof x === 'string');
  const strings = (v: unknown) => {
    const out: Record<string, string> = {};
    for (const [k, x] of Object.entries(rec<unknown>(v, {}))) if (typeof x === 'string') out[k] = x;
    return out;
  };
  return {
    ...base,
    ...r,
    version: 1,
    settings,
    xp: num(r.xp, 0),
    lessons: objects(r.lessons),
    days,
    cards,
    achievements: strings(r.achievements),
    conversations: objects(r.conversations),
    dailyChallenge,
    speaking: {
      ...base.speaking,
      ...sp,
      byPhrase: objects(sp.byPhrase),
      log: Array.isArray(sp.log) ? sp.log.filter((x) => isPlainObject(x)) : [],
    },
    skills,
    tests: objects(r.tests),
    lessonParts,
    unitReviews: strings(r.unitReviews),
    placement: isPlainObject(r.placement) && typeof r.placement.level === 'number' ? r.placement : undefined,
    lastHardest: isPlainObject(r.lastHardest) && typeof r.lastHardest.phraseId === 'string' ? r.lastHardest : undefined,
    recent: Array.isArray(r.recent) ? r.recent.filter((x) => x && typeof x.acc === 'number').slice(-RECENT_LESSONS) : [],
  } as ProgressState;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Pace from behaviour, not a questionnaire: the average first-try accuracy of the last two
 * lessons. Below 70% -> gentle, above 90% -> faster, otherwise steady.
 */
export function autoPace(s: Pick<ProgressState, 'recent'>): Pace {
  const last = (s.recent ?? []).slice(-2);
  if (!last.length) return 'steady';
  const avg = last.reduce((n, r) => n + r.acc, 0) / last.length;
  return avg < 0.7 ? 'relaxed' : avg > 0.9 ? 'fast' : 'steady';
}

/** The pace the next lesson is built with: automatic unless the learner picked one by hand. */
export function lessonPace(s: ProgressState): Pace {
  return s.settings.paceAuto === false ? s.settings.pace : autoPace(s);
}

/** Days since the learner last finished a lesson (Infinity if never). */
export function daysSinceLastLesson(s: ProgressState, today: DateKey): number {
  const last = (s.recent ?? []).slice(-1)[0]?.on ?? Object.values(s.lessons).map((l) => l.completedOn).sort().slice(-1)[0];
  return last ? diffDays(last, today) : Infinity;
}

/** The skill with the lowest first-try accuracy (needs a few answers before it counts). */
export function weakestSkill(s: ProgressState): Skill | null {
  let worst: Skill | null = null;
  let worstRate = 0.85; // only flag a skill that is clearly weaker
  for (const [k, v] of Object.entries(s.skills) as [Skill, { right: number; total: number }][]) {
    if (v.total < 4) continue;
    const rate = v.right / v.total;
    if (rate < worstRate) {
      worst = k;
      worstRate = rate;
    }
  }
  return worst;
}
