// Word tiles shared by "build the sentence", "tap what you hear" and "what does this mean?".
// Tapping a tile in the bank moves it up to the answer row and leaves an empty slot of the same
// size behind, so nothing below jumps; tapping a placed tile sends it back. A Roman Urdu tile says
// its word (inside the tap, so it plays on iPhone); other tiles give a short tick. Taps are never
// ignored while a tile is still moving: the move is a 140 ms transform, nothing waits for it.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { lookupWord } from '../../lib/lexicon';
import { audio } from '../../services/audio';
import { sfx } from '../../services/sfx';
import type { ExApi } from '../exercises';
import { useLexicon } from './RomanHint';

const MOVE_MS = 140;

function motionAllowed(el: Element | null): boolean {
  try {
    if (el?.closest('.reduce-motion')) return false;
    return !!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches;
  } catch {
    return false;
  }
}

/** Slides an element from where it was (a screen rectangle) to where it is now. */
function slideFrom(el: HTMLElement | null, from: DOMRect | undefined) {
  if (!el || !from || typeof el.animate !== 'function' || !motionAllowed(el)) return;
  const to = el.getBoundingClientRect();
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  if (!dx && !dy) return;
  try {
    el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }], { duration: MOVE_MS, easing: 'ease-out' });
  } catch {
    /* motion is decoration only */
  }
}

export function TileBank({
  tokens,
  tokenUrdu,
  lang,
  api,
  onCheck,
  placeholder = 'Tap the words below in order',
  after,
}: {
  tokens: string[];
  /** Urdu of each token (parallel to tokens), so a Roman tile can say its word. */
  tokenUrdu?: (string | null)[];
  /** 'ur' = Roman Urdu tiles (speak their word when known); 'en' = English tiles (tick only). */
  lang: 'ur' | 'en';
  api: ExApi;
  /** Runs when the learner presses Check, with the placed tiles' text in order. */
  onCheck: (got: string[]) => void;
  placeholder?: string;
  /** Shown under the bank (e.g. the line once answered). */
  after?: ReactNode;
}) {
  const [placed, setPlaced] = useState<number[]>([]);
  const lex = useLexicon();
  const tileEls = useRef(new Map<string, HTMLButtonElement>());
  const pendingMove = useRef<{ key: string; from: DOMRect } | null>(null);
  const check = useRef(onCheck);
  check.current = onCheck;

  useEffect(() => {
    api.setCheck(placed.length ? () => check.current(placed.map((i) => tokens[i])) : null);
  }, [placed]); // eslint-disable-line react-hooks/exhaustive-deps

  // After a tile changes place, slide it from where it was tapped.
  useLayoutEffect(() => {
    const m = pendingMove.current;
    pendingMove.current = null;
    if (m) slideFrom(tileEls.current.get(m.key) ?? null, m.from);
  }, [placed]);

  const urduOf = (i: number): string | null => {
    if (lang !== 'ur') return null;
    return tokenUrdu?.[i] ?? lookupWord(lex, tokens[i])?.urdu ?? null;
  };
  const sound = (i: number) => {
    const u = urduOf(i);
    if (u) void audio.play({ urdu: u });
    else sfx.tap();
  };

  const place = (i: number, el: HTMLElement) => {
    if (api.locked || placed.includes(i)) return;
    sound(i);
    pendingMove.current = { key: `a${i}`, from: el.getBoundingClientRect() };
    setPlaced((p) => (p.includes(i) ? p : [...p, i]));
  };
  const unplace = (i: number, el: HTMLElement) => {
    if (api.locked) return;
    sfx.tap();
    pendingMove.current = { key: `b${i}`, from: el.getBoundingClientRect() };
    setPlaced((p) => p.filter((x) => x !== i));
  };
  const keep = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) tileEls.current.set(key, el);
    else tileEls.current.delete(key);
  };
  const tileLang = lang === 'ur' ? 'ur-Latn' : 'en';

  return (
    <div className="pl-tiles">
      <div className="pl-answer" aria-label="Your answer" lang={tileLang}>
        {placed.length === 0 && <span className="pl-answer-hint muted small">{placeholder}</span>}
        {placed.map((i) => (
          <button
            key={`a${i}`}
            ref={keep(`a${i}`)}
            className={`pl-tile ${lang === 'ur' ? 'roman' : ''}`}
            data-token={tokens[i]}
            disabled={api.locked}
            onClick={(e) => unplace(i, e.currentTarget)}
            aria-label={`${tokens[i]} (tap to remove)`}
          >
            {tokens[i]}
          </button>
        ))}
      </div>
      <div className="pl-bank" lang={tileLang} aria-label="Word tiles">
        {tokens.map((t, i) => {
          const used = placed.includes(i);
          return (
            <button
              key={`b${i}`}
              ref={used ? undefined : keep(`b${i}`)}
              className={`pl-tile ${lang === 'ur' ? 'roman' : ''} ${used ? 'pl-slot' : ''}`}
              data-token={t}
              aria-disabled={used ? 'true' : undefined}
              tabIndex={used ? -1 : undefined}
              disabled={api.locked && !used}
              onClick={(e) => (used ? undefined : place(i, e.currentTarget))}
            >
              <span className={used ? 'pl-ghost' : undefined}>{t}</span>
            </button>
          );
        })}
      </div>
      {after}
    </div>
  );
}
