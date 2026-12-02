// A Roman Urdu line shown word by word: a word the course knows is a button (dotted underline);
// a tap opens a small note with its meaning and says the word. A tap anywhere else closes it.
// Nothing happens on hover. Used only where the meaning would not give an answer away.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { buildLexicon, loadGlossary, lookupWord, type Glossary, type Lexicon } from '../../lib/lexicon';
import { romanWords } from '../../lib/text';
import { audio } from '../../services/audio';
import { useCourse } from '../../state/course';
import type { Course } from '../../types';

/** The course, or null outside the course provider (hooks order stays the same either way). */
function useCourseOrNull(): Course | null {
  try {
    return useCourse().course;
  } catch {
    return null;
  }
}

let glossary: Glossary | null = null;
let lexCache: { course: Course | null; glossary: Glossary | null; lex: Lexicon } | null = null;

/** The word lookup for the loaded course (the glossary joins in once it has loaded). */
export function useLexicon(): Lexicon {
  const course = useCourseOrNull();
  const [g, setG] = useState<Glossary | null>(glossary);
  useEffect(() => {
    if (glossary) return;
    let live = true;
    void loadGlossary().then((x) => {
      glossary = x;
      if (live) setG(x);
    });
    return () => {
      live = false;
    };
  }, []);
  return useMemo(() => {
    if (lexCache && lexCache.course === course && lexCache.glossary === g) return lexCache.lex;
    const lex = buildLexicon(course, g);
    lexCache = { course, glossary: g, lex };
    return lex;
  }, [course, g]);
}

export function RomanHint({ roman, className = '' }: { roman: string; className?: string }) {
  const lex = useLexicon();
  const [open, setOpen] = useState<number | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  // Split on spaces, keeping punctuation attached to each word for display.
  const parts = roman.split(/(\s+)/);

  useEffect(() => {
    if (open === null) return;
    const close = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      setOpen(null);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [open]);

  // Keep the note on screen: nudge it sideways when it would stick out (no sideways scrolling).
  useLayoutEffect(() => {
    const pop = ref.current?.querySelector<HTMLElement>('.pl-hint-pop');
    if (!pop) return;
    pop.style.setProperty('--pl-shift', '0px');
    const r = pop.getBoundingClientRect();
    const vw = document.documentElement.clientWidth || window.innerWidth;
    const shift = r.right > vw - 8 ? vw - 8 - r.right : r.left < 8 ? 8 - r.left : 0;
    if (shift) pop.style.setProperty('--pl-shift', `${Math.round(shift)}px`);
  }, [open]);

  let k = -1;
  return (
    <span className={`roman pl-hint-line ${className}`} lang="ur-Latn" ref={ref}>
      {parts.map((part, i) => {
        if (!part.trim()) return part;
        k++;
        const idx = k;
        const word = romanWords(part)[0];
        const entry = word ? lookupWord(lex, word) : undefined;
        if (!entry || !entry.en) return <span key={i}>{part}</span>;
        return (
          <span key={i} className="pl-hint">
            <button
              type="button"
              className="pl-hint-word"
              aria-expanded={open === idx}
              onClick={() => {
                setOpen(open === idx ? null : idx);
                void audio.play({ urdu: entry.urdu });
              }}
            >
              {part}
            </button>
            {open === idx && (
              <span className="pl-hint-pop" role="tooltip">
                <strong lang="ur-Latn">{entry.roman}</strong>
                <span lang="ur" dir="rtl" className="pl-hint-urdu">
                  {entry.urdu}
                </span>
                <span>{entry.en}</span>
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}
