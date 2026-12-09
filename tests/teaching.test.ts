// The teacher-led lesson engine over the real course: lesson shape, mistakes as teaching,
// Leni's lines, adaptive pace, resume, unlock rules and old saves.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';
import {
  buildPatternLesson,
  buildUnitReview,
  buildWordLesson,
  checkedPhrases,
  exerciseAudio,
  exerciseTarget,
  FIRST_LESSON_CAP,
  forGender,
  GRADED,
  isGraded,
  isStretch,
  OLD_FRIENDS_MIN,
  reteach,
  skillOf,
  WORD_LESSON_CAP,
  type Exercise,
} from '../src/lib/exercises';
import { autoPace, completeLesson, DEFAULT_SETTINGS, initialState, lessonPace, migrate, recordAnswer, type ProgressState } from '../src/lib/progress';
import { clearSession, emptyStats, loadSession, packStats, peekSession, saveSession, unpackStats } from '../src/lib/resume';
import { ENCOURAGE, FINALE, isStreakMilestone, lessonClosing, lessonOpening, LINES, mistakeLine, praise, teacherLine, type TeacherCtx } from '../src/lib/teacher';
import { currentLevel } from '../src/lib/testing';
import { sameItemKey } from '../src/lib/review';
import { normalizeUrdu, romanWords } from '../src/lib/text';
import { conversationUnlocked, dailyChallengeTheme, levelUnlocked, unitTestOffered, unlockHint } from '../src/lib/unlock';
import { createStore, memoryAdapter, STORAGE_KEY } from '../src/state/store';
import type { Lesson, Phrase } from '../src/types';

const today = '2026-11-02';
const base = join(__dirname, '..', 'public', 'content');
const { course } = await loadCourse(async (p) => JSON.parse(readFileSync(join(base, p), 'utf8')));
const idx = buildIndexes(course);
const wordLessons = idx.lessons.filter((l) => l.kind === 'words');

/** The phrases an exercise checks (graded exercises only). */
const checks = (e: Exercise): string[] => checkedPhrases(e);

type Opts = Partial<Parameters<typeof buildWordLesson>[1]>;

/** Earlier words, a callback (the previous lesson's second word) and a review list, as the lesson page passes them. */
function setupOf(i: number) {
  const earlier = wordLessons.slice(0, i).flatMap((x) => x.phrases);
  const callback = i > 0 ? wordLessons[i - 1].phrases[1] : undefined;
  return { earlier, callback, review: earlier.slice(-3).filter((p) => p !== callback) };
}

function wordLesson(i: number, extra: Opts = {}) {
  const l = wordLessons[i];
  const { earlier, review } = setupOf(i);
  return buildWordLesson(l, { gender: 'masculine', name: 'Ali', seed: 11, earlier, review, allowTyping: i >= 3, ...extra });
}

/** The full set-up of a lesson after the first: callback and review included. */
const withCallback = (i: number, extra: Opts = {}) => wordLesson(i, { callback: setupOf(i).callback, ...extra });

const kindOf = (e: Exercise) => (e.kind === 'mcq' && e.isNew ? 'mcq(isNew)' : e.kind);
/** A word spelt the same as its English (a loanword such as bus or charger). */
const sameAsEnglish = (p: Phrase) => {
  const k = (s: string) => s.toLowerCase().replace(/\{name\}/g, 'ali').replace(/[^a-z0-9]/g, '');
  return k(p.roman) === k(p.en);
};
const SEEDS = [11, 12, 42];

describe('word lessons: one rhythm, short steps', () => {
  it(`steady pace with a callback and a review list: 13-${WORD_LESSON_CAP} steps, never more`, () => {
    wordLessons.forEach((l, i) => {
      for (const seed of SEEDS) {
        const n = withCallback(i, { seed }).length;
        expect(n, `${l.id} seed ${seed}`).toBeGreaterThanOrEqual(13);
        expect(n, `${l.id} seed ${seed}`).toBeLessThanOrEqual(WORD_LESSON_CAP);
      }
    });
    expect(WORD_LESSON_CAP).toBe(18);
  });

  it('the first word is introduced by Leni, then picked from pictures', () => {
    wordLessons.forEach((l, i) => {
      const plain = wordLesson(i);
      expect(plain[0].kind, l.id).toBe('intro');
      expect(plain[0].kind === 'intro' && plain[0].phrase.id, l.id).toBe(l.phrases[0].id);
      // Then the lesson's tip, when it has one; then the picture question. A lesson of five words
      // has room for neither at a steady pace: its first word is heard, paired and said instead.
      const roomy = l.phrases.length <= 4;
      const tip = plain[1].kind === 'tip';
      if (roomy) expect(tip, `${l.id} tip`).toBe((l.tips ?? []).length > 0);
      if (tip) expect(plain[1].kind === 'tip' && plain[1].text, l.id).toBe(l.tips![0]);
      const pic = plain[tip ? 2 : 1];
      if (roomy) expect(pic.kind === 'mcq' && pic.id.includes(':picture:') && pic.phraseIds[0], l.id).toBe(l.phrases[0].id);
      expect(plain.filter((e) => e.kind === 'tip').length, l.id).toBeLessThanOrEqual(1);
      if (i === 0) return;
      // With a callback: the word that was hard last time is always checked - by ear as the very
      // first step when there is room, and among the old friends once five earlier words exist.
      const cb = withCallback(i);
      const hard = setupOf(i).callback!;
      expect(cb.some((e) => checks(e).includes(hard.id)), `${l.id} callback checked`).toBe(true);
      const opener = cb.find((e) => e.id.includes(':warm:'));
      if (opener) {
        expect(cb[0], l.id).toBe(opener);
        expect(opener.kind === 'listen' && opener.phrase.id, l.id).toBe(hard.id);
        expect(cb[1].kind, l.id).toBe('intro');
      } else {
        expect(cb[0].kind, l.id).toBe('intro');
        const old = cb.find((e) => e.id.includes(':old:'));
        expect(old && checks(old).includes(hard.id), `${l.id} callback among old friends`).toBe(true);
      }
    });
  });

  it('every later word is first met as a "New word" picture question, never a passive card', () => {
    wordLessons.forEach((l, i) => {
      const ex = withCallback(i);
      l.phrases.slice(1).forEach((w) => {
        const first = ex.find((e) => checks(e).includes(w.id));
        expect(first && first.kind === 'mcq' && first.isNew && first.id.includes(':discover:'), `${l.id}:${w.id}`).toBe(true);
        expect(ex.some((e) => e.kind === 'intro' && e.phrase.id === w.id), `${l.id}:${w.id} no intro`).toBe(false);
      });
    });
  });

  it('a new-word question only shows words the learner has already met, with picture cards', () => {
    wordLessons.forEach((l, i) => {
      const { earlier } = setupOf(i);
      for (const seed of SEEDS) {
        const ex = withCallback(i, { seed });
        ex.forEach((e, k) => {
          if (e.kind !== 'mcq' || !e.isNew) return;
          expect(e.id, l.id).toContain(':discover:');
          const metHere = new Set(ex.slice(0, k).flatMap((x) => (x.kind === 'intro' ? [x.phrase.id] : x.kind === 'mcq' && x.isNew ? x.phraseIds : [])));
          const met = [...earlier, ...l.phrases.filter((p) => metHere.has(p.id))];
          expect(e.options.length, e.id).toBeGreaterThanOrEqual(2);
          expect(e.options.length, e.id).toBeLessThanOrEqual(4);
          e.options.forEach((o, j) => {
            expect(o.emoji && o.en && o.roman && o.label === o.en, `${e.id} card ${j}`).toBeTruthy();
            if (j === e.answer) return;
            expect(
              met.some((p) => p.en === o.en && p.roman === o.roman),
              `${e.id}: "${o.roman}" has not been met yet`,
            ).toBe(true);
          });
          expect(e.prompt, e.id).toBe(`Which one is ${e.phrase!.roman}?`);
          expect(e.promptPhrase?.id, e.id).toBe(e.phrase?.id);
        });
      }
    });
  });

  it('hear-and-pick questions are picture cards of words already met', () => {
    wordLessons.forEach((l, i) => {
      const { earlier } = setupOf(i);
      const ex = withCallback(i);
      ex.forEach((e, k) => {
        if (e.kind !== 'listen' || !e.id.includes(':hear:')) return;
        expect(e.optionEmoji?.length, e.id).toBe(e.options.length);
        const metHere = new Set(ex.slice(0, k).flatMap((x) => (x.kind === 'intro' ? [x.phrase.id] : x.kind === 'mcq' && x.isNew ? x.phraseIds : [])));
        const met = [...earlier, ...l.phrases.filter((p) => metHere.has(p.id))];
        e.options.forEach((en, j) => expect(met.some((p) => p.en === en && p.roman === e.optionRoman?.[j]), `${e.id}: ${en}`).toBe(true));
      });
    });
  });

  it('tap-the-pairs for the new words, old friends once five earlier words exist, every word said at the end, and never repeat, typing, fill or flashcards', () => {
    wordLessons.forEach((l, i) => {
      const own = new Set(l.phrases.map((p) => p.id));
      const earlierCount = setupOf(i).earlier.length;
      for (const pace of ['steady', 'relaxed', 'fast'] as const) {
        const ex = withCallback(i, { pace, allowTyping: true });
        const N = l.phrases.length;
        // the new words, paired
        const pairs = ex.filter((e) => e.kind === 'match' && e.id.includes(':match:'));
        expect(pairs, `${l.id} ${pace}`).toHaveLength(1);
        for (const w of l.phrases) expect(checks(pairs[0]), `${l.id} ${pace}`).toContain(w.id);
        // old friends: earlier words only, in every lesson once five earlier words exist
        const old = ex.filter((e) => e.kind === 'match' && e.id.includes(':old:'));
        expect(old, `${l.id} ${pace} old friends`).toHaveLength(earlierCount >= OLD_FRIENDS_MIN ? 1 : 0);
        for (const o of old) {
          expect(checks(o).length, l.id).toBeGreaterThanOrEqual(3);
          expect(checks(o).length, l.id).toBeLessThanOrEqual(5);
          expect(checks(o).every((id) => !own.has(id)), l.id).toBe(true);
          expect(ex.indexOf(o), l.id).toBeGreaterThan(ex.indexOf(pairs[0]));
        }
        expect(ex.filter((e) => e.kind === 'match'), `${l.id} ${pace}`).toHaveLength(1 + old.length);
        // every new word is said, and the says close the lesson
        expect(ex.slice(-N).every((e) => e.kind === 'say'), `${l.id} ${pace}`).toBe(true);
        expect(ex.filter((e) => e.kind === 'say'), `${l.id} ${pace}`).toHaveLength(N);
        const said = ex.slice(-N).map((e) => (e.kind === 'say' ? e.phrase.id : ''));
        expect(new Set(said), l.id).toEqual(own);
        expect(ex.filter((e) => ['repeat', 'translate', 'fill', 'flashcard'].includes(e.kind)), `${l.id} ${pace}`).toHaveLength(0);
      }
    });
  });

  it('every new word is heard (a listening step), recognised (a choice or the pairs) and said, at every pace', () => {
    wordLessons.forEach((l, i) => {
      for (const pace of ['steady', 'relaxed', 'fast'] as const) {
        for (const seed of SEEDS) {
          const ex = withCallback(i, { pace, seed });
          for (const w of l.phrases) {
            const on = ex.filter((e) => checks(e).includes(w.id));
            expect(on.some((e) => e.kind === 'listen'), `${l.id}:${w.id} ${pace} ${seed} heard`).toBe(true);
            expect(on.some((e) => e.kind === 'mcq' || e.kind === 'match'), `${l.id}:${w.id} ${pace} ${seed} recognised`).toBe(true);
            expect(on.some((e) => e.kind === 'say'), `${l.id}:${w.id} ${pace} ${seed} said`).toBe(true);
          }
        }
      }
    });
  });

  it('every new word is the target of at least three graded steps, at every pace', () => {
    wordLessons.forEach((l, i) => {
      for (const pace of ['steady', 'relaxed', 'fast'] as const) {
        for (const seed of SEEDS) {
          const ex = withCallback(i, { pace, seed });
          for (const w of l.phrases) expect(ex.filter((e) => checks(e).includes(w.id)).length, `${l.id}:${w.id} ${pace} ${seed}`).toBeGreaterThanOrEqual(3);
        }
      }
    });
  });

  it('old words come back in every lesson after the first, even when a tight cap trims it', () => {
    wordLessons.forEach((l, i) => {
      if (i === 0) return;
      const own = new Set(l.phrases.map((p) => p.id));
      for (const extra of [{}, { cap: 13 }, { cap: 14 }, { pace: 'relaxed' as const }, { pace: 'fast' as const }]) {
        const ex = withCallback(i, extra);
        expect(ex.some((e) => checks(e).some((id) => !own.has(id))), `${l.id} ${JSON.stringify(extra)}`).toBe(true);
        if ('cap' in extra) expect(ex.length, l.id).toBeLessThanOrEqual(extra.cap!);
      }
      // the single review step, when the lesson has room for it, is on an earlier word
      const review = withCallback(i).find((e) => e.id.includes(':review:'));
      if (review) expect(checks(review).some((id) => !own.has(id)), l.id).toBe(true);
      // and old friends are never trimmed, whatever the cap
      if (setupOf(i).earlier.length >= OLD_FRIENDS_MIN) {
        for (const extra of [{}, { cap: 13 }, { cap: 14 }]) expect(withCallback(i, extra).some((e) => e.id.includes(':old:')), `${l.id} ${JSON.stringify(extra)}`).toBe(true);
      }
    });
  });

  it('no question offers two cards with the same picture, meaning or Urdu spelling', () => {
    const key = (s: string) => s.trim().toLowerCase();
    wordLessons.forEach((_l, i) => {
      for (const pace of ['steady', 'relaxed', 'fast'] as const) {
        for (const seed of SEEDS) {
          for (const e of withCallback(i, { pace, seed })) {
            if (e.kind === 'mcq') {
              const emo = e.options.map((o) => o.emoji).filter(Boolean);
              const en = e.options.map((o) => o.en).filter((x): x is string => !!x).map(key);
              const ur = e.options.map((o) => o.urdu).filter((x): x is string => !!x).map(normalizeUrdu);
              expect(new Set(emo).size, `${e.id} pictures`).toBe(emo.length);
              expect(new Set(en).size, `${e.id} meanings`).toBe(en.length);
              expect(new Set(ur).size, `${e.id} Urdu`).toBe(ur.length);
            }
            if (e.kind === 'listen') {
              expect(new Set(e.options.map(key)).size, `${e.id} meanings`).toBe(e.options.length);
              if (e.optionEmoji) expect(new Set(e.optionEmoji).size, `${e.id} pictures`).toBe(e.options.length);
              if (e.optionUrdu) expect(new Set(e.optionUrdu.map(normalizeUrdu)).size, `${e.id} Urdu`).toBe(e.options.length);
            }
          }
        }
      }
    });
  });

  it('never asks "How do you say ...?" about a word spelt like its English (bus, charger, TV)', () => {
    const giveaway = (e: Exercise) =>
      e.kind === 'mcq' && !e.isNew && e.prompt.startsWith('How do you say') && !!e.phrase && sameAsEnglish(e.phrase);
    let loanLessons = 0;
    wordLessons.forEach((l, i) => {
      if (l.phrases.some(sameAsEnglish)) loanLessons++;
      for (const pace of ['steady', 'relaxed', 'fast'] as const) {
        for (const seed of SEEDS) for (const e of withCallback(i, { pace, seed })) expect(giveaway(e), `${l.id} ${pace} ${seed}: ${e.id}`).toBe(false);
      }
    });
    expect(loanLessons).toBeGreaterThan(0); // the course has such words, so the check means something
    for (const u of course.units.filter((x) => x.lessons.some((l) => l.kind === 'words'))) {
      for (const seed of SEEDS) for (const e of buildUnitReview(u, { gender: 'masculine', name: 'Ali', seed })) expect(giveaway(e), `${u.id} ${seed}: ${e.id}`).toBe(false);
    }
  });

  it('bas and bus are never offered side by side', () => {
    const bas: Phrase = { id: 'v-bas', roman: 'bas', urdu: 'بس', en: 'enough', emoji: '✋', kind: 'word' };
    const bus: Phrase = { id: 'v-bus', roman: 'bus', urdu: 'بس', en: 'bus', emoji: '🚌', kind: 'word' };
    const tea: Phrase = { id: 'v-chai', roman: 'chai', urdu: 'چائے', en: 'tea', emoji: '🍵', kind: 'word' };
    const lesson: Lesson = { id: 'wz', title: '', objective: '', kind: 'words', phrases: [tea, bus, { ...tea, id: 'v-x', roman: 'doodh', urdu: 'دودھ', en: 'milk', emoji: '🥛' }] };
    for (let seed = 0; seed < 30; seed++) {
      for (const e of buildWordLesson(lesson, { gender: 'masculine', name: '', seed, earlier: [bas], review: [bas] })) {
        if (e.kind === 'mcq') expect(e.options.filter((o) => o.urdu === 'بس').length, e.id).toBeLessThanOrEqual(1);
        if (e.kind === 'listen') expect((e.optionUrdu ?? []).filter((u) => u === 'بس').length, e.id).toBeLessThanOrEqual(1);
      }
    }
  });

  it(`the first-ever lesson (cap ${FIRST_LESSON_CAP}) is eleven steps: learn, work out, hear every word, pair, say two`, () => {
    expect(FIRST_LESSON_CAP).toBe(11);
    for (const seed of SEEDS) {
      const first = wordLessons[0];
      const ex = buildWordLesson(first, { gender: 'masculine', name: '', seed, cap: FIRST_LESSON_CAP });
      expect(ex.map(kindOf)).toEqual(['intro', 'mcq(isNew)', 'listen', 'mcq(isNew)', 'listen', 'mcq(isNew)', 'listen', 'match', 'listen', 'say', 'say']);
      // every word is heard and recognised; two different words are said
      for (const w of first.phrases) {
        const on = ex.filter((e) => checks(e).includes(w.id));
        expect(on.some((e) => e.kind === 'listen'), w.id).toBe(true);
        expect(on.some((e) => e.kind === 'mcq' || e.kind === 'match'), w.id).toBe(true);
      }
      const said = ex.slice(-2).map((e) => (e.kind === 'say' ? e.phrase.id : ''));
      expect(new Set(said).size).toBe(2);
      for (const s of said) expect(first.phrases.map((p) => p.id)).toContain(s);
    }
    // any lesson in the short form keeps every word checked at least twice
    wordLessons.forEach((l, i) => {
      const ex = wordLesson(i, { cap: FIRST_LESSON_CAP });
      expect(ex.length, l.id).toBeLessThanOrEqual(FIRST_LESSON_CAP);
      for (const w of l.phrases) expect(ex.filter((e) => checks(e).includes(w.id)).length, `${l.id}:${w.id}`).toBeGreaterThanOrEqual(2);
    });
  });

  it('tap what you hear: the answer is the line, word for word, and every word is a tile', () => {
    let built = 0;
    wordLessons.forEach((l, i) => {
      // A learner with nothing missed (no callback): a lesson of four words and no tip has room for it.
      const ex = wordLesson(i);
      for (const e of ex) {
        if (e.kind !== 'listenTap') continue;
        built++;
        expect(e.id, l.id).toContain(':tap:');
        expect(e.answer).toEqual(romanWords(e.roman));
        expect(e.answer.length).toBeGreaterThanOrEqual(2);
        expect(e.answer.length).toBeLessThanOrEqual(5);
        const left = [...e.tokens];
        for (const a of e.answer) {
          const k = left.indexOf(a);
          expect(k, `${e.id}: ${a}`).toBeGreaterThanOrEqual(0);
          left.splice(k, 1);
        }
        expect(left.length, e.id).toBeGreaterThanOrEqual(2);
        expect(left.length, e.id).toBeLessThanOrEqual(3);
        expect(e.tokenUrdu?.length, e.id).toBe(e.tokens.length);
        expect(e.en.length, e.id).toBeGreaterThan(0);
      }
    });
    const roomy = wordLessons.filter((l) => l.phrases.length <= 4 && !(l.tips ?? []).length).length;
    expect(roomy).toBeGreaterThan(10);
    expect(built).toBeGreaterThanOrEqual(Math.floor(roomy * 0.8));
  });

  it('every word-pair lesson asks "what does this mean?" with English tiles', () => {
    const wp1 = course.units.find((u) => u.id === 'wp1')!;
    for (const l of wp1.lessons) {
      const i = wordLessons.indexOf(l);
      for (const seed of SEEDS) {
        const mean = withCallback(i, { seed }).filter((e): e is Extract<Exercise, { kind: 'tapMeaning' }> => e.kind === 'tapMeaning');
        // A lesson of five word pairs has no room for it at a steady pace (every pair is heard, paired and said).
        if (l.phrases.length > 4) {
          expect(mean.length, `${l.id} seed ${seed}`).toBeLessThanOrEqual(1);
          continue;
        }
        expect(mean.length, `${l.id} seed ${seed}`).toBe(1);
        const m = mean[0];
        expect(m.id).toContain(':mean:');
        for (const w of m.answers[0]) expect(m.tokens).toContain(w);
        expect(m.tokens.length - m.answers[0].length).toBeGreaterThanOrEqual(2);
        expect(m.tokens.length - m.answers[0].length).toBeLessThanOrEqual(4);
      }
    }
  });

  it('relaxed: Leni introduces every word, no working out, no recall tiles; fast: one harder step before the says', () => {
    wordLessons.forEach((l, i) => {
      const relaxed = withCallback(i, { pace: 'relaxed' });
      expect(relaxed.length, l.id).toBeLessThanOrEqual(20);
      expect(relaxed.filter((e) => e.kind === 'intro').length, l.id).toBe(l.phrases.length);
      expect(relaxed.some((e) => (e.kind === 'mcq' && e.isNew) || e.id.includes(':assist:') || e.kind === 'listenTap'), l.id).toBe(false);

      const fast = withCallback(i, { pace: 'fast' });
      expect(fast.length, l.id).toBeLessThanOrEqual(19);
      const stretch = fast.filter(isStretch);
      const first = (l.exercises ?? []).find((a) => a.type === 'complete');
      const reply = first && first.type === 'complete' ? first.options[first.answer].roman : '';
      const multi = romanWords(reply).length >= 2 || l.phrases.some((p) => romanWords(p.roman).length >= 2);
      expect(stretch.length, l.id).toBe(multi ? 1 : 0);
      if (stretch.length) {
        expect(stretch[0].kind, l.id).toBe('order');
        // straight before the says (one per new word)
        expect(fast.indexOf(stretch[0]), l.id).toBe(fast.length - l.phrases.length - 1);
      }
      expect(withCallback(i).some(isStretch), l.id).toBe(false);
    });
  });

  it("includes the lesson's first exchange always and the second when there is room", () => {
    wordLessons.forEach((l, i) => {
      const authored = (l.exercises ?? []).filter((e) => e.type === 'complete');
      const ex = withCallback(i);
      if (authored.length) expect(ex.some((e) => e.id === authored[0].id), l.id).toBe(true);
      expect(ex.filter((e) => e.kind === 'complete').length, l.id).toBeLessThanOrEqual(2);
    });
  });

  it('the callback word from last time opens the lesson, by ear, with picture cards of earlier words', () => {
    const cb = wordLessons[0].phrases[1];
    const ex = wordLesson(1, { callback: cb });
    expect(ex[0].kind).toBe('listen');
    expect(ex[0].kind === 'listen' && ex[0].phrase.id).toBe(cb.id);
    expect(ex[0].id).toContain(':warm:');
    expect(ex[0].kind === 'listen' && ex[0].optionEmoji?.length).toBeGreaterThan(1);
  });

  it('lists the audio each step needs (for warming the cache)', () => {
    for (const i of [0, 1, wordLessons.length - 1]) {
      const ex = withCallback(i);
      const items = ex.flatMap((e) => exerciseAudio(e, { gender: 'masculine', name: 'Ali', host: 'bilal' }));
      expect(items.length).toBeGreaterThan(0);
      for (const p of wordLessons[i].phrases) expect(items.some((x) => x.urdu === p.urdu), p.id).toBe(true);
      const tap = ex.find((e) => e.kind === 'listenTap');
      if (tap && tap.kind === 'listenTap') expect(exerciseAudio(tap, { gender: 'masculine', name: '', host: 'bilal' })[0]).toMatchObject({ urdu: tap.urdu, voice: 'bilal' });
    }
  });

  it('exercises stay plain data (a lesson in progress can be saved)', () => {
    wordLessons.forEach((_l, i) => {
      const ex = withCallback(i, { pace: 'fast' });
      expect(JSON.parse(JSON.stringify(ex))).toEqual(ex);
    });
  });
});

describe('unit review', () => {
  const wordUnits = course.units.filter((u) => u.lessons.some((l) => l.kind === 'words'));

  it('12-14 graded steps for every word unit, only over that unit\'s words', () => {
    expect(wordUnits.length).toBeGreaterThan(0);
    for (const u of wordUnits) {
      const own = new Set(u.lessons.filter((l) => l.kind === 'words').flatMap((l) => l.phrases.map((p) => p.id)));
      for (const seed of SEEDS) {
        const ex = buildUnitReview(u, { gender: 'masculine', name: 'Ali', seed });
        expect(ex.length, `${u.id} ${seed}`).toBeGreaterThanOrEqual(12);
        expect(ex.length, `${u.id} ${seed}`).toBeLessThanOrEqual(14);
        expect(ex.every(isGraded), u.id).toBe(true);
        for (const e of ex) {
          expect(e.id.startsWith(`ur:${u.id}:`), e.id).toBe(true);
          for (const id of checks(e)) expect(own.has(id), `${e.id} checks ${id}`).toBe(true);
        }
        expect(ex.slice(-2).every((e) => e.kind === 'say'), u.id).toBe(true);
        expect(ex.filter((e) => e.kind === 'match').length, u.id).toBe(own.size >= 10 ? 2 : 1);
        expect(new Set(ex.map((e) => e.id)).size, u.id).toBe(ex.length);
      }
    }
  });

  it('asks the warm-up words first and can be limited to some lessons', () => {
    const u = wordUnits.find((x) => x.lessons.filter((l) => l.kind === 'words').length >= 2)!;
    const words = u.lessons.flatMap((l) => l.phrases);
    const warm = words[words.length - 1];
    const ex = buildUnitReview(u, { gender: 'masculine', name: '', seed: 5, warmup: [warm] });
    expect(checks(ex[0])).toContain(warm.id);
    const one = u.lessons.find((l) => l.kind === 'words')!;
    const only = buildUnitReview(u, { gender: 'masculine', name: '', seed: 5, lessonIds: [one.id] });
    const ids = new Set(one.phrases.map((p) => p.id));
    for (const e of only) for (const id of checks(e)) expect(ids.has(id), e.id).toBe(true);
    expect(buildUnitReview({ ...u, lessons: [{ ...one, phrases: one.phrases.slice(0, 3) }] }, { gender: 'masculine', name: '' })).toEqual([]);
  });
});

describe('sentence lessons build on words already known', () => {
  const b1 = idx.lessonById.get('b1')!;
  // Items are told apart by Urdu spelling and Roman together (main and mein share a spelling).
  const allKnown = new Set(wordLessons.flatMap((l) => l.phrases).map(sameItemKey));

  it('when every word is known: one quick check, the pattern before any build, at most 17 steps', () => {
    for (const seed of [1, 2, 3, 4]) {
      const ex = buildPatternLesson(b1, idx, { gender: 'masculine', name: 'Ali', seed, known: allKnown });
      expect(ex.length, `seed ${seed}`).toBeLessThanOrEqual(17);
      expect(ex.filter((e) => e.id.includes(':known:'))).toHaveLength(1);
      expect(ex.filter((e) => e.kind === 'intro')).toHaveLength(0);
      const pattern = ex.findIndex((e) => e.kind === 'pattern');
      const firstBuild = ex.findIndex((e) => e.id.includes(':build:') || (e.kind === 'say' && !e.id.includes(':warm:')));
      expect(pattern).toBeGreaterThanOrEqual(0);
      expect(pattern).toBeLessThan(firstBuild);
      // the middle "understand" check is English word tiles
      const mean = ex.filter((e) => e.kind === 'tapMeaning');
      expect(mean, `seed ${seed}`).toHaveLength(1);
      expect(mean[0].id).toContain(':mean:');
    }
    // a gentle pace keeps the listening check instead
    const relaxed = buildPatternLesson(b1, idx, { gender: 'masculine', name: 'Ali', seed: 1, known: allKnown, pace: 'relaxed' });
    expect(relaxed.some((e) => e.kind === 'tapMeaning')).toBe(false);
    expect(relaxed.length).toBeLessThanOrEqual(17);
  });
});

describe('mistakes are teaching moments', () => {
  const w1 = wordLesson(0);
  const w2 = withCallback(1);
  const picture = w1.find((e): e is Extract<Exercise, { kind: 'mcq' }> => e.kind === 'mcq' && e.id.includes(':picture:'))!;

  it('a missed picture check: Leni re-teaches the word, then asks again the other way round', () => {
    const [card, again] = reteach(picture);
    expect(card.kind).toBe('intro');
    expect(card.kind === 'intro' && card.phrase.id).toBe(picture.phraseIds[0]);
    expect(again.kind).toBe('listen');
    expect(again.id).not.toBe(picture.id);
    expect(again.kind === 'listen' && again.options[again.answer]).toBe(picture.options[picture.answer].en);
  });

  it('a missed listening check comes back as "how do you say…?"', () => {
    const listen = w1.find((e): e is Extract<Exercise, { kind: 'listen' }> => e.kind === 'listen')!;
    const [card, again] = reteach(listen);
    expect(card.kind).toBe('intro');
    expect(again.kind).toBe('mcq');
    expect(again.kind === 'mcq' && again.options[again.answer].roman).toBe(listen.optionRoman![listen.answer]);
  });

  it('other steps simply come back', () => {
    const say = w1.find((e) => e.kind === 'say')!;
    expect(reteach(say)).toEqual([{ ...say, id: `${say.id}:again` }]);
  });

  it('a missed new word: Leni teaches it, then it comes back by ear, still as picture cards', () => {
    const discover = w2.find((e): e is Extract<Exercise, { kind: 'mcq' }> => e.kind === 'mcq' && !!e.isNew)!;
    const [card, again] = reteach(discover);
    expect(card).toMatchObject({ kind: 'intro', id: `${discover.id}:reteach` });
    expect(card.kind === 'intro' && card.phrase.id).toBe(discover.phraseIds[0]);
    expect(again.kind).toBe('listen');
    expect(again.id).toBe(`${discover.id}:again`);
    if (again.kind !== 'listen') return;
    expect(again.optionEmoji).toEqual(discover.options.map((o) => o.emoji));
    expect(again.options[again.answer]).toBe(discover.options[discover.answer].en);
  });

  it('a missed hear-and-pick comes back as "how do you say…?" with the same pictures', () => {
    const hear = w2.find((e): e is Extract<Exercise, { kind: 'listen' }> => e.kind === 'listen' && e.id.includes(':hear:'))!;
    const [card, again] = reteach(hear);
    expect(card).toMatchObject({ kind: 'intro', id: `${hear.id}:reteach` });
    expect(again.kind).toBe('mcq');
    if (again.kind !== 'mcq') return;
    expect(again.id).toBe(`${hear.id}:again`);
    expect(again.options.map((o) => o.emoji)).toEqual(hear.optionEmoji);
    expect(again.options[again.answer].roman).toBe(hear.optionRoman![hear.answer]);
  });

  it('a missed tap-what-you-hear or what-does-this-mean is asked again as itself, with no card', () => {
    const tap = w2.find((e) => e.kind === 'listenTap')!;
    expect(reteach(tap)).toEqual([{ ...tap, id: `${tap.id}:again` }]);
    const p1 = withCallback(wordLessons.findIndex((l) => l.id === 'p1'));
    const mean = p1.find((e) => e.kind === 'tapMeaning')!;
    expect(reteach(mean)).toEqual([{ ...mean, id: `${mean.id}:again` }]);
  });

  it('the new steps are graded, counted as listening or reading, and name their answer', () => {
    expect(GRADED).toContain('listenTap');
    expect(GRADED).toContain('tapMeaning');
    const tap = w2.find((e) => e.kind === 'listenTap')!;
    const mean = withCallback(wordLessons.findIndex((l) => l.id === 'p1')).find((e) => e.kind === 'tapMeaning')!;
    expect(skillOf(tap)).toBe('listening');
    expect(skillOf(mean)).toBe('reading');
    expect(isGraded(tap) && isGraded(mean)).toBe(true);
    if (tap.kind === 'listenTap') expect(exerciseTarget(tap, 'masculine', '')).toEqual({ roman: tap.roman, en: tap.en });
    if (mean.kind === 'tapMeaning') expect(exerciseTarget(mean, 'masculine', '')).toEqual({ roman: mean.roman, en: mean.en });
  });

  it("Leni names what the chosen answer actually means", () => {
    const line = mistakeLine({ word: 'haan', en: 'yes', chosen: { roman: 'nahi', en: 'no' }, repeated: false, seed: 1 });
    expect(line).toContain('nahi');
    expect(line).toContain('"no"');
    expect(line).toContain('haan');
    expect(mistakeLine({ repeated: false, seed: 1 })).toBe(LINES.mistakeNoWord);
  });

  it('spoken praise only at streak milestones', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 13, 18].filter(isStreakMilestone)).toEqual([3, 5, 8, 13, 18]);
  });
});

describe("Leni's lines", () => {
  const ctx: TeacherCtx = { name: '', firstIntro: false, lessonKind: 'build', step: 3, total: 12, streak: 0, seed: 5, retry: false };
  const order = (answer: string[]): Exercise => ({ kind: 'order', id: 'b1:build:4', en: '', roman: answer.join(' '), urdu: '', tokens: answer, answer, phraseIds: [] });

  it('does not talk about the verb going last in a two-word build', () => {
    expect(teacherLine(order(['Main', 'khush']), ctx)).toBe(LINES.orderTwo);
    expect(teacherLine(order(['Main', 'theek', 'hoon']), ctx)).toBe(LINES.orderVerbLast);
  });

  it('is stable for the same seed and leaves out the name when there is none', () => {
    const ex = wordLesson(0);
    const a = ex.map((e) => teacherLine(e, { ...ctx, lessonKind: 'words', word: 'haan' }));
    const b = ex.map((e) => teacherLine(e, { ...ctx, lessonKind: 'words', word: 'haan' }));
    expect(a).toEqual(b);
    for (const t of a) expect(t).not.toMatch(/\{\w+\}/);
  });

  it('opens and closes lessons in English', () => {
    const w1 = wordLessons[0];
    expect(lessonOpening(w1, { name: '', seed: 1, firstLesson: true, daysAway: Infinity })).toBe(LINES.openFirst);
    expect(lessonOpening(w1, { name: '', seed: 1, firstLesson: false, daysAway: 4 })).toBe(LINES.openAway);
    expect(lessonOpening(w1, { name: '', seed: 1, firstLesson: false, daysAway: 0, callbackWord: 'nahi' })).toContain('nahi');
    expect(lessonClosing(w1, { hardest: 'Suniye', words: [] }, { name: '', seed: 1 })).toContain('Suniye');
  });

  it('does not welcome back a learner who has only taken the placement test', () => {
    const w1 = wordLessons[0];
    expect(lessonOpening(w1, { name: '', seed: 1, firstLesson: false, daysAway: Infinity })).not.toBe(LINES.openAway);
  });

  it('every listening line is a complete instruction', () => {
    for (const l of LINES.listen) expect(l).toMatch(/What did you hear\?/);
  });

  it('never tells the learner to use a verb root or a grammar word "with anyone"', () => {
    for (const id of ['w18', 'w19']) {
      const i = wordLessons.findIndex((l) => l.id === id);
      expect(i, id).toBeGreaterThanOrEqual(0);
      // Relaxed pace: Leni introduces every word, so every word's fallback line is checked.
      const intros = wordLesson(i, { pace: 'relaxed' }).filter((e) => e.kind === 'intro');
      expect(intros.length, id).toBeGreaterThan(0);
      for (const e of intros)
        for (let seed = 0; seed <= 20; seed++) {
          // No note on purpose: the hashed fallback is what must stay safe.
          const t = teacherLine(e, { ...ctx, lessonKind: 'words', seed, word: e.kind === 'intro' ? e.phrase.roman : '' });
          expect(t, `${e.id} seed ${seed}`).not.toContain('You can use');
        }
    }
  });

  it('says what to do on every new kind of step, in English', () => {
    const w = withCallback(1, { pace: 'fast' });
    const p1 = withCallback(wordLessons.findIndex((l) => l.id === 'p1'));
    const ur = buildUnitReview(course.units[0], { gender: 'masculine', name: '', seed: 2 });
    const pickOne = (list: Exercise[], f: (e: Exercise) => boolean) => list.find(f)!;
    const cases: [Exercise, readonly string[]][] = [
      [pickOne(w, (e) => e.id.includes(':discover:')), LINES.discover],
      [pickOne(w, (e) => e.id.includes(':hear:')), LINES.hear],
      [pickOne(w, (e) => e.id.includes(':assist:')), LINES.assist],
      [pickOne(w, (e) => e.id.includes(':tap:')), LINES.tap],
      [pickOne(p1, (e) => e.id.includes(':mean:')), LINES.mean],
      [pickOne(w, (e) => e.id.includes(':stretch:')), LINES.stretch],
    ];
    for (const [e, lines] of cases) {
      expect(e, String(lines[0])).toBeTruthy();
      expect(lines).toHaveLength(3);
      for (let seed = 0; seed < 6; seed++) expect(lines, e.id).toContain(teacherLine(e, { ...ctx, lessonKind: 'words', seed, step: 5 }));
    }
    expect(LINES.unitReview).toContain(teacherLine(ur[0], { ...ctx, lessonKind: 'review', step: 1 }));
    expect(LINES.unitReview).not.toContain(teacherLine(ur[1], { ...ctx, lessonKind: 'review', step: 2 }));
    for (const l of [...LINES.discover, ...LINES.hear, ...LINES.assist, ...LINES.tap, ...LINES.mean, ...LINES.stretch, ...LINES.unitReview]) {
      expect(l).toMatch(/^[\x20-\x7E’]+$/);
    }
  });

  it("speaks Urdu only through the seven fixed strings (contract K4)", () => {
    const src = readFileSync(join(__dirname, '..', 'src', 'lib', 'teacher.ts'), 'utf8');
    const urdu = new Set(src.match(/[؀-ۿ][؀-ۿ\s!،؟۔]*/g)?.map((s) => s.trim()) ?? []);
    const allowed = new Set([...[0, 1, 2, 3, 4].map((n) => praise(n).urdu), ENCOURAGE.urdu, FINALE.urdu]);
    expect(allowed.size).toBe(7);
    for (const s of urdu) expect([...allowed].some((a) => a.includes(s)), s).toBe(true);
  });
});

describe('pace follows how lessons go', () => {
  const withRecent = (accs: number[]): ProgressState => ({ ...initialState(), recent: accs.map((acc, i) => ({ id: `x${i}`, acc, on: today })) });

  it('gentler after tricky lessons, faster after easy ones', () => {
    expect(autoPace(initialState())).toBe('steady');
    expect(autoPace(withRecent([0.5, 0.6]))).toBe('relaxed');
    expect(autoPace(withRecent([0.95, 1]))).toBe('fast');
    expect(autoPace(withRecent([0.6, 0.9]))).toBe('steady');
    expect(autoPace(withRecent([0.2, 0.95, 0.95]))).toBe('fast'); // only the last two count
  });

  it('a pace picked by hand wins over auto', () => {
    const s = withRecent([0.5, 0.5]);
    expect(lessonPace(s)).toBe('relaxed');
    expect(lessonPace({ ...s, settings: { ...s.settings, paceAuto: false, pace: 'fast' } })).toBe('fast');
  });

  it('completing a lesson records its accuracy and the hardest phrase', () => {
    let s = initialState();
    s = completeLesson(s, 'w1', 0.5, today, { hardest: 'v-haan' }).state;
    expect(s.recent?.slice(-1)[0]).toEqual({ id: 'w1', acc: 0.5, on: today });
    expect(s.lastHardest).toEqual({ phraseId: 'v-haan', on: today });
    s = completeLesson(s, 'w2', 1, today, { hardest: null }).state;
    expect(s.lastHardest).toBeUndefined();
    for (let i = 0; i < 8; i++) s = completeLesson(s, `w${i}`, 1, today).state;
    expect(s.recent).toHaveLength(5);
  });

  it('the default daily goal is five minutes', () => {
    expect(DEFAULT_SETTINGS.dailyGoalMinutes).toBe(5);
  });
});

describe('old saves keep working', () => {
  const oldSave = {
    version: 1,
    xp: 340,
    lessons: { w1: { completedOn: '2026-10-01', bestAccuracy: 0.9, times: 2 } },
    cards: { 'v-haan': { id: 'v-haan', introducedOn: '2026-10-01', box: 2, correct: 3, incorrect: 1, streak: 2, due: '2026-10-05', recent: ['c', 'x', 'c'] } },
    settings: { learnerName: 'Sara', learnerGender: 'feminine', onboarded: true, learnStyle: 'listen', pace: 'fast', dailyGoalMinutes: 10 },
  };

  it('loads a version-1 save intact and fills in the new fields', () => {
    const s = migrate(JSON.parse(JSON.stringify(oldSave)));
    expect(s.version).toBe(1);
    expect(s.xp).toBe(340);
    expect(s.lessons.w1.times).toBe(2);
    expect(s.cards['v-haan'].box).toBe(2);
    expect(s.settings.learnerName).toBe('Sara');
    expect(s.settings.dailyGoalMinutes).toBe(10);
    expect(s.settings.genderAsked).toBe(true); // they chose in the old onboarding
    expect(s.settings.paceAuto).toBeUndefined(); // = auto
    expect(s.recent).toEqual([]);
    expect(lessonPace(s)).toBe('steady');
  });

  it('asks a learner who never finished onboarding', () => {
    expect(migrate({ version: 1, settings: { onboarded: false } }).settings.genderAsked).toBeUndefined();
  });

  it('lessons added to an earlier level later do not send a learner back down', () => {
    const added = new Set(['w26', 'w27', 'w28', 'w29', ...Array.from({ length: 18 }, (_, i) => 'w' + (30 + i))]);
    const throughB12 = course.units.filter((u) => u.level <= 3).flatMap((u) => u.lessons);
    expect(throughB12.some((l) => l.id === 'b12')).toBe(true);
    // the added lessons really sit in the earlier levels, so this test exercises the rule
    expect(throughB12.filter((l) => added.has(l.id)).length).toBe(added.size);
    const lessons: ProgressState['lessons'] = {};
    for (const l of throughB12) if (!added.has(l.id)) lessons[l.id] = { completedOn: '2026-10-01', bestAccuracy: 0.9, times: 1 };
    expect(currentLevel({ ...initialState(), lessons }, course)).toBeGreaterThanOrEqual(3);
    expect(currentLevel(initialState(), course)).toBe(0);
  });

  it('a learner who did every older lesson of levels 1-3 keeps levels 2 and 3 open', () => {
    const newer = new Set(Array.from({ length: 18 }, (_, i) => 'w' + (30 + i)));
    const lessons: ProgressState['lessons'] = {};
    for (const l of course.units.filter((u) => u.level <= 3).flatMap((u) => u.lessons))
      if (!newer.has(l.id)) lessons[l.id] = { completedOn: '2026-10-01', bestAccuracy: 0.9, times: 1 };
    const s = { ...initialState(), lessons };
    expect(levelUnlocked(2, s, course)).toBe(true);
    expect(levelUnlocked(3, s, course)).toBe(true);
  });

  it('a store on the same key reads it back', () => {
    expect(STORAGE_KEY).toBe('bolo-urdu:v1');
    const st = createStore(memoryAdapter(JSON.stringify(oldSave)));
    expect(st.getState().xp).toBe(340);
    expect(st.getState().settings.genderAsked).toBe(true);
  });
});

describe('resume a lesson part-way', () => {
  const kv = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
  };

  it('round-trips the queue, position and stats (Sets included)', () => {
    const store = kv();
    const stats = emptyStats();
    stats.graded = 6;
    stats.missed.add('v-nahi');
    stats.practiced.add('v-haan').add('v-nahi');
    stats.misses['v-nahi'] = 2;
    const queue = wordLesson(0).map((ex, i) => ({ ex, key: `k${i}`, retry: false }));
    saveSession({ key: 'lesson:w1', queue, pos: 8, stats: packStats(stats), combo: 2, savedAt: 1000 }, store);
    const back = loadSession<(typeof queue)[number]>('lesson:w1', { store, now: 2000 })!;
    expect(back.pos).toBe(8);
    expect(back.queue).toEqual(queue);
    const s = unpackStats(back.stats);
    expect(s.missed.has('v-nahi')).toBe(true);
    expect([...s.practiced].sort()).toEqual(['v-haan', 'v-nahi']);
    expect(s.misses['v-nahi']).toBe(2);
    expect(peekSession({ store, now: 2000 })?.key).toBe('lesson:w1');
    expect(loadSession('lesson:w2', { store, now: 2000 })).toBeNull();
  });

  it('forgets sessions older than 12 hours, and clears only its own key', () => {
    const store = kv();
    saveSession({ key: 'lesson:w1', queue: [1, 2, 3], pos: 1, stats: packStats(emptyStats()), combo: 0, savedAt: 0 }, store);
    expect(loadSession('lesson:w1', { store, now: 13 * 3600 * 1000 })).toBeNull();
    expect(loadSession('lesson:w1', { store, now: 11 * 3600 * 1000 })).not.toBeNull();
    clearSession('lesson:w2', store);
    expect(loadSession('lesson:w1', { store, now: 1 })).not.toBeNull();
    clearSession('lesson:w1', store);
    expect(loadSession('lesson:w1', { store, now: 1 })).toBeNull();
  });
});

describe('only what has been taught is offered', () => {
  const fresh = initialState();
  const meet = (s: ProgressState, ps: Phrase[]) => ps.reduce((st, p) => recordAnswer(st, { phraseIds: [p.id], correct: true, firstTry: true }, today), s);

  it('a brand-new learner is offered no role-play, question or passage', () => {
    for (const c of course.conversations) expect(conversationUnlocked(c, fresh, idx, course), c.id).toBe(false);
    for (const q of course.speaking.questions) expect(levelUnlocked(q.level, fresh, course), q.id).toBe(false);
    for (const p of course.speaking.passages) expect(levelUnlocked(p.level, fresh, course), p.id).toBe(false);
    for (const u of course.units) expect(unitTestOffered(u, fresh), u.id).toBe(false);
    expect(unlockHint(4, fresh, course)).toMatch(/^Unlocks after the lessons? “/);
  });

  it('nothing above level 3 opens while the learner is in the first levels', () => {
    let s = fresh;
    for (const l of course.units.filter((u) => u.level <= 2).flatMap((u) => u.lessons)) s = completeLesson(s, l.id, 1, today).state;
    for (const c of course.conversations.filter((x) => x.level > 3 && !idx.lessons.some((l) => l.roleplayId === x.id && s.lessons[l.id])))
      expect(conversationUnlocked(c, s, idx, course), c.id).toBe(false);
    expect(levelUnlocked(4, s, course)).toBe(false);
  });

  it('a role-play opens after the lesson that practises it', () => {
    const lesson = idx.lessons.find((l) => l.roleplayId)!;
    const sc = course.conversations.find((c) => c.id === lesson.roleplayId)!;
    expect(conversationUnlocked(sc, fresh, idx, course)).toBe(false);
    expect(conversationUnlocked(sc, completeLesson(fresh, lesson.id, 0.8, today).state, idx, course)).toBe(true);
  });

  it('the daily challenge waits for three words, then falls back to the newest ones', () => {
    const w1 = wordLessons[0].phrases;
    expect(dailyChallengeTheme(course, meet(fresh, w1.slice(0, 2)), idx, today)).toBeNull();
    const t = dailyChallengeTheme(course, meet(fresh, w1), idx, today)!;
    expect(t.id).toBe('newest');
    expect(t.phraseIds.length).toBeGreaterThanOrEqual(3);
    for (const id of t.phraseIds) expect(w1.map((p) => p.id)).toContain(id);
  });

  it('unit tests appear once a lesson of the unit is done', () => {
    const u = course.units[0];
    expect(unitTestOffered(u, completeLesson(fresh, u.lessons[0].id, 1, today).state)).toBe(true);
  });
});

describe('feminine forms', () => {
  it('uses the feminine form for a woman when there is one, otherwise the shared one', () => {
    const line = { roman: 'Main thak gaya hoon.', urdu: 'میں تھک گیا ہوں۔', f: { roman: 'Main thak gayi hoon.', urdu: 'میں تھک گئی ہوں۔' } };
    expect(forGender(line, true).roman).toBe('Main thak gayi hoon.');
    expect(forGender(line, false).roman).toBe('Main thak gaya hoon.');
    expect(forGender({ roman: 'Shukriya', urdu: 'شکریہ' }, true).roman).toBe('Shukriya');
  });
});
