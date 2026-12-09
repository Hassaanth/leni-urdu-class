// One component per exercise type. All share the ExApi contract with SessionRunner.
import '../play.css';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAudioState, useName } from '../hooks';
import { displayForm, forGender, matchColumns, speechTargets, type Exercise } from '../lib/exercises';
import { lookupWord } from '../lib/lexicon';
import { checkTyped, fillSlots, urduTokens } from '../lib/text';
import { audio, type Playable } from '../services/audio';
import { sfx } from '../services/sfx';
import { store, useSettings } from '../state/store';
import type { Phrase } from '../types';
import { PhraseText, PlayButtons } from './common';
import { IconEye, IconPlay } from './Icons';
import { SpeakPanel, type AttemptResult } from './SpeakPanel';
import { WordBreakdown } from './WordBreakdown';
import { DialogueEx } from './DialogueEx';
import { PatternCard, SayEx } from './BuildEx';
import { TEACHER } from '../lib/teacher';
import { ListenTapEx } from './play/ListenTapEx';
import { RomanHint, useLexicon } from './play/RomanHint';
import { SpeakerBubble } from './play/SpeakerBubble';
import { TapMeaningEx } from './play/TapMeaningEx';
import { TileBank } from './play/TileBank';

export interface Feedback {
  correctAnswer?: ReactNode;
  explain?: string;
  hint?: string;
  /** What the learner picked, so Leni can say what it actually means. */
  chosen?: { roman?: string; en?: string };
  /** The right answer, spoken by Leni straight after a wrong answer. */
  say?: Playable;
  /** The English of what was heard or built (shown as 'Meaning: ...' on a correct answer). */
  meaning?: string;
  /** A new word worked out correctly: shown as a reveal block in the feedback sheet. */
  reveal?: { emoji?: string; roman: string; urdu: string; en: string; audio?: string };
}

export interface ExApi {
  locked: boolean;
  answer(correct: boolean, fb?: Feedback, opts?: { requeue?: boolean }): void;
  setCheck(fn: (() => void) | null): void;
  /** Speaking exercises report attempts so the footer can say "Continue" instead of "Skip". */
  noteAttempt(r: AttemptResult): void;
  /** A multi-step exercise (a conversation) reports that the learner reached its end. */
  finished?(): void;
  /** Character of this lesson: their voice speaks listening checks, dialogue and context lines. */
  host?: string;
  /** Leni's bubble already shows the phrase's note as her tip, so the card leaves it out. */
  noteInBubble?: boolean;
  /** Tap the pairs: the phrases of a wrong pair, remembered for review (never fails the exercise). */
  slip?(phraseIds: string[]): void;
  /** A placement or unit test: no hints (no "Show text" while audio can play, no "try once more"). */
  test?: boolean;
}

/** The learner's verb endings and whether lines should use their feminine form. */
export function useFem() {
  return useSettings().learnerGender === 'feminine';
}

type Of<K extends Exercise['kind']> = Extract<Exercise, { kind: K }>;

function Kicker({ children }: { children: ReactNode }) {
  return <div className="ex-kicker">{children}</div>;
}

function useGender() {
  return useSettings().learnerGender;
}

// ---------- Intro (new phrase) ----------

export function IntroCard({ ex, api }: { ex: Of<'intro'>; api?: ExApi }) {
  const name = useName();
  const gender = useGender();
  const settings = useSettings();
  const p = ex.phrase;
  const f = displayForm(p, gender, name);
  const [nameDraft, setNameDraft] = useState(settings.learnerName);
  return (
    <div data-kind="intro">
      <Kicker>{p.kind === 'word' ? 'New word' : 'New phrase'}</Kicker>
      <div className="phrase-card">
        {p.emoji && (
          <div className="word-pic" aria-hidden>
            {p.emoji}
          </div>
        )}
        <PhraseText roman={f.roman} urdu={f.urdu} en={fillSlots(p.en, name)} show={{ en: true, roman: true }} size="lg" />
        <div style={{ marginTop: 12 }}>
          <PlayButtons item={{ urdu: f.urdu, audio: p.audio, voice: 'leni' }} autoPlay />
        </div>
        {p.literal && (
          <p className="small muted" style={{ marginTop: 10 }}>
            Word for word: <em>{p.literal}</em>
          </p>
        )}
        {p.note && !api?.noteInBubble && <div className="note">{p.note}</div>}
        {p.genderVariants && <GenderBox phrase={p} name={name} />}
        <WordBreakdown urdu={f.urdu} />
        {p.slot === 'name' && (
          <div className="gender-box">
            <label htmlFor={`name-${p.id}`} style={{ fontWeight: 700 }}>
              Practise with your own name
            </label>
            <div className="row" style={{ marginTop: 6 }}>
              <input
                id={`name-${p.id}`}
                className="search"
                value={nameDraft}
                maxLength={30}
                placeholder="Your name"
                autoComplete="given-name"
                onChange={(e) => setNameDraft(e.target.value)}
              />
              <button className="btn" onClick={() => store.update((s) => ({ ...s, settings: { ...s.settings, learnerName: nameDraft.trim() } }))}>
                Use
              </button>
            </div>
            <p className="small muted" style={{ marginTop: 6 }}>
              Saved on this device only. The model voice may pronounce non-Urdu names oddly.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export function GenderBox({ phrase, name }: { phrase: Phrase; name: string }) {
  const g = phrase.genderVariants!;
  return (
    <div className="gender-box">
      <strong>{g.by === 'speaker' ? 'Men and women say this differently' : 'Changes with who you mean'}</strong>
      <div className="forms">
        <div>
          <div className="small muted">{g.by === 'speaker' ? 'Male speaker' : 'Masculine'}</div>
          <div className="roman" lang="ur-Latn">
            {fillSlots(g.masculine.roman, name)}
          </div>
          <div className="urdu" lang="ur" dir="rtl" style={{ fontSize: '1rem' }}>
            {fillSlots(g.masculine.urdu, name)}
          </div>
        </div>
        <div>
          <div className="small muted">{g.by === 'speaker' ? 'Female speaker' : 'Feminine'}</div>
          <div className="roman" lang="ur-Latn">
            {fillSlots(g.feminine.roman, name)}
          </div>
          <div className="urdu" lang="ur" dir="rtl" style={{ fontSize: '1rem' }}>
            {fillSlots(g.feminine.urdu, name)}
          </div>
        </div>
      </div>
      <p className="small" style={{ margin: '8px 0 0' }}>
        {g.explain}
      </p>
    </div>
  );
}

// ---------- Multiple choice ----------

export function McqEx({ ex, api }: { ex: Of<'mcq'>; api: ExApi }) {
  const [sel, setSel] = useState<number | null>(null);
  const name = useName();
  const gender = useGender();
  const pictures = ex.options.some((o) => o.emoji);
  // "How do you say ...?": Roman options (not picture cards) say their own word when tapped.
  const speaks = ex.optionsAreRoman && !pictures;
  useEffect(() => {
    api.setCheck(
      sel === null
        ? null
        : () => {
            const right = ex.options[ex.answer];
            const picked = ex.options[sel];
            const target = ex.phrase ? displayForm(ex.phrase, gender, name) : null;
            const ok = sel === ex.answer;
            api.answer(ok, {
              correctAnswer: ex.optionsAreRoman || !right.roman ? right.label : `${right.roman} = ${right.label}`,
              explain: ex.explain,
              chosen: { roman: picked.roman, en: picked.en },
              say: target ? { urdu: target.urdu, audio: ex.phrase!.audio, voice: 'leni' } : right.urdu ? { urdu: right.urdu, voice: 'leni' } : undefined,
              ...(ok && ex.isNew && ex.phrase && target
                ? { reveal: { emoji: ex.phrase.emoji, roman: target.roman, urdu: target.urdu, en: fillSlots(ex.phrase.en, name), audio: ex.phrase.audio } }
                : {}),
              ...(ok && speaks && right.en ? { meaning: right.en } : {}),
            });
          },
    );
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps
  const promptForm = ex.promptPhrase ? displayForm(ex.promptPhrase, gender, name) : null;
  const choose = (i: number) => {
    setSel(i);
    const u = ex.options[i].urdu;
    if (speaks && u) void audio.play({ urdu: u, voice: 'leni' });
  };
  const options = (
    <div className={`options ${pictures ? 'picture-grid pl-cards' : ''}`} role="group" aria-label="Answer options">
      {ex.options.map((o, i) => (
        <button
          key={i}
          className={`option ${o.emoji ? 'picture pl-card' : ''} ${api.locked && i === ex.answer ? 'is-correct' : ''} ${api.locked && sel === i && i !== ex.answer ? 'is-wrong' : ''}`}
          aria-pressed={sel === i}
          disabled={api.locked}
          onClick={() => choose(i)}
        >
          {o.emoji && (
            <span className="pic" aria-hidden>
              {o.emoji}
            </span>
          )}
          <span className={ex.optionsAreRoman ? 'roman' : 'pl-caption'} lang={ex.optionsAreRoman ? 'ur-Latn' : 'en'}>
            {o.label}
          </span>
          {o.urdu && ex.optionsAreRoman && <OptionUrdu urdu={o.urdu} />}
        </button>
      ))}
    </div>
  );

  if (ex.isNew && ex.phrase && promptForm) {
    // A new word, worked out from the words already known: the host says it, the cards are pictures.
    return (
      <div data-kind="mcq" className="pl-ex pl-new">
        <Kicker>New word</Kicker>
        <SpeakerBubble item={{ urdu: promptForm.urdu, roman: promptForm.roman, audio: ex.phrase.audio, voice: api.host }} character={api.host} autoPlay label="Play the word">
          <div className="pl-new-word roman" lang="ur-Latn">
            {promptForm.roman}
          </div>
          <OptionUrdu urdu={promptForm.urdu} className="pl-new-urdu" />
        </SpeakerBubble>
        <h2 className="ex-title pl-q">{ex.prompt}</h2>
        {options}
      </div>
    );
  }

  return (
    <div data-kind="mcq">
      <Kicker>{speaks ? 'How do you say it?' : 'Choose the answer'}</Kicker>
      <h2 className="ex-title">{ex.prompt}</h2>
      {promptForm && (
        <div className="phrase-card" style={{ marginBottom: 16 }}>
          <PhraseText roman={promptForm.roman} urdu={promptForm.urdu} show={{ roman: true }} />
          <div style={{ marginTop: 8 }}>
            <PlayButtons item={{ urdu: promptForm.urdu, audio: ex.promptPhrase!.audio }} compact />
          </div>
        </div>
      )}
      {speaks && <p className="small muted pl-sub">Tap an answer to hear it.</p>}
      {options}
    </div>
  );
}

function OptionUrdu({ urdu, className = '' }: { urdu: string; className?: string }) {
  const s = useSettings();
  if (!s.showUrdu) return null;
  return (
    <span className={`urdu ${className}`} lang="ur" dir="rtl">
      {urdu}
    </span>
  );
}

/** Urdu script under a line, when the learner has it switched on. */
function ShowUrdu({ urdu }: { urdu: string }) {
  const s = useSettings();
  if (!s.showUrdu) return null;
  return (
    <div className="urdu pl-line-urdu" lang="ur" dir="rtl">
      {urdu}
    </div>
  );
}

// ---------- Listening ----------

export function ListenEx({ ex, api }: { ex: Of<'listen'>; api: ExApi }) {
  const [sel, setSel] = useState<number | null>(null);
  const [reveal, setReveal] = useState(false);
  const name = useName();
  const gender = useGender();
  const f = displayForm(ex.phrase, gender, name);
  // Listening checks use the lesson character's voice, for variety; Leni says the answer after a mistake.
  const item = useMemo(() => ({ urdu: f.urdu, audio: ex.phrase.audio, voice: api.host }), [f.urdu, ex.phrase.audio, api.host]);
  const source = audio.sourceFor(item);
  const pictures = !!ex.optionEmoji && ex.optionEmoji.length === ex.options.length;
  useAudioState(); // the source can change once the voice files index has loaded
  useEffect(() => {
    api.setCheck(
      sel === null
        ? null
        : () =>
            api.answer(sel === ex.answer, {
              correctAnswer: (
                <>
                  <span lang="ur-Latn" className="roman">
                    {f.roman}
                  </span>{' '}
                  = {ex.options[ex.answer]}
                </>
              ),
              chosen: { roman: ex.optionRoman?.[sel], en: ex.options[sel] },
              say: { urdu: f.urdu, audio: ex.phrase.audio, voice: 'leni' },
              ...(sel === ex.answer && pictures ? { meaning: ex.options[ex.answer] } : {}),
            }),
    );
  }, [sel]); // eslint-disable-line react-hooks/exhaustive-deps

  if (pictures) {
    // Hear and pick: big speaker, picture cards with English captions (the cards never speak).
    const showWord = reveal || api.locked || source === 'none';
    return (
      <div data-kind="listen" className="pl-ex">
        <Kicker>Listen and pick</Kicker>
        <SpeakerBubble item={item} character={api.host} autoPlay big label="Play the word">
          {showWord && <PhraseText roman={f.roman} urdu={f.urdu} show={{ en: false, roman: true }} />}
        </SpeakerBubble>
        {!showWord && !api.test && (
          <button className="pl-link" onClick={() => setReveal(true)}>
            Can't listen now? Show the word
          </button>
        )}
        <h2 className="ex-title pl-q">Which picture did you hear?</h2>
        <div className="options picture-grid pl-cards" role="group" aria-label="Picture options">
          {ex.options.map((o, i) => (
            <button
              key={i}
              className={`option picture pl-card ${api.locked && i === ex.answer ? 'is-correct' : ''} ${api.locked && sel === i && i !== ex.answer ? 'is-wrong' : ''}`}
              aria-pressed={sel === i}
              disabled={api.locked}
              onClick={() => setSel(i)}
            >
              <span className="pic" aria-hidden>
                {ex.optionEmoji![i]}
              </span>
              <span className="pl-caption">{o}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div data-kind="listen">
      <Kicker>Listening</Kicker>
      <h2 className="ex-title">What do you hear?</h2>
      {source !== 'none' ? (
        <div className="phrase-card center" style={{ marginBottom: 16 }}>
          <PlayButtons item={item} autoPlay />
          {(reveal || api.locked) && (
            <div style={{ marginTop: 10 }}>
              <PhraseText roman={f.roman} urdu={f.urdu} show={{ en: false }} />
            </div>
          )}
          {!reveal && !api.locked && !api.test && (
            <button className="btn small ghost" style={{ marginTop: 8 }} onClick={() => setReveal(true)}>
              <IconEye /> Show text
            </button>
          )}
        </div>
      ) : (
        <div className="phrase-card" style={{ marginBottom: 16 }}>
          <p className="small muted">No Urdu voice is available on this device, so read it instead:</p>
          <PhraseText roman={f.roman} urdu={f.urdu} show={{ en: false, roman: true }} />
        </div>
      )}
      <div className="options" role="group" aria-label="Meaning options">
        {ex.options.map((o, i) => (
          <button
            key={i}
            className={`option ${api.locked && i === ex.answer ? 'is-correct' : ''} ${api.locked && sel === i && i !== ex.answer ? 'is-wrong' : ''}`}
            aria-pressed={sel === i}
            disabled={api.locked}
            onClick={() => setSel(i)}
          >
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- Tap the pairs ----------

type Side = 'en' | 'ur';

export function MatchEx({ ex, api }: { ex: Of<'match'>; api: ExApi }) {
  const { left, right } = useMemo(() => matchColumns(ex.pairs, ex.id), [ex]);
  const [pick, setPick] = useState<{ side: Side; id: string } | null>(null);
  const [matched, setMatched] = useState<string[]>([]);
  const [flash, setFlash] = useState<string | null>(null);
  const [shake, setShake] = useState<{ en: string; ur: string } | null>(null);
  const slips = useRef(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const lex = useLexicon();
  useEffect(() => api.setCheck(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const later = (fn: () => void, ms: number) => timers.current.push(setTimeout(fn, ms));

  const tap = (side: Side, id: string) => {
    if (api.locked || matched.includes(id)) return;
    const p = ex.pairs.find((x) => x.phraseId === id);
    if (side === 'ur') {
      const u = p?.urdu ?? (p ? lookupWord(lex, p.roman)?.urdu : undefined);
      if (u) void audio.play({ urdu: u, voice: 'leni' });
      else sfx.tap();
    } else sfx.tap();
    // Nothing picked, or another tile in the same column: (re)select. The same tile again: let go.
    if (!pick || pick.side === side) {
      setPick(pick && pick.side === side && pick.id === id ? null : { side, id });
      return;
    }
    const en = side === 'en' ? id : pick.id;
    const ur = side === 'ur' ? id : pick.id;
    setPick(null);
    if (en === ur) {
      const next = [...matched, id];
      setMatched(next);
      setFlash(id);
      sfx.pair();
      later(() => setFlash((f) => (f === id ? null : f)), 350);
      if (next.length === ex.pairs.length) {
        const n = slips.current;
        api.answer(true, {
          explain: n ? `${n} slip${n > 1 ? 's' : ''} along the way. I'll bring ${n > 1 ? 'those words' : 'that word'} back soon.` : 'All pairs matched first time!',
        });
      }
    } else {
      // A wrong pair never fails the exercise: both tiles shake and the words are kept for review.
      slips.current++;
      setShake({ en, ur });
      later(() => setShake(null), 320);
      api.slip?.([pick.id, id]);
    }
  };

  const tile = (p: (typeof ex.pairs)[number], side: Side) => {
    const done = matched.includes(p.phraseId);
    const picked = pick?.side === side && pick.id === p.phraseId;
    const shaking = shake && shake[side] === p.phraseId;
    return (
      <button
        key={`${side}-${p.phraseId}`}
        className={`pl-match ${side === 'ur' ? 'pl-match-ur' : ''} ${picked ? 'pl-picked' : ''} ${done ? 'pl-done' : ''} ${flash === p.phraseId ? 'pl-ok' : ''} ${shaking ? 'pl-shake' : ''}`}
        data-side={side}
        data-pair={p.phraseId}
        aria-pressed={picked}
        disabled={done || api.locked}
        onClick={() => tap(side, p.phraseId)}
      >
        {side === 'en' ? (
          <>
            {p.emoji && (
              <span className="pl-match-pic" aria-hidden>
                {p.emoji}
              </span>
            )}
            <span>{p.en}</span>
          </>
        ) : (
          <>
            <span className="roman" lang="ur-Latn">
              {p.roman}
            </span>
            {p.urdu && <OptionUrdu urdu={p.urdu} className="pl-match-urdu" />}
          </>
        )}
      </button>
    );
  };

  return (
    <div data-kind="match" className="pl-ex">
      <Kicker>Tap the pairs</Kicker>
      <h2 className="ex-title">Match each meaning with its Urdu.</h2>
      <div className="pl-match-grid">
        <div className="pl-match-col" role="group" aria-label="English">
          {left.map((p) => tile(p, 'en'))}
        </div>
        <div className="pl-match-col" role="group" aria-label="Urdu">
          {right.map((p) => tile(p, 'ur'))}
        </div>
      </div>
    </div>
  );
}

// ---------- Word order ----------

export function OrderEx({ ex, api }: { ex: Of<'order'>; api: ExApi }) {
  const norm = (w: string) => w.toLowerCase().replace(/[^a-z']/g, '');
  // Each tile can say its word: by position when the Urdu has one word per Roman word.
  const tokenUrdu = useMemo(() => {
    const urdu = urduTokens(ex.urdu);
    if (urdu.length !== ex.answer.length) return undefined;
    const byWord = new Map(ex.answer.map((w, i) => [norm(w), urdu[i]]));
    return ex.tokens.map((t) => byWord.get(norm(t)) ?? null);
  }, [ex]);
  const check = (picked: string[]) => {
    const got = picked.map(norm);
    const ok = got.join(' ') === ex.answer.map(norm).join(' ');
    api.answer(ok, {
      correctAnswer: <span lang="ur-Latn">{ex.roman}</span>,
      explain: ok ? ex.explain : [misplacedTile(got, ex.answer), ex.explain].filter(Boolean).join(' '),
      say: { urdu: ex.urdu, voice: 'leni' },
      ...(ok ? { meaning: ex.en } : {}),
    });
  };
  return (
    <div data-kind="order" className="pl-ex">
      <Kicker>{ex.id.includes(':stretch:') ? 'A harder one' : 'Build the sentence'}</Kicker>
      <h2 className="ex-title">{ex.en}</h2>
      <TileBank
        tokens={ex.tokens}
        tokenUrdu={tokenUrdu}
        lang="ur"
        api={api}
        onCheck={check}
        after={
          api.locked && (
            <div className="phrase-card" style={{ marginTop: 16 }}>
              <PhraseText roman={ex.roman} urdu={ex.urdu} show={{ en: false }} />
            </div>
          )
        }
      />
    </div>
  );
}

/** Names the first tile in the wrong place: "'hoon' goes last" / "'bohat' comes before 'khush'". */
export function misplacedTile(got: string[], answer: string[]): string {
  const norm = (w: string) => w.toLowerCase().replace(/[^a-z']/g, '');
  const want = answer.map(norm);
  const k = want.findIndex((w, i) => got[i] !== w);
  if (k === -1) return got.length > want.length ? `'${got[want.length]}' doesn't belong here.` : '';
  const word = answer[k].replace(/[.,!?]/g, '');
  if (k === want.length - 1) return `'${word}' goes last.`;
  return `'${word}' comes before '${answer[k + 1].replace(/[.,!?]/g, '')}'.`;
}

/** True on phones and tablets, where focusing a text field pops the keyboard up over the question. */
function coarsePointer(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

// ---------- Type the translation ----------

export function TranslateEx({ ex, api }: { ex: Of<'translate'>; api: ExApi }) {
  const name = useName();
  const gender = useGender();
  const [text, setText] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const hintUsed = useRef(false);
  const f = displayForm(ex.phrase, gender, name);
  const ref = useRef<HTMLTextAreaElement>(null);
  // On touch screens the keyboard would jump up before the learner has read the question.
  useEffect(() => {
    if (!coarsePointer()) ref.current?.focus({ preventScroll: true });
  }, []);
  const check = () => {
    const r = checkTyped(text, ex.accepted);
    // A test gives no second chance: a near miss is marked wrong at once.
    if (r.status === 'close' && !hintUsed.current && !api.test) {
      hintUsed.current = true;
      setHint(r.hint ?? 'Almost — check your answer.');
      return;
    }
    api.answer(r.status === 'correct', {
      correctAnswer: <span lang="ur-Latn">{fillSlots(r.status === 'correct' ? r.best : f.roman, name)}</span>,
      hint: r.hint,
      explain: ex.phrase.note,
      say: { urdu: f.urdu, audio: ex.phrase.audio, voice: 'leni' },
    });
  };
  useEffect(() => {
    api.setCheck(text.trim() ? check : null);
  }, [text]);
  return (
    <div data-kind="translate">
      <Kicker>Write it in Roman Urdu</Kicker>
      <h2 className="ex-title" lang="en">
        {fillSlots(ex.phrase.en, name)}
      </h2>
      {ex.phrase.slot === 'name' && <p className="small muted">Use any name — yours works.</p>}
      <label className="sr-only" htmlFor={`t-${ex.id}`}>
        Your answer in Roman Urdu
      </label>
      <textarea
        id={`t-${ex.id}`}
        ref={ref}
        className="text-answer"
        lang="ur-Latn"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder="Type in Roman Urdu…"
        value={text}
        disabled={api.locked}
        onChange={(e) => {
          setText(e.target.value);
          setHint(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (text.trim() && !api.locked) check();
          }
        }}
      />
      {hint && (
        <p className="banner" role="status">
          {hint} Try once more.
        </p>
      )}
      <p className="small muted">Spelling variations like "kya / kia" or "theek / thik" are accepted.</p>
    </div>
  );
}

// ---------- Fill in the blank ----------

export function FillEx({ ex, api }: { ex: Of<'fill'>; api: ExApi }) {
  const [sel, setSel] = useState<number | null>(null);
  useEffect(() => {
    api.setCheck(
      sel === null
        ? null
        : () =>
            api.answer(sel === ex.answer, {
              correctAnswer: <span lang="ur-Latn">{ex.roman.replace('___', ex.options[ex.answer])}</span>,
              explain: ex.explain,
              chosen: { roman: ex.options[sel] },
            }),
    );
  }, [sel]);
  const [before, after] = ex.roman.split('___');
  return (
    <div data-kind="fill">
      <Kicker>Fill in the blank</Kicker>
      <h2 className="ex-title" lang="en">
        {ex.en}
      </h2>
      <div className="phrase-card" style={{ marginBottom: 16 }}>
        <div className="roman" lang="ur-Latn" style={{ fontSize: '1.3rem' }}>
          {before}
          <span style={{ borderBottom: '3px solid var(--primary)', padding: '0 6px', minWidth: 60, display: 'inline-block' }}>{sel !== null ? ex.options[sel] : ' '}</span>
          {after}
        </div>
      </div>
      <div className="row wrap" lang="ur-Latn">
        {ex.options.map((o, i) => (
          <button
            key={i}
            className={`tile ${api.locked && i === ex.answer ? 'is-correct' : ''}`}
            aria-pressed={sel === i}
            style={sel === i ? { borderColor: 'var(--primary)', background: 'var(--primary-soft)' } : undefined}
            disabled={api.locked}
            onClick={() => setSel(i)}
          >
            {o}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- Conversation completion ----------

export function CompleteEx({ ex, api }: { ex: Of<'complete'>; api: ExApi }) {
  const [sel, setSel] = useState<number | null>(null);
  const fem = useFem();
  const name = useName();
  const lineOf = (l: { roman: string; urdu: string; f?: { roman: string; urdu: string } }) => {
    const f = forGender(l, fem);
    return { roman: fillSlots(f.roman, name), urdu: fillSlots(f.urdu, name) };
  };
  const options = ex.options.map((o) => ({ ...lineOf(o), en: fillSlots(o.en, name) }));
  // The other person's line plays as soon as the exchange opens, in the character's voice. One line
  // plays from its own bubble (which shows "Tap to hear" if the browser blocks it); several in turn.
  const spoken = ex.context.filter((l) => l.speaker !== 'You' && !l.urdu.includes('___'));
  useEffect(() => {
    let stop = false;
    if (spoken.length < 2) return;
    void (async () => {
      for (const l of spoken) {
        if (stop) continue;
        const r = await audio.play({ urdu: lineOf(l).urdu, voice: api.host });
        if (r !== 'played') break;
      }
    })();
    return () => {
      stop = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api.setCheck(
      sel === null
        ? null
        : () =>
            api.answer(sel === ex.answer, {
              correctAnswer: <span lang="ur-Latn">{options[ex.answer].roman}</span>,
              explain: ex.explain,
              chosen: { roman: options[sel].roman, en: options[sel].en },
              say: { urdu: options[ex.answer].urdu, voice: 'leni' },
            }),
    );
  }, [sel]);
  return (
    <div data-kind="complete">
      <Kicker>Complete the conversation</Kicker>
      <h2 className="ex-title">{ex.prompt}</h2>
      <div className="dialogue pl-dialogue">
        {ex.context.map((l, i) => {
          const f = lineOf(l);
          if (l.speaker === 'You' || l.urdu.includes('___'))
            return (
              <div key={i} className={`bubble ${l.speaker === 'You' ? 'me' : 'them'}`}>
                <div className="who">{l.speaker}</div>
                <PhraseText roman={f.roman} urdu={f.urdu} en={fillSlots(l.en, name)} />
              </div>
            );
          // The other person's line: tap a word for its meaning (the reply is never in this line).
          return (
            <SpeakerBubble
              key={i}
              item={{ urdu: f.urdu, roman: f.roman, voice: api.host }}
              character={api.host}
              name={l.speaker}
              autoPlay={spoken.length === 1}
              label={`Play ${l.speaker}'s line`}
            >
              <div className="pl-line">
                <RomanHint roman={f.roman} />
                <ShowUrdu urdu={f.urdu} />
                <div className="en small">{fillSlots(l.en, name)}</div>
              </div>
            </SpeakerBubble>
          );
        })}
      </div>
      <div className="options" role="group" aria-label="Your reply">
        {options.map((o, i) => (
          <button
            key={i}
            className={`option ${api.locked && i === ex.answer ? 'is-correct' : ''} ${api.locked && sel === i && i !== ex.answer ? 'is-wrong' : ''}`}
            aria-pressed={sel === i}
            disabled={api.locked}
            onClick={() => setSel(i)}
          >
            <span className="roman" lang="ur-Latn">
              {o.roman}
            </span>
            {api.locked && <span className="en small">{o.en}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------- Flashcard (self-graded recall, optionally spoken) ----------

export function FlashcardEx({ ex, api }: { ex: Of<'flashcard'>; api: ExApi }) {
  const name = useName();
  const gender = useGender();
  const [revealed, setRevealed] = useState(false);
  const f = displayForm(ex.phrase, gender, name);
  useEffect(() => api.setCheck(null), []);
  const front = ex.direction === 'en-roman' ? fillSlots(ex.phrase.en, name) : f.roman;
  return (
    <div data-kind="flashcard">
      <Kicker>Flashcard</Kicker>
      <h2 className="ex-title">{ex.direction === 'en-roman' ? 'Say it in Urdu (out loud!), then flip.' : 'What does this mean?'}</h2>
      <div className="phrase-card center" style={{ minHeight: 160 }}>
        <div className={ex.direction === 'en-roman' ? '' : 'roman'} style={{ fontSize: '1.4rem', fontWeight: 700 }} lang={ex.direction === 'en-roman' ? 'en' : 'ur-Latn'}>
          {front}
        </div>
        {revealed && (
          <div style={{ marginTop: 14 }}>
            <PhraseText roman={f.roman} urdu={f.urdu} en={fillSlots(ex.phrase.en, name)} show={{ en: true, roman: true }} />
            <div style={{ marginTop: 8 }}>
              <PlayButtons item={{ urdu: f.urdu, audio: ex.phrase.audio }} compact autoPlay />
            </div>
          </div>
        )}
      </div>
      <div className="stack" style={{ marginTop: 16 }}>
        {!revealed ? (
          <button className="btn primary block" onClick={() => setRevealed(true)}>
            Flip card
          </button>
        ) : (
          !api.locked && (
            <div className="grid-2">
              <button className="btn block" onClick={() => api.answer(false, { explain: "No problem — you'll see it again soon." }, { requeue: false })}>
                Not yet
              </button>
              <button className="btn primary block" onClick={() => api.answer(true, {}, { requeue: false })}>
                I knew it
              </button>
            </div>
          )
        )}
      </div>
    </div>
  );
}

// ---------- Repeat after me ----------

export function RepeatEx({ ex, api }: { ex: Of<'repeat'>; api: ExApi }) {
  const name = useName();
  const gender = useGender();
  const settings = useSettings();
  const [showEn, setShowEn] = useState(settings.showEnglish);
  const p = ex.phrase;
  const f = displayForm(p, gender, name);
  useEffect(() => api.setCheck(null), []);
  return (
    <div data-kind="repeat">
      <Kicker>Repeat after me</Kicker>
      <h2 className="ex-title">Listen, then say it out loud.</h2>
      <div className="phrase-card">
        <PhraseText roman={f.roman} urdu={f.urdu} en={fillSlots(p.en, name)} show={{ en: showEn, roman: true }} size="lg" />
        <button className="btn small ghost" onClick={() => setShowEn(!showEn)} aria-pressed={showEn}>
          {showEn ? 'Hide English' : 'Show English'}
        </button>
        {p.genderVariants && <GenderBox phrase={p} name={name} />}
        <WordBreakdown urdu={f.urdu} />
      </div>
      <SpeakPanel
        phraseKey={p.id}
        label={f.roman}
        targets={speechTargets(p)}
        model={{ urdu: f.urdu, audio: p.audio, voice: 'leni' }}
        name={name}
        onAttempt={api.noteAttempt}
      />
    </div>
  );
}

// ---------- Spoken question & answer ----------

export function SpokenQAEx({ ex, api }: { ex: Of<'spokenQA'>; api: ExApi }) {
  const name = useName();
  const settings = useSettings();
  const mode = settings.qaMode;
  const fem = useFem();
  const q = { ...ex.question, question: { ...ex.question.question, ...forGender(ex.question.question, fem) } };
  const [helpShown, setHelpShown] = useState(mode === 'beginner');
  useEffect(() => api.setCheck(null), []);
  useEffect(() => setHelpShown(mode === 'beginner'), [mode]);
  return (
    <div data-kind="spokenQA">
      <Kicker>Answer out loud</Kicker>
      <div className="row wrap" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <h2 className="ex-title" style={{ margin: 0 }}>
          Listen and reply in Urdu.
        </h2>
        <QaModePicker />
      </div>
      <div className="bubble them" style={{ maxWidth: '100%', marginBottom: 8 }}>
        <PlayButtons item={{ urdu: q.question.urdu }} autoPlay compact />
        {mode !== 'challenge' || helpShown ? (
          <div style={{ marginTop: 8 }}>
            <PhraseText roman={q.question.roman} urdu={q.question.urdu} en={helpShown ? q.question.en : undefined} show={{ en: helpShown, roman: true }} />
          </div>
        ) : null}
        {!helpShown && (
          <button className="btn small ghost" onClick={() => setHelpShown(true)}>
            <IconEye /> {mode === 'challenge' ? 'Show the question text' : 'Show English help'}
          </button>
        )}
      </div>
      {mode === 'beginner' && q.hints && (
        <ul className="small muted" style={{ margin: '0 0 8px', paddingLeft: 18 }}>
          {q.hints.map((h, i) => (
            <li key={i}>{h}</li>
          ))}
        </ul>
      )}
      <SpeakPanel
        phraseKey={q.id}
        label={q.question.roman}
        targets={q.answers}
        model={null}
        name={name}
        hideExpected={mode !== 'beginner'}
        prompt={mode === 'challenge' ? 'Think of your answer, then speak.' : undefined}
        onAttempt={api.noteAttempt}
      />
      <details className="disclosure">
        <summary>Hear a sample answer</summary>
        {q.answers.slice(0, 2).map((a, i) => (
          <div key={i} className="row" style={{ marginBottom: 6 }}>
            <button className="icon-btn" aria-label="Play sample answer" onClick={() => void audio.play({ urdu: fillSlots(a.urdu, name) })}>
              <IconPlay />
            </button>
            <div>
              <div className="roman" lang="ur-Latn">
                {fillSlots(a.roman, name)}
              </div>
              <div className="small muted">{fillSlots(a.en, name)}</div>
            </div>
          </div>
        ))}
      </details>
    </div>
  );
}

export function QaModePicker() {
  const s = useSettings();
  const set = (m: typeof s.qaMode) => store.update((st) => ({ ...st, settings: { ...st.settings, qaMode: m } }));
  return (
    <div className="segmented" role="group" aria-label="Difficulty">
      {(['beginner', 'intermediate', 'challenge'] as const).map((m) => (
        <button key={m} aria-pressed={s.qaMode === m} onClick={() => set(m)}>
          {m === 'beginner' ? 'Beginner' : m === 'intermediate' ? 'Middle' : 'Challenge'}
        </button>
      ))}
    </div>
  );
}

// ---------- Read aloud ----------

export function ReadAloudEx({ ex, api }: { ex: Of<'readAloud'>; api: ExApi }) {
  const [showUrdu, setShowUrdu] = useState(false);
  const [showEn, setShowEn] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [answered, setAnswered] = useState<number | null>(null);
  const [playingAll, setPlayingAll] = useState(false);
  const name = useName();
  const p = ex.passage;
  useEffect(() => api.setCheck(null), []);
  const playAll = async (slow: boolean) => {
    setPlayingAll(true);
    for (const l of p.lines) {
      const r = await audio.play({ urdu: l.urdu }, { slow });
      if (r !== 'played') break;
    }
    setPlayingAll(false);
  };
  const hasVoice = audio.sourceFor(p.lines[0]) !== 'none';
  return (
    <div data-kind="readAloud">
      <Kicker>Read aloud</Kicker>
      <h2 className="ex-title">{p.title}</h2>
      <p className="small muted">Read each line aloud in Roman Urdu. Tap a line to practise it on its own.</p>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        {hasVoice && (
          <>
            <button className="btn small" onClick={() => playAll(false)} disabled={playingAll}>
              <IconPlay /> Whole passage
            </button>
            <button className="btn small" onClick={() => playAll(true)} disabled={playingAll}>
              Slow
            </button>
            {playingAll && (
              <button className="btn small ghost" onClick={() => audio.stop()}>
                Stop
              </button>
            )}
          </>
        )}
        <button className="btn small ghost" aria-pressed={showUrdu} onClick={() => setShowUrdu(!showUrdu)}>
          {showUrdu ? 'Hide' : 'Show'} Urdu script
        </button>
        <button className="btn small ghost" aria-pressed={showEn} onClick={() => setShowEn(!showEn)}>
          {showEn ? 'Hide' : 'Show'} English
        </button>
      </div>
      <ol className="lesson-list" style={{ marginTop: 0 }}>
        {p.lines.map((l, i) => (
          <li key={i} style={{ borderTop: '1px solid var(--border)', padding: '8px 0' }}>
            <button
              className="option"
              style={{ boxShadow: 'none' }}
              aria-expanded={active === i}
              onClick={() => setActive(active === i ? null : i)}
            >
              {'speaker' in l && <span className="small muted">{(l as { speaker: string }).speaker}</span>}
              <span className="roman" lang="ur-Latn">
                {l.roman}
              </span>
              {showUrdu && (
                <span className="urdu" lang="ur" dir="rtl">
                  {l.urdu}
                </span>
              )}
              {showEn && <span className="en small">{l.en}</span>}
            </button>
            {active === i && (
              <SpeakPanel
                phraseKey={`${p.id}#${i}`}
                label={l.roman}
                targets={[{ roman: l.roman, urdu: l.urdu }]}
                model={{ urdu: l.urdu }}
                name={name}
                onAttempt={api.noteAttempt}
              />
            )}
          </li>
        ))}
      </ol>
      {p.question && (
        <div className="card soft" style={{ marginTop: 16 }}>
          <strong>Check your understanding</strong>
          <p>{p.question.prompt}</p>
          <div className="options">
            {p.question.options.map((o, i) => (
              <button
                key={i}
                className={`option ${answered !== null && i === p.question!.answer ? 'is-correct' : ''} ${answered === i && i !== p.question!.answer ? 'is-wrong' : ''}`}
                disabled={answered !== null || api.locked}
                onClick={() => {
                  setAnswered(i);
                  api.answer(i === p.question!.answer, { correctAnswer: p.question!.options[p.question!.answer], explain: p.question!.explain }, { requeue: false });
                }}
              >
                {o}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function ExerciseView({ ex, api }: { ex: Exercise; api: ExApi }) {
  switch (ex.kind) {
    case 'intro':
      return <IntroCard ex={ex} api={api} />;
    case 'mcq':
      return <McqEx ex={ex} api={api} />;
    case 'listen':
      return <ListenEx ex={ex} api={api} />;
    case 'match':
      return <MatchEx ex={ex} api={api} />;
    case 'order':
      return <OrderEx ex={ex} api={api} />;
    case 'translate':
      return <TranslateEx ex={ex} api={api} />;
    case 'fill':
      return <FillEx ex={ex} api={api} />;
    case 'complete':
      return <CompleteEx ex={ex} api={api} />;
    case 'flashcard':
      return <FlashcardEx ex={ex} api={api} />;
    case 'repeat':
      return <RepeatEx ex={ex} api={api} />;
    case 'spokenQA':
      return <SpokenQAEx ex={ex} api={api} />;
    case 'readAloud':
      return <ReadAloudEx ex={ex} api={api} />;
    case 'tip':
      return <TipCard ex={ex} api={api} />;
    case 'pattern':
      return <PatternCard ex={ex} api={api} />;
    case 'say':
      return <SayEx ex={ex} api={api} />;
    case 'dialogue':
      return <DialogueEx ex={ex} api={api} />;
    case 'listenTap':
      return <ListenTapEx ex={ex} api={api} />;
    case 'tapMeaning':
      return <TapMeaningEx ex={ex} api={api} />;
  }
}


/** Leni explains a grammar or culture point, with an example from the lesson. */
export function TipCard({ ex, api }: { ex: Of<'tip'>; api: ExApi }) {
  const name = useName();
  const gender = useGender();
  useEffect(() => api.setCheck(null), []);
  const f = ex.example ? displayForm(ex.example, gender, name) : null;
  return (
    <div data-kind="tip">
      <Kicker>How Urdu works</Kicker>
      <div className="tip-card">
        <div className="tip-head">
          <span aria-hidden>{TEACHER.avatar}</span> <strong>Leni explains</strong>
        </div>
        <p style={{ fontSize: '1.1rem', margin: '8px 0 0' }}>{ex.text}</p>
        {f && ex.example && (
          <div className="tip-example">
            <div className="small muted">For example:</div>
            <PhraseText roman={f.roman} urdu={f.urdu} en={fillSlots(ex.example.en, name)} show={{ en: true, roman: true }} />
            <div style={{ marginTop: 6 }}>
              <PlayButtons item={{ urdu: f.urdu, audio: ex.example.audio, voice: 'leni' }} compact />
            </div>
            <WordBreakdown urdu={f.urdu} />
          </div>
        )}
      </div>
    </div>
  );
}
