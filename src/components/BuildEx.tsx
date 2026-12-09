// Building Blocks screens: the sentence-pattern card, and "say it" (anticipation) practice.
import { useEffect, useRef, useState } from 'react';
import { useName } from '../hooks';
import { displayForm, speechTargets, type Exercise, acceptedRoman } from '../lib/exercises';
import { dateKey } from '../lib/dates';
import { recordSpeaking } from '../lib/progress';
import { ENCOURAGE } from '../lib/teacher';
import { checkTyped, fillSlots } from '../lib/text';
import { audio } from '../services/audio';
import { store, useSettings } from '../state/store';
import { PhraseText, PlayButtons } from './common';
import type { ExApi } from './exercises';
import { IconEye } from './Icons';
import { SpeakPanel } from './SpeakPanel';
import { WordBreakdown } from './WordBreakdown';

type Of<K extends Exercise['kind']> = Extract<Exercise, { kind: K }>;

/** Shows a frame like "Mujhe ___ chahiye" with the gap highlighted. */
function Frame({ text, dir }: { text: string; dir: 'ltr' | 'rtl' }) {
  const parts = text.split('___');
  return (
    <span dir={dir}>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && <span className="slot-box">…</span>}
        </span>
      ))}
    </span>
  );
}

export function PatternCard({ ex, api }: { ex: Of<'pattern'>; api: ExApi }) {
  const name = useName();
  const settings = useSettings();
  useEffect(() => api.setCheck(null), []); // eslint-disable-line
  const p = ex.pattern;
  return (
    <div data-kind="pattern">
      <div className="ex-kicker">Sentence pattern</div>
      <h2 className="ex-title">{p.title}</h2>
      <div className="pattern-card">
        <div className="roman" lang="ur-Latn" style={{ fontSize: '1.5rem' }}>
          <Frame text={p.frame.roman} dir="ltr" />
        </div>
        {settings.showUrdu && (
          <div className="urdu" lang="ur" style={{ fontSize: '1.5rem' }}>
            <Frame text={p.frame.urdu} dir="rtl" />
          </div>
        )}
        <div className="en">
          <Frame text={p.frame.en} dir="ltr" />
        </div>
        {p.literal && (
          <div className="small" style={{ marginTop: 6 }}>
            Word for word: <em>{p.literal}</em>
          </div>
        )}
      </div>
      <p style={{ marginTop: 14 }}>{p.explain}</p>
      {ex.examples.map((b) => {
        const f = displayForm(b, settings.learnerGender, name);
        return (
          <div key={b.id} className="tip-example">
            <PhraseText roman={f.roman} urdu={f.urdu} en={fillSlots(b.en, name)} show={{ en: true, roman: true }} />
            <div style={{ marginTop: 6 }}>
              <PlayButtons item={{ urdu: f.urdu, audio: b.audio, voice: 'leni' }} compact />
            </div>
            <WordBreakdown urdu={f.urdu} />
          </div>
        );
      })}
    </div>
  );
}

export function SayEx({ ex, api }: { ex: Of<'say'>; api: ExApi }) {
  const name = useName();
  const settings = useSettings();
  const [revealed, setRevealed] = useState(false);
  // A sentence the learner has never built comes with its words already showing.
  const [hint, setHint] = useState(!!ex.hintOpen);
  const [tools, setTools] = useState(false);
  const micTried = useRef(false);
  const [typed, setTyped] = useState('');
  const [recognized, setRecognized] = useState(false);
  const [typedResult, setTypedResult] = useState<null | 'correct' | 'close' | 'wrong'>(null);
  const [almost, setAlmost] = useState<string | null>(null);
  const almostUsed = useRef(false);
  useEffect(() => api.setCheck(null), []); // eslint-disable-line
  const p = ex.phrase;
  const f = displayForm(p, settings.learnerGender, name);
  // Ask, pause, confirm: the learner says it first, then Leni says it once.
  const reveal = () => {
    setRevealed(true);
    void audio.play({ urdu: f.urdu, audio: p.audio, voice: 'leni' });
  };
  // Saying it and checking yourself is a speaking attempt: it counts for the day and for this
  // phrase (no extra XP, the step itself earns that). The mic already logs its own attempts.
  const selfCheck = (good: boolean) => {
    if (!api.test && !micTried.current) {
      store.update((s) => recordSpeaking(s, { key: p.id, label: f.roman, outcome: good ? 'self-good' : 'self-retry', usedRecognition: false, noXp: true }, dateKey()).state);
    }
    api.answer(good);
  };
  const checkTypedAnswer = () => {
    const r = checkTyped(typed, acceptedRoman(p));
    // One "almost" per item, as when typing a translation.
    if (r.status === 'close' && !almostUsed.current) {
      almostUsed.current = true;
      setAlmost(r.hint ?? 'Almost.');
      return;
    }
    setTypedResult(r.status);
    reveal();
    api.answer(r.status === 'correct', { hint: r.hint, correctAnswer: <span lang="ur-Latn">{f.roman}</span> });
  };

  return (
    <div data-kind="say">
      <div className="ex-kicker">Say it in Urdu</div>
      <h2 className="ex-title">
        How would you say: <span className="say-prompt">"{fillSlots(p.en, name)}"</span>
      </h2>
      {!revealed && (
        <>
          {ex.hintWords.length > 0 &&
            (hint ? (
              <div className="row wrap" style={{ marginBottom: 10 }} aria-label="Words you need">
                {ex.hintWords.map((w, i) => (
                  <span key={i} className="chip teal" lang="ur-Latn">
                    {w}
                  </span>
                ))}
              </div>
            ) : (
              <button className="btn small ghost" onClick={() => setHint(true)}>
                <IconEye /> Show me the words I need
              </button>
            ))}
          <button className="btn primary block say-main" onClick={reveal}>
            I've said it — show me
          </button>
          <button className="btn small ghost say-tools-toggle" aria-expanded={tools} onClick={() => setTools(!tools)}>
            {tools ? 'Hide the mic and typing' : 'Check with mic or typing'}
          </button>
          {tools && (
            <div className="say-tools">
              <SpeakPanel
                phraseKey={p.id}
                label={f.roman}
                targets={speechTargets(p)}
                model={null}
                showModelButtons={false}
                name={name}
                hideExpected
                prompt="Say it out loud:"
                onAttempt={(r) => {
                  api.noteAttempt(r);
                  if (r.outcome !== 'error') micTried.current = true;
                  if (r.outcome === 'match') {
                    setRecognized(true);
                    reveal();
                  }
                }}
              />
              <div className="row" style={{ marginTop: 10 }}>
                <label className="sr-only" htmlFor={`type-${ex.id}`}>
                  Or type it in Roman Urdu
                </label>
                <input
                  id={`type-${ex.id}`}
                  className="search grow"
                  lang="ur-Latn"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="…or type it in Roman Urdu"
                  value={typed}
                  onChange={(e) => {
                    setTyped(e.target.value);
                    setAlmost(null);
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && typed.trim() && checkTypedAnswer()}
                />
                {typed.trim() && (
                  <button className="btn" onClick={checkTypedAnswer}>
                    Check
                  </button>
                )}
              </div>
              {almost && (
                <p className="banner" role="status">
                  {almost} Try once more.
                </p>
              )}
            </div>
          )}
        </>
      )}
      {revealed && (
        <div className="phrase-card" style={{ marginTop: 6 }}>
          {recognized && <p className="small">✅ We recognized your answer.</p>}
          <PhraseText roman={f.roman} urdu={f.urdu} en={fillSlots(p.en, name)} show={{ en: true, roman: true }} size="lg" />
          <div style={{ marginTop: 8 }}>
            <PlayButtons item={{ urdu: f.urdu, audio: p.audio, voice: 'leni' }} compact />
          </div>
          <WordBreakdown urdu={f.urdu} />
          {p.note && <div className="note">{p.note}</div>}
          {!api.locked && typedResult === null && (
            <>
              <p style={{ fontWeight: 800, margin: '14px 0 6px' }}>Did you get it?</p>
              <div className="grid-2">
                <button
                  className="btn"
                  onClick={() => {
                    // Leni's encouragement is spoken here, and only here.
                    void audio.play({ urdu: ENCOURAGE.urdu, voice: 'leni' });
                    selfCheck(false);
                  }}
                >
                  Not yet
                </button>
                <button className="btn primary" onClick={() => selfCheck(true)}>
                  Got it
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
