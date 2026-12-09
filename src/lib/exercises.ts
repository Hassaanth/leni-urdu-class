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
import type { DateKey } from './dates';
import { lessonPace, weakestSkill, type Pace, type ProgressState, type Skill } from './progress';
import { lexiconFromPhrases, lookupWord } from './lexicon';
import { duePhrases, knownKeys, leastRecentlyReviewed, REVIEW_MAX_ITEMS, sameItemKey } from './review';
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
  | { kind: 'say'; id: string; phrase: Phrase; hintWords: string[]; phraseIds: string[]; /** The hint words are showing from the start (a sentence the learner has not built or seen yet). */ hintOpen?: boolean }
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

/** Does this step ask the learner to speak (repeat, answer aloud, read aloud, say it, speak the conversation)? */
export const isSpeakingStep = (e: Exercise) => SPEAKING.includes(e.kind) || e.kind === 'say' || (e.kind === 'dialogue' && e.mode === 'speak');

/**
 * Every speaking attempt of a sitting: attempts with the mic, and "say it" steps the learner
 * said and checked themselves (those are graded under the speaking skill).
 */
export function spokenCount(summary: { speakingAttempts: number; skills: Partial<Record<Skill, { right: number; total: number }>> }): number {
  return summary.speakingAttempts + (summary.skills.speaking?.total ?? 0);
}

/** "You skipped the speaking parts": only when the sitting had speaking steps and none was attempted. */
export function speakingSkipped(steps: Exercise[], summary: Parameters<typeof spokenCount>[0]): boolean {
  return steps.some(isSpeakingStep) && spokenCount(summary) === 0;
}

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
 * The meaning parts of an English gloss of the form 'a / b (note)': text in round brackets is
 * left out, the rest is split on '/', trimmed and lower-cased ('need / want (lit. is needed)' ->
 * need, want).
 */
export function meaningParts(en: string): string[] {
  return en
    .replace(/\([^)]*\)/g, ' ')
    .split('/')
    .map((x) => x.replace(/\s+/g, ' ').trim().toLowerCase())
    .filter(Boolean);
}

/**
 * True when two phrases would look or sound the same as options: the same meaning or a shared
 * meaning part (fine / okay beside good / okay), the same Roman spelling, two single words that
 * sound alike (chai / chhe, main / mein), the same Urdu spelling once normalised (bas / bus) or
 * the same picture.
 */
export function optionsClash(a: Phrase, b: Phrase): boolean {
  if (
    a.id === b.id ||
    enKey(a.en) === enKey(b.en) ||
    romanLower(a.roman) === romanLower(b.roman) ||
    normalizeUrdu(a.urdu) === normalizeUrdu(b.urdu) ||
    (!!a.emoji && a.emoji === b.emoji)
  )
    return true;
  const pa = meaningParts(a.en);
  if (meaningParts(b.en).some((m) => pa.includes(m))) return true;
  const wa = romanWords(a.roman);
  const wb = romanWords(b.roman);
  if (wa.length === 1 && wb.length === 1) {
    const k = romanKey(wa[0]);
    if (k && !k.startsWith('{') && k === romanKey(wb[0])) return true;
  }
  return false;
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

function comprehensionMcq(p: Phrase, pool: Phrase[] | Phrase[][], rand: () => number, gender: Gender, name: string, id: string): Exercise {
  const opts = shuffle([p, ...distractors(p, asGroups(pool), 2, rand)], rand);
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

/**
 * Spare tiles for a tray: the candidates that are not an answer tile (case ignored), do not sound
 * like one (same spelling key: main / mein) and do not repeat another spare. `also` lists more
 * words to keep off the tray (the other accepted forms of the answer).
 */
export function cleanSpares(answer: string[], candidates: string[], also: string[] = []): string[] {
  const taken = new Set<string>();
  const keys = new Set<string>();
  const note = (w: string) => {
    taken.add(w.toLowerCase());
    const k = romanKey(w);
    if (k) keys.add(k);
  };
  for (const a of [...answer, ...also]) note(a);
  const out: string[] = [];
  for (const c of candidates) {
    if (!c || c.includes('{')) continue;
    const k = romanKey(c);
    if (taken.has(c.toLowerCase()) || (k && keys.has(k))) continue;
    note(c);
    out.push(c);
  }
  return out;
}

function orderFor(id: string, en: string, roman: string, urdu: string, distractorWords: string[], rand: () => number, phraseIds: string[], explain?: string): Exercise {
  const answer = romanWords(roman);
  return { kind: 'order', id, en, roman, urdu, answer, tokens: notInOrder(shuffle([...answer, ...cleanSpares(answer, distractorWords)], rand), answer), explain, phraseIds };
}

/** Every Roman word of every accepted form of a phrase (so no spare tile can make another right answer). */
function acceptedWords(p: Phrase): string[] {
  return acceptedRoman(p).flatMap((r) => romanWords(r));
}

/** A shuffle that happens to start with the answer in order is turned once, so there is something to do. */
function notInOrder<T>(tokens: T[], answer: T[]): T[] {
  if (tokens.length < 2 || answer.length < 2) return tokens;
  const same = answer.every((a, i) => tokens[i] === a);
  return same ? [...tokens.slice(1), tokens[0]] : tokens;
}

/** "Say it" (anticipation). Single words get no hint tiles: the word itself would be the hint. */
function sayFor(p: Phrase, id: string, rand: () => number, gender: Gender, name: string, hintOpen = false): Exercise {
  const words = romanWords(displayForm(p, gender, name).roman).map((w) => w.replace(/[.,!?]/g, ''));
  const hintWords = words.length >= 2 ? shuffle(words, rand) : [];
  return { kind: 'say', id, phrase: p, hintWords, phraseIds: [p.id], ...(hintOpen && hintWords.length ? { hintOpen: true } : {}) };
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

/** English contractions and the words they stand for (lower case). */
const CONTRACTIONS: Record<string, string[]> = {
  "i'm": ['i', 'am'],
  "you're": ['you', 'are'],
  "we're": ['we', 'are'],
  "they're": ['they', 'are'],
  "he's": ['he', 'is'],
  "she's": ['she', 'is'],
  "it's": ['it', 'is'],
  "that's": ['that', 'is'],
  "what's": ['what', 'is'],
  "where's": ['where', 'is'],
  "who's": ['who', 'is'],
  "how's": ['how', 'is'],
  "there's": ['there', 'is'],
  "here's": ['here', 'is'],
  "everything's": ['everything', 'is'],
  "don't": ['do', 'not'],
  "doesn't": ['does', 'not'],
  "didn't": ['did', 'not'],
  "isn't": ['is', 'not'],
  "aren't": ['are', 'not'],
  "wasn't": ['was', 'not'],
  "weren't": ['were', 'not'],
  "haven't": ['have', 'not'],
  "hasn't": ['has', 'not'],
  "can't": ['can', 'not'],
  "couldn't": ['could', 'not'],
  "wouldn't": ['would', 'not'],
  "shouldn't": ['should', 'not'],
  "won't": ['will', 'not'],
  "i'll": ['i', 'will'],
  "you'll": ['you', 'will'],
  "we'll": ['we', 'will'],
  "i've": ['i', 'have'],
  "you've": ['you', 'have'],
  "we've": ['we', 'have'],
  "i'd": ['i', 'would'],
  "let's": ['let', 'us'],
};

const enWord = (w: string) => w.toLowerCase().replace(/[^a-z']/g, '');
/** The words of one meaning part, lower-cased, punctuation dropped. */
const partWords = (part: string) => part.split(/\s+/).map(enWord).filter(Boolean);

/**
 * English words that must not be spare tiles beside this answer, because with them a second right
 * answer could be built: the long or short form of a contraction in the answer (I'm / I am,
 * don't / do not), and the other meaning parts of any phrase one of whose parts is in the answer
 * (need beside want, okay beside fine).
 */
export function forbiddenSpares(answer: string[], phrases: Phrase[]): Set<string> {
  const own = answer.map(enWord);
  const has = new Set(own);
  const out = new Set<string>();
  for (const [short, long] of Object.entries(CONTRACTIONS)) {
    if (has.has(short)) for (const w of long) out.add(w);
    if (long.every((w) => has.has(w))) out.add(short);
  }
  if (has.has("can't") || has.has('cannot') || (has.has('can') && has.has('not'))) for (const w of ['cannot', "can't", 'can', 'not']) out.add(w);
  const inAnswer = (words: string[]) => {
    if (!words.length) return false;
    for (let i = 0; i + words.length <= own.length; i++) if (words.every((w, j) => own[i + j] === w)) return true;
    return false;
  };
  for (const p of phrases) {
    const parts = meaningParts(fillSlots(p.en, '')).map(partWords);
    if (parts.length < 2 || !parts.some(inAnswer)) continue;
    for (const words of parts) if (!inAnswer(words)) for (const w of words) out.add(w);
  }
  for (const w of has) out.delete(w);
  return out;
}

/** The answer with one contraction opened up or closed (I'm fine <-> I am fine), every way it can be done. */
function contractionVariants(words: string[]): string[][] {
  const out: string[][] = [];
  const keepCase = (from: string, to: string) => (from[0] !== from[0].toLowerCase() ? to[0].toUpperCase() + to.slice(1) : to);
  words.forEach((w, i) => {
    const long = CONTRACTIONS[enWord(w)];
    if (long) out.push([...words.slice(0, i), keepCase(w, long[0]), ...long.slice(1), ...words.slice(i + 1)]);
    for (const [short, parts] of Object.entries(CONTRACTIONS)) {
      if (parts.every((x, j) => enWord(words[i + j] ?? '') === x)) out.push([...words.slice(0, i), keepCase(w, short), ...words.slice(i + parts.length)]);
    }
  });
  return out;
}

/** Can these words be tapped from this tray (each tile used once; case ignored)? */
function onTray(words: string[], tray: string[]): boolean {
  const left = tray.map(enWord);
  for (const w of words) {
    const k = left.indexOf(enWord(w));
    if (k < 0) return false;
    left.splice(k, 1);
  }
  return true;
}

/**
 * What does this mean?: the line in Roman Urdu and Urdu, built from English word tiles (its words
 * plus 2-4 English words from known phrases). Only for plain English of 2-6 words. No spare tile
 * lets a second right answer be built (see forbiddenSpares; `synonyms` are the phrases whose
 * meaning parts are checked, the pool by default); should the tray still hold both forms of a
 * contraction, `answers` lists both.
 */
export function tapMeaningFor(phrase: TapLine & { id?: string }, pool: Phrase[], rand: () => number, id: string, synonyms: Phrase[] = pool): Exercise | null {
  const words = plainEnglishWords(phrase.en);
  if (!words || words.length < 2 || words.length > 6) return null;
  const own = new Set(words.map((w) => w.toLowerCase()));
  const banned = forbiddenSpares(words, synonyms === pool ? pool : [...pool, ...synonyms]);
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const p of pool) {
    for (const w of plainEnglishWords(fillSlots(p.en, '')) ?? []) {
      const k = w.toLowerCase();
      if (own.has(k) || seen.has(k) || banned.has(enWord(w))) continue;
      seen.add(k);
      candidates.push(w);
    }
  }
  if (candidates.length < 2) return null;
  const extra = shuffle(candidates, rand).slice(0, words.length >= 5 ? 2 : 3);
  const tokens = notInOrder(shuffle([...words, ...extra], rand), words);
  const answers = [words, ...contractionVariants(words).filter((v) => onTray(v, tokens))];
  return {
    kind: 'tapMeaning',
    id,
    roman: phrase.roman,
    urdu: phrase.urdu,
    en: phrase.en,
    tokens,
    answers,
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
        out.push({ kind: 'fill', id: ex.id, roman: ex.roman, urdu: ex.urdu, en: ex.en, options: ex.options, answer: ex.answer, explain: ex.explain, phraseIds: ex.phraseIds ?? [] });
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

/** A situation lesson teaches this many new phrases in one sitting. */
export const SITTING_PHRASES = 4;
/** No sitting of a situation or sentence lesson runs longer than this. */
export const SITTING_CAP = 22;
/** A sentence lesson with more new words than this is taught in two parts. */
export const BUILD_PART_WORDS = 5;

const lowerTokens = (roman: string) => romanWords(roman).map((w) => w.toLowerCase());

/** Every Roman word of a phrase, in all its forms (lower-cased; slots left out). */
function phraseTokens(p: Phrase): string[] {
  const forms = [p.roman, ...(p.genderVariants ? [p.genderVariants.masculine.roman, p.genderVariants.feminine.roman] : [])];
  return forms.flatMap(lowerTokens).filter((w) => !w.includes('{'));
}

/** The Roman words an authored exercise asks the learner to understand or produce. */
function authoredTokens(ex: AuthoredExercise, vocab: Set<string>): string[] {
  switch (ex.type) {
    case 'complete': {
      const o = ex.options[ex.answer];
      return o ? [o.roman, ...(o.f ? [o.f.roman] : [])].flatMap(lowerTokens) : [];
    }
    case 'fill':
      return lowerTokens(ex.roman.replace(/\([^)]*\)/g, ' ').replace('___', ex.options[ex.answer] ?? ''));
    case 'order':
      return lowerTokens(ex.roman);
    case 'mcq': {
      // English questions about Urdu: only the words that are Urdu (in the course) count.
      const quoted = [...ex.prompt.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      return [ex.options[ex.answer] ?? '', ...quoted].flatMap(lowerTokens).filter((w) => vocab.has(w));
    }
    default:
      return [];
  }
}

const situationSittings = (lesson: Lesson) => Math.max(1, Math.ceil(lesson.phrases.length / SITTING_PHRASES));

/** Options of the situation and sentence builders that have to do with sittings. */
export interface SittingOptions {
  /** The sitting to build, 1-based. Left out: the whole lesson, every sitting one after the other. */
  part?: number;
  /** sameItemKey of every item the learner already knows (see knownKeys in review.ts). */
  known?: Set<string>;
  /** Phrases of earlier lessons, in course order: wrong options come from these before anything unmet. */
  earlier?: Phrase[];
}

type SitTag = 'req' | 'extra' | 'warm' | 'mcqEn' | 'mcq' | 'match' | 'mixMatch' | 'typed';

/**
 * A situation lesson (u1-u8), taught like a class in short sittings of four new phrases
 * (`opts.part`, 1-based; lessonSittings(lesson) parts in all; without `part` every sitting is
 * returned in one list):
 *  - a warm-up of at most three items: earlier phrases that are due (part 1), or a quick check
 *    of the part before and two due phrases;
 *  - part 1 only: listen to a short real conversation that uses the lesson's phrases;
 *  - one tip; phrases already known (opts.known) get no card: they are checked together;
 *  - the part's phrases in file order, two at a time: meet them, recognise each by ear, choose
 *    one, then build or type one and say the other;
 *  - tap the pairs and a meaning check, and the authored exercises whose words are taught by now;
 *  - last part only: mixed practice over the whole lesson, the spoken question and passage, and
 *    the conversation itself with the learner speaking their part.
 * Typing: never at a relaxed pace; at a steady pace only phrases of three words or fewer; never
 * the same phrase twice in a sitting; the first typed step of a sitting is a phrase of one or two
 * words. A sitting is never longer than SITTING_CAP steps and never has more than four cards.
 */
export function buildLessonExercises(lesson: Lesson, course: Course, idx: CourseIndexes, opts: BuildOptions & SittingOptions): Exercise[] {
  const sittings = situationSittings(lesson);
  if (opts.part === undefined) {
    const out: Exercise[] = [];
    for (let k = 1; k <= sittings; k++) out.push(...situationSitting(lesson, course, idx, opts, k, sittings));
    return out;
  }
  return situationSitting(lesson, course, idx, opts, Math.min(sittings, Math.max(1, Math.floor(opts.part) || 1)), sittings);
}

function situationSitting(lesson: Lesson, course: Course, idx: CourseIndexes, opts: BuildOptions & SittingOptions, part: number, sittings: number): Exercise[] {
  const rand = rng((opts.seed ?? Date.now()) + (part - 1) * 7919);
  const { gender, name } = opts;
  const pace = opts.pace ?? 'steady';
  const phrases = lesson.phrases;
  const last = part === sittings;
  const from = SITTING_PHRASES * (part - 1);
  const mine = phrases.slice(from, from + SITTING_PHRASES);
  const before = phrases.slice(0, from);
  const metEarlier = (opts.earlier ?? []).filter((p) => !phrases.includes(p)).slice(-24).reverse();
  const isKnown = (p: Phrase) => !!opts.known?.has(sameItemKey(p));
  const knownMine = mine.filter(isKnown);
  const freshMine = mine.filter((p) => !isKnown(p));
  // Wrong options: phrases of this lesson met so far, then phrases of earlier lessons, then the rest.
  const introduced: Phrase[] = [...before, ...knownMine];
  const groups = (): Phrase[][] => [[...introduced], metEarlier, mine, phrases.length >= 4 ? phrases : distractorPool(lesson, idx), idx.allPhrases];
  let n = 0;
  const nid = (k: string) => (part > 1 ? `${lesson.id}:p${part}:${k}:${n++}` : `${lesson.id}:${k}:${n++}`);
  const steps: { ex: Exercise; tag: SitTag }[] = [];
  const push = (ex: Exercise | null, tag: SitTag = 'req') => {
    if (ex) steps.push({ ex, tag });
  };
  const recognise = (p: Phrase, k: string): Exercise => listenFor(p, groups(), rand, name, nid(k), gender);
  const typedIds = new Set<string>();
  const maxTyped = pace === 'fast' ? 5 : 3;
  const canType = (p: Phrase) =>
    pace !== 'relaxed' && !p.slot && wordCount(p.roman) <= maxTyped && !typedIds.has(p.id) && (typedIds.size > 0 || wordCount(p.roman) <= 2);
  const canOrder = (p: Phrase) => !p.slot && wordCount(p.roman) >= 2;
  const typed = (p: Phrase): Exercise => {
    typedIds.add(p.id);
    return { kind: 'translate', id: nid('translate'), phrase: p, accepted: acceptedRoman(p), phraseIds: [p.id] };
  };
  const tiles = (p: Phrase): Exercise => {
    const f = displayForm(p, gender, name);
    const answer = romanWords(f.roman);
    const spare = cleanSpares(answer, shuffle(introduced.flatMap((x) => romanWords(x.roman)), rand), acceptedWords(p));
    return orderFor(nid('build'), fillSlots(p.en, name), f.roman, f.urdu, spare.slice(0, pace === 'fast' ? 3 : 2), rand, [p.id]);
  };
  /** Build it from tiles or type it; null when the phrase can only be said. */
  const produce = (p: Phrase): Exercise | null => {
    if (pace === 'fast') return canType(p) ? typed(p) : canOrder(p) ? tiles(p) : null;
    if (canOrder(p) && wordCount(p.roman) >= 3) return tiles(p);
    if (canType(p)) return typed(p);
    return canOrder(p) ? tiles(p) : null;
  };

  // 1. Warm-up: at most three items.
  const warm = (opts.warmup ?? []).filter((p) => !phrases.includes(p));
  const warmStep = (p: Phrase) => push(listenFor(p, [metEarlier, [...introduced], idx.allPhrases], rand, name, nid('warm'), gender), 'warm');
  if (part === 1) warm.slice(0, 3).forEach(warmStep);
  else {
    const prev = phrases.slice(SITTING_PHRASES * (part - 2), from);
    const group = topUp([], [...prev, ...[...before].reverse()], 4);
    push(group.length >= 3 ? matchOf(group, nid('prev'), gender, name) : prev[0] ? recognise(prev[0], 'prev') : null);
    warm.slice(0, 2).forEach(warmStep);
  }

  // 2. Hear the whole conversation first (part 1 only).
  if (part === 1 && lesson.dialogue) push({ kind: 'dialogue', id: nid('dialogue-listen'), mode: 'listen', dialogue: lesson.dialogue });

  // 3. One tip per sitting, with an example from this sitting.
  const tipText = (lesson.tips ?? [])[part - 1];
  if (tipText && mine.length) push({ kind: 'tip', id: nid('tip'), text: tipText, example: mine.find((p) => wordCount(p.roman) >= 2) ?? mine[0] });

  // 4. Phrases already known get no card: they are checked together.
  if (knownMine.length >= 3) push(matchOf(knownMine.slice(0, 5), nid('known'), gender, name));
  else for (const p of knownMine) push(recognise(p, 'known'));

  // 5. New phrases, a few at a time: meet, recognise each by ear, choose one, produce one, say the other.
  const chunkSize = pace === 'fast' ? 4 : 2;
  for (let i = 0; i < freshMine.length; i += chunkSize) {
    const chunk = freshMine.slice(i, i + chunkSize);
    for (const p of chunk) push({ kind: 'intro', id: nid('intro'), phrase: p });
    introduced.push(...chunk);
    const shuffled = shuffle(chunk, rand);
    for (const p of shuffled) push(recognise(p, 'recognise'));
    push(mcqFor(shuffled[0], groups(), rand, gender, name, nid('mcq')), 'mcq');
    let produced = 0;
    const limit = Math.ceil(chunk.length / 2);
    for (const p of [...shuffled].sort((a, b) => wordCount(b.roman) - wordCount(a.roman))) {
      const ex = produced < limit ? produce(p) : null;
      if (ex) produced++;
      push(ex ?? { kind: 'repeat', id: nid('repeat'), phrase: p });
    }
    if (i === 0) {
      const w = shuffled[1] ?? shuffled[0];
      if (opts.weakSkill === 'listening') push(recognise(w, 'extra-listen'), 'extra');
      else if (opts.weakSkill === 'reading') push(comprehensionMcq(w, groups(), rand, gender, name, nid('extra-read')), 'extra');
      else if (opts.weakSkill === 'speaking') push({ kind: 'repeat', id: nid('extra-say'), phrase: w }, 'extra');
    }
  }
  // Known phrases are said from memory (they have been met before).
  for (const p of knownMine) push(sayFor(p, nid('known-say'), rand, gender, name));

  // 6. This sitting's phrases together.
  if (freshMine.length) {
    const pairGroup = topUp([], [...mine, ...[...before].reverse()], 4);
    if (pairGroup.length >= 3) push(matchOf(pairGroup, nid('match'), gender, name), 'match');
    push(comprehensionMcq(sample(freshMine, 1, rand)[0], groups(), rand, gender, name, nid('mcq-en')), 'mcqEn');
  }

  // 7. Authored exercises: each in the first sitting by which every Roman word of its answer has
  //    been taught (earlier lessons plus this lesson so far), else the last.
  const authoredAll = lesson.exercises ?? [];
  if (authoredAll.length) {
    const at = idx.lessons.indexOf(lesson);
    const taught = new Set((at > 0 ? idx.lessons.slice(0, at) : []).flatMap((l) => l.phrases).flatMap(phraseTokens));
    const vocab = new Set(idx.allPhrases.flatMap(phraseTokens));
    const free = new Set(['please', 'sorry', ...lowerTokens(name), ...course.characters.flatMap((c) => [c.name, ...(c.aliases ?? [])]).flatMap(lowerTokens)]);
    const sittingOf = (ex: AuthoredExercise): number => {
      if (ex.type === 'spokenQA' || ex.type === 'readAloud') return sittings;
      const need = authoredTokens(ex, vocab).filter((w) => !w.includes('{') && !free.has(w) && !taught.has(w));
      for (let k = 1; k <= sittings; k++) {
        const here = new Set(phrases.slice(0, SITTING_PHRASES * k).flatMap(phraseTokens));
        if (need.every((w) => here.has(w))) return k;
      }
      return sittings;
    };
    const where = new Map(authoredAll.map((a) => [a.id, sittingOf(a)]));
    for (const ex of authoredExercises(lesson, rand, { course })) {
      if (where.get(ex.id) !== part || ex.kind === 'spokenQA' || ex.kind === 'readAloud') continue;
      push(ex);
    }
  }

  if (last) {
    // 8. Mixed practice over the whole lesson, then the spoken question and the passage.
    if (sittings > 1) {
      const mix = topUp([], shuffle(before, rand), 4);
      if (mix.length >= 3) push(matchOf(mix, nid('match'), gender, name), 'mixMatch');
      if (before.length) push(comprehensionMcq(sample(before, 1, rand)[0], [phrases, metEarlier, idx.allPhrases], rand, gender, name, nid('mcq-en')), 'mcqEn');
    }
    const typeCount = pace === 'fast' ? 2 : pace === 'steady' ? 1 : 0;
    for (let k = 0; k < typeCount; k++) {
      const p = shuffle(phrases, rand).find(canType);
      if (p) push(typed(p), 'typed');
    }
    for (const ex of authoredExercises(lesson, rand, { course, only: ['spokenQA', 'readAloud'] })) push(ex);
    // 9. Now have the conversation yourself.
    if (lesson.dialogue) push({ kind: 'dialogue', id: nid('dialogue-speak'), mode: 'speak', dialogue: lesson.dialogue });
  }

  // Never longer than one short sitting: the extras go first, the teaching never.
  const trim: SitTag[] = ['mcqEn', 'extra', 'mcq', 'mixMatch', 'warm', 'match', 'typed'];
  for (const tag of trim) {
    while (steps.length > SITTING_CAP) {
      const k = findLast(steps, (s) => s.tag === tag);
      if (k < 0) break;
      steps.splice(k, 1);
    }
  }
  return steps.map((s) => s.ex);
}

/** Sentence lessons stay short: the pattern comes quickly, then the learner builds. */
export const PATTERN_BUILDS = { steady: 6, relaxed: 5, fast: 6 } as const;
/** A sentence lesson ends its sentences with at most this many "which form fits?" gap questions. */
export const PATTERN_FORMS = 2;
/** With fewer steps than this left for sentences, a sentence lesson keeps one gap question. */
export const PATTERN_FORMS_ROOM = 6;

/** The sentences that use none of the given (not yet taught) words. */
function buildsWithout(builds: Phrase[], later: Phrase[]): Phrase[] {
  const hidden = new Set(later.flatMap(phraseTokens));
  return hidden.size ? builds.filter((b) => !phraseTokens(b).some((w) => hidden.has(w))) : builds;
}

/** The words of a sentence lesson that are new to this learner: not known, and not spelt like their English. */
function freshWords(lesson: Lesson, known: Set<string> | undefined, name: string): Phrase[] {
  return lesson.phrases.filter((w) => !known?.has(sameItemKey(w)) && !sameInEnglish(w, name));
}

/**
 * How a sentence lesson is split in two: the new words taught in part 1 and the ones left for
 * part 2, or null when the lesson is one part. Two parts when it has more than BUILD_PART_WORDS
 * new words and at least two sentences can be built from part 1's words alone. The words are
 * halved in file order; when that leaves part 1 without two sentences, in the order the
 * sentences need them.
 */
function patternSplit(lesson: Lesson, known: Set<string> | undefined, name: string): { first: Phrase[]; rest: Phrase[] } | null {
  const fresh = freshWords(lesson, known, name);
  const f = fresh.length;
  if (f <= BUILD_PART_WORDS) return null;
  const builds = lesson.builds ?? [];
  const half = Math.ceil(f / 2);
  // No part teaches more than BUILD_PART_WORDS words - unless the learner skipped ahead and more
  // than twice that many are new: then the halves are as even as they can be.
  const most = Math.max(BUILD_PART_WORDS, half);
  const lo = Math.max(1, f - most);
  const hi = Math.min(most, f - 1);
  const tries = [half, ...Array.from({ length: Math.max(0, hi - lo + 1) }, (_, k) => hi - k)].filter((h, i, all) => h >= lo && h <= hi && all.indexOf(h) === i);
  const firstUse = (w: Phrase) => {
    const tokens = phraseTokens(w);
    const k = builds.findIndex((b) => phraseTokens(b).some((t) => tokens.includes(t)));
    return k < 0 ? builds.length : k;
  };
  const byNeed = fresh.map((w, i) => ({ w, i, k: firstUse(w) })).sort((x, y) => x.k - y.k || x.i - y.i).map((x) => x.w);
  for (const order of [fresh, byNeed]) {
    for (const h of tries) if (buildsWithout(builds, order.slice(h)).length >= 2) return { first: order.slice(0, h), rest: order.slice(h) };
  }
  return null;
}

/**
 * How many sittings a lesson is taught in. Word lessons: 1. Situation lessons: four new phrases a
 * sitting. Sentence lessons: 2 when they have more than five new words for this learner (pass
 * `known`, the items already learned: it is decided when the lesson starts), else 1.
 */
export function lessonSittings(lesson: Lesson, opts: { known?: Set<string>; name?: string } = {}): number {
  if (lesson.kind === 'words') return 1;
  if (lesson.kind === 'build') return patternSplit(lesson, opts.known, opts.name ?? '') ? 2 : 1;
  return situationSittings(lesson);
}

export interface PatternOptions extends SittingOptions {
  previousBuilds?: Phrase[];
  /** How many parts the lesson has for this learner (default: lessonSittings with `known`). */
  parts?: number;
  /** Part 2: the words taught in part 1, checked first. */
  prev?: Phrase[];
  /** Ids of sentences the learner has already built or said (their 'say' steps start with the hint closed). */
  doneBuilds?: Set<string>;
}

/**
 * "Building Blocks" lesson: one sentence pattern, reached quickly. Words already known (and words
 * spelt like their English) are checked together, not one by one; every new word is taught and
 * then picked by ear straight away; then the learner builds sentences - with tiles first, then
 * from memory (hint words already showing for a sentence not yet built or seen) - hears a new
 * combination, recalls an earlier one, has the conversation, and finishes by saying one sentence
 * from memory. With more than five new words the lesson has two parts: part 1 = the conversation
 * to listen to, the first half of the new words, the pattern and the sentences those words allow;
 * part 2 = a quick check of part 1, the other words, the pattern again, the other sentences, the
 * conversation spoken and the final sentence. Without `part` both parts come in one list. A part
 * is never longer than SITTING_CAP steps.
 */
export function buildPatternLesson(lesson: Lesson, idx: CourseIndexes, opts: BuildOptions & PatternOptions): Exercise[] {
  const name = opts.name;
  if (opts.part === undefined) {
    const split = patternSplit(lesson, opts.known, name);
    if (!split) return patternSitting(lesson, idx, opts, 1, 1);
    const first = patternSitting(lesson, idx, opts, 1, 2);
    const taught = split.first;
    const known = new Set([...(opts.known ?? []), ...taught.map(sameItemKey)]);
    const done = new Set([...(opts.doneBuilds ?? []), ...first.flatMap((e) => (e.kind === 'order' || e.kind === 'say' ? e.phraseIds : []))]);
    return [...first, ...patternSitting(lesson, idx, { ...opts, known, prev: taught, doneBuilds: done, previousBuilds: [] }, 2, 2)];
  }
  const part = Math.max(1, Math.floor(opts.part) || 1);
  const parts = Math.max(part, opts.parts ?? (part === 1 ? lessonSittings(lesson, { known: opts.known, name }) : part));
  return patternSitting(lesson, idx, opts, part, parts);
}

function patternSitting(lesson: Lesson, idx: CourseIndexes, opts: BuildOptions & PatternOptions, part: number, parts: number): Exercise[] {
  const rand = rng((opts.seed ?? Date.now()) + (part - 1) * 7919);
  const { gender, name } = opts;
  const pace = opts.pace ?? 'steady';
  const words = lesson.phrases;
  const builds = lesson.builds ?? [];
  const out: Exercise[] = [];
  let n = 0;
  const nid = (k: string) => (part > 1 ? `${lesson.id}:p${part}:${k}:${n++}` : `${lesson.id}:${k}:${n++}`);

  // Words: known ones (and loanwords) are checked together; new ones are taught.
  const isKnown = (w: Phrase) => !!opts.known?.has(sameItemKey(w));
  const loan = (w: Phrase) => sameInEnglish(w, name);
  const fresh = freshWords(lesson, opts.known, name);
  const split = part < parts ? patternSplit(lesson, opts.known, name) : null;
  const lastPart = part >= parts || !split;
  // A later part teaches the words the part before left: never again the ones met there.
  const before = part > 1 ? (opts.prev ?? []).filter((w) => words.includes(w)) : [];
  const metBefore = new Set(before.map(sameItemKey));
  const restAfter = () => {
    if (metBefore.size) return fresh.filter((w) => !metBefore.has(sameItemKey(w)));
    return patternSplit(lesson, opts.known, name)?.rest ?? fresh;
  };
  const teach = part > 1 ? restAfter() : split ? split.first : fresh;
  const later = split ? split.rest : [];
  const known = words.filter((w) => isKnown(w) || loan(w));
  const knownWords = known.filter((w) => !loan(w));
  const usable = buildsWithout(builds, later);
  const taughtWords = [...new Set([...known, ...before, ...teach])];
  const recent = (opts.earlier ?? []).filter((p) => !words.includes(p)).slice(-24).reverse();

  // Sentences the learner has built or seen (a 'say' for any other shows its words).
  const seen = new Set<string>(opts.doneBuilds ?? []);
  const say = (p: Phrase, k = 'say'): Exercise => {
    const ex = sayFor(p, nid(k), rand, gender, name, !seen.has(p.id));
    seen.add(p.id);
    return ex;
  };
  const tiles = (p: Phrase): Exercise => {
    const f = displayForm(p, gender, name);
    const answer = romanWords(f.roman);
    const spare = cleanSpares(answer, shuffle([...new Set(taughtWords.flatMap((w) => romanWords(w.roman)))], rand), acceptedWords(p));
    seen.add(p.id);
    return orderFor(nid('build'), fillSlots(p.en, name), f.roman, f.urdu, spare.slice(0, pace === 'fast' ? 3 : 2), rand, [p.id]);
  };

  if (part === 1) {
    // 1. Warm-up: say earlier sentences from memory (the one missed last time comes first)
    const warmCount = pace === 'relaxed' || teach.length >= 4 ? 1 : 2;
    for (const p of (opts.previousBuilds ?? []).slice(0, warmCount)) out.push(say(p, 'warm'));
    // 2. Hear today's conversation first
    if (lesson.dialogue) out.push({ kind: 'dialogue', id: nid('dialogue-listen'), mode: 'listen', dialogue: lesson.dialogue });
    // 3. Words already learned (and words spelt like their English), checked together
    if (known.length >= 3) {
      const group = topUp([], [...known.filter(loan), ...shuffle(knownWords, rand)], 5);
      if (group.length >= 3) out.push(matchOf(group, nid('known'), gender, name));
      else if (knownWords[0]) out.push(listenFor(knownWords[0], [knownWords, recent, words, idx.allPhrases], rand, name, nid('known'), gender));
    } else if (knownWords[0]) {
      out.push(listenFor(knownWords[0], [knownWords, recent, words, idx.allPhrases], rand, name, nid('known'), gender));
    }
  } else {
    // A later part opens with a quick check of the words of the part before.
    const prev = (opts.prev ?? []).filter((w) => words.includes(w) && !loan(w));
    const group = topUp([], [...prev, ...shuffle(knownWords, rand)], 5);
    if (group.length >= 3) out.push(matchOf(group, nid('prev'), gender, name));
    else if (group[0]) out.push(listenFor(group[0], [knownWords, recent, words, idx.allPhrases], rand, name, nid('prev'), gender));
  }
  // New words: Leni teaches each one, and it is picked by ear straight away.
  teach.forEach((w, i) => {
    out.push({ kind: 'intro', id: nid('intro'), phrase: w });
    out.push(listenFor(w, [teach.slice(0, i), knownWords, recent, words, idx.allPhrases], rand, name, nid('word'), gender));
  });
  // 4. The pattern, with two sentences made only of words taught so far
  if (lesson.pattern) {
    const fresher = usable.filter((b) => !seen.has(b.id));
    const examples = (part > 1 && fresher.length >= 2 ? fresher : usable).slice(0, 2);
    out.push({ kind: 'pattern', id: nid('pattern'), pattern: lesson.pattern, examples });
    for (const b of examples) seen.add(b.id);
  }
  // 5. Build sentences: as many as fit in one short sitting
  // "Which form fits?": the lesson's own gap sentences (mera or meri, hai or hain, raha or rahi),
  // the one place the form the pattern teaches is chosen and marked. They come in the last part,
  // after the sentences and before the conversation; a crowded part keeps one.
  let forms = lastPart ? authoredExercises(lesson, rand, { only: ['fill'], max: PATTERN_FORMS }) : [];
  const ends = lastPart ? (lesson.dialogue ? 1 : 0) + 1 : 0;
  if (SITTING_CAP - out.length - ends - forms.length < PATTERN_FORMS_ROOM) forms = forms.slice(0, 1);
  const tail = ends + forms.length;
  const room = SITTING_CAP - out.length - tail;
  const isDone = (b: Phrase) => !!opts.doneBuilds?.has(b.id);
  const pool = part > 1 ? [...usable.filter((b) => !isDone(b)), ...shuffle(usable.filter(isDone), rand)] : [...usable.slice(0, 4), ...shuffle(usable.slice(4), rand)];
  let count = Math.min(lastPart ? PATTERN_BUILDS[pace] : 4, pool.length);
  let withMean = count >= 3;
  let withRecall = count >= 5 && pace !== 'relaxed';
  const size = () => count + (withMean ? 1 : 0) + (withRecall ? 1 : 0);
  if (size() > room) withRecall = false;
  while (size() > room && count > 3) count--;
  if (size() > room) withMean = false;
  while (size() > room && count > 1) count--;
  const chosen = pool.slice(0, Math.max(0, count));
  const unchosen = usable.filter((b) => !chosen.includes(b) && !b.slot);
  const tileCount = pace === 'relaxed' ? chosen.length : pace === 'fast' ? 1 : 3;
  chosen.forEach((b, j) => {
    const canTile = !b.slot && romanWords(b.roman).length >= 2;
    out.push(j < tileCount && canTile ? tiles(b) : say(b));
    // understand a sentence - a new combination when there is one: build its English from word
    // tiles, or (gentle pace, or no plain English) pick its meaning by ear
    if (j === Math.min(2, chosen.length - 1) && withMean) {
      const u = unchosen[0] ?? chosen[1] ?? b;
      const mean = pace !== 'relaxed' && !u.slot ? tapMeaningFor(phraseLine(u, gender, name), [...usable, ...taughtWords], rand, nid('mean'), idx.allPhrases) : null;
      out.push(mean ?? listenFor(u, [usable, builds], rand, name, nid('understand'), gender));
      seen.add(u.id);
    }
    // recall the first sentence after a gap
    if (j === 4 && withRecall && chosen[0]) out.push(say(chosen[0], 'recall'));
  });
  // Choose the form the pattern teaches (a wrong pick is explained, and asked again)
  out.push(...forms);
  if (lastPart) {
    // 6. Have the conversation
    if (lesson.dialogue) out.push({ kind: 'dialogue', id: nid('dialogue-speak'), mode: 'speak', dialogue: lesson.dialogue });
    // 7. One sentence from memory to finish
    const final = chosen[2] ?? chosen[chosen.length - 1];
    if (final) out.push(say(final, 'final'));
  }
  return out;
}

/** Word lessons never run longer than this (steady pace). */
export const WORD_LESSON_CAP = 18;
/** The very first lesson is shorter still. */
export const FIRST_LESSON_CAP = 11;
/** Longest word lesson at the other paces (unless a cap is given). */
const PACE_CAP = { relaxed: 20, steady: WORD_LESSON_CAP, fast: 19 } as const;
/** A cap this small means the short form (the first-ever lesson). */
const SHORT_FORM_MAX = 12;
/** "Old friends" (tap the pairs with earlier words) starts once this many earlier words exist. */
export const OLD_FRIENDS_MIN = 5;

type WordTag = 'core' | 'callback' | 'hear' | 'review' | 'tap' | 'exB' | 'recall' | 'picture' | 'tip';
interface WordStep {
  ex: Exercise;
  tag: WordTag;
  /** For a hear-and-pick or a picture question: the index of its word. */
  w?: number;
}

/**
 * Word lesson (steady pace, new words W1..WN), taught like a class with one rhythm:
 *  0. the word that was hard last time, by ear (when there is one);
 *  1. Leni introduces W1 (then the lesson's tip, when it has one), and the learner picks its picture;
 *  2. every later word is met as a "New word" picture question the learner can work out (the
 *     other cards are words already met), then the word before it is heard and its picture picked;
 *  3. tap the pairs: all new words, topped up to 5 with earlier ones; then WN is heard too, so
 *     every new word has been picked by ear once;
 *  4. "How do you say WN?" (word-pair lessons: "What does this mean?" instead);
 *  5. old friends: tap the pairs with five earlier words (due ones first), in every lesson once
 *     five earlier words exist;
 *  6. one review step on another earlier word;
 *  7. tap what you hear (a 2-5 word line);
 *  8. one or two real exchanges with a family character;
 *  9. every new word is said out loud.
 * Then trimmed to the cap, in this order: exchange B, the single review step, tap what you hear,
 * the opener, the recall step, the first picture question, the tip. Never trimmed: the meeting of
 * each word, its hear-and-pick, both sets of pairs, the first exchange and the says - so every new
 * word is heard, recognised and said, and is the target of at least three graded steps.
 *
 * A cap of 12 or less gives the short form (the first-ever lesson): meet each word, hear each
 * word, the pairs, and two words said. Relaxed pace: Leni introduces every word (no working out),
 * no "how do you say", no tap what you hear. Fast pace: one harder tile step before the says.
 * Word lessons never use repeat, translate, fill or flashcards (allowTyping is accepted and ignored).
 */
export function buildWordLesson(
  lesson: Lesson,
  opts: BuildOptions & {
    earlier?: Phrase[];
    /** Earlier words to bring back, most urgent first: old friends, the review step, the pairs top-up. */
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
  const hearOf = (i: number, met: Phrase[]) => {
    const groups = [met, recentEarlier, earlier];
    return hearFor(items[i], groups, rand, gender, name, nid('hear')) ?? listenFor(items[i], [...groups, items], rand, name, nid('hear'), gender);
  };

  // 0. The word that was hard last time, by ear (its other cards are earlier words).
  if (callback && !short) {
    const others = [recentEarlier, earlier].map((g) => g.filter((p) => p.id !== callback.id));
    push(hearFor(callback, others, rand, gender, name, nid('warm')), 'callback');
  }

  // 1-2. Meet the words: Leni introduces the first; each later one is worked out from the words
  //      already met, then the word before it is heard again with no text.
  const tipText = short ? undefined : (lesson.tips ?? [])[0];
  let tipShown = false;
  items.forEach((w, i) => {
    const metBefore = [items.slice(0, i), recentEarlier, earlier];
    const discover = i > 0 && pace !== 'relaxed' ? discoverFor(w, metBefore, rand, gender, name, nid('discover')) : null;
    if (discover) push(discover);
    else {
      push({ kind: 'intro', id: nid('intro'), phrase: w });
      if (tipText && !tipShown) {
        tipShown = true;
        push({ kind: 'tip', id: nid('tip'), text: tipText, example: w }, 'tip');
      }
      if (!short) push(pictureFor(w, [...metBefore, items.slice(i + 1)], rand, gender, name, nid('picture')), 'picture', i);
    }
    if (i >= 1) push(hearOf(i - 1, items.slice(0, i + 1)), 'hear', i - 1);
  });

  // "Old friends": up to five earlier words, the most urgent first.
  const reviewList = (opts.review ?? []).filter((p) => !itemIds.has(p.id));
  // The word that was hard last time is always one of them (its opener may be trimmed).
  const cbWord = callback ? earlier.find((p) => p.id === callback.id || sameItemKey(p) === sameItemKey(callback)) : undefined;
  const oldGroup =
    !short && earlier.length >= OLD_FRIENDS_MIN ? topUp([], [...(cbWord ? [cbWord] : []), ...reviewList.filter((p) => p.id !== callback?.id), ...[...earlier].reverse()], 5) : [];
  const old = oldGroup.length >= 3 ? oldGroup : [];

  // 3. Tap the pairs: every new word, topped up to five with review words, then recent ones.
  const spare = (p: Phrase) => !old.includes(p);
  const pairs = topUp(items.slice(0, 5), [...reviewList.filter(spare), ...[...recentEarlier].reverse().filter(spare), ...[...recentEarlier].reverse()], 5);
  if (pairs.length >= 3) push(matchOf(pairs, nid('match'), gender, name));
  // ...and the last word by ear, now that a few steps have gone by.
  push(hearOf(N - 1, items), 'hear', N - 1);

  if (short) {
    // First-ever lesson: two words said, then hear-and-picks go from the last while it is too long.
    const counts = checkCounts(steps, items);
    const sayWords = items
      .map((w, i) => ({ w, i, c: counts.get(w.id) ?? 0 }))
      .sort((a, b) => a.c - b.c || b.i - a.i)
      .slice(0, 2);
    const said = new Set(sayWords.map((x) => x.w.id));
    const enough = (list: WordStep[]) => [...checkCounts(list, items)].every(([id, c]) => c + (said.has(id) ? 1 : 0) >= 2);
    while (steps.length + sayWords.length > cap) {
      let k = -1;
      for (let j = steps.length - 1; j >= 0; j--) {
        if (steps[j].tag === 'hear' && enough(steps.filter((_, x) => x !== j))) {
          k = j;
          break;
        }
      }
      if (k < 0) break;
      steps.splice(k, 1);
    }
    for (const { w } of sayWords) steps.push({ ex: sayFor(w, nid('final'), rand, gender, name), tag: 'core' });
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
    push(recall ?? (sameInEnglish(last, name) ? hearFor(last, groups, rand, gender, name, nid('assist')) : null) ?? mcqFor(last, groups, rand, gender, name, nid('assist')), 'recall');
  }

  // 5. Old friends: tap the pairs with earlier words.
  if (old.length) push(matchOf(old, nid('old'), gender, name));

  // 6. One review step on another earlier word (due or missed ones first).
  const reviewWord =
    reviewList.find((p) => p.id !== callback?.id && !old.includes(p)) ??
    [...earlier].reverse().find((p) => p.id !== callback?.id && !old.includes(p)) ??
    reviewList.find((p) => p.id !== callback?.id) ??
    [...earlier].reverse().find((p) => p.id !== callback?.id) ??
    reviewList[0] ??
    earlier[earlier.length - 1];
  if (reviewWord) {
    const others = [recentEarlier, earlier, items];
    const even = Math.abs(Math.trunc(seed)) % 2 === 0;
    const byEar = !even && sameInEnglish(reviewWord, name) ? hearFor(reviewWord, others, rand, gender, name, nid('review')) : null;
    push(even ? hearFor(reviewWord, others, rand, gender, name, nid('review')) : (byEar ?? mcqFor(reviewWord, others, rand, gender, name, nid('review'))), 'review');
  }

  // 7. Tap what you hear: the first exchange reply of 2-5 words, else a word pair of the lesson.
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

  // 8. The words in a real exchange (a second one at steady and fast pace).
  const authored = authoredExercises(lesson, rand, { only: ['complete'], max: 2 });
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
      const extra = sample(cleanSpares(romanWords(line.roman), known.filter((p) => !p.slot).flatMap((p) => romanWords(p.roman))), 2, rand);
      push(orderFor(nid('stretch'), line.en, line.roman, line.urdu, extra, rand, phrasesIn(line.roman, known)));
    }
  }

  // Trim to the cap. Every new word keeps a hear-and-pick, a choice or pairs step and (with its
  // say) at least three graded steps; when there are earlier words, one step on one of them stays.
  const hasEarlier = earlier.length > 0 || !!callback || reviewList.length > 0;
  const holds = (list: WordStep[]): boolean[] => [
    ...items.flatMap((w) => {
      const on = list.filter((s) => checkedPhrases(s.ex).includes(w.id));
      return [on.length + 1 >= 3, on.some((s) => s.ex.kind === 'listen'), on.some((s) => s.ex.kind === 'mcq' || s.ex.kind === 'match')];
    }),
    !hasEarlier || list.some((s) => checkedPhrases(s.ex).some((id) => !itemIds.has(id))),
  ];
  const start = holds(steps);
  /** Nothing that holds for the full lesson may be lost by a trim. */
  const feasible = (list: WordStep[]) => holds(list).every((v, i) => v || !start[i]);
  const fits = () => steps.length + N <= cap;
  const order: ((s: WordStep) => boolean)[] = [
    (s) => s.tag === 'exB',
    (s) => s.tag === 'review',
    (s) => s.tag === 'tap',
    (s) => s.tag === 'callback',
    (s) => s.tag === 'recall',
    (s) => s.tag === 'picture',
    (s) => s.tag === 'tip',
  ];
  for (const rule of order) {
    // A rule may match several steps (the picture questions of a relaxed lesson): the last goes first.
    for (let guard = 0; guard < N + 2 && !fits(); guard++) {
      let k = -1;
      for (let j = steps.length - 1; j >= 0; j--) {
        if (rule(steps[j]) && feasible(steps.filter((_, x) => x !== j))) {
          k = j;
          break;
        }
      }
      if (k < 0) break;
      steps.splice(k, 1);
    }
  }
  // A cap smaller than the lesson's own shape (only when a caller asks for one): the same steps
  // go without the guarantees, then hear-and-picks, the middle words first.
  if (!fits()) {
    for (const rule of order) {
      while (!fits()) {
        const k = findLast(steps, rule);
        if (k < 0) break;
        steps.splice(k, 1);
      }
    }
    for (const w of [N - 2, N - 3]) {
      if (fits()) break;
      const k = findLast(steps, (s) => s.tag === 'hear' && s.w === w);
      if (k >= 0) steps.splice(k, 1);
    }
    while (!fits()) {
      const k = findLast(steps, (s) => s.tag === 'hear');
      if (k < 0) break;
      steps.splice(k, 1);
    }
  }

  // 9. Every new word is said: the ones with the fewest checks so far first (ties: the later word first).
  const counts = checkCounts(steps, items);
  const sayWords = items.map((w, i) => ({ w, i, c: counts.get(w.id) ?? 0 })).sort((a, b) => a.c - b.c || b.i - a.i);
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

// ---------- Today's review ----------

/** A review session never has more steps than this (two sets of pairs and ten single steps). */
export const REVIEW_STEPS = 12;

/**
 * Today's review: one short session over up to REVIEW_MAX_ITEMS items, the most urgent first in
 * `items`. The least urgent short items go into tap the pairs (two sets of five when there are
 * enough, asked first); every other item gets one step of its own:
 *  - a word: hear and pick, "how do you say", or say it (a word never said before is said);
 *  - a sentence the learner built: say it, with hint tiles;
 *  - a phrase from a situation lesson: pick its meaning by ear, "how do you say", say it, or type
 *    it - typing only when `allowTyping` (the learner has done a situation sitting) and only for a
 *    phrase of three words or fewer.
 * Ids start with 'review:'. Never more than REVIEW_STEPS steps.
 */
export function buildDueReview(
  items: Phrase[],
  idx: CourseIndexes,
  opts: BuildOptions & {
    /** Phrase ids the learner has a speaking record for. */
    spoken?: Set<string>;
    allowTyping?: boolean;
    /** Phrases the learner has met (course order), for wrong options. */
    met?: Phrase[];
  },
): Exercise[] {
  const rand = rng(opts.seed ?? Date.now());
  const { gender, name } = opts;
  const list = [...new Map(items.map((p) => [p.id, p])).values()].slice(0, REVIEW_MAX_ITEMS);
  if (!list.length) return [];
  const kindOf = (p: Phrase): 'build' | 'word' | 'situation' => {
    if (idx.buildIds.has(p.id)) return 'build';
    const k = idx.lessonByPhrase.get(p.id)?.kind;
    return k === 'words' || k === 'build' ? 'word' : 'situation';
  };
  const pairable = (p: Phrase) => kindOf(p) !== 'build' && !p.slot && wordCount(p.roman) <= 4;
  const out: Exercise[] = [];

  // Tap the pairs first: the least urgent short items.
  const groupCount = list.length >= 14 ? 2 : list.length >= 8 ? 1 : 0;
  let rest = [...list];
  for (let g = 0; g < groupCount; g++) {
    const group = topUp([], [...rest].reverse().filter(pairable), 5);
    if (group.length < 3) break;
    out.push(matchOf(group, `review:pairs:${g}`, gender, name));
    rest = rest.filter((p) => !group.includes(p));
  }

  const met = (opts.met ?? []).slice(-60).reverse();
  let wordTurn = 0;
  let sitTurn = 0;
  let firstSays = 0;
  let typedYet = false;
  rest.slice(0, REVIEW_STEPS - out.length).forEach((p, i) => {
    const id = `review:${p.id}:${i}`;
    const lesson = idx.lessonByPhrase.get(p.id);
    const groups = [list, met, lesson ? distractorPool(lesson, idx) : [], idx.allPhrases];
    const kind = kindOf(p);
    if (kind === 'build') {
      // A sentence the learner built: said from memory, with the words it needs showing.
      out.push(sayFor(p, id, rand, gender, name, true));
      return;
    }
    if (kind === 'word') {
      const neverSaid = !!opts.spoken && !opts.spoken.has(p.id) && firstSays < 4;
      if (neverSaid) firstSays++;
      const form = neverSaid ? 'say' : (['hear', 'assist', 'say'] as const)[wordTurn++ % 3];
      if (form === 'say') out.push(sayFor(p, id, rand, gender, name));
      else if (form === 'hear' || sameInEnglish(p, name)) out.push(hearFor(p, groups, rand, gender, name, id) ?? listenFor(p, groups, rand, name, id, gender));
      else out.push(mcqFor(p, groups, rand, gender, name, id));
      return;
    }
    const form = (['listen', 'assist', 'type', 'say'] as const)[sitTurn++ % 4];
    const typable = !!opts.allowTyping && opts.pace !== 'relaxed' && !p.slot && wordCount(p.roman) <= (typedYet ? 3 : 2);
    if (form === 'type' && typable) {
      typedYet = true;
      out.push({ kind: 'translate', id, phrase: p, accepted: acceptedRoman(p), phraseIds: [p.id] });
    } else if (form === 'listen' || form === 'type') out.push(listenFor(p, groups, rand, name, id, gender));
    else if (form === 'assist') out.push(mcqFor(p, groups, rand, gender, name, id));
    else out.push(sayFor(p, id, rand, gender, name));
  });
  return out;
}

/** Phrases the learner has met (has a review card for), in course order. */
function metPhrases(state: Pick<ProgressState, 'cards'>, idx: CourseIndexes): Phrase[] {
  return idx.allPhrases.filter((p) => !!state.cards[p.id]);
}

/**
 * Today's review for this learner: the items that are due (one per item, most urgent first, at
 * most REVIEW_MAX_ITEMS), topped up to a full session with the items reviewed longest ago when
 * little is due. Empty when the learner has met fewer than three items.
 */
export function planReview(state: ProgressState, idx: CourseIndexes, o: { name: string; seed: number; today: DateKey }): Exercise[] {
  const met = metPhrases(state, idx);
  let items = duePhrases(state, idx, o.today).slice(0, REVIEW_MAX_ITEMS);
  if (items.length < REVIEW_STEPS) {
    const have = new Set(items.map(sameItemKey));
    const more = leastRecentlyReviewed(state, idx, met).filter((p) => !have.has(sameItemKey(p)));
    items = [...items, ...more.slice(0, REVIEW_STEPS - items.length)];
  }
  if (items.length < 3) return [];
  const sat = (l: Lesson) => !l.kind && (!!state.lessons[l.id] || !!state.lessonParts?.[l.id]);
  return buildDueReview(items, idx, {
    gender: state.settings.learnerGender,
    name: o.name,
    seed: o.seed,
    pace: lessonPace(state),
    spoken: new Set(Object.keys(state.speaking?.byPhrase ?? {})),
    allowTyping: idx.lessons.some(sat),
    met,
  });
}

/**
 * A unit review for this learner: the unit's finished word lessons, with its words that are due
 * asked first, then the ones missed lately.
 */
export function planUnitReview(unit: Unit, state: ProgressState, idx: CourseIndexes, o: { name: string; seed: number; today: DateKey }): Exercise[] {
  const lessonIds = unit.lessons.filter((l) => state.lessons[l.id]).map((l) => l.id);
  const words = unit.lessons.filter((l) => lessonIds.includes(l.id)).flatMap((l) => l.phrases);
  const byKey = new Map<string, Phrase>();
  for (const w of words) if (!byKey.has(sameItemKey(w))) byKey.set(sameItemKey(w), w);
  const due = duePhrases(state, idx, o.today)
    .map((p) => byKey.get(sameItemKey(p)))
    .filter((p): p is Phrase => !!p);
  const misses = (w: Phrase) => (state.cards[w.id]?.recent ?? []).filter((r) => r === 'x').length;
  const missed = words.filter((w) => misses(w) > 0).sort((a, b) => misses(b) - misses(a));
  return buildUnitReview(unit, { gender: state.settings.learnerGender, name: o.name, seed: o.seed, lessonIds, warmup: [...new Set([...due, ...missed])] });
}

// ---------- One sitting of a lesson, for this learner ----------

export interface SittingPlan {
  exercises: Exercise[];
  /** The part this sitting is (1-based) and how many parts the lesson has for this learner. */
  part: number;
  of: number;
  pace: Pace;
}

/**
 * The next sitting of a lesson for this learner, built from their saved progress: the pace, the
 * items they already know (no card for those), what is due (warm-ups, old friends), the word that
 * was hard last time, and which part of the lesson they are on (state.lessonParts; `part` asks
 * for one, e.g. 1 for "Redo lesson"). Pure: the lesson page and the course proof test share it.
 */
export function planSitting(
  lesson: Lesson,
  state: ProgressState,
  course: Course,
  idx: CourseIndexes,
  o: { name: string; seed: number; today: DateKey; gentle?: boolean; callback?: Phrase; part?: number },
): SittingPlan {
  const pace: Pace = o.gentle ? 'relaxed' : lessonPace(state);
  const known = knownKeys(state, idx);
  const own = new Set([...lesson.phrases, ...(lesson.builds ?? [])].map(sameItemKey));
  const callback = o.callback && !own.has(sameItemKey(o.callback)) ? o.callback : undefined;
  const cbKey = callback ? sameItemKey(callback) : '';
  const due = duePhrases(state, idx, o.today).filter((p) => !own.has(sameItemKey(p)) && sameItemKey(p) !== cbKey);
  const base = { gender: state.settings.learnerGender, name: o.name, seed: o.seed, pace, weakSkill: weakestSkill(state) };
  const at = idx.lessons.indexOf(lesson);
  const before = at > 0 ? idx.lessons.slice(0, at) : [];
  const stored = state.lessonParts?.[lesson.id];
  const partOf = (of: number) => {
    const next = stored && stored.of === of && stored.done >= 1 && stored.done < of ? stored.done + 1 : 1;
    return Math.min(of, Math.max(1, Math.floor(o.part ?? next) || 1));
  };

  if (lesson.kind === 'words') {
    // Earlier words are wrong options and review; due or missed ones come first.
    const earlierLessons = before.filter((l) => l.kind === 'words');
    const earlier = earlierLessons.flatMap((l) => l.phrases);
    const byKey = new Map<string, Phrase>();
    for (const p of earlier) if (!byKey.has(sameItemKey(p))) byKey.set(sameItemKey(p), p);
    const dueWords = [...new Set(due.map((p) => byKey.get(sameItemKey(p))).filter((p): p is Phrase => !!p))];
    // Only words the learner has met (or tested out of) come back as old friends.
    const metWords = earlier.filter((p) => !!state.cards[p.id] || known.has(sameItemKey(p)) || !!state.lessons[idx.lessonByPhrase.get(p.id)?.id ?? '']);
    const rest = leastRecentlyReviewed(state, idx, metWords).filter((p) => !dueWords.includes(p) && sameItemKey(p) !== cbKey);
    const exercises = buildWordLesson(lesson, {
      ...base,
      earlier,
      review: [...dueWords, ...rest],
      callback,
      // The learner's very first lesson is the shortest one.
      ...(Object.keys(state.lessons).length === 0 ? { cap: FIRST_LESSON_CAP } : {}),
    });
    return { exercises, part: 1, of: 1, pace };
  }

  const earlier = before.flatMap((l) => l.phrases);
  if (lesson.kind === 'build') {
    // Warm-up: the phrase missed last time, then earlier sentences that are due, then the previous lesson's.
    const earlierBuilds = before.filter((l) => l.kind === 'build');
    const dueBuilds = due.filter((p) => idx.buildIds.has(p.id));
    const prevBuilds = earlierBuilds.length ? (earlierBuilds[earlierBuilds.length - 1].builds ?? []) : [];
    const previousBuilds = [...(callback ? [callback] : []), ...dueBuilds, ...prevBuilds.filter((b) => !b.slot && !dueBuilds.includes(b))];
    // Decided when the lesson starts; a part already done keeps the count it was done under.
    const midway = !!stored && stored.of > 1 && stored.done >= 1 && stored.done < stored.of;
    const of = midway ? stored.of : o.part !== undefined && o.part > 1 ? Math.max(2, Math.floor(o.part)) : lessonSittings(lesson, { known, name: o.name });
    const part = partOf(of);
    const doneBuilds = new Set(idx.allPhrases.filter((p) => idx.buildIds.has(p.id) && !!state.cards[p.id]).map((p) => p.id));
    const prev = lesson.phrases
      .filter((w) => !!state.cards[w.id])
      .sort((a, b) => (state.cards[b.id].introducedOn > state.cards[a.id].introducedOn ? 1 : state.cards[b.id].introducedOn < state.cards[a.id].introducedOn ? -1 : 0));
    const exercises = buildPatternLesson(lesson, idx, { ...base, previousBuilds, known, part, parts: of, prev, doneBuilds, earlier });
    return { exercises, part, of, pace };
  }

  const of = lessonSittings(lesson);
  const part = partOf(of);
  const exercises = buildLessonExercises(lesson, course, idx, { ...base, warmup: [...(callback ? [callback] : []), ...due], known, part, earlier });
  return { exercises, part, of, pace };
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
