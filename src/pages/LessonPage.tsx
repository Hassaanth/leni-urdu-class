import { useEffect, useMemo, useRef, useState } from 'react';
import { CardLink, PageHead, PhraseText, PlayButtons, Segmented } from '../components/common';
import { SessionRunner, type QueueItem, type SessionSummary } from '../components/SessionRunner';
import { useName } from '../hooks';
import { dateKey } from '../lib/dates';
import { buildLessonExercises, buildPatternLesson, buildReviewExercises, buildWordLesson, displayForm, forGender } from '../lib/exercises';
import { completeLesson, daysSinceLastLesson, lessonPace, weakestSkill, type Settings } from '../lib/progress';
import { clearSession, loadSession, type SavedSession } from '../lib/resume';
import { FINALE, lessonClosing, lessonKindOf, lessonOpening, TEACHER } from '../lib/teacher';
import { conversationUnlocked } from '../lib/unlock';
import { audio } from '../services/audio';
import { dueQueue } from '../lib/srs';
import type { Lesson, Phrase } from '../types';
import { fillSlots, normalizeUrdu } from '../lib/text';
import { href, navigate } from '../router';
import { useCourse } from '../state/course';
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
  const [summary, setSummary] = useState<(SessionSummary & { xp: number; firstEver: boolean }) | null>(null);
  const [xpAtStart, setXpAtStart] = useState(0);
  const resumeKey = lesson ? `lesson:${lesson.id}` : undefined;
  const [saved, setSaved] = useState<SavedSession<QueueItem> | null>(() => (resumeKey ? loadSession<QueueItem>(resumeKey) : null));
  const [resumeFrom, setResumeFrom] = useState<SavedSession<QueueItem> | null>(null);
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

  const exercises = useMemo(
    () => {
      if (!lesson) return [];
      const st = store.getState();
      const callback = opening.callback;
      const due = dueQueue(Object.values(st.cards), dateKey())
        .map((c) => idx.phraseById.get(c.id))
        .filter((p): p is Phrase => !!p && !lesson.phrases.includes(p) && !(lesson.builds ?? []).includes(p) && p !== callback);
      const pace = gentle ? 'relaxed' : lessonPace(st);
      const opts = { gender: st.settings.learnerGender, name, seed, pace, weakSkill: weakestSkill(st) };
      const before = idx.lessons.slice(0, idx.lessons.indexOf(lesson));
      if (lesson.kind === 'words') {
        // Earlier words are distractors and review; due or missed ones come first.
        const earlierLessons = before.filter((l) => l.kind === 'words');
        const earlier = earlierLessons.flatMap((l) => l.phrases);
        const dueWords = due.filter((p) => earlier.includes(p));
        const recent = earlierLessons.length ? earlierLessons[earlierLessons.length - 1].phrases : [];
        return buildWordLesson(lesson, {
          ...opts,
          earlier,
          review: [...dueWords, ...recent.filter((p) => !dueWords.includes(p) && p !== callback)],
          allowTyping: earlierLessons.length >= 3,
          callback,
        });
      }
      if (lesson.kind === 'build') {
        // Warm-up: the phrase missed last time, then earlier sentences that are due, then the previous lesson's.
        const earlier = before.filter((l) => l.kind === 'build');
        const dueBuilds = due.filter((p) => idx.buildIds.has(p.id));
        const prev = earlier.length ? (earlier[earlier.length - 1].builds ?? []) : [];
        const previousBuilds = [...(callback ? [callback] : []), ...dueBuilds, ...prev.filter((b) => !b.slot && !dueBuilds.includes(b))];
        // Words the learner already got right in word lessons aren't taught again, just checked together.
        const known = new Set(
          Object.values(st.cards)
            .filter((c) => c.correct > 0)
            .map((c) => idx.phraseById.get(c.id))
            .filter((p): p is Phrase => !!p)
            .map((p) => normalizeUrdu(p.urdu)),
        );
        return buildPatternLesson(lesson, idx, { ...opts, previousBuilds, known });
      }
      return buildLessonExercises(lesson, course, idx, { ...opts, warmup: [...(callback ? [callback] : []), ...due] });
    },
    // Rebuild only when a new attempt starts, not when settings change mid-lesson.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lesson, seed, gentle],
  );

  const start = (opts: { gentle?: boolean } = {}) => {
    if (resumeKey) clearSession(resumeKey);
    setSaved(null);
    setResumeFrom(null);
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

  // Leni says the finale once the session has closed (its unmount stops audio).
  useEffect(() => {
    if (phase === 'results' && finalePending.current) {
      finalePending.current = false;
      void audio.play({ urdu: FINALE.urdu, voice: 'leni' });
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
          setSaved(resumeKey ? loadSession<QueueItem>(resumeKey) : null);
          setResumeFrom(null);
          setPhase('intro');
        }}
        onFinish={(sum) => {
          let earned = 0;
          const firstEver = Object.keys(store.getState().lessons).length === 0;
          store.update((s) => {
            const r = completeLesson(s, lesson.id, sum.accuracy, dateKey(), { hardest: sum.hardestPhraseId ?? null });
            earned = r.xpEarned;
            return r.state;
          });
          setSummary({ ...sum, xp: store.getState().xp - xpAtStart || earned, firstEver });
          setSaved(null);
          setResumeFrom(null);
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
    const again = () => start();
    return (
      <>
        <div className="celebrate">
          <div className="big" aria-hidden>
            {TEACHER.avatar}
          </div>
          <div className="stars" aria-label={`${starsFor(summary.accuracy)} of 3 stars`}>
            {'★'.repeat(starsFor(summary.accuracy))}
            <span className="muted">{'☆'.repeat(3 - starsFor(summary.accuracy))}</span>
          </div>
          <h1 style={{ marginBottom: 4 }}>Lesson complete!</h1>
          <p style={{ margin: 0 }}>
            <strong>{TEACHER.name}:</strong> "{FINALE.roman}" <span className="muted">— {FINALE.en}</span>
          </p>
          <p className="muted">{lesson.title}</p>
        </div>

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

        <div className="stat-row">
          <div className="stat">
            <b>+{summary.xp}</b>
            <span>XP earned</span>
          </div>
          <div className="stat">
            <b>{pct}%</b>
            <span>Right first try</span>
          </div>
          <div className="stat">
            <b>{summary.speakingAttempts}</b>
            <span>Spoken attempts</span>
          </div>
        </div>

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
                <button className="btn small" onClick={() => start({ gentle: true })}>
                  Redo it gently
                </button>
              </div>
            )}
          </div>
        </div>

        {summary.firstEver && <DailyGoalPicker />}

        <h2>What next?</h2>
        {summary.speakingAttempts === 0 && <CardLink to={`/speak/repeat/${lesson.id}`} icon="🎙️" accent title="Practise speaking these phrases" sub="You skipped the speaking parts — try them now" />}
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
                    setResumeFrom(saved);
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
                I'm a man: main gaya
              </button>
              <button className="btn" onClick={() => setGender('feminine')}>
                I'm a woman: main gayi
              </button>
            </div>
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
            {record ? 'Practise again' : 'Start lesson'}
          </button>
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
