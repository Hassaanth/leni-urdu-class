// A lesson's conversation. "listen": hear it all first (words hidden until asked for).
// "speak": the learner plays their part, line by line; after each line Leni plays it once.
import { useEffect, useRef, useState } from 'react';
import { useName } from '../hooks';
import { forGender, type Exercise } from '../lib/exercises';
import { LINES, pick, TEACHER } from '../lib/teacher';
import { fillSlots } from '../lib/text';
import { audio } from '../services/audio';
import { useSettings } from '../state/store';
import type { DialogueTurn } from '../types';
import { PhraseText } from './common';
import type { ExApi } from './exercises';
import { IconEye, IconPlay } from './Icons';
import { SpeakPanel } from './SpeakPanel';
import { WordBreakdown } from './WordBreakdown';

type Of = Extract<Exercise, { kind: 'dialogue' }>;

export function DialogueEx({ ex, api }: { ex: Of; api: ExApi }) {
  const settings = useSettings();
  const name = useName();
  const d = ex.dialogue;
  const fem = settings.learnerGender === 'feminine';
  // Lines addressed to a woman and lines she says both change (contract K2).
  const form = (l: DialogueTurn) => {
    const base = forGender(l, fem);
    return { roman: fillSlots(base.roman, name), urdu: fillSlots(base.urdu, name), en: fillSlots(l.en, name) };
  };
  // The other person speaks in their own voice; Leni models the learner's lines.
  const voiceOf = (l: DialogueTurn) => (l.who === 'them' ? (d.partner.character ?? api.host) : 'leni');
  useEffect(() => api.setCheck(null), []); // eslint-disable-line

  return ex.mode === 'listen' ? <ListenAll ex={ex} form={form} voiceOf={voiceOf} /> : <SpeakPart ex={ex} api={api} form={form} voiceOf={voiceOf} name={name} />;
}

interface Helpers {
  form: (l: DialogueTurn) => { roman: string; urdu: string; en: string };
  voiceOf: (l: DialogueTurn) => string | undefined;
}

function ListenAll({ ex, form, voiceOf }: { ex: Of } & Helpers) {
  const d = ex.dialogue;
  // Everyone hears it before seeing it.
  const [showText, setShowText] = useState(false);
  const [showEn, setShowEn] = useState(false);
  const [playing, setPlaying] = useState<number | null>(null);
  const stop = useRef(false);
  useEffect(() => () => void (stop.current = true), []);
  const playAll = async () => {
    stop.current = false;
    for (let i = 0; i < d.lines.length; i++) {
      if (stop.current) break;
      setPlaying(i);
      const r = await audio.play({ urdu: form(d.lines[i]).urdu, voice: voiceOf(d.lines[i]) });
      if (r !== 'played') break;
      await new Promise((res) => setTimeout(res, 350));
    }
    if (!stop.current) setPlaying(null);
  };
  return (
    <div data-kind="dialogue">
      <div className="ex-kicker">Listen to a real conversation</div>
      <h2 className="ex-title">{d.title}</h2>
      <div className="row wrap" style={{ marginBottom: 12 }}>
        <button className="btn primary" onClick={playAll} disabled={playing !== null}>
          <IconPlay /> {playing === null ? 'Play the conversation' : 'Playing…'}
        </button>
        {!showText && (
          <button className="btn" onClick={() => setShowText(true)}>
            <IconEye /> Show the words
          </button>
        )}
        {showText && (
          <button className="btn small ghost" aria-pressed={showEn} onClick={() => setShowEn(!showEn)}>
            {showEn ? 'Hide' : 'Show'} English
          </button>
        )}
      </div>
      <div className="dialogue">
        {d.lines.map((l, i) => {
          const f = form(l);
          return (
            <button
              key={i}
              className={`bubble ${l.who === 'you' ? 'me' : 'them'} ${playing === i ? 'speaking' : ''}`}
              style={{ textAlign: 'left', font: 'inherit', cursor: 'pointer' }}
              onClick={() => void audio.play({ urdu: f.urdu, voice: voiceOf(l) })}
              aria-label={`Play line ${i + 1}`}
            >
              <div className="who">{l.who === 'you' ? 'You' : d.partner.name} 🔊</div>
              {showText ? <PhraseText roman={f.roman} urdu={f.urdu} en={showEn ? f.en : undefined} show={{ en: showEn, roman: true }} /> : <span className="muted">· · ·</span>}
            </button>
          );
        })}
      </div>
      <p className="small muted">Tap any line to hear it again. You'll learn these phrases one by one next.</p>
    </div>
  );
}

function SpeakPart({ ex, api, form, voiceOf, name }: { ex: Of; api: ExApi; name: string } & Helpers) {
  const d = ex.dialogue;
  const [step, setStep] = useState(0);
  const [hint, setHint] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const spoken = useRef(0);
  const line = d.lines[step];
  const done = step >= d.lines.length;
  const youLines = d.lines.filter((l) => l.who === 'you').length;
  // Partner lines play automatically and move on.
  useEffect(() => {
    if (!line || line.who !== 'them') return;
    let cancelled = false;
    void audio.play({ urdu: form(line).urdu, voice: voiceOf(line) }).then(() => {
      if (!cancelled) setTimeout(() => !cancelled && setStep((s) => s + 1), 400);
    });
    return () => {
      cancelled = true;
    };
  }, [step]); // eslint-disable-line
  useEffect(() => {
    setHint(false);
    setRevealed(false);
  }, [step]);
  useEffect(() => {
    if (done) api.finished?.();
  }, [done]); // eslint-disable-line

  // After the learner has said (or skipped) their line, Leni plays it once.
  // Idempotent per line: a late recognition result (captured before the reveal) must not replay it.
  const revealedAt = useRef(-1);
  const show = (said: boolean) => {
    if (revealed || revealedAt.current === step) return;
    revealedAt.current = step;
    if (said) spoken.current++;
    setRevealed(true);
    void audio.play({ urdu: form(line).urdu, voice: 'leni' });
  };

  return (
    <div data-kind="dialogue">
      <div className="ex-kicker">Your turn to talk</div>
      <h2 className="ex-title">{d.title}</h2>
      <div className="dialogue">
        {d.lines.slice(0, Math.min(step + 1, d.lines.length)).map((l, i) => {
          const f = form(l);
          const current = i === step;
          if (l.who === 'you' && current && !revealed) {
            return (
              <div key={i} className="bubble me" style={{ maxWidth: '100%' }}>
                <div className="who">You — say:</div>
                <div style={{ fontWeight: 800 }}>{f.en}</div>
                {hint ? (
                  <PhraseText roman={f.roman} urdu={f.urdu} show={{ roman: true }} size="sm" />
                ) : (
                  <button className="btn small ghost" onClick={() => setHint(true)}>
                    <IconEye /> Need a hint?
                  </button>
                )}
              </div>
            );
          }
          return (
            <div key={i} className={`bubble ${l.who === 'you' ? 'me' : 'them'}`}>
              <div className="who">{l.who === 'you' ? 'You' : d.partner.name}</div>
              <PhraseText roman={f.roman} urdu={f.urdu} en={f.en} size="sm" />
            </div>
          );
        })}
      </div>
      {/* The panel stays for the whole turn so the learner can play back their
          recording (iPhone) or read what was heard (Android/desktop). */}
      {!done && line.who === 'you' && (
        <SpeakPanel
          key={step}
          phraseKey={`${ex.id}#${step}`}
          label={form(line).roman}
          targets={[line, ...(line.f ? [line.f] : [])].map((t) => ({ roman: fillSlots(t.roman, name), urdu: fillSlots(t.urdu, name) }))}
          model={{ urdu: form(line).urdu, voice: 'leni' }}
          showModelButtons={hint}
          name={name}
          hideExpected={!hint}
          onAttempt={(r) => {
            api.noteAttempt(r);
            if (r.outcome !== 'error') show(true);
          }}
        />
      )}
      {!done && line.who === 'you' && !revealed && (
        <>
          <button className="btn primary block" style={{ marginTop: 10 }} onClick={() => show(true)}>
            I've said it — show me
          </button>
          <button className="btn small ghost block" style={{ marginTop: 6 }} onClick={() => show(false)}>
            Skip this line
          </button>
        </>
      )}
      {!done && line.who === 'you' && revealed && (
        <>
          <div className="leni-says">
            <span className="t-avatar" aria-hidden>
              {TEACHER.avatar}
            </span>
            <p className="small">
              <span className="sr-only">{TEACHER.name} says: </span>
              {pick(LINES.lineReaction, step, ex.id)}
            </p>
          </div>
          <WordBreakdown urdu={form(line).urdu} label="Words in your line (tap to hear)" />
          <button className="btn primary block" style={{ marginTop: 10 }} onClick={() => setStep(step + 1)}>
            Continue
          </button>
        </>
      )}
      {done &&
        (youLines > 0 && spoken.current === 0 ? (
          <div className="result-card" role="status">
            <div className="r-title">You listened to the whole conversation. Next time, try saying your lines out loud.</div>
          </div>
        ) : (
          <div className="result-card match" role="status">
            <div className="r-title">You just had a whole conversation in Urdu. 🎉</div>
            <p className="small">That's exactly how real speaking practice works: listen, understand, reply.</p>
          </div>
        ))}
    </div>
  );
}
