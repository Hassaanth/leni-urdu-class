// Splits an Urdu sentence into words: tap a word to hear it and see its Roman spelling and meaning.
// With Roman Urdu on, the tiles run left to right in sentence order (the order the learner reads
// the Roman line); only with Roman hidden do they follow the Urdu script, right to left.
import { useEffect, useState } from 'react';
import { loadGlossary as loadRawGlossary, normalisedGlossary, type Glossary } from '../lib/lexicon';
import { normalizeUrdu } from '../lib/text';
import { audio } from '../services/audio';
import { useSettings } from '../state/store';

type Gloss = Glossary;
let cache: Promise<Gloss> | null = null;
/** The shared glossary file (lib/lexicon), keyed by normalised Urdu. */
function loadGlossary(): Promise<Gloss> {
  cache ??= loadRawGlossary().then(normalisedGlossary);
  return cache;
}

export function WordBreakdown({ urdu, label = 'Tap a word to hear it' }: { urdu: string; label?: string }) {
  const [gloss, setGloss] = useState<Gloss>({});
  const [active, setActive] = useState<number | null>(null);
  const roman = useSettings().showRoman;
  useEffect(() => {
    void loadGlossary().then(setGloss);
  }, []);
  const words = normalizeUrdu(urdu).split(' ').filter((w) => /[؀-ۿ]/.test(w));
  if (words.length < 2) return null;
  return (
    <div className="words">
      <div className="small muted">{label}</div>
      <div className="word-chips" dir={roman ? 'ltr' : 'rtl'}>
        {words.map((w, i) => {
          const g = gloss[w];
          return (
            <button
              key={i}
              className={`word-chip ${active === i ? 'on' : ''}`}
              onClick={() => {
                setActive(i);
                void audio.play({ urdu: w });
              }}
              aria-label={`${g ? g[0] : w}${g ? `, ${g[1]}` : ''}. Play`}
            >
              <span className="urdu" lang="ur">
                {w}
              </span>
              {g && (
                <span className="wc-roman" lang="ur-Latn" dir="ltr">
                  {g[0]}
                </span>
              )}
              {g && (
                <span className="wc-en" dir="ltr">
                  {g[1]}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
