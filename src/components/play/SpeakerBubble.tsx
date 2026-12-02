// A family character saying an Urdu line: their face, a speech bubble, and big speaker and slow
// buttons (44px or more). The face gives a short bounce while the line plays (CSS only, and only
// when motion is allowed). When the browser will not start the clip before a tap (iPhone), the
// bubble shows "Tap to hear" instead of failing quietly.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useAudioState } from '../../hooks';
import { audio, type Playable } from '../../services/audio';
import { useCharacter } from '../../state/course';
import { IconPlay, IconSlow } from '../Icons';

export function SpeakerBubble({
  item,
  character,
  name,
  autoPlay,
  children,
  label = 'Play',
  big,
}: {
  item: Playable;
  /** Character id from characters.json (voice and face). Leni's face when there is none. */
  character?: string;
  /** Name shown above the line (defaults to the character's name). */
  name?: string;
  autoPlay?: boolean;
  /** What the bubble shows (the word or line); empty for a pure listening question. */
  children?: ReactNode;
  label?: string;
  /** A larger speaker button for listening questions. */
  big?: boolean;
}) {
  const who = useCharacter(character);
  // Re-render when the voice files index or the device voices arrive (the source can change).
  useAudioState();
  const [talking, setTalking] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const mounted = useRef(true);
  const played = useRef(false);
  const voiced: Playable = { ...item, voice: item.voice ?? character };
  const source = audio.sourceFor(voiced);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const play = async (slow = false) => {
    setBlocked(false);
    setMsg(null);
    setTalking(true);
    const r = await audio.play(voiced, { slow });
    if (!mounted.current) return;
    setTalking(false);
    if (r === 'blocked') setBlocked(true);
    else if (r === 'error') setMsg("Audio couldn't play. You can keep going without it.");
  };
  const playRef = useRef(play);
  playRef.current = play;

  useEffect(() => {
    if (autoPlay && !played.current && source !== 'none') {
      played.current = true;
      void playRef.current(false);
    }
  }, [autoPlay, source]);

  return (
    <div className={`pl-speaker ${talking ? 'pl-talking' : ''} ${big ? 'pl-speaker-big' : ''}`}>
      <span className="pl-face" aria-hidden>
        {who.avatar}
      </span>
      <div className="pl-bubble">
        <div className="pl-who">{name ?? who.name}</div>
        {children}
        {source === 'none' ? (
          <p className="small muted pl-novoice" role="note">
            No Urdu voice on this device, so read it instead.
          </p>
        ) : (
          <div className="pl-sound-row">
            {blocked ? (
              <button className="pl-sound pl-tap-hear" onClick={() => void play(false)}>
                <IconPlay /> Tap to hear
              </button>
            ) : (
              <button className="pl-sound" onClick={() => void play(false)} aria-label={`${label}: ${who.name}`}>
                <IconPlay />
                <span className="sr-only">{label}</span>
              </button>
            )}
            <button className="pl-sound pl-slow" onClick={() => void play(true)} aria-label="Play slowly">
              <IconSlow />
              <span className="pl-slow-label">Slow</span>
            </button>
          </div>
        )}
        {msg && (
          <p className="small muted" role="status">
            {msg}
          </p>
        )}
      </div>
    </div>
  );
}
