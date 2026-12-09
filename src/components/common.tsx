import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useAudioState } from '../hooks';
import { href } from '../router';
import { audio, type Playable } from '../services/audio';
import { useCourse } from '../state/course';
import { store, useSettings, useToasts } from '../state/store';
import { IconBack, IconChevron, IconPlay, IconSlow, IconX } from './Icons';

/**
 * May a sound start now? Inside a tap always; outside one only once audio has been unlocked by an
 * earlier tap (iPhone). Browsers that can't tell whether a tap is in progress count as in one.
 */
export function canPlaySound(): boolean {
  if (audio.unlocked) return true;
  try {
    const ua = typeof navigator !== 'undefined' ? (navigator as unknown as { userActivation?: { isActive?: boolean } }).userActivation : undefined;
    return typeof ua?.isActive === 'boolean' ? ua.isActive : true;
  } catch {
    return true;
  }
}

/**
 * True once the bundled voice clips have loaded: the first word of the course has a recording.
 * Settings and the Speak page then say so instead of asking for a device voice.
 */
export function useRecordedVoice(): boolean {
  useAudioState(); // re-render when the clip index arrives
  const { idx } = useCourse();
  const first = idx.lessonById.get('w1')?.phrases[0] ?? idx.lessons[0]?.phrases[0];
  return !!first && !!audio.fileFor({ urdu: first.urdu });
}

/** The learner's "reduce motion" choice: the app setting, or the system setting. */
export function useReducedMotion(): boolean {
  const motion = useSettings().motion;
  const [system, setSystem] = useState(() => {
    try {
      return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
      if (!mq) return;
      const on = () => setSystem(mq.matches);
      mq.addEventListener?.('change', on);
      return () => mq.removeEventListener?.('change', on);
    } catch {
      return undefined;
    }
  }, []);
  return motion === 'reduce' || system;
}

/** English / Roman Urdu / Urdu script, each with correct language and direction. Respects display settings. */
export function PhraseText({
  en,
  roman,
  urdu,
  show,
  size = 'md',
}: {
  en?: string;
  roman?: string;
  urdu?: string;
  /** Override settings for specific parts (true = always show, false = always hide). */
  show?: Partial<Record<'en' | 'roman' | 'urdu', boolean>>;
  size?: 'sm' | 'md' | 'lg';
}) {
  const s = useSettings();
  const showEn = show?.en ?? s.showEnglish;
  const showRoman = show?.roman ?? s.showRoman;
  const showUrdu = show?.urdu ?? s.showUrdu;
  const scale = size === 'lg' ? 1.25 : size === 'sm' ? 0.92 : 1;
  return (
    <div style={{ fontSize: `${scale}em` }}>
      {roman && showRoman && (
        <div className="roman" lang="ur-Latn">
          {roman}
        </div>
      )}
      {urdu && showUrdu && (
        <div className="urdu" lang="ur" dir="rtl">
          {urdu}
        </div>
      )}
      {en && showEn && (
        <div className="en" lang="en">
          {en}
        </div>
      )}
    </div>
  );
}

/**
 * Model audio controls. Says honestly where the audio comes from (or that there is none).
 * If the browser refuses to play before the learner has tapped (iPhone), a big "Tap to hear"
 * button replaces the error; auto-play takes the same path.
 */
export function PlayButtons({ item, compact, autoPlay }: { item: Playable; compact?: boolean; autoPlay?: boolean }) {
  const { voice, speaking } = useAudioState();
  const [msg, setMsg] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  // Stop shows only while this control's own clip is playing (not on every row of a list).
  const [mine, setMine] = useState(false);
  const source = audio.sourceFor(item);
  const played = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const play = async (slow = false) => {
    setMsg(null);
    setBlocked(false);
    setMine(true);
    const r = await audio.play(item, { slow });
    if (!mounted.current) return;
    setMine(false);
    if (r === 'blocked') setBlocked(true);
    else if (r === 'unavailable') setMsg('No Urdu voice is available on this device. Read the Roman Urdu aloud instead.');
    else if (r === 'error') setMsg("Audio couldn't play. You can keep going without it.");
  };
  const playRef = useRef(play);
  playRef.current = play;

  useEffect(() => {
    if (autoPlay && !played.current && source !== 'none') {
      played.current = true;
      void playRef.current(false);
    }
  }, [autoPlay, item, source]);

  // A blocked clip that then plays (the learner tapped somewhere else) no longer needs the button.
  useEffect(() => {
    if (speaking) setBlocked(false);
  }, [speaking]);

  const tapToHear = blocked && (
    <button className="btn primary block tap-to-hear" onClick={() => void play(false)}>
      <IconPlay /> Tap to hear
    </button>
  );

  if (source === 'none') {
    if (compact) {
      return (
        <span className="source-badge" role="note" title="No Urdu voice on this device" aria-label="No Urdu voice on this device">
          🔇
        </span>
      );
    }
    return (
      <p className="source-badge" role="note">
        🔇 No Urdu voice on this device, so there's no model audio here.{' '}
        <a href={href('/settings#audio')}>Audio help</a>
      </p>
    );
  }
  return (
    <div>
      {tapToHear}
      <div className="model-row">
        <button className={`btn ${compact ? 'small' : ''}`} onClick={() => play(false)} aria-label="Play model pronunciation">
          <IconPlay /> {compact ? 'Play' : 'Listen'}
        </button>
        <button className={`btn ${compact ? 'small' : ''}`} onClick={() => play(true)} aria-label="Play slowly">
          <IconSlow /> Slow
        </button>
        {speaking && mine && (
          <button className="btn small ghost" onClick={() => audio.stop()}>
            Stop
          </button>
        )}
        {!compact && (
          <span className="source-badge">
            {source === 'recording' ? '🔊 Pakistani Urdu voice' : `🤖 Synthesized voice${voice ? ` (${voice.name})` : ''}`}
          </span>
        )}
      </div>
      {msg && (
        <p className="small muted" role="status">
          {msg}
        </p>
      )}
    </div>
  );
}

export function Modal({ title, children, onClose, labelledBy = 'modal-title' }: { title: string; children: ReactNode; onClose: () => void; labelledBy?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button, [href], input, select')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [onClose]);
  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={labelledBy} ref={ref}>
        <h2 id={labelledBy}>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  body,
  confirm,
  danger,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: ReactNode;
  confirm: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="muted">{body}</div>
      <div className="row" style={{ marginTop: 18, justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button className={`btn ${danger ? 'danger' : 'primary'}`} onClick={onConfirm}>
          {confirm}
        </button>
      </div>
    </Modal>
  );
}

/** Toasts (achievements) dismiss themselves after this long. */
const TOAST_MS = 4000;

export function Toasts() {
  const toasts = useToasts();
  const shownAt = useRef(new Map<number, number>());
  // Each toast goes by itself after 4 seconds.
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const t of toasts) {
      if (!shownAt.current.has(t.id)) shownAt.current.set(t.id, Date.now());
      const left = TOAST_MS - (Date.now() - shownAt.current.get(t.id)!);
      timers.push(setTimeout(() => store.toasts.dismiss(t.id), Math.max(0, left)));
    }
    for (const id of [...shownAt.current.keys()]) if (!toasts.some((t) => t.id === id)) shownAt.current.delete(id);
    return () => timers.forEach(clearTimeout);
  }, [toasts]);
  // A new screen clears toasts that were already on show (one raised by the move itself stays).
  useEffect(() => {
    const onRoute = () => {
      const now = Date.now();
      for (const t of store.toasts.get()) if (now - (shownAt.current.get(t.id) ?? now) > 600) store.toasts.dismiss(t.id);
    };
    window.addEventListener('hashchange', onRoute);
    return () => window.removeEventListener('hashchange', onRoute);
  }, []);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div className="toast" key={t.id} role="status">
          <span style={{ fontSize: '1.5rem' }} aria-hidden>
            {t.icon}
          </span>
          <div className="grow">
            <strong>{t.title}</strong>
            {t.body && <div className="small">{t.body}</div>}
          </div>
          <button className="icon-btn" style={{ color: 'inherit' }} aria-label="Dismiss" onClick={() => store.toasts.dismiss(t.id)}>
            <IconX />
          </button>
        </div>
      ))}
    </div>
  );
}

export function PageHead({ title, backTo, actions }: { title: string; backTo?: string; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <div className="row">
        {backTo && (
          <a className="icon-btn" href={href(backTo)} aria-label="Back">
            <IconBack />
          </a>
        )}
        <h1>{title}</h1>
      </div>
      {actions && <div className="head-actions">{actions}</div>}
    </header>
  );
}

export function CardLink({ to, icon, title, sub, accent, right }: { to: string; icon: ReactNode; title: string; sub?: ReactNode; accent?: boolean; right?: ReactNode }) {
  return (
    <a className="card-link" href={href(to)}>
      <span className={`icon-bubble ${accent ? 'accent' : ''}`} aria-hidden>
        {icon}
      </span>
      <span className="grow">
        <strong>{title}</strong>
        {sub && <div className="small muted">{sub}</div>}
      </span>
      {right}
      <IconChevron className="chev" width={20} height={20} />
    </a>
  );
}

export function ProgressBar({ value, label, className }: { value: number; label: string; className?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div className={className ? `progress ${className}` : 'progress'} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
