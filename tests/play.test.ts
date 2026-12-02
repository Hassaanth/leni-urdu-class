// The pieces behind the tap exercises: tap what you hear, what does this mean, tile checking,
// tap-the-pairs layout and the word lookup that lets tiles speak and words explain themselves.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIndexes, loadCourse } from '../src/content/loader';
import { listenTapFor, matchColumns, optionsClash, phrasesIn, rng, tapMeaningFor, tilesMatch, type Exercise } from '../src/lib/exercises';
import { addGlossary, buildLexicon, lexiconFromPhrases, lookupWord, type Glossary } from '../src/lib/lexicon';
import { plainEnglishWords, urduTokens } from '../src/lib/text';
import type { Phrase } from '../src/types';

const base = join(__dirname, '..', 'public', 'content');
const { course } = await loadCourse(async (p) => JSON.parse(readFileSync(join(base, p), 'utf8')));
const idx = buildIndexes(course);
const words = idx.lessons.filter((l) => l.kind === 'words').flatMap((l) => l.phrases);
const glossary = JSON.parse(readFileSync(join(base, 'glossary.json'), 'utf8')) as Glossary;

const w = (id: string, roman: string, urdu: string, en: string, emoji?: string): Phrase => ({ id, roman, urdu, en, emoji, kind: 'word' });
const nahi = w('v-nahi', 'nahi', 'نہیں', 'no', '❌');
const shukriya = w('v-shukriya', 'shukriya', 'شکریہ', 'thank you', '🙏');
const haan = w('v-haan', 'haan', 'ہاں', 'yes', '✅');
const chai = w('v-chai', 'chai', 'چائے', 'tea', '🍵');
const pool = [nahi, shukriya, haan, chai];

type Of<K extends Exercise['kind']> = Extract<Exercise, { kind: K }>;

describe('tap what you hear', () => {
  const line = { roman: 'Nahi, shukriya.', urdu: 'نہیں، شکریہ۔', en: 'No, thank you.', phraseIds: ['v-nahi', 'v-shukriya'] };

  it('the answer is the line word for word; 2-3 known words join it as extra tiles', () => {
    for (let seed = 0; seed < 20; seed++) {
      const ex = listenTapFor(line, pool, rng(seed), 'w1:tap:1') as Of<'listenTap'>;
      expect(ex.kind).toBe('listenTap');
      expect(ex.answer).toEqual(['Nahi', 'shukriya']);
      expect([...ex.tokens].sort()).toEqual([...ex.answer, 'chai', 'haan'].sort());
      expect(ex.phraseIds).toEqual(line.phraseIds);
      // tiles never start out already in the right order
      expect(ex.tokens.slice(0, 2)).not.toEqual(ex.answer);
    }
  });

  it('each tile knows its Urdu word: by position, else from the known words', () => {
    const ex = listenTapFor(line, pool, rng(3), 'x') as Of<'listenTap'>;
    const urduOf = (t: string) => ex.tokenUrdu![ex.tokens.indexOf(t)];
    expect(urduOf('Nahi')).toBe('نہیں');
    expect(urduOf('shukriya')).toBe('شکریہ');
    expect(urduOf('haan')).toBe('ہاں');
    expect(urduOf('chai')).toBe('چائے');
    // the Urdu does not line up word for word: known words are still found, others stay silent
    const odd = listenTapFor({ roman: 'Nahi yaar', urdu: 'نہیں', en: 'No, mate' }, pool, rng(1), 'y') as Of<'listenTap'>;
    expect(odd.tokenUrdu![odd.tokens.indexOf('Nahi')]).toBe('نہیں');
    expect(odd.tokenUrdu![odd.tokens.indexOf('yaar')]).toBeNull();
  });

  it('is never built for a one-word line', () => {
    expect(listenTapFor({ roman: 'Suniye!', urdu: 'سنیے!', en: 'Excuse me!' }, pool, rng(1), 'z')).toBeNull();
  });
});

describe('what does this mean?', () => {
  it('builds the English from its words plus 2-4 others from known phrases', () => {
    const ex = tapMeaningFor({ id: 'v-bohat-shukriya', roman: 'bohat shukriya', urdu: 'بہت شکریہ', en: 'thank you very much' }, pool, rng(2), 'p4:mean:3') as Of<'tapMeaning'>;
    expect(ex.kind).toBe('tapMeaning');
    expect(ex.answers).toEqual([['thank', 'you', 'very', 'much']]);
    for (const a of ex.answers[0]) expect(ex.tokens).toContain(a);
    const extra = ex.tokens.length - 4;
    expect(extra).toBeGreaterThanOrEqual(2);
    expect(extra).toBeLessThanOrEqual(4);
    expect(ex.phraseIds).toEqual(['v-bohat-shukriya']);
  });

  it('only for plain English of two to six words', () => {
    const t = (en: string) => tapMeaningFor({ roman: 'x y', urdu: 'ا ب', en }, pool, rng(1), 'm');
    expect(t('no (politely)')).toBeNull();
    expect(t('okay / fine')).toBeNull();
    expect(t('water')).toBeNull();
    expect(t('one two three four five six seven')).toBeNull();
    expect(t("Yes, it's delicious!")).not.toBeNull();
  });

  it('checking ignores case and punctuation, never word order', () => {
    expect(tilesMatch(['no', 'Thank', 'you.'], ['No', 'thank', 'you'])).toBe(true);
    expect(tilesMatch(['thank', 'you', 'no'], ['No', 'thank', 'you'])).toBe(false);
    expect(tilesMatch(['No', 'thank'], ['No', 'thank', 'you'])).toBe(false);
  });

  it('plain English words and Urdu words of a line', () => {
    expect(plainEnglishWords('No, thank you.')).toEqual(['No', 'thank', 'you']);
    expect(plainEnglishWords("That's enough")).toEqual(["That's", 'enough']);
    expect(plainEnglishWords('lassi (yogurt drink)')).toBeNull();
    expect(urduTokens('جی، خدا حافظ!')).toEqual(['جی', 'خدا', 'حافظ']);
  });
});

describe('tap the pairs', () => {
  it('no pair ever sits on the same row, and the layout is stable for an exercise', () => {
    for (let n = 2; n <= 5; n++) {
      const pairs = Array.from({ length: n }, (_, i) => ({ id: i }));
      for (let s = 0; s < 40; s++) {
        const { left, right } = matchColumns(pairs, `w${s}:match:${n}`);
        expect([...left].sort((a, b) => a.id - b.id)).toEqual(pairs);
        expect([...right].sort((a, b) => a.id - b.id)).toEqual(pairs);
        left.forEach((p, i) => expect(right[i]).not.toBe(p));
        expect(matchColumns(pairs, `w${s}:match:${n}`)).toEqual({ left, right });
      }
    }
  });
});

describe('options that look or sound the same', () => {
  it('bas and bus clash (same Urdu spelling); different words do not', () => {
    expect(optionsClash(w('v-bas', 'bas', 'بس', 'enough', '✋'), w('v-bus', 'bus', 'بس', 'bus', '🚌'))).toBe(true);
    expect(optionsClash(nahi, haan)).toBe(false);
    expect(optionsClash(nahi, { ...haan, emoji: '❌' })).toBe(true);
  });

  it('finds the words a line practises, in order and next to each other', () => {
    expect(phrasesIn('Ji, Khuda hafiz!', [...pool, w('v-ji', 'ji', 'جی', 'yes'), w('v-kh', 'Khuda hafiz', 'خدا حافظ', 'goodbye')])).toEqual(['v-ji', 'v-kh']);
    expect(phrasesIn('Hafiz Khuda', [w('v-kh', 'Khuda hafiz', 'خدا حافظ', 'goodbye')])).toEqual([]);
  });
});

describe('word lookup (lexicon)', () => {
  it('knows every one-word phrase of the word lessons, spelling variants included', () => {
    const lex = lexiconFromPhrases(words);
    for (const p of words.filter((x) => romanWords1(x.roman) && urduTokens(x.urdu).length === 1)) {
      expect(lookupWord(lex, p.roman)?.urdu, p.id).toBe(urduTokens(p.urdu)[0]);
    }
    expect(lookupWord(lex, 'Shukria!')?.en).toBe('thank you');
    // chhe (six) and chai (tea) share a spelling key: the exact spelling decides
    expect(lookupWord(lex, 'chhe')?.urdu).toBe('چھ');
    expect(lookupWord(lex, 'chai')?.urdu).toBe('چائے');
  });

  it('a one-word loanword written as two Urdu words still speaks (TV = ٹی وی)', () => {
    const lex = lexiconFromPhrases([w('v-tv', 'TV', 'ٹی وی', 'TV'), w('v-wash', 'washroom', 'واش روم', 'washroom')]);
    expect(lookupWord(lex, 'TV')).toMatchObject({ urdu: 'ٹی وی', en: 'TV' });
    expect(lookupWord(lex, 'washroom')?.urdu).toBe('واش روم');
  });

  it('words inside a pair get their Urdu; the glossary fills in meanings', () => {
    const lex = lexiconFromPhrases([w('v-kh', 'Khuda hafiz', 'خدا حافظ', 'goodbye')]);
    expect(lookupWord(lex, 'hafiz')).toMatchObject({ urdu: 'حافظ', en: '' });
    addGlossary(lex, { حافظ: ['hafiz', 'keeper (in Khuda hafiz)'] });
    expect(lookupWord(lex, 'hafiz')?.en).toBe('keeper (in Khuda hafiz)');
  });

  it('the course lexicon has a meaning for the words of every exchange reply it can explain', () => {
    const lex = buildLexicon(course, glossary);
    expect(lex.exact.size).toBeGreaterThan(words.length / 2);
    expect(lookupWord(lex, 'nahi')?.en).toBeTruthy();
    expect(lookupWord(lex, 'mein')?.urdu).toBe('میں');
  });
});

function romanWords1(roman: string) {
  return roman.trim().split(/\s+/).length === 1;
}
