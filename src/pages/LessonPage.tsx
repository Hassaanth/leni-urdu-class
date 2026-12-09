import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { canPlaySound, CardLink, Modal, PageHead, PhraseText, PlayButtons, Segmented, useReducedMotion } from '../components/common';
import { IconPlay } from '../components/Icons';
import { SessionRunner, type QueueItem, type SessionSummary, type SummaryItem } from '../components/SessionRunner';
import { useName } from '../hooks';
import { dateKey } from '../lib/dates';
import { buildReviewExercises, displayForm, forGender, lessonSittings, planSitting, speakingSkipped, spokenCount } from '../lib/exercises';
import { accuracyWord, completeLesson, completeSitting, daysSinceLastLesson, formatClock, practiceStreak, resetSittings, weekStrip, type ProgressState, type Settings } from '../lib/progress';
import { clearSession, loadSession, type SavedSession } from '../lib/resume';
import { FINALE, lessonClosing, lessonKindOf, lessonOpening, partDoneLine, TEACHER } from '../lib/teacher';
import { conversationUnlocked } from '../lib/unlock';
import { audio } from '../services/audio';
import { sfx } from '../services/sfx';
import type { Lesson, Phrase } from '../types';
import { fillSlots } from '../lib/text';
import { href, navigate } from '../router';
import { useCharacter, useCourse } from '../state/course';
import { store, useProgress, useSettings } from '../state/store';
import { nextLesson } from './LearnPage';

/** Set by the welcome card: the lesson to start at once, without the intro screen. */
export const AUTOSTART_KEY = 'leni:autostart';

/** Does this lesson have words or lines that change with the learner's gender? */
export function lessonHasGendered(lesson: Lesson): boolean {
  if ([...lesson.phrases, ...(lesson.builds ?? [])].some((p) => p.genderVariants?.by === 'speaker')) return true;
  if (lesson.dialogue?.lines.some((l) => l.f)) return true;
  return (lesson.exercises ?? []).some((e) => e.type === 'complete' && (e.options.some((o) => o.f) || e.context.some((l) => l.f)));
}

type Phase = 'intro' | 'session' | 'results' | 'practice';

/** The key a sitting is saved under while it runs: a lesson taught in parts has one key per part. */
export function sittingKey(lessonId: string, part: number, of: number): string {
  return of > 1 ? `lesson:${lessonId}:p${part}` : `lesson:${lessonId}`;
}

/** A sitting the learner left half-way, and which part of the lesson it is. */
interface SavedSitting {
  session: SavedSession<QueueItem>;
  part: number;
  of: number;
}

/** The part of a lesson the learner is on (1 when it has not been started or has no parts). */
function partToDo(state: Pick<ProgressState, 'lessonParts'>, lessonId: string): number {
  const at = state.lessonParts?.[lessonId];
  return at && at.of > 1 && at.done >= 1 && at.done < at.of ? at.done + 1 : 1;
}

/** The half-done sitting saved for this lesson, when it is the part the learner is on. */
function findSaved(lesson: Lesson, state: Pick<ProgressState, 'lessonParts'>): SavedSitting | null {
  const todo = partToDo(state, lesson.id);
  const fixed = lesson.kind ? 1 : lessonSittings(lesson);
  // One part only: a sitting saved before lessons had parts is not offered for a lesson that now has them.
  if (todo === 1 && fixed === 1) {
    const session = loadSession<QueueItem>(sittingKey(lesson.id, 1, 1));
    if (session) return { session, part: 1, of: 1 };
  }
  // A sentence lesson is in two parts or one (decided when it starts); a saved part key means two.
  const of = lesson.kind === 'build' ? 2 : fixed;
  if (of < 2 || todo > of) return null;
  const session = loadSession<QueueItem>(sittingKey(lesson.id, todo, of));
  return session ? { session, part: todo, of } : null;
}

type LessonSummary = SessionSummary & {
  xp: number;
  firstEver: boolean;
  /** The part of the lesson this sitting was, and how many it has. */
  part: number;
  of: number;
  /** The sitting had steps that ask the learner to speak, and none was attempted. */
  skippedSpeaking: boolean;
};

export function LessonPage({ id }: { id?: string }) {
  const { course, idx } = useCourse();
  const lesson = id ? idx.lessonById.get(id) : undefined;
  const settings = useSettings();
  const name = useName();
  const learnerName = settings.learnerName.trim();
  const record = useProgress((s) => (id ? s.lessons[id] : undefined));
  const [phase, setPhase] = useState<Phase>('intro');
  const [seed, setSeed] = useState(() => Date.now());
  /** "Redo it gently": a one-off relaxed attempt that doesn't change settings. */
  const [gentle, setGentle] = useState(false);
  /** A part asked for by name ("Redo it gently" repeats the part just done; "Redo lesson" starts at part 1). */
  const [forcePart, setForcePart] = useState<number | undefined>(undefined);
  const [summary, setSummary] = useState<LessonSummary | null>(null);
  const [xpAtStart, setXpAtStart] = useState(0);
  const [savedSit, setSavedSit] = useState<SavedSitting | null>(() => (lesson ? findSaved(lesson, store.getState()) : null));
  const [resumeSit, setResumeSit] = useState<SavedSitting | null>(null);
  const saved = savedSit?.session ?? null;
  const resumeFrom = resumeSit?.session ?? null;
  const [practised, setPractised] = useState(false);
  const finalePending = useRef(false);

  // What Leni opens with: worked out once, from where the learner is when they arrive.
  const opening = useMemo(() => {
    if (!lesson) return { line: '', callback: undefined as Phrase | undefined };
    const st = store.getState();
    const hard = st.lastHardest ? idx.phraseById.get(st.lastHardest.phraseId) : undefined;
    const inLesson = (p: Phrase) => lesson.phrases.some((x) => x.id === p.id) || (lesson.builds ?? []).some((x) => x.id === p.id);
    const callback = hard && !inLesson(hard) ? hard : undefined;
    const doneCount = Object.keys(st.lessons).length;
    const line = lessonOpening(lesson, {
      name: learnerName,
      seed: lesson.id.length + doneCount,
      firstLesson: doneCount === 0 && !st.placement,
      daysAway: daysSinceLastLesson(st, dateKey()),
      callbackWord: callback ? displayForm(callback, st.settings.learnerGender, name).roman : undefined,
    });
    return { line, callback };
  }, [lesson?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // This sitting, built from the learner's saved progress: what they know, what is due, which
  // part of the lesson they are on.
  const plan = useMemo(
    () => (lesson ? planSitting(lesson, store.getState(), course, idx, { name, seed, today: dateKey(), gentle, callback: opening.callback, part: forcePart }) : null),
    // Rebuild only when a new attempt starts, not when settings change mid-lesson.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lesson, seed, gentle, forcePart],
  );
  const exercises = plan?.exercises ?? [];
  /** The sitting that is running (or about to): a resumed one keeps the part it was saved as. */
  const cur = resumeSit ? { part: resumeSit.part, of: resumeSit.of } : { part: plan?.part ?? 1, of: plan?.of ?? 1 };
  const resumeKey = lesson ? sittingKey(lesson.id, cur.part, cur.of) : undefined;

  const start = (opts: { gentle?: boolean; part?: number } = {}) => {
    if (resumeKey) clearSession(resumeKey);
    if (lesson && savedSit) clearSession(sittingKey(lesson.id, savedSit.part, savedSit.of));
    setSavedSit(null);
    setResumeSit(null);
    setForcePart(opts.part);
    setGentle(!!opts.gentle);
    setSeed(Date.now());
    setXpAtStart(store.getState().xp);
    // The intro screen hides every start button until the gender question is answered.
    setPhase('session');
  };

  // From the welcome card: the first word plays without another screen.
  useEffect(() => {
    if (!lesson) return;
    try {
      if (sessionStorage.getItem(AUTOSTART_KEY) === lesson.id) {
        sessionStorage.removeItem(AUTOSTART_KEY);
        // If Leni needs to ask how to address the learner, the intro screen asks first.
        const needsGender = !store.getState().settings.genderAsked && lessonHasGendered(lesson);
        if (!needsGender && !saved) start();
      }
    } catch {
      /* storage blocked: the learner taps Start instead */
    }
  }, [lesson?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The results screen opens with a short fanfare, then Leni says the finale (the session's
  // unmount stops audio). Both start from the last Continue tap: never outside a tap before audio
  // has been unlocked.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (phase === 'results' && finalePending.current) {
      finalePending.current = false;
      if (!canPlaySound()) return;
      sfx.complete();
      const say = () => void audio.play({ urdu: FINALE.urdu, voice: 'leni' });
      // Once audio is unlocked a clip may start from a timer (iPhone too): let the fanfare finish first.
      if (audio.unlocked) setTimeout(() => mounted.current && say(), 700);
      else say();
    }
  }, [phase]);

  if (!lesson) {
    return (
      <>
        <PageHead title="Lesson not found" backTo="/learn" />
        <p>This lesson doesn't exist (it may have been removed from the course files).</p>
        <a className="btn primary" href={href('/learn')}>
          Back to the course
        </a>
      </>
    );
  }
  const unit = idx.unitByLesson.get(lesson.id);
  const host = lesson.dialogue?.partner.character ?? unit?.host ?? 'leni';
  const scenario = lesson.roleplayId ? course.conversations.find((c) => c.id === lesson.roleplayId) : undefined;
  const fem = settings.learnerGender === 'feminine';

  if (phase === 'session') {
    return (
      <SessionRunner
        key={`${seed}-${resumeFrom ? 'r' : 'n'}`}
        title={lesson.title}
        host={host}
        lessonKind={lessonKindOf(lesson)}
        seed={seed}
        resumeKey={resumeKey}
        resume={resumeFrom}
        exercises={exercises}
        onExit={() => {
          setSavedSit(findSaved(lesson, store.getState()));
          setResumeSit(null);
          setPhase('intro');
        }}
        onFinish={(sum) => {
          let earned = 0;
          const firstEver = Object.keys(store.getState().lessons).length === 0;
          const { part, of } = cur;
          const ran = resumeFrom ? resumeFrom.queue.map((q) => q.ex) : exercises;
          store.update((s) => {
            if (part < of) {
              // The part just finished is the learner's place in the lesson, whatever was stored.
              const at = s.lessonParts?.[lesson.id];
              const base: ProgressState =
                at && at.of === of && at.done === part - 1 ? s : part === 1 ? resetSittings(s, lesson.id) : { ...s, lessonParts: { ...(s.lessonParts ?? {}), [lesson.id]: { done: part - 1, of } } };
              const r = completeSitting(base, lesson.id, of, dateKey());
              earned = r.xpEarned;
              return r.state;
            }
            const r = completeLesson(s, lesson.id, sum.accuracy, dateKey(), { hardest: sum.hardestPhraseId ?? null });
            earned = r.xpEarned;
            return r.state;
          });
          setSummary({ ...sum, xp: store.getState().xp - xpAtStart || earned, firstEver, part, of, skippedSpeaking: speakingSkipped(ran, sum) });
          setSavedSit(null);
          setResumeSit(null);
          setForcePart(undefined);
          setPractised(false);
          finalePending.current = true;
          setPhase('results');
        }}
      />
    );
  }

  const missed = (summary?.missedPhraseIds ?? []).map((pid) => idx.phraseById.get(pid)).filter((p): p is Phrase => !!p);

  if (phase === 'practice' && summary) {
    return (
      <SessionRunner
        title="Practise what was tricky"
        review
        host={host}
        lessonKind="review"
        exercises={buildReviewExercises(missed, idx, { gender: settings.learnerGender, name, seed: seed + 1, mode: 'mixed' })}
        onExit={() => setPhase('results')}
        onFinish={() => {
          setPractised(true);
          setPhase('results');
        }}
      />
    );
  }

  // Every speaking attempt of the sitting: the mic, and "say it" steps the learner checked themselves.
  const spoken = summary ? spokenCount(summary) : 0;

  if (phase === 'results' && summary && summary.part < summary.of) {
    // A part that is not the last: the lesson is not done yet, the next part is one tap away.
    const pct = Math.round(summary.accuracy * 100);
    const nextPart = summary.part + 1;
    return (
      <>
        <ResultsHero host={host} accuracy={summary.accuracy} title={lesson.title} heading={`Part ${summary.part} of ${summary.of} done`} />
        <ResultTiles xp={summary.xp} accuracy={summary.accuracy} seconds={summary.seconds} count={spoken} countLabel="Spoken" />
        <ReviewLesson items={summary.items} />
        <div className="teacher lesson-voice" style={{ marginTop: 18 }}>
          <span className="t-avatar" aria-hidden>
            {TEACHER.avatar}
          </span>
          <div className="t-bubble">
            <span className="sr-only">{TEACHER.name} says: </span>
            {partDoneLine(summary.part)}
            {missed.length > 0 && !practised && (
              <div className="row wrap">
                <button className="btn small primary" onClick={() => setPhase('practice')}>
                  Practise these {missed.length} now
                </button>
              </div>
            )}
            {practised && <div className="small muted" style={{ marginTop: 8 }}>Done — those will come back in your reviews too.</div>}
            {pct < 60 && (
              <div className="row wrap">
                <span className="small">That was a tricky one — completely normal at this stage.</span>
                <button className="btn small" onClick={() => start({ gentle: true, part: summary.part })}>
                  Redo it gently
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="ln-part-next">
          <button className="btn primary block" onClick={() => start()}>
            Continue to part {nextPart}
          </button>
          <button className="btn block" onClick={() => navigate('/learn')}>
            Back to course
          </button>
        </div>
      </>
    );
  }

  if (phase === 'results' && summary) {
    const nxt = nextLesson(store.getState(), idx);
    const pct = Math.round(summary.accuracy * 100);
    const hardest = summary.hardestPhraseId ? idx.phraseById.get(summary.hardestPhraseId) : undefined;
    // What the learner can now say: the lesson's words or sentences, plus the reply from each exchange.
    const practisedIds = new Set(summary.practicedPhraseIds);
    const sayItems: { key: string; roman: string; urdu: string; en: string; audio?: string }[] = [];
    const items = lesson.kind === 'build' ? (lesson.builds ?? []).filter((b) => practisedIds.has(b.id)) : lesson.phrases;
    for (const p of (items.length ? items : lesson.phrases).slice(0, 8)) {
      const f = displayForm(p, settings.learnerGender, name);
      sayItems.push({ key: p.id, roman: f.roman, urdu: f.urdu, en: fillSlots(p.en, name), audio: p.audio });
    }
    if (lesson.kind === 'words') {
      for (const e of lesson.exercises ?? []) {
        if (e.type !== 'complete') continue;
        const o = e.options[e.answer];
        if (!o) continue;
        const f = forGender(o, fem);
        sayItems.push({ key: e.id, roman: fillSlots(f.roman, name), urdu: fillSlots(f.urdu, name), en: fillSlots(o.en, name) });
      }
    }
    const firstBuild = lesson.kind === 'build' && idx.lessons.filter((l) => l.kind === 'build').every((l) => l.id === lesson.id || !store.getState().lessons[l.id]);
    const closing = lessonClosing(
      lesson,
      { hardest: hardest ? displayForm(hardest, settings.learnerGender, name).roman : undefined, words: sayItems.map((x) => x.roman) },
      { name: learnerName, seed, firstBuild },
    );
    const roleplayOpen = scenario && conversationUnlocked(scenario, store.getState(), idx, course);
    // "Redo lesson" starts at part 1 again.
    const again = () => {
      store.update((s) => resetSittings(s, lesson.id));
      start({ part: 1 });
    };
    return (
      <>
        <ResultsHero host={host} accuracy={summary.accuracy} title={lesson.title} />
        <ResultTiles
          xp={summary.xp}
          accuracy={summary.accuracy}
          seconds={summary.seconds}
          count={lesson.kind === 'words' ? lesson.phrases.length : spoken}
          countLabel={lesson.kind === 'words' ? 'New words' : 'Spoken'}
        />

        <h2>Now you can say</h2>
        <div className="card can-say">
          {sayItems.map((x) => (
            <div key={x.key} className="vocab-item">
              <div className="grow">
                <PhraseText roman={x.roman} urdu={x.urdu} en={x.en} size="sm" />
              </div>
              <PlayButtons item={{ urdu: x.urdu, audio: x.audio, voice: 'leni' }} compact />
            </div>
          ))}
        </div>

        <ReviewLesson items={summary.items} />
        <WeekStrip />

        <div className="teacher lesson-voice" style={{ marginTop: 18 }}>
          <span className="t-avatar" aria-hidden>
            {TEACHER.avatar}
          </span>
          <div className="t-bubble">
            <span className="sr-only">{TEACHER.name} says: </span>
            {closing}
            {missed.length > 0 && !practised && (
              <div className="row wrap">
                <button className="btn small primary" onClick={() => setPhase('practice')}>
                  Practise these {missed.length} now
                </button>
              </div>
            )}
            {practised && <div className="small muted" style={{ marginTop: 8 }}>Done — those will come back in your reviews too.</div>}
            {pct < 60 && (
              <div className="row wrap">
                <span className="small">That was a tricky one — completely normal at this stage.</span>
                <button className="btn small" onClick={() => start({ gentle: true, ...(summary.of > 1 ? { part: summary.part } : {}) })}>
                  Redo it gently
                </button>
              </div>
            )}
          </div>
        </div>

        {summary.firstEver && <DailyGoalPicker />}

        <h2>What next?</h2>
        {summary.skippedSpeaking && <CardLink to={`/speak/repeat/${lesson.id}`} icon="🎙️" accent title="Practise speaking these phrases" sub="You skipped the speaking parts — try them now" />}
        {scenario && roleplayOpen && <CardLink to={`/talk/${scenario.id}`} icon={scenario.emoji} title={`Role-play: ${scenario.title}`} sub="Use what you learned in a conversation" />}
        {nxt && <CardLink to={`/lesson/${nxt.id}`} icon="➡️" title={`Next lesson: ${nxt.title}`} sub={idx.unitByLesson.get(nxt.id)?.title} />}
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn" onClick={again}>
            Redo lesson
          </button>
          <button className="btn primary grow" onClick={() => navigate('/learn')}>
            Back to course
          </button>
        </div>
      </>
    );
  }

  const askGender = !settings.genderAsked && lessonHasGendered(lesson);
  const setGender = (g: Settings['learnerGender']) => store.update((s) => ({ ...s, settings: { ...s.settings, learnerGender: g, genderAsked: true } }));

  return (
    <>
      <PageHead title={lesson.title} backTo="/learn" />
      <p className="small muted" style={{ marginTop: -8 }}>
        Level {unit?.level} · {unit?.title}
        {record ? ` · completed ${record.times}×` : ''}
      </p>
      {cur.of > 1 && (
        <p className="small ln-parts-note">
          {cur.part > 1 ? `Part ${cur.part} of ${cur.of}. It starts with a quick check of last time.` : `This lesson comes in ${cur.of} short parts. Each one is saved when you finish it.`}
        </p>
      )}
      <div className="teacher lesson-voice">
        <span className="t-avatar" aria-hidden>
          {TEACHER.avatar}
        </span>
        <div className="t-bubble">
          <span className="sr-only">{TEACHER.name} says: </span>
          {saved ? (
            <>
              You stopped at step {saved.pos + 1} of {saved.queue.length}. Carry on?
              <div className="row wrap">
                <button
                  className="btn small primary"
                  disabled={askGender}
                  onClick={() => {
                    setResumeSit(savedSit);
                    setXpAtStart(store.getState().xp);
                    setPhase('session');
                  }}
                >
                  Carry on
                </button>
                <button className="btn small" disabled={askGender} onClick={() => start()}>
                  Start again
                </button>
              </div>
            </>
          ) : (
            opening.line
          )}
        </div>
      </div>
      {askGender && (
        <div className="teacher lesson-voice gender-ask">
          <span className="t-avatar" aria-hidden>
            {TEACHER.avatar}
          </span>
          <div className="t-bubble">
            Some Urdu words change with who is speaking. Which should I teach you to say?
            <div className="grid-2" style={{ marginTop: 10 }}>
              <button className="btn" onClick={() => setGender('masculine')}>
                I'm a man
              </button>
              <button className="btn" onClick={() => setGender('feminine')}>
                I'm a woman
              </button>
            </div>
            <p className="small muted" style={{ margin: '8px 0 0' }}>
              for example "I went" = <span lang="ur-Latn">main gaya</span> / <span lang="ur-Latn">main gayi</span>
            </p>
          </div>
        </div>
      )}
      <div className="card">
        <strong>🎯 Goal</strong>
        <p style={{ margin: '4px 0 0' }}>{lesson.objective}</p>
      </div>
      {lesson.tips && lesson.tips.length > 0 && (
        <>
          <h2>Before you start</h2>
          <ul className="card" style={{ paddingLeft: 32 }}>
            {lesson.tips.map((t, i) => (
              <li key={i} style={{ marginBottom: 6 }}>
                {t}
              </li>
            ))}
          </ul>
        </>
      )}
      {lesson.pattern && (
        <>
          <h2>The pattern you'll master</h2>
          <div className="pattern-card">
            <div className="roman" lang="ur-Latn" style={{ fontSize: '1.3rem' }}>
              {lesson.pattern.frame.roman}
            </div>
            <div className="en">{lesson.pattern.frame.en}</div>
          </div>
          <p className="small muted" style={{ marginTop: 8 }}>
            You'll use it to build sentences — first with word tiles, then from memory.
          </p>
        </>
      )}
      <h2>{lesson.kind === 'build' ? 'Words in this lesson' : "You'll learn"}</h2>
      <div className="card">
        {lesson.phrases.map((p) => {
          const f = displayForm(p, settings.learnerGender, name);
          return (
            <div key={p.id} className="vocab-item">
              <div className="grow">
                <PhraseText roman={f.roman} urdu={f.urdu} en={fillSlots(p.en, name)} size="sm" />
              </div>
            </div>
          );
        })}
      </div>
      {!saved && !askGender && (
        <div style={{ position: 'sticky', bottom: 'calc(var(--nav-h) + var(--safe-b) + 10px)', marginTop: 12 }}>
          <button className="btn primary block" onClick={() => start()}>
            {cur.part > 1 ? `Continue: part ${cur.part} of ${cur.of}` : record ? 'Practise again' : 'Start lesson'}
          </button>
          {cur.part > 1 && (
            <button
              className="btn block ghost ln-restart"
              onClick={() => {
                store.update((s) => resetSittings(s, lesson.id));
                start({ part: 1 });
              }}
            >
              Start again from part 1
            </button>
          )}
        </div>
      )}
      <div style={{ marginTop: 12 }}>
        <CardLink to={`/speak/repeat/${lesson.id}`} icon="🎙️" title="Speaking only" sub="Repeat-after-me with this lesson's phrases" />
        {scenario && conversationUnlocked(scenario, store.getState(), idx, course) && <CardLink to={`/talk/${scenario.id}`} icon={scenario.emoji} title={`Role-play: ${scenario.title}`} />}
      </div>
    </>
  );
}

/** Asked once, after the very first lesson: how long a day the learner wants to practise. */
function DailyGoalPicker() {
  const goal = useSettings().dailyGoalMinutes;
  return (
    <div className="teacher lesson-voice goal-pick">
      <span className="t-avatar" aria-hidden>
        {TEACHER.avatar}
      </span>
      <div className="t-bubble">
        How long would you like to practise each day? You can change this any time.
        <div style={{ marginTop: 10 }}>
          <Segmented
            label="Daily goal"
            value={goal}
            onChange={(v) => store.update((s) => ({ ...s, settings: { ...s.settings, dailyGoalMinutes: v } }))}
            options={([5, 10, 15, 20] as const).map((m) => ({ value: m, label: `${m} min` }))}
          />
        </div>
      </div>
    </div>
  );
}

/** 3 stars = 90%+ right first time, 2 = 60%+, otherwise 1 for finishing. */
export function starsFor(accuracy: number): number {
  return accuracy >= 0.9 ? 3 : accuracy >= 0.6 ? 2 : 1;
}

// ---------- Results screen parts ----------

/** Counts from 0 up to `target` over about `ms` (at once when motion is reduced). */
function useCountUp(target: number, ms = 800): number {
  const reduce = useReducedMotion();
  const [value, setValue] = useState(() => (reduce ? target : 0));
  useEffect(() => {
    if (reduce || !(target > 0)) {
      setValue(target);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      setValue(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    // A hidden tab pauses animation frames: land on the real number anyway.
    const land = setTimeout(() => setValue(target), ms + 250);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(land);
    };
  }, [target, reduce, ms]);
  return value;
}

/** Leni and the lesson's character, "Lesson complete!" and the stars. */
function ResultsHero({ host, accuracy, title, heading = 'Lesson complete!' }: { host: string; accuracy: number; title: string; heading?: string }) {
  const character = useCharacter(host);
  const stars = starsFor(accuracy);
  return (
    <div className="celebrate rs-hero">
      <div className="rs-avatars" aria-hidden>
        <span className="rs-avatar">{TEACHER.avatar}</span>
        {character.id !== 'leni' && <span className="rs-avatar host">{character.avatar}</span>}
      </div>
      <h1 style={{ marginBottom: 4 }}>{heading}</h1>
      <div className="stars" aria-label={`${stars} of 3 stars`}>
        {'★'.repeat(stars)}
        <span className="muted">{'☆'.repeat(3 - stars)}</span>
      </div>
      <p style={{ margin: 0 }}>
        <strong>{TEACHER.name}:</strong> "{FINALE.roman}" <span className="muted">— {FINALE.en}</span>
      </p>
      <p className="muted" style={{ margin: '4px 0 0' }}>
        {title}
      </p>
    </div>
  );
}

/** XP, accuracy (with a word for it), time and new words, counting up. */
function ResultTiles({ xp, accuracy, seconds, count, countLabel }: { xp: number; accuracy: number; seconds: number; count: number; countLabel: string }) {
  const pct = Math.round(accuracy * 100);
  const xpShown = useCountUp(Math.max(0, xp));
  const pctShown = useCountUp(pct);
  const secShown = useCountUp(Math.max(0, Math.round(seconds)));
  const countShown = useCountUp(Math.max(0, count));
  return (
    <div className="rs-tiles">
      <div className="rs-tile xp" role="group" aria-label={`Total XP: plus ${xp}`}>
        <span className="rs-label">Total XP</span>
        <b>+{xpShown}</b>
      </div>
      <div className="rs-tile acc" role="group" aria-label={`Accuracy: ${pct}%, ${accuracyWord(accuracy)}`}>
        <span className="rs-label">Accuracy</span>
        <b>{pctShown}%</b>
        <span className="rs-word">{accuracyWord(accuracy)}</span>
      </div>
      <div className="rs-tile time" role="group" aria-label={`Time: ${formatClock(seconds)}`}>
        <span className="rs-label">Time</span>
        <b>{formatClock(secShown)}</b>
      </div>
      <div className="rs-tile count" role="group" aria-label={`${countLabel}: ${count}`}>
        <span className="rs-label">{countLabel}</span>
        <b>{countShown}</b>
      </div>
    </div>
  );
}

const KIND_LABEL: Partial<Record<SummaryItem['kind'], string>> = {
  match: 'Tap the pairs',
  complete: 'Conversation',
  say: 'Say it',
  listen: 'Listening',
  listenTap: 'Tap what you hear',
  tapMeaning: 'What does this mean?',
  order: 'Build the sentence',
};

/** "Review lesson": one tile per question, right first time or missed; tap one to see and hear it again. */
function ReviewLesson({ items }: { items: SummaryItem[] }) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<number | null>(null);
  const close = useCallback(() => {
    setOpen(false);
    setSel(null);
  }, []);
  if (!items.length) return null;
  const right = items.filter((x) => x.firstTry).length;
  const picked = sel !== null ? items[sel] : null;
  return (
    <>
      <button className="btn block rs-review-btn" onClick={() => setOpen(true)}>
        Review lesson
      </button>
      {open && (
        <Modal title="Review lesson" onClose={close} labelledBy="review-lesson-title">
          <p className="small muted" style={{ marginTop: 0 }}>
            {right} of {items.length} right first time. Tap one to see it again.
          </p>
          <div className="rs-score" role="group" aria-label="Questions in this lesson">
            {items.map((x, i) => (
              <button key={`${x.id}-${i}`} className={`rs-score-tile ${x.firstTry ? 'ok' : 'missed'}`} aria-pressed={sel === i} onClick={() => setSel(i)}>
                <span className="rs-mark" aria-hidden>
                  {x.firstTry ? '✓' : '↻'}
                </span>
                <span className="rs-score-text" lang={x.roman ? 'ur-Latn' : 'en'}>
                  {x.roman || KIND_LABEL[x.kind] || 'Question'}
                </span>
                <span className="sr-only">{x.firstTry ? ', right first time' : ', missed at first'}</span>
              </button>
            ))}
          </div>
          {picked && (
            <div className="rs-score-detail" role="status">
              {picked.roman && (
                <div className="roman" lang="ur-Latn">
                  {picked.roman}
                </div>
              )}
              {picked.en && <div className="en">{picked.en}</div>}
              <div className="small muted">{picked.firstTry ? 'Right first time.' : 'Missed at first, then practised.'}</div>
              {picked.play && (
                <button className="btn" onClick={() => void audio.play(picked.play!)}>
                  <IconPlay /> Listen
                </button>
              )}
            </div>
          )}
          <div className="row" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
            <button className="btn" onClick={close}>
              Close
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function dayOfWeek(key: string): number {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The last six days, today and tomorrow (dashed), with an invitation to come back. */
function WeekStrip() {
  const state = useProgress((s) => s);
  const today = dateKey();
  const days = weekStrip(state, today);
  const streak = practiceStreak(state, today);
  return (
    <section className="rs-week" aria-labelledby="rs-week-title">
      <ol className="rs-days">
        {days.map((d) => {
          const dow = dayOfWeek(d.date);
          const label = `${d.today ? 'Today' : d.tomorrow ? 'Tomorrow' : DAY_NAMES[dow]}${d.tomorrow ? '' : d.active ? ', practised' : ', no practice'}`;
          return (
            <li key={d.date} className={`rs-day${d.active ? ' on' : ''}${d.today ? ' today' : ''}${d.tomorrow ? ' tomorrow' : ''}`} aria-label={label}>
              <span className="rs-dot" aria-hidden>
                {d.active ? '✓' : ''}
              </span>
              <span className="rs-dow" aria-hidden>
                {DAY_NAMES[dow][0]}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="rs-week-line" id="rs-week-title">
        <strong>See you tomorrow?</strong>{' '}
        <span className="muted">{streak >= 2 ? `${streak}-day streak.` : streak === 1 ? 'Day 1 of your streak.' : 'A few minutes a day is plenty.'}</span>
      </p>
    </section>
  );
}
