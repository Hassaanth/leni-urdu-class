import { useMemo, useState } from 'react';
import { CardLink, PageHead } from '../components/common';
import { SessionRunner, type SessionSummary } from '../components/SessionRunner';
import { useName, useToday } from '../hooks';
import { dateKey } from '../lib/dates';
import { buildMatchExercises, buildOrderExercises, buildReviewExercises, buildUnitReview, rng, shuffle } from '../lib/exercises';
import { dueQueue, recentMistakes, weakest } from '../lib/srs';
import type { Phrase, Unit } from '../types';
import { href, navigate } from '../router';
import { useCourse } from '../state/course';
import { store, useProgress, useSettings } from '../state/store';

const MODES: Record<string, { title: string; icon: string; sub: string }> = {
  review: { title: 'Mixed review', icon: '🔁', sub: 'Due and difficult phrases, all exercise types' },
  flashcards: { title: 'Flashcards', icon: '🃏', sub: 'Flip, recall, rate yourself' },
  listening: { title: 'Listening drill', icon: '👂', sub: 'Hear Urdu, pick the meaning' },
  recall: { title: 'Write from memory', icon: '⌨️', sub: 'English → Roman Urdu' },
  match: { title: 'Matching game', icon: '🧩', sub: 'Pair meanings with phrases' },
  order: { title: 'Sentence builder', icon: '🧱', sub: 'Put words in the right order' },
  mistakes: { title: 'Your mistakes', icon: '🎯', sub: 'The words and sentences you missed lately' },
};

/** Shown as its own card once there are a few to practise. */
const MISTAKES_MIN = 3;
const MISTAKES_MAX = 12;

function usePracticePool() {
  const { idx } = useCourse();
  const cards = useProgress((s) => s.cards);
  const today = useToday();
  return useMemo(() => {
    const all = Object.values(cards);
    const due = dueQueue(all, today).map((c) => c.id);
    const weak = weakest(all, 20).map((c) => c.id);
    const learned = all.map((c) => c.id);
    const fallback = idx.lessons.slice(0, 2).flatMap((l) => l.phrases.map((p) => p.id));
    const order = [...new Set([...due, ...weak, ...learned, ...(learned.length < 8 ? fallback : [])])];
    // Recently missed: most misses first.
    const mistakes = all
      .filter((c) => c.recent.includes('x') && idx.phraseById.has(c.id))
      .sort((a, b) => recentMistakes(b) - recentMistakes(a) || b.incorrect - a.incorrect)
      .slice(0, MISTAKES_MAX)
      .map((c) => c.id);
    return { ids: order.filter((id) => idx.phraseById.has(id)), dueCount: due.length, learnedCount: learned.length, mistakes };
  }, [cards, today, idx]);
}

export function PracticePage() {
  const pool = usePracticePool();
  return (
    <>
      <PageHead title="Practice" />
      {pool.learnedCount === 0 && (
        <div className="banner info">You haven't started a lesson yet, so practice uses phrases from the first lessons. Phrases you learn are added automatically.</div>
      )}
      <div className="card soft" style={{ marginBottom: 12 }}>
        <strong>{pool.dueCount ? `${pool.dueCount} phrase${pool.dueCount === 1 ? '' : 's'} due for review` : 'Nothing due right now'}</strong>
        <p className="small muted" style={{ margin: 0 }}>
          Review spacing grows each time you remember a phrase, and shrinks when you miss it. Microphone or recognition problems never count as mistakes.
        </p>
      </div>
      {pool.mistakes.length >= MISTAKES_MIN && (
        <CardLink to="/practice/mistakes" icon="🎯" accent title={`Practise your ${pool.mistakes.length} mistakes`} sub="Leni brings back what you missed lately" />
      )}
      {Object.entries(MODES)
        .filter(([k]) => k !== 'mistakes')
        .map(([k, m]) => (
          <CardLink key={k} to={`/practice/${k}`} icon={m.icon} title={m.title} sub={m.sub} right={k === 'review' && pool.dueCount ? <span className="chip amber">{pool.dueCount}</span> : undefined} />
        ))}
      <h2>Test yourself</h2>
      <CardLink to="/test/placement" icon="📝" title="Placement test" sub="Find your level and see what to work on" />
      <CardLink to="/progress" icon="📊" title="Your report card" sub="Your level, skills, test results and what to practise" />
      <p className="small muted">Each unit also has its own test — it appears on the unit card in Learn once you've started that unit.</p>

      <h2>Speaking practice</h2>
      <CardLink to="/speak/game/memory" icon="🧠" accent title="Speak from memory" sub="See English, say the Urdu, check yourself" />
      <CardLink to="/speak/game/quick" icon="⚡" accent title="Quick response" sub="Answer spoken questions fast" />
      <CardLink to="/words" icon="📖" title="Vocabulary list" sub="Search every phrase and see its review schedule" />
    </>
  );
}

/** '#/practice/unit-<unitId>': the unit a review session is for (undefined for other modes or an unknown unit). */
export function unitForMode(mode: string, units: Unit[]): Unit | undefined {
  return mode.startsWith('unit-') ? units.find((u) => u.id === mode.slice('unit-'.length)) : undefined;
}

export function PracticeSessionPage({ mode }: { mode: string }) {
  const { course, idx } = useCourse();
  const settings = useSettings();
  const name = useName();
  const pool = usePracticePool();
  const [seed, setSeed] = useState(() => Date.now());
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [xpStart, setXpStart] = useState(() => store.getState().xp);
  const unitMode = mode.startsWith('unit-');
  const unit = unitForMode(mode, course.units);
  const meta = unit ? { title: `Review: ${unit.title}`, icon: '🔁', sub: '' } : MODES[mode];
  // A unit review goes back to the course; the other modes to the practice menu.
  const backTo = unitMode ? '/learn' : '/practice';

  const exercises = useMemo(() => {
    const rand = rng(seed);
    const phrases = pool.ids.map((id) => idx.phraseById.get(id)!).filter(Boolean);
    const opts = { gender: settings.learnerGender, name, seed };
    if (unitMode) {
      if (!unit) return [];
      const st = store.getState();
      const lessonIds = unit.lessons.filter((l) => st.lessons[l.id]).map((l) => l.id);
      // Asked first: this unit's words that are due, then the ones missed lately.
      const words = new Set(unit.lessons.filter((l) => lessonIds.includes(l.id)).flatMap((l) => l.phrases.map((p) => p.id)));
      const cards = Object.values(st.cards).filter((c) => words.has(c.id));
      const due = dueQueue(cards, dateKey()).map((c) => c.id);
      const missed = cards
        .filter((c) => c.recent.includes('x'))
        .sort((a, b) => recentMistakes(b) - recentMistakes(a))
        .map((c) => c.id);
      const warmup = [...new Set([...due, ...missed])].map((id) => idx.phraseById.get(id)).filter((p): p is Phrase => !!p);
      return buildUnitReview(unit, { ...opts, lessonIds, warmup });
    }
    switch (mode) {
      case 'match':
        return buildMatchExercises(shuffle(phrases.slice(0, 24), rand).slice(0, 12), opts);
      case 'order':
        return buildOrderExercises(shuffle(phrases.slice(0, 30), rand), opts).slice(0, 8);
      case 'mistakes':
        return buildReviewExercises(
          pool.mistakes.map((id) => idx.phraseById.get(id)!).filter(Boolean),
          idx,
          { ...opts, mode: 'mixed' },
        );
      case 'flashcards':
      case 'listening':
      case 'recall':
        return buildReviewExercises(phrases.slice(0, 10), idx, { ...opts, mode });
      default:
        return buildReviewExercises(phrases.slice(0, 12), idx, { ...opts, mode: 'mixed' });
    }
    // Freeze the session once built.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, seed]);

  if (!meta) {
    return (
      <>
        <PageHead title="Practice" backTo={backTo} />
        <p>{unitMode ? "This unit isn't in the course (it may have been removed)." : 'Unknown practice mode.'}</p>
      </>
    );
  }
  if (summary) {
    return (
      <>
        <div className="celebrate">
          <div className="big" aria-hidden>
            ✅
          </div>
          <h1>{meta.title} done</h1>
        </div>
        <div className="stat-row">
          <div className="stat">
            <b>+{store.getState().xp - xpStart}</b>
            <span>XP</span>
          </div>
          <div className="stat">
            <b>{Math.round(summary.accuracy * 100)}%</b>
            <span>First try</span>
          </div>
          <div className="stat">
            <b>{summary.practicedPhraseIds.length}</b>
            <span>Phrases</span>
          </div>
        </div>
        <p className="muted small" style={{ marginTop: 12 }}>
          {summary.missedPhraseIds.length
            ? `${summary.missedPhraseIds.length} phrase${summary.missedPhraseIds.length === 1 ? '' : 's'} will come back sooner because you missed them.`
            : 'Everything recalled — those phrases will come back after a longer gap.'}
        </p>
        <div className="row" style={{ marginTop: 16 }}>
          <a className="btn" href={href(backTo)}>
            {unitMode ? 'Back to course' : 'Practice menu'}
          </a>
          <button
            className="btn primary grow"
            onClick={() => {
              setXpStart(store.getState().xp);
              setSummary(null);
              setSeed(Date.now());
            }}
          >
            Another round
          </button>
        </div>
      </>
    );
  }
  if (exercises.length === 0) {
    return (
      <>
        <PageHead title={meta.title} backTo={backTo} />
        <p>There aren't enough suitable phrases for this mode yet. Complete a lesson or two first.</p>
        <a className="btn primary" href={href('/learn')}>
          Go to lessons
        </a>
      </>
    );
  }
  return (
    <SessionRunner
      key={seed}
      title={meta.title}
      exercises={exercises}
      review
      lessonKind="review"
      host={unit?.host}
      onExit={() => navigate(backTo)}
      onFinish={setSummary}
    />
  );
}
