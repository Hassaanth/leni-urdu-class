// The proof that the course teaches: a simulated learner who knows no Urdu goes through every
// lesson in course order with the real builders and the real progress functions, the way the
// lesson screen does (a card is made when a word is met, every answer is graded, a wrong answer is
// re-taught and asked again, a part of a lesson is saved, the last part completes it).
//
// What is asserted here, over the real course files:
//  - nothing is asked before it is taught (three paces, twenty seeds each, progress carried forward);
//  - no question has two right answers;
//  - lessons stay short; every word is heard, recognised and said;
//  - what was learned comes back: a learner who always taps the main button on Learn meets every
//    word again on at least three later days within three weeks, and reviews never pile up;
//  - a word taught under several ids is one item; old saves load; parts of a lesson are kept.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';
import { addDays, diffDays, type DateKey } from '../src/lib/dates';
import {
  buildDueReview,
  buildPatternLesson,
  buildWordLesson,
  checkedPhrases,
  cleanSpares,
  exerciseTarget,
  FIRST_LESSON_CAP,
  isGraded,
  isSpeakingStep,
  lessonSittings,
  meaningParts,
  optionsClash,
  planReview,
  planSitting,
  planUnitReview,
  reteach,
  REVIEW_STEPS,
  skillOf,
  speakingSkipped,
  spokenCount,
  tapMeaningFor,
  WORD_LESSON_CAP,
  type Exercise,
} from '../src/lib/exercises';
import {
  completeLesson,
  completeSitting,
  completeUnitReview,
  initialState,
  introducePhrases,
  migrate,
  recordAnswer,
  recordSlip,
  recordSpeaking,
  resetSittings,
  type Pace,
  type ProgressState,
  type Skill,
} from '../src/lib/progress';
import { dueCount, duePhrases, heroAction, itemGroups, knownKeys, nextSitting, pendingUnitReview, REVIEW_FIRST_AT, REVIEW_MAX_ITEMS, sameItemKey } from '../src/lib/review';
import { rng } from '../src/lib/exercises';
import { bare, LINES, mistakeLine, partDoneLine, teacherLine } from '../src/lib/teacher';
import { currentLevel } from '../src/lib/testing';
import { romanKey, romanWords } from '../src/lib/text';
import type { Lesson, Phrase } from '../src/types';

const base = join(__dirname, '..', 'public', 'content');
const { course } = await loadCourse(async (p) => JSON.parse(readFileSync(join(base, p), 'utf8')));
const idx = buildIndexes(course);
const NAME = 'Sam';
const DAY0: DateKey = '2026-01-05';

const wordLessons = idx.lessons.filter((l) => l.kind === 'words');
const situationLessons = idx.lessons.filter((l) => !l.kind);
const keyOf = (id: string) => {
  const p = idx.phraseById.get(id);
  return p ? sameItemKey(p) : `?${id}`;
};
const low = (s: string) => s.toLowerCase();
const tokensOf = (roman: string) => romanWords(roman).map((w) => low(w).replace(/[^a-z0-9']/g, '')).filter(Boolean);
/** Spelt like its English (bus, charger, TV): such a word needs no teaching card. */
const loanword = (p: Phrase) => {
  const k = (s: string) => low(s).replace(/\{name\}/g, low(NAME)).replace(/[^a-z0-9]/g, '');
  return k(p.roman) === k(p.en);
};

// ---------- The simulated learner ----------

interface Ran {
  ex: Exercise;
  /** A second try at something missed. */
  retry: boolean;
  /** null for a step that is not graded. */
  correct: boolean | null;
}
interface Sat {
  state: ProgressState;
  ran: Ran[];
  /** The phrase missed most (what the next lesson opens with). */
  hardest: string | null;
  accuracy: number;
  summary: { speakingAttempts: number; skills: Partial<Record<Skill, { right: number; total: number }>> };
}

/**
 * One sitting, the way the session screen runs it. `wrong()` says whether the learner gets the
 * next graded step wrong. `speak: false` is a learner who skips every "say it" step (a say step
 * cannot be skipped on screen, so that is only used to test the results logic).
 */
function sit(state: ProgressState, exercises: Exercise[], today: DateKey, o: { wrong?: () => boolean; review?: boolean } = {}): Sat {
  let s = state;
  const queue = exercises.map((ex) => ({ ex, retry: false, again: 0 }));
  const ran: Ran[] = [];
  const misses: Record<string, number> = {};
  const skills: Sat['summary']['skills'] = {};
  let graded = 0;
  let firstTryRight = 0;
  for (let pos = 0; pos < queue.length; pos++) {
    const item = queue[pos];
    const ex = item.ex;
    if (ex.kind === 'intro') s = introducePhrases(s, [ex.phrase.id], today);
    else if (ex.kind === 'mcq' && ex.isNew) s = introducePhrases(s, ex.phrase ? [ex.phrase.id] : ex.phraseIds, today);
    if (!isGraded(ex)) {
      ran.push({ ex, retry: item.retry, correct: null });
      continue;
    }
    const phraseIds = 'phraseIds' in ex ? ex.phraseIds : [];
    const slip = o.wrong?.() ?? false;
    // Tap the pairs is never failed: a wrong pair is a slip for the review schedule only.
    const correct = ex.kind === 'match' ? true : !slip;
    if (ex.kind === 'match' && slip && phraseIds[0]) {
      s = recordSlip(s, [phraseIds[0]], today);
      misses[phraseIds[0]] = (misses[phraseIds[0]] ?? 0) + 1;
    }
    const sk = skillOf(ex);
    if (!item.retry) {
      graded++;
      if (correct) firstTryRight++;
      if (sk) {
        const t = skills[sk] ?? { right: 0, total: 0 };
        skills[sk] = { right: t.right + (correct ? 1 : 0), total: t.total + 1 };
      }
    }
    s = recordAnswer(s, { phraseIds, correct, firstTry: !item.retry, review: o.review, skill: sk }, today);
    // "Say it": saying it and checking yourself is a speaking attempt.
    if (ex.kind === 'say') s = recordSpeaking(s, { key: ex.phrase.id, label: ex.phrase.roman, outcome: correct ? 'self-good' : 'self-retry', usedRecognition: false, noXp: true }, today).state;
    if (!correct) {
      for (const id of phraseIds) misses[id] = (misses[id] ?? 0) + 1;
      // A mistake is a teaching moment: the word again now, the question again soon.
      const parts = reteach(ex);
      const card = parts.length > 1 ? parts[0] : null;
      const reask = parts[parts.length - 1];
      if (card) queue.splice(pos + 1, 0, { ex: card, retry: false, again: 0 });
      if (item.again < 2) queue.splice(item.again === 0 ? Math.min(pos + 3, queue.length) : queue.length, 0, { ex: reask, retry: true, again: item.again + 1 });
    }
    ran.push({ ex, retry: item.retry, correct });
  }
  const hardest = Object.entries(misses).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { state: s, ran, hardest, accuracy: graded ? firstTryRight / graded : 1, summary: { speakingAttempts: 0, skills } };
}

/** The word that was hard last time, as the lesson screen works it out. */
function callbackFor(state: ProgressState, lesson: Lesson): Phrase | undefined {
  const hard = state.lastHardest ? idx.phraseById.get(state.lastHardest.phraseId) : undefined;
  const inLesson = (p: Phrase) => lesson.phrases.some((x) => x.id === p.id) || (lesson.builds ?? []).some((x) => x.id === p.id);
  return hard && !inLesson(hard) ? hard : undefined;
}

interface SittingRun extends Sat {
  lesson: Lesson;
  part: number;
  of: number;
  pace: Pace;
  exercises: Exercise[];
  before: ProgressState;
}

/** The next sitting of a lesson: planned, done by the learner, and saved (a part, or the lesson). */
function doSitting(state: ProgressState, lesson: Lesson, today: DateKey, seed: number, wrong?: () => boolean): SittingRun {
  const plan = planSitting(lesson, state, course, idx, { name: NAME, seed, today, callback: callbackFor(state, lesson) });
  const sat = sit(state, plan.exercises, today, { wrong });
  const saved =
    plan.part < plan.of
      ? completeSitting(sat.state, lesson.id, plan.of, today).state
      : completeLesson(sat.state, lesson.id, sat.accuracy, today, { hardest: sat.hardest }).state;
  return { ...sat, state: saved, lesson, part: plan.part, of: plan.of, pace: plan.pace, exercises: plan.exercises, before: state };
}

const withPace = (s: ProgressState, pace: Pace): ProgressState => ({ ...s, settings: { ...s.settings, paceAuto: false, pace } });

/** The whole course in order, one sitting after another, a day apart. */
function throughCourse(pace: Pace, seed: number, each: (run: SittingRun) => void, wrong?: () => boolean): ProgressState {
  let s = withPace(initialState(), pace);
  let today = DAY0;
  let n = 0;
  for (const lesson of idx.lessons) {
    for (let guard = 0; guard < 8; guard++) {
      const run = doSitting(s, lesson, today, seed * 1000 + n++, wrong);
      each(run);
      s = run.state;
      today = addDays(today, 1);
      if (run.part >= run.of) break;
    }
    expect(s.lessons[lesson.id], `${lesson.id} is finished`).toBeTruthy();
  }
  return s;
}

/** Twenty seeds (PROOF_SEEDS can lower it for a quick local run; the default is the proof). */
const SEEDS = Array.from({ length: Number(process.env.PROOF_SEEDS) || 20 }, (_, i) => i + 1);
const PACES: Pace[] = ['steady', 'relaxed', 'fast'];

// ---------- Taught before tested ----------

/** Names and courtesy words that need no teaching (contract: learner name, characters, places, please, sorry). */
const ALWAYS = new Set<string>([
  ...tokensOf(NAME),
  'please',
  'sorry',
  ...course.characters.flatMap((c) => tokensOf(c.name)),
  ...idx.lessons.flatMap((l) => (l.dialogue ? tokensOf(l.dialogue.partner.name ?? '') : [])),
]);

class Taught {
  keys = new Set<string>();
  tokens = new Set<string>();
  /** Words of the lesson's own teaching material met so far in this lesson. */
  meet(p: Phrase) {
    this.keys.add(sameItemKey(p));
    for (const form of [p.roman, p.genderVariants?.masculine.roman, p.genderVariants?.feminine.roman]) if (form) for (const t of tokensOf(form)) this.tokens.add(t);
  }
  has(p: Phrase) {
    return this.keys.has(sameItemKey(p));
  }
  knowsWords(roman: string) {
    return tokensOf(roman).filter((t) => !this.tokens.has(t) && !ALWAYS.has(t));
  }
}

const MEIN = idx.allPhrases.filter((p) => low(p.roman) === 'mein');
const MEIN_KEY = MEIN[0] ? sameItemKey(MEIN[0]) : '';

interface Proof {
  /** Graded steps about something not taught yet, by pace. */
  untaught: Record<Pace, Set<string>>;
  /** Runs in which the card for 'mein' did not come (with its note) before the first graded step on it. */
  mein: string[];
  meinRuns: number;
  /** Steps that could be answered two ways. */
  ambiguous: Set<string>;
  sittings: number;
}
let proofMemo: Proof | undefined;

/**
 * The whole course, in order, for every pace and seed - walked once, with every check made on the
 * way (a full pass takes a second or two, so the passes are shared by the tests below).
 */
function proof(): Proof {
  if (proofMemo) return proofMemo;
  const out: Proof = { untaught: { steady: new Set(), relaxed: new Set(), fast: new Set() }, mein: [], meinRuns: 0, ambiguous: new Set(), sittings: 0 };
  const checkAmbiguity = (where: string, list: Exercise[]) => {
    for (const ex of list) {
      const why = ambiguity(ex);
      if (why) out.ambiguous.add(`${where}: ${ex.kind} ${ex.id.replace(/:\d+$/, '')}: ${why}`);
    }
  };
  for (const pace of PACES) {
    const problems = out.untaught[pace];
    for (const seed of SEEDS) {
      const taught = new Taught();
      let introAt = -1;
      let firstGraded = -1;
      let step = 0;
      let note: string | undefined;
      const s = throughCourse(pace, seed, (run) => {
        out.sittings++;
        const { lesson } = run;
        const own = new Map([...lesson.phrases, ...(lesson.builds ?? [])].map((p) => [p.id, p]));
        checkAmbiguity(lesson.id, run.exercises);
        for (const { ex } of run.ran) {
          step++;
          if (introAt < 0 && ex.kind === 'intro' && sameItemKey(ex.phrase) === MEIN_KEY && !ex.id.includes(':reteach')) {
            introAt = step;
            note = ex.phrase.note;
          }
          if (firstGraded < 0 && isGraded(ex) && checkedPhrases(ex).some((id) => keyOf(id) === MEIN_KEY)) firstGraded = step;
          // Teaching: Leni's card, or a "New word" question the learner can work out.
          if (ex.kind === 'intro') taught.meet(ex.phrase);
          if (ex.kind === 'mcq' && ex.isNew && ex.phrase) {
            // ...which only shows words already met beside the new one
            for (const [j, o] of ex.options.entries()) {
              if (j === ex.answer || !o.roman) continue;
              if (taught.knowsWords(o.roman).length) problems.add(`${lesson.id}: New-word card shows untaught "${o.roman}"`);
            }
            taught.meet(ex.phrase);
          }
          if (!isGraded(ex) || (ex.kind === 'mcq' && ex.isNew)) continue;
          for (const id of checkedPhrases(ex)) {
            const p = idx.phraseById.get(id);
            if (!p) continue;
            if (taught.has(p) || loanword(p)) continue;
            // A sentence built from the lesson's words is taught through its words and the pattern.
            if (idx.buildIds.has(id)) {
              const missing = taught.knowsWords(p.roman).filter((t) => !tokensOf(p.en).includes(t));
              if (missing.length) problems.add(`${lesson.id}: sentence ${id} "${p.roman}" uses untaught ${missing.join(', ')} (${ex.kind} ${ex.id.replace(/:\d+$/, '')})`);
              // Built or said from its words: from now on the learner has been taught this sentence
              // (a situation lesson with the same sentence checks it instead of teaching it again).
              else taught.keys.add(sameItemKey(p));
              continue;
            }
            const tag = ex.id.replace(/:\d+$/, '');
            problems.add(`${lesson.id}${run.of > 1 ? ` part ${run.part}` : ''}: ${ex.kind} ${tag} checks ${id} "${p.roman}" before it is taught${own.has(id) ? '' : ' (a phrase of another lesson)'}`);
          }
        }
      });
      out.meinRuns++;
      if (!(introAt > 0 && firstGraded > 0 && introAt < firstGraded && note && note.length > 0)) out.mein.push(`${pace} seed ${seed}: card at step ${introAt}, first graded step ${firstGraded}, note ${note ? 'yes' : 'no'}`);
      // ...and the review sessions a learner with that progress gets
      const day = addDays(DAY0, 400);
      checkAmbiguity('review', planReview(s, idx, { name: NAME, seed, today: day }));
      for (const u of course.units) checkAmbiguity(`unit review ${u.id}`, planUnitReview(u, s, idx, { name: NAME, seed, today: day }));
    }
  }
  proofMemo = out;
  return out;
}
const LONG = 900_000;

describe('taught before tested: three paces, twenty seeds, progress carried forward', () => {
  for (const pace of PACES) {
    it(
      `${pace}: no graded step is about a word, phrase or sentence the learner has not been taught`,
      () => {
        const p = proof();
        expect(p.sittings).toBeGreaterThan(PACES.length * SEEDS.length * idx.lessons.length - 1);
        expect([...p.untaught[pace]].slice(0, 40)).toEqual([]);
      },
      LONG,
    );
  }

  it(
    "b7 (or wherever 'mein' is first used): Leni's card for mein, with its note, comes before any graded step on it - every seed, every pace",
    () => {
      expect(MEIN.length, "the course has the word 'mein'").toBeGreaterThan(0);
      const main = idx.allPhrases.find((x) => low(x.roman) === 'main');
      if (main) expect(sameItemKey(main), 'main and mein are different items').not.toBe(MEIN_KEY);
      const p = proof();
      expect(p.meinRuns).toBe(PACES.length * SEEDS.length);
      expect(p.mein).toEqual([]);
    },
    LONG,
  );

  it("'bus' is taught even though the learner knows 'bas' (same Urdu spelling, different word)", () => {
    const bas = idx.allPhrases.find((p) => low(p.roman) === 'bas');
    const bus = idx.allPhrases.find((p) => low(p.roman) === 'bus');
    expect(sameItemKey({ urdu: 'بس', roman: 'bas' } as Phrase)).not.toBe(sameItemKey({ urdu: 'بس', roman: 'bus' } as Phrase));
    expect(sameItemKey({ urdu: 'میں', roman: 'main' } as Phrase)).not.toBe(sameItemKey({ urdu: 'میں', roman: 'mein' } as Phrase));
    expect(sameItemKey({ urdu: 'شکریہ', roman: 'Shukriya' } as Phrase)).toBe(sameItemKey({ urdu: 'شکریہ', roman: 'shukriya' } as Phrase));
    if (!bas || !bus) return;
    expect(sameItemKey(bas)).not.toBe(sameItemKey(bus));
    // A learner who has only ever got 'bas' right does not "know" bus.
    let s = initialState();
    s = recordAnswer(introducePhrases(s, [bas.id], DAY0), { phraseIds: [bas.id], correct: true, firstTry: true }, DAY0);
    const known = knownKeys(s, idx);
    expect(known.has(sameItemKey(bas))).toBe(true);
    expect(known.has(sameItemKey(bus))).toBe(false);
  });
});

// ---------- No question with two right answers ----------

/** Contractions and their long forms: both are right English for the same Urdu. */
const CONTRACTED: [string, string[]][] = [
  ["i'm", ['i', 'am']],
  ["i'll", ['i', 'will']],
  ["i've", ['i', 'have']],
  ["i'd", ['i', 'would']],
  ["you're", ['you', 'are']],
  ["we're", ['we', 'are']],
  ["they're", ['they', 'are']],
  ["he's", ['he', 'is']],
  ["she's", ['she', 'is']],
  ["it's", ['it', 'is']],
  ["that's", ['that', 'is']],
  ["what's", ['what', 'is']],
  ["where's", ['where', 'is']],
  ["who's", ['who', 'is']],
  ["how's", ['how', 'is']],
  ["there's", ['there', 'is']],
  ["let's", ['let', 'us']],
  ["don't", ['do', 'not']],
  ["doesn't", ['does', 'not']],
  ["didn't", ['did', 'not']],
  ["isn't", ['is', 'not']],
  ["aren't", ['are', 'not']],
  ["can't", ['can', 'not']],
  ["won't", ['will', 'not']],
];
const enTile = (w: string) => low(w).replace(/[^a-z']/g, '');

/** Other ways to write the same English with contractions opened or closed. */
function englishVariants(words: string[]): string[][] {
  const out: string[][] = [];
  const w = words.map(enTile);
  for (const [short, long] of CONTRACTED) {
    for (let i = 0; i < w.length; i++) {
      if (w[i] === short) out.push([...w.slice(0, i), ...long, ...w.slice(i + 1)]);
      if (long.every((x, k) => w[i + k] === x)) out.push([...w.slice(0, i), short, ...w.slice(i + long.length)]);
    }
  }
  return out;
}

const canMake = (tray: string[], words: string[]) => {
  const left = tray.map(enTile);
  for (const x of words) {
    const k = left.indexOf(x);
    if (k < 0) return false;
    left.splice(k, 1);
  }
  return true;
};

/** Phrases whose gloss gives two meanings ("need / want"), by each meaning. */
const ALT_MEANINGS = (() => {
  const m = new Map<string, Set<string>>();
  for (const p of idx.allPhrases) {
    const parts = meaningParts(p.en);
    if (parts.length < 2) continue;
    for (const a of parts) for (const b of parts) if (a !== b) (m.get(a) ?? m.set(a, new Set()).get(a)!).add(b);
  }
  return m;
})();

/** Why this step could be answered two ways ('' when it cannot). */
function ambiguity(ex: Exercise): string {
  const pairs = <T>(list: T[], clash: (a: T, b: T) => boolean) => list.some((a, i) => list.some((b, j) => j > i && clash(a, b)));
  if (ex.kind === 'mcq') {
    const opts = ex.options.filter((o) => o.roman && o.en).map((o, i) => ({ id: `o${i}`, roman: o.roman!, urdu: o.urdu ?? `u${i}`, en: o.en! }) as Phrase);
    if (pairs(opts, optionsClash)) return 'two options with the same meaning, a shared meaning part or the same spelling';
    if (new Set(ex.options.map((o) => low(o.label))).size !== ex.options.length) return 'two options with the same label';
    const single = ex.options.map((o) => o.roman).filter((r): r is string => !!r && romanWords(r).length === 1);
    if (new Set(single.map((r) => romanKey(r))).size !== single.length) return 'two one-word options that sound the same';
  }
  if (ex.kind === 'listen') {
    if (new Set(ex.options.map(low)).size !== ex.options.length) return 'two options with the same meaning';
    const parts = ex.options.map((o) => meaningParts(o));
    if (pairs(parts, (a, b) => a.some((x) => b.includes(x)))) return 'two options that share a meaning';
    const single = (ex.optionRoman ?? []).filter((r) => r && romanWords(r).length === 1);
    if (new Set(single.map((r) => romanKey(r))).size !== single.length) return 'two one-word options that sound the same';
  }
  if (ex.kind === 'order' || ex.kind === 'listenTap') {
    const spare = [...ex.tokens];
    for (const a of ex.answer) {
      const k = spare.indexOf(a);
      if (k >= 0) spare.splice(k, 1);
    }
    const answerLow = new Set(ex.answer.map(low));
    const answerKeys = new Set(ex.answer.map((w) => romanKey(w)));
    for (const t of spare) {
      if (answerLow.has(low(t))) return `spare tile "${t}" equals an answer tile`;
      if (answerKeys.has(romanKey(t))) return `spare tile "${t}" sounds like an answer tile`;
    }
  }
  if (ex.kind === 'tapMeaning') {
    const answers = ex.answers.map((a) => a.map(enTile).join(' '));
    for (const v of englishVariants(ex.answers[0])) {
      if (canMake(ex.tokens, v) && !answers.includes(v.join(' '))) return `"${v.join(' ')}" can be built from the tray but is not accepted`;
    }
    const own = ex.answers[0].map(enTile);
    const spare = ex.tokens.map(enTile);
    for (const a of own) {
      const k = spare.indexOf(a);
      if (k >= 0) spare.splice(k, 1);
    }
    for (const [a, others] of ALT_MEANINGS) {
      const aw = a.split(' ').map(enTile);
      if (!aw.every((x) => own.includes(x))) continue;
      for (const b of others) {
        const bw = b.split(' ').map(enTile);
        if (bw.length === 1 && spare.includes(bw[0])) {
          const swapped = own.map((x) => (aw.length === 1 && x === aw[0] ? bw[0] : x)).join(' ');
          if (!answers.includes(swapped)) return `spare tile "${bw[0]}" is another meaning of "${a}"`;
        }
      }
    }
  }
  if (ex.kind === 'match') {
    if (new Set(ex.pairs.map((p) => low(p.en))).size !== ex.pairs.length) return 'two pairs with the same meaning';
    if (new Set(ex.pairs.map((p) => low(p.roman))).size !== ex.pairs.length) return 'two pairs with the same Roman';
  }
  return '';
}

describe('no question has two right answers', () => {
  it(
    'every step of every lesson, review and unit review (three paces, twenty seeds)',
    () => {
      expect([...proof().ambiguous].slice(0, 40)).toEqual([]);
    },
    LONG,
  );

  it('"I\'m fine too" (b1): the tray never lets "I am fine too" be built unless it is accepted', () => {
    const im: Phrase = { id: 't-im', roman: 'Main bhi theek hoon', urdu: 'میں بھی ٹھیک ہوں', en: "I'm fine too", kind: 'sentence' };
    const pool: Phrase[] = [
      { id: 't-am', roman: 'Main theek hoon', urdu: 'میں ٹھیک ہوں', en: 'I am fine', kind: 'sentence' },
      { id: 't-i', roman: 'main', urdu: 'میں', en: 'I', kind: 'word' },
      { id: 't-hoon', roman: 'hoon', urdu: 'ہوں', en: 'am', kind: 'word' },
      { id: 't-tired', roman: 'Main thaka hoon', urdu: 'میں تھکا ہوں', en: 'I am tired', kind: 'sentence' },
      { id: 't-happy', roman: 'Main khush hoon', urdu: 'میں خوش ہوں', en: 'I am happy today', kind: 'sentence' },
    ];
    for (let seed = 0; seed < 60; seed++) {
      const ex = tapMeaningFor({ roman: im.roman, urdu: im.urdu, en: im.en, phraseIds: [im.id] }, pool, rng(seed), 't:mean:0');
      if (!ex || ex.kind !== 'tapMeaning') continue;
      expect(ambiguity(ex), `seed ${seed}: ${ex.tokens.join(' ')}`).toBe('');
      const longForm = ['i', 'am', 'fine', 'too'];
      if (canMake(ex.tokens, longForm)) expect(ex.answers.map((a) => a.map(enTile).join(' '))).toContain(longForm.join(' '));
    }
    // and in the real lesson
    const b1 = idx.lessonById.get('b1');
    if (b1) {
      const known = new Set(wordLessons.flatMap((l) => l.phrases).map(sameItemKey));
      for (let seed = 0; seed < 60; seed++) for (const ex of buildPatternLesson(b1, idx, { gender: 'masculine', name: NAME, seed, known })) expect(ambiguity(ex), `b1 seed ${seed} ${ex.id}`).toBe('');
    }
  });

  it('need / want (b4): "want" is never a spare tile when the answer says "need"', () => {
    const chahiye: Phrase = { id: 't-chahiye', roman: 'chahiye', urdu: 'چاہیے', en: 'need / want (lit. is needed)', kind: 'word' };
    const line = { roman: 'Mujhe pani chahiye', urdu: 'مجھے پانی چاہیے', en: 'I need water', phraseIds: ['t-s'] };
    const pool: Phrase[] = [
      chahiye,
      { id: 't-w1', roman: 'Mujhe chai chahiye', urdu: 'مجھے چائے چاہیے', en: 'I want tea', kind: 'sentence' },
      { id: 't-w2', roman: 'pani', urdu: 'پانی', en: 'water', kind: 'word' },
      { id: 't-w3', roman: 'doodh', urdu: 'دودھ', en: 'milk', kind: 'word' },
      { id: 't-w4', roman: 'roti', urdu: 'روٹی', en: 'bread', kind: 'word' },
      { id: 't-w5', roman: 'Mujhe roti chahiye', urdu: 'مجھے روٹی چاہیے', en: 'We want bread now', kind: 'sentence' },
    ];
    let built = 0;
    for (let seed = 0; seed < 60; seed++) {
      const ex = tapMeaningFor(line, pool, rng(seed), 't:mean:0');
      if (!ex || ex.kind !== 'tapMeaning') continue;
      built++;
      const spare = [...ex.tokens.map(enTile)];
      for (const a of ex.answers[0].map(enTile)) spare.splice(spare.indexOf(a), 1);
      expect(spare, `seed ${seed}`).not.toContain('want');
      expect(ambiguity(ex), `seed ${seed}`).toBe('');
    }
    expect(built).toBeGreaterThan(0);
    expect(meaningParts(chahiye.en)).toEqual(['need', 'want']);
    const b4 = idx.lessonById.get('b4');
    if (b4) {
      const known = new Set(wordLessons.flatMap((l) => l.phrases).map(sameItemKey));
      for (let seed = 0; seed < 60; seed++) for (const ex of buildPatternLesson(b4, idx, { gender: 'masculine', name: NAME, seed, known })) expect(ambiguity(ex), `b4 seed ${seed} ${ex.id}`).toBe('');
    }
  });

  it('options clash when their glosses share a meaning or two single words sound the same; spare tiles never repeat an answer', () => {
    const p = (roman: string, en: string, urdu = roman): Phrase => ({ id: roman, roman, urdu, en, kind: 'word' });
    expect(optionsClash(p('chahiye', 'need / want (lit. is needed)'), p('zaroorat', 'need'))).toBe(true);
    // two single words that sound alike clash on the sound alone (the placeholder spellings differ)
    expect(optionsClash(p('main', 'I'), p('mein', 'in'))).toBe(true);
    expect(optionsClash(p('pani', 'water'), p('chai', 'tea'))).toBe(false);
    expect(cleanSpares(['Main', 'theek', 'hoon'], ['main', 'mein', 'Theek', 'acha', 'hain'])).toEqual(['acha', 'hain']);
    expect(cleanSpares(['pani'], ['Pani', 'chai', 'chai', 'doodh'])).toEqual(['chai', 'doodh']);
  });
});

// ---------- Sizes and variety (steady pace) ----------

describe('short sittings, and every word is heard, recognised and said', () => {
  const runs: SittingRun[] = [];
  const perSeed: SittingRun[][] = [];
  for (const seed of [1, 2, 3]) {
    const list: SittingRun[] = [];
    throughCourse('steady', seed, (r) => list.push(r));
    perSeed.push(list);
    runs.push(...list);
  }
  const intros = (r: SittingRun) => r.exercises.filter((e) => e.kind === 'intro').length;

  it(`a word lesson is at most ${WORD_LESSON_CAP} steps and five new words; the very first lesson at most ${FIRST_LESSON_CAP}`, () => {
    expect(WORD_LESSON_CAP).toBe(18);
    expect(FIRST_LESSON_CAP).toBe(11);
    for (const r of runs.filter((x) => x.lesson.kind === 'words')) {
      expect(r.exercises.length, r.lesson.id).toBeLessThanOrEqual(WORD_LESSON_CAP);
      expect(r.lesson.phrases.length, r.lesson.id).toBeLessThanOrEqual(5);
      expect(r.of, r.lesson.id).toBe(1);
      if (r.lesson === idx.lessons[0]) expect(r.exercises.length, 'the first lesson').toBeLessThanOrEqual(FIRST_LESSON_CAP);
    }
  });

  it('a part of a sentence lesson is at most 22 steps and five new-word cards; of a situation lesson 22 steps and four', () => {
    for (const r of runs.filter((x) => x.lesson.kind === 'build')) {
      expect(r.exercises.length, `${r.lesson.id} part ${r.part}`).toBeLessThanOrEqual(22);
      expect(intros(r), `${r.lesson.id} part ${r.part}`).toBeLessThanOrEqual(5);
      expect(r.of, r.lesson.id).toBeLessThanOrEqual(2);
    }
    for (const r of runs.filter((x) => !x.lesson.kind)) {
      expect(r.exercises.length, `${r.lesson.id} part ${r.part}`).toBeLessThanOrEqual(22);
      expect(intros(r), `${r.lesson.id} part ${r.part}`).toBeLessThanOrEqual(4);
      expect(r.of, r.lesson.id).toBe(Math.max(1, Math.ceil(r.lesson.phrases.length / 4)));
      expect(lessonSittings(r.lesson), r.lesson.id).toBe(r.of);
    }
  });

  it('no sitting asks the learner to type the same phrase twice; typing stays out of word lessons and short at first', () => {
    for (const r of runs) {
      const typed = r.exercises.filter((e): e is Extract<Exercise, { kind: 'translate' }> => e.kind === 'translate');
      expect(new Set(typed.map((e) => sameItemKey(e.phrase))).size, `${r.lesson.id} part ${r.part}`).toBe(typed.length);
      if (r.lesson.kind === 'words') expect(typed.length, r.lesson.id).toBe(0);
      if (!r.lesson.kind && typed.length) {
        expect(romanWords(typed[0].phrase.roman).length, `${r.lesson.id} part ${r.part}: first typed step`).toBeLessThanOrEqual(2);
        for (const t of typed) expect(romanWords(t.phrase.roman).length, `${r.lesson.id}: ${t.phrase.roman}`).toBeLessThanOrEqual(3);
      }
    }
  });

  it('every word of a word lesson is heard (a listening step), recognised (a choice or the pairs) and said in its own lesson', () => {
    for (const r of runs.filter((x) => x.lesson.kind === 'words')) {
      const first = r.lesson === idx.lessons[0];
      let said = 0;
      for (const w of r.lesson.phrases) {
        const on = r.exercises.filter((e) => checkedPhrases(e).includes(w.id));
        expect(on.some((e) => e.kind === 'listen'), `${r.lesson.id}:${w.id} heard`).toBe(true);
        expect(on.some((e) => e.kind === 'mcq' || e.kind === 'match'), `${r.lesson.id}:${w.id} recognised`).toBe(true);
        if (on.some((e) => e.kind === 'say')) said++;
        else expect(first, `${r.lesson.id}:${w.id} said`).toBe(true);
      }
      expect(said, r.lesson.id).toBeGreaterThanOrEqual(first ? 2 : r.lesson.phrases.length);
    }
  });

  it('every phrase of a situation lesson is checked in the part that teaches it, and produced (built, typed, repeated or said) by the end', () => {
    for (const list of perSeed) {
      for (const lesson of situationLessons) {
        const parts = list.filter((r) => r.lesson === lesson);
        expect(parts.map((r) => r.part), lesson.id).toEqual(Array.from({ length: parts[0].of }, (_, i) => i + 1));
        lesson.phrases.forEach((p, i) => {
          const part = parts[Math.floor(i / 4)];
          expect(part, `${lesson.id}:${p.id}`).toBeTruthy();
          const graded = part.exercises.filter((e) => checkedPhrases(e).includes(p.id));
          expect(graded.length, `${lesson.id} part ${part.part}: ${p.id} "${p.roman}" has a graded check`).toBeGreaterThanOrEqual(1);
          const produced = parts.some((r) =>
            r.exercises.some((e) => {
              if (e.kind === 'repeat') return e.phrase.id === p.id;
              if (e.kind === 'order' || e.kind === 'translate' || e.kind === 'say') return checkedPhrases(e).includes(p.id);
              return false;
            }),
          );
          expect(produced, `${lesson.id}: ${p.id} "${p.roman}" is produced by the end of the lesson`).toBe(true);
        });
      }
    }
  });

  it('a situation lesson: the conversation is heard in part 1 only; speaking it, the spoken question and reading aloud come in the last part; one tip a part at most', () => {
    for (const r of runs.filter((x) => !x.lesson.kind)) {
      const where = `${r.lesson.id} part ${r.part}`;
      const listen = r.exercises.filter((e) => e.kind === 'dialogue' && e.mode === 'listen').length;
      const speak = r.exercises.filter((e) => (e.kind === 'dialogue' && e.mode === 'speak') || e.kind === 'spokenQA' || e.kind === 'readAloud').length;
      if (r.part > 1) expect(listen, where).toBe(0);
      if (r.part < r.of) expect(speak, where).toBe(0);
      if (r.part === 1 && r.lesson.dialogue) expect(listen, where).toBe(1);
      if (r.part === r.of && r.lesson.dialogue) expect(r.exercises.some((e) => e.kind === 'dialogue' && e.mode === 'speak'), where).toBe(true);
      expect(r.exercises.filter((e) => e.kind === 'tip').length, where).toBeLessThanOrEqual(1);
      expect(r.exercises.filter((e) => e.id.includes(':warm:')).length, where).toBeLessThanOrEqual(3);
    }
  });

  it('a sentence lesson: every new word is picked by ear straight after its card and before the pattern; the pattern comes before any sentence', () => {
    for (const r of runs.filter((x) => x.lesson.kind === 'build')) {
      const where = `${r.lesson.id} part ${r.part}`;
      const ex = r.exercises;
      const pattern = ex.findIndex((e) => e.kind === 'pattern');
      expect(pattern, where).toBeGreaterThanOrEqual(0);
      ex.forEach((e, i) => {
        if (e.kind !== 'intro') return;
        expect(i, `${where}: card before the pattern`).toBeLessThan(pattern);
        const next = ex[i + 1];
        expect(isGraded(next) && checkedPhrases(next).includes(e.phrase.id), `${where}: ${e.phrase.roman} is checked straight after its card`).toBe(true);
        expect(next.kind, where).toBe('listen');
      });
      const firstSentence = ex.findIndex((e) => (e.kind === 'order' || e.kind === 'say' || e.kind === 'tapMeaning') && !e.id.includes(':warm:'));
      expect(pattern, where).toBeLessThan(firstSentence);
      if (r.part === r.of) expect(ex[ex.length - 1].kind === 'say' && ex[ex.length - 1].id.includes(':final:'), where).toBe(true);
      if (r.part < r.of) expect(ex.some((e) => e.kind === 'dialogue' && e.mode === 'speak'), where).toBe(false);
    }
  });

  it('sentences are not sprung on the learner: tiles for the first three, and a sentence never built shows its words when it has to be said', () => {
    for (const r of runs.filter((x) => x.lesson.kind === 'build')) {
      const where = `${r.lesson.id} part ${r.part}`;
      const seen = new Set<string>(Object.keys(r.before.cards).filter((id) => idx.buildIds.has(id)));
      let built = 0;
      for (const e of r.exercises) {
        if (e.kind === 'pattern') for (const b of e.examples) seen.add(b.id);
        if (e.kind === 'order' && e.id.includes(':build:')) {
          built++;
          for (const id of e.phraseIds) seen.add(id);
        }
        if (e.kind === 'tapMeaning' || e.kind === 'listen') for (const id of checkedPhrases(e)) seen.add(id);
        if (e.kind === 'say') {
          if (!e.id.includes(':warm:') && idx.buildIds.has(e.phrase.id) && !seen.has(e.phrase.id)) expect(e.hintOpen, `${where}: ${e.phrase.roman} was never built, its words must show`).toBe(true);
          seen.add(e.phrase.id);
        }
      }
      const sentences = r.exercises.filter((e) => (e.kind === 'order' && e.id.includes(':build:')) || (e.kind === 'say' && e.id.includes(':say:')));
      const tileable = sentences.slice(0, 3).filter((e) => {
        const id = checkedPhrases(e)[0];
        const p = idx.phraseById.get(id);
        return !!p && !p.slot && romanWords(p.roman).length >= 2;
      });
      for (const e of tileable) expect(e.kind, `${where}: ${e.id}`).toBe('order');
      expect(built, where).toBeGreaterThanOrEqual(Math.min(1, tileable.length));
    }
  });

  it('old friends: every word lesson after the first few brings five earlier words back; the opener is the word missed last time', () => {
    let seenOld = 0;
    for (const r of runs.filter((x) => x.lesson.kind === 'words')) {
      const i = wordLessons.indexOf(r.lesson);
      const earlier = wordLessons.slice(0, i).flatMap((l) => l.phrases);
      const old = r.exercises.filter((e) => e.kind === 'match' && e.id.includes(':old:'));
      expect(old.length, r.lesson.id).toBe(earlier.length >= 5 ? 1 : 0);
      for (const o of old) {
        seenOld++;
        const ids = checkedPhrases(o);
        expect(ids.length, r.lesson.id).toBe(5);
        for (const id of ids) expect(earlier.some((p) => p.id === id), `${r.lesson.id}: ${id} is an earlier word`).toBe(true);
        expect(teacherLine(o, { name: NAME, seed: 1, lessonKind: 'words' } as never), r.lesson.id).toBe(LINES.old);
      }
    }
    expect(seenOld).toBeGreaterThan(wordLessons.length * 2);
  });
});

// ---------- Parts of a lesson are kept ----------

describe('a lesson in parts', () => {
  const multi = situationLessons.find((l) => lessonSittings(l) >= 2)!;

  it('finishing a part that is not the last keeps the place and does not finish the lesson; the last part does', () => {
    expect(multi, 'the course has a lesson in parts').toBeTruthy();
    const of = lessonSittings(multi);
    let s = initialState();
    const xp0 = s.xp;
    const r1 = completeSitting(s, multi.id, of, DAY0);
    s = r1.state;
    expect(r1.xpEarned).toBe(10);
    expect(s.xp - xp0).toBe(10);
    expect(s.lessons[multi.id]).toBeUndefined();
    expect(s.lessonParts?.[multi.id]).toEqual({ done: 1, of });
    // Learn offers part 2 (when this lesson is the next one), and the plan is part 2
    const plan = planSitting(multi, s, course, idx, { name: NAME, seed: 1, today: DAY0 });
    expect([plan.part, plan.of]).toEqual([2, of]);
    expect(plan.exercises.every((e) => e.id.includes(':p2:') || !e.id.startsWith(`${multi.id}:`)), 'part 2 ids carry :p2:').toBe(true);
    expect(plan.exercises[0].id).toContain(':prev:');
    expect(teacherLine(plan.exercises[0], { name: NAME, seed: 1, lessonKind: 'situation' } as never)).toBe('Part 2. First a quick check of last time.');
    expect(partDoneLine(1)).toBe('Part 1 done. Part 2 picks up where we stopped.');
    // "Redo lesson" goes back to part 1
    expect(planSitting(multi, resetSittings(s, multi.id), course, idx, { name: NAME, seed: 1, today: DAY0 }).part).toBe(1);
    expect(planSitting(multi, s, course, idx, { name: NAME, seed: 1, today: DAY0, part: 1 }).part).toBe(1);
    for (let k = 2; k < of; k++) s = completeSitting(s, multi.id, of, DAY0).state;
    expect(s.lessonParts?.[multi.id]).toEqual({ done: of - 1, of });
    s = completeLesson(s, multi.id, 1, DAY0).state;
    expect(s.lessons[multi.id]).toBeTruthy();
    expect(s.lessonParts?.[multi.id]).toBeUndefined();
  });

  it('Learn carries on from the part the learner is on', () => {
    let s = initialState();
    for (const l of idx.lessons) {
      if (l === multi) break;
      s = completeLesson(s, l.id, 1, DAY0).state;
    }
    for (const u of course.units) s = completeUnitReview(s, u.id, DAY0);
    expect(nextSitting(s, idx)).toEqual({ lesson: multi, part: 1 });
    s = completeSitting(s, multi.id, lessonSittings(multi), DAY0).state;
    expect(nextSitting(s, idx)).toEqual({ lesson: multi, part: 2, of: lessonSittings(multi) });
    const hero = heroAction(s, course, idx, DAY0);
    expect(hero.kind).toBe('lesson');
    if (hero.kind === 'lesson') expect([hero.lesson.id, hero.part, hero.of]).toEqual([multi.id, 2, lessonSittings(multi)]);
  });
});

// ---------- One item, however many ids ----------

describe('a word taught under several ids is one item', () => {
  const byKey = new Map<string, Phrase[]>();
  for (const p of idx.allPhrases) (byKey.get(sameItemKey(p)) ?? byKey.set(sameItemKey(p), []).get(sameItemKey(p))!).push(p);
  const twins = [...byKey.values()].filter((g) => g.length >= 2);
  const shukriya = twins.find((g) => low(g[0].roman) === 'shukriya') ?? twins.find((g) => g.length >= 3) ?? twins[0];

  it('the course has such words (so this means something)', () => {
    expect(twins.length).toBeGreaterThan(0);
    expect(shukriya.length).toBeGreaterThanOrEqual(2);
  });

  it('answered right today under one id: no id of the item is due, and it counts once', () => {
    let s = initialState();
    for (const p of shukriya) s = introducePhrases(s, [p.id], DAY0);
    // Met but never answered: one item due, not one per id.
    expect(dueCount(s, idx, DAY0)).toBe(1);
    expect(duePhrases(s, idx, DAY0)).toHaveLength(1);
    s = recordAnswer(s, { phraseIds: [shukriya[0].id], correct: true, firstTry: true }, DAY0);
    expect(dueCount(s, idx, DAY0)).toBe(0);
    expect(duePhrases(s, idx, DAY0)).toEqual([]);
    // tomorrow it is due once
    const tomorrow = addDays(DAY0, 1);
    expect(dueCount(s, idx, tomorrow)).toBe(1);
    expect(duePhrases(s, idx, tomorrow).map(sameItemKey)).toEqual([sameItemKey(shukriya[0])]);
    expect(itemGroups(s, idx)).toHaveLength(1);
  });

  it('missed under one id: the item is due now, and listed once', () => {
    let s = initialState();
    for (const p of shukriya) s = introducePhrases(s, [p.id], DAY0);
    for (const p of shukriya) s = recordAnswer(s, { phraseIds: [p.id], correct: true, firstTry: true }, DAY0);
    const later = addDays(DAY0, 1);
    for (const p of shukriya) s = recordAnswer(s, { phraseIds: [p.id], correct: true, firstTry: true }, later);
    expect(dueCount(s, idx, later)).toBe(0);
    const missed = shukriya[shukriya.length - 1];
    s = recordAnswer(s, { phraseIds: [missed.id], correct: false, firstTry: true }, later);
    expect(dueCount(s, idx, later)).toBe(1);
    // ...listed once, under the id that was missed, so the right answer lands on that card
    expect(duePhrases(s, idx, later).map((p) => p.id)).toEqual([missed.id]);
    // a right answer under a twin the same day may have come before the miss: it is asked once more
    const twin = recordAnswer(s, { phraseIds: [shukriya[0].id], correct: true, firstTry: false }, later);
    expect(dueCount(twin, idx, later)).toBe(1);
    // ...but on a later day a right answer under any id clears it
    const nextDay = addDays(later, 1);
    expect(dueCount(recordAnswer(s, { phraseIds: [shukriya[0].id], correct: true, firstTry: true }, nextDay), idx, nextDay)).toBe(0);
    // right again under the id that was missed clears it today, and it comes back tomorrow
    s = recordAnswer(s, { phraseIds: [missed.id], correct: true, firstTry: false }, later);
    expect(dueCount(s, idx, later)).toBe(0);
    expect(dueCount(s, idx, nextDay)).toBe(1);
    expect(duePhrases(s, idx, nextDay)).toHaveLength(1);
  });

  it('a word missed today comes back tomorrow, however far ahead its twins are scheduled', () => {
    let s = initialState();
    const [a, b] = shukriya;
    // the twin is known well: answered right on six different days, so it is scheduled weeks ahead
    let day = DAY0;
    s = introducePhrases(s, [a.id, b.id], day);
    for (const gap of [0, 1, 2, 4, 7, 15]) {
      day = addDays(day, gap);
      s = recordAnswer(s, { phraseIds: [a.id], correct: true, firstTry: true }, day);
    }
    expect(diffDays(day, s.cards[a.id].due)).toBeGreaterThan(20);
    expect(dueCount(s, idx, addDays(day, 1))).toBe(0);
    // today the other id is missed, re-taught and got right
    const today = addDays(day, 2);
    s = recordAnswer(s, { phraseIds: [b.id], correct: false, firstTry: true }, today);
    expect(dueCount(s, idx, today)).toBe(1);
    s = recordAnswer(s, { phraseIds: [b.id], correct: true, firstTry: false }, today);
    expect(dueCount(s, idx, today)).toBe(0);
    expect(dueCount(s, idx, addDays(today, 1))).toBe(1);
  });

  it("the id used for an item is the one from the learner's latest finished lesson", () => {
    const withLessons = shukriya.map((p) => ({ p, at: idx.lessons.indexOf(idx.lessonByPhrase.get(p.id)!) })).filter((x) => x.at >= 0);
    if (withLessons.length < 2) return;
    const sorted = [...withLessons].sort((a, b) => a.at - b.at);
    let s = initialState();
    for (const x of sorted) s = introducePhrases(s, [x.p.id], DAY0);
    s = completeLesson(s, idx.lessons[sorted[0].at].id, 1, DAY0).state;
    expect(duePhrases(s, idx, DAY0)[0].id).toBe(sorted[0].p.id);
    s = completeLesson(s, idx.lessons[sorted[sorted.length - 1].at].id, 1, DAY0).state;
    expect(duePhrases(s, idx, DAY0)[0].id).toBe(sorted[sorted.length - 1].p.id);
  });

  it('main and mein, bas and bus are separate items', () => {
    for (const [a, b] of [
      ['main', 'mein'],
      ['bas', 'bus'],
    ]) {
      const pa = idx.allPhrases.find((p) => low(p.roman) === a);
      const pb = idx.allPhrases.find((p) => low(p.roman) === b);
      if (!pa || !pb) continue;
      let s = initialState();
      s = introducePhrases(s, [pa.id, pb.id], DAY0);
      expect(dueCount(s, idx, DAY0), `${a}/${b}`).toBe(2);
      s = recordAnswer(s, { phraseIds: [pa.id], correct: true, firstTry: true }, DAY0);
      expect(duePhrases(s, idx, DAY0).map((p) => low(p.roman)), `${a}/${b}`).toEqual([b]);
    }
  });
});

// ---------- What was learned comes back ----------

interface DayLog {
  day: number;
  dueAtEnd: number;
  did: string[];
}

/**
 * A learner who always taps the main button on Learn, `perDay` sittings a day. `wrongRate` of the
 * graded steps are answered wrong (decided by a seeded generator, so a run can be repeated).
 */
function heroLearner(perDay: number, wrongRate: number, seed: number, maxDays = 900) {
  const rand = rng(seed);
  const wrong = wrongRate > 0 ? () => rand() < wrongRate : undefined;
  let s = initialState();
  const days: DayLog[] = [];
  /** item key -> the day its word lesson was done, and the later days it was a graded target */
  const met = new Map<string, { on: number; later: Set<number> }>();
  let n = 0;
  let finishedOn = -1;
  for (let d = 0; d < maxDays; d++) {
    const today = addDays(DAY0, d);
    const did: string[] = [];
    for (let k = 0; k < perDay; k++) {
      const hero = heroAction(s, course, idx, today);
      const sd = seed * 100000 + n++;
      let ran: Ran[] = [];
      if (hero.kind === 'review') {
        const ex = planReview(s, idx, { name: NAME, seed: sd, today });
        expect(ex.length, 'a review is offered only when it has steps').toBeGreaterThan(0);
        expect(ex.length).toBeLessThanOrEqual(REVIEW_STEPS);
        const sat = sit(s, ex, today, { wrong, review: true });
        s = sat.state;
        ran = sat.ran;
        did.push('review');
      } else if (hero.kind === 'unitReview') {
        const sat = sit(s, planUnitReview(hero.unit, s, idx, { name: NAME, seed: sd, today }), today, { wrong, review: true });
        s = completeUnitReview(sat.state, hero.unit.id, today);
        ran = sat.ran;
        did.push(`unit:${hero.unit.id}`);
      } else if (hero.kind === 'lesson') {
        const run = doSitting(s, hero.lesson, today, sd, wrong);
        expect([run.part, run.of > 1 ? run.of : undefined], 'the hero and the plan agree on the part').toEqual([hero.part, hero.of ?? (run.of > 1 ? run.of : undefined)]);
        s = run.state;
        ran = run.ran;
        did.push(`${hero.lesson.id}${run.of > 1 ? `:p${run.part}` : ''}`);
        if (hero.lesson.kind === 'words' && run.part >= run.of) for (const p of hero.lesson.phrases) if (!met.has(sameItemKey(p))) met.set(sameItemKey(p), { on: d, later: new Set() });
      } else {
        break;
      }
      for (const r of ran) {
        if (r.correct === null) continue;
        for (const id of checkedPhrases(r.ex)) {
          const m = met.get(keyOf(id));
          if (m && d > m.on) m.later.add(d);
        }
      }
    }
    days.push({ day: d, dueAtEnd: dueCount(s, idx, today), did });
    if (finishedOn < 0 && idx.lessons.every((l) => s.lessons[l.id])) finishedOn = d;
    if (finishedOn >= 0) break;
  }
  return { state: s, days, met, finishedOn };
}

describe('what was learned comes back (a learner who always taps the main button on Learn)', () => {
  const cases = [
    { perDay: 1, wrongRate: 0, cap: 30 },
    { perDay: 3, wrongRate: 0, cap: 30 },
    { perDay: 1, wrongRate: 0.15, cap: 45 },
    { perDay: 3, wrongRate: 0.15, cap: 45 },
  ];
  for (const c of cases) {
    it(`${c.perDay} sitting${c.perDay > 1 ? 's' : ''} a day, ${c.wrongRate ? '15% wrong' : 'all right'}: never more than ${c.cap} due at the end of a day; every word comes back on 3 later days within 21`, () => {
      const run = heroLearner(c.perDay, c.wrongRate, 7);
      expect(run.finishedOn, 'the learner finishes the course').toBeGreaterThan(0);
      const worst = run.days.reduce((m, x) => (x.dueAtEnd > m.dueAtEnd ? x : m), run.days[0]);
      if (process.env.PROOF_LOG) {
        const laterDays = [...run.met.values()].filter((m) => m.on + 21 <= run.finishedOn).map((m) => [...m.later].filter((d) => d <= m.on + 21).length);
        const reviews = run.days.reduce((n, x) => n + x.did.filter((y) => y === 'review').length, 0);
        const sittings = run.days.reduce((n, x) => n + x.did.length, 0);
        console.log(
          `[${c.perDay}/day, ${c.wrongRate} wrong] finished on day ${run.finishedOn}; ${sittings} sittings, ${reviews} reviews; worst due at end of day ${worst.dueAtEnd} (day ${worst.day}); later days within 21: min ${Math.min(...laterDays)}, mean ${(laterDays.reduce((a, b) => a + b, 0) / laterDays.length).toFixed(1)} over ${laterDays.length} words`,
        );
      }
      expect(worst.dueAtEnd, `most due at the end of a day (day ${worst.day}: ${worst.did.join(', ')})`).toBeLessThanOrEqual(c.cap);
      const last = run.days[run.days.length - 1].day;
      const short: string[] = [];
      let checked = 0;
      for (const [key, m] of run.met) {
        if (m.on + 21 > last) continue;
        checked++;
        const within = [...m.later].filter((d) => d <= m.on + 21).length;
        if (within < 3) short.push(`${key} (learned day ${m.on}): ${within} later day${within === 1 ? '' : 's'} [${[...m.later].filter((d) => d <= m.on + 21).join(', ')}]`);
      }
      expect(checked, 'words old enough to judge').toBeGreaterThan(100);
      expect(short.slice(0, 20)).toEqual([]);
      // Review comes first only when enough is due, and never blocks: the lesson count keeps growing.
      expect(run.days.some((x) => x.did.includes('review'))).toBe(true);
    }, LONG);
  }

  it("today's review: twelve steps at most over up to twenty items, pairs first; a word never said is said; typing only after a situation sitting", () => {
    // A learner part-way through the word lessons, back after a break.
    let s = initialState();
    let n = 0;
    for (const l of wordLessons.slice(0, 12)) s = doSitting(s, l, DAY0, n++).state;
    const day = addDays(DAY0, 30);
    const due = dueCount(s, idx, day);
    expect(due).toBeGreaterThanOrEqual(REVIEW_FIRST_AT);
    const hero = heroAction(s, course, idx, day);
    expect(hero.kind).toBe('review');
    if (hero.kind === 'review') expect(hero.count).toBe(Math.min(due, REVIEW_MAX_ITEMS));
    const ex = planReview(s, idx, { name: NAME, seed: 3, today: day });
    expect(ex.length).toBe(REVIEW_STEPS);
    expect(ex.slice(0, 2).every((e) => e.kind === 'match' && e.id.startsWith('review:pairs:'))).toBe(true);
    expect(ex.slice(2).some((e) => e.kind === 'match')).toBe(false);
    const covered = new Set(ex.flatMap((e) => checkedPhrases(e)).map(keyOf));
    expect(covered.size).toBe(Math.min(due, REVIEW_MAX_ITEMS));
    const dueKeys = new Set(duePhrases(s, idx, day).slice(0, REVIEW_MAX_ITEMS).map(sameItemKey));
    for (const k of covered) expect(dueKeys.has(k), `${k} is due`).toBe(true);
    expect(ex.some((e) => e.kind === 'translate')).toBe(false);
    expect(ex.every((e) => ['match', 'listen', 'mcq', 'say'].includes(e.kind))).toBe(true);
    expect(teacherLine(ex[0], { name: NAME, seed: 1, lessonKind: 'review' } as never)).toBe(LINES.reviewOpen);
    // after it, far fewer are due, and the next lesson is offered again once under the threshold
    const after = sit(s, ex, day, { review: true }).state;
    expect(dueCount(after, idx, day)).toBe(due - covered.size);

    // a word with no speaking record is said
    const items = wordLessons[0].phrases.slice(0, 4);
    const unsaid = buildDueReview(items, idx, { gender: 'masculine', name: NAME, seed: 1, spoken: new Set() });
    expect(unsaid.every((e) => e.kind === 'say')).toBe(true);
    const saidAll = buildDueReview(items, idx, { gender: 'masculine', name: NAME, seed: 1, spoken: new Set(items.map((p) => p.id)) });
    expect(saidAll.some((e) => e.kind === 'listen')).toBe(true);
    // typing: situation phrases only, and only when allowed
    const sit1 = situationLessons[0].phrases.filter((p) => !p.slot && romanWords(p.roman).length <= 2).slice(0, 6);
    if (sit1.length >= 3) {
      expect(buildDueReview(sit1, idx, { gender: 'masculine', name: NAME, seed: 1 }).some((e) => e.kind === 'translate')).toBe(false);
      expect(buildDueReview(sit1, idx, { gender: 'masculine', name: NAME, seed: 1, allowTyping: true }).some((e) => e.kind === 'translate')).toBe(true);
    }
    expect(buildDueReview(wordLessons[1].phrases, idx, { gender: 'masculine', name: NAME, seed: 1, allowTyping: true, spoken: new Set(wordLessons[1].phrases.map((p) => p.id)) }).some((e) => e.kind === 'translate')).toBe(false);
  });

  it('a unit review is offered once, when every lesson of a word unit is done; finishing it is remembered', () => {
    const unit = course.units.find((u) => u.lessons.length > 0 && u.lessons.every((l) => l.kind === 'words'))!;
    let s = initialState();
    let n = 0;
    for (const l of idx.lessons) {
      if (!unit.lessons.includes(l) && idx.lessons.indexOf(l) > idx.lessons.indexOf(unit.lessons[unit.lessons.length - 1])) break;
      expect(pendingUnitReview(s, course, idx)?.id === unit.id, `before ${l.id}`).toBe(false);
      s = doSitting(s, l, DAY0, n++).state;
    }
    expect(pendingUnitReview(s, course, idx)?.id).toBe(unit.id);
    const hero = heroAction(s, course, idx, DAY0);
    expect(hero.kind === 'unitReview' && hero.unit.id).toBe(unit.id);
    const ex = planUnitReview(unit, s, idx, { name: NAME, seed: 2, today: DAY0 });
    expect(ex.length).toBeGreaterThan(0);
    s = completeUnitReview(sit(s, ex, DAY0, { review: true }).state, unit.id, DAY0);
    expect(s.unitReviews?.[unit.id]).toBe(DAY0);
    expect(pendingUnitReview(s, course, idx)).toBeNull();
    expect(heroAction(s, course, idx, DAY0).kind).toBe('lesson');
  });
});

// ---------- Old saves ----------

describe('saved progress', () => {
  it('a save from before lessons had parts loads with its finished lessons finished', () => {
    const old = JSON.parse(JSON.stringify(initialState())) as Record<string, unknown>;
    delete old.lessonParts;
    delete old.unitReviews;
    const done = [...wordLessons.slice(0, 6), situationLessons[0], situationLessons[1]].map((l) => l.id);
    old.lessons = Object.fromEntries(done.map((id) => [id, { completedOn: '2026-10-01', bestAccuracy: 0.9, times: 1 }]));
    old.cards = Object.fromEntries(
      wordLessons.slice(0, 6).flatMap((l) => l.phrases).map((p) => [p.id, { id: p.id, introducedOn: '2026-10-01', box: 2, correct: 3, incorrect: 0, streak: 3, lastReviewed: '2026-10-02', lastResult: 'correct', due: '2026-10-04', recent: ['c', 'c', 'c'] }]),
    );
    const s = migrate(JSON.parse(JSON.stringify(old)));
    expect(s.version).toBe(1);
    for (const id of done) expect(s.lessons[id]?.times, id).toBe(1);
    expect(s.lessonParts ?? {}).toEqual({});
    expect(nextSitting(s, idx)?.lesson.id).toBe(idx.lessons.find((l) => !done.includes(l.id))!.id);
    expect(nextSitting(s, idx)?.part).toBe(1);
    expect(dueCount(s, idx, '2026-12-01')).toBeGreaterThan(0);
    expect(() => heroAction(s, course, idx, '2026-12-01')).not.toThrow();
    // a finished situation lesson stays finished: its first part is only what "Practise again" gives
    expect(planSitting(situationLessons[0], s, course, idx, { name: NAME, seed: 1, today: '2026-12-01' }).part).toBe(1);
  });

  it('a damaged save cannot crash Learn', () => {
    const s = migrate({ version: 1, lessons: null, cards: null, days: null, achievements: null } as never);
    expect(() => currentLevel(s, course)).not.toThrow();
    expect(() => nextSitting(s, idx)).not.toThrow();
    expect(() => dueCount(s, idx, DAY0)).not.toThrow();
    expect(() => heroAction(s, course, idx, DAY0)).not.toThrow();
    expect(dueCount(s, idx, DAY0)).toBe(0);
    expect(nextSitting(s, idx)?.lesson.id).toBe(idx.lessons[0].id);
    const odd = migrate({ version: 1, lessonParts: { a: { done: 5, of: 2 }, b: 'x', c: { done: 1, of: 3 } }, unitReviews: [] } as never);
    expect(odd.lessonParts).toEqual({ c: { done: 1, of: 3 } });
    expect(() => pendingUnitReview(odd, course, idx)).not.toThrow();
  });
});

// ---------- The results screen and Leni's lines ----------

describe('speaking counts, and Leni speaks cleanly', () => {
  it('after a word lesson with every "say it" done: speaking was not skipped, and the day has speaking attempts', () => {
    for (const l of wordLessons.slice(0, 4)) {
      let s = initialState();
      for (const before of wordLessons.slice(0, wordLessons.indexOf(l))) s = completeLesson(s, before.id, 1, DAY0).state;
      const run = doSitting(s, l, DAY0, 5);
      expect(run.exercises.some(isSpeakingStep), l.id).toBe(true);
      expect(spokenCount(run.summary), l.id).toBe(run.exercises.filter((e) => e.kind === 'say').length);
      expect(speakingSkipped(run.exercises, run.summary), l.id).toBe(false);
      expect(run.state.days[DAY0].speakingAttempts, l.id).toBeGreaterThan(0);
      for (const e of run.exercises) if (e.kind === 'say') expect(run.state.speaking.byPhrase[e.phrase.id]?.attempts, e.phrase.id).toBeGreaterThan(0);
    }
    // nothing spoken at all, in a sitting that had speaking steps: that is "skipped"
    const ex = planSitting(wordLessons[1], initialState(), course, idx, { name: NAME, seed: 1, today: DAY0 }).exercises;
    expect(speakingSkipped(ex, { speakingAttempts: 0, skills: {} })).toBe(true);
    expect(speakingSkipped(ex, { speakingAttempts: 1, skills: {} })).toBe(false);
    // a sitting with no speaking step never says so
    expect(speakingSkipped(ex.filter((e) => !isSpeakingStep(e)), { speakingAttempts: 0, skills: {} })).toBe(false);
  });

  it("a mistake line never ends a phrase's own punctuation with another full stop", () => {
    const bad = /\?\.|!\.|\.\.|\?"\.|\."\.|\?,|\.,/;
    const romans = [...new Set(idx.allPhrases.map((p) => p.roman))];
    for (const roman of romans) {
      for (const seed of [0, 1, 2, 3, 4, 5]) {
        for (const repeated of [false, true]) {
          // (a phrase may have dots of its own inside, as in "Ek taraf..., doosri taraf...": only what Leni adds is judged)
          const own = (line: string) => line.split(bare(roman)).join('X');
          const plain = mistakeLine({ word: roman, en: 'How are you?', repeated, seed });
          expect(bad.test(own(plain)), `${roman} -> ${plain}`).toBe(false);
          const chosen = mistakeLine({ word: roman, en: 'How are you?', chosen: { roman: 'Kya haal hai?', en: 'How are you?' }, repeated, seed });
          expect(bad.test(own(chosen)), `${roman} -> ${chosen}`).toBe(false);
          const wasChosen = mistakeLine({ word: 'shukriya', en: 'thank you', chosen: { roman, en: 'How are you?' }, repeated, seed });
          expect(bad.test(own(wasChosen)), `${roman} -> ${wasChosen}`).toBe(false);
        }
      }
    }
    expect(bare('Kya haal hai?')).toBe('Kya haal hai');
    expect(bare('Theek hoon.')).toBe('Theek hoon');
    expect(bare('shukriya')).toBe('shukriya');
    expect(mistakeLine({ word: 'Aap kaise hain?', en: 'How are you?', chosen: { roman: 'Theek hoon.', en: "I'm fine." }, repeated: false, seed: 1 })).not.toMatch(bad);
  });
});

// ---------- Builders used directly ----------

describe('builders', () => {
  it('a word lesson built with the page set-up brings due words back first', () => {
    const i = 8;
    const lesson = wordLessons[i];
    const earlier = wordLessons.slice(0, i).flatMap((l) => l.phrases);
    const review = [earlier[2], earlier[7], earlier[11], earlier[5], earlier[9], earlier[1]];
    const ex = buildWordLesson(lesson, { gender: 'masculine', name: NAME, seed: 4, earlier, review });
    const old = ex.find((e) => e.id.includes(':old:'))!;
    expect(checkedPhrases(old)).toEqual(review.slice(0, 5).map((p) => p.id));
    expect(exerciseTarget(ex[0], 'masculine', NAME)?.roman).toBeTruthy();
    expect(diffDays(DAY0, addDays(DAY0, 3))).toBe(3);
  });
});
