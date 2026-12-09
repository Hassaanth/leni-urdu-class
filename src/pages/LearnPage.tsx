import { useState } from 'react';
import { CardLink, ProgressBar } from '../components/common';
import { IconChart, IconFlame, IconLogo, IconSettings } from '../components/Icons';
import { useToday } from '../hooks';
import type { CourseIndexes } from '../content/loader';
import { lessonSittings } from '../lib/exercises';
import { goalProgress, practiceStreak, speakingStreak, type ProgressState, type Settings } from '../lib/progress';
import { dueCount, heroAction, pendingUnitReview, REVIEW_MAX_ITEMS } from '../lib/review';
import { href, navigate } from '../router';
import { useCourse } from '../state/course';
import { store, useProgress } from '../state/store';
import { conversationUnlocked, dailyChallengeTheme, unitTestOffered } from '../lib/unlock';
import { peekSession } from '../lib/resume';
import { TEACHER } from '../lib/teacher';
import { AUTOSTART_KEY, starsFor } from './LessonPage';
import { useCharacter } from '../state/course';
import type { ConversationScenario, Course, Lesson, Unit } from '../types';
import '../learn.css';

export function nextLesson(s: ProgressState, idx: CourseIndexes) {
  return idx.lessons.find((l) => !s.lessons[l.id]) ?? null;
}

/** The pictures of a word lesson's words, in order (words without a picture are left out). */
export function lessonEmoji(l: Lesson): string[] {
  return l.kind === 'words' ? l.phrases.map((p) => p.emoji).filter((e): e is string => !!e) : [];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A unit made only of word lessons gets a Review row once this many of its lessons are done. */
export const UNIT_REVIEW_AFTER = 2;

/** Does this unit end with a Review row (only word lessons in it, and at least two of them done)? */
export function unitReviewOffered(unit: Unit, s: Pick<ProgressState, 'lessons'>): boolean {
  if (!unit.lessons.length || !unit.lessons.every((l) => l.kind === 'words')) return false;
  return unit.lessons.filter((l) => s.lessons[l.id]).length >= UNIT_REVIEW_AFTER;
}

/** The part of a lesson the learner is on, when it is taught in parts and they have started it. */
export function lessonPartOf(s: Pick<ProgressState, 'lessonParts'>, lessonId: string): { part: number; of: number } | null {
  const at = s.lessonParts?.[lessonId];
  return at && at.of > 1 && at.done >= 1 && at.done < at.of ? { part: at.done + 1, of: at.of } : null;
}

/**
 * The conversation that closes a level: the role-play of the level's last lesson in course order
 * (null when that lesson has none).
 */
export function levelConversation(course: Course, level: number): ConversationScenario | null {
  const lessons = course.units.filter((u) => u.level === level).flatMap((u) => u.lessons);
  const id = lessons.length ? lessons[lessons.length - 1].roleplayId : undefined;
  return (id && course.conversations.find((c) => c.id === id)) || null;
}

/** The lesson a saved session key belongs to ('lesson:w1', or 'lesson:l1-intro:p2' for a part). */
export function lessonIdOfSession(key: string): string | undefined {
  return key.startsWith('lesson:') ? key.slice('lesson:'.length).replace(/:p\d+$/, '') : undefined;
}

/** First run: one card. One tap and the first word plays. */
function Onboarding({ firstLesson }: { firstLesson?: Lesson }) {
  const firstLessonId = firstLesson?.id;
  const settings = useProgress((s) => s.settings);
  const [name, setName] = useState(settings.learnerName);
  const save = () =>
    store.update((s) => ({ ...s, settings: { ...s.settings, learnerName: name.trim(), onboarded: true, genderAsked: false } }));
  const begin = () => {
    save();
    if (!firstLessonId) return;
    try {
      sessionStorage.setItem(AUTOSTART_KEY, firstLessonId);
    } catch {
      /* storage blocked: the lesson opens on its intro screen instead */
    }
    navigate(`/lesson/${firstLessonId}`);
  };
  return (
    <section className="card welcome-card" aria-labelledby="welcome">
      <div className="welcome-leni" aria-hidden>
        {TEACHER.avatar}
      </div>
      <h2 id="welcome" className="sr-only">
        Welcome
      </h2>
      <p>
        Welcome to Leni Urdu Class. I'm Leni — I'll teach you to speak Urdu the way it is really spoken in Pakistan, a few words at a time. What should I call you?
      </p>
      {firstLesson && (
        <p className="lp-first">
          Your first lesson: {plural(firstLesson.phrases.length, firstLesson.kind === 'words' ? 'word' : 'phrase')}, about 2 minutes.
        </p>
      )}
      <label>
        <span className="sr-only">Your first name (optional)</span>
        <input
          className="search"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && begin()}
          placeholder="Your first name (optional)"
          autoComplete="given-name"
          maxLength={30}
        />
      </label>
      <button className="btn primary block" onClick={begin}>
        Start my first lesson
      </button>
      <button
        className="link-btn"
        onClick={() => {
          save();
          navigate('/test/placement');
        }}
      >
        I already know some Urdu
      </button>
    </section>
  );
}

export function LearnPage() {
  const { course, idx } = useCourse();
  const s = useProgress((st) => st);
  const today = useToday();
  const goal = goalProgress(s, today);
  const streak = practiceStreak(s, today);
  const speakStreak = speakingStreak(s, today);
  const next = nextLesson(s, idx);
  // Items due today (a word taught under several ids counts once), and what Learn offers first.
  const due = dueCount(s, idx, today);
  const reviewNow = Math.min(due, REVIEW_MAX_ITEMS);
  const hero = heroAction(s, course, idx, today);
  const reviewUnit = pendingUnitReview(s, course, idx);
  const nextPart = next ? lessonPartOf(s, next.id) : null;
  const theme = dailyChallengeTheme(course, s, idx, today);
  const challengeIds = (theme?.phraseIds ?? []).filter((id) => idx.phraseById.has(id));
  const challengeDone = (s.dailyChallenge[today] ?? []).filter((id) => challengeIds.includes(id)).length;
  const totalLessons = idx.lessons.length;
  const doneLessons = Object.keys(s.lessons).filter((id) => idx.lessonById.has(id)).length;
  const goalTalk = course.conversations.find((c) => c.id === GOAL_PICKS[s.settings.goal]?.talk);
  // A lesson left part-way: offer to carry on from the same step.
  const paused = peekSession();
  const pausedLesson = paused ? idx.lessonById.get(lessonIdOfSession(paused.key) ?? '') : undefined;

  return (
    <>
      <header className="page-head">
        <div className="brand">
          <span className="brand-mark">
            <IconLogo width={22} height={22} />
          </span>
          Leni Urdu Class
        </div>
        <div className="head-actions">
          <span className="chip amber" title="Practice streak" aria-label={`${streak} day practice streak`}>
            <IconFlame width={16} height={16} /> {streak}
          </span>
          <a className="icon-btn" href={href('/progress')} aria-label="Progress">
            <IconChart />
          </a>
          <a className="icon-btn" href={href('/settings')} aria-label="Settings">
            <IconSettings />
          </a>
        </div>
      </header>

      {!s.settings.onboarded ? (
        <Onboarding firstLesson={idx.lessons[0]} />
      ) : (
        <>
          {pausedLesson && paused && (
            <CardLink to={`/lesson/${pausedLesson.id}`} icon="▶️" accent title={`Continue: ${pausedLesson.title}`} sub={`You stopped at step ${paused.pos + 1} of ${paused.queue.length}`} />
          )}
          {!s.placement && doneLessons < 5 && (
            <CardLink to="/test/placement" icon="📝" title="Already know some Urdu?" sub="Take the placement test to find your level and skip what you know" />
          )}
          <section className="card hero" aria-label="Today">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <strong>Today's goal</strong>
              <span className="small">
                {goal.minutes} / {goal.goal} min {goal.done ? '✓' : ''}
              </span>
            </div>
            <div style={{ margin: '8px 0 14px' }}>
              <ProgressBar value={goal.minutes / goal.goal} label="Daily goal progress" />
            </div>
            {hero.kind === 'review' ? (
              <>
                <div className="small muted">First, before the next lesson</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, margin: '2px 0 0' }}>Words from earlier lessons</div>
                <div className="lp-hero-meta">
                  <span>
                    {plural(hero.count, 'word')} · about 2 minutes
                  </span>
                  {hero.due > hero.count && <span className="ln-more">({hero.due - hero.count} more waiting)</span>}
                </div>
                <div style={{ height: 12 }} />
                <a className="btn accent block" href={href('/practice/review')}>
                  Today's review
                </a>
                {next && (
                  <a className="ln-skip" href={href(`/lesson/${next.id}`)}>
                    Skip to the next lesson
                  </a>
                )}
              </>
            ) : hero.kind === 'unitReview' ? (
              <>
                <div className="small muted">You finished every lesson of this unit</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, margin: '2px 0 0' }}>{hero.unit.title}</div>
                <div className="lp-hero-meta">
                  <span>All its words, mixed · about 3 minutes</span>
                </div>
                <div style={{ height: 12 }} />
                <a className="btn accent block" href={href(`/practice/unit-${hero.unit.id}`)}>
                  Unit review: {hero.unit.title}
                </a>
                {next && (
                  <a className="ln-skip" href={href(`/lesson/${next.id}`)}>
                    Skip to the next lesson
                  </a>
                )}
              </>
            ) : next ? (
              <>
                <div className="small muted">Next lesson · {idx.unitByLesson.get(next.id)?.title}</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 800, margin: '2px 0 0' }}>{next.title}</div>
                {next.kind === 'words' && (
                  <div className="lp-hero-meta">
                    {lessonEmoji(next).length > 0 && (
                      <span className="lp-emoji" aria-hidden>
                        {lessonEmoji(next).join(' ')}
                      </span>
                    )}
                    <span>
                      {plural(next.phrases.length, 'new word')} · about {doneLessons === 0 ? 2 : 3} min
                    </span>
                  </div>
                )}
                {nextPart && (
                  <div className="lp-hero-meta">
                    <span>
                      part {nextPart.part} of {nextPart.of}
                    </span>
                  </div>
                )}
                <div style={{ height: 12 }} />
                <a className="btn accent block" href={href(`/lesson/${next.id}`)}>
                  {doneLessons === 0 && !nextPart ? 'Start your first lesson' : 'Continue learning'}
                </a>
              </>
            ) : (
              <>
                <div style={{ fontSize: '1.15rem', fontWeight: 800, margin: '2px 0 12px' }}>You've finished every lesson!</div>
                <a className="btn accent block" href={href('/talk')}>
                  Practise conversations
                </a>
              </>
            )}
          </section>

          <div className="stat-row" style={{ marginTop: 12 }}>
            <div className="stat">
              <b>{s.xp}</b>
              <span>Total XP</span>
            </div>
            <div className="stat">
              <b>
                {doneLessons}/{totalLessons}
              </b>
              <span>Lessons</span>
            </div>
            <div className="stat">
              <b>{speakStreak}</b>
              <span>Speaking streak</span>
            </div>
          </div>

          {(theme || doneLessons > 0 || due > 0) && <h2>Speak today</h2>}
          {theme && challengeIds.length > 0 && (
            <CardLink
              to="/speak/game/daily"
              icon="⭐"
              accent
              title={`Daily Speaking Challenge: ${theme.title}`}
              sub={challengeDone >= challengeIds.length ? 'Done for today — nice work!' : `${challengeDone}/${challengeIds.length} phrases said aloud`}
            />
          )}
          {doneLessons > 0 && <CardLink to="/speak/repeat" icon="🎙️" title="Repeat after me" sub="Listen to a phrase, then say it" />}
          {goalTalk && conversationUnlocked(goalTalk, s, idx, course) && (
            <CardLink
              to={`/talk/${goalTalk.id}`}
              icon="🎯"
              title={`For your goal: ${GOAL_PICKS[s.settings.goal].label}`}
              sub="A real conversation you'll actually use"
            />
          )}
          {due > 0 && (
            <CardLink
              to="/practice/review"
              icon="🔁"
              title={`Today's review: ${plural(reviewNow, 'word')}`}
              sub={due > reviewNow ? <span className="ln-more">({due - reviewNow} more waiting)</span> : 'A short review keeps words fresh'}
            />
          )}

          <h2 id="course">{course.story?.title ?? 'Course'}</h2>
          {course.story && (
            <p className="small muted" style={{ marginTop: -4 }}>
              {course.story.text}
            </p>
          )}
          {course.levels.map((lvl) => {
            const units = course.units.filter((u) => u.level === lvl.id);
            if (!units.length) return null;
            return (
              <section key={lvl.id} aria-labelledby={`lvl-${lvl.id}`}>
                <div className="level-head">
                  <h2 id={`lvl-${lvl.id}`}>
                    Level {lvl.id}: {lvl.title}
                  </h2>
                </div>
                <p className="small muted" style={{ marginTop: 0 }}>
                  <strong>Speaking goal:</strong> {lvl.speakingGoal}
                </p>
                {units.map((u) => (
                  <div className="card unit" key={u.id}>
                    <ChapterHeader unit={u} />
                    <ul className="lesson-list">
                      {u.lessons.map((l) => {
                        const done = !!s.lessons[l.id];
                        const current = next?.id === l.id;
                        const at = lessonPartOf(s, l.id);
                        const parts = !l.kind ? lessonSittings(l) : 1;
                        const words = l.kind === 'words';
                        const emoji = lessonEmoji(l);
                        return (
                          <li key={l.id}>
                            <a className="lesson-item" href={href(`/lesson/${l.id}`)}>
                              <span className={`lesson-dot ${done ? 'done' : current ? 'current' : ''}${!done && at ? ' ln-part' : ''}`} aria-hidden>
                                {done ? '✓' : at ? `${at.part}/${at.of}` : idx.lessons.indexOf(l) + 1}
                              </span>
                              <span className="grow">
                                <strong>{l.title}</strong>
                                {emoji.length > 0 && (
                                  <span className="lp-emoji" aria-hidden>
                                    {emoji.join(' ')}
                                  </span>
                                )}
                                <div className="small muted">
                                  {done ? (
                                    <span className="lesson-stars" aria-label={`${starsFor(s.lessons[l.id].bestAccuracy)} stars`}>
                                      {'★'.repeat(starsFor(s.lessons[l.id].bestAccuracy))}
                                      {'☆'.repeat(3 - starsFor(s.lessons[l.id].bestAccuracy))}
                                    </span>
                                  ) : words ? (
                                    plural(l.phrases.length, 'word')
                                  ) : (
                                    `${l.phrases.length} phrases`
                                  )}
                                  {done && words ? ` · ${plural(l.phrases.length, 'word')}` : ''}
                                  {at ? ` · part ${at.part} of ${at.of}` : !done && parts > 1 ? ` · ${parts} short parts` : ''}
                                  {current && reviewUnit?.id !== u.id ? ' · up next' : ''}
                                </div>
                              </span>
                              <span className="sr-only">{done ? 'Completed' : at ? 'Started' : current ? 'Next lesson' : 'Not started'}</span>
                            </a>
                          </li>
                        );
                      })}
                      {unitReviewOffered(u, s) && (
                        <li>
                          <a className="lesson-item lp-review" href={href(`/practice/unit-${u.id}`)}>
                            <span className="lesson-dot lp-review-dot" aria-hidden>
                              🔁
                            </span>
                            <span className="grow">
                              <strong>Review: {u.title}</strong>
                              <div className="small muted">
                                Mixed practice with this unit's words
                                {reviewUnit?.id === u.id ? ' · up next' : s.unitReviews?.[u.id] ? ' · done' : ''}
                              </div>
                            </span>
                          </a>
                        </li>
                      )}
                    </ul>
                  </div>
                ))}
                <LevelTalk level={lvl.id} />
              </section>
            );
          })}
          <div className="quiet-links">
            <a className="link-btn" href={href('/start')}>
              Sounds &amp; reading guide
            </a>
          </div>
        </>
      )}
    </>
  );
}

/** The card that closes a level: its conversation, open once the level's last lesson is done. */
function LevelTalk({ level }: { level: number }) {
  const { course, idx } = useCourse();
  const talk = levelConversation(course, level);
  const open = useProgress((s) => (talk ? conversationUnlocked(talk, s, idx, course) : false));
  if (!talk) return null;
  const title = `Level ${level} conversation: ${talk.title}`;
  if (!open) {
    return (
      <div className="ln-level-talk locked">
        <span className="ln-talk-icon" aria-hidden>
          {talk.emoji}
        </span>
        <span className="grow">
          <strong>{title}</strong>
          <div className="small">Finish this level to unlock</div>
        </span>
      </div>
    );
  }
  return (
    <div className="ln-level-talk">
      <CardLink to={`/talk/${talk.id}`} icon={talk.emoji} accent title={title} sub="Use this level's words in a real conversation" />
    </div>
  );
}

/** Lessons and role-plays that matter most for each goal. */
export const GOAL_PICKS: Record<Settings['goal'], { lesson: string; talk: string; label: string }> = {
  family: { lesson: 'l3-family', talk: 'c-relatives', label: 'talking with family' },
  friends: { lesson: 'l6-casual', talk: 'c-friends', label: 'chatting with friends' },
  travel: { lesson: 'l4-directions', talk: 'c-directions', label: 'getting around' },
  work: { lesson: 'l7-phone-work', talk: 'c-phone', label: 'work and phone calls' },
  curious: { lesson: 'l1-greetings', talk: 'c-first-meeting', label: 'first conversations' },
};

function ChapterHeader({ unit }: { unit: Unit }) {
  const host = useCharacter(unit.host);
  const test = useProgress((s) => s.tests[`unit:${unit.id}`]);
  const testOffered = useProgress((s) => unitTestOffered(unit, s));
  return (
    <>
      <div className="chapter">
        <span className="chapter-avatar" aria-hidden>
          {host.avatar}
        </span>
        <div className="grow">
          {unit.chapter && <div className="small" style={{ fontWeight: 800, color: 'var(--primary-strong)' }}>{unit.chapter}</div>}
          <h3 style={{ margin: 0 }}>{unit.title}</h3>
          <div className="small muted">with {host.name}, {host.role}</div>
        </div>
      </div>
      <p className="small" style={{ margin: '0 0 8px' }}>
        {unit.story ?? unit.description}
      </p>
      <div className="row wrap">
        {unit.guide && unit.guide.length > 0 && (
          <a className="btn small" href={href(`/guide/${unit.id}`)}>
            Guidebook
          </a>
        )}
        {(testOffered || test) && (
          <a className="btn small" href={href(`/test/unit/${unit.id}`)}>
            Unit test{test ? ` · best ${Math.round((test.best ?? test.score) * 100)}%` : ''}
          </a>
        )}
        {test && (test.best ?? test.score) >= 0.8 && <span className="chip green">Passed</span>}
      </div>
    </>
  );
}
