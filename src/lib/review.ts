// One review card per item, read side only. The same word is often taught under several ids
// (v-shukriya in a word lesson, w-shukriya in a sentence lesson, p-shukriya in a conversation):
// those are one item, so they are scheduled, counted and asked about once. Pure functions.
import type { CourseIndexes } from '../content/loader';
import type { Course, Lesson, Phrase, Unit } from '../types';
import { addDays, type DateKey } from './dates';
import type { ProgressState } from './progress';
import type { SrsCard } from './srs';
import { normalizeUrdu, romanWords } from './text';

/** Two phrases are the same item when this key is equal (main and mein differ; so do bas and bus). */
export const sameItemKey = (p: Pick<Phrase, 'urdu' | 'roman'>): string => {
  // Asked for every card on every screen: remembered per phrase (course phrases never change).
  let k = keyCache.get(p);
  if (k === undefined) {
    k = normalizeUrdu(p.urdu) + '|' + romanWords(p.roman).join(' ').toLowerCase();
    keyCache.set(p, k);
  }
  return k;
};
const keyCache = new WeakMap<object, string>();

/** From this many items due, Learn offers "Today's review" before the next lesson. */
export const REVIEW_FIRST_AT = 15;
/** One review session covers at most this many items. */
export const REVIEW_MAX_ITEMS = 20;

type ReviewState = Pick<ProgressState, 'cards'> & Partial<Pick<ProgressState, 'lessons'>>;

const isDay = (d: unknown): d is DateKey => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const validCard = (c: unknown): c is SrsCard => !!c && typeof c === 'object' && typeof (c as SrsCard).id === 'string' && isDay((c as SrsCard).due);

/** A missed answer in the card's last two results: the item is not settled yet. */
const shaky = (c: SrsCard) => Array.isArray(c.recent) && c.recent.slice(-2).includes('x');

export interface ItemGroup {
  key: string;
  cards: SrsCard[];
  /** Missed, and not answered right since: due now. */
  missedOn?: DateKey;
  /** The day the item is next due. */
  due: DateKey;
  /** The lowest box among its reviewed cards (how new the item still is). */
  box: number;
  lastReviewed?: DateKey;
}

/**
 * The learner's cards, one group per item. A group's schedule: if any card's last answer was a
 * miss and no card has been answered right on a later day, it is due now (asked under the id that
 * was missed, so the right answer lands on that card and clears it the same day). Otherwise it follows the card with the
 * latest due date among the cards that have been reviewed (a twin that was never reviewed is
 * ignored) - but an item that was missed on the day it was last reviewed (and then got right,
 * under any of its ids) is due the next day at the latest, so a word missed today comes back
 * tomorrow however far ahead its twins are scheduled.
 */
export function itemGroups(state: ReviewState, idx: CourseIndexes): ItemGroup[] {
  const cards = state.cards && typeof state.cards === 'object' ? Object.values(state.cards) : [];
  const byKey = new Map<string, SrsCard[]>();
  for (const c of cards) {
    if (!validCard(c)) continue;
    const p = idx.phraseById.get(c.id);
    if (!p) continue;
    const k = sameItemKey(p);
    const list = byKey.get(k);
    if (list) list.push(c);
    else byKey.set(k, [c]);
  }
  const out: ItemGroup[] = [];
  for (const [key, list] of byKey) {
    const reviewed = list.filter((c) => isDay(c.lastReviewed));
    let missedOn: DateKey | undefined;
    let rightOn: DateKey | undefined;
    let lastReviewed: DateKey | undefined;
    for (const c of reviewed) {
      const d = c.lastReviewed!;
      if (!lastReviewed || d > lastReviewed) lastReviewed = d;
      if (c.lastResult === 'incorrect') missedOn = !missedOn || d > missedOn ? d : missedOn;
      else rightOn = !rightOn || d > rightOn ? d : rightOn;
    }
    // A card records only its last answer and the day. A card that was missed and then got right
    // the same day shows 'correct' and is not counted as missed at all; a miss still showing is
    // cleared by a right answer under another id only on a later day (the same day, that answer
    // may have come first).
    if (missedOn && rightOn && rightOn > missedOn) missedOn = undefined;
    const pool = reviewed.length ? reviewed : list;
    let due = pool.reduce((m, c) => (c.due > m ? c.due : m), pool[0].due);
    if (lastReviewed && reviewed.some((c) => c.lastReviewed === lastReviewed && shaky(c))) {
      const next = addDays(lastReviewed, 1);
      if (next < due) due = next;
    }
    out.push({ key, cards: list, missedOn, due, box: Math.min(...pool.map((c) => (typeof c.box === 'number' ? c.box : 0))), lastReviewed });
  }
  return out;
}

// Day keys are 'YYYY-MM-DD': they compare as text, which is far cheaper than date arithmetic
// for a deck of several hundred cards on every screen.
const groupIsDue = (g: ItemGroup, today: DateKey) => !!g.missedOn || g.due <= today;

/** Recently missed first, then most overdue, then the newest (lowest box). */
function dueGroups(state: ReviewState, idx: CourseIndexes, today: DateKey): ItemGroup[] {
  return itemGroups(state, idx)
    .filter((g) => groupIsDue(g, today))
    .sort((a, b) => {
      if (!!a.missedOn !== !!b.missedOn) return a.missedOn ? -1 : 1;
      if (a.missedOn && b.missedOn && a.missedOn !== b.missedOn) return a.missedOn > b.missedOn ? -1 : 1;
      return (a.due < b.due ? -1 : a.due > b.due ? 1 : 0) || a.box - b.box;
    });
}

/**
 * The phrase that stands for an item: the id that was missed, when the item is due because of a
 * miss; else the id whose lesson is the latest among completed lessons, else the latest lesson
 * among the ids the learner has a card for.
 */
function representative(g: ItemGroup, state: ReviewState, idx: CourseIndexes, order: Map<string, number>, byKey: Map<string, Phrase[]>): Phrase | undefined {
  const pos = (p: Phrase) => order.get(idx.lessonByPhrase.get(p.id)?.id ?? '') ?? -1;
  const latest = (list: Phrase[]) => list.reduce<Phrase | undefined>((best, p) => (!best || pos(p) >= pos(best) ? p : best), undefined);
  const lessons = state.lessons && typeof state.lessons === 'object' ? state.lessons : {};
  const done = (byKey.get(g.key) ?? []).filter((p) => {
    const l = idx.lessonByPhrase.get(p.id);
    return !!l && !!lessons[l.id];
  });
  const carded = g.cards.map((c) => idx.phraseById.get(c.id)).filter((p): p is Phrase => !!p);
  if (g.missedOn) {
    const missed = g.cards
      .filter((c) => c.lastResult === 'incorrect' && c.lastReviewed === g.missedOn)
      .map((c) => idx.phraseById.get(c.id))
      .filter((p): p is Phrase => !!p);
    if (missed.length) return latest(missed);
  }
  return latest(done) ?? latest(carded);
}

const byKeyCache = new WeakMap<CourseIndexes, Map<string, Phrase[]>>();
function phrasesByKey(idx: CourseIndexes): Map<string, Phrase[]> {
  const cached = byKeyCache.get(idx);
  if (cached) return cached;
  const m = new Map<string, Phrase[]>();
  byKeyCache.set(idx, m);
  for (const p of idx.allPhrases) {
    const k = sameItemKey(p);
    const list = m.get(k);
    if (list) list.push(p);
    else m.set(k, [p]);
  }
  return m;
}

/** Items due today, one phrase per item: recently missed first, then most overdue. */
export function duePhrases(state: ReviewState, idx: CourseIndexes, today: DateKey): Phrase[] {
  const groups = dueGroups(state, idx, today);
  if (!groups.length) return [];
  const order = new Map(idx.lessons.map((l, i) => [l.id, i]));
  const byKey = phrasesByKey(idx);
  return groups.map((g) => representative(g, state, idx, order, byKey)).filter((p): p is Phrase => !!p);
}

/** How many items are due today (an item taught under three ids counts once). */
export function dueCount(state: ReviewState, idx: CourseIndexes, today: DateKey): number {
  return itemGroups(state, idx).filter((g) => groupIsDue(g, today)).length;
}

/** sameItemKey of every item the learner has answered right at least once. */
export function knownKeys(state: Pick<ProgressState, 'cards'>, idx: CourseIndexes): Set<string> {
  const out = new Set<string>();
  const cards = state.cards && typeof state.cards === 'object' ? Object.values(state.cards) : [];
  for (const c of cards) {
    if (!c || typeof c !== 'object' || !(c.correct > 0)) continue;
    const p = idx.phraseById.get(c.id);
    if (p) out.add(sameItemKey(p));
  }
  return out;
}

/**
 * Items the learner has met, least recently reviewed first, one phrase per item, taken from
 * `among` (the id used is the one in `among`). For "old friends" and for topping up a review.
 */
export function leastRecentlyReviewed(state: ReviewState, idx: CourseIndexes, among: Phrase[]): Phrase[] {
  const groups = new Map(itemGroups(state, idx).map((g) => [g.key, g]));
  const seen = new Set<string>();
  const out: { p: Phrase; last: string; i: number }[] = [];
  among.forEach((p, i) => {
    const k = sameItemKey(p);
    if (seen.has(k)) return;
    seen.add(k);
    const g = groups.get(k);
    out.push({ p, last: g?.lastReviewed ?? '', i });
  });
  return out.sort((a, b) => (a.last < b.last ? -1 : a.last > b.last ? 1 : a.i - b.i)).map((x) => x.p);
}

// ---------- What Learn offers first ----------

/** A unit made only of word lessons (it ends with a unit review). */
export const isWordUnit = (u: Unit) => u.lessons.length > 0 && u.lessons.every((l) => l.kind === 'words');

/**
 * The unit review to offer before the next lesson: the word unit just finished (the unit of the
 * lesson before the next one), when its review has never been finished. Old saves are not asked
 * to go back through every unit: only the unit at the learner's place in the course is offered.
 */
export function pendingUnitReview(state: Pick<ProgressState, 'lessons' | 'unitReviews'>, course: Course, idx: CourseIndexes): Unit | null {
  const lessons = state.lessons ?? {};
  const nextAt = idx.lessons.findIndex((l) => !lessons[l.id]);
  const before = nextAt < 0 ? idx.lessons[idx.lessons.length - 1] : idx.lessons[nextAt - 1];
  if (!before) return null;
  const unit = idx.unitByLesson.get(before.id);
  if (!unit || !isWordUnit(unit) || !course.units.includes(unit)) return null;
  if (!unit.lessons.every((l) => lessons[l.id])) return null;
  return state.unitReviews?.[unit.id] ? null : unit;
}

export type HeroAction =
  | { kind: 'review'; due: number; count: number }
  | { kind: 'unitReview'; unit: Unit }
  | { kind: 'lesson'; lesson: Lesson; part: number; of?: number }
  | { kind: 'done'; due: number };

/** The lesson to do next (the first not finished), with the part to carry on from. */
export function nextSitting(state: Pick<ProgressState, 'lessons' | 'lessonParts'>, idx: CourseIndexes): { lesson: Lesson; part: number; of?: number } | null {
  const lessons = state.lessons ?? {};
  const lesson = idx.lessons.find((l) => !lessons[l.id]);
  if (!lesson) return null;
  const lp = state.lessonParts?.[lesson.id];
  const ok = !!lp && lp.of > 1 && lp.done >= 1 && lp.done < lp.of;
  return ok ? { lesson, part: lp.done + 1, of: lp.of } : { lesson, part: 1 };
}

/**
 * The main button on Learn. Review comes first once REVIEW_FIRST_AT items are due (never a lock:
 * the page always offers the next lesson beside it), then a unit review just earned, then the
 * next lesson or the next part of it.
 */
export function heroAction(state: ProgressState, course: Course, idx: CourseIndexes, today: DateKey): HeroAction {
  const due = dueCount(state, idx, today);
  if (due >= REVIEW_FIRST_AT) return { kind: 'review', due, count: Math.min(due, REVIEW_MAX_ITEMS) };
  const unit = pendingUnitReview(state, course, idx);
  if (unit) return { kind: 'unitReview', unit };
  const next = nextSitting(state, idx);
  if (next) return { kind: 'lesson', ...next };
  return { kind: 'done', due };
}
