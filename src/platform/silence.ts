// A tiny silent WAV, built in code so no extra file ships. Playing it on the shared audio
// element inside the learner's first tap "unlocks" that element on iPhone (see services/audio.ts).

/** 16-bit mono PCM WAV of `samples` zero samples: a 44-byte header followed by the data. */
export function silentWavBytes(samples = 400, sampleRate = 8000): Uint8Array {
  const dataBytes = samples * 2;
  const bytes = new Uint8Array(44 + dataBytes); // all zeros: 16-bit silence is 0
  const view = new DataView(bytes.buffer);
  const ascii = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) bytes[offset + i] = s.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true); // file size minus the first 8 bytes
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  view.setUint32(40, dataBytes, true);
  return bytes;
}

let cached: string | null = null;

/** The silent WAV as a data: URI (about 1 KB). */
export function silentWavDataUri(): string {
  if (cached) return cached;
  let bin = '';
  for (const b of silentWavBytes()) bin += String.fromCharCode(b);
  cached = 'data:audio/wav;base64,' + btoa(bin);
  return cached;
}
