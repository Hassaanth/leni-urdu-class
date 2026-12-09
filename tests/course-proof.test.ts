// Whole-course proof: nothing is asked of the learner before it has been taught.
//
// Static: it reads the content the way the loader gives it and never runs a lesson builder.
//
// TAUGHT. A word is a Roman token: lower-cased, split with romanWords, punctuation removed. A word
// is taught at lesson L when it appears in the Roman of any item in L.phrases, including that
// item's genderVariants forms. Words that appear only in L.builds, dialogues, exchanges or
// conversations are not taught by them. "Taught by lesson L" means taught at L or at any lesson
// before L in course order. Always allowed without being taught: the learner's name slot, and the
// short ALLOWED list below.
import { describe, expect, it } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';
import { normalizeUrdu, romanWords, urduWords } from '../src/lib/text';
import type { ConversationScenario, Course, Lesson, Phrase } from '../src/types';

const base = join(__dirname, '..', 'public', 'content');
const readJson = (p: string): unknown => JSON.parse(readFileSync(join(base, p), 'utf8'));
const loaded = loadCourse(async (p) => readJson(p));

/**
 * Words that may be used without being taught: names of the course's characters and places,
 * "please" and "sorry", and English loanwords spelled exactly as in English. At most 40 entries,
 * each with its reason. Never add an Urdu word here: teach it in a lesson instead.
 */
const ALLOWED: Record<string, string> = {
  please: 'English word every learner knows; the course says it as in English',
  sorry: 'English word every learner knows; the course says it as in English',
  bilal: 'character name (your cousin)',
  zara: 'character name (your little cousin)',
  ali: 'name used for Hamza and friends in dialogues',
  ahmed: 'name of the person asked for on the phone',
  saleem: 'name of a person in town',
  imran: 'name of a person in town',
  khala: 'character name (your aunt; everyone calls her Khala)',
  tariq: 'name of the neighbour in the Level 3 conversation',
  sara: 'name of a person in a reading passage',
  murree: 'place name (a hill town)',
  liberty: 'place name (Liberty Market, Liberty Hotel)',
  market: 'English word, part of the place name Liberty Market',
  traffic: 'English word said as in English',
  minute: 'English word said as in English',
  number: 'English word said as in English',
};

/** Contract 1: two phrases are the same item when this key is equal. */
const sameItemKey = (p: Pick<Phrase, 'urdu' | 'roman'>): string =>
  normalizeUrdu(p.urdu) + '|' + romanWords(p.roman).join(' ').toLowerCase();

/** The Roman tokens of a line: lower-cased words, the {name} slot and bare punctuation left out. */
const tokens = (s: string): string[] =>
  romanWords(s)
    .map((w) => w.toLowerCase())
    .filter((w) => !w.startsWith('{') && /[a-z0-9]/.test(w));

const phraseRomans = (p: Phrase): string[] =>
  [p.roman, p.genderVariants?.masculine.roman, p.genderVariants?.feminine.roman].filter((x): x is string => !!x);

interface Line {
  roman: string;
  f?: { roman: string; urdu: string };
}
const lineRomans = (l: Line): string[] => (l.f ? [l.roman, l.f.roman] : [l.roman]);

interface Proof {
  course: Course;
  lessons: Lesson[];
  levelOf: Map<string, number>;
  /** Words taught by the end of lesson i (index in course order). */
  taughtBy: Set<string>[];
  /** Words taught by the end of each level. */
  taughtByLevel: Map<number, Set<string>>;
  indexOf: Map<string, number>;
}

const proof: Promise<Proof> = loaded.then(({ course }) => {
  const idx = buildIndexes(course);
  const levelOf = new Map<string, number>();
  for (const u of course.units) for (const l of u.lessons) levelOf.set(l.id, u.level);
  const taughtBy: Set<string>[] = [];
  const taughtByLevel = new Map<number, Set<string>>();
  const indexOf = new Map<string, number>();
  const sofar = new Set<string>();
  idx.lessons.forEach((l, i) => {
    for (const p of l.phrases) for (const r of phraseRomans(p)) for (const t of tokens(r)) sofar.add(t);
    taughtBy.push(new Set(sofar));
    indexOf.set(l.id, i);
    taughtByLevel.set(levelOf.get(l.id)!, taughtBy[i]);
  });
  return { course, lessons: idx.lessons, levelOf, taughtBy, taughtByLevel, indexOf };
});

const untaught = (roman: string, known: Set<string>, extra?: Set<string>): string[] =>
  tokens(roman).filter((t) => !known.has(t) && !(t in ALLOWED) && !extra?.has(t));

/** Set COURSE_PROOF_DUMP to a file path to write every finding there while fixing content. */
function report(name: string, found: string[]): void {
  const file = process.env.COURSE_PROOF_DUMP;
  if (file) writeFileSync(file, `\n## ${name} (${found.length})\n${found.join('\n')}\n`, { flag: 'a' });
}

describe('1. lessons only ask for words that have been taught', () => {
  it('build sentences and build-lesson dialogues', async () => {
    const { lessons, taughtBy } = await proof;
    const bad: string[] = [];
    let checked = 0;
    lessons.forEach((l, i) => {
      if (l.kind !== 'build') return;
      const known = taughtBy[i];
      for (const b of l.builds ?? [])
        for (const r of phraseRomans(b)) {
          checked++;
          const u = untaught(r, known);
          if (u.length) bad.push(`${l.id} build ${b.id}: "${r}" uses ${u.join(', ')}`);
        }
      for (const d of l.dialogue?.lines ?? [])
        for (const r of lineRomans(d)) {
          checked++;
          const u = untaught(r, known);
          if (u.length) bad.push(`${l.id} dialogue (${d.who}): "${r}" uses ${u.join(', ')}`);
        }
    });
    report('build sentences and dialogues', bad);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(200);
  });

  it('word-lesson exchanges: every line and every option', async () => {
    const { lessons, taughtBy } = await proof;
    const bad: string[] = [];
    let checked = 0;
    lessons.forEach((l, i) => {
      if (l.kind !== 'words') return;
      for (const e of l.exercises ?? []) {
        if (e.type !== 'complete') continue;
        for (const line of [...e.context, ...e.options])
          for (const r of lineRomans(line)) {
            checked++;
            const u = untaught(r, taughtBy[i]);
            if (u.length) bad.push(`${l.id} ${e.id}: "${r}" uses ${u.join(', ')}`);
          }
      }
    });
    report('word-lesson exchanges', bad);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(300);
  });

  it('situation lessons: the lines the learner says in the dialogue', async () => {
    const { lessons, taughtBy } = await proof;
    const bad: string[] = [];
    let checked = 0;
    lessons.forEach((l, i) => {
      if (l.kind) return;
      for (const d of l.dialogue?.lines ?? []) {
        if (d.who !== 'you') continue;
        for (const r of lineRomans(d)) {
          checked++;
          const u = untaught(r, taughtBy[i]);
          if (u.length) bad.push(`${l.id} dialogue (you): "${r}" uses ${u.join(', ')}`);
        }
      }
    });
    report('situation dialogues (you)', bad);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(60);
  });

  it('authored exercises: the right reply, every gap with its answer, every sentence to order', async () => {
    const { lessons, taughtBy } = await proof;
    const bad: string[] = [];
    let checked = 0;
    lessons.forEach((l, i) => {
      const known = taughtBy[i];
      for (const e of l.exercises ?? []) {
        let romans: string[] = [];
        if (e.type === 'complete') romans = lineRomans(e.options[e.answer]);
        else if (e.type === 'fill') romans = [e.roman.replace(/_{2,}/g, ` ${e.options[e.answer]} `)];
        else if (e.type === 'order') romans = [e.roman];
        for (const r of romans) {
          checked++;
          const u = untaught(r, known);
          if (u.length) bad.push(`${l.id} ${e.id} (${e.type}): "${r}" uses ${u.join(', ')}`);
        }
      }
    });
    report('authored exercises', bad);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(140);
  });

  it('spoken questions asked inside a lesson: every accepted answer', async () => {
    const { course, lessons, taughtBy } = await proof;
    const bad: string[] = [];
    let checked = 0;
    lessons.forEach((l, i) => {
      for (const e of l.exercises ?? []) {
        if (e.type !== 'spokenQA') continue;
        const q = course.speaking.questions.find((x) => x.id === e.questionId);
        expect(q, `${l.id} ${e.id}`).toBeDefined();
        for (const a of q!.answers) {
          checked++;
          const u = untaught(a.roman, taughtBy[i]);
          if (u.length) bad.push(`${l.id} ${e.id} (${q!.id}): "${a.roman}" uses ${u.join(', ')}`);
        }
      }
    });
    report('spoken questions in lessons', bad);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(20);
  });
});

/** The lesson that opens a role-play (the first one in course order that carries its id). */
const unlocker = (c: ConversationScenario, lessons: Lesson[]): Lesson | undefined => lessons.find((l) => l.roleplayId === c.id);

const LEVEL_END = ['c-level1', 'c-level2', 'c-level3'];

describe('2. role-plays', () => {
  it('every reply the learner may give is made of words taught by the lesson that opens it (or shown as a new word)', async () => {
    const { course, lessons, taughtBy, taughtByLevel, indexOf } = await proof;
    const bad: string[] = [];
    let checked = 0;
    for (const c of course.conversations) {
      const lesson = unlocker(c, lessons);
      const known = lesson ? taughtBy[indexOf.get(lesson.id)!] : taughtByLevel.get(c.level)!;
      expect(known, c.id).toBeDefined();
      const fresh = new Set(c.nodes.flatMap((n) => (n.newWords ?? []).flatMap((w) => tokens(w.roman))));
      for (const n of c.nodes)
        for (const ch of n.choices ?? []) {
          if (ch.quality === 'wrong') continue;
          for (const r of lineRomans(ch)) {
            checked++;
            const u = untaught(r, known, fresh);
            if (u.length) bad.push(`${c.id} ${n.id} (opened by ${lesson?.id ?? `level ${c.level}`}): "${r}" uses ${u.join(', ')}`);
          }
        }
    }
    report('role-play replies', bad);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });

  it('the conversations that end Levels 1-3: every line and every choice, wrong ones too, with no new words', async () => {
    const { course, lessons, taughtBy, indexOf } = await proof;
    const bad: string[] = [];
    let checked = 0;
    for (const id of LEVEL_END) {
      const c = course.conversations.find((x) => x.id === id);
      expect(c, id).toBeDefined();
      const lesson = unlocker(c!, lessons);
      expect(lesson, id).toBeDefined();
      const known = taughtBy[indexOf.get(lesson!.id)!];
      expect(c!.nodes.length, id).toBeGreaterThanOrEqual(5);
      expect(c!.nodes.length, id).toBeLessThanOrEqual(7);
      for (const n of c!.nodes) {
        expect(n.newWords ?? [], `${id} ${n.id}`).toEqual([]);
        if (n.choices) {
          expect(n.choices.filter((ch) => ch.quality === 'best').length, `${id} ${n.id}: one best`).toBe(1);
          expect(n.choices.filter((ch) => ch.quality === 'wrong').length, `${id} ${n.id}: one wrong`).toBe(1);
          for (const ch of n.choices) expect(ch.feedback.trim(), `${id} ${n.id}`).toBeTruthy();
        }
        for (const line of [n.line, ...(n.choices ?? [])])
          for (const r of lineRomans(line)) {
            checked++;
            const u = untaught(r, known);
            if (u.length) bad.push(`${id} ${n.id}: "${r}" uses ${u.join(', ')}`);
          }
      }
    }
    report('level-end conversations', bad);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(50);
  });

  it('the Level 1 conversation is verb-less (no hai, hain, hoon, kya, chahiye, ya, aur)', async () => {
    const { course } = await proof;
    const banned = new Set(['hai', 'hain', 'hoon', 'kya', 'chahiye', 'ya', 'aur']);
    const c = course.conversations.find((x) => x.id === 'c-level1')!;
    const bad: string[] = [];
    for (const n of c.nodes)
      for (const line of [n.line, ...(n.choices ?? [])])
        for (const r of lineRomans(line)) if (tokens(r).some((t) => banned.has(t))) bad.push(`${n.id}: ${r}`);
    expect(bad).toEqual([]);
  });
});

describe('3. every level ends with a conversation', () => {
  it('the last lesson of each level carries the role-play of that level', async () => {
    const { course, lessons, levelOf } = await proof;
    const expected: Record<number, string> = { 1: 'c-level1', 2: 'c-level2', 3: 'c-level3', 4: 'c-relatives', 5: 'c-friends', 6: 'c-story' };
    for (const lvl of course.levels) {
      const last = lessons.filter((l) => levelOf.get(l.id) === lvl.id).at(-1);
      expect(last, `level ${lvl.id}`).toBeDefined();
      expect(last!.roleplayId, `level ${lvl.id}: ${last!.id}`).toBe(expected[lvl.id]);
      const conv = course.conversations.find((c) => c.id === last!.roleplayId);
      expect(conv, last!.roleplayId).toBeDefined();
      expect(conv!.level, conv!.id).toBe(lvl.id);
    }
  });

  it('a role-play is never opened by a lesson that comes before its phrases', async () => {
    const { lessons } = await proof;
    const openers = (id: string) => lessons.filter((l) => l.roleplayId === id).map((l) => l.id);
    expect(openers('c-relatives')).toEqual(['l4-routine']);
    expect(openers('c-misunderstanding')).toEqual(['l7-problems']);
    expect(openers('c-story')).toEqual(['l8-story', 'l8-nuance']);
    expect(openers('c-friends')).toEqual(['l6-casual']);
  });
});

describe('4. speaking practice', () => {
  it('questions and passages at level N use only words taught by the end of level N', async () => {
    const { course, taughtByLevel } = await proof;
    const bad: string[] = [];
    let checked = 0;
    for (const q of course.speaking.questions) {
      const known = taughtByLevel.get(q.level);
      expect(known, q.id).toBeDefined();
      for (const r of [...lineRomans(q.question), ...q.answers.map((a) => a.roman)]) {
        checked++;
        const u = untaught(r, known!);
        if (u.length) bad.push(`question ${q.id} (level ${q.level}): "${r}" uses ${u.join(', ')}`);
      }
    }
    for (const p of course.speaking.passages) {
      const known = taughtByLevel.get(p.level);
      expect(known, p.id).toBeDefined();
      for (const line of p.lines as Line[])
        for (const r of lineRomans(line)) {
          checked++;
          const u = untaught(r, known!);
          if (u.length) bad.push(`passage ${p.id} (level ${p.level}): "${r}" uses ${u.join(', ')}`);
        }
    }
    report('speaking practice', bad);
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(80);
  });
});

describe('5-6. items and their twins', () => {
  it('no two different items taught in the same level have the same English', async () => {
    const { course } = await proof;
    const bad: string[] = [];
    for (const lvl of course.levels) {
      const byEn = new Map<string, Phrase>();
      for (const u of course.units.filter((x) => x.level === lvl.id))
        for (const l of u.lessons)
          for (const p of l.phrases) {
            const en = p.en.trim().toLowerCase();
            const prev = byEn.get(en);
            if (prev && sameItemKey(prev) !== sameItemKey(p)) bad.push(`level ${lvl.id}: "${p.en}" is both ${prev.id} (${prev.roman}) and ${p.id} (${p.roman})`);
            else if (!prev) byEn.set(en, p);
          }
    }
    report('same English, different items', bad);
    expect(bad).toEqual([]);
  });

  it('the same item accepts the same spellings wherever it is taught', async () => {
    const { lessons } = await proof;
    const groups = new Map<string, Phrase[]>();
    for (const l of lessons) for (const p of l.phrases) groups.set(sameItemKey(p), [...(groups.get(sameItemKey(p)) ?? []), p]);
    const norm = (p: Phrase) => [...new Set((p.accept ?? []).map((a) => a.trim().toLowerCase()))].sort().join(' | ');
    const bad: string[] = [];
    let twins = 0;
    for (const ps of groups.values()) {
      if (ps.length < 2) continue;
      twins++;
      const first = norm(ps[0]);
      for (const p of ps.slice(1)) if (norm(p) !== first) bad.push(`${ps[0].id} [${first}] vs ${p.id} [${norm(p)}]`);
    }
    report('twins with different accept lists', bad);
    expect(bad).toEqual([]);
    expect(twins).toBeGreaterThan(80);
  });
});

/**
 * Word-for-word comparison of a Roman line with its Urdu line, using the glossary.
 *
 * Words are paired in order, and every Urdu word that is in the glossary must be written with one
 * of the Roman spellings the glossary gives for it. One Roman word may stand for two Urdu words (maine = میں نے,
 * aaunga = آؤں گا, washroom = واش روم), but only a Roman word that is not itself a glossary word.
 * Of all the ways to pair the words, the one with the fewest disagreements is reported.
 */
function makeComparer(gloss: Record<string, [string, string]>) {
  const romansOf = new Map<string, Set<string>>();
  const everyRoman = new Set<string>();
  for (const [urdu, [roman]] of Object.entries(gloss)) {
    // a two-word key such as "Khuda hafiz" never matches a single word; single words only
    const key = urduWords(urdu);
    if (key.length !== 1) continue;
    const set = romansOf.get(key[0]) ?? new Set<string>();
    for (const f of roman.split('/').map((r) => r.trim().toLowerCase()).filter(Boolean)) {
      set.add(f);
      everyRoman.add(f);
    }
    romansOf.set(key[0], set);
  }
  const disagrees = (rw: string, uw: string): boolean => {
    const known = romansOf.get(uw);
    return !!known && !known.has(rw);
  };
  const canJoin = (rw: string): boolean => !everyRoman.has(rw);

  return (roman: string, urdu: string): { r: string[]; u: string[]; bad: string[]; words: number; joined: string[]; aligned: boolean } => {
    const r = tokens(roman.replace(/\{\w+\}/g, ' '));
    const u = urduWords(urdu.replace(/\{\w+\}/g, ' ').replace(/[/_—–]/g, ' ')).filter((w) => /[\u0600-\u06FFA-Za-z0-9]/.test(w));
    const out = { r, u, bad: [] as string[], words: 0, joined: [] as string[], aligned: false };
    const n = r.length;
    const m = u.length;
    if (!n || !m || n > m) return out;
    const INF = 1e9;
    const cost = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(INF));
    const step = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    cost[0][0] = 0;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < m; j++) {
        if (cost[i][j] >= INF) continue;
        const one = cost[i][j] + (disagrees(r[i], u[j]) ? 1 : 0);
        if (one < cost[i + 1][j + 1]) {
          cost[i + 1][j + 1] = one;
          step[i + 1][j + 1] = 1;
        }
        if (j + 1 < m && canJoin(r[i]) && cost[i][j] < cost[i + 1][j + 2]) {
          cost[i + 1][j + 2] = cost[i][j];
          step[i + 1][j + 2] = 2;
        }
      }
    if (cost[n][m] >= INF) return out;
    out.aligned = true;
    for (let i = n, j = m; i > 0; ) {
      if (step[i][j] === 1) {
        const rw = r[i - 1];
        const uw = u[j - 1];
        if (romansOf.has(uw)) {
          out.words++;
          if (disagrees(rw, uw)) out.bad.push(`"${rw}" is written ${uw} (${[...romansOf.get(uw)!].join(' / ')})`);
        }
        i--;
        j--;
      } else {
        out.joined.push(`${r[i - 1]} = ${u[j - 2]} ${u[j - 1]}`);
        i--;
        j -= 2;
      }
    }
    return out;
  };
}

describe('7. Roman and Urdu say the same words', () => {
  const gloss = readJson('glossary.json') as Record<string, [string, string]>;
  const compare = makeComparer(gloss);

  it('every Roman/Urdu pair agrees word for word with the glossary', async () => {
    const { course } = await proof;
    const bad: string[] = [];
    const unaligned: string[] = [];
    const joined = new Set<string>();
    let pairs = 0;
    let words = 0;
    const check = (where: string, roman?: string, urdu?: string) => {
      if (!roman || !urdu) return;
      const res = compare(roman, urdu);
      if (!res.r.length || !res.u.length) return;
      pairs++;
      if (!res.aligned) {
        unaligned.push(`${where}: ${res.r.length} Roman words, ${res.u.length} Urdu words in "${roman}" | ${urdu}`);
        return;
      }
      words += res.words;
      for (const j of res.joined) joined.add(j);
      for (const b of res.bad) bad.push(`${where}: ${b} in "${roman}" | ${urdu}`);
    };
    const form = (where: string, o?: { roman?: string; urdu?: string; f?: { roman: string; urdu: string } }) => {
      if (!o) return;
      check(where, o.roman, o.urdu);
      if (o.f) check(`${where} (f)`, o.f.roman, o.f.urdu);
    };
    for (const u of course.units)
      for (const l of u.lessons) {
        for (const p of [...l.phrases, ...(l.builds ?? [])]) {
          form(`${l.id} ${p.id}`, p);
          form(`${l.id} ${p.id} (m)`, p.genderVariants?.masculine);
          form(`${l.id} ${p.id} (f)`, p.genderVariants?.feminine);
        }
        if (l.pattern) form(`${l.id} pattern`, { roman: l.pattern.frame.roman.replace(/_+/g, ' '), urdu: l.pattern.frame.urdu.replace(/_+/g, ' ') });
        for (const d of l.dialogue?.lines ?? []) form(`${l.id} dialogue`, d);
        for (const e of l.exercises ?? []) {
          if (e.type === 'complete') for (const line of [...e.context, ...e.options]) form(`${l.id} ${e.id}`, line);
          if (e.type === 'order') form(`${l.id} ${e.id}`, e);
          // a gap: the words around it must agree (the gap itself has no Urdu option to compare)
          if (e.type === 'fill') form(`${l.id} ${e.id}`, { roman: e.roman.replace(/_{2,}/g, ' '), urdu: e.urdu.replace(/_{2,}/g, ' ') });
        }
      }
    for (const c of course.conversations)
      for (const n of c.nodes) {
        form(`${c.id} ${n.id}`, n.line);
        for (const ch of n.choices ?? []) form(`${c.id} ${n.id} choice`, ch);
        for (const w of n.newWords ?? []) form(`${c.id} ${n.id} new word`, w);
      }
    for (const q of course.speaking.questions) {
      form(`question ${q.id}`, q.question);
      for (const a of q.answers) form(`question ${q.id} answer`, a);
    }
    for (const p of course.speaking.passages) for (const line of p.lines as Line[]) form(`passage ${p.id}`, line as never);
    report('Roman and Urdu disagree', bad);
    report('Roman and Urdu cannot be paired', unaligned);
    report('one Roman word for two Urdu words', [...joined].sort());
    expect(bad).toEqual([]);
    // every line can be paired word for word: none is skipped
    expect(unaligned).toEqual([]);
    expect(pairs).toBeGreaterThan(2000);
    expect(words).toBeGreaterThan(7000);
    // joins are rare, and each is a future form (-ga / -gi / -ge), a short form (maine, iska, unse) or an English word
    expect(joined.size).toBeLessThan(60);
  });

  it('catches a Roman word paired with the wrong Urdu word (self-check)', () => {
    const romans = (urdu: string) => (gloss[urdu]?.[0] ?? '').split('/').map((r) => r.trim().toLowerCase());
    expect(romans('بغیر')).toContain('baghair');
    expect(romans('بغیر')).not.toContain('bina');
    // the mistake this proof was written for: "bina" said, "baghair" written
    expect(compare('Phone ke bina', 'فون کے بغیر').bad).toHaveLength(1);
    expect(compare('Phone ke baghair', 'فون کے بغیر').bad).toEqual([]);
    // one Roman word for two Urdu words is paired, and a wrong word next to it is still caught
    const ok = compare('Maine chai pi.', 'میں نے چائے پی۔');
    expect(ok.aligned).toBe(true);
    expect(ok.bad).toEqual([]);
    expect(ok.joined).toEqual(['maine = میں نے']);
    expect(compare('Maine paani pi.', 'میں نے چائے پی۔').bad).toHaveLength(1);
    // a glossary word can never swallow two Urdu words to hide a mistake
    expect(compare('Main chai pi.', 'میں نے چائے پی۔').aligned).toBe(false);
    // more Roman words than Urdu words cannot be paired
    expect(compare('Yeh bohat acha hai.', 'یہ اچھا ہے۔').aligned).toBe(false);
  });
});

describe('8. the list of words allowed without teaching', () => {
  it('has at most 40 entries, each with a reason, and none of them is taught anyway', async () => {
    const entries = Object.entries(ALLOWED);
    expect(entries.length).toBeLessThanOrEqual(40);
    for (const [word, reason] of entries) {
      expect(word, word).toBe(word.toLowerCase());
      expect(reason.trim().length, word).toBeGreaterThan(10);
    }
  });

  it('the proof would catch a word nobody has taught', async () => {
    const { taughtBy, indexOf } = await proof;
    const atB7 = taughtBy[indexOf.get('b7')!];
    expect(untaught('Aap kahan rehte hain?', atB7)).toEqual([]);
    expect(untaught('Main wahan rehta tha.', atB7)).toEqual(['tha']);
    const atW1 = taughtBy[indexOf.get('w1')!];
    expect(untaught('Ji, shukriya.', atW1)).toEqual(['ji']);
    // main (I) and mein (in) are different words: one does not teach the other
    const atW3 = taughtBy[indexOf.get('w3')!];
    expect(untaught('main', atW3)).toEqual([]);
    expect(untaught('mein', atW3)).toEqual(['mein']);
  });

  it('every allowed word is really used', async () => {
    const { course, lessons } = await proof;
    const used = new Set<string>();
    const see = (l?: Line) => {
      if (l) for (const r of lineRomans(l)) for (const t of tokens(r)) used.add(t);
    };
    for (const l of lessons) {
      for (const b of l.builds ?? []) for (const r of phraseRomans(b)) for (const t of tokens(r)) used.add(t);
      for (const d of l.dialogue?.lines ?? []) see(d);
      for (const e of l.exercises ?? []) if (e.type === 'complete') for (const line of [...e.context, ...e.options]) see(line);
    }
    for (const c of course.conversations)
      for (const n of c.nodes) {
        see(n.line);
        for (const ch of n.choices ?? []) see(ch);
      }
    for (const q of course.speaking.questions) {
      see(q.question);
      for (const a of q.answers) see(a);
    }
    for (const p of course.speaking.passages) for (const line of p.lines as Line[]) see(line);
    expect(Object.keys(ALLOWED).filter((word) => !used.has(word))).toEqual([]);
  });
});

describe('9. the forms and lessons this proof was written for', () => {
  it('teaches each form before the first sentence that needs it', async () => {
    const { taughtBy, indexOf } = await proof;
    const at = (id: string) => taughtBy[indexOf.get(id)!];
    const before = (id: string) => taughtBy[indexOf.get(id)! - 1];
    const cases: [string, string[]][] = [
      ['b2', ['kaisi']],
      ['b7', ['rehte']],
      ['b10', ['aaya', 'thori']],
      ['b11', ['ne', 'khayi', 'pi', 'gayin']],
      ['b12', ['aayenge', 'aayengi', 'jayenge', 'aaungi', 'jaungi']],
      ['b13', ['tha', 'thi', 'the', 'thin']],
      ['b14', ['paas', 'mere', 'ke']],
      ['b15', ['jaana', 'peena']],
      ['w48', ['aaiye', 'baithiye', 'lijiye', 'chaliye', 'rukiye']],
      ['w49', ['gyarah', 'barah', 'pandrah', 'bees']],
      ['w50', ['pachees', 'tees', 'chalees', 'pachaas']],
      ['w51', ['dedh', 'dhai', 'saadhe', 'hazaar']],
      ['l2-tum', ['tum', 'ho', 'sunao', 'tumhara', 'tumhein']],
      ['l3-about-you', ['karte', 'kab', 'aaye', 'hafte', 'liye', 'laga']],
      ['l4-days', ['peer', 'mangal', 'budh', 'jumeraat', 'jumma', 'itwaar', 'din']],
    ];
    for (const [id, words] of cases) for (const w of words) expect(at(id).has(w), `${w} by ${id}`).toBe(true);
    // "tha" (x-food-complete-1) and "thi" are taught in Level 3, long before the food lesson
    expect(before('b13').has('tha')).toBe(false);
    expect(indexOf.get('b13')!).toBeLessThan(indexOf.get('l3-food')!);
    // hosts' words come before the first shop conversation that uses them
    expect(indexOf.get('w48')!).toBeLessThan(indexOf.get('l3-food')!);
  });

  const NEW_LESSONS = ['p5', 'w48', 'w49', 'w50', 'w51', 'b13', 'b14', 'b15', 'l2-tum', 'l3-about-you', 'l4-days'];

  // Forms a man says about himself, and forms said to a man: each changes for a woman.
  const SPEAKER = new Set(['tha', 'rehta', 'karta', 'aaya', 'gaya', 'raha', 'aaunga', 'jaunga', 'sakta', 'karunga', 'jaata', 'peeta']);
  const LISTENER = new Set(['kaise', 'rahe', 'the', 'rehte', 'karte', 'aaye', 'gaye', 'aayenge']);
  const sentences = (roman: string) => roman.split(/[.!?…]+/).map((x) => tokens(x)).filter((x) => x.length);
  /** Would a woman say this differently about herself? */
  const speakerGendered = (roman: string) => sentences(roman).some((t) => t.includes('main') && t.some((w) => SPEAKER.has(w)));
  /** Would this be said differently to a woman? */
  const listenerGendered = (roman: string) =>
    sentences(roman).some((t) => t.some((w) => LISTENER.has(w)) && !t.includes('hum') && !t.includes('woh') && !t.includes('main') && !t.includes('log'));

  it('new lessons and conversations carry the feminine form wherever the line changes for a woman', async () => {
    const { course, lessons } = await proof;
    const missing: string[] = [];
    let gendered = 0;
    const said = (where: string, l: Line, byLearner: boolean) => {
      const needs = byLearner ? speakerGendered(l.roman) : listenerGendered(l.roman);
      if (!needs) return;
      gendered++;
      if (!l.f) missing.push(`${where}: "${l.roman}" has no feminine form`);
      else if (l.f.roman === l.roman) missing.push(`${where}: the feminine form of "${l.roman}" is the same line`);
    };
    for (const id of NEW_LESSONS) {
      const l = lessons.find((x) => x.id === id);
      expect(l, id).toBeDefined();
      for (const p of [...l!.phrases, ...(l!.builds ?? [])]) {
        const by = speakerGendered(p.roman) ? 'speaker' : listenerGendered(p.roman) ? 'listener' : undefined;
        if (!by) continue;
        gendered++;
        if (!p.genderVariants) missing.push(`${id} ${p.id}: "${p.roman}" has no feminine form`);
        else {
          expect(p.genderVariants.by, p.id).toBe(by);
          expect(p.genderVariants.masculine.roman, p.id).toBe(p.roman);
          expect(p.genderVariants.feminine.roman, p.id).not.toBe(p.roman);
        }
      }
      for (const d of l!.dialogue?.lines ?? []) said(`${id} dialogue`, d, d.who === 'you');
      for (const e of l!.exercises ?? []) {
        if (e.type !== 'complete') continue;
        for (const c of e.context) said(`${id} ${e.id}`, c, false);
        for (const o of e.options) said(`${id} ${e.id}`, o, true);
      }
    }
    for (const id of LEVEL_END) {
      const c = course.conversations.find((x) => x.id === id)!;
      for (const n of c.nodes) {
        said(`${id} ${n.id}`, n.line, false);
        for (const ch of n.choices ?? []) said(`${id} ${n.id}`, ch, true);
      }
    }
    expect(missing).toEqual([]);
    expect(gendered).toBeGreaterThan(20);
  });

  it('the scan knows a gendered line when it sees one (self-check)', () => {
    expect(speakerGendered('Main kal ghar mein tha.')).toBe(true);
    expect(speakerGendered('Khaana bohat mazedaar tha.')).toBe(false);
    expect(speakerGendered('Ji haan, zaroor aaunga.')).toBe(false); // no "main": covered by the next line
    expect(speakerGendered('Main zaroor aaunga.')).toBe(true);
    expect(listenerGendered('Aap kahan the?')).toBe(true);
    expect(listenerGendered('Kya kar rahe ho?')).toBe(true);
    expect(listenerGendered('Hum kal bazaar gaye.')).toBe(false);
    expect(listenerGendered('Mujhe bazaar jaana hai.')).toBe(false);
  });
});
