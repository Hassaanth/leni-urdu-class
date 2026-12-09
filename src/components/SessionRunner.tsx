// Runs any list of exercises like a class with one teacher: Leni says what each step is for,
// reacts to a mistake by saying what the chosen answer means and the right one out loud, shows
// the word again and brings the question back a few steps later in another form. Every answer
// gets a feedback sheet that slides up from the bottom with a short sound; the progress bar only
// ever moves forward. Records progress, can be resumed after the app is closed, and reports a
// summary (with time on task and a per-question scorecard) at the end.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import '../teaching.css';
import { useName, usePracticeTimer, useStopAudioOnUnmount } from '../hooks';
import { correctLine, isStreakMilestone, mistakeLine, praise, streakLine, TEACHER, teacherLine, type LessonKind } from '../lib/teacher';
import { dateKey } from '../lib/dates';
import { exerciseAudio, exerciseTarget, isGraded, isStretch, reteach, skillOf, SPEAKING, type Exercise, type Gender } from '../lib/exercises';
import type { Skill } from '../lib/progress';
import { introducePhrases, recordAnswer, recordSlip, XP } from '../lib/progress';
import { recordTestAnswer, recordTestSlip } from '../lib/testing';
import {
  barValue,
  clearSession,
  clearsStep,
  emptyStats,
  packStats,
  resumeCounts,
  saveSession,
  stepSeconds,
  unpackStats,
  type SavedSession,
} from '../lib/resume';
import { audio, type Playable } from '../services/audio';
import { sfx } from '../services/sfx';
import { store, useSettings } from '../state/store';
import { canPlaySound, ConfirmDialog, PhraseText, PlayButtons, ProgressBar } from './common';
import { ExerciseView, type ExApi, type Feedback } from './exercises';
import { IconCheck, IconX } from './Icons';
import type { AttemptResult } from './SpeakPanel';

export interface SessionSummary {
  graded: number;
  firstTryCorrect: number;
  accuracy: number;
  speakingAttempts: number;
  missedPhraseIds: string[];
  practicedPhraseIds: string[];
  /** First-try results per skill (listening, reading, writing, speaking). */
  skills: Partial<Record<Skill, { right: number; total: number }>>;
  /** The phrase missed most often (the lesson's trickiest), if anything was missed. */
  hardestPhraseId?: string;
  /** Time on task in seconds: the time each step was on screen, at most a minute a step. */
  seconds: number;
  /** The longest run of right answers. */
  bestCombo: number;
  /** One entry per graded exercise as first asked (re-asks are not listed), in the order asked. */
  items: { id: string; kind: Exercise['kind']; roman: string; en: string; firstTry: boolean; play?: Playable }[];
}

export type SummaryItem = SessionSummary['items'][number];

/** One step in the queue. Plain data, so a session can be saved and resumed. */
export interface QueueItem {
  ex: Exercise;
  key: string;
  /** A second try at something missed (doesn't count as first-try). */
  retry: boolean;
  /** How many times this question has already been re-asked. */
  again?: number;
}

interface Props {
  title: string;
  exercises: Exercise[];
  /** Review sessions grade with review XP and don't re-queue flashcards. */
  review?: boolean;
  /** Test mode: no teacher hints and no second chances — the score is what you know right now. */
  test?: boolean;
  /** The lesson's character: their voice speaks listening checks, dialogue and context lines. */
  host?: string;
  /** Shapes Leni's wording. */
  lessonKind?: LessonKind;
  /** Wording varies between lessons, not within one. */
  seed?: number;
  /** Save the session under this key (e.g. "lesson:w1") so it can be resumed after a restart. */
  resumeKey?: string;
  /** A saved session to carry on from (replaces `exercises`). */
  resume?: SavedSession<QueueItem> | null;
  onFinish: (s: SessionSummary) => void;
  onExit: () => void;
}

/** A missed question comes back this many steps later (the re-teach card is the first of them). */
const REASK_GAP = 3;
/** A missed question comes back at most this many times. */
const MAX_REASKS = 2;

interface Result {
  correct: boolean;
  fb: Feedback;
  combo: number;
  /** Praise Leni said out loud (streaks, or a retried item finally right). */
  spoken: { roman: string; en: string } | null;
  /** The question will come back. */
  queued: boolean;
  /** XP this answer earned (shown as a small pop in the sheet). */
  xp: number;
}

/** A scorecard entry for an exercise: what it asked about, and a clip to hear it again. */
function itemFor(ex: Exercise, firstTry: boolean, o: { gender: Gender; name: string; host?: string }): SummaryItem {
  let t: { roman: string; en: string } | null = null;
  try {
    t = exerciseTarget(ex, o.gender, o.name);
  } catch {
    t = null;
  }
  if (!t) {
    if (ex.kind === 'match') t = { roman: ex.pairs.map((p) => p.roman).join(' · '), en: ex.pairs.map((p) => p.en).join(' · ') };
    else if ('roman' in ex && 'en' in ex && typeof ex.roman === 'string' && typeof ex.en === 'string') t = { roman: ex.roman, en: ex.en };
  }
  let play: Playable | undefined;
  try {
    const sounds = exerciseAudio(ex, o);
    play = sounds.find((p) => p.voice === 'leni') ?? sounds[0];
  } catch {
    play = undefined;
  }
  return { id: ex.id, kind: ex.kind, roman: t?.roman ?? '', en: t?.en ?? '', firstTry, ...(play ? { play } : {}) };
}

/** The plain text of a small React node (the feedback sheet's answer line). */
function nodeText(n: ReactNode): string {
  if (n === null || n === undefined || typeof n === 'boolean') return '';
  if (typeof n === 'string' || typeof n === 'number') return String(n);
  if (Array.isArray(n)) return n.map(nodeText).join('');
  if (typeof n === 'object' && 'props' in n) return nodeText((n as { props: { children?: ReactNode } }).props.children);
  return '';
}

/** Same words, ignoring case, spacing and punctuation. */
const sameText = (a: string, b: string) => {
  const k = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}{}]+/gu, ' ').trim();
  return k(a) === k(b);
};

/** "Compare with: X" says nothing new when X is already the "Answer:" line. */
function hintFor(fb: Feedback): string | undefined {
  if (!fb.hint || !fb.correctAnswer) return fb.hint;
  const m = /^Compare with: (.*)$/.exec(fb.hint);
  return m && sameText(m[1], nodeText(fb.correctAnswer)) ? undefined : fb.hint;
}

const scored = (q: QueueItem) => !q.retry && !q.ex.id.endsWith(':reteach') && (isGraded(q.ex) || q.ex.kind === 'flashcard');

/**
 * The scorecard of a resumed session, worked out from its queue: an exercise was right first time
 * unless a re-ask of it was queued (or, for a flashcard, its phrase was missed).
 */
function itemsFromQueue(queue: QueueItem[], upto: number, misses: Record<string, number>, o: { gender: Gender; name: string; host?: string }) {
  const out = new Map<string, SummaryItem>();
  for (const q of queue.slice(0, upto)) {
    if (!scored(q)) continue;
    const reasked = queue.some((x) => x.key === `${q.key}~r0`);
    const flashMiss = q.ex.kind === 'flashcard' && q.ex.phraseIds.some((id) => (misses[id] ?? 0) > 0);
    out.set(q.key, itemFor(q.ex, !reasked && !flashMiss, o));
  }
  return out;
}

export function SessionRunner({ title, exercises, review, test, host, lessonKind = 'situation', seed: seedProp, resumeKey, resume, onFinish, onExit }: Props) {
  const settings = useSettings();
  const name = useName();
  const learnerName = settings.learnerName.trim();
  const gender = settings.learnerGender;
  const [seed] = useState(() => seedProp ?? Date.now());
  const [combo, setCombo] = useState(() => resume?.combo ?? 0);
  const bestCombo = useRef(resume?.combo ?? 0);
  usePracticeTimer(true);
  useStopAudioOnUnmount();
  const [queue, setQueue] = useState<QueueItem[]>(() => resume?.queue ?? exercises.map((ex, i) => ({ ex, key: `${ex.id}#${i}`, retry: false })));
  const [pos, setPos] = useState(() => resume?.pos ?? 0);
  // The progress bar: the starting queue is the goal; re-teach cards and re-asks never add to it.
  const [goal] = useState(() => (resume ? resumeCounts(resume).goal : exercises.length));
  const [cleared, setCleared] = useState(() => (resume ? resumeCounts(resume).cleared : 0));
  const barFloor = useRef(0);
  // Time on task: each step's time on screen, at most a minute a step.
  const seconds = useRef(resume ? resumeCounts(resume).seconds : 0);
  const stepStart = useRef(Date.now());
  const [result, setResult] = useState<null | Result>(null);
  const [check, setCheckFn] = useState<null | (() => void)>(null);
  const [attempted, setAttempted] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const stats = useRef(resume ? unpackStats(resume.stats) : emptyStats());
  const items = useRef<Map<string, SummaryItem> | null>(null);
  if (!items.current) items.current = resume ? itemsFromQueue(resume.queue, resume.pos, resume.stats?.misses ?? {}, { gender, name, host }) : new Map();
  /** Phrases already counted as a slip in each tap-the-pairs step (one review miss per phrase). */
  const slipped = useRef<Record<string, Set<string>>>({});
  const bodyRef = useRef<HTMLDivElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const saveable = !!resumeKey && !test;

  const item = queue[pos];
  const ex = item?.ex;
  const speaking = ex ? SPEAKING.includes(ex.kind) : false;

  // Fetch the whole lesson's audio up front, so each clip plays the moment it's needed.
  useEffect(() => {
    try {
      audio.warm(queue.flatMap((q) => exerciseAudio(q.ex, { gender, name, host })));
    } catch {
      /* warming is only an optimisation */
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A new step: start its clock, add newly met words to review, and warm the next steps' audio
  // (re-teach cards and re-asks join the queue as the lesson goes).
  useEffect(() => {
    stepStart.current = Date.now();
    if (ex?.kind === 'intro') store.update((s) => introducePhrases(s, [ex.phrase.id], dateKey()));
    else if (ex?.kind === 'mcq' && ex.isNew) {
      const ids = ex.phrase ? [ex.phrase.id] : ex.phraseIds;
      store.update((s) => introducePhrases(s, ids, dateKey()));
    }
    bodyRef.current?.scrollTo({ top: 0 });
    bodyRef.current?.focus({ preventScroll: true });
    try {
      audio.warm(queue.slice(pos + 1, pos + 4).flatMap((q) => exerciseAudio(q.ex, { gender, name, host })));
    } catch {
      /* only an optimisation */
    }
  }, [item?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const liveSeconds = () => Math.round(seconds.current + stepSeconds(Date.now() - stepStart.current));

  // Keep the learner's place: saved on every step, and when the app is hidden or closed.
  const pending = useRef<Omit<SavedSession<QueueItem>, 'savedAt' | 'seconds'> | null>(null);
  const persist = () => {
    if (pending.current) saveSession({ ...pending.current, seconds: liveSeconds() });
  };
  const persistRef = useRef(persist);
  persistRef.current = persist;
  useEffect(() => {
    if (!saveable) return;
    // Once the current step is answered, the place to come back to is the next one.
    const p = result ? pos + 1 : pos;
    // Nothing done yet (step 1) or nothing left: there is no place to come back to.
    if (p === 0 || p >= queue.length) {
      pending.current = null;
      return;
    }
    const passed = result && item ? clearsStep(item.ex.id, result) : false;
    pending.current = { key: resumeKey!, queue, pos: p, stats: packStats(stats.current), combo, goal, cleared: cleared + (passed ? 1 : 0) };
    persistRef.current();
  }, [queue, pos, result, combo, cleared, saveable, resumeKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!saveable) return;
    const flush = () => persistRef.current();
    const onVis = () => document.visibilityState === 'hidden' && flush();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flush);
    };
  }, [saveable]);

  const answer = useCallback(
    (correct: boolean, fb: Feedback = {}, opts: { requeue?: boolean } = {}) => {
      if (!item || result) return;
      const phraseIds = 'phraseIds' in item.ex ? item.ex.phraseIds : [];
      const firstTry = !item.retry;
      const st = stats.current;
      if (firstTry) {
        st.graded++;
        if (correct) st.firstTry++;
        const sk = skillOf(item.ex);
        if (sk) {
          const t = st.skills[sk] ?? { right: 0, total: 0 };
          st.skills[sk] = { right: t.right + (correct ? 1 : 0), total: t.total + 1 };
        }
        if (scored(item)) items.current!.set(item.key, itemFor(item.ex, correct, { gender, name, host }));
      }
      if (!correct) {
        phraseIds.forEach((id) => {
          st.missed.add(id);
          st.misses[id] = (st.misses[id] ?? 0) + 1;
        });
      }
      phraseIds.forEach((id) => st.practiced.add(id));
      // A test never teaches or schedules: it grades only cards that already exist and leaves the
      // skill stats alone, so an untaught word never turns up in reviews because of a test.
      store.update((s) =>
        test
          ? recordTestAnswer(s, { phraseIds, correct, firstTry, review }, dateKey())
          : recordAnswer(s, { phraseIds, correct, firstTry, review, skill: skillOf(item.ex) }, dateKey()),
      );

      // A mistake is a teaching moment: the word again now, the question again soon, in another form.
      let queued = false;
      const again = item.again ?? 0;
      if (!correct && !test && (opts.requeue ?? true) && isGraded(item.ex)) {
        const parts = reteach(item.ex);
        const card = parts.length > 1 ? parts[0] : null;
        const reask = parts[parts.length - 1];
        queued = again < MAX_REASKS;
        setQueue((q) => {
          const next = [...q];
          if (card) next.splice(pos + 1, 0, { ex: card, key: `${item.key}~t${again}`, retry: false });
          if (again < MAX_REASKS) {
            const where = again === 0 ? Math.min(pos + REASK_GAP, next.length) : next.length;
            next.splice(where, 0, { ex: reask, key: `${item.key}~r${again}`, retry: true, again: again + 1 });
          }
          return next;
        });
      }

      const graded = isGraded(item.ex) || item.ex.kind === 'flashcard';
      const nextCombo = graded ? (correct ? combo + 1 : 0) : combo;
      if (graded) {
        setCombo(nextCombo);
        bestCombo.current = Math.max(bestCombo.current, nextCombo);
      }
      const milestone = correct && graded && !test && isStreakMilestone(nextCombo);
      const loud = canPlaySound();
      if (loud) {
        if (milestone) sfx.streak();
        else if (correct) sfx.correct();
        else sfx.wrong();
      }
      // Wrong: Leni says the right answer at once (inside the tap, so it plays on iPhone too).
      if (!correct && fb.say && !test && loud) void audio.play({ ...fb.say, voice: 'leni' });
      // Praise out loud only at streaks or when a retried item is finally right — never over a model answer.
      let spoken: Result['spoken'] = null;
      if (correct && graded && !test && (milestone || item.retry) && !audio.speaking && loud) {
        const p = praise(seed + pos);
        spoken = { roman: p.roman, en: p.en };
        void audio.play({ urdu: p.urdu, voice: 'leni' });
      }
      const xp = correct && graded ? (review ? XP.review : firstTry ? XP.correctFirstTry : XP.correctRetry) : 0;
      setResult({ correct, fb, combo: nextCombo, spoken, queued, xp });
      setCheckFn(null);
      requestAnimationFrame(() => continueRef.current?.focus({ preventScroll: true }));
    },
    [item, result, review, test, combo, pos, seed, gender, name, host],
  );

  // Tap the pairs: a wrong pair is remembered for review and for the summary, but never fails the
  // exercise, breaks the run of right answers or brings the exercise back.
  const slip = useCallback(
    (phraseIds: string[]) => {
      if (!item || result || !phraseIds.length) return;
      const st = stats.current;
      const seen = (slipped.current[item.key] ??= new Set());
      const fresh = [...new Set(phraseIds)].filter((id) => !seen.has(id));
      phraseIds.forEach((id) => {
        st.missed.add(id);
        st.misses[id] = (st.misses[id] ?? 0) + 1;
        st.practiced.add(id);
      });
      fresh.forEach((id) => seen.add(id));
      if (fresh.length) store.update((s) => (test ? recordTestSlip : recordSlip)(s, fresh, dateKey()));
      if (canPlaySound()) sfx.wrong();
    },
    [item, result, test],
  );

  const showNote = !test && ex?.kind === 'intro' && !!ex.phrase.note && !ex.id.includes(':reteach');
  const api: ExApi = useMemo(
    () => ({
      locked: !!result,
      answer,
      setCheck: (fn) => setCheckFn(() => fn),
      host,
      noteInBubble: showNote,
      noteAttempt: (r: AttemptResult) => {
        if (r.outcome !== 'error') {
          setAttempted(true);
          stats.current.speaking++;
        }
      },
      finished: () => setAttempted(true),
      slip,
      test: !!test,
    }),
    [answer, slip, result, host, showNote, test],
  );

  const next = () => {
    audio.stop();
    seconds.current += stepSeconds(Date.now() - stepStart.current);
    stepStart.current = Date.now();
    const passed = item ? clearsStep(item.ex.id, result) : false;
    setResult(null);
    setCheckFn(null);
    setAttempted(false);
    if (pos + 1 >= queue.length) {
      const s = stats.current;
      const hardest = Object.entries(s.misses).sort((a, b) => b[1] - a[1])[0]?.[0];
      if (resumeKey) clearSession(resumeKey);
      onFinish({
        graded: s.graded,
        firstTryCorrect: s.firstTry,
        accuracy: s.graded ? s.firstTry / s.graded : 1,
        speakingAttempts: s.speaking,
        missedPhraseIds: [...s.missed],
        practicedPhraseIds: [...s.practiced],
        skills: { ...s.skills },
        hardestPhraseId: hardest,
        seconds: Math.round(seconds.current),
        bestCombo: bestCombo.current,
        items: [...items.current!.values()],
      });
    } else {
      if (passed) setCleared((c) => c + 1);
      setPos(pos + 1);
    }
  };

  // Enter presses Check or Continue on a keyboard. A focused control keeps its own Enter (a play
  // button plays, a tile is placed, a text field checks itself), except a chosen answer option,
  // where Enter checks the answer.
  const primary = useRef<(() => void) | null>(null);
  const exitOpen = useRef(false);
  exitOpen.current = confirmExit;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.isComposing || e.repeat || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (exitOpen.current) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('.modal')) return;
      const control = t?.closest('button, a[href], textarea, input, select, [contenteditable="true"]');
      if (control && !(control.matches('button.option') && control.closest('.session-body'))) return;
      const run = primary.current;
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!ex) {
    primary.current = null;
    return null;
  }
  const graded = isGraded(ex) || ex.kind === 'flashcard';
  const done = pos + (result ? 1 : 0);
  const target = exerciseTarget(ex, gender, name);
  // The last step answered and nothing more to come: the bar is full.
  const ended = !!result && pos + 1 >= queue.length;
  const bar = barValue(cleared, goal, { ended, floor: barFloor.current });
  barFloor.current = bar;

  let footer: ReactNode;
  let enter: (() => void) | null = null;
  if (result) {
    enter = next;
    const said = result.correct ? streakLine(result.combo, learnerName, seed) : '';
    const fb = result.fb;
    footer = (
      <div className={`sx-sheet-in ${result.correct ? 'correct' : 'wrong'}`} key={item.key}>
        <div className="sx-sheet-head">
          <span className="sx-sheet-icon" aria-hidden>
            {result.correct ? <IconCheck width={22} height={22} /> : <IconX width={22} height={22} />}
          </span>
          <span className="feedback-title">{result.correct ? correctLine(seed + pos, item.retry) : 'Not quite'}</span>
          {result.correct && result.xp > 0 && <span className="sx-xp">+{result.xp} XP</span>}
        </div>
        {result.correct ? (
          <>
            {fb.reveal && (
              <div className="sx-reveal">
                {fb.reveal.emoji && (
                  <span className="sx-reveal-pic" aria-hidden>
                    {fb.reveal.emoji}
                  </span>
                )}
                <div className="sx-reveal-main">
                  <PhraseText roman={fb.reveal.roman} urdu={fb.reveal.urdu} en={fb.reveal.en} show={{ roman: true, en: true }} />
                  <PlayButtons item={{ urdu: fb.reveal.urdu, roman: fb.reveal.roman, audio: fb.reveal.audio, voice: 'leni' }} />
                </div>
              </div>
            )}
            {fb.meaning && (
              <p className="sx-meaning">
                <span className="muted">Meaning:</span> <span lang="en">{fb.meaning}</span>
              </p>
            )}
            {(said || result.spoken) && (
              <div className="leni-says">
                <span className="t-avatar" aria-hidden>
                  {TEACHER.avatar}
                </span>
                <p className="small">
                  <span className="sr-only">{TEACHER.name} says: </span>
                  {said}
                  {result.spoken && (
                    <>
                      {said ? ' ' : ''}
                      <strong lang="ur-Latn">{result.spoken.roman}</strong> <span className="muted">— {result.spoken.en}</span>
                    </>
                  )}
                </p>
              </div>
            )}
            {fb.hint && <div className="small">{fb.hint}</div>}
            {fb.explain && <div className="small sx-explain">{fb.explain}</div>}
          </>
        ) : (
          <>
            {fb.correctAnswer && (
              <div className="sx-answer">
                <span className="small muted">Answer: </span>
                <strong>{fb.correctAnswer}</strong>
              </div>
            )}
            <div className="leni-says">
              <span className="t-avatar" aria-hidden>
                {TEACHER.avatar}
              </span>
              <p className="small">
                <span className="sr-only">{TEACHER.name} says: </span>
                {mistakeLine({ word: target?.roman, en: target?.en, chosen: fb.chosen, repeated: (item.again ?? 0) >= 1, seed: seed + pos })}
              </p>
            </div>
            {hintFor(fb) && <div className="small">{hintFor(fb)}</div>}
            {fb.explain && <div className="small sx-explain">{fb.explain}</div>}
            {result.queued && <div className="small muted">I'll bring it back in a moment.</div>}
          </>
        )}
        <button ref={continueRef} className={`btn block ${result.correct ? 'primary' : 'danger'}`} onClick={next}>
          Continue
        </button>
      </div>
    );
  } else if (graded && ex.kind !== 'flashcard' && ex.kind !== 'match' && ex.kind !== 'say') {
    // Choice, listening and tile steps (order, tap what you hear, what does this mean) check here.
    if (check) enter = check;
    footer = (
      <button className="btn primary block" disabled={!check} onClick={() => check?.()}>
        Check
      </button>
    );
  } else if (ex.kind === 'match' || ex.kind === 'flashcard' || ex.kind === 'say') {
    footer = (
      <p className="small muted center" style={{ margin: 0 }}>
        {ex.kind === 'match' ? 'Match every pair to continue.' : ex.kind === 'say' ? 'Say it out loud first, then check.' : 'Flip the card, then rate yourself.'}
      </p>
    );
  } else if (ex.kind === 'readAloud' && ex.passage.question) {
    footer = (
      <button className="btn block" onClick={next}>
        Skip for now
      </button>
    );
  } else if (ex.kind === 'dialogue' && ex.mode === 'speak') {
    if (attempted) enter = next;
    footer = (
      <button className={`btn block ${attempted ? 'primary' : ''}`} onClick={next}>
        {attempted ? 'Continue' : 'Skip the rest of the conversation'}
      </button>
    );
  } else {
    const cont = !speaking || attempted;
    if (cont) enter = next;
    footer = (
      <button className={`btn block ${cont ? 'primary' : ''}`} onClick={next}>
        {cont ? 'Continue' : 'Skip speaking for now'}
      </button>
    );
  }
  primary.current = enter;

  const firstIntro = ex.kind === 'intro' && !queue.slice(0, pos).some((q) => q.ex.kind === 'intro');
  const bubble = teacherLine(ex, {
    name: learnerName,
    word: target?.roman,
    en: target?.en,
    firstIntro,
    lessonKind,
    step: pos + 1,
    total: queue.length,
    streak: combo,
    seed,
    retry: item.retry,
    note: showNote && ex.kind === 'intro' ? ex.phrase.note : undefined,
  });

  // Leaving: say the place is saved only when there is a place to come back to.
  const place = result ? pos + 1 : pos;
  const placeSaved = saveable && place > 0 && place < queue.length;
  const noun = test ? 'test' : resumeKey ? 'lesson' : 'practice';
  const exitBody = placeSaved
    ? 'Your place is saved. You can carry on from here later.'
    : done === 0
      ? `You haven't started yet. You can start this ${noun} again any time.`
      : "Answers so far are saved, but you'll need to restart the session to finish it.";

  return (
    <div className={`session ${settings.motion === 'reduce' ? 'reduce-motion' : ''}`} role="region" aria-label={title}>
      <div className="session-top">
        <button className="icon-btn" aria-label="Exit" onClick={() => setConfirmExit(true)}>
          <IconX />
        </button>
        <ProgressBar value={bar} label={`${title} progress`} className={`sx-bar${combo >= 5 && !test ? ' hot' : ''}`} />
        {combo >= 3 && !test && (
          <span className={`sx-streak${combo >= 5 ? ' hot' : ''}`} key={combo}>
            {combo} in a row
          </span>
        )}
        {test && (
          <span className="small muted session-count" aria-hidden>
            {done}/{queue.length}
          </span>
        )}
      </div>
      <div className="session-body" ref={bodyRef} tabIndex={-1} key={item.key}>
        {test && !result && (
          <div className="ex-kicker test-head" style={{ color: 'var(--accent)' }}>
            Test · question {pos + 1} of {queue.length}
          </div>
        )}
        {!test && item.retry && <div className="sx-pill missed">One you missed</div>}
        {!test && isStretch(ex) && <div className="sx-pill stretch">Harder one</div>}
        {!result && !test && (
          <div className="teacher">
            <span className="t-avatar" aria-hidden>
              {TEACHER.avatar}
            </span>
            <div className="t-bubble">
              <span className="sr-only">{TEACHER.name} says: </span>
              {bubble}
            </div>
          </div>
        )}
        <ExerciseView ex={ex} api={api} />
      </div>
      <div className={`session-foot ${result ? `sx-sheet ${result.correct ? 'correct' : 'wrong'}` : ''}`} aria-live="polite">
        <div className="session-foot-inner">{footer}</div>
      </div>
      {confirmExit && (
        <ConfirmDialog
          title={`Leave this ${noun}?`}
          body={exitBody}
          confirm="Leave"
          onConfirm={() => {
            if (placeSaved) persistRef.current();
            onExit();
          }}
          onCancel={() => setConfirmExit(false)}
        />
      )}
    </div>
  );
}
