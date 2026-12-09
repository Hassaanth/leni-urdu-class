// Placement and unit tests measure what a learner knows, and nothing else: luck cannot place a
// beginner, every choice question has exactly one right answer, a unit test asks only about what
// was taught, a test never plants review cards, and the speech check does not accept wrong words.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';
import { rng, speechTargets, type Exercise, type Gender } from '../src/lib/exercises';
import { completeLesson, initialState, introducePhrases, recordAnswer, type ProgressState } from '../src/lib/progress';
import {
  buildTestExercises,
  meaningParts,
  PLACEMENT_PASS,
  PLACEMENT_QUESTIONS,
  placementStages,
  recordTestAnswer,
  recordTestSlip,
  sameItemKey,
  testOut,
  UNIT_TEST_MIN_ITEMS,
  unitItems,
  unitTestItems,
} from '../src/lib/testing';
import { unitTestOffered } from '../src/lib/unlock';
import { assessSpeech, normalizeUrdu, romanKey, romanKeys, romanWords } from '../src/lib/text';
import type { Phrase } from '../src/types';

const today = '2026-12-08';
const base = join(__dirname, '..', 'public', 'content');
const { course } = await loadCourse(async (f) => JSON.parse(readFileSync(join(base, f), 'utf8')));
const idx = buildIndexes(course);
const stages = placementStages(course);

/** The phrase an exercise asks about. */
function targetOf(e: Exercise): Phrase {
  return idx.phraseById.get((e as { phraseIds: string[] }).phraseIds[0])!;
}

// ---------- 1. Placement: luck cannot place a beginner ----------

describe('placement simulation (20,000 seeded runs per profile, real question builder)', () => {
  const level1 = stages.find((s) => s.level === 1)!;
  const keys = [...new Set(level1.items.map(sameItemKey))];

  /**
   * Share of runs in which a learner who knows `share` of Level 1's items passes the Level 1
   * stage (is placed at Level 1 or higher). Known items are answered right; an unknown item is a
   * blind guess on a 3-option question (1 in 3) and wrong when it has to be typed or built.
   */
  function placedRate(share: number, runs = 20000): number {
    let placed = 0;
    for (let run = 0; run < runs; run++) {
      const rand = rng(1000 + run * 7919 + Math.round(share * 100));
      const known = new Set(keys.filter(() => rand() < share));
      const ex = buildTestExercises(level1.items, {
        n: PLACEMENT_QUESTIONS,
        seed: 50000 + run,
        gender: run % 2 ? 'feminine' : 'masculine',
        name: 'Sara',
        allowTyping: false,
        prefix: 'sim',
        extra: idx.allPhrases,
      });
      let right = 0;
      for (const e of ex) {
        if (known.has(sameItemKey(targetOf(e)))) right++;
        else if ((e.kind === 'mcq' || e.kind === 'listen') && rand() < 1 / e.options.length) right++;
      }
      if (right / ex.length >= PLACEMENT_PASS) placed++;
    }
    return placed / runs;
  }

  it('asks 10 questions per level and needs 9 of them', () => {
    expect(PLACEMENT_QUESTIONS).toBe(10);
    expect(PLACEMENT_PASS).toBe(0.9);
    for (const s of stages) expect(buildTestExercises(s.items, { n: 10, seed: 1, gender: 'masculine', name: 'Sara', prefix: 'p', extra: idx.allPhrases })).toHaveLength(10);
  });

  it('knows nothing: placed at Level 1 or higher in at most 0.2% of runs', () => {
    const r = placedRate(0);
    console.info(`placement: knows 0% of Level 1 -> placed ${(r * 100).toFixed(2)}%`);
    expect(r).toBeLessThanOrEqual(0.002);
  });

  it('knows half of Level 1: placed at Level 1 or higher in at most 12% of runs', () => {
    const r = placedRate(0.5);
    console.info(`placement: knows 50% of Level 1 -> placed ${(r * 100).toFixed(2)}%`);
    expect(r).toBeLessThanOrEqual(0.12);
  });

  it('knows 95% of Level 1: placed at Level 1 or higher in at least 93% of runs', () => {
    const r = placedRate(0.95);
    console.info(`placement: knows 95% of Level 1 -> placed ${(r * 100).toFixed(2)}%`);
    expect(r).toBeGreaterThanOrEqual(0.93);
  });
});

// ---------- 2. Every choice question has exactly one right answer ----------

interface Shown {
  en?: string;
  roman?: string;
  urdu?: string;
}

/** The options as the learner sees them. */
function shownOptions(e: Exercise): Shown[] {
  if (e.kind === 'listen') return e.options.map((en, i) => ({ en, roman: e.optionRoman?.[i], urdu: e.optionUrdu?.[i] }));
  if (e.kind === 'mcq') return e.options.map((o) => ({ en: o.en, roman: o.roman, urdu: o.urdu }));
  return [];
}

/** Why two options cannot stand side by side, or null when they can. */
function clash(a: Shown, b: Shown): string | null {
  if (a.en && b.en) {
    const pa = meaningParts(a.en);
    const shared = meaningParts(b.en).find((m) => pa.includes(m));
    if (shared) return `shared meaning part "${shared}"`;
  }
  if (a.roman && b.roman && romanKeys(a.roman).join(' ') === romanKeys(b.roman).join(' ')) return `same romanKey "${a.roman}" / "${b.roman}"`;
  if (a.urdu && b.urdu && normalizeUrdu(a.urdu) === normalizeUrdu(b.urdu)) return `same Urdu "${a.urdu}"`;
  if (a.urdu && b.urdu && a.roman && b.roman && normalizeUrdu(a.urdu) + '|' + romanWords(a.roman).join(' ').toLowerCase() === normalizeUrdu(b.urdu) + '|' + romanWords(b.roman).join(' ').toLowerCase())
    return 'same item';
  return null;
}

/** Problems in one test: options that clash, order tiles that repeat. */
function audit(ex: Exercise[]): string[] {
  const out: string[] = [];
  for (const e of ex) {
    const opts = shownOptions(e);
    for (let i = 0; i < opts.length; i++)
      for (let j = i + 1; j < opts.length; j++) {
        const why = clash(opts[i], opts[j]);
        if (why) out.push(`${e.id}: ${why}`);
      }
    if (e.kind === 'order') {
      // Extra tiles never repeat a word of the answer (in any case or spelling) or each other.
      const extras = e.tokens.slice();
      for (const w of e.answer) extras.splice(extras.indexOf(w), 1);
      const answerKeys = new Set(e.answer.map((w) => romanKey(w)));
      const seen = new Set<string>();
      for (const w of extras) {
        const k = romanKey(w);
        if (answerKeys.has(k) || seen.has(k)) out.push(`${e.id}: duplicate tile "${w}"`);
        seen.add(k);
      }
      // No two tiles alike ignoring case, unless the sentence itself says a word twice.
      const lower = e.tokens.map((t) => t.toLowerCase());
      const answerLower = e.answer.map((t) => t.toLowerCase());
      const answerDupes = answerLower.length - new Set(answerLower).size;
      if (lower.length - new Set(lower).size > answerDupes) out.push(`${e.id}: duplicate tile ignoring case`);
    }
  }
  return out;
}

describe('distractor audit: 400 seeds for every unit test and placement stage', () => {
  const genders: Gender[] = ['masculine', 'feminine'];
  it('no two options share a meaning part, an item, a romanKey or an Urdu spelling; no order tile repeats', () => {
    const problems: string[] = [];
    let questions = 0;
    const sets: [string, Phrase[], boolean][] = [
      ...course.units.map((u): [string, Phrase[], boolean] => [`unit ${u.id}`, unitItems(u), u.level >= 2]),
      ...stages.map((s): [string, Phrase[], boolean] => [`placement L${s.level}`, s.items, s.level >= 2]),
    ];
    for (const [label, items, typing] of sets) {
      for (let seed = 0; seed < 400; seed++) {
        const ex = buildTestExercises(items, { n: 10, seed, gender: genders[seed % 2], name: 'Sara', allowTyping: typing, prefix: label, extra: idx.allPhrases });
        questions += ex.length;
        for (const p of audit(ex)) problems.push(`${label} seed ${seed}: ${p}`);
      }
    }
    expect(questions).toBeGreaterThan(90000);
    expect(problems.slice(0, 20)).toEqual([]);
  });

  it('a choice question always has three options and its answer among them', () => {
    for (const s of stages)
      for (let seed = 0; seed < 50; seed++)
        for (const e of buildTestExercises(s.items, { n: 10, seed, gender: 'masculine', name: 'Sara', allowTyping: true, prefix: 'x', extra: idx.allPhrases })) {
          if (e.kind !== 'mcq' && e.kind !== 'listen') continue;
          expect(e.options).toHaveLength(3);
          expect(e.answer).toBeGreaterThanOrEqual(0);
        }
  });

  it('the same item is never asked twice in one test', () => {
    for (const s of stages)
      for (let seed = 0; seed < 100; seed++) {
        const ex = buildTestExercises(s.items, { n: 10, seed, gender: 'masculine', name: 'Sara', prefix: 'x', extra: idx.allPhrases });
        const k = ex.map((e) => sameItemKey(targetOf(e)));
        expect(new Set(k).size, `L${s.level} seed ${seed}`).toBe(k.length);
      }
  });
});

// ---------- 3. Unit tests cover only what was taught ----------

/** A learner who took these lessons normally: each lesson's phrases met, then the lesson done. */
function tookLessons(ids: string[], s: ProgressState = initialState()): ProgressState {
  for (const id of ids) {
    const l = idx.lessonById.get(id)!;
    s = introducePhrases(s, [...l.phrases, ...(l.builds ?? [])].map((p) => p.id), today);
    s = completeLesson(s, id, 1, today).state;
  }
  return s;
}

describe('unit tests: only what has been taught', () => {
  const wu1 = course.units.find((u) => u.id === 'wu1')!;

  it('after w1-w3 the wu1 test has no phrase of w26', () => {
    const s = tookLessons(['w1', 'w2', 'w3']);
    const items = unitTestItems(wu1, s, idx);
    const w26 = new Set(idx.lessonById.get('w26')!.phrases.map((p) => p.id));
    expect(items.length).toBeGreaterThanOrEqual(UNIT_TEST_MIN_ITEMS);
    expect(items.filter((p) => w26.has(p.id))).toEqual([]);
    for (const p of items) expect(['w1', 'w2', 'w3']).toContain(idx.lessonByPhrase.get(p.id)!.id);
  });

  it('a lesson finished without meeting its words adds nothing; tested-out lessons add all their items', () => {
    const done = completeLesson(initialState(), 'w1', 1, today).state;
    expect(unitTestItems(wu1, done, idx)).toEqual([]);
    const out = testOut(initialState(), idx, course, 1, today);
    expect(unitTestItems(wu1, out, idx).length).toBe(unitItems(wu1).length);
  });

  it('a unit with fewer than 6 taught items does not start a test', () => {
    // Finished only part of w1: fewer than six items met.
    const l = idx.lessonById.get('w1')!;
    let s = introducePhrases(initialState(), l.phrases.slice(0, 3).map((p) => p.id), today);
    s = completeLesson(s, 'w1', 1, today).state;
    expect(unitTestOffered(wu1, s)).toBe(true); // the button stays visible
    expect(unitTestItems(wu1, s, idx).length).toBeLessThan(UNIT_TEST_MIN_ITEMS); // but the test waits
  });

  it('after placement, only units up to the placed level offer a test', () => {
    const s: ProgressState = { ...initialState(), placement: { date: today, level: 1 } };
    for (const u of course.units) expect(unitTestOffered(u, s), u.id).toBe(u.level <= 1);
    const none: ProgressState = { ...initialState(), placement: { date: today, level: 0 } };
    for (const u of course.units) expect(unitTestOffered(u, none), u.id).toBe(false);
  });
});

// ---------- 4. Tests do not teach or schedule (contract 7) ----------

describe('tests leave review cards and skills alone', () => {
  it('every placement stage and unit test, answered right and wrong, keeps Object.keys(cards) and skills', () => {
    const start = recordAnswer(tookLessons(['w1', 'w2']), { phraseIds: ['v-chai'], correct: true, firstTry: true, skill: 'reading' }, today);
    const sets = [...stages.map((s) => s.items), ...course.units.map(unitItems)];
    let s = start;
    let graded = 0;
    sets.forEach((items, k) => {
      const ex = buildTestExercises(items, { n: 10, seed: k, gender: 'masculine', name: 'Sara', allowTyping: true, prefix: 't', extra: idx.allPhrases });
      ex.forEach((e, i) => {
        const ids = (e as { phraseIds: string[] }).phraseIds;
        s = recordTestAnswer(s, { phraseIds: ids, correct: i % 2 === 0, firstTry: true }, today);
        s = recordTestSlip(s, ids, today);
        graded++;
      });
    });
    expect(graded).toBeGreaterThan(100);
    expect(Object.keys(s.cards).sort()).toEqual(Object.keys(start.cards).sort());
    expect(s.skills).toEqual(start.skills);
    // Cards that existed are graded, and the day still counts the answers.
    expect(s.days[today].exercises).toBeGreaterThan(start.days[today]?.exercises ?? 0);
    expect(s.placement).toBeUndefined();
  });
});

// ---------- 5. Speech matching ----------

/** The course's phrase with exactly this Roman spelling. */
function phrase(roman: string): Phrase {
  const p = idx.allPhrases.find((x) => romanWords(x.roman).join(' ').toLowerCase() === roman);
  if (!p) throw new Error(`no phrase "${roman}"`);
  return p;
}

describe('speech: wrong words are not accepted', () => {
  const pairs: [string, string][] = [
    ['main', 'hain'],
    ['haan', 'hoon'],
    ['chai', 'gaaye'],
    ['paanch', 'paani'],
    ['dada', 'dadi'],
    ['nana', 'nani'],
    ['bara', 'bura'],
    ['ammi', 'aadmi'],
    ['naam', 'kaam'],
    ['mera', 'meri'],
  ];
  it.each(pairs)('%s and %s never match each other (Urdu script or Roman, both ways)', (a, b) => {
    const pa = phrase(a);
    const pb = phrase(b);
    for (const [said, target] of [
      [pa, pb],
      [pb, pa],
    ]) {
      expect(assessSpeech([said.urdu], [{ roman: target.roman, urdu: target.urdu }]).status, `${said.roman} -> ${target.roman}`).not.toBe('match');
      expect(assessSpeech([said.roman], [{ roman: target.roman, urdu: target.urdu }]).status, `${said.roman} -> ${target.roman} (Roman)`).not.toBe('match');
      // and each still matches itself
      expect(assessSpeech([target.urdu], [{ roman: target.roman, urdu: target.urdu }]).status).toBe('match');
    }
  });

  it('every sentence ending in hai / hoon / hain stops matching once "nahi" is inserted', () => {
    let checked = 0;
    const neg = /(^|\s)(نہیں|نہ|مت)(\s|$)/;
    for (const p of idx.allPhrases) {
      const words = romanWords(p.roman).map((w) => w.toLowerCase());
      if (!['hai', 'hoon', 'hain'].includes(words[words.length - 1])) continue;
      if (words.some((w) => ['nahi', 'na', 'mat'].includes(w)) || neg.test(normalizeUrdu(p.urdu))) continue; // already negative
      for (const t of speechTargets(p)) {
        const u = normalizeUrdu(t.urdu).split(' ');
        const r = romanWords(t.roman);
        if (u.length < 2 || /\{/.test(t.urdu)) continue;
        const saidU = [...u.slice(0, -1), 'نہیں', u[u.length - 1]].join(' ');
        const saidR = [...r.slice(0, -1), 'nahi', r[r.length - 1]].join(' ');
        expect(assessSpeech([u.join(' ')], [t]).status, p.id).toBe('match');
        expect(assessSpeech([saidU], [t]).status, `${p.id}: ${saidU}`).not.toBe('match');
        expect(assessSpeech([saidR], [t]).status, `${p.id}: ${saidR}`).not.toBe('match');
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('numbers heard as digits count as the number words', () => {
    const paanch = phrase('paanch');
    const das = phrase('das');
    const sau = phrase('sau');
    const t = (p: Phrase) => [{ roman: p.roman, urdu: p.urdu }];
    expect(assessSpeech(['5'], t(paanch)).status).toBe('match');
    expect(assessSpeech(['۵'], t(paanch)).status).toBe('match');
    expect(assessSpeech(['10'], t(das)).status).toBe('match');
    expect(assessSpeech(['100'], t(sau)).status).toBe('match');
    expect(assessSpeech(['6'], t(paanch)).status).not.toBe('match');
  });

  it('extra words heard count against the match', () => {
    expect(assessSpeech(['میں ٹھیک ہوں آپ کیسے ہیں'], [{ roman: 'Main theek hoon.', urdu: 'میں ٹھیک ہوں۔' }]).status).not.toBe('match');
  });
});
