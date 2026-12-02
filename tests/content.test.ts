import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';

const base = join(__dirname, '..', 'public', 'content');
const fsFetcher = async (p: string) => JSON.parse(readFileSync(join(base, p), 'utf8'));

describe('curriculum content', () => {
  it('loads and validates every content file with no issues', async () => {
    const { course, issues } = await loadCourse(fsFetcher);
    expect(issues).toEqual([]);
    expect(course.levels).toHaveLength(6);
    // Every level has at least one unit
    for (const lvl of course.levels) expect(course.units.some((u) => u.level === lvl.id)).toBe(true);
  });

  it('meets the minimum curriculum size (≥6 units, 3 lessons each, 8–12 items per lesson)', async () => {
    const { course } = await loadCourse(fsFetcher);
    expect(course.units.length).toBeGreaterThanOrEqual(6);
    for (const u of course.units) {
      expect(u.lessons.length).toBeGreaterThanOrEqual(3);
      for (const l of u.lessons) {
        if (l.kind === 'words') {
          // Word lessons: a few words at a time, each with a picture
          expect(l.phrases.length, l.id).toBeGreaterThanOrEqual(3);
          expect(l.phrases.length, l.id).toBeLessThanOrEqual(5);
          for (const p of l.phrases) expect(p.emoji, p.id).toBeTruthy();
          continue;
        }
        if (l.kind === 'build') {
          // Building Blocks: a handful of words, one pattern, many sentences
          expect(l.phrases.length, l.id).toBeGreaterThanOrEqual(6);
          expect(l.builds!.length, l.id).toBeGreaterThanOrEqual(8);
          expect(l.pattern, l.id).toBeDefined();
          continue;
        }
        expect(l.phrases.length, l.id).toBeGreaterThanOrEqual(8);
        expect(l.phrases.length, l.id).toBeLessThanOrEqual(12);
      }
    }
  });

  it('contains the "Introducing Yourself" lesson with its core phrases and exercise types', async () => {
    const { course } = await loadCourse(fsFetcher);
    const idx = buildIndexes(course);
    const lesson = idx.lessons.find((l) => l.title === 'Introducing Yourself');
    expect(lesson).toBeDefined();
    const romans = lesson!.phrases.map((p) => p.roman);
    for (const r of [
      'Suniye',
      'Ji, boliye',
      'Aap ka naam kya hai?',
      'Mera naam {name} hai.',
      'Aap kaise hain?',
      'Main theek hoon.',
      'Aap sunayein?',
      'Aap se mil kar khushi hui.',
    ])
      expect(romans).toContain(r);
    const types = new Set(lesson!.exercises!.map((e) => e.type));
    for (const t of ['complete', 'order', 'spokenQA', 'readAloud']) expect(types.has(t as never)).toBe(true);
    expect(lesson!.roleplayId).toBeDefined();
  });

  it('has at least 11 conversation scenarios and pronunciation drills', async () => {
    const { course } = await loadCourse(fsFetcher);
    expect(course.conversations.length).toBeGreaterThanOrEqual(11);
    expect(course.pronunciation.length).toBeGreaterThanOrEqual(8);
    expect(course.speaking.questions.length).toBeGreaterThanOrEqual(10);
    expect(course.speaking.passages.length).toBeGreaterThanOrEqual(6);
  });

  it('reports invalid content instead of crashing', async () => {
    const bad = async (p: string) => {
      if (p === 'units/u1-greetings.json')
        return { id: 'u1', level: 1, title: 'x', lessons: [{ id: 'l', title: 't', objective: 'o', phrases: [{ id: 'p', en: 'x', roman: 'abc', urdu: 'not urdu' }] }] };
      return fsFetcher(p);
    };
    const { issues } = await loadCourse(bad);
    expect(issues.some((i) => i.includes('urdu must contain Urdu script'))).toBe(true);
  });
});

describe('characters, story and guidebooks', () => {
  it('every unit has a host and guidebook, every conversation partner is a real character', async () => {
    const { course } = await loadCourse(fsFetcher);
    const ids = new Set(course.characters.map((c) => c.id));
    expect(ids.has('leni')).toBe(true);
    expect(course.story?.title).toBeTruthy();
    const idx = buildIndexes(course);
    for (const u of course.units) {
      expect(ids.has(u.host!), u.id).toBe(true);
      expect(u.guide!.length, u.id).toBeGreaterThanOrEqual(3);
      for (const g of u.guide!) for (const ex of g.examples) expect(idx.phraseById.has(ex), `${u.id}: ${ex}`).toBe(true);
      for (const l of u.lessons) if (l.dialogue) expect(ids.has(l.dialogue.partner.character!), l.id).toBe(true);
    }
    for (const c of course.conversations) expect(ids.has(c.partner.character!), c.id).toBe(true);
  });

  it('lesson tips are taught inside the lesson', async () => {
    const { course } = await loadCourse(fsFetcher);
    const idx = buildIndexes(course);
    const { buildLessonExercises } = await import('../src/lib/exercises');
    const l = idx.lessonById.get('l1-intro')!;
    const tips = buildLessonExercises(l, course, idx, { gender: 'masculine', name: 'Ali', seed: 1 }).filter((e) => e.kind === 'tip');
    expect(tips.length).toBe(l.tips!.length);
  });
});

describe('everyday words (w30-w47, units wu8-wu12)', () => {
  const range = (prefix: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${prefix}${from + i}`);
  const NEW_LESSONS = range('w', 30, 47);

  it('keeps every earlier lesson id', async () => {
    const idx = buildIndexes((await loadCourse(fsFetcher)).course);
    for (const id of [...range('w', 1, 29), ...range('p', 1, 4)]) expect(idx.lessonById.has(id), id).toBe(true);
  });

  it('adds w30-w47 as word lessons of 4-5 picture words each', async () => {
    const idx = buildIndexes((await loadCourse(fsFetcher)).course);
    for (const id of NEW_LESSONS) {
      const l = idx.lessonById.get(id);
      expect(l, id).toBeDefined();
      expect(l!.kind, id).toBe('words');
      expect(l!.phrases.length, id).toBeGreaterThanOrEqual(4);
      expect(l!.phrases.length, id).toBeLessThanOrEqual(5);
      for (const p of l!.phrases) {
        expect(p.kind, p.id).toBe('word');
        expect(p.emoji, p.id).toBeTruthy();
        expect(p.id, p.roman).toBe(`v-${p.roman.toLowerCase().replace(/\s+/g, '')}`);
      }
    }
  });

  it('has 51 word lessons, all before the first sentence lesson b1', async () => {
    const idx = buildIndexes((await loadCourse(fsFetcher)).course);
    const words = idx.lessons.filter((l) => l.kind === 'words');
    expect(words).toHaveLength(51);
    const b1 = idx.lessons.findIndex((l) => l.id === 'b1');
    expect(b1).toBeGreaterThan(0);
    for (const l of words) expect(idx.lessons.indexOf(l), l.id).toBeLessThan(b1);
  });

  it('puts the new lessons and units where the plan says', async () => {
    const { course } = await loadCourse(fsFetcher);
    const ids = (unitId: string) => course.units.find((u) => u.id === unitId)!.lessons.map((l) => l.id);
    expect(ids('wu2').at(-1)).toBe('w30');
    expect(ids('wu3')).toEqual(['w7', 'w8', 'w27', 'w31', 'w9']);
    expect(ids('wu4').at(-1)).toBe('w32');
    const plan: [string, number, string, string[]][] = [
      ['wu8', 1, 'khala', ['w33', 'w34', 'w35']],
      ['wu9', 1, 'zara', ['w36', 'w37', 'w38']],
      ['wu10', 2, 'bilal', ['w39', 'w40', 'w41']],
      ['wu11', 2, 'dada', ['w42', 'w43', 'w44']],
      ['wu12', 2, 'hamza', ['w45', 'w46', 'w47']],
    ];
    for (const [id, level, host, lessons] of plan) {
      const u = course.units.find((x) => x.id === id);
      expect(u, id).toBeDefined();
      expect(u!.level, id).toBe(level);
      expect(u!.host, id).toBe(host);
      expect(ids(id), id).toEqual(lessons);
      expect(u!.story?.trim(), id).toBeTruthy();
      expect(u!.description.trim(), id).toBeTruthy();
      // the guide's examples come from this unit
      const own = new Set(u!.lessons.flatMap((l) => l.phrases.map((p) => p.id)));
      for (const g of u!.guide!) for (const ex of g.examples) expect(own.has(ex), `${id}: ${ex}`).toBe(true);
    }
    expect(course.units.map((u) => u.id)).toEqual([
      'wu1', 'wu2', 'wu3', 'wu4', 'wu8', 'wu9', 'wp1', 'wu5', 'wu6', 'wu7', 'wu10', 'wu11', 'wu12',
      'bb1', 'bb2', 'bb3', 'u1', 'u2', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8',
    ]);
  });

  it('numbers the chapters 1, 2, 3 ... in course order', async () => {
    const { course } = await loadCourse(fsFetcher);
    course.units.forEach((u, i) => expect(u.chapter, u.id).toMatch(new RegExp(`^Chapter ${i + 1} · \\S`)));
  });
});

describe('Words-first path', () => {
  it('teaches every word lesson first, then Building Blocks sentences that only use words already taught (or explained in a note)', async () => {
    const { course } = await loadCourse(fsFetcher);
    const idx = buildIndexes(course);
    expect(idx.lessons[0].id).toBe('w1');
    // all word lessons come before any sentence lesson, and the first sentence lesson is b1
    const firstSentence = idx.lessons.findIndex((l) => l.kind !== 'words');
    expect(idx.lessons.slice(firstSentence).some((l) => l.kind === 'words')).toBe(false);
    expect(firstSentence).toBeGreaterThanOrEqual(20);
    expect(idx.lessons[firstSentence].id).toBe('b1');
    const { romanKey, romanWords } = await import('../src/lib/text');
    const known = new Set<string>();
    const extra = new Set(['ali', 'bilal', 'zara', 'acha', 'beta', 'kuch', 'please', 'aaya', 'bol', 'aayenge', 'jayenge', 'kaisi', 'gayi', 'aaungi', 'jaungi', 'rehte', 'khayi', 'pi', 'aapne', 'thori', 'ne']);
    for (const l of idx.lessons.filter((x) => x.kind === 'build')) {
      for (const w of l.phrases) for (const part of romanWords(w.roman)) known.add(romanKey(part));
      for (const b of l.builds!) {
        const unknown = romanWords(b.roman)
          .filter((w) => !w.startsWith('{'))
          .map(romanKey)
          .filter((k) => !known.has(k) && !extra.has(k) && ![...extra].some((e) => romanKey(e) === k));
        expect(unknown, `${l.id}: ${b.roman}`).toEqual([]);
      }
    }
  });
});
