// Runs any list of exercises like a class with one teacher: Leni says what each step is for,
// reacts to a mistake by saying what the chosen answer means and the right one out loud, shows
// the word again and brings the question back a few steps later in another form. Records
// progress, can be resumed after the app is closed, and reports a summary at the end.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import '../teaching.css';
import { useName, usePracticeTimer, useStopAudioOnUnmount } from '../hooks';
import { correctLine, isStreakMilestone, mistakeLine, praise, streakLine, TEACHER, teacherLine, type LessonKind } from '../lib/teacher';
import { dateKey } from '../lib/dates';
import { exerciseAudio, exerciseTarget, isGraded, reteach, skillOf, SPEAKING, type Exercise } from '../lib/exercises';
import type { Skill } from '../lib/progress';
import { introducePhrases, recordAnswer } from '../lib/progress';
import { clearSession, emptyStats, packStats, saveSession, unpackStats, type SavedSession } from '../lib/resume';
import { audio } from '../services/audio';
import { store, useSettings } from '../state/store';
import { ConfirmDialog, ProgressBar } from './common';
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
}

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

/** One shared AudioContext for the answer chime (iOS allows only a few, and each one costs). */
let toneCtx: AudioContext | null = null;
function tone(ok: boolean) {
  // Tiny confirmation sound via WebAudio; silently skipped if unavailable.
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    toneCtx ??= new AC();
    const ctx = toneCtx;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = ok ? 660 : 220;
    o.type = 'sine';
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + (ok ? 0.25 : 0.3));
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.32);
  } catch {
    /* ignore */
  }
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
}

export function SessionRunner({ title, exercises, review, test, host, lessonKind = 'situation', seed: seedProp, resumeKey, resume, onFinish, onExit }: Props) {
  const settings = useSettings();
  const name = useName();
  const learnerName = settings.learnerName.trim();
  const [seed] = useState(() => seedProp ?? Date.now());
  const [combo, setCombo] = useState(() => resume?.combo ?? 0);
  const [xpPop, setXpPop] = useState(0);
  usePracticeTimer(true);
  useStopAudioOnUnmount();
  const [queue, setQueue] = useState<QueueItem[]>(() => resume?.queue ?? exercises.map((ex, i) => ({ ex, key: `${ex.id}#${i}`, retry: false })));
  const [pos, setPos] = useState(() => resume?.pos ?? 0);
  const [result, setResult] = useState<null | Result>(null);
  const [check, setCheckFn] = useState<null | (() => void)>(null);
  const [attempted, setAttempted] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const stats = useRef(resume ? unpackStats(resume.stats) : emptyStats());
  const bodyRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const saveable = !!resumeKey && !test;

  const item = queue[pos];
  const ex = item?.ex;
  const speaking = ex ? SPEAKING.includes(ex.kind) : false;
  const gender = settings.learnerGender;

  // Fetch the whole lesson's audio up front, so each clip plays the moment it's needed.
  useEffect(() => {
    try {
      audio.warm(queue.flatMap((q) => exerciseAudio(q.ex, { gender, name, host })));
    } catch {
      /* warming is only an optimisation */
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Introduce phrases into the review system when they're first presented.
  useEffect(() => {
    if (ex?.kind === 'intro') store.update((s) => introducePhrases(s, [ex.phrase.id], dateKey()));
    bodyRef.current?.scrollTo({ top: 0 });
    bodyRef.current?.focus({ preventScroll: true });
  }, [ex]);

  // Keep the learner's place: saved on every step, and when the app is hidden or closed.
  const pending = useRef<Omit<SavedSession<QueueItem>, 'savedAt'> | null>(null);
  useEffect(() => {
    if (!saveable) return;
    // Once the current step is answered, the place to come back to is the next one.
    const p = result ? pos + 1 : pos;
    // Nothing done yet (step 1) or nothing left: there is no place to come back to.
    if (p === 0 || p >= queue.length) {
      pending.current = null;
      return;
    }
    pending.current = { key: resumeKey!, queue, pos: p, stats: packStats(stats.current), combo };
    saveSession(pending.current);
  }, [queue, pos, result, combo, saveable, resumeKey]);
  useEffect(() => {
    if (!saveable) return;
    const flush = () => pending.current && saveSession(pending.current);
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
      }
      if (!correct) {
        phraseIds.forEach((id) => {
          st.missed.add(id);
          st.misses[id] = (st.misses[id] ?? 0) + 1;
        });
      }
      phraseIds.forEach((id) => st.practiced.add(id));
      store.update((s) => recordAnswer(s, { phraseIds, correct, firstTry, review, skill: skillOf(item.ex) }, dateKey()));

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

      if (settings.soundEffects) tone(correct);
      const graded = isGraded(item.ex) || item.ex.kind === 'flashcard';
      const nextCombo = graded ? (correct ? combo + 1 : 0) : combo;
      if (graded) {
        setCombo(nextCombo);
        if (correct) setXpPop((n) => n + 1);
      }
      // Wrong: Leni says the right answer at once (inside the tap, so it plays on iPhone too).
      if (!correct && fb.say && !test) void audio.play({ ...fb.say, voice: 'leni' });
      // Praise out loud only at streaks or when a retried item is finally right — never over a model answer.
      let spoken: Result['spoken'] = null;
      if (correct && graded && !test && (isStreakMilestone(nextCombo) || item.retry) && !audio.speaking) {
        const p = praise(seed + pos);
        spoken = { roman: p.roman, en: p.en };
        void audio.play({ urdu: p.urdu, voice: 'leni' });
      }
      setResult({ correct, fb, combo: nextCombo, spoken, queued });
      setCheckFn(null);
      requestAnimationFrame(() => footRef.current?.focus());
    },
    [item, result, review, test, settings.soundEffects, combo, pos, seed],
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
    }),
    [answer, result, host, showNote],
  );

  const next = () => {
    audio.stop();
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
      });
    } else setPos(pos + 1);
  };

  if (!ex) return null;
  const graded = isGraded(ex) || ex.kind === 'flashcard';
  const done = pos + (result ? 1 : 0);
  const target = exerciseTarget(ex, gender, name);

  let footer: ReactNode;
  if (result) {
    const said = result.correct ? streakLine(result.combo, learnerName, seed) : '';
    footer = (
      <>
        <div className="feedback-title" role="status">
          {result.correct ? <IconCheck width={24} height={24} /> : <IconX width={24} height={24} />}
          {result.correct ? correctLine(seed + pos, item.retry) : 'Not quite'}
        </div>
        {(!result.correct || said || result.spoken) && (
          <div className="leni-says">
            <span className="t-avatar" aria-hidden>
              {TEACHER.avatar}
            </span>
            <p className="small">
              <span className="sr-only">{TEACHER.name} says: </span>
              {result.correct ? (
                <>
                  {said}
                  {result.spoken && (
                    <>
                      {said ? ' ' : ''}
                      <strong lang="ur-Latn">{result.spoken.roman}</strong> <span className="muted">— {result.spoken.en}</span>
                    </>
                  )}
                </>
              ) : (
                mistakeLine({ word: target?.roman, en: target?.en, chosen: result.fb.chosen, repeated: (item.again ?? 0) >= 1, seed: seed + pos })
              )}
            </p>
          </div>
        )}
        {!result.correct && result.fb.correctAnswer && (
          <div>
            <span className="small muted">Answer: </span>
            <strong>{result.fb.correctAnswer}</strong>
          </div>
        )}
        {result.fb.hint && <div className="small">{result.fb.hint}</div>}
        {result.fb.explain && <div className="small">{result.fb.explain}</div>}
        {!result.correct && result.queued && <div className="small muted">I'll bring it back in a moment.</div>}
        <button className={`btn block ${result.correct ? 'primary' : 'danger'}`} onClick={next} autoFocus>
          Continue
        </button>
      </>
    );
  } else if (graded && ex.kind !== 'flashcard' && ex.kind !== 'match' && ex.kind !== 'say') {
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
    footer = (
      <button className={`btn block ${attempted ? 'primary' : ''}`} onClick={next}>
        {attempted ? 'Continue' : 'Skip the rest of the conversation'}
      </button>
    );
  } else {
    footer = (
      <button className={`btn block ${!speaking || attempted ? 'primary' : ''}`} onClick={next}>
        {speaking && !attempted ? 'Skip speaking for now' : 'Continue'}
      </button>
    );
  }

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

  return (
    <div className={`session ${settings.motion === 'reduce' ? 'reduce-motion' : ''}`} role="region" aria-label={title}>
      <div className="session-top">
        <button className="icon-btn" aria-label="Exit" onClick={() => setConfirmExit(true)}>
          <IconX />
        </button>
        <ProgressBar value={done / queue.length} label={`${title} progress`} />
        {combo >= 2 && (
          <span className="combo" aria-label={`${combo} in a row`}>
            🔥 {combo}
          </span>
        )}
        {xpPop > 0 && (
          <span className="xp-pop" key={xpPop} aria-hidden>
            +10 XP
          </span>
        )}
        <span className="small muted session-count" aria-hidden>
          {done}/{queue.length}
        </span>
      </div>
      <div className="session-body" ref={bodyRef} tabIndex={-1} key={item.key}>
        {test && !result && (
          <div className="ex-kicker test-head" style={{ color: 'var(--accent)' }}>
            Test · question {pos + 1} of {queue.length}
          </div>
        )}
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
      <div
        className={`session-foot ${result ? (result.correct ? 'correct' : 'wrong') : ''}`}
        ref={footRef}
        tabIndex={-1}
        aria-live="polite"
      >
        <div className="session-foot-inner">{footer}</div>
      </div>
      {confirmExit && (
        <ConfirmDialog
          title="Leave this session?"
          body={saveable ? 'Your place is saved. You can carry on from here later.' : "Answers so far are saved, but you'll need to restart the session to finish it."}
          confirm="Leave"
          onConfirm={() => {
            if (saveable && pending.current) saveSession(pending.current);
            onExit();
          }}
          onCancel={() => setConfirmExit(false)}
        />
      )}
    </div>
  );
}
