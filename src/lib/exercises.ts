// Builds exercise sequences from lesson data. The lesson UI only knows about these
// Exercise objects, so new lessons need data only — no new interface code.
// Exercises are plain data (no functions, Sets or class instances), so a lesson in progress
// can be saved and resumed (see resume.ts).
import type { CourseIndexes } from '../content/loader';
import type { Playable } from '../services/audio';
import type {
  Course,
  DialogueLine,
  FormPair,
  Gendered,
  Lesson,
  LessonDialogue,
  SentencePattern,
  Phrase,
  ReadAloudPassage,
  SpokenQuestion,
} from '../types';
import type { Pace, Skill } from './progress';
import { fillSlots, normalizeUrdu, romanWords } from './text';

// ---------- Random helpers (seeded, so a session is stable while it runs) ----------

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(arr: T[], rand: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function sample<T>(arr: T[], n: number, rand: () => number): T[] {
  return shuffle(arr, rand).slice(0, n);
}

// ---------- Phrase helpers ----------

export type Gender = 'masculine' | 'feminine';

/** The form to show this learner first (respects speaker gender where relevant). */
export function displayForm(p: Phrase, gender: Gender, name: string): FormPair {
  let form: FormPair = { roman: p.roman, urdu: p.urdu };
  if (p.genderVariants && p.genderVariants.by === 'speaker') form = p.genderVariants[gender];
  return { roman: fillSlots(form.roman, name), urdu: fillSlots(form.urdu, name) };
}

/**
 * A dialogue line, conversation line, reply or question as this learner should see and hear it:
 * the feminine form `f` when the learner is a woman and the line has one (contract K2).
 */
export function forGender(line: FormPair & Gendered, fem: boolean): FormPair {
  return fem && line.f ? { roman: line.f.roman, urdu: line.f.urdu } : { roman: line.roman, urdu: line.urdu };
}

/** Every acceptable Roman Urdu answer for a phrase (slots kept as wildcards). */
export function acceptedRoman(p: Phrase): string[] {
  const out = [p.roman, ...(p.accept ?? [])];
  if (p.genderVariants) out.push(p.genderVariants.masculine.roman, p.genderVariants.feminine.roman);
  return [...new Set(out)];
}

/** Acceptable spoken forms in both scripts, for speech-recognition comparison. */
export function speechTargets(p: Phrase): FormPair[] {
  const out: FormPair[] = [{ roman: p.roman, urdu: p.urdu }];
  if (p.genderVariants) out.push(p.genderVariants.masculine, p.genderVariants.feminine);
  for (const a of p.accept ?? []) out.push({ roman: a, urdu: p.urdu });
  return out;
}

export const speechKey = (p: Phrase) => p.id;

// ---------- Exercise model ----------

export interface Option {
  label: string;
  sub?: string;
  urdu?: string;
  /** Picture card (word lessons). */
  emoji?: string;
  /** The option's Roman Urdu and meaning, so Leni can say what a wrong pick actually means. */
  roman?: string;
  en?: string;
}

export type Exercise =
  | { kind: 'intro'; id: string; phrase: Phrase }
  | {
      kind: 'mcq';
      id: string;
      prompt: string;
      promptSub?: string;
      promptPhrase?: Phrase;
      options: Option[];
      answer: number;
      explain?: string;
      phraseIds: string[];
      optionsAreRoman: boolean;
      /** The phrase being tested (phrase-based questions only). */
      phrase?: Phrase;
    }
  | {
      kind: 'listen';
      id: string;
      phrase: Phrase;
      options: string[];
      answer: number;
      phraseIds: string[];
      /** Roman Urdu / Urdu of each option, so a wrong pick can be explained and the question asked another way. */
      optionRoman?: string[];
      optionUrdu?: string[];
    }
  | { kind: 'match'; id: string; pairs: { phraseId: string; en: string; roman: string }[]; phraseIds: string[] }
  | { kind: 'order'; id: string; en: string; roman: string; urdu: string; tokens: string[]; answer: string[]; explain?: string; phraseIds: string[] }
  | { kind: 'translate'; id: string; phrase: Phrase; accepted: string[]; phraseIds: string[] }
  | { kind: 'fill'; id: string; roman: string; urdu: string; en: string; options: string[]; answer: number; explain: string; phraseIds: string[] }
  | {
      kind: 'complete';
      id: string;
      context: DialogueLine[];
      prompt: string;
      options: (FormPair & { en: string } & Gendered)[];
      answer: number;
      explain: string;
      phraseIds: string[];
    }
  | { kind: 'flashcard'; id: string; phrase: Phrase; direction: 'en-roman' | 'roman-en'; phraseIds: string[] }
  | { kind: 'repeat'; id: string; phrase: Phrase }
  | { kind: 'spokenQA'; id: string; question: SpokenQuestion }
  | { kind: 'readAloud'; id: string; passage: ReadAloudPassage }
  | { kind: 'dialogue'; id: string; mode: 'listen' | 'speak'; dialogue: LessonDialogue }
  | { kind: 'tip'; id: string; text: string; example?: Phrase }
  | { kind: 'pattern'; id: string; pattern: SentencePattern; examples: Phrase[] }
  /** Anticipation: see the English, try to say it in Urdu, then hear and check the answer. */
  | { kind: 'say'; id: string; phrase: Phrase; hintWords: string[]; phraseIds: string[] };

export type ExerciseKind = Exercise['kind'];

/** Exercises that must be answered correctly to advance (wrong answers come back later). */
export const GRADED: ExerciseKind[] = ['mcq', 'listen', 'match', 'order', 'translate', 'fill', 'complete', 'say'];
/** Speaking exercises: always skippable, never block progress. */
export const SPEAKING: ExerciseKind[] = ['repeat', 'spokenQA', 'readAloud'];

/** Which skill an exercise practises (for adapting future lessons). */
export function skillOf(e: Exercise): Skill | undefined {
  switch (e.kind) {
    case 'listen':
      return 'listening';
    case 'mcq':
    case 'match':
    case 'complete':
    case 'flashcard':
      return 'reading';
    case 'order':
    case 'translate':
    case 'fill':
      return 'writing';
    case 'say':
      return 'speaking';
    default:
      return undefined;
  }
}

export const isGraded = (e: Exercise) => GRADED.includes(e.kind);

const multiWord = (p: Phrase) => romanWords(p.roman).length >= 3 && !p.slot;

function distractorPool(lesson: Lesson, idx: CourseIndexes): Phrase[] {
  const unit = idx.unitByLesson.get(lesson.id);
  const unitPhrases = unit ? unit.lessons.flatMap((l) => l.phrases) : [];
  return unitPhrases.length >= 4 ? unitPhrases : idx.allPhrases;
}

/**
 * Up to n wrong options for p, taken from the candidate groups in order of preference (shuffled
 * within a group). Never repeats the answer's meaning or spelling, or another option's; for
 * picture cards, never the answer's picture either.
 */
function distractors(p: Phrase, groups: Phrase[][], n: number, rand: () => number, picture = false): Phrase[] {
  const out: Phrase[] = [];
  const ens = new Set([p.en.toLowerCase()]);
  const romans = new Set([p.roman.toLowerCase()]);
  const emojis = new Set(p.emoji ? [p.emoji] : []);
  for (const g of groups) {
    for (const x of shuffle(g, rand)) {
      if (out.length >= n) return out;
      const en = x.en.toLowerCase();
      const roman = x.roman.toLowerCase();
      if (x.id === p.id || ens.has(en) || romans.has(roman)) continue;
      if (picture && (!x.emoji || emojis.has(x.emoji))) continue;
      out.push(x);
      ens.add(en);
      romans.add(roman);
      if (x.emoji) emojis.add(x.emoji);
    }
  }
  return out;
}

function optionOf(o: Phrase, gender: Gender, name: string): Option {
  const f = displayForm(o, gender, name);
  return { label: f.roman, urdu: f.urdu, roman: f.roman, en: fillSlots(o.en, name) };
}

function mcqFor(p: Phrase, pool: Phrase[] | Phrase[][], rand: () => number, gender: Gender, name: string, id: string): Exercise {
  const groups = Array.isArray(pool[0]) ? (pool as Phrase[][]) : [pool as Phrase[]];
  const opts = shuffle([p, ...distractors(p, groups, 2, rand)], rand);
  return {
    kind: 'mcq',
    id,
    prompt: `How do you say "${fillSlots(p.en, name)}"?`,
    options: opts.map((o) => optionOf(o, gender, name)),
    answer: opts.indexOf(p),
    explain: p.note,
    phraseIds: [p.id],
    optionsAreRoman: true,
    phrase: p,
  };
}

function comprehensionMcq(p: Phrase, pool: Phrase[], rand: () => number, gender: Gender, name: string, id: string): Exercise {
  const opts = shuffle([p, ...distractors(p, [pool], 2, rand)], rand);
  const f = displayForm(p, gender, name);
  return {
    kind: 'mcq',
    id,
    prompt: 'What does this mean?',
    promptSub: f.roman,
    promptPhrase: p,
    options: opts.map((o) => ({ ...optionOf(o, gender, name), label: fillSlots(o.en, name) })),
    answer: opts.indexOf(p),
    explain: p.literal ? `Word for word: "${p.literal}".` : p.note,
    phraseIds: [p.id],
    optionsAreRoman: false,
    phrase: p,
  };
}

function listenFor(p: Phrase, pool: Phrase[] | Phrase[][], rand: () => number, name: string, id: string, gender: Gender = 'masculine'): Exercise {
  const groups = Array.isArray(pool[0]) ? (pool as Phrase[][]) : [pool as Phrase[]];
  const opts = shuffle([p, ...distractors(p, groups, 2, rand)], rand);
  return {
    kind: 'listen',
    id,
    phrase: p,
    options: opts.map((o) => fillSlots(o.en, name)),
    answer: opts.indexOf(p),
    phraseIds: [p.id],
    optionRoman: opts.map((o) => displayForm(o, gender, name).roman),
    optionUrdu: opts.map((o) => displayForm(o, gender, name).urdu),
  };
}

/** "Which one is 'water'?" — picture cards, used the first time a word is practised. */
function pictureFor(w: Phrase, groups: Phrase[][], rand: () => number, gender: Gender, name: string, id: string): Exercise {
  let others = distractors(w, groups, 2, rand, true);
  // Not enough words with their own picture: fill up with words that have none (never the answer's picture).
  if (others.length < 2) others = distractors(w, [others, ...groups.map((g) => g.filter((x) => !x.emoji))], 2, rand);
  const opts = shuffle([w, ...others], rand);
  return {
    kind: 'mcq',
    id,
    prompt: `Which one is "${fillSlots(w.en, name)}"?`,
    options: opts.map((o) => ({ ...optionOf(o, gender, name), emoji: o.emoji })),
    answer: opts.indexOf(w),
    explain: w.note,
    phraseIds: [w.id],
    optionsAreRoman: true,
    phrase: w,
  };
}

function orderFor(id: string, en: string, roman: string, urdu: string, distractorWords: string[], rand: () => number, phraseIds: string[], explain?: string): Exercise {
  const answer = romanWords(roman);
  return { kind: 'order', id, en, roman, urdu, answer, tokens: shuffle([...answer, ...distractorWords], rand), explain, phraseIds };
}

/** "Say it" (anticipation). Single words get no hint tiles: the word itself would be the hint. */
function sayFor(p: Phrase, id: string, rand: () => number, gender: Gender, name: string): Exercise {
  const words = romanWords(displayForm(p, gender, name).roman).map((w) => w.replace(/[.,!?]/g, ''));
  return { kind: 'say', id, phrase: p, hintWords: words.length >= 2 ? shuffle(words, rand) : [], phraseIds: [p.id] };
}

export interface BuildOptions {
  gender: Gender;
  name: string;
  seed?: number;
  /** relaxed = smaller steps and no typing; fast = more building and typing. */
  pace?: Pace;
  /** The skill the learner has been finding hardest; gets extra practice. */
  weakSkill?: Skill | null;
  /** Phrases from earlier lessons that are due or were missed — reviewed first as a warm-up. */
  warmup?: Phrase[];
}

/**
 * A lesson's authored exercises as Exercise objects (shared by every lesson builder).
 * `only` keeps those types, in that order (stable within a type); `max` caps the count.
 */
export function authoredExercises(
  lesson: Lesson,
  rand: () => number,
  opts: { course?: Course; only?: ('complete' | 'fill' | 'order' | 'mcq' | 'spokenQA' | 'readAloud')[]; max?: number } = {},
): Exercise[] {
  let list = lesson.exercises ?? [];
  const only = opts.only;
  if (only) list = list.filter((e) => only.includes(e.type)).sort((a, b) => only.indexOf(a.type) - only.indexOf(b.type));
  const out: Exercise[] = [];
  for (const ex of list) {
    if (out.length >= (opts.max ?? Infinity)) break;
    switch (ex.type) {
      case 'complete':
        out.push({ kind: 'complete', id: ex.id, context: ex.context, prompt: ex.prompt, options: ex.options, answer: ex.answer, explain: ex.explain, phraseIds: [] });
        break;
      case 'fill':
        out.push({ kind: 'fill', id: ex.id, roman: ex.roman, urdu: ex.urdu, en: ex.en, options: ex.options, answer: ex.answer, explain: ex.explain, phraseIds: [] });
        break;
      case 'mcq':
        out.push({ kind: 'mcq', id: ex.id, prompt: ex.prompt, options: ex.options.map((o) => ({ label: o })), answer: ex.answer, explain: ex.explain, phraseIds: [], optionsAreRoman: false });
        break;
      case 'order':
        out.push(orderFor(ex.id, ex.en, ex.roman, ex.urdu, ex.distractors ?? [], rand, [], ex.explain));
        break;
      case 'spokenQA': {
        const q = opts.course?.speaking.questions.find((x) => x.id === ex.questionId);
        if (q) out.push({ kind: 'spokenQA', id: ex.id, question: q });
        break;
      }
      case 'readAloud': {
        const p = opts.course?.speaking.passages.find((x) => x.id === ex.passageId);
        if (p) out.push({ kind: 'readAloud', id: ex.id, passage: p });
        break;
      }
    }
  }
  return out;
}

/**
 * A situation lesson (u1–u8), taught like a class:
 *  1. warm-up from earlier lessons (spaced recall),
 *  2. listen to a short real conversation that uses today's phrases,
 *  3. small steps: meet 2–4 phrases → recognise them by ear → choose → build → say,
 *  4. mixed practice and the lesson's authored exercises,
 *  5. have the conversation yourself, speaking your part.
 */
export function buildLessonExercises(lesson: Lesson, course: Course, idx: CourseIndexes, opts: BuildOptions): Exercise[] {
  const rand = rng(opts.seed ?? Date.now());
  const { gender, name } = opts;
  const pace = opts.pace ?? 'steady';
  // Distractors come from this lesson first, so learners choose between phrases they've just met.
  const pool = lesson.phrases.length >= 4 ? lesson.phrases : distractorPool(lesson, idx);
  const out: Exercise[] = [];
  const phrases = lesson.phrases;
  const chunkSize = pace === 'relaxed' ? 2 : pace === 'fast' ? 4 : 3;
  let n = 0;
  const nid = (k: string) => `${lesson.id}:${k}:${n++}`;
  const recognise = (p: Phrase, k: string): Exercise => listenFor(p, [pool, idx.allPhrases], rand, name, nid(k), gender);
  const build = (p: Phrase): Exercise => {
    const f = displayForm(p, gender, name);
    if (!multiWord(p) && pace === 'relaxed') return mcqFor(p, [pool, idx.allPhrases], rand, gender, name, nid('choose')); // gentle pace: no typing
    if (pace === 'fast' || !multiWord(p)) return { kind: 'translate', id: nid('translate'), phrase: p, accepted: acceptedRoman(p), phraseIds: [p.id] };
    const extra = sample(pool.flatMap((x) => romanWords(x.roman)).filter((w) => !romanWords(f.roman).includes(w) && !w.includes('{')), 1, rand);
    return orderFor(nid('build'), fillSlots(p.en, name), f.roman, f.urdu, extra, rand, [p.id]);
  };

  // 1. Warm-up from earlier lessons
  for (const p of (opts.warmup ?? []).slice(0, 3)) out.push(recognise(p, 'warm'));

  // 2. Hear the whole conversation first
  if (lesson.dialogue) out.push({ kind: 'dialogue', id: nid('dialogue-listen'), mode: 'listen', dialogue: lesson.dialogue });
  // Grammar/culture tips are taught inside the lesson, one per step, with an example from the lesson.
  const tips = [...(lesson.tips ?? [])];
  const tipFor = (chunk: Phrase[]): Exercise | null => {
    const text = tips.shift();
    if (!text) return null;
    const example = chunk.find((p) => romanWords(p.roman).length >= 2) ?? chunk[0];
    return { kind: 'tip', id: nid('tip'), text, example };
  };

  // 3. Small steps
  for (let i = 0; i < phrases.length; i += chunkSize) {
    const chunk = phrases.slice(i, i + chunkSize);
    const tip = tipFor(chunk);
    if (tip) out.push(tip);
    for (const p of chunk) out.push({ kind: 'intro', id: nid('intro'), phrase: p });
    const shuffled = shuffle(chunk, rand);
    // recognise by ear: every phrase on relaxed, two otherwise
    for (const p of shuffled.slice(0, pace === 'relaxed' ? chunk.length : 2)) out.push(recognise(p, 'recognise'));
    // then choose the Urdu for the English, so both directions get practised
    if (shuffled[0]) out.push(mcqFor(shuffled[0], [pool, idx.allPhrases], rand, gender, name, nid('mcq')));
    // produce one phrase
    const buildable = shuffled.find(multiWord) ?? shuffled[0];
    out.push(build(buildable));
    // say one out loud
    out.push({ kind: 'repeat', id: nid('repeat'), phrase: shuffled[shuffled.length - 1] });
    // extra practice on the learner's weakest skill
    const w = shuffled[1] ?? shuffled[0];
    if (opts.weakSkill === 'listening') out.push(listenFor(w, [pool, idx.allPhrases], rand, name, nid('extra-listen'), gender));
    else if (opts.weakSkill === 'reading') out.push(comprehensionMcq(w, pool, rand, gender, name, nid('extra-read')));
    else if (opts.weakSkill === 'writing') out.push(build(w));
    else if (opts.weakSkill === 'speaking') out.push({ kind: 'repeat', id: nid('extra-say'), phrase: w });
  }

  // 4. Mixed practice over the whole lesson
  const matchPhrases = sample(phrases, Math.min(4, phrases.length), rand);
  if (matchPhrases.length >= 3) {
    out.push({
      kind: 'match',
      id: nid('match'),
      pairs: matchPhrases.map((p) => ({ phraseId: p.id, en: fillSlots(p.en, name), roman: displayForm(p, gender, name).roman })),
      phraseIds: matchPhrases.map((p) => p.id),
    });
  }
  out.push(comprehensionMcq(sample(phrases, 1, rand)[0], pool, rand, gender, name, nid('mcq-en')));
  const typeCount = pace === 'fast' ? 2 : pace === 'steady' ? 1 : 0;
  for (const p of sample(phrases.filter((x) => romanWords(x.roman).length <= 6), typeCount, rand)) {
    out.push({ kind: 'translate', id: nid('translate'), phrase: p, accepted: acceptedRoman(p), phraseIds: [p.id] });
  }

  // Authored exercises from the lesson file.
  out.push(...authoredExercises(lesson, rand, { course }));

  // 5. Now have the conversation yourself
  if (lesson.dialogue) out.push({ kind: 'dialogue', id: nid('dialogue-speak'), mode: 'speak', dialogue: lesson.dialogue });
  return out;
}

/** Sentence lessons stay short: the pattern comes quickly, then the learner builds. */
export const PATTERN_BUILDS = { steady: 6, relaxed: 5, fast: 6 } as const;

/**
 * "Building Blocks" lesson: one sentence pattern, reached quickly. Words already known are
 * checked together (not one by one), new words are taught, then the learner builds sentences —
 * with tiles first, then from memory — hears a new combination, recalls an earlier one, has the
 * conversation, and finishes by saying one sentence from memory.
 */
export function buildPatternLesson(
  lesson: Lesson,
  idx: CourseIndexes,
  opts: BuildOptions & { previousBuilds?: Phrase[]; /** normalised Urdu of words already learned */ known?: Set<string> },
): Exercise[] {
  const rand = rng(opts.seed ?? Date.now());
  const { gender, name } = opts;
  const pace = opts.pace ?? 'steady';
  const words = lesson.phrases;
  const builds = lesson.builds ?? [];
  const out: Exercise[] = [];
  let n = 0;
  const nid = (k: string) => `${lesson.id}:${k}:${n++}`;
  const say = (p: Phrase, k = 'say'): Exercise => sayFor(p, nid(k), rand, gender, name);
  const tiles = (p: Phrase): Exercise => {
    const f = displayForm(p, gender, name);
    const inSentence = new Set(romanWords(f.roman).map((w) => w.toLowerCase()));
    const extra = sample(
      [...new Set(words.flatMap((w) => romanWords(w.roman)))].filter((w) => !inSentence.has(w.toLowerCase()) && !w.includes('{')),
      pace === 'fast' ? 3 : 2,
      rand,
    );
    return orderFor(nid('build'), fillSlots(p.en, name), f.roman, f.urdu, extra, rand, [p.id]);
  };

  // 1. Warm-up: say earlier sentences from memory (the one missed last time comes first)
  for (const p of (opts.previousBuilds ?? []).slice(0, pace === 'relaxed' ? 1 : 2)) out.push(say(p, 'warm'));
  // 2. Hear today's conversation first
  if (lesson.dialogue) out.push({ kind: 'dialogue', id: nid('dialogue-listen'), mode: 'listen', dialogue: lesson.dialogue });
  // 3. Words: the ones already learned are checked together, new ones are taught
  const isKnown = (w: Phrase) => !!opts.known?.has(normalizeUrdu(w.urdu));
  const known = words.filter(isKnown);
  const fresh = words.filter((w) => !isKnown(w));
  if (known.length >= 3) {
    const group = sample(known, 4, rand);
    out.push({
      kind: 'match',
      id: nid('known'),
      pairs: group.map((p) => ({ phraseId: p.id, en: fillSlots(p.en, name), roman: displayForm(p, gender, name).roman })),
      phraseIds: group.map((p) => p.id),
    });
  } else if (known.length) {
    out.push(listenFor(known[0], [words, idx.allPhrases], rand, name, nid('known'), gender));
  }
  fresh.forEach((w, i) => {
    out.push({ kind: 'intro', id: nid('intro'), phrase: w });
    if (i >= 2) out.push(listenFor(w, [fresh.slice(0, i + 1), known, words, idx.allPhrases], rand, name, nid('word'), gender));
  });
  // 4. The pattern
  if (lesson.pattern) out.push({ kind: 'pattern', id: nid('pattern'), pattern: lesson.pattern, examples: builds.slice(0, 2) });
  // 5. Build sentences: the first four, plus two more chosen for this attempt
  const count = PATTERN_BUILDS[pace];
  const chosen = [...builds.slice(0, 4), ...shuffle(builds.slice(4), rand)].slice(0, count);
  const unchosen = builds.filter((b) => !chosen.includes(b) && !b.slot);
  const tileCount = pace === 'relaxed' ? 3 : pace === 'fast' ? 1 : 2;
  chosen.forEach((b, j) => {
    const canTile = !b.slot && romanWords(b.roman).length >= 2;
    out.push(j < tileCount && canTile ? tiles(b) : say(b));
    // understand a sentence by ear — a new combination when there is one
    if (j === 2) out.push(listenFor(unchosen[0] ?? chosen[1] ?? b, [builds], rand, name, nid('understand'), gender));
    // recall the first sentence after a gap
    if (j === 4 && chosen[0]) out.push(say(chosen[0], 'recall'));
  });
  // 6. Have the conversation
  if (lesson.dialogue) out.push({ kind: 'dialogue', id: nid('dialogue-speak'), mode: 'speak', dialogue: lesson.dialogue });
  // 7. One sentence from memory to finish
  const last = chosen[2] ?? chosen[chosen.length - 1];
  if (last) out.push(say(last, 'final'));
  return out;
}

/** Word lessons never run longer than this. */
export const WORD_LESSON_CAP = 22;

/**
 * Word lesson, taught like a class: each new word is modelled (intro), the first one said
 * together (repeat), picked from pictures straight away (contrasting it with words just met),
 * and heard again one step later with no text. Then all the words are connected (match), used
 * at once in a tiny real exchange (the lesson's authored exercises), and finally said from the
 * English cue (ask, pause, confirm).
 */
export function buildWordLesson(
  lesson: Lesson,
  opts: BuildOptions & { earlier?: Phrase[]; review?: Phrase[]; allowTyping?: boolean; /** hard word from last time: opens the lesson */ callback?: Phrase },
): Exercise[] {
  const rand = rng(opts.seed ?? Date.now());
  const { gender, name } = opts;
  const pace = opts.pace ?? 'steady';
  const items = lesson.phrases;
  const earlier = (opts.earlier ?? []).filter((p) => !items.includes(p));
  // The most recent lessons first: those are the words the learner is most likely to confuse.
  const recentEarlier = earlier.slice(-12);
  type Tag = 'core' | 'review' | 'hear' | 'typed' | 'tiles';
  const out: { ex: Exercise; tag: Tag }[] = [];
  const push = (ex: Exercise, tag: Tag = 'core') => out.push({ ex, tag });
  let n = 0;
  const nid = (k: string) => `${lesson.id}:${k}:${n++}`;

  // 0. The word that was hard last time, by ear
  if (opts.callback) push(listenFor(opts.callback, [recentEarlier, earlier, items], rand, name, nid('warm'), gender));

  // 1. Teach each word: model it, (say the first one together), pick it from pictures, and hear
  //    the previous one again with no text.
  items.forEach((w, i) => {
    push({ kind: 'intro', id: nid('intro'), phrase: w });
    if (i === 0) push({ kind: 'repeat', id: nid('repeat'), phrase: w });
    push(pictureFor(w, [items.slice(0, i), recentEarlier, earlier, items.slice(i + 1)], rand, gender, name, nid('picture')));
    if (i >= 1) push(listenFor(items[i - 1], [items.slice(0, i + 1), recentEarlier, earlier, items], rand, name, nid('hear'), gender), 'hear');
  });
  // 2. Halfway: connect all the new words
  const pairs = items.length >= 3 ? items.slice(0, 5) : [...items, ...sample(earlier, 3 - items.length, rand)];
  if (pairs.length >= 3) {
    push({
      kind: 'match',
      id: nid('match'),
      pairs: pairs.map((p) => ({ phraseId: p.id, en: fillSlots(p.en, name), roman: displayForm(p, gender, name).roman })),
      phraseIds: pairs.map((p) => p.id),
    });
  }
  // 3. The last word again, by ear
  const lastWord = items[items.length - 1];
  if (lastWord) push(listenFor(lastWord, [items, recentEarlier, earlier], rand, name, nid('hear'), gender), 'hear');
  // 4. Use them at once in a tiny real exchange (authored: order first, then complete)
  const authored = authoredExercises(lesson, rand, { only: ['order', 'complete'], max: 2 });
  for (const ex of authored) push(ex);
  if (!authored.length) {
    // No exchange written for this lesson: build its two-word items from tiles instead.
    const pool = [...items, ...recentEarlier];
    for (const w of items.filter((x) => romanWords(x.roman).length >= 2 && !x.slot).slice(0, 2)) {
      const f = displayForm(w, gender, name);
      const own = romanWords(f.roman).map((t) => t.toLowerCase());
      const extra = sample([...new Set(pool.flatMap((x) => romanWords(x.roman)))].filter((t) => !own.includes(t.toLowerCase()) && !t.includes('{')), 1, rand);
      push(orderFor(nid('build'), fillSlots(w.en, name), f.roman, f.urdu, extra, rand, [w.id]), 'tiles');
    }
  }
  // 5. A couple of words from earlier lessons (due ones first; none on a gentle pace)
  const reviewPool = [...items, ...earlier];
  (opts.review ?? [])
    .filter((p) => !items.includes(p))
    .slice(0, pace === 'relaxed' ? 0 : 2)
    .forEach((w, k) => {
      push(
        k % 2 ? comprehensionMcq(w, reviewPool, rand, gender, name, nid('review')) : listenFor(w, [reviewPool], rand, name, nid('review'), gender),
        'review',
      );
    });
  // 6. Typing, only for quick learners a few lessons in
  if (opts.allowTyping && pace === 'fast' && items.length) {
    const w = sample(items, 1, rand)[0];
    push({ kind: 'translate', id: nid('translate'), phrase: w, accepted: acceptedRoman(w), phraseIds: [w.id] }, 'typed');
  }
  // 7. Finish: say each new word from the English cue, then hear Leni (at most four)
  for (const w of shuffle(items.slice(-4), rand)) push(sayFor(w, nid('final'), rand, gender, name));

  // Hard cap: drop review first, then listen checks beyond the third, then typing, then tiles.
  const dropLast = (tag: Tag) => {
    for (let i = out.length - 1; i >= 0; i--) {
      if (out[i].tag === tag) {
        out.splice(i, 1);
        return true;
      }
    }
    return false;
  };
  while (out.length > WORD_LESSON_CAP) {
    if (dropLast('review')) continue;
    if (out.filter((o) => o.tag === 'hear').length > 3 && dropLast('hear')) continue;
    if (dropLast('typed')) continue;
    if (dropLast('tiles')) continue;
    break;
  }
  return out.map((o) => o.ex);
}

/** Mixed review from due/weak phrases: recall in both directions, listening and flashcards. */
export function buildReviewExercises(phrases: Phrase[], idx: CourseIndexes, opts: BuildOptions & { mode?: 'mixed' | 'flashcards' | 'listening' | 'recall' }): Exercise[] {
  const rand = rng(opts.seed ?? Date.now());
  const mode = opts.mode ?? 'mixed';
  const out: Exercise[] = [];
  phrases.forEach((p, i) => {
    const lesson = idx.lessonByPhrase.get(p.id);
    const pool = lesson ? distractorPool(lesson, idx) : idx.allPhrases;
    const id = `review:${p.id}:${i}`;
    if (idx.buildIds.has(p.id) && mode !== 'listening') {
      out.push({ kind: 'say', id, phrase: p, hintWords: shuffle(romanWords(displayForm(p, opts.gender, opts.name).roman), rand), phraseIds: [p.id] });
      return;
    }
    const kind =
      mode === 'flashcards'
        ? 'flash'
        : mode === 'listening'
          ? 'listen'
          : mode === 'recall'
            ? 'translate'
            : (['flash', 'mcq', 'listen', 'translate', 'mcq-en'] as const)[i % 5];
    switch (kind) {
      case 'flash':
        out.push({ kind: 'flashcard', id, phrase: p, direction: rand() < 0.5 ? 'en-roman' : 'roman-en', phraseIds: [p.id] });
        break;
      case 'listen':
        out.push(listenFor(p, [pool, idx.allPhrases], rand, opts.name, id, opts.gender));
        break;
      case 'translate':
        out.push({ kind: 'translate', id, phrase: p, accepted: acceptedRoman(p), phraseIds: [p.id] });
        break;
      case 'mcq':
        out.push(mcqFor(p, [pool, idx.allPhrases], rand, opts.gender, opts.name, id));
        break;
      default:
        out.push(comprehensionMcq(p, pool, rand, opts.gender, opts.name, id));
    }
  });
  return out;
}

/** Matching game from a set of phrases (groups of 4). */
export function buildMatchExercises(phrases: Phrase[], opts: BuildOptions): Exercise[] {
  const out: Exercise[] = [];
  for (let i = 0; i + 3 <= phrases.length; i += 4) {
    const group = phrases.slice(i, i + 4);
    out.push({
      kind: 'match',
      id: `match:${i}`,
      pairs: group.map((p) => ({ phraseId: p.id, en: fillSlots(p.en, opts.name), roman: displayForm(p, opts.gender, opts.name).roman })),
      phraseIds: group.map((p) => p.id),
    });
  }
  return out;
}

/** Word-order sprint from multi-word phrases. */
export function buildOrderExercises(phrases: Phrase[], opts: BuildOptions): Exercise[] {
  const rand = rng(opts.seed ?? Date.now());
  return phrases.filter(multiWord).map((p, i) => {
    const f = displayForm(p, opts.gender, opts.name);
    return orderFor(`order:${p.id}:${i}`, p.en, f.roman, f.urdu, [], rand, [p.id]);
  });
}

// ---------- Mistakes are teaching moments ----------

/**
 * What to do after a mistake. For a phrase-based choice or listening question: an ungraded intro
 * card for the phrase (shown next), then the same question asked the other way round (Roman
 * Urdu choice <-> listening), built from the options already on the exercise. Anything else
 * comes back as itself with a new id.
 */
export function reteach(ex: Exercise): Exercise[] {
  if (ex.kind === 'mcq' && ex.phrase && ex.options.every((o) => o.roman && o.en)) {
    return [
      { kind: 'intro', id: `${ex.id}:reteach`, phrase: ex.phrase },
      {
        kind: 'listen',
        id: `${ex.id}:again`,
        phrase: ex.phrase,
        options: ex.options.map((o) => o.en!),
        answer: ex.answer,
        phraseIds: ex.phraseIds,
        optionRoman: ex.options.map((o) => o.roman!),
        optionUrdu: ex.options.map((o) => o.urdu ?? ''),
      },
    ];
  }
  if (ex.kind === 'listen' && ex.optionRoman && ex.optionRoman.length === ex.options.length) {
    const roman = ex.optionRoman;
    return [
      { kind: 'intro', id: `${ex.id}:reteach`, phrase: ex.phrase },
      {
        kind: 'mcq',
        id: `${ex.id}:again`,
        prompt: `How do you say "${ex.options[ex.answer]}"?`,
        options: ex.options.map((en, i) => ({ label: roman[i], roman: roman[i], urdu: ex.optionUrdu?.[i] || undefined, en })),
        answer: ex.answer,
        phraseIds: ex.phraseIds,
        optionsAreRoman: true,
        phrase: ex.phrase,
      },
    ];
  }
  return [{ ...ex, id: `${ex.id}:again` }];
}

/** The right answer of an exercise as Roman Urdu + English (for Leni's mistake line), when it has one. */
export function exerciseTarget(ex: Exercise, gender: Gender, name: string): { roman: string; en: string } | null {
  const ofPhrase = (p: Phrase) => ({ roman: displayForm(p, gender, name).roman, en: fillSlots(p.en, name) });
  switch (ex.kind) {
    case 'mcq':
      return ex.phrase ? ofPhrase(ex.phrase) : null;
    case 'listen':
    case 'translate':
    case 'say':
    case 'flashcard':
    case 'repeat':
    case 'intro':
      return ofPhrase(ex.phrase);
    case 'order':
      return { roman: ex.roman, en: ex.en };
    case 'complete': {
      const o = ex.options[ex.answer];
      return o ? { roman: fillSlots(forGender(o, gender === 'feminine').roman, name), en: fillSlots(o.en, name) } : null;
    }
    case 'fill':
      return { roman: ex.roman.replace('___', ex.options[ex.answer] ?? '___'), en: ex.en };
    default:
      return null;
  }
}

/**
 * Every Urdu line an exercise can play, in the voice that plays it, so a lesson's audio can be
 * fetched before it is needed (contract K5: audio.warm). Leni models words, the lesson's
 * characters speak listening checks, dialogue and context lines.
 */
export function exerciseAudio(ex: Exercise, o: { gender: Gender; name: string; host?: string }): Playable[] {
  const fem = o.gender === 'feminine';
  const ph = (p: Phrase, voice?: string): Playable => {
    const f = displayForm(p, o.gender, o.name);
    return { urdu: f.urdu, roman: f.roman, audio: p.audio, voice };
  };
  const line = (l: FormPair & Gendered, voice?: string): Playable => {
    const f = forGender(l, fem);
    return { urdu: fillSlots(f.urdu, o.name), roman: fillSlots(f.roman, o.name), voice };
  };
  let out: Playable[] = [];
  switch (ex.kind) {
    case 'intro':
    case 'repeat':
    case 'say':
    case 'translate':
    case 'flashcard':
      out = [ph(ex.phrase, 'leni')];
      break;
    case 'listen':
      out = [ph(ex.phrase, o.host), ph(ex.phrase, 'leni')];
      break;
    case 'mcq':
      if (ex.phrase) out = [ph(ex.phrase, 'leni')];
      break;
    case 'order':
      out = [{ urdu: ex.urdu, roman: ex.roman, voice: 'leni' }];
      break;
    case 'complete':
      out = [
        ...ex.context.filter((l) => l.speaker !== 'You' && !l.urdu.includes('___')).map((l) => line(l, o.host)),
        ...(ex.options[ex.answer] ? [line(ex.options[ex.answer], 'leni')] : []),
      ];
      break;
    case 'dialogue':
      out = ex.dialogue.lines.map((l) => line(l, l.who === 'them' ? ex.dialogue.partner.character : 'leni'));
      break;
    case 'pattern':
      out = ex.examples.map((p) => ph(p, 'leni'));
      break;
    case 'tip':
      if (ex.example) out = [ph(ex.example, 'leni')];
      break;
    case 'spokenQA':
      out = [line(ex.question.question)];
      break;
    default:
      break;
  }
  const seen = new Set<string>();
  return out.filter((p) => {
    const k = `${p.voice ?? ''}|${p.urdu}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
