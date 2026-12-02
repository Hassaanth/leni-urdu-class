// A small Roman Urdu word lookup: from a roman word (spelling-insensitive, via romanKey) to its
// Urdu script and English meaning. Built from the course's word-lesson phrases and the glossary
// (public/content/glossary.json). Used to let tiles speak their word and to explain a tapped word.
import type { Course, Phrase } from '../types';
import { fillSlots, normalizeUrdu, romanKey, romanWords, urduTokens } from './text';

export interface LexEntry {
  /** The word as the course spells it. */
  roman: string;
  /** Urdu script, letters as written (so it can be spoken). */
  urdu: string;
  /** English meaning ('' when only the script is known). */
  en: string;
}

/**
 * Words by exact spelling (lower case) and by spelling key (romanKey folds variants together, but
 * also a few different words, e.g. chhe "six" and chai "tea"): the exact spelling wins.
 */
export interface Lexicon {
  exact: Map<string, LexEntry>;
  fuzzy: Map<string, LexEntry>;
}

export const emptyLexicon = (): Lexicon => ({ exact: new Map(), fuzzy: new Map() });

/** Glossary file shape: Urdu word -> [roman (variants separated by " / "), English]. */
export type Glossary = Record<string, [roman: string, en: string]>;

const keyOf = (word: string) => romanKey(word);
const exactOf = (word: string) => word.toLowerCase().replace(/[^a-z0-9']/g, '');

/**
 * Adds phrases to a lexicon. A one-word phrase gives the word, its Urdu (one or more Urdu words)
 * and its meaning; a phrase of several
 * words gives each word's Urdu when both scripts have the same number of words (meaning left for
 * the glossary). Entries already present are only completed, never replaced.
 */
export function lexiconFromPhrases(phrases: Phrase[], into: Lexicon = emptyLexicon()): Lexicon {
  for (const p of phrases) {
    if (p.slot || p.roman.includes('{')) continue;
    const words = romanWords(p.roman);
    const urdu = urduTokens(p.urdu);
    // One roman word may be two Urdu ones (TV = ٹی وی, AC = اے سی, washroom = واش روم).
    if (words.length === 1 && urdu.length >= 1) {
      put(into, words[0], urdu.join(' '), fillSlots(p.en, ''));
    } else if (words.length > 1 && words.length === urdu.length) {
      words.forEach((w, i) => put(into, w, urdu[i], ''));
    }
  }
  return into;
}

/** Adds the glossary (every roman spelling it lists for a word). */
export function addGlossary(into: Lexicon, g: Glossary): Lexicon {
  for (const [urdu, entry] of Object.entries(g)) {
    if (!Array.isArray(entry) || urduTokens(urdu).length !== 1) continue;
    const [roman, en] = entry;
    for (const r of String(roman).split('/')) {
      const w = r.trim();
      if (w && romanWords(w).length === 1) put(into, w, urdu, String(en ?? ''));
    }
  }
  return into;
}

function put(lex: Lexicon, roman: string, urdu: string, en: string) {
  for (const [map, k] of [
    [lex.exact, exactOf(roman)],
    [lex.fuzzy, keyOf(roman)],
  ] as const) {
    if (!k || k.startsWith('{')) continue;
    const had = map.get(k);
    if (!had) map.set(k, { roman, urdu, en });
    // Complete a meaning, only for the same Urdu word.
    else if (!had.en && en && normalizeUrdu(had.urdu) === normalizeUrdu(urdu)) map.set(k, { ...had, en });
  }
}

/** Looks a roman word up: the exact spelling first, then spelling variants. Punctuation is ignored. */
export function lookupWord(lex: Lexicon, word: string): LexEntry | undefined {
  const w = romanWords(word)[0];
  if (!w) return undefined;
  return lex.exact.get(exactOf(w)) ?? lex.fuzzy.get(keyOf(w));
}

/** Every word-lesson phrase of the course. */
export function courseWordPhrases(course: Pick<Course, 'units'>): Phrase[] {
  return course.units.flatMap((u) => u.lessons.filter((l) => l.kind === 'words').flatMap((l) => l.phrases));
}

/** The lexicon for a course: word lessons first, then the glossary fills the gaps. */
export function buildLexicon(course: Pick<Course, 'units'> | null, glossary: Glossary | null): Lexicon {
  const lex = course ? lexiconFromPhrases(courseWordPhrases(course)) : emptyLexicon();
  return glossary ? addGlossary(lex, glossary) : lex;
}

// ---------- Glossary file (shared with WordBreakdown) ----------

let glossaryCache: Promise<Glossary> | null = null;

/** Loads public/content/glossary.json once (an empty glossary when it cannot be fetched). */
export function loadGlossary(): Promise<Glossary> {
  glossaryCache ??=
    typeof fetch === 'undefined'
      ? Promise.resolve({})
      : fetch('./content/glossary.json')
          .then((r) => (r.ok ? r.json() : {}))
          .then((g: unknown) => (g && typeof g === 'object' ? (g as Glossary) : {}))
          .catch(() => ({}));
  return glossaryCache;
}

/** The glossary keyed by normalised Urdu (for looking up words of an Urdu sentence). */
export function normalisedGlossary(g: Glossary): Glossary {
  return Object.fromEntries(Object.entries(g).map(([k, v]) => [normalizeUrdu(k), v]));
}
