import type { ReactNode } from 'react';
import { CardLink, PageHead } from '../components/common';
import { conversationHint, conversationUnlocked } from '../lib/unlock';
import { tutorConfigured } from '../services/tutor';
import { useCourse } from '../state/course';
import { useProgress } from '../state/store';

/** Something not taught yet: greyed, not tappable, with what opens it. */
export function LockedItem({ icon, title, hint }: { icon: ReactNode; title: string; hint: string }) {
  return (
    <div className="locked-item" aria-disabled="true">
      <span className="icon-bubble" aria-hidden>
        {icon}
      </span>
      <span className="grow">
        <strong>{title}</strong>
        <div className="small">🔒 {hint}</div>
      </span>
    </div>
  );
}

export function ConversationsPage() {
  const { course, idx } = useCourse();
  const state = useProgress((s) => s);
  const done = state.conversations;
  return (
    <>
      <PageHead title="Conversations" />
      <p className="muted">Role-play real situations. Listen to each line, then choose or say your reply. The conversation changes with what you say.</p>
      {course.levels.map((lvl) => {
        const list = course.conversations.filter((c) => c.level === lvl.id);
        if (!list.length) return null;
        return (
          <section key={lvl.id}>
            <h2>
              Level {lvl.id}: {lvl.title}
            </h2>
            {list.map((c) =>
              conversationUnlocked(c, state, idx, course) || done[c.id] ? (
                <CardLink
                  key={c.id}
                  to={`/talk/${c.id}`}
                  icon={c.emoji}
                  title={c.title}
                  sub={c.goal}
                  right={done[c.id] ? <span className="chip green">✓ {done[c.id].times}×</span> : undefined}
                />
              ) : (
                <LockedItem key={c.id} icon={c.emoji} title={c.title} hint={conversationHint(c, state, idx, course)} />
              ),
            )}
          </section>
        );
      })}
      {tutorConfigured() && (
        <>
          <h2>AI conversation tutor</h2>
          <CardLink to="/talk/tutor" icon="🤖" title="Free conversation with a tutor" sub="Connected to your tutor server" />
        </>
      )}
    </>
  );
}
