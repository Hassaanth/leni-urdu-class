// Local "record & compare" using MediaRecorder. Audio stays in memory as a blob URL,
// is never uploaded or saved, and is discarded when the learner moves on.
import { markMicDenied } from './speech';

export function recorderSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof window !== 'undefined' &&
    typeof (window as unknown as { MediaRecorder?: unknown }).MediaRecorder !== 'undefined' &&
    window.isSecureContext
  );
}

function pickMime(): string | undefined {
  // mp4 first: it is what iPhone records and plays back reliably.
  const candidates = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  return candidates.find((t) => {
    try {
      return MediaRecorder.isTypeSupported(t);
    } catch {
      return false;
    }
  });
}

export type RecorderError = 'not-allowed' | 'no-mic' | 'unsupported' | 'unknown';

export interface ActiveRecording {
  /** Live input level 0–1, for the listening indicator. */
  level(): number;
  stop(): Promise<Blob | null>;
  cancel(): void;
}

export async function startRecording(maxMs = 15000): Promise<ActiveRecording> {
  if (!recorderSupported()) throw Object.assign(new Error('unsupported'), { kind: 'unsupported' as RecorderError });

  // Level meter (optional — AudioContext may be unavailable). Created and resumed right here,
  // still inside the learner's tap and before waiting for the microphone: on iPhone a context
  // created after an await starts suspended and the meter would stay flat.
  let ctx: AudioContext | null = null;
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AC) {
      ctx = new AC();
      if (ctx.state === 'suspended') ctx.resume().catch(() => undefined);
    }
  } catch {
    ctx = null;
  }
  const closeCtx = () => {
    ctx?.close().catch(() => undefined);
  };

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    closeCtx();
    const name = (e as DOMException)?.name;
    const kind: RecorderError = name === 'NotAllowedError' || name === 'SecurityError' ? 'not-allowed' : name === 'NotFoundError' ? 'no-mic' : 'unknown';
    if (kind === 'not-allowed') markMicDenied();
    throw Object.assign(new Error(kind), { kind });
  }

  // The microphone is released (tracks stopped) as soon as recording stops, so iPhone switches
  // its audio back to the loudspeaker for the model and "play mine".
  const release = () => {
    stream.getTracks().forEach((t) => t.stop());
    closeCtx();
  };

  const mime = pickMime();
  let rec: MediaRecorder;
  try {
    rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  } catch {
    try {
      rec = new MediaRecorder(stream);
    } catch {
      release();
      throw Object.assign(new Error('unknown'), { kind: 'unknown' as RecorderError });
    }
  }
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };

  let analyser: AnalyserNode | null = null;
  let buf: Uint8Array | null = null;
  try {
    if (ctx) {
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      buf = new Uint8Array(analyser.fftSize);
    }
  } catch {
    analyser = null;
  }

  let resolveStop: (b: Blob | null) => void = () => undefined;
  const stopped = new Promise<Blob | null>((r) => (resolveStop = r));
  let cancelled = false;
  rec.onstop = () => {
    release();
    resolveStop(cancelled || !chunks.length ? null : new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' }));
  };
  rec.start();
  const timer = setTimeout(() => rec.state !== 'inactive' && rec.stop(), maxMs);

  return {
    level() {
      if (!analyser || !buf) return 0.3;
      analyser.getByteTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      return Math.min(1, peak / 64);
    },
    stop() {
      clearTimeout(timer);
      if (rec.state !== 'inactive') rec.stop();
      return stopped;
    },
    cancel() {
      cancelled = true;
      clearTimeout(timer);
      if (rec.state !== 'inactive') rec.stop();
      else release();
    },
  };
}
