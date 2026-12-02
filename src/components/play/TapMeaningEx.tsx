// "What does this mean?": an Urdu line, shown and spoken by a family character; the learner
// builds its English from word tiles.
import { tilesMatch, type Exercise } from '../../lib/exercises';
import { useSettings } from '../../state/store';
import type { ExApi } from '../exercises';
import { RomanHint } from './RomanHint';
import { SpeakerBubble } from './SpeakerBubble';
import { TileBank } from './TileBank';

type Of<K extends Exercise['kind']> = Extract<Exercise, { kind: K }>;

export function TapMeaningEx({ ex, api }: { ex: Of<'tapMeaning'>; api: ExApi }) {
  const settings = useSettings();
  const check = (got: string[]) => {
    const ok = ex.answers.some((a) => tilesMatch(got, a));
    api.answer(ok, {
      correctAnswer: ex.en,
      say: { urdu: ex.urdu, audio: ex.audio, voice: 'leni' },
    });
  };
  return (
    <div data-kind="tapMeaning" className="pl-ex">
      <div className="ex-kicker">What does this mean?</div>
      <SpeakerBubble item={{ urdu: ex.urdu, roman: ex.roman, audio: ex.audio, voice: ex.voice ?? api.host }} character={ex.voice ?? api.host} autoPlay label="Play the line">
        <div className="pl-line">
          {/* Word meanings only once answered: before that they would give the answer away. */}
          {api.locked ? (
            <RomanHint roman={ex.roman} />
          ) : (
            <span className="roman" lang="ur-Latn">
              {ex.roman}
            </span>
          )}
          {settings.showUrdu && (
            <div className="urdu pl-line-urdu" lang="ur" dir="rtl">
              {ex.urdu}
            </div>
          )}
        </div>
      </SpeakerBubble>
      <TileBank tokens={ex.tokens} lang="en" api={api} onCheck={check} placeholder="Tap the English words in order" />
    </div>
  );
}
