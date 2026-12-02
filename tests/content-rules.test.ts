// Content rules for the course text itself: words the course never uses, feminine forms,
// word-lesson exchanges built only from words already taught, pictures, levels and glossary.
// These read the loaded course and also the raw JSON (the loader drops a bad `f`, so the raw
// files are where a broken one would still show).
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';
import { detectScript, isAgreementDifference, normalizeUrdu, romanKey, romanWords, urduWords } from '../src/lib/text';
import type { AuthoredExercise, Course, Lesson } from '../src/types';

const base = join(__dirname, '..', 'public', 'content');
const readJson = (p: string): unknown => JSON.parse(readFileSync(join(base, p), 'utf8'));
const fsFetcher = async (p: string) => readJson(p);

const contentFiles = [
  'course.json',
  'characters.json',
  'conversations.json',
  'pronunciation.json',
  'speaking.json',
  'glossary.json',
  ...readdirSync(join(base, 'units'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => `units/${f}`),
];
const raw = contentFiles.map((file) => ({ file, json: readJson(file) }));

type Visit = (key: string, value: unknown, path: string) => void;
/** Visit every value in a JSON tree. Array items are visited under their array's key. */
function walk(node: unknown, visit: Visit, key = '', path = ''): void {
  visit(key, node, path);
  if (Array.isArray(node)) node.forEach((v, i) => walk(v, visit, key, `${path}[${i}]`));
  else if (node && typeof node === 'object')
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, visit, k, path ? `${path}.${k}` : k);
}

/** Every string a learner can see or hear (ids and links skipped). Glossary keys are included. */
function learnerStrings(): { where: string; text: string }[] {
  const skip = new Set(['id', 'examples', 'phraseIds', 'roleplayId', 'questionId', 'passageId', 'start', 'next', 'file']);
  const out: { where: string; text: string }[] = [];
  for (const { file, json } of raw) {
    if (file === 'glossary.json') for (const k of Object.keys(json as object)) out.push({ where: `${file} key`, text: k });
    walk(json, (key, value, path) => {
      if (typeof value === 'string' && !skip.has(key)) out.push({ where: `${file}: ${path}`, text: value });
    });
  }
  return out;
}

const loaded = loadCourse(fsFetcher);
async function course(): Promise<Course> {
  return (await loaded).course;
}

describe('words the course never uses', () => {
  const latinBanned = [
    /in\s*sh?a['’\s-]*a?llah/i, // insha'allah, inshallah
    /ma\s*sh?a['’\s-]*a?llah/i, // masha'allah, mashallah
    /al[\s-]*hamd/i,
    /\bas+['’\s-]*sala+m/i,
    /\basala+m/i,
    /laikum|laykum/i,
    /allah[\s'’-]*hafiz/i,
    /\b(aadaab|aadab|adaab)\b/i,
  ];
  // Checked after normalizeUrdu, which folds آ to ا and strips diacritics.
  const urduBanned = [/ان\s*شاء?\s*اللہ/, /ما\s*شاء?\s*اللہ/, /الحمد/, /السلام/, /علیکم/, /اللہ\s*حافظ/, /اداب/];

  it('has no religious greetings or expressions, and no Aadaab', () => {
    const hits: string[] = [];
    for (const { where, text } of learnerStrings()) {
      const n = normalizeUrdu(text);
      if (latinBanned.some((re) => re.test(text)) || urduBanned.some((re) => re.test(n))) hits.push(`${where}: ${text}`);
    }
    expect(hits).toEqual([]);
  });

  it('catches the usual spellings (self-check of the patterns above)', () => {
    for (const bad of ["Insha'Allah", 'inshallah', 'Mashallah', "Masha'Allah", 'Alhamdulillah', 'Assalam-o-alaikum', 'Asalaam', 'Walaikum assalam', 'Allah hafiz', 'Aadaab'])
      expect(latinBanned.some((re) => re.test(bad)), bad).toBe(true);
    for (const bad of ['ان شاء اللہ', 'انشاءاللہ', 'ماشاءاللہ', 'الحمدللہ', 'السلام علیکم', 'وعلیکم السلام', 'اللہ حافظ', 'آداب'])
      expect(urduBanned.some((re) => re.test(normalizeUrdu(bad))), bad).toBe(true);
    expect(learnerStrings().length).toBeGreaterThan(1000);
  });

  it('still allows "salaam kehna" and "Khuda hafiz"', () => {
    for (const ok of ['Ammi ko salaam kehna.', 'Khuda hafiz!', 'خدا حافظ']) {
      expect(latinBanned.some((re) => re.test(ok)), ok).toBe(false);
      expect(urduBanned.some((re) => re.test(normalizeUrdu(ok))), ok).toBe(false);
    }
  });

  it('has no "thank god" or "god willing" in the English either', () => {
    const hits = learnerStrings()
      .filter(({ text }) => /thank god|god willing/i.test(text))
      .map(({ where, text }) => `${where}: ${text}`);
    expect(hits).toEqual([]);
  });

  it('writes Urdu with Urdu letters (no Arabic ي ى ك ه, no zero-width characters)', () => {
    const bad = /[يىكه​‍‎‏﻿]/;
    const hits = learnerStrings()
      .filter(({ text }) => detectScript(text) !== 'latin' && detectScript(text) !== 'none' && bad.test(text))
      .map(({ where, text }) => `${where}: ${text}`);
    expect(hits).toEqual([]);
  });
});

describe('feminine forms', () => {
  it('every "f" has Latin roman and Urdu-script urdu', () => {
    const bad: string[] = [];
    let count = 0;
    for (const { file, json } of raw) {
      walk(json, (key, value, path) => {
        if (key !== 'f' || !value || typeof value !== 'object' || Array.isArray(value)) return;
        count++;
        const f = value as { roman?: unknown; urdu?: unknown };
        const ok =
          typeof f.roman === 'string' &&
          detectScript(f.roman) === 'latin' &&
          typeof f.urdu === 'string' &&
          detectScript(f.urdu.replace(/\{\w+\}/g, '')) === 'urdu';
        if (!ok) bad.push(`${file}: ${path}`);
      });
    }
    expect(bad).toEqual([]);
    expect(count).toBeGreaterThan(0);
  });

  it('the loader keeps every feminine form (none dropped as invalid)', async () => {
    const { issues } = await loaded;
    expect(issues.filter((i) => i.includes('"f"'))).toEqual([]);
  });
});

describe('word lessons', () => {
  /** Romans of everything an exchange line shows: the line and its feminine form. */
  function exchangeLines(ex: AuthoredExercise): { roman: string; f?: string }[] {
    if (ex.type === 'complete')
      return [...ex.context, ...ex.options].map((l) => ({ roman: l.roman, f: l.f?.roman }));
    if (ex.type === 'fill') return [{ roman: ex.roman.replace(/_+/g, ' ') }, ...ex.options.map((o) => ({ roman: o }))];
    if (ex.type === 'order') return [{ roman: ex.roman }];
    return [];
  }

  const keys = (s: string) =>
    romanWords(s)
      .filter((w) => !w.startsWith('{'))
      .map(romanKey)
      .filter(Boolean);

  it('every word lesson has 1–2 "use it now" exchanges', async () => {
    const idx = buildIndexes(await course());
    const words = idx.lessons.filter((l) => l.kind === 'words');
    expect(words.length).toBeGreaterThanOrEqual(33);
    for (const l of words) {
      const n = l.exercises?.length ?? 0;
      expect(n, l.id).toBeGreaterThanOrEqual(1);
      expect(n, l.id).toBeLessThanOrEqual(2);
    }
  });

  it('exchanges only use words already taught (plus names, "please" and "sorry")', async () => {
    const c = await course();
    const idx = buildIndexes(c);
    const allowed = new Set(['please', 'sorry'].map(romanKey));
    for (const ch of c.characters)
      for (const n of [ch.name, ...(ch.aliases ?? [])])
        for (const w of romanWords(n)) if (/^[A-Z]/.test(w)) allowed.add(romanKey(w));
    const known = new Set<string>();
    const isKnown = (k: string) => known.has(k) || allowed.has(k);
    const taught = (l: Lesson) =>
      l.phrases.flatMap((p) => [p.roman, p.genderVariants?.masculine.roman ?? '', p.genderVariants?.feminine.roman ?? '']);
    let checked = 0;
    let feminine = 0;
    for (const l of idx.lessons.filter((x) => x.kind === 'words')) {
      for (const r of taught(l)) for (const k of keys(r)) known.add(k);
      for (const ex of l.exercises ?? []) {
        for (const line of exchangeLines(ex)) {
          checked++;
          if (line.f) feminine++;
          const unknown = keys(line.roman).filter((k) => !isKnown(k));
          expect(unknown, `${l.id} ${ex.id}: ${line.roman}`).toEqual([]);
          if (line.f) {
            const fUnknown = keys(line.f).filter((k) => !isKnown(k) && ![...known].some((kk) => isAgreementDifference(k, kk)));
            expect(fUnknown, `${l.id} ${ex.id} (f): ${line.f}`).toEqual([]);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(feminine).toBeGreaterThan(0);
    // The check would catch a word nobody has taught yet.
    expect(keys('Aap kahan rehte hain?').filter((k) => !isKnown(k)).length).toBeGreaterThan(0);
  });

  it('every word has its own picture (no emoji used twice)', async () => {
    const idx = buildIndexes(await course());
    const seen = new Map<string, string>();
    const dupes: string[] = [];
    for (const l of idx.lessons.filter((x) => x.kind === 'words'))
      for (const p of l.phrases) {
        if (!p.emoji) continue;
        const prev = seen.get(p.emoji);
        if (prev) dupes.push(`${p.emoji}: ${prev} and ${p.id}`);
        else seen.set(p.emoji, p.id);
      }
    expect(dupes).toEqual([]);
  });
});

describe('everyday word lessons (w30-w47)', () => {
  const NEW_LESSONS = Array.from({ length: 18 }, (_, i) => `w${30 + i}`);
  const keysOf = (s: string) => romanWords(s).map(romanKey).filter(Boolean);
  async function newLessons(): Promise<Lesson[]> {
    const idx = buildIndexes(await course());
    return NEW_LESSONS.map((id) => {
      const l = idx.lessonById.get(id);
      expect(l, id).toBeDefined();
      return l!;
    });
  }
  const completes = (l: Lesson) =>
    (l.exercises ?? []).filter((e): e is Extract<AuthoredExercise, { type: 'complete' }> => e.type === 'complete');

  it('the first exchange has a right answer of 2-5 words (it becomes "tap what you hear")', async () => {
    for (const l of await newLessons()) {
      const first = completes(l)[0];
      expect(first, l.id).toBeDefined();
      const right = first.options[first.answer];
      const n = romanWords(right.roman).length;
      expect(n, `${l.id}: ${right.roman}`).toBeGreaterThanOrEqual(2);
      expect(n, `${l.id}: ${right.roman}`).toBeLessThanOrEqual(5);
      // same number of Urdu words, so each tile can speak its own word
      expect(urduWords(right.urdu).length, `${l.id}: ${right.urdu}`).toBe(n);
    }
  });

  it('every exchange is a "complete" with a speaker, a context line, an explanation and an x-<lesson>-<n> id', async () => {
    for (const l of await newLessons()) {
      const exs = l.exercises ?? [];
      expect(exs.length, l.id).toBeGreaterThanOrEqual(1);
      expect(exs.length, l.id).toBeLessThanOrEqual(2);
      exs.forEach((e, i) => {
        expect(e.type, e.id).toBe('complete');
        expect(e.id).toBe(`x-${l.id}-${i + 1}`);
      });
      for (const e of completes(l)) {
        expect(e.context.length, e.id).toBeGreaterThan(0);
        for (const c of e.context) {
          expect(c.speaker.trim(), e.id).toBeTruthy();
          expect(c.roman.trim(), e.id).toBeTruthy();
        }
        expect(e.explain.trim(), e.id).toBeTruthy();
        expect(e.prompt.trim(), e.id).toBeTruthy();
      }
    }
  });

  it('level-1 exchanges stay verb-less (no hai, hain, hoon, kya, chahiye, ya, aur)', async () => {
    const c = await course();
    const level1 = new Set(c.units.filter((u) => u.level === 1).flatMap((u) => u.lessons.map((l) => l.id)));
    const banned = new Set(['hai', 'hain', 'hoon', 'kya', 'chahiye', 'ya', 'aur'].map(romanKey));
    let checked = 0;
    for (const l of (await newLessons()).filter((x) => level1.has(x.id)))
      for (const e of completes(l))
        for (const line of [...e.context, ...e.options]) {
          checked++;
          expect(keysOf(line.roman).filter((k) => banned.has(k)), `${e.id}: ${line.roman}`).toEqual([]);
        }
    expect(checked).toBeGreaterThan(50);
  });

  it('teaches no new verb root', async () => {
    for (const l of await newLessons()) for (const p of l.phrases) expect(p.en, p.id).not.toMatch(/\broot\b/i);
  });
});

describe('words that look or sound alike', () => {
  // Never offered side by side as two options of one question.
  const clashes: [string, string][] = [
    ['bas', 'bus'],
    ['sardi', 'zukaam'],
  ];
  it('bas/bus and sardi/zukaam are never two options of the same exchange', async () => {
    const c = await course();
    let checked = 0;
    for (const u of c.units)
      for (const l of u.lessons)
        for (const e of l.exercises ?? []) {
          if (e.type !== 'complete') continue;
          checked++;
          const offers = (w: string) => e.options.some((o) => romanWords(o.roman).map(romanKey).includes(romanKey(w)));
          for (const [a, b] of clashes) expect(offers(a) && offers(b), `${e.id}: ${a} / ${b}`).toBe(false);
        }
    expect(checked).toBeGreaterThan(50);
  });

  it('the glossary gives بس both readings', () => {
    const gloss = readJson('glossary.json') as Record<string, [string, string]>;
    expect(gloss['بس'][0]).toBe('bas / bus');
    expect(gloss['بس'][1]).toMatch(/enough/);
    expect(gloss['بس'][1]).toMatch(/bus/);
  });
});

describe('choice exercises', () => {
  it('do not always put the right answer in the same place', async () => {
    const c = await course();
    const at = new Map<number, number>();
    let total = 0;
    for (const u of c.units)
      for (const l of u.lessons)
        for (const ex of l.exercises ?? [])
          if (ex.type === 'complete' || ex.type === 'fill' || ex.type === 'mcq') {
            total++;
            at.set(ex.answer, (at.get(ex.answer) ?? 0) + 1);
          }
    expect(total).toBeGreaterThan(50);
    // No single position holds more than half of the right answers.
    for (const [pos, n] of at) expect(n, `answer at position ${pos}`).toBeLessThanOrEqual(total / 2);
  });

  it('in each word lesson, the exchanges do not both put the answer first', async () => {
    const idx = buildIndexes(await course());
    for (const l of idx.lessons.filter((x) => x.kind === 'words')) {
      const answers = (l.exercises ?? []).flatMap((e) => ('answer' in e && typeof e.answer === 'number' ? [e.answer] : []));
      if (answers.length === 2) expect(answers, l.id).not.toEqual([0, 0]);
    }
  });
});

describe('levels', () => {
  it('conversations start at level 4 and match the unit whose lesson practises them', async () => {
    const c = await course();
    const unitLevels = new Map<string, Set<number>>();
    for (const u of c.units)
      for (const l of u.lessons)
        if (l.roleplayId) unitLevels.set(l.roleplayId, (unitLevels.get(l.roleplayId) ?? new Set()).add(u.level));
    for (const conv of c.conversations) {
      expect(conv.level, conv.id).toBeGreaterThanOrEqual(4);
      const lv = unitLevels.get(conv.id);
      if (lv) expect([...lv], conv.id).toContain(conv.level);
    }
  });
});

describe('glossary', () => {
  it('has an entry for every Urdu word in lesson phrases, sentences and gender forms', async () => {
    const gloss = readJson('glossary.json') as Record<string, [string, string]>;
    const keys = new Set(Object.keys(gloss).map(normalizeUrdu));
    const idx = buildIndexes(await course());
    const missing = new Map<string, string>();
    for (const l of idx.lessons)
      for (const p of [...l.phrases, ...(l.builds ?? [])]) {
        const texts = [p.urdu, p.genderVariants?.masculine.urdu, p.genderVariants?.feminine.urdu];
        for (const t of texts)
          for (const w of urduWords((t ?? '').replace(/\{\w+\}/g, '')))
            if (/[؀-ۿ]/.test(w) && !keys.has(w) && !missing.has(w)) missing.set(w, `${l.id}/${p.id}`);
      }
    expect([...missing].map(([w, where]) => `${w} (${where})`)).toEqual([]);
  });

  it('every entry has a Latin roman and an English meaning', () => {
    const gloss = readJson('glossary.json') as Record<string, unknown>;
    const bad = Object.entries(gloss).filter(
      ([k, v]) =>
        detectScript(k) !== 'urdu' ||
        !Array.isArray(v) ||
        v.length !== 2 ||
        typeof v[0] !== 'string' ||
        detectScript(v[0]) !== 'latin' ||
        typeof v[1] !== 'string' ||
        !v[1].trim(),
    );
    expect(bad.map(([k]) => k)).toEqual([]);
  });
});
