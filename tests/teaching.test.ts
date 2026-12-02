// The teacher-led lesson engine over the real course: lesson shape, mistakes as teaching,
// Leni's lines, adaptive pace, resume, unlock rules and old saves.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';
import {
  buildPatternLesson,
  buildWordLesson,
  exerciseAudio,
  forGender,
  isGraded,
  reteach,
  WORD_LESSON_CAP,
  type Exercise,
} from '../src/lib/exercises';
import { autoPace, completeLesson, DEFAULT_SETTINGS, initialState, lessonPace, migrate, recordAnswer, type ProgressState } from '../src/lib/progress';
import { clearSession, emptyStats, loadSession, packStats, peekSession, saveSession, unpackStats } from '../src/lib/resume';
import { ENCOURAGE, FINALE, isStreakMilestone, lessonClosing, lessonOpening, LINES, mistakeLine, praise, teacherLine, type TeacherCtx } from '../src/lib/teacher';
import { currentLevel } from '../src/lib/testing';
import { normalizeUrdu } from '../src/lib/text';
import { conversationUnlocked, dailyChallengeTheme, levelUnlocked, unitTestOffered, unlockHint } from '../src/lib/unlock';
import { createStore, memoryAdapter, STORAGE_KEY } from '../src/state/store';
import type { Lesson, Phrase } from '../src/types';

const today = '2026-11-02';
const base = join(__dirname, '..', 'public', 'content');
const { course } = await loadCourse(async (p) => JSON.parse(readFileSync(join(base, p), 'utf8')));
const idx = buildIndexes(course);
const wordLessons = idx.lessons.filter((l) => l.kind === 'words');

/** The phrases an exercise checks (graded exercises only). */
const checks = (e: Exercise): string[] => {
  if (!isGraded(e)) return [];
  const ids = 'phraseIds' in e ? [...e.phraseIds] : [];
  if ((e.kind === 'listen' || e.kind === 'say' || e.kind === 'translate') && !ids.includes(e.phrase.id)) ids.push(e.phrase.id);
  return ids;
};

function wordLesson(i: number, extra: Partial<Parameters<typeof buildWordLesson>[1]> = {}) {
  const l = wordLessons[i];
  const earlier = wordLessons.slice(0, i).flatMap((x) => x.phrases);
  return buildWordLesson(l, { gender: 'masculine', name: 'Ali', seed: 11, earlier, review: earlier.slice(-3), allowTyping: i >= 3, ...extra });
}

describe('word lessons: taught like a class', () => {
  it('opens with the first new word, then checks it with pictures within two steps', () => {
    wordLessons.forEach((l, i) => {
      const ex = wordLesson(i);
      expect(ex[0].kind, l.id).toBe('intro');
      for (const w of l.phrases) {
        const at = ex.findIndex((e) => e.kind === 'intro' && e.phrase.id === w.id);
        expect(at, `${l.id}:${w.id} intro`).toBeGreaterThanOrEqual(0);
        const picture = ex.findIndex((e, k) => k > at && e.kind === 'mcq' && e.id.includes(':picture:') && e.phraseIds[0] === w.id);
        expect(picture - at, `${l.id}:${w.id} picture check`).toBeGreaterThan(0);
        expect(picture - at, `${l.id}:${w.id} picture check`).toBeLessThanOrEqual(2);
      }
    });
  });

  it('checks every new word at least three times and ends with the learner saying the words', () => {
    wordLessons.forEach((l, i) => {
      for (const variant of [{}, { pace: 'fast' as const }, { pace: 'relaxed' as const }]) {
        const ex = wordLesson(i, variant);
        for (const w of l.phrases) {
          const times = ex.filter((e) => checks(e).includes(w.id)).length;
          expect(times, `${l.id}:${w.id} graded checks`).toBeGreaterThanOrEqual(3);
        }
        const finals = Math.min(l.phrases.length, 4);
        const tail = ex.slice(-finals);
        expect(
          tail.every((e) => e.kind === 'say'),
          `${l.id} ends with ${finals} says`,
        ).toBe(true);
        expect(new Set(tail.map((e) => (e.kind === 'say' ? e.phrase.id : ''))).size, l.id).toBe(finals);
      }
    });
  });

  it(`never runs longer than ${WORD_LESSON_CAP} steps, whatever the options`, () => {
    wordLessons.forEach((l, i) => {
      const callback = i > 0 ? wordLessons[i - 1].phrases[0] : undefined;
      for (const variant of [{}, { callback }, { pace: 'fast' as const, allowTyping: true }, { pace: 'relaxed' as const, callback }]) {
        expect(wordLesson(i, variant).length, `${l.id} ${JSON.stringify(Object.keys(variant))}`).toBeLessThanOrEqual(WORD_LESSON_CAP);
      }
    });
  });

  it('the very first lesson is about twenty steps: four words, a match, the exchanges, four says', () => {
    const ex = wordLesson(0);
    expect(ex.length).toBeGreaterThanOrEqual(16);
    expect(ex.length).toBeLessThanOrEqual(WORD_LESSON_CAP);
    expect(ex.filter((e) => e.kind === 'intro')).toHaveLength(wordLessons[0].phrases.length);
    expect(ex.filter((e) => e.kind === 'match')).toHaveLength(1);
    expect(ex.filter((e) => e.kind === 'say')).toHaveLength(Math.min(4, wordLessons[0].phrases.length));
  });

  it("includes the lesson's authored exchanges (up to two) when it has them", () => {
    wordLessons.forEach((l, i) => {
      const authored = (l.exercises ?? []).filter((e) => e.type === 'complete' || e.type === 'order');
      const ex = wordLesson(i);
      const included = authored.filter((a) => ex.some((e) => e.id === a.id));
      expect(included.length, l.id).toBe(Math.min(2, authored.length));
    });
    // and a lesson without any still gets a small build step from its multi-word items, or none at all
    const bare: Lesson = { ...wordLessons[0], exercises: [] };
    expect(buildWordLesson(bare, { gender: 'masculine', name: '', seed: 3 }).some((e) => e.kind === 'complete')).toBe(false);
  });

  it('never offers a picture option that shows the same emoji as the answer', () => {
    wordLessons.forEach((_l, i) => {
      for (const seed of [1, 2, 3]) {
        for (const e of wordLesson(i, { seed })) {
          if (e.kind !== 'mcq' || !e.id.includes(':picture:')) continue;
          const right = e.options[e.answer];
          e.options.forEach((o, k) => k !== e.answer && expect(o.emoji && o.emoji === right.emoji, `${e.id} option ${o.label}`).toBeFalsy());
        }
      }
    });
  });

  it('the callback word from last time opens the lesson, by ear', () => {
    const cb = wordLessons[0].phrases[1];
    const ex = wordLesson(1, { callback: cb });
    expect(ex[0].kind).toBe('listen');
    expect(ex[0].kind === 'listen' && ex[0].phrase.id).toBe(cb.id);
  });

  it('lists the audio each step needs (for warming the cache)', () => {
    const ex = wordLesson(0);
    const items = ex.flatMap((e) => exerciseAudio(e, { gender: 'masculine', name: 'Ali' }));
    expect(items.length).toBeGreaterThan(0);
    for (const p of wordLessons[0].phrases) expect(items.some((x) => x.urdu === p.urdu), p.id).toBe(true);
  });
});

describe('sentence lessons build on words already known', () => {
  const b1 = idx.lessonById.get('b1')!;
  const allKnown = new Set(wordLessons.flatMap((l) => l.phrases).map((p) => normalizeUrdu(p.urdu)));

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
    }
  });
});

describe('mistakes are teaching moments', () => {
  const w1 = wordLesson(0);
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
      const intros = wordLesson(i).filter((e) => e.kind === 'intro');
      expect(intros.length, id).toBeGreaterThan(0);
      for (const e of intros)
        for (let seed = 0; seed <= 20; seed++) {
          // No note on purpose: the hashed fallback is what must stay safe.
          const t = teacherLine(e, { ...ctx, lessonKind: 'words', seed, word: e.kind === 'intro' ? e.phrase.roman : '' });
          expect(t, `${e.id} seed ${seed}`).not.toContain('You can use');
        }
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
    const added = new Set(['w26', 'w27', 'w28', 'w29']);
    const throughB12 = course.units.filter((u) => u.level <= 3).flatMap((u) => u.lessons);
    expect(throughB12.some((l) => l.id === 'b12')).toBe(true);
    const lessons: ProgressState['lessons'] = {};
    for (const l of throughB12) if (!added.has(l.id)) lessons[l.id] = { completedOn: '2026-10-01', bestAccuracy: 0.9, times: 1 };
    expect(currentLevel({ ...initialState(), lessons }, course)).toBeGreaterThanOrEqual(3);
    expect(currentLevel(initialState(), course)).toBe(0);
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
