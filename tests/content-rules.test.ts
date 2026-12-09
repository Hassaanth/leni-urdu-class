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

  it('has no hello of any kind, and "salaam" only in "salaam kehna" (give my regards)', () => {
    const hello = /\b(hello|helo|hullo|hi there|hey there)\b|ہیلو/i;
    const hits: string[] = [];
    let salaam = 0;
    for (const { where, text } of learnerStrings()) {
      if (hello.test(text)) hits.push(`${where}: ${text}`);
      // Roman: every "salaam" is followed by "kehna"
      for (const m of text.matchAll(/\bsala+m\b(?!\s+kehna)/gi)) if (!where.startsWith('glossary.json')) hits.push(`${where}: ${text} (${m[0]})`);
      if (/\bsala+m\s+kehna/i.test(text)) salaam++;
      // Urdu: every سلام is followed by کہنا
      if (/سلام(?!\s+کہنا)/.test(text) && where !== 'glossary.json key') hits.push(`${where}: ${text}`);
    }
    expect(hits).toEqual([]);
    // the owner's "give my regards" lines are still there
    expect(salaam).toBeGreaterThanOrEqual(3);
    expect(hello.test('Hello ji!')).toBe(true);
    expect(hello.test('Ji, boliye.')).toBe(false);
  });

  it('still says goodbye with "Khuda hafiz", glossed as goodbye and nothing else', async () => {
    const c = await course();
    const idx = buildIndexes(c);
    const items = idx.lessons.flatMap((l) => l.phrases).filter((p) => /^khuda hafiz[.!]?$/i.test(p.roman.trim()));
    expect(items.length).toBeGreaterThanOrEqual(3);
    for (const p of items) expect(p.en.toLowerCase(), p.id).toBe('goodbye');
    const gloss = readJson('glossary.json') as Record<string, [string, string]>;
    for (const k of ['خدا', 'حافظ']) expect(gloss[k][1], k).toBe('(part of Khuda hafiz = goodbye)');
    const literal = learnerStrings().filter(({ text }) => /\bgod\b|protector/i.test(text));
    expect(literal.map(({ where, text }) => `${where}: ${text}`)).toEqual([]);
    // every conversation that ends Levels 1-3 says it
    for (const id of ['c-level1', 'c-level2', 'c-level3']) {
      const conv = c.conversations.find((x) => x.id === id)!;
      expect(conv.nodes.some((n) => /khuda hafiz/i.test(n.line.roman)), id).toBe(true);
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

describe('everyday word lessons (w30-w51 and p5)', () => {
  const NEW_LESSONS = [...Array.from({ length: 22 }, (_, i) => `w${30 + i}`), 'p5'];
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
    // the conversation that ends Level 1 keeps to the same rule
    const conv = c.conversations.find((x) => x.id === 'c-level1');
    expect(conv).toBeDefined();
    let lines = 0;
    for (const n of conv!.nodes)
      for (const line of [n.line, ...(n.choices ?? [])]) {
        lines++;
        expect(keysOf(line.roman).filter((k) => banned.has(k)), `c-level1 ${n.id}: ${line.roman}`).toEqual([]);
      }
    expect(lines).toBeGreaterThan(15);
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

describe('who speaks in an exchange', () => {
  // The lesson screen plays every exchange line in one voice and shows one face: the partner of the
  // lesson's dialogue, or the unit's host (LessonPage: lesson.dialogue?.partner.character ?? unit.host).
  // So the name written on the line has to be that character, or a woman would speak with a man's voice.
  const ADDED = ['w48', 'w49', 'w50', 'w51', 'p5', 'b13', 'b14', 'b15', 'l2-tum', 'l3-about-you', 'l4-days'];
  // Exchanges that were already in the course under another name. Never add to this list.
  const OLDER = new Set(['x-greet-complete-1', 'x-greet-complete-2', 'x-surv-complete-1', 'x-phone-complete-1', 'x-idiom-complete-1']);

  it('every exchange line speaks in the voice that plays (all word lessons, all lessons added since, and no new exceptions)', async () => {
    const c = await course();
    const idx = buildIndexes(c);
    const byName = new Map<string, string>();
    for (const ch of c.characters) for (const n of [ch.name, ...(ch.aliases ?? [])]) byName.set(n, ch.id);
    const wrong: string[] = [];
    const older: string[] = [];
    let checked = 0;
    for (const l of idx.lessons) {
      const unit = idx.unitByLesson.get(l.id)!;
      const voice = l.dialogue?.partner.character ?? unit.host;
      for (const e of l.exercises ?? []) {
        if (e.type !== 'complete') continue;
        for (const line of e.context) {
          if (line.speaker === 'You') continue;
          checked++;
          if (byName.get(line.speaker) === voice) continue;
          if (OLDER.has(e.id) && !ADDED.includes(l.id) && l.kind !== 'words') older.push(e.id);
          else wrong.push(`${l.id} ${e.id}: "${line.speaker}" is written, ${voice} is heard`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(100);
    // every listed exception is real, so the list can only shrink
    expect([...OLDER].filter((id) => !older.includes(id))).toEqual([]);
  });
});

describe('levels', () => {
  it("a conversation's level equals the level of the lesson that unlocks it, and each of the six levels has one on its last lesson", async () => {
    const c = await course();
    const levelOf = new Map<string, number>();
    for (const u of c.units) for (const l of u.lessons) levelOf.set(l.id, u.level);
    const lessons = c.units.flatMap((u) => u.lessons);
    let linked = 0;
    for (const conv of c.conversations) {
      const openers = lessons.filter((l) => l.roleplayId === conv.id);
      for (const l of openers) {
        linked++;
        expect(levelOf.get(l.id), `${conv.id} is opened by ${l.id}`).toBe(conv.level);
      }
      expect(conv.level, conv.id).toBeGreaterThanOrEqual(1);
      expect(conv.level, conv.id).toBeLessThanOrEqual(6);
    }
    expect(linked).toBeGreaterThanOrEqual(13);
    const last: Record<number, string> = { 1: 'c-level1', 2: 'c-level2', 3: 'c-level3', 4: 'c-relatives', 5: 'c-friends', 6: 'c-story' };
    for (const lvl of c.levels) {
      const end = lessons.filter((l) => levelOf.get(l.id) === lvl.id).at(-1)!;
      expect(end.roleplayId, `level ${lvl.id} ends with ${end.id}`).toBe(last[lvl.id]);
      expect(c.conversations.find((x) => x.id === end.roleplayId)?.level, end.id).toBe(lvl.id);
    }
    // every roleplayId points at a real conversation
    for (const l of lessons) if (l.roleplayId) expect(c.conversations.some((x) => x.id === l.roleplayId), l.id).toBe(true);
  });

  it('a role-play is opened only after the lesson that teaches its phrases', async () => {
    const c = await course();
    const lessons = c.units.flatMap((u) => u.lessons);
    const openers = (id: string) => lessons.filter((l) => l.roleplayId === id).map((l) => l.id);
    expect(openers('c-relatives')).toEqual(['l4-routine']);
    expect(openers('c-misunderstanding')).toEqual(['l7-problems']);
    expect(openers('c-friends')).toEqual(['l6-casual']);
    expect(openers('c-story')).toEqual(['l8-story', 'l8-nuance']);
    for (const id of ['l1-greetings', 'l3-family', 'l7-travel']) expect(lessons.find((l) => l.id === id)!.roleplayId, id).toBeUndefined();
  });

  it('conversations have their own picture, a partner, a goal, and an ending the learner can reach', async () => {
    const c = await course();
    const seen = new Map<string, string>();
    for (const conv of c.conversations) {
      expect(seen.get(conv.emoji), `${conv.emoji}: ${seen.get(conv.emoji)} and ${conv.id}`).toBeUndefined();
      seen.set(conv.emoji, conv.id);
      expect(conv.goal.trim(), conv.id).toBeTruthy();
      expect(conv.context.trim(), conv.id).toBeTruthy();
      const byId = new Map(conv.nodes.map((n) => [n.id, n]));
      // walk every best/ok choice from the start: it must reach a node with an ending
      const reached = new Set<string>();
      const walkFrom = (id: string) => {
        if (reached.has(id)) return;
        reached.add(id);
        for (const ch of byId.get(id)?.choices ?? []) if (ch.next) walkFrom(ch.next);
      };
      walkFrom(conv.start);
      expect([...reached].some((id) => byId.get(id)?.end), conv.id).toBe(true);
      for (const n of conv.nodes) expect(reached.has(n.id), `${conv.id} ${n.id} can be reached`).toBe(true);
      for (const n of conv.nodes)
        if (!n.end) {
          expect(n.choices?.some((ch) => ch.quality === 'best' && ch.next), `${conv.id} ${n.id} has a best reply`).toBe(true);
          for (const ch of n.choices ?? []) if (ch.quality === 'wrong') expect(ch.next, `${conv.id} ${n.id}: a wrong reply goes nowhere`).toBeUndefined();
        }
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

  it('has an entry for every Urdu word in dialogues, exchanges, conversations and speaking practice too', async () => {
    const gloss = readJson('glossary.json') as Record<string, [string, string]>;
    const keys = new Set(Object.keys(gloss).map(normalizeUrdu));
    const c = await course();
    const missing = new Map<string, string>();
    let lines = 0;
    const see = (where: string, o?: { urdu?: string; f?: { urdu: string } }) => {
      for (const t of [o?.urdu, o?.f?.urdu]) {
        if (!t) continue;
        lines++;
        for (const w of urduWords(t.replace(/\{\w+\}/g, ' ').replace(/[/_—–]/g, ' ')))
          if (/[\u0600-\u06FF]/.test(w) && !keys.has(w) && !missing.has(w)) missing.set(w, where);
      }
    };
    for (const u of c.units)
      for (const l of u.lessons) {
        if (l.pattern) see(`${l.id} pattern`, { urdu: l.pattern.frame.urdu });
        for (const d of l.dialogue?.lines ?? []) see(`${l.id} dialogue`, d);
        for (const e of l.exercises ?? []) {
          if (e.type === 'complete') for (const line of [...e.context, ...e.options]) see(`${l.id} ${e.id}`, line);
          if (e.type === 'fill' || e.type === 'order') see(`${l.id} ${e.id}`, e);
        }
      }
    for (const conv of c.conversations)
      for (const n of conv.nodes) {
        see(`${conv.id} ${n.id}`, n.line);
        for (const ch of n.choices ?? []) see(`${conv.id} ${n.id}`, ch);
        for (const w of n.newWords ?? []) see(`${conv.id} ${n.id} new word`, w);
      }
    for (const q of c.speaking.questions) {
      see(`question ${q.id}`, q.question);
      for (const a of q.answers) see(`question ${q.id}`, a);
    }
    for (const p of c.speaking.passages) for (const line of p.lines) see(`passage ${p.id}`, line);
    expect([...missing].map(([w, where]) => `${w} (${where})`)).toEqual([]);
    expect(lines).toBeGreaterThan(1000);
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
