// Sentence lessons make the learner CHOOSE the form the pattern teaches (hoon / hai / hain,
// mera / meri, ka / ki / ke, raha / rahi, pi / piya, tha / thi ...), not only say it and mark
// themselves. Each sentence lesson carries two gap questions; the builder asks them after the
// sentences and before the conversation, and a wrong pick is explained and asked again.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';
import { buildPatternLesson, exerciseTarget, isGraded, lessonSittings, PATTERN_FORMS, reteach, SITTING_CAP, type Exercise } from '../src/lib/exercises';
import { sameItemKey } from '../src/lib/review';
import type { Pace } from '../src/lib/progress';

const base = join(__dirname, '..', 'public', 'content');
const { course } = await loadCourse(async (p) => JSON.parse(readFileSync(join(base, p), 'utf8')));
const idx = buildIndexes(course);
const builds = idx.lessons.filter((l) => l.kind === 'build');
const fillsOf = (l: (typeof builds)[number]) => (l.exercises ?? []).filter((e) => e.type === 'fill');
const PACES: Pace[] = ['steady', 'relaxed', 'fast'];
const isSentence = (e: Exercise) => (e.kind === 'order' && e.id.includes(':build:')) || (e.kind === 'say' && e.id.includes(':say:'));

describe('sentence lessons: the form is chosen, not only said', () => {
  it('there are sentence lessons, and each has two well-formed gap questions on its own words', () => {
    expect(builds.length).toBeGreaterThanOrEqual(15);
    for (const l of builds) {
      const fills = fillsOf(l);
      expect(fills, l.id).toHaveLength(PATTERN_FORMS);
      const own = new Set(l.phrases.map((p) => p.id));
      for (const f of fills) {
        if (f.type !== 'fill') continue;
        const where = `${l.id} ${f.id}`;
        expect(f.roman.split('___'), where).toHaveLength(2);
        expect(f.urdu.split('___'), where).toHaveLength(2);
        expect(f.options, where).toHaveLength(3);
        expect(new Set(f.options.map((o) => o.toLowerCase())).size, where).toBe(3);
        expect(f.answer, where).toBeGreaterThanOrEqual(0);
        expect(f.answer, where).toBeLessThan(3);
        // The explanation teaches: it names the right form.
        expect(f.explain.length, where).toBeGreaterThan(30);
        expect(f.explain.toLowerCase(), where).toContain(f.options[f.answer].toLowerCase());
        for (const id of f.phraseIds ?? []) expect(own.has(id), `${where}: ${id} is a word of the lesson`).toBe(true);
      }
      // The two questions are about different forms.
      const answers = fills.map((f) => (f.type === 'fill' ? f.options[f.answer].toLowerCase() : ''));
      expect(new Set(answers).size, l.id).toBe(fills.length);
    }
  });

  it('the gap questions do not always put the right form first', () => {
    const at = [0, 0, 0];
    for (const l of builds) for (const f of fillsOf(l)) if (f.type === 'fill') at[f.answer]++;
    for (const n of at) expect(n).toBeGreaterThanOrEqual(6);
  });

  it('every sentence lesson asks them: after the pattern and at least three sentences, before the conversation is spoken; never in a part that is not the last', () => {
    const everything = new Set(idx.allPhrases.map(sameItemKey));
    for (const l of builds)
      for (const pace of PACES)
        for (const known of [new Set<string>(), everything])
          for (const seed of [1, 2, 3]) {
            const of = lessonSittings(l, { known, name: 'Sam' });
            const where = `${l.id} ${pace} ${known.size ? 'knows the words' : 'new learner'} seed ${seed}`;
            const last = buildPatternLesson(l, idx, { gender: 'masculine', name: 'Sam', seed, pace, known, part: of, parts: of, prev: of > 1 ? l.phrases.slice(0, 5) : [] });
            expect(last.length, where).toBeLessThanOrEqual(SITTING_CAP);
            const fills = last.filter((e) => e.kind === 'fill');
            expect(fills.length, where).toBeGreaterThanOrEqual(1);
            expect(fills.length, where).toBeLessThanOrEqual(PATTERN_FORMS);
            for (const f of fills) expect(isGraded(f), where).toBe(true);
            const first = last.indexOf(fills[0]);
            expect(first, where).toBeGreaterThan(last.findIndex((e) => e.kind === 'pattern'));
            expect(last.slice(0, first).filter(isSentence).length, where).toBeGreaterThanOrEqual(3);
            const speak = last.findIndex((e) => e.kind === 'dialogue' && e.mode === 'speak');
            if (speak >= 0) expect(last.indexOf(fills[fills.length - 1]), where).toBeLessThan(speak);
            // the lesson still ends on a sentence said from memory
            expect(last[last.length - 1].kind, where).toBe('say');
            if (of > 1) {
              const part1 = buildPatternLesson(l, idx, { gender: 'masculine', name: 'Sam', seed, pace, known, part: 1, parts: of });
              expect(part1.filter((e) => e.kind === 'fill'), where).toHaveLength(0);
            }
          }
  });

  it('a lesson with room asks both; most lessons do', () => {
    let both = 0;
    for (const l of builds) {
      const of = lessonSittings(l, { known: new Set(), name: 'Sam' });
      const last = buildPatternLesson(l, idx, { gender: 'feminine', name: 'Sam', seed: 5, pace: 'steady', known: new Set(), part: of, parts: of, prev: of > 1 ? l.phrases.slice(0, 5) : [] });
      if (last.filter((e) => e.kind === 'fill').length === PATTERN_FORMS) both++;
    }
    expect(both).toBeGreaterThanOrEqual(builds.length - 3);
  });

  it('a wrong pick is a teaching moment: the whole right sentence is shown, the question comes back, and the form goes to review', () => {
    const b3 = builds.find((l) => l.id === 'b3')!;
    const ex = buildPatternLesson(b3, idx, { gender: 'masculine', name: 'Sam', seed: 1, pace: 'steady', known: new Set(), part: 1, parts: 1 }).filter((e) => e.kind === 'fill');
    const meri = ex.find((e) => e.kind === 'fill' && e.options[e.answer] === 'meri');
    expect(meri).toBeTruthy();
    if (meri?.kind !== 'fill') return;
    expect(exerciseTarget(meri, 'masculine', 'Sam')).toEqual({ roman: 'Yeh meri behen hai.', en: 'This is my sister.' });
    expect(meri.options).toContain('mera');
    expect(meri.explain).toMatch(/feminine/);
    expect(meri.phraseIds).toEqual(['w-meri']);
    const again = reteach(meri);
    expect(again).toHaveLength(1);
    expect(again[0].kind).toBe('fill');
    expect(again[0].id).toBe(`${meri.id}:again`);
  });

  it('the forms that matter most each have a gap question', () => {
    const answers = new Set(builds.flatMap((l) => fillsOf(l).map((f) => (f.type === 'fill' ? f.options[f.answer].toLowerCase() : ''))));
    for (const form of ['hoon', 'hain', 'meri', 'ka', 'ke', 'ko', 'mujhe', 'maine', 'mere', 'se', 'rahi', 'rehti', 'pi', 'tha', 'thi', 'sakte', 'jaana', 'jayenge', 'kya', 'nahi']) expect(answers.has(form), form).toBe(true);
  });

  it('rehta and rehti are glossed by who lives there, not by who is speaking', () => {
    for (const id of ['w-rehta', 'w-rehti']) {
      const p = idx.phraseById.get(id)!;
      expect(p.en).not.toMatch(/speaking/);
      expect(p.note ?? '').toMatch(/Mera bhai|Meri behen/);
    }
  });
});
