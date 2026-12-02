// Builds exercise sequences from lesson data. The lesson UI only knows about these
// Exercise objects, so new lessons need data only — no new interface code.
// Exercises are plain data (no functions, Sets or class instances), so a lesson in progress
// can be saved and resumed (see resume.ts).
import type { CourseIndexes } from '../content/loader';
import type { Playable } from '../services/audio';
import type {
  AuthoredExercise,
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
  Unit,
} from '../types';
import type { Pace, Skill } from './progress';
import { lexiconFromPhrases, lookupWord } from './lexicon';
import { fillSlots, normalizeUrdu, plainEnglishWords, romanKey, romanWords, urduTokens } from './text';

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

/** Small stable string hash (FNV-1a), to seed a layout from an exercise id. */
function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Tap the pairs: the two columns, shuffled so that no pair sits on the same row. Seeded by the
 * exercise id, so the layout stays the same while a lesson runs and after it is resumed.
 */
export function matchColumns<T>(pairs: T[], seed: string): { left: T[]; right: T[] } {
  const rand = rng(hashSeed(seed));
  const left = shuffle(pairs, rand);
  if (left.length < 2) return { left, right: [...left] };
  let right = shuffle(pairs, rand);
  for (let tries = 0; tries < 8 && right.some((p, i) => p === left[i]); tries++) right = shuffle(pairs, rand);
  // Still a pair on one row: turning the left column by one place always separates every pair.
  if (right.some((p, i) => p === left[i])) right = [...left.slice(1), left[0]];
  return { left, right };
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
      /** First exposure to a word; picture cards; the other cards are words already met. */
      isNew?: boolean;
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
      /** Same length and order as options; when present the options are picture cards with the English text as caption. */
      optionEmoji?: string[];
    }
  | {
      kind: 'match';
      id: string;
      /** emoji and urdu are optional extras for the tap-the-pairs screen (older saved sessions lack them). */
      pairs: { phraseId: string; en: string; roman: string; urdu?: string; emoji?: string }[];
      phraseIds: string[];
    }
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
  | { kind: 'say'; id: string; phrase: Phrase; hintWords: string[]; phraseIds: string[] }
  /** Tap what you hear: hear a short line, tap its Roman Urdu words into order. */
  | { kind: 'listenTap'; id: string; en: string; roman: string; urdu: string; tokens: string[]; answer: string[]; tokenUrdu?: (string | null)[]; voice?: string; audio?: string; phraseIds: string[] }
  /** What does this mean? An Urdu line shown and spoken; build its English from word tiles. */
  | { kind: 'tapMeaning'; id: string; roman: string; urdu: string; en: string; tokens: string[]; answers: string[][]; voice?: string; audio?: string; phraseIds: string[] };

export type ExerciseKind = Exercise['kind'];

/** Exercises that must be answered correctly to advance (wrong answers come back later). */
export const GRADED: ExerciseKind[] = ['mcq', 'listen', 'match', 'order', 'translate', 'fill', 'complete', 'say', 'listenTap', 'tapMeaning'];
/** Speaking exercises: always skippable, never block progress. */
export const SPEAKING: ExerciseKind[] = ['repeat', 'spokenQA', 'readAloud'];

/** Which skill an exercise practises (for adapting future lessons). */
export function skillOf(e: Exercise): Skill | undefined {
  switch (e.kind) {
    case 'listen':
    case 'listenTap':
      return 'listening';
    case 'mcq':
    case 'match':
    case 'complete':
    case 'flashcard':
    case 'tapMeaning':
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

/** The harder step offered at a fast pace (contract 2). */
export function isStretch(ex: Exercise): boolean {
  return ex.id.includes(':stretch:');
}

const multiWord = (p: Phrase) => romanWords(p.roman).length >= 3 && !p.slot;

function distractorPool(lesson: Lesson, idx: CourseIndexes): Phrase[] {
  const unit = idx.unitByLesson.get(lesson.id);
  const unitPhrases = unit ? unit.lessons.flatMap((l) => l.phrases) : [];
  return unitPhrases.length >= 4 ? unitPhrases : idx.allPhrases;
}

const enKey = (s: string) => s.trim().toLowerCase();
const romanLower = (s: string) => s.trim().toLowerCase();

/**
 * True when two phrases would look or sound the same as options: the same meaning, the same Roman
 * spelling, the same Urdu spelling once normalised (bas / bus) or the same picture.
 */
export function optionsClash(a: Phrase, b: Phrase): boolean {
  return (
    a.id === b.id ||
    enKey(a.en) === enKey(b.en) ||
    romanLower(a.roman) === romanLower(b.roman) ||
    normalizeUrdu(a.urdu) === normalizeUrdu(b.urdu) ||
    (!!a.emoji && a.emoji === b.emoji)
  );
}

/**
 * Up to n wrong options for p, taken from the candidate groups in order of preference (shuffled
 * within a group). Never repeats the answer's (or another option's) meaning, Roman spelling, Urdu
 * spelling or picture; for picture cards, only words that have a picture.
 */
function distractors(p: Phrase, groups: Phrase[][], n: number, rand: () => number, picture = false): Phrase[] {
  const out: Phrase[] = [];
  const chosen = [p];
  for (const g of groups) {
    for (const x of shuffle(g, rand)) {
      if (out.length >= n) return out;
      if (picture && !x.emoji) continue;
      if (chosen.some((c) => optionsClash(c, x))) continue;
      out.push(x);
      chosen.push(x);
    }
  }
  return out;
}

function optionOf(o: Phrase, gender: Gender, name: string): Option {
  const f = displayForm(o, gender, name);
  return { label: f.roman, urdu: f.urdu, roman: f.roman, en: fillSlots(o.en, name) };
}

/** A picture card whose caption is the English (new-word and hear-and-pick questions). */
function pictureCard(o: Phrase, gender: Gender, name: string): Option {
  const f = displayForm(o, gender, name);
  const en = fillSlots(o.en, name);
  return { label: en, emoji: o.emoji, roman: f.roman, urdu: f.urdu, en };
}

const asGroups = (pool: Phrase[] | Phrase[][]): Phrase[][] => (Array.isArray(pool[0]) ? (pool as Phrase[][]) : [pool as Phrase[]]);

/** "How do you say ...?" with Roman Urdu options (each option speaks its own word when tapped). */
function mcqFor(p: Phrase, pool: Phrase[] | Phrase[][], rand: () => number, gender: Gender, name: string, id: string): Exercise {
  const opts = shuffle([p, ...distractors(p, asGroups(pool), 2, rand)], rand);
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

/**
 * True when the word is spelt like its English (bus, charger, TV): "How do you say ...?" would give
 * the answer away, so such words are asked by ear instead.
 */
const sameInEnglish = (p: Phrase, name: string) =>
  p.roman.toLowerCase().replace(/[^a-z0-9]/g, '') === fillSlots(p.en, name).toLowerCase().replace(/[^a-z0-9]/g, '');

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

function listenOf(p: Phrase, opts: Phrase[], gender: Gender, name: string, id: string): Extract<Exercise, { kind: 'listen' }> {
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

function listenFor(p: Phrase, pool: Phrase[] | Phrase[][], rand: () => number, name: string, id: string, gender: Gender = 'masculine'): Exercise {
  return listenOf(p, shuffle([p, ...distractors(p, asGroups(pool), 2, rand)], rand), gender, name, id);
}

/**
 * Hear and pick: the word is heard and the learner picks its picture (English captions). The other
 * cards come only from `groups`, so callers pass words the learner has already met. A word with no
 * picture becomes a plain listening question. Null when there is nothing to choose between.
 */
function hearFor(w: Phrase, groups: Phrase[][], rand: () => number, gender: Gender, name: string, id: string, n = 3): Extract<Exercise, { kind: 'listen' }> | null {
  const picture = !!w.emoji;
  const others = distractors(w, groups, n, rand, picture);
  if (!others.length) return null;
  const opts = shuffle([w, ...others], rand);
  const ex = listenOf(w, opts, gender, name, id);
  if (picture) ex.optionEmoji = opts.map((o) => o.emoji ?? '');
  return ex;
}

/**
 * New word, worked out: the word is heard and shown; picture cards with English captions; every
 * other card is a word already met (`met`, in order of preference), so the new one is the card
 * that is left. Target + up to 3 cards. Null when no met word can stand beside it.
 */
function discoverFor(w: Phrase, met: Phrase[][], rand: () => number, gender: Gender, name: string, id: string): Exercise | null {
  if (!w.emoji) return null;
  const others = distractors(w, met, 3, rand, true);
  if (!others.length) return null;
  const opts = shuffle([w, ...others], rand);
  const f = displayForm(w, gender, name);
  return {
    kind: 'mcq',
    id,
    prompt: `Which one is ${f.roman}?`,
    promptPhrase: w,
    options: opts.map((o) => pictureCard(o, gender, name)),
    answer: opts.indexOf(w),
    explain: w.note,
    phraseIds: [w.id],
    optionsAreRoman: false,
    phrase: w,
    isNew: true,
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
  return { kind: 'order', id, en, roman, urdu, answer, tokens: notInOrder(shuffle([...answer, ...distractorWords], rand), answer), explain, phraseIds };
}

/** A shuffle that happens to start with the answer in order is turned once, so there is something to do. */
function notInOrder<T>(tokens: T[], answer: T[]): T[] {
  if (tokens.length < 2 || answer.length < 2) return tokens;
  const same = answer.every((a, i) => tokens[i] === a);
  return same ? [...tokens.slice(1), tokens[0]] : tokens;
}

/** "Say it" (anticipation). Single words get no hint tiles: the word itself would be the hint. */
function sayFor(p: Phrase, id: string, rand: () => number, gender: Gender, name: string): Exercise {
  const words = romanWords(displayForm(p, gender, name).roman).map((w) => w.replace(/[.,!?]/g, ''));
  return { kind: 'say', id, phrase: p, hintWords: words.length >= 2 ? shuffle(words, rand) : [], phraseIds: [p.id] };
}

function matchOf(group: Phrase[], id: string, gender: Gender, name: string): Exercise {
  return {
    kind: 'match',
    id,
    pairs: group.map((p) => {
      const f = displayForm(p, gender, name);
      return { phraseId: p.id, en: fillSlots(p.en, name), roman: f.roman, urdu: f.urdu, ...(p.emoji ? { emoji: p.emoji } : {}) };
    }),
    phraseIds: group.map((p) => p.id),
  };
}

/** Adds phrases to a group of options until it has `size`, skipping any that would clash. */
function topUp(group: Phrase[], candidates: Phrase[], size: number): Phrase[] {
  const out = [...group];
  for (const p of candidates) {
    if (out.length >= size) break;
    if (!out.some((o) => optionsClash(o, p))) out.push(p);
  }
  return out;
}

// ---------- Tap what you hear / What does this mean? ----------

/** A short line to hear or read (an exchange reply, a word pair, a built sentence). */
export interface TapLine extends FormPair {
  en: string;
  /** Phrases the line practises (counted as checked; marked missed on a wrong answer). */
  phraseIds?: string[];
  voice?: string;
  audio?: string;
}

/** The phrases (from `among`) whose words appear, in order and next to each other, in a line. */
export function phrasesIn(roman: string, among: Phrase[]): string[] {
  // Exact spellings (case aside): spelling keys would also join different words (chhe / chai).
  const lower = (s: string) => romanWords(s).map((w) => w.toLowerCase());
  const keys = lower(roman);
  const out: string[] = [];
  for (const p of among) {
    if (p.slot || out.includes(p.id)) continue;
    const pk = lower(p.roman);
    if (!pk.length) continue;
    for (let i = 0; i + pk.length <= keys.length; i++) {
      if (pk.every((k, j) => keys[i + j] === k)) {
        out.push(p.id);
        break;
      }
    }
  }
  return out;
}

/**
 * Tap what you hear: the line's Roman Urdu words plus 2-3 known words that are not in it, shuffled.
 * tokenUrdu (parallel to tokens) lets a tile speak its word: by position when the Urdu has as many
 * words as the Roman, else from the known words, else null. Never built for a one-word line.
 */
export function listenTapFor(line: TapLine, pool: Phrase[], rand: () => number, id: string): Exercise | null {
  const answer = romanWords(line.roman);
  if (answer.length < 2) return null;
  const lex = lexiconFromPhrases(pool);
  const urdu = urduTokens(line.urdu);
  const aligned = urdu.length === answer.length;
  const own = new Set(answer.map(romanKey));
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const p of pool) {
    if (p.slot) continue;
    for (const w of romanWords(p.roman)) {
      const k = romanKey(w);
      if (!k || w.includes('{') || own.has(k) || seen.has(k)) continue;
      seen.add(k);
      candidates.push(w);
    }
  }
  const extra = shuffle(candidates, rand).slice(0, answer.length >= 4 ? 2 : 3);
  const tiles = [
    ...answer.map((t, k) => ({ t, u: aligned ? urdu[k] : (lookupWord(lex, t)?.urdu ?? null) })),
    ...extra.map((t) => ({ t, u: lookupWord(lex, t)?.urdu ?? null })),
  ];
  const mixed = notInOrder(shuffle(tiles, rand), tiles.slice(0, answer.length));
  return {
    kind: 'listenTap',
    id,
    en: line.en,
    roman: line.roman,
    urdu: line.urdu,
    tokens: mixed.map((x) => x.t),
    answer,
    tokenUrdu: mixed.map((x) => x.u),
    ...(line.voice ? { voice: line.voice } : {}),
    ...(line.audio ? { audio: line.audio } : {}),
    phraseIds: line.phraseIds ?? [],
  };
}

/**
 * What does this mean?: the line in Roman Urdu and Urdu, built from English word tiles (its words
 * plus 2-4 English words from known phrases). Only for plain English of 2-6 words.
 */
export function tapMeaningFor(phrase: TapLine & { id?: string }, pool: Phrase[], rand: () => number, id: string): Exercise | null {
  const words = plainEnglishWords(phrase.en);
  if (!words || words.length < 2 || words.length > 6) return null;
  const own = new Set(words.map((w) => w.toLowerCase()));
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const p of pool) {
    for (const w of plainEnglishWords(fillSlots(p.en, '')) ?? []) {
      const k = w.toLowerCase();
      if (own.has(k) || seen.has(k)) continue;
      seen.add(k);
      candidates.push(w);
    }
  }
  if (candidates.length < 2) return null;
  const extra = shuffle(candidates, rand).slice(0, words.length >= 5 ? 2 : 3);
  return {
    kind: 'tapMeaning',
    id,
    roman: phrase.roman,
    urdu: phrase.urdu,
    en: phrase.en,
    tokens: notInOrder(shuffle([...words, ...extra], rand), words),
    answers: [words],
    ...(phrase.voice ? { voice: phrase.voice } : {}),
    ...(phrase.audio ? { audio: phrase.audio } : {}),
    phraseIds: phrase.phraseIds ?? (phrase.id ? [phrase.id] : []),
  };
}

/** True when tapped tiles say the line (case and punctuation ignored). */
export function tilesMatch(got: string[], want: string[]): boolean {
  const norm = (w: string) => w.toLowerCase().replace(/[^a-z0-9']/g, '');
  return got.length === want.length && got.every((g, i) => norm(g) === norm(want[i]));
}

/** The correct reply of an authored exchange, as this learner says it. */
function replyLine(ex: Extract<AuthoredExercise, { type: 'complete' }>, gender: Gender, name: string): TapLine | null {
  const o = ex.options[ex.answer];
  if (!o) return null;
  const f = forGender(o, gender === 'feminine');
  return { roman: fillSlots(f.roman, name), urdu: fillSlots(f.urdu, name), en: fillSlots(o.en, name) };
}

/** A phrase as a line to hear or read. */
function phraseLine(p: Phrase, gender: Gender, name: string): TapLine {
  const f = displayForm(p, gender, name);
  return { roman: f.roman, urdu: f.urdu, en: fillSlots(p.en, name), phraseIds: [p.id], ...(p.audio ? { audio: p.audio } : {}) };
}

const wordCount = (roman: string) => romanWords(roman).length;

/** The phrases a graded exercise checks. */
export function checkedPhrases(e: Exercise): string[] {
  if (!isGraded(e)) return [];
  const ids = 'phraseIds' in e ? [...e.phraseIds] : [];
  if ((e.kind === 'listen' || e.kind === 'say' || e.kind === 'translate') && !ids.includes(e.phrase.id)) ids.push(e.phrase.id);
  return ids;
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
    out.push(matchOf(matchPhrases, nid('match'), gender, name));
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
    out.push(matchOf(group, nid('known'), gender, name));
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
    // understand a sentence — a new combination when there is one: build its English from word
    // tiles, or (gentle pace, or no plain English) pick its meaning by ear
    if (j === 2) {
      const u = unchosen[0] ?? chosen[1] ?? b;
      const mean = pace !== 'relaxed' && !u.slot ? tapMeaningFor(phraseLine(u, gender, name), [...builds, ...words], rand, nid('mean')) : null;
      out.push(mean ?? listenFor(u, [builds], rand, name, nid('understand'), gender));
    }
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

/** Word lessons never run longer than this (steady pace). */
export const WORD_LESSON_CAP = 16;
/** The very first lesson is shorter still. */
export const FIRST_LESSON_CAP = 11;
/** Longest word lesson at the other paces (unless a cap is given). */
const PACE_CAP = { relaxed: 18, steady: WORD_LESSON_CAP, fast: 17 } as const;
/** A cap this small means the short form (the first-ever lesson). */
const SHORT_FORM_MAX = 12;

type WordTag = 'core' | 'callback' | 'hear' | 'review' | 'tap' | 'exB';
interface WordStep {
  ex: Exercise;
  tag: WordTag;
  /** For a hear-and-pick: the index of the word heard. */
  w?: number;
}

/**
 * Word lesson (steady pace, new words W1..WN), taught like a class with one rhythm:
 *  0. the word that was hard last time, by ear (when there is one);
 *  1. Leni introduces W1, then the learner picks its picture;
 *  2. every later word is met as a "New word" picture question the learner can work out (the
 *     other cards are words already met), then the word before it is heard and its picture picked;
 *  3. tap the pairs: all new words, topped up to 5 with earlier ones;
 *  4. "How do you say WN?" (word-pair lessons: "What does this mean?" instead);
 *  5. one review step on an earlier word;
 *  6. tap what you hear (a 2-5 word line);
 *  7. one or two real exchanges with a family character;
 *  8. say two of the new words out loud (the two with the fewest checks).
 * Then trimmed to the cap: exchange B, the hear-and-picks of W(N-1) and W(N-2), tap what you hear,
 * the opener, the second say and the review step go first, in that order, while every new word
 * stays the target of at least three graded exercises.
 *
 * A cap of 12 or less gives the short form (the first-ever lesson): steps 1-2, the pairs, one
 * exchange and one say. Relaxed pace: Leni introduces every word (no working out), no "how do you
 * say", no tap what you hear. Fast pace: one harder tile step before the says. Word lessons never
 * use repeat, translate, fill or flashcards (allowTyping is accepted and ignored).
 */
export function buildWordLesson(
  lesson: Lesson,
  opts: BuildOptions & {
    earlier?: Phrase[];
    review?: Phrase[];
    /** Kept for callers; word lessons no longer ask for typing. */
    allowTyping?: boolean;
    /** hard word from last time: opens the lesson */
    callback?: Phrase;
    cap?: number;
  },
): Exercise[] {
  const seed = opts.seed ?? Date.now();
  const rand = rng(seed);
  const { gender, name } = opts;
  const pace = opts.pace ?? 'steady';
  const items = lesson.phrases;
  const N = items.length;
  if (!N) return [];
  const itemIds = new Set(items.map((p) => p.id));
  const earlier = (opts.earlier ?? []).filter((p) => !itemIds.has(p.id));
  // The most recent lessons first: those are the words the learner is most likely to confuse.
  const recentEarlier = earlier.slice(-12);
  const short = opts.cap !== undefined && opts.cap <= SHORT_FORM_MAX;
  const cap = opts.cap ?? PACE_CAP[pace];
  const known = [...items, ...earlier];
  let n = 0;
  const nid = (k: string) => `${lesson.id}:${k}:${n++}`;
  let steps: WordStep[] = [];
  const push = (ex: Exercise | null, tag: WordTag = 'core', w?: number) => {
    if (ex) steps.push(w === undefined ? { ex, tag } : { ex, tag, w });
  };
  const callback = opts.callback && !itemIds.has(opts.callback.id) ? opts.callback : undefined;

  // 0. The word that was hard last time, by ear (its other cards are earlier words).
  if (callback && !short) {
    const others = [recentEarlier, earlier].map((g) => g.filter((p) => p.id !== callback.id));
    push(hearFor(callback, others, rand, gender, name, nid('warm')), 'callback');
  }

  // 1-2. Meet the words: Leni introduces the first; each later one is worked out from the words
  //      already met, then the word before it is heard again with no text.
  items.forEach((w, i) => {
    const metBefore = [items.slice(0, i), recentEarlier, earlier];
    const discover = i > 0 && pace !== 'relaxed' ? discoverFor(w, metBefore, rand, gender, name, nid('discover')) : null;
    if (discover) push(discover);
    else {
      push({ kind: 'intro', id: nid('intro'), phrase: w });
      push(pictureFor(w, [...metBefore, items.slice(i + 1)], rand, gender, name, nid('picture')));
    }
    if (i >= 1) push(hearFor(items[i - 1], [items.slice(0, i + 1), recentEarlier, earlier], rand, gender, name, nid('hear')), 'hear', i - 1);
  });

  // 3. Tap the pairs: every new word, topped up to five with review words, then recent ones.
  const pairs = topUp(items.slice(0, 5), [...(opts.review ?? []).filter((p) => !itemIds.has(p.id)), ...[...recentEarlier].reverse()], 5);
  if (pairs.length >= 3) push(matchOf(pairs, nid('match'), gender, name));

  const authored = authoredExercises(lesson, rand, { only: ['complete'], max: 2 });

  if (short) {
    // First-ever lesson: one exchange and one spoken word, then hear-and-picks go from the last.
    push(authored[0] ?? null);
    const last = items[N - 1];
    steps.push({ ex: sayFor(last, nid('final'), rand, gender, name), tag: 'core' });
    while (steps.length > cap) {
      let k = -1;
      for (let j = steps.length - 1; j >= 0; j--) {
        if (steps[j].tag !== 'hear') continue;
        const without = steps.filter((_, x) => x !== j);
        if (minChecks(without, items) >= 2) {
          k = j;
          break;
        }
      }
      if (k < 0) break;
      steps.splice(k, 1);
    }
    return steps.map((s) => s.ex);
  }

  // 4. Recall the last word: "How do you say ...?" (word-pair lessons: "What does this mean?").
  if (pace !== 'relaxed') {
    const pairLesson = items.filter((p) => wordCount(p.roman) >= 2).length * 2 > N;
    let recall: Exercise | null = null;
    if (pairLesson) {
      for (const w of [items[N - 1], ...items.slice(0, N - 1).reverse()]) {
        if (wordCount(w.roman) < 2 || w.slot) continue;
        recall = tapMeaningFor(phraseLine(w, gender, name), known, rand, nid('mean'));
        if (recall) break;
      }
    }
    const last = items[N - 1];
    const groups = [items, recentEarlier, earlier];
    push(recall ?? (sameInEnglish(last, name) ? hearFor(last, groups, rand, gender, name, nid('assist')) : null) ?? mcqFor(last, groups, rand, gender, name, nid('assist')));
  }

  // 5. One review step on an earlier word (due or missed ones first).
  const reviewList = (opts.review ?? []).filter((p) => !itemIds.has(p.id));
  // Not the opener's word again while there is another earlier word to bring back.
  const reviewWord =
    reviewList.find((p) => p.id !== callback?.id) ?? [...earlier].reverse().find((p) => p.id !== callback?.id) ?? reviewList[0] ?? earlier[earlier.length - 1];
  if (reviewWord) {
    const others = [recentEarlier, earlier, items];
    const even = Math.abs(Math.trunc(seed)) % 2 === 0;
    const byEar = !even && sameInEnglish(reviewWord, name) ? hearFor(reviewWord, others, rand, gender, name, nid('review')) : null;
    push(even ? hearFor(reviewWord, others, rand, gender, name, nid('review')) : (byEar ?? mcqFor(reviewWord, others, rand, gender, name, nid('review'))), 'review');
  }

  // 6. Tap what you hear: the first exchange reply of 2-5 words, else a word pair of the lesson.
  let tapLine: TapLine | null = null;
  if (pace !== 'relaxed') {
    for (const a of lesson.exercises ?? []) {
      if (a.type !== 'complete') continue;
      const l = replyLine(a, gender, name);
      if (l && wordCount(l.roman) >= 2 && wordCount(l.roman) <= 5) {
        tapLine = l;
        break;
      }
    }
    if (!tapLine) {
      const w = items.find((p) => !p.slot && wordCount(p.roman) >= 2 && wordCount(p.roman) <= 5);
      if (w) tapLine = phraseLine(w, gender, name);
    }
    if (tapLine) push(listenTapFor({ ...tapLine, phraseIds: phrasesIn(tapLine.roman, known) }, known, rand, nid('tap')), 'tap');
  }

  // 7. The words in a real exchange (a second one at steady and fast pace).
  authored.forEach((ex, k) => {
    if (k === 0) push(ex);
    else if (pace !== 'relaxed') push(ex, 'exB');
  });

  // Fast pace: one harder step, English to Urdu tiles.
  if (pace === 'fast') {
    const first = (lesson.exercises ?? []).find((a): a is Extract<AuthoredExercise, { type: 'complete' }> => a.type === 'complete');
    const fromExchange = first ? replyLine(first, gender, name) : null;
    const lines = [
      ...(fromExchange && wordCount(fromExchange.roman) >= 2 ? [fromExchange] : []),
      ...items.filter((p) => !p.slot && wordCount(p.roman) >= 2).map((p) => phraseLine(p, gender, name)),
    ];
    // Not the line just heard in "tap what you hear", when there is another.
    const line = lines.find((l) => l.roman !== tapLine?.roman) ?? lines[0];
    if (line) {
      const own = new Set(romanWords(line.roman).map(romanKey));
      const extra = sample(
        [...new Map(known.filter((p) => !p.slot).flatMap((p) => romanWords(p.roman)).map((w) => [romanKey(w), w])).entries()].filter(([k]) => !own.has(k)).map(([, w]) => w),
        2,
        rand,
      );
      push(orderFor(nid('stretch'), line.en, line.roman, line.urdu, extra, rand, phrasesIn(line.roman, known)));
    }
  }

  // Trim to the cap, keeping every new word checked three times (two says can make up a check
  // each) and, when there are earlier words, at least one step on one of them.
  let says = 2;
  const hasEarlier = earlier.length > 0 || !!callback || reviewList.length > 0;
  const feasible = (list: WordStep[], sayCount: number) => {
    let under = 0;
    for (const c of checkCounts(list, items).values()) {
      if (c < 2) return false;
      if (c < 3) under++;
    }
    if (under > sayCount) return false;
    return !hasEarlier || list.some((s) => checkedPhrases(s.ex).some((id) => !itemIds.has(id)));
  };
  const guarded = feasible(steps, says);
  const fits = () => steps.length + says <= cap;
  const order: (((s: WordStep) => boolean) | 'say')[] = [
    (s) => s.tag === 'exB',
    (s) => s.tag === 'hear' && s.w === N - 2,
    (s) => s.tag === 'hear' && s.w === N - 3,
    (s) => s.tag === 'tap',
    (s) => s.tag === 'callback',
    'say',
    (s) => s.tag === 'review',
  ];
  for (const force of guarded ? [false, true] : [true]) {
    for (const rule of order) {
      if (fits()) break;
      if (rule === 'say') {
        if (says > 1 && (force || feasible(steps, says - 1))) says--;
        continue;
      }
      const k = findLast(steps, rule);
      if (k < 0) continue;
      const without = steps.filter((_, j) => j !== k);
      if (force || feasible(without, says)) steps = without;
    }
  }
  // An unusually small cap: drop hear-and-picks from the last.
  while (!fits()) {
    const k = findLast(steps, (s) => s.tag === 'hear');
    if (k < 0) break;
    steps.splice(k, 1);
  }

  // 8. Say the words with the fewest checks so far (ties: the later word first).
  const counts = checkCounts(steps, items);
  const sayWords = items
    .map((w, i) => ({ w, i, c: counts.get(w.id) ?? 0 }))
    .sort((a, b) => a.c - b.c || b.i - a.i)
    .slice(0, says);
  for (const { w } of sayWords) steps.push({ ex: sayFor(w, nid('final'), rand, gender, name), tag: 'core' });
  return steps.map((s) => s.ex);
}

function findLast<T>(list: T[], pred: (x: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) if (pred(list[i])) return i;
  return -1;
}

/** How many graded steps check each of the given words. */
function checkCounts(steps: { ex: Exercise }[], words: Phrase[]): Map<string, number> {
  const m = new Map(words.map((w) => [w.id, 0]));
  for (const s of steps) for (const id of checkedPhrases(s.ex)) if (m.has(id)) m.set(id, m.get(id)! + 1);
  return m;
}

function minChecks(steps: { ex: Exercise }[], words: Phrase[]): number {
  return Math.min(...checkCounts(steps, words).values());
}

/**
 * Unit review: 12-14 graded steps over the words of a unit's word lessons (only `lessonIds` when
 * given), with the words in `warmup` asked first: hear-and-picks, tap the pairs, "how do you say",
 * picture questions, tap what you hear / what does this mean from the unit's exchanges and word
 * pairs, a second set of pairs for big units, and two words said out loud at the end.
 * Ids start with 'ur:<unitId>:'. Empty when fewer than 4 words are available.
 */
export function buildUnitReview(unit: Unit, opts: BuildOptions & { lessonIds?: string[] }): Exercise[] {
  const rand = rng(opts.seed ?? Date.now());
  const { gender, name } = opts;
  const lessons = unit.lessons.filter((l) => l.kind === 'words' && (!opts.lessonIds || opts.lessonIds.includes(l.id)));
  const words = [...new Map(lessons.flatMap((l) => l.phrases).map((p) => [p.id, p])).values()];
  if (words.length < 4) return [];
  const byId = new Map(words.map((w) => [w.id, w]));
  const first = [...new Set((opts.warmup ?? []).map((p) => p.id))].map((id) => byId.get(id)).filter((p): p is Phrase => !!p);
  const queue = [...first, ...shuffle(words.filter((w) => !first.includes(w)), rand)];
  let qi = 0;
  const nextWord = () => queue[qi++ % queue.length];
  let n = 0;
  const nid = (k: string) => `ur:${unit.id}:${k}:${n++}`;
  const out: Exercise[] = [];
  const add = (ex: Exercise | null) => ex && out.push(ex);
  const hear = () => {
    const w = nextWord();
    add(hearFor(w, [words], rand, gender, name, nid('hear')) ?? listenFor(w, [words], rand, name, nid('hear'), gender));
  };
  const picture = () => add(pictureFor(nextWord(), [words], rand, gender, name, nid('picture')));
  const assist = () => {
    const w = nextWord();
    add(
      sameInEnglish(w, name)
        ? (hearFor(w, [words], rand, gender, name, nid('hear')) ?? listenFor(w, [words], rand, name, nid('hear'), gender))
        : mcqFor(w, [words], rand, gender, name, nid('assist')),
    );
  };

  // Lines to hear or read: exchange replies of 2-5 words, then word pairs.
  const lines: TapLine[] = [];
  for (const l of lessons) {
    for (const a of l.exercises ?? []) {
      if (a.type !== 'complete') continue;
      const line = replyLine(a, gender, name);
      if (line && wordCount(line.roman) >= 2 && wordCount(line.roman) <= 5 && !lines.some((x) => x.roman === line.roman)) lines.push(line);
    }
  }
  for (const w of words) if (!w.slot && wordCount(w.roman) >= 2 && wordCount(w.roman) <= 5) lines.push(phraseLine(w, gender, name));
  const withIds = (l: TapLine): TapLine => ({ ...l, phraseIds: phrasesIn(l.roman, words) });
  const tapLines = shuffle(lines, rand);
  const tap1 = tapLines.length ? listenTapFor(withIds(tapLines[0]), words, rand, nid('tap')) : null;
  let tap2: Exercise | null = null;
  for (const l of tapLines.slice(1)) {
    tap2 = tapMeaningFor(withIds(l), words, rand, nid('mean'));
    if (tap2) break;
  }
  if (!tap2 && tapLines[1]) tap2 = listenTapFor(withIds(tapLines[1]), words, rand, nid('tap'));

  const firstPairs = topUp([], queue, 5);
  const secondPairs = words.length >= 10 ? topUp([], queue.filter((w) => !firstPairs.includes(w)), 5) : [];

  hear();
  picture();
  assist();
  if (firstPairs.length >= 3) add(matchOf(firstPairs, nid('match'), gender, name));
  hear();
  picture();
  add(tap1);
  assist();
  if (secondPairs.length >= 3) add(matchOf(secondPairs, nid('match'), gender, name));
  add(tap2);
  // Top up to twelve steps (with the two says) with more quick questions.
  const extras = [hear, picture, assist];
  for (let k = 0; out.length + 2 < 12; k++) extras[k % extras.length]();
  for (const w of queue.slice(0, 2)) out.push(sayFor(w, nid('final'), rand, gender, name));
  return out;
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
    out.push(matchOf(group, `match:${i}`, opts.gender, opts.name));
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
 * What to do after a mistake. For a phrase-based choice or listening question (picture questions,
 * new words and hear-and-picks included): an ungraded intro card for the phrase (shown next), then
 * the same question asked the other way round (Roman Urdu choice <-> listening), built from the
 * options already on the exercise; picture cards stay picture cards. Anything else (tap what you
 * hear and what does this mean included) comes back as itself with a new id.
 */
export function reteach(ex: Exercise): Exercise[] {
  if (ex.kind === 'mcq' && ex.phrase && ex.options.every((o) => o.roman && o.en)) {
    const emoji = ex.options.every((o) => o.emoji) ? ex.options.map((o) => o.emoji!) : null;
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
        ...(emoji ? { optionEmoji: emoji } : {}),
      },
    ];
  }
  if (ex.kind === 'listen' && ex.optionRoman && ex.optionRoman.length === ex.options.length) {
    const roman = ex.optionRoman;
    const emoji = ex.optionEmoji && ex.optionEmoji.length === ex.options.length && ex.optionEmoji.every(Boolean) ? ex.optionEmoji : null;
    return [
      { kind: 'intro', id: `${ex.id}:reteach`, phrase: ex.phrase },
      {
        kind: 'mcq',
        id: `${ex.id}:again`,
        prompt: `How do you say "${ex.options[ex.answer]}"?`,
        options: ex.options.map((en, i) => ({
          label: roman[i],
          roman: roman[i],
          urdu: ex.optionUrdu?.[i] || undefined,
          en,
          ...(emoji ? { emoji: emoji[i] } : {}),
        })),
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
    case 'listenTap':
    case 'tapMeaning':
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
 * characters speak listening checks, new words, dialogue and context lines; Roman options, pair
 * tiles and word tiles speak their own word.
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
      if (ex.phrase) out = ex.isNew ? [ph(ex.phrase, o.host), ph(ex.phrase, 'leni')] : [ph(ex.phrase, 'leni')];
      if (ex.optionsAreRoman) for (const opt of ex.options) if (opt.urdu) out.push({ urdu: opt.urdu, roman: opt.roman, voice: 'leni' });
      break;
    case 'match':
      out = ex.pairs.filter((p) => p.urdu).map((p) => ({ urdu: p.urdu!, roman: p.roman, voice: 'leni' }));
      break;
    case 'order':
      out = [{ urdu: ex.urdu, roman: ex.roman, voice: 'leni' }];
      break;
    case 'listenTap':
      out = [
        { urdu: ex.urdu, roman: ex.roman, audio: ex.audio, voice: ex.voice ?? o.host },
        { urdu: ex.urdu, roman: ex.roman, audio: ex.audio, voice: 'leni' },
        ...(ex.tokenUrdu ?? []).filter((u): u is string => !!u).map((u) => ({ urdu: u })),
      ];
      break;
    case 'tapMeaning':
      out = [{ urdu: ex.urdu, roman: ex.roman, audio: ex.audio, voice: ex.voice ?? o.host }];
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
