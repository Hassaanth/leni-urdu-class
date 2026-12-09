// Tests: placement ("where am I?") and unit checkpoints. Questions are objective (auto-checked),
// with no pictures, hints or second chances, so the score reflects what the learner knows.
// Every choice question has exactly one right answer: no wrong option shares a meaning, a
// spelling or the item itself with the answer or with the other wrong option.
import type { CourseIndexes } from '../content/loader';
import type { Course, Lesson, Phrase, Unit } from '../types';
import { acceptedRoman, displayForm, optionsClash, rng, sample, shuffle, type Exercise, type Gender } from './exercises';
import type { DateKey } from './dates';
import { recordAnswer, recordSlip, type ProgressState, type Skill } from './progress';
import { fillSlots, normalizeUrdu, romanKey, romanKeys, romanWords } from './text';

export const PASS_MARK = 0.8;

/** A placement stage (one level) is passed at 9 of 10 or better, so luck cannot place anyone. */
export const PLACEMENT_PASS = 0.9;
/** Questions per placement stage. */
export const PLACEMENT_QUESTIONS = 10;
/** A unit test needs at least this many taught items, or it waits for another lesson. */
export const UNIT_TEST_MIN_ITEMS = 6;

export interface TestResult {
  date: DateKey;
  score: number; // 0–1, first-try correct
  right: number;
  total: number;
  passed: boolean;
  skills: Partial<Record<Skill, { right: number; total: number }>>;
  missed: string[];
}

export interface PlacementResult {
  date: DateKey;
  /** Highest course level passed (0 = start from the beginning). */
  level: number;
}

/** Two phrases are the same item when their Urdu and Roman words are the same (v-shukriya, w-shukriya). */
export function sameItemKey(p: Phrase): string {
  return normalizeUrdu(p.urdu) + '|' + romanWords(p.roman).join(' ').toLowerCase();
}

/** The meaning parts of an English gloss: 'a / b (note)' -> ['a', 'b']. */
export function meaningParts(en: string): string[] {
  return en
    .split('/')
    .map((x) => x.replace(/\([^)]*\)/g, '').trim().toLowerCase())
    .filter(Boolean);
}

/** Can a and b stand side by side as options of one question (exactly one of them right)? */
export function testOptionsClash(a: Phrase, b: Phrase): boolean {
  const ka = keysOf(a);
  const kb = keysOf(b);
  if (ka.item === kb.item) return true;
  if (kb.meanings.some((m) => ka.meanings.includes(m))) return true;
  if (ka.roman.length > 0 && ka.roman === kb.roman) return true;
  return optionsClash(a, b);
}

/** The keys testOptionsClash compares, worked out once per phrase. */
const keyCache = new WeakMap<Phrase, { item: string; meanings: string[]; roman: string }>();
function keysOf(p: Phrase) {
  let k = keyCache.get(p);
  if (!k) {
    k = { item: sameItemKey(p), meanings: meaningParts(p.en), roman: romanKeys(p.roman).join(' ') };
    keyCache.set(p, k);
  }
  return k;
}

/** Items a unit can be tested on: its words/phrases plus any sentences it builds. */
export function unitItems(u: Unit): Phrase[] {
  return u.lessons.flatMap((l) => [...l.phrases, ...(l.builds ?? [])]).filter((p) => !p.slot);
}

/** The lessons a unit test covers: the unit's finished lessons (tested out or taken). */
export function unitTestLessons(u: Unit, s: ProgressState): Lesson[] {
  return u.lessons.filter((l) => !!s.lessons[l.id]);
}

/**
 * What a unit test may ask about: only what has been taught. Items of the unit's finished lessons;
 * for a lesson taken normally (not tested out by placement), only the items the learner has met
 * (they have a review card, under their own id or under the id of the same item elsewhere).
 */
export function unitTestItems(u: Unit, s: ProgressState, idx?: CourseIndexes): Phrase[] {
  const metKeys = new Set<string>();
  if (idx) for (const id of Object.keys(s.cards)) {
    const p = idx.phraseById.get(id);
    if (p) metKeys.add(sameItemKey(p));
  }
  const met = (p: Phrase) => !!s.cards[p.id] || metKeys.has(sameItemKey(p));
  return unitTestLessons(u, s)
    .flatMap((l) => {
      const items = [...l.phrases, ...(l.builds ?? [])].filter((p) => !p.slot);
      return s.lessons[l.id]?.testedOut ? items : items.filter(met);
    })
    .filter((p, i, all) => all.findIndex((x) => x.id === p.id) === i);
}

const sentenceCache = new WeakMap<Phrase, boolean>();
const isSentence = (p: Phrase) => {
  let v = sentenceCache.get(p);
  if (v === undefined) sentenceCache.set(p, (v = romanWords(p.roman).length >= 3));
  return v;
};

/** The elements of arr in random order, drawn one at a time (stops costing once enough are found). */
function* shuffled<T>(arr: readonly T[], rand: () => number): Generator<T> {
  const a = [...arr];
  for (let i = a.length - 1; i >= 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
    yield a[i];
  }
}

/** The extra pool split into words and sentences, worked out once per pool. */
const extraCache = new WeakMap<Phrase[], { all: Phrase[]; words: Phrase[]; sentences: Phrase[] }>();
function splitExtra(extra: Phrase[] | undefined) {
  if (!extra) return { all: [], words: [], sentences: [] };
  let v = extraCache.get(extra);
  if (!v) {
    const all = extra.filter((p) => !p.slot);
    v = { all, words: all.filter((p) => !isSentence(p)), sentences: all.filter(isSentence) };
    extraCache.set(extra, v);
  }
  return v;
}

/** One phrase per item, first one kept (v-shukriya and w-shukriya are asked about once). */
function uniqueItems(items: Phrase[]): Phrase[] {
  const seen = new Set<string>();
  return items.filter((p) => {
    const k = keysOf(p).item;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Two wrong options for p that clash with neither p nor each other, from the first pool that has them. */
function cleanOthers(p: Phrase, pools: Phrase[][], rand: () => number): Phrase[] {
  for (const pool of pools) {
    const out: Phrase[] = [];
    for (const x of shuffled(pool, rand)) {
      if (x.slot) continue;
      if ([p, ...out].some((c) => testOptionsClash(c, x))) continue;
      out.push(x);
      if (out.length === 2) return out;
    }
  }
  return [];
}

/**
 * n auto-checked questions about the given items, mixing listening, meaning, choosing and building.
 * `extra` (optional): more items to draw wrong options from when the test's own items run out
 * (the whole course, say).
 */
export function buildTestExercises(
  items: Phrase[],
  opts: { n: number; seed: number; gender: Gender; name: string; allowTyping?: boolean; prefix: string; extra?: Phrase[] },
): Exercise[] {
  const rand = rng(opts.seed);
  const { gender, name } = opts;
  const unique = uniqueItems(items);
  // Same item twice in one test only if there is no other way to reach n questions.
  const base = unique.length >= Math.min(opts.n, items.length) ? unique : items;
  const chosen = sample(base, Math.min(opts.n, items.length), rand);
  const words = items.filter((p) => !isSentence(p));
  const sentences = items.filter(isSentence);
  const ex = splitExtra(opts.extra);
  const extra = ex.all;
  return chosen.map((p, i) => {
    const id = `${opts.prefix}:${i}:${p.id}`;
    const preferred = isSentence(p) && sentences.length >= 3 ? sentences : words.length >= 3 ? words : items;
    const fallbackExtra = isSentence(p) ? ex.sentences : ex.words;
    const others = cleanOthers(p, [preferred, items, fallbackExtra, extra], rand);
    const opts3 = shuffle([p, ...others], rand);
    const f = displayForm(p, gender, name);
    // Choice questions need two clean wrong options; without them the item is asked by building it.
    const canChoose = others.length === 2;
    const kinds = isSentence(p) ? ['build', 'hear', 'meaning'] : opts.allowTyping ? ['hear', 'meaning', 'urdu', 'type'] : ['hear', 'meaning', 'urdu'];
    let kind = kinds[i % kinds.length];
    if (!canChoose && kind !== 'type' && kind !== 'build') kind = opts.allowTyping ? 'type' : 'build';
    switch (kind) {
      case 'hear':
        return {
          kind: 'listen', id, phrase: p, options: opts3.map((o) => fillSlots(o.en, name)), answer: opts3.indexOf(p), phraseIds: [p.id],
          optionRoman: opts3.map((o) => displayForm(o, gender, name).roman), optionUrdu: opts3.map((o) => displayForm(o, gender, name).urdu),
        };
      case 'meaning':
        return {
          kind: 'mcq', id, prompt: 'What does this mean?', promptSub: f.roman, promptPhrase: p, phrase: p,
          options: opts3.map((o) => ({ label: fillSlots(o.en, name), roman: displayForm(o, gender, name).roman, en: fillSlots(o.en, name) })),
          answer: opts3.indexOf(p), phraseIds: [p.id], optionsAreRoman: false,
        };
      case 'urdu':
        return {
          kind: 'mcq', id, prompt: `How do you say "${fillSlots(p.en, name)}"?`, phrase: p,
          options: opts3.map((o) => ({ label: displayForm(o, gender, name).roman, urdu: displayForm(o, gender, name).urdu, roman: displayForm(o, gender, name).roman, en: fillSlots(o.en, name) })),
          answer: opts3.indexOf(p), phraseIds: [p.id], optionsAreRoman: true,
        };
      case 'type':
        return { kind: 'translate', id, phrase: p, accepted: acceptedRoman(p), phraseIds: [p.id] };
      default: {
        const answer = romanWords(f.roman);
        // Extra tiles: never a word of the answer in another case or spelling, never two alike.
        const taken = new Set(answer.map((w) => romanKey(w)));
        const pool: string[] = [];
        // The test's own words first; the wider pool only when they run out.
        tiles: for (const source of [items, extra])
          for (const x of shuffled(source, rand))
            for (const w of romanWords(displayForm(x, gender, name).roman)) {
              if (w.includes('{') || /\d/.test(w)) continue;
              const k = romanKey(w);
              if (!k || taken.has(k)) continue;
              taken.add(k);
              pool.push(w.toLowerCase());
              if (pool.length === 2) break tiles;
            }
        return { kind: 'order', id, en: fillSlots(p.en, name), roman: f.roman, urdu: f.urdu, answer, tokens: shuffle([...answer, ...pool], rand), phraseIds: [p.id] };
      }
    }
  });
}

/** Placement stages = course levels (the last level is never needed to place someone). */
export function placementStages(course: Course): { level: number; title: string; items: Phrase[] }[] {
  return course.levels
    .slice(0, -1)
    .map((lvl) => ({ level: lvl.id, title: lvl.title, items: course.units.filter((u) => u.level === lvl.id).flatMap(unitItems) }))
    .filter((s) => s.items.length >= 3);
}

/**
 * An answer inside a placement or unit test (contract 7): tests do not teach or schedule. Only
 * review cards that already exist are graded; no card is created and the skill stats are left
 * alone. Day counts and XP are recorded as for any answer.
 */
export function recordTestAnswer(
  s: ProgressState,
  opts: { phraseIds: string[]; correct: boolean; firstTry: boolean; review?: boolean },
  today: DateKey,
): ProgressState {
  return recordAnswer(s, { phraseIds: opts.phraseIds.filter((id) => !!s.cards[id]), correct: opts.correct, firstTry: opts.firstTry, review: opts.review }, today);
}

/** A wrong pair inside a test: counts only against cards that already exist. */
export function recordTestSlip(s: ProgressState, phraseIds: string[], today: DateKey): ProgressState {
  return recordSlip(s, phraseIds.filter((id) => !!s.cards[id]), today);
}

export function resultFrom(summary: { graded: number; firstTryCorrect: number; missedPhraseIds: string[]; skills: TestResult['skills'] }, date: DateKey): TestResult {
  const score = summary.graded ? summary.firstTryCorrect / summary.graded : 0;
  return { date, score, right: summary.firstTryCorrect, total: summary.graded, passed: score >= PASS_MARK, skills: summary.skills, missed: summary.missedPhraseIds };
}

export function recordTest(s: ProgressState, id: string, r: TestResult): ProgressState {
  const prev = s.tests[id];
  // Keep the latest attempt, but remember the best score.
  return { ...s, tests: { ...s.tests, [id]: { ...r, best: Math.max(r.score, prev?.best ?? 0) } } };
}

/** Mark every lesson up to and including a level as done ("tested out"). */
export function testOut(s: ProgressState, idx: CourseIndexes, course: Course, level: number, today: DateKey): ProgressState {
  const lessons = { ...s.lessons };
  for (const u of course.units.filter((x) => x.level <= level)) {
    for (const l of u.lessons) {
      if (!lessons[l.id]) lessons[l.id] = { completedOn: today, bestAccuracy: PASS_MARK, times: 0, testedOut: true };
    }
  }
  void idx;
  return { ...s, lessons, placement: { date: today, level } };
}

/**
 * Share of a level's lessons a learner needs, once they have started a later level, to keep
 * that level. Lessons get appended to earlier levels over time; see `currentLevel`.
 */
const MOVED_PAST_SHARE = 0.5;

/** The learner's current level: the highest level whose lessons are all done (or tested out). */
export function currentLevel(s: ProgressState, course: Course): number {
  let reached = 0;
  for (const lvl of course.levels) {
    const ls = course.units.filter((u) => u.level === lvl.id).flatMap((u) => u.lessons);
    if (!ls.length) break;
    const done = ls.filter((l) => s.lessons[l.id]).length;
    // Lessons added to a level later must not send a learner who has moved past it back down.
    // Half, not more: one release added 9 lessons each to levels 1 and 2, so a learner who had
    // finished every old lesson there now has only 61% (level 1) or 68% (level 2) of them done.
    const later = course.units.filter((u) => u.level > lvl.id).some((u) => u.lessons.some((l) => s.lessons[l.id]));
    if (done === ls.length || (later && done / ls.length >= MOVED_PAST_SHARE)) reached = lvl.id;
    else break;
  }
  return Math.max(reached, s.placement?.level ?? 0);
}

export const SKILL_INFO: Record<Skill, { label: string; practise: string; to: string }> = {
  listening: { label: 'Understanding spoken Urdu', practise: 'Listening drill', to: '/practice/listening' },
  reading: { label: 'Knowing what words mean', practise: 'Flashcards', to: '/practice/flashcards' },
  writing: { label: 'Building & writing Urdu', practise: 'Sentence builder', to: '/practice/order' },
  speaking: { label: 'Saying it from memory', practise: 'Speak from memory', to: '/speak/game/memory' },
};
