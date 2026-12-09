// What the teacher (Leni) says: how she opens a lesson, what she says before each step, how she
// reacts to a mistake, and how she closes. Her talk is plain, warm English; the only Urdu she
// speaks is the praise and encouragement below (contract K4).
import type { Exercise } from './exercises';
import type { Lesson } from '../types';

export const TEACHER = { name: 'Leni', avatar: '👩🏽‍🏫' };

/** What a lesson is, as far as Leni's wording goes. */
export type LessonKind = 'words' | 'build' | 'situation' | 'review';

export interface TeacherCtx {
  /** The learner's own name, or '' when they haven't given one (no sample names in Leni's talk). */
  name: string;
  /** Roman Urdu of the word or phrase this step is about. */
  word?: string;
  /** Its English meaning. */
  en?: string;
  /** The first new word of the lesson. */
  firstIntro: boolean;
  lessonKind: LessonKind;
  step: number;
  total: number;
  /** Right answers in a row so far. */
  streak: number;
  /** Changes per lesson attempt, so wording varies between lessons but not within one. */
  seed: number;
  /** This step is a second try at something missed. */
  retry: boolean;
  /** A word that was hard last time. */
  callbackWord?: string;
  /** A teaching note for the phrase (Leni says it as her tip). */
  note?: string;
}

/** Small stable string hash (FNV-1a). */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Picks a line by seed + key: stable while a lesson runs, different between lessons. */
export function pick<T>(lines: readonly T[], seed: number, key: string): T {
  return lines[hash(`${seed}|${key}`) % lines.length];
}

/** A word or phrase as it sits inside one of Leni's sentences: without its own closing . ! ? or dots. */
export function bare(s: string): string {
  return s.replace(/[\s.!?…]+$/u, '');
}

/** The slots that hold a word, a phrase or a meaning: they lose their closing punctuation. */
const BARE_SLOTS = new Set(['word', 'chosen', 'chosenEn', 'en']);

/**
 * Fills {name}/{word}/{en}/{n}/{partner}/{chosen}/{chosenEn}. With no name, ", {name}" simply
 * drops out. A phrase goes in without its own closing punctuation, so a line never reads
 * "kya hai?. Say it with me."
 */
export function fill(t: string, vars: Record<string, string | number | undefined>): string {
  let out = t;
  if (!vars.name) out = out.replace(/,? ?\{name\}/g, '');
  return out.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k] ?? '';
    return BARE_SLOTS.has(k) && typeof v === 'string' ? bare(v) : String(v);
  });
}

// ---------- Line bank ----------

export const LINES = {
  openWords: [
    "Okay {name}, {n} new words today. By the end you'll use them in a real little exchange.",
    "Here's the plan: you meet a word, hear it, then work the next one out yourself. After that we mix them up.",
    "These are words you'll hear in any Pakistani home, many times a day.",
  ],
  openFirst: "I'm Leni. No reading needed yet — just listen and copy me. Your first word is coming right now.",
  openBuild: 'Today you turn words you already know into full sentences. One pattern, lots of sentences.',
  openSituation: 'Today is a real conversation with {partner}. First listen, then we learn it line by line, then you have it yourself.',
  openReview: "Let's go over a few things you've already met. Say each one out loud.",
  openAway: "It's been a few days. No problem — we'll warm up with what you know.",
  openCallback: "Last time {word} was tricky. Let's start there.",
  introFirst: "Here's {word}. Listen once, then say it with me.",
  intro: [
    "Here's {word}. Listen once, then say it with me.",
    'Say {word} out loud, even quietly. Your mouth needs the practice, not just your eyes.',
    'You can use {word} today with anyone who speaks Urdu.',
  ],
  introNote: "Here's {word}. {note}",
  introReteach: "Let's look at {word} once more. Listen, then say it with me.",
  picture: 'Which one is "{en}"? Say it as you tap.',
  listen: ['Ears only now, no reading. What did you hear?', 'Just listen. What did you hear? Play it again if you like.'],
  matchWords: 'Now connect them up — say each Urdu word as you tap it.',
  match: "Let's connect everything you've learned so far.",
  known: 'You already know these — quick check before we build with them.',
  warm: 'Before anything new: do you still remember this one?',
  review: 'Review from an earlier lesson — do you remember this one?',
  orderTwo: 'Two words, in the right order.',
  orderVerbLast: 'Build it. In Urdu the am / is / are comes at the very end.',
  order: 'Build it, one word at a time.',
  complete: [
    "Someone's talking to you. What would you actually say back?",
    'This is how it happens in real life: short and quick. Pick your reply and say it.',
  ],
  say: 'How would you say this? Say it out loud now, before you look.',
  sayRecall: 'From memory: say it first, then listen to me and compare.',
  translate: "Type it the way it sounds. I'm not fussy about spelling.",
  repeat: 'Listen, then say it with me, at the same speed as me.',
  retry: ['Back to the tricky one. Take your time.', "Let's try that one again — you've just seen it."],
  mcqRoman: 'Which one is right? Say the answer out loud before you tap.',
  mcqMeaning: 'What does this mean? Read it out loud first.',
  fill: 'One word is missing. Which one fits?',
  flashcard: 'Try to say it before you flip the card.',
  spokenQA: "I'll ask you a question. Answer out loud, in Urdu.",
  readAloud: 'Read this out loud, line by line. Tap a line to practise it on its own.',
  tip: "Let me explain how this part of Urdu works — it'll make the next phrases much easier.",
  pattern: "Here's the key idea of this lesson. Once you get this pattern, you can make lots of sentences with the words you know.",
  dialogueListen: "Before we start, listen to this short conversation. Don't worry if you don't understand it yet — by the end of this lesson, you will.",
  dialogueSpeak: "You've learned every line now. Let's have this conversation for real — {partner} speaks, then it's your turn.",
  mistakeChosen: 'Not that one. {chosen} means "{chosenEn}". {word} is the one you want. Listen once more.',
  mistake: ['Good try. The right one is {word}. Say it with me.', "That's a very common mix-up. You'll see this one again in a minute."],
  mistakeNoWord: 'Not quite. Have a look at the right answer, then keep going.',
  mistakeRepeated: [
    'This one is being stubborn. Slow down: listen, then say it three times.',
    "That's fine. Tricky words take a few goes — I'll bring it back tomorrow too.",
  ],
  streak3: "Three in a row, {name}. You're not guessing any more.",
  streak5: "Five right. That's how you know it's sticking.",
  streak8: "You're quick now.",
  correct: ['Correct!', "That's it.", 'Yes — exactly right.', 'Right.'],
  correctRetry: ['Got it this time!', "There you go — that's the one."],
  closeAll: "That's the lesson. You can now say all of these.",
  closeHardest: "Today's trickiest was {word}. I'll start with it next time.",
  closeTry: 'Try one for real today: say {word} to someone who speaks Urdu.',
  closeFirstBuild: 'You made your first Urdu sentences today. Every new feeling word fits the same pattern.',
  /** After the learner's line in a conversation, once Leni has played it. */
  lineReaction: ['Good. Say it once more with me, at my speed.', "That's how it sounds. Keep going."],
  /** A new word met as a picture question: the other cards are words already known. */
  discover: [
    'A new word. You know the others, so which one must this be?',
    "Here's one you haven't met. Rule out the words you know.",
    'New word! Listen, then tap the picture that is left once you rule out the ones you know.',
  ],
  /** Hear and pick the picture. */
  hear: [
    'Ears only. Which picture did you hear?',
    'Just listen, then tap the picture. Play it again if you like.',
    'No reading this time. Tap the picture that matches what you hear.',
  ],
  /** "How do you say ...?" with Roman Urdu options that speak when tapped. */
  assist: [
    'How do you say it? Tap an answer to hear it before you choose.',
    'Pick the Urdu. Each answer speaks when you tap it.',
    'Which one says it? Listen to the answers, then check.',
  ],
  /** Tap what you hear. */
  tap: [
    'Listen, then tap the words in the order you hear them.',
    'Tap what you hear, word by word. Tap a word again to send it back.',
    'Build what you hear. Play it slowly if it goes too fast.',
  ],
  /** What does this mean? (English tiles) */
  mean: [
    'What does this mean? Build it in English.',
    'Read it, hear it, then tap the English words in order.',
    'Put the meaning together in English, one word at a time.',
  ],
  /** The harder step at a fast pace. */
  stretch: [
    "A harder one, because you're doing well. Build it in Urdu.",
    'Stretch time: put the Urdu together from the tiles.',
    'This one is a step up. Take your time with it.',
  ],
  /** Tap the pairs with words from earlier lessons (in every word lesson). */
  old: 'Old friends. Match them before we go on.',
  /** The first step of part 2 or later of a lesson. */
  partOpen: 'Part {n}. First a quick check of last time.',
  /** On the results screen after a part that is not the last. */
  partDone: 'Part {n} done. Part {next} picks up where we stopped.',
  /** A tip inside a word lesson. */
  tipWords: 'One quick thing before the next word.',
  /** The first step of today's review. */
  reviewOpen: "Today's review. Match the ones you know, then a few on their own.",
  /** The first step of a unit review. */
  unitReview: [
    "Unit review. Let's see what has stuck.",
    'Everything from this unit, mixed up. Quick answers, no pressure.',
    'A mixed review of this unit. Say each word quietly as you answer.',
  ],
} as const;

const has = (id: string, key: string) => id.includes(`:${key}:`) || id.endsWith(`:${key}`);
/** The part of a lesson a step belongs to (ids of part 2 and later carry ':p2:'). */
const PART_RE = /:p(\d+):/;
const partOfId = (id: string) => Number(PART_RE.exec(id)?.[1] ?? 1);
const VERB_LAST = new Set(['hoon', 'hai', 'hain']);

/** What Leni says before a step. */
export function teacherLine(ex: Exercise, ctx: TeacherCtx): string {
  const v = { name: ctx.name, word: ctx.word, en: ctx.en };
  const k = ex.id;
  const graded = ex.kind !== 'intro' && ex.kind !== 'tip' && ex.kind !== 'pattern' && ex.kind !== 'dialogue';
  if (ctx.retry && graded) return pick(LINES.retry, ctx.seed, k);
  // A unit review opens with one line about what it is; after that, each step says what to do.
  if (k.startsWith('ur:') && ctx.step <= 1 && !has(k, 'again')) return pick(LINES.unitReview, ctx.seed, k);
  switch (ex.kind) {
    case 'intro': {
      if (has(k, 'reteach')) return fill(LINES.introReteach, v);
      if (ctx.note) return fill(LINES.introNote, { ...v, note: ctx.note });
      if (ctx.firstIntro) return fill(LINES.introFirst, v);
      // "You can use … with anyone" only fits a whole utterance, never a root or a grammar word.
      const lines = ex.phrase.kind === 'phrase' ? LINES.intro : LINES.intro.slice(0, 2);
      return fill(pick(lines, ctx.seed, k), v);
    }
    case 'mcq':
      if (ex.isNew || has(k, 'discover')) return pick(LINES.discover, ctx.seed, k);
      if (has(k, 'picture')) return fill(LINES.picture, v);
      if (has(k, 'assist')) return pick(LINES.assist, ctx.seed, k);
      if (has(k, 'known')) return LINES.known;
      if (has(k, 'warm')) return LINES.warm;
      if (has(k, 'review')) return LINES.review;
      return ex.optionsAreRoman ? LINES.mcqRoman : LINES.mcqMeaning;
    case 'listen':
      if (has(k, 'prev')) return fill(LINES.partOpen, { n: partOfId(k) });
      if (has(k, 'known')) return LINES.known;
      if (has(k, 'warm')) return LINES.warm;
      if (has(k, 'review')) return LINES.review;
      if (has(k, 'hear') || ex.optionEmoji) return pick(LINES.hear, ctx.seed, k);
      return pick(LINES.listen, ctx.seed, k);
    case 'match':
      if (has(k, 'old')) return LINES.old;
      if (has(k, 'prev')) return fill(LINES.partOpen, { n: partOfId(k) });
      if (k.startsWith('review:pairs:0')) return LINES.reviewOpen;
      if (has(k, 'known')) return LINES.known;
      return ctx.lessonKind === 'words' ? LINES.matchWords : LINES.match;
    case 'order': {
      if (has(k, 'stretch')) return pick(LINES.stretch, ctx.seed, k);
      // Never mention the verb for a two-word tile build.
      if (ex.answer.length <= 2) return LINES.orderTwo;
      const last = (ex.answer[ex.answer.length - 1] ?? '').toLowerCase().replace(/[^a-z]/g, '');
      return VERB_LAST.has(last) ? LINES.orderVerbLast : LINES.order;
    }
    case 'complete':
      return pick(LINES.complete, ctx.seed, k);
    case 'say':
      if (has(k, 'warm')) return LINES.warm;
      if (has(k, 'final') || has(k, 'recall') || has(k, 'known-say')) return LINES.sayRecall;
      return LINES.say;
    case 'translate':
      return LINES.translate;
    case 'repeat':
      return LINES.repeat;
    case 'fill':
      return LINES.fill;
    case 'flashcard':
      return LINES.flashcard;
    case 'spokenQA':
      return LINES.spokenQA;
    case 'readAloud':
      return LINES.readAloud;
    case 'tip':
      return ctx.lessonKind === 'words' ? LINES.tipWords : LINES.tip;
    case 'pattern':
      return LINES.pattern;
    case 'dialogue':
      return ex.mode === 'listen' ? LINES.dialogueListen : fill(LINES.dialogueSpeak, { partner: ex.dialogue.partner.name });
    case 'listenTap':
      return pick(LINES.tap, ctx.seed, k);
    case 'tapMeaning':
      return pick(LINES.mean, ctx.seed, k);
  }
}

export interface OpeningCtx {
  name: string;
  seed: number;
  /** No lesson finished yet: the very first class. */
  firstLesson: boolean;
  /** Days since the last finished lesson. */
  daysAway: number;
  /** A word that was hard last time (Roman Urdu). */
  callbackWord?: string;
}

export function lessonKindOf(lesson: Pick<Lesson, 'kind'>): LessonKind {
  return lesson.kind === 'words' ? 'words' : lesson.kind === 'build' ? 'build' : 'situation';
}

/** Leni's one-sentence opening on the lesson's intro screen. */
export function lessonOpening(lesson: Lesson, ctx: OpeningCtx): string {
  if (ctx.firstLesson) return LINES.openFirst;
  // Infinity = no lesson finished yet (e.g. only the placement test): nothing to "warm up" from.
  if (Number.isFinite(ctx.daysAway) && ctx.daysAway >= 3) return LINES.openAway;
  if (ctx.callbackWord) return fill(LINES.openCallback, { word: ctx.callbackWord });
  switch (lessonKindOf(lesson)) {
    case 'words':
      return fill(pick(LINES.openWords, ctx.seed, lesson.id), { name: ctx.name, n: lesson.phrases.length });
    case 'build':
      return LINES.openBuild;
    default:
      return fill(LINES.openSituation, { partner: lesson.dialogue?.partner.name ?? 'someone new' });
  }
}

export interface ClosingSummary {
  /** Roman Urdu of the phrase missed most (none when nothing was missed). */
  hardest?: string;
  /** Roman Urdu of the lesson's words, to suggest one to try for real. */
  words: string[];
}

/** Leni's closing line on the results screen. */
export function lessonClosing(lesson: Lesson, summary: ClosingSummary, ctx: { name: string; seed: number; firstBuild?: boolean }): string {
  if (ctx.firstBuild && lesson.kind === 'build') return LINES.closeFirstBuild;
  if (summary.hardest) return `${LINES.closeAll} ${fill(LINES.closeHardest, { word: summary.hardest })}`;
  const word = summary.words.length ? pick(summary.words, ctx.seed, lesson.id) : undefined;
  return word ? `${LINES.closeAll} ${fill(LINES.closeTry, { word })}` : LINES.closeAll;
}

/** Leni's reaction to a wrong answer: what the chosen answer actually means, and the right one. */
export function mistakeLine(m: { word?: string; en?: string; chosen?: { roman?: string; en?: string }; repeated: boolean; seed: number }): string {
  if (!m.word) return LINES.mistakeNoWord;
  const key = `${m.word}|${m.chosen?.roman ?? ''}`;
  if (m.repeated) return pick(LINES.mistakeRepeated, m.seed, key);
  const c = m.chosen;
  if (c?.roman && c.en && c.roman.toLowerCase() !== m.word.toLowerCase())
    return fill(LINES.mistakeChosen, { word: m.word, chosen: c.roman, chosenEn: c.en });
  return fill(pick(LINES.mistake, m.seed, key), { word: m.word });
}

/** Leni's line on the results screen after a part of a lesson that is not its last. */
export function partDoneLine(part: number): string {
  return fill(LINES.partDone, { n: part, next: part + 1 });
}

/** Spoken-praise moments: a streak of 3, 5, 8, then every 5th. */
export function isStreakMilestone(n: number): boolean {
  return n === 3 || n === 5 || (n >= 8 && (n - 8) % 5 === 0);
}

/** Leni's line for a streak ('' when the streak is not a milestone). */
export function streakLine(n: number, name: string, seed: number): string {
  void seed;
  if (!isStreakMilestone(n)) return '';
  if (n === 3) return fill(LINES.streak3, { name });
  if (n === 5) return LINES.streak5;
  return LINES.streak8;
}

/** Varied text for a right answer. */
export function correctLine(seed: number, retry: boolean): string {
  return retry ? pick(LINES.correctRetry, seed, 'retry') : pick(LINES.correct, seed, 'ok');
}

// Urdu text must match the praise lines in scripts/gen_audio.py so Leni can say them out loud.
// These seven are the only Urdu strings in this file (contract K4).
const PRAISE = [
  { roman: 'Shabash!', urdu: 'شاباش!', en: 'Well done!' },
  { roman: 'Bohat acha!', urdu: 'بہت اچھا!', en: 'Very good!' },
  { roman: 'Zabardast!', urdu: 'زبردست!', en: 'Awesome!' },
  { roman: 'Kamaal!', urdu: 'کمال!', en: 'Amazing!' },
  { roman: 'Bilkul theek!', urdu: 'بالکل ٹھیک!', en: 'Exactly right!' },
];
export const ENCOURAGE = { roman: 'Koi baat nahi, dobara koshish karein!', urdu: 'کوئی بات نہیں، دوبارہ کوشش کریں!', en: 'No problem — try again!' };
export const FINALE = { roman: 'Shabash! Aap ne kamaal kar diya!', urdu: 'شاباش! آپ نے کمال کر دیا!', en: 'Well done! You were amazing!' };

export function praise(seed: number) {
  return PRAISE[Math.abs(seed) % PRAISE.length];
}
