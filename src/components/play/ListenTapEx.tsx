// "Tap what you hear": a family character says a short line; the learner taps its Roman Urdu
// words into order. The tiles say their own word when tapped.
import { useState } from 'react';
import { tilesMatch, type Exercise } from '../../lib/exercises';
import { useAudioState } from '../../hooks';
import { audio } from '../../services/audio';
import { misplacedTile, type ExApi } from '../exercises';
import { RomanHint } from './RomanHint';
import { SpeakerBubble } from './SpeakerBubble';
import { TileBank } from './TileBank';

type Of<K extends Exercise['kind']> = Extract<Exercise, { kind: K }>;

export function ListenTapEx({ ex, api }: { ex: Of<'listenTap'>; api: ExApi }) {
  const [shown, setShown] = useState(false);
  useAudioState();
  const item = { urdu: ex.urdu, roman: ex.roman, audio: ex.audio, voice: ex.voice ?? api.host };
  const noVoice = audio.sourceFor(item) === 'none';
  const check = (got: string[]) => {
    const ok = tilesMatch(got, ex.answer);
    const norm = got.map((w) => w.toLowerCase().replace(/[^a-z']/g, ''));
    api.answer(ok, {
      correctAnswer: <span lang="ur-Latn">{ex.roman}</span>,
      meaning: ex.en,
      explain: ok ? undefined : misplacedTile(norm, ex.answer) || undefined,
      say: { urdu: ex.urdu, audio: ex.audio, voice: 'leni' },
    });
  };
  return (
    <div data-kind="listenTap" className="pl-ex">
      <div className="ex-kicker">Tap what you hear</div>
      <SpeakerBubble item={item} character={ex.voice ?? api.host} autoPlay big label="Play the line">
        {(shown || noVoice) && !api.locked && (
          <div className="pl-line roman" lang="ur-Latn">
            {ex.roman}
          </div>
        )}
        {api.locked && (
          <div className="pl-line">
            <RomanHint roman={ex.roman} />
            <div className="urdu pl-line-urdu" lang="ur" dir="rtl">
              {ex.urdu}
            </div>
          </div>
        )}
      </SpeakerBubble>
      {!shown && !noVoice && !api.locked && (
        <button className="pl-link" onClick={() => setShown(true)}>
          Can't listen now? Show the word
        </button>
      )}
      <TileBank tokens={ex.tokens} tokenUrdu={ex.tokenUrdu} lang="ur" api={api} onCheck={check} placeholder="Tap the words you hear, in order" />
    </div>
  );
}
