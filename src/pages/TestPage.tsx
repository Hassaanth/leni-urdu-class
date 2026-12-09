// Placement test ("Where am I?") and unit tests, with a report: score, skills, and what to practise.
import { useMemo, useState } from 'react';
import { CardLink, PageHead, PlayButtons, ProgressBar } from '../components/common';
import { SessionRunner, type SessionSummary } from '../components/SessionRunner';
import { useName } from '../hooks';
import { dateKey } from '../lib/dates';
import { displayForm } from '../lib/exercises';
import type { Skill } from '../lib/progress';
import {
  buildTestExercises,
  PASS_MARK,
  PLACEMENT_PASS,
  PLACEMENT_QUESTIONS,
  placementStages,
  recordTest,
  resultFrom,
  SKILL_INFO,
  testOut,
  UNIT_TEST_MIN_ITEMS,
  unitTestItems,
  unitTestLessons,
  type TestResult,
} from '../lib/testing';
import { TEACHER } from '../lib/teacher';
import { fillSlots } from '../lib/text';
import { href, navigate } from '../router';
import { useCourse } from '../state/course';
import { store, useProgress, useSettings } from '../state/store';

export function TestPage({ kind, id }: { kind?: string; id?: string }) {
  if (kind === 'placement') return <PlacementTest />;
  if (kind === 'unit' && id) return <UnitTest unitId={id} />;
  return <PageHead title="Test not found" backTo="/progress" />;
}

function SkillBars({ skills }: { skills: TestResult['skills'] }) {
  const entries = (Object.entries(skills) as [Skill, { right: number; total: number }][]).filter(([, v]) => v.total > 0);
  if (!entries.length) return null;
  return (
    <div className="stack">
      {entries.map(([k, v]) => (
        <div key={k}>
          <div className="row small" style={{ justifyContent: 'space-between' }}>
            <span>{SKILL_INFO[k].label}</span>
            <strong>
              {v.right}/{v.total}
            </strong>
          </div>
          <ProgressBar value={v.right / v.total} label={SKILL_INFO[k].label} />
        </div>
      ))}
    </div>
  );
}

/**
 * Weakest skill in this result, named only when the evidence is real: at least 3 questions and
 * 2 misses in it, and at least 25 points below the average of the other skills.
 */
export function weakSkillOf(skills: TestResult['skills']): Skill | null {
  const all = (Object.entries(skills) as [Skill, { right: number; total: number }][]).filter(([, v]) => v && v.total > 0);
  let worst: Skill | null = null;
  let worstRate = Infinity;
  for (const [k, v] of all) {
    if (v.total < 3 || v.total - v.right < 2) continue;
    const others = all.filter(([o]) => o !== k);
    if (!others.length) continue;
    const rate = v.right / v.total;
    const avg = others.reduce((n, [, o]) => n + o.right / o.total, 0) / others.length;
    if (avg - rate >= 0.25 && rate < worstRate) {
      worst = k;
      worstRate = rate;
    }
  }
  return worst;
}

function MissedList({ ids }: { ids: string[] }) {
  const { idx } = useCourse();
  const settings = useSettings();
  const name = useName();
  const items = ids.map((i) => idx.phraseById.get(i)).filter((p) => !!p);
  if (!items.length) return null;
  return (
    <div className="card" style={{ padding: '4px 16px' }}>
      {items.map((p) => {
        const f = displayForm(p!, settings.learnerGender, name);
        return (
          <div key={p!.id} className="vocab-item">
            <div className="grow">
              <strong lang="ur-Latn">{f.roman}</strong> <span className="muted">— {fillSlots(p!.en, name)}</span>
            </div>
            <PlayButtons item={{ urdu: f.urdu }} compact />
          </div>
        );
      })}
    </div>
  );
}

function Report({ r, title, children }: { r: TestResult; title: string; children?: React.ReactNode }) {
  const weak = weakSkillOf(r.skills);
  const pct = Math.round(r.score * 100);
  // A test grades only review cards that already exist (it never makes new ones), so the report
  // promises a review only for the missed words that have a card.
  const cards = store.getState().cards;
  const missed = [...new Set(r.missed)];
  const inReviews = missed.filter((id) => !!cards[id]);
  const allInReviews = missed.length > 0 && inReviews.length === missed.length;
  return (
    <>
      <div className="celebrate">
        <div className="big" aria-hidden>
          {r.passed ? '🏅' : '📘'}
        </div>
        <h1 style={{ marginBottom: 4 }}>{title}</h1>
        <div style={{ fontSize: '2.4rem', fontWeight: 900, color: r.passed ? 'var(--primary)' : 'var(--accent)' }}>{pct}%</div>
        <p className="muted" style={{ margin: 0 }}>
          {r.right} of {r.total} right · pass mark {Math.round(PASS_MARK * 100)}%
        </p>
      </div>
      <div className="teacher">
        <span className="t-avatar" aria-hidden>
          {TEACHER.avatar}
        </span>
        <div className="t-bubble">
          {r.passed
            ? weak
              ? `Great result! Your weakest area is "${SKILL_INFO[weak].label}". A little practice there will make you even stronger.`
              : 'Excellent — you know this material well. Keep going!'
            : weak
              ? `Not quite there yet, and that's fine: that's what tests are for. Focus on "${SKILL_INFO[weak].label}" and review the words below, then try again.`
              : `Not quite there yet, and that's fine. Go over the words below and try again.${allInReviews ? " They've been added to your reviews." : ''}`}
        </div>
      </div>
      <h2>How you did in each skill</h2>
      <div className="card">
        <SkillBars skills={r.skills} />
      </div>
      {missed.length > 0 && (
        <>
          <h2>Practise these</h2>
          <p className="small muted" style={{ marginTop: -4 }}>
            {allInReviews ? 'You missed these. They now come first in your reviews.' : 'You missed these.'}
          </p>
          <MissedList ids={missed} />
        </>
      )}
      <h2>What next?</h2>
      {inReviews.length > 0 && <CardLink to="/practice/review" icon="🔁" accent title="Review what you missed" sub="Missed words come first" />}
      {weak && <CardLink to={SKILL_INFO[weak].to} icon="🎯" title={`Practise: ${SKILL_INFO[weak].practise}`} sub={SKILL_INFO[weak].label} />}
      {children}
    </>
  );
}

// ---------- Unit test ----------

function UnitTest({ unitId }: { unitId: string }) {
  const { course, idx } = useCourse();
  const settings = useSettings();
  const name = useName();
  const unit = course.units.find((u) => u.id === unitId);
  const [phase, setPhase] = useState<'intro' | 'test' | 'done'>('intro');
  const [seed, setSeed] = useState(() => Date.now());
  const [result, setResult] = useState<TestResult | null>(null);
  const lessonsDone = useProgress((s) => s.lessons);
  const cards = useProgress((s) => s.cards);
  // Only what has been taught: the unit's finished lessons, and of those taken normally only the
  // items the learner has met. The questions are drawn when the test starts and stay fixed in it.
  const items = useMemo(
    () => (unit ? unitTestItems(unit, store.getState(), idx) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [unit, idx, lessonsDone, cards],
  );
  const exercises = useMemo(
    () =>
      unit
        ? buildTestExercises(items, { n: 10, seed, gender: settings.learnerGender, name, allowTyping: unit.level >= 2, prefix: `test-${unit.id}`, extra: idx.allPhrases })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [unit, seed, phase === 'test'],
  );
  if (!unit) return <PageHead title="Unit not found" backTo="/learn" />;
  const testId = `unit:${unit.id}`;
  if (phase === 'test') {
    return (
      <SessionRunner
        key={seed}
        title={`${unit.title} test`}
        exercises={exercises}
        test
        host={unit.host}
        onExit={() => setPhase('intro')}
        onFinish={(sum: SessionSummary) => {
          const r = resultFrom(sum, dateKey());
          store.update((s) => recordTest(s, testId, r));
          setResult(r);
          setPhase('done');
        }}
      />
    );
  }
  if (phase === 'done' && result) {
    return (
      <Report r={result} title={result.passed ? `${unit.title}: passed!` : `${unit.title}: keep going`}>
        <div className="row" style={{ marginTop: 12 }}>
          <a className="btn" href={href('/learn')}>
            Back to lessons
          </a>
          <button
            className="btn primary grow"
            onClick={() => {
              setSeed(Date.now());
              setPhase('test');
            }}
          >
            Retake test
          </button>
        </div>
      </Report>
    );
  }
  const prev = store.getState().tests[testId];
  const covered = unitTestLessons(unit, store.getState());
  const ready = items.length >= UNIT_TEST_MIN_ITEMS;
  const n = Math.min(10, items.length);
  return (
    <>
      <PageHead title="Unit test" backTo="/learn" />
      <div className="card">
        <div className="small" style={{ fontWeight: 800, color: 'var(--accent)' }}>
          {unit.chapter}
        </div>
        <h2 style={{ margin: '2px 0 6px' }}>{unit.title}</h2>
        {covered.length > 0 && (
          <p className="small" style={{ margin: '0 0 6px' }} data-testid="test-covers">
            This test covers {covered.length === unit.lessons.length ? 'every lesson of this unit' : `the lesson${covered.length > 1 ? 's' : ''} you have finished`}:{' '}
            {covered.map((l) => `“${l.title}”`).join(', ')}.
          </p>
        )}
        {ready ? (
          <p className="small muted" style={{ margin: 0 }}>
            {n} questions on words you have learned: listening, meanings, choosing the right Urdu
            {unit.level >= 2 ? ', typing' : ''}
            {exercises.some((e) => e.kind === 'order') ? ' and building sentences' : ''}. No hints and no second chances, so you see what you really know. Pass mark:{' '}
            {Math.round(PASS_MARK * 100)}%.
          </p>
        ) : null}
        {prev && (
          <p className="small" style={{ margin: '8px 0 0' }}>
            Last time: <strong>{Math.round(prev.score * 100)}%</strong> · best {Math.round((prev.best ?? prev.score) * 100)}%
          </p>
        )}
      </div>
      {ready ? (
        <button className="btn primary block" style={{ marginTop: 14 }} onClick={() => setPhase('test')}>
          Start the test
        </button>
      ) : (
        <div className="card soft" style={{ marginTop: 14 }} role="note">
          <strong>Finish one more lesson to unlock this test</strong>
          <p className="small muted" style={{ margin: '4px 0 0' }}>
            The test only asks about words you have already learned, and there are not enough of them in this unit yet.
          </p>
          <a className="btn block" style={{ marginTop: 10 }} href={href('/learn')}>
            Back to lessons
          </a>
        </div>
      )}
    </>
  );
}

// ---------- Placement test ----------

function PlacementTest() {
  const { course, idx } = useCourse();
  const settings = useSettings();
  const name = useName();
  const stages = useMemo(() => placementStages(course), [course]);
  const [phase, setPhase] = useState<'intro' | 'test' | 'between' | 'done'>('intro');
  const [stage, setStage] = useState(0);
  const [seed] = useState(() => Date.now());
  const [passedLevel, setPassedLevel] = useState(0);
  const [last, setLast] = useState<TestResult | null>(null);
  const [totals, setTotals] = useState<TestResult | null>(null);
  const PER_STAGE = PLACEMENT_QUESTIONS;

  const current = stages[stage];
  const exercises = useMemo(
    () =>
      current
        ? buildTestExercises(current.items, {
            n: PER_STAGE,
            seed: seed + stage,
            gender: settings.learnerGender,
            name,
            allowTyping: current.level >= 2,
            prefix: `place-${current.level}`,
            extra: idx.allPhrases,
          })
        : [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [current, seed],
  );

  const merge = (a: TestResult | null, b: TestResult): TestResult => {
    if (!a) return b;
    const skills = { ...a.skills };
    for (const [k, v] of Object.entries(b.skills) as [Skill, { right: number; total: number }][]) {
      const t = skills[k] ?? { right: 0, total: 0 };
      skills[k] = { right: t.right + v.right, total: t.total + v.total };
    }
    const right = a.right + b.right;
    const total = a.total + b.total;
    return { ...b, right, total, score: total ? right / total : 0, skills, missed: [...a.missed, ...b.missed] };
  };

  // Records the result only. The placed level is saved (and earlier lessons marked done) only
  // when the learner taps Skip, through testOut.
  const finish = (lvl: number, all: TestResult) => {
    const r = { ...all, passed: lvl > 0 };
    store.update((s) => recordTest(s, 'placement', r));
    setPassedLevel(lvl);
    setTotals(r);
    setPhase('done');
  };

  if (phase === 'test' && current) {
    return (
      <SessionRunner
        key={stage}
        title={`Placement test · ${current.title}`}
        exercises={exercises}
        test
        onExit={() => navigate('/learn')}
        onFinish={(sum) => {
          const r = resultFrom(sum, dateKey());
          const stagePassed = r.total > 0 && r.right / r.total >= PLACEMENT_PASS;
          const all = merge(totals, r);
          setTotals(all);
          setLast(r);
          if (stagePassed && stage + 1 < stages.length) {
            setPassedLevel(current.level);
            setPhase('between');
          } else finish(stagePassed ? current.level : stage > 0 ? stages[stage - 1].level : 0, all);
        }}
      />
    );
  }

  if (phase === 'between' && last) {
    return (
      <>
        <div className="celebrate">
          <div className="big" aria-hidden>
            ✅
          </div>
          <h1>Level {current.level} passed!</h1>
          <p className="muted">
            {last.right} of {last.total} right. Next up: Level {stages[stage + 1].level}: {stages[stage + 1].title}. It gets harder from here.
          </p>
        </div>
        <div className="row">
          <button className="btn" onClick={() => finish(current.level, totals ?? last)}>
            Stop here
          </button>
          <button
            className="btn primary grow"
            onClick={() => {
              setStage(stage + 1);
              setPhase('test');
            }}
          >
            Continue to Level {stages[stage + 1].level}
          </button>
        </div>
      </>
    );
  }

  if (phase === 'done' && totals) {
    return <PlacementReport r={totals} level={passedLevel} />;
  }

  return (
    <>
      <PageHead title="Placement test" backTo="/learn" />
      <div className="card hero">
        <h2 style={{ marginTop: 0 }}>Find your level</h2>
        <p style={{ margin: 0 }}>
          {PER_STAGE} questions per level, starting easy. You pass a level with 9 of 10 right, and each level you pass unlocks a harder one; the test stops when
          it gets too hard. Takes about 4–8 minutes.
        </p>
      </div>
      <h2>The levels</h2>
      <div className="card">
        {stages.map((s) => (
          <div key={s.level} className="row small" style={{ justifyContent: 'space-between', padding: '4px 0' }}>
            <span>
              Level {s.level}: {s.title}
            </span>
          </div>
        ))}
      </div>
      <p className="small muted">No hints, no second chances and no pressure. Nothing here is added to your reviews: words you don't know yet are taught in the lessons.</p>
      <button className="btn primary block" onClick={() => setPhase('test')}>
        Start the placement test
      </button>
    </>
  );
}

/** The placement report: where the learner starts, in plain words. No percentage and no pass mark. */
function PlacementReport({ r, level }: { r: TestResult; level: number }) {
  const { course, idx } = useCourse();
  const lvl = course.levels.find((l) => l.id === level);
  const done = store.getState().lessons;
  const firstLesson = idx.lessons.find((l) => !done[l.id]) ?? idx.lessons[0];
  const nextLesson = idx.lessons.find((l) => (idx.unitByLesson.get(l.id)?.level ?? 0) > level && !done[l.id]) ?? idx.lessons[0];
  const levels = level > 1 ? `Level 1 to ${level}` : 'Level 1';
  return (
    <>
      <div className="celebrate">
        <div className="big" aria-hidden>
          {level > 0 ? '🏅' : '📘'}
        </div>
        <h1 style={{ marginBottom: 4 }}>{level > 0 ? `You placed at Level ${level}: ${lvl?.title ?? ''}` : 'Start from the beginning'}</h1>
        <p className="muted" style={{ margin: 0 }}>
          {r.right} of {r.total} questions right
        </p>
      </div>
      <div className="teacher">
        <span className="t-avatar" aria-hidden>
          {TEACHER.avatar}
        </span>
        <div className="t-bubble">
          {level > 0 ? `You already know ${levels}. We will start at "${nextLesson.title}".` : 'No problem at all. Lesson 1 starts from the very first word.'}
        </div>
      </div>
      <div className="stack" style={{ marginTop: 12 }}>
        {level > 0 ? (
          <>
            <button
              className="btn primary block"
              onClick={() => {
                store.update((s) => testOut(s, idx, course, level, dateKey()));
                navigate(`/lesson/${nextLesson.id}`);
              }}
            >
              Skip Level{level > 1 ? 's' : ''} 1{level > 1 ? `–${level}` : ''} and start "{nextLesson.title}"
            </button>
            <a className="btn block" href={href(`/lesson/${idx.lessons[0].id}`)}>
              Start from the beginning anyway
            </a>
          </>
        ) : (
          <a className="btn primary block" href={href(`/lesson/${firstLesson.id}`)}>
            Start "{firstLesson.title}"
          </a>
        )}
      </div>
      <h2>How you did in each skill</h2>
      <div className="card">
        <SkillBars skills={r.skills} />
      </div>
      {r.missed.length > 0 && (
        <>
          <h2>{level > 0 ? 'Worth a second look' : 'Words you will learn'}</h2>
          <p className="small muted" style={{ marginTop: -4 }}>
            {level > 0 ? 'You missed these in the test.' : 'You will meet these in the lessons, one at a time.'}
          </p>
          <MissedList ids={[...new Set(r.missed)]} />
        </>
      )}
    </>
  );
}
