// Only offer what has been taught: role-plays, speaking questions, read-aloud passages, the daily
// challenge and unit tests open up as the learner moves through the course. Pure functions.
import type { CourseIndexes } from '../content/loader';
import type { ConversationScenario, Course, Lesson, Unit } from '../types';
import { diffDays, type DateKey } from './dates';
import type { ProgressState } from './progress';
import { currentLevel } from './testing';

/** The lesson whose role-play is this conversation, if any. */
export function unlockingLesson(c: ConversationScenario, idx: CourseIndexes): Lesson | undefined {
  return idx.lessons.find((l) => l.roleplayId === c.id);
}

/** A role-play is open after the lesson that practises it, or once the learner reaches its level. */
export function conversationUnlocked(c: ConversationScenario, state: ProgressState, idx: CourseIndexes, course: Course): boolean {
  if (idx.lessons.some((l) => l.roleplayId === c.id && state.lessons[l.id])) return true;
  return currentLevel(state, course) >= c.level;
}

/** Why a role-play is still closed: the lesson that opens it, or what is left of its level. */
export function conversationHint(c: ConversationScenario, state: ProgressState, idx: CourseIndexes, course: Course): string {
  const lesson = unlockingLesson(c, idx);
  if (lesson) return `Unlocks after the lesson “${lesson.title}”`;
  const todo = course.units
    .filter((u) => u.level <= c.level)
    .flatMap((u) => u.lessons)
    .filter((l) => !state.lessons[l.id]);
  if (!todo.length) return `Unlocks at Level ${c.level}`;
  return `Unlocks at Level ${c.level}. Your next lesson: “${todo[0].title}”`;
}

const lessonsOfLevel = (course: Course, level: number) => course.units.filter((u) => u.level === level).flatMap((u) => u.lessons);

/**
 * Speaking questions and read-aloud passages: open at or below the learner's level, or one level
 * up once at least half of that level's lessons are done.
 */
export function levelUnlocked(level: number, state: ProgressState, course: Course): boolean {
  const cur = currentLevel(state, course);
  if (level <= cur) return true;
  if (level !== cur + 1) return false;
  const ls = lessonsOfLevel(course, level);
  return ls.length > 0 && ls.filter((l) => state.lessons[l.id]).length >= ls.length / 2;
}

/** The next lessons (in course order) that move the learner towards unlocking a level. */
export function lessonsToUnlock(level: number, state: ProgressState, course: Course, max = 2): Lesson[] {
  const cur = currentLevel(state, course);
  const below = course.units.filter((u) => u.level > cur && u.level < level).flatMap((u) => u.lessons);
  const atLevel = lessonsOfLevel(course, level);
  const needAtLevel = Math.max(0, Math.ceil(atLevel.length / 2) - atLevel.filter((l) => state.lessons[l.id]).length);
  const todo = [...below.filter((l) => !state.lessons[l.id]), ...atLevel.filter((l) => !state.lessons[l.id]).slice(0, needAtLevel)];
  return todo.slice(0, max);
}

/** "Unlocks after “A”" / "Unlocks after “A” and “B”" / "… and N more". */
export function unlockHint(level: number, state: ProgressState, course: Course): string {
  const all = lessonsToUnlock(level, state, course, 99);
  if (!all.length) return 'Unlocks as you go through the course.';
  const names = all.slice(0, 2).map((l) => `“${l.title}”`);
  const more = all.length - names.length;
  return `Unlocks after the lesson${all.length > 1 ? 's' : ''} ${names.join(' and ')}${more > 0 ? ` and ${more} more` : ''}.`;
}

/**
 * A unit's test is offered once a lesson of the unit is done, or after a placement test for the
 * units up to the level the learner placed at. (It only starts once enough has been taught: see
 * unitTestItems in testing.ts.)
 */
export function unitTestOffered(unit: Unit, state: ProgressState): boolean {
  if (unit.lessons.some((l) => state.lessons[l.id])) return true;
  return !!state.placement && unit.level <= state.placement.level;
}

export interface DailyTheme {
  id: string;
  title: string;
  phraseIds: string[];
}

/** Phrases the learner has met (they have a review card), newest last. */
export function introducedIds(state: ProgressState, idx: CourseIndexes): string[] {
  return Object.values(state.cards)
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => idx.phraseById.has(c.id))
    .sort((a, b) => (a.c.introducedOn < b.c.introducedOn ? -1 : a.c.introducedOn > b.c.introducedOn ? 1 : a.i - b.i))
    .map(({ c }) => c.id);
}

/**
 * Today's Daily Speaking Challenge: a course theme whose phrases have all been taught, picked by
 * date; otherwise "Your newest words" (the five most recently met). Null when the learner has
 * met fewer than three phrases, so the challenge is not offered yet.
 */
export function dailyChallengeTheme(course: Course, state: ProgressState, idx: CourseIndexes, today: DateKey): DailyTheme | null {
  const met = introducedIds(state, idx);
  if (met.length < 3) return null;
  const metSet = new Set(met);
  const ready = course.speaking.dailyThemes.filter((t) => t.phraseIds.length > 0 && t.phraseIds.every((id) => metSet.has(id)));
  if (ready.length) return ready[Math.abs(diffDays('2024-01-01', today)) % ready.length];
  return { id: 'newest', title: 'Your newest words', phraseIds: met.slice(-5) };
}
