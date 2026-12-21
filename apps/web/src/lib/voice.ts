import { useStore } from './store';

/**
 * Voice I/O.
 *  - Speech output uses the operating system's on-device voices (Web Speech synthesis).
 *  - Speech input is push-to-talk only: audio is captured while the button is held, encoded as
 *    16 kHz mono WAV in the browser, and sent ONLY to COGNITION's local server, which forwards it
 *    to a locally configured whisper.cpp server. Nothing is sent anywhere else, and the
 *    microphone is never left open.
 */

type Listener = (level: number) => void;
const levelListeners = new Set<Listener>();
export function onVoiceLevel(fn: Listener) {
  levelListeners.add(fn);
  return () => levelListeners.delete(fn);
}
function emitLevel(v: number) {
  for (const l of levelListeners) l(v);
}

function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' (code block omitted) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\$\$[\s\S]*?\$\$/g, ' (formula) ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>|~-]{1,3}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function speak(id: string, markdown: string) {
  if (!('speechSynthesis' in window)) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(plainText(markdown).slice(0, 4000));
  const voices = window.speechSynthesis.getVoices();
  const local = voices.find((v) => v.localService && /^en/i.test(v.lang)) ?? voices.find((v) => v.localService);
  if (local) u.voice = local;
  u.rate = 1.02;
  u.onstart = () => useStore.getState().setSpeaking(id);
  // Word boundaries are real playback events; each pulse is scaled by the spoken word's length.
  u.onboundary = (e) => emitLevel(Math.min(1, 0.35 + (e.charLength || 4) / 12));
  u.onend = u.onerror = () => {
    emitLevel(0);
    if (useStore.getState().speaking === id) useStore.getState().setSpeaking(null);
  };
  window.speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  emitLevel(0);
  useStore.getState().setSpeaking(null);
}

function encodeWav(samples: Float32Array, rate: number): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function downsample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input;
  const ratio = from / to;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / Math.max(1, end - start);
  }
  return out;
}

export interface Recording {
  stop(): Promise<Blob>;
  cancel(): void;
}

/** Starts push-to-talk capture. Resolves once the microphone is open. */
export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  // ScriptProcessor is deprecated but universally available and adequate for short push-to-talk clips.
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  proc.onaudioprocess = (e) => chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
  src.connect(analyser);
  src.connect(proc);
  proc.connect(ctx.destination);
  const data = new Uint8Array(analyser.fftSize);
  let raf = 0;
  const meter = () => {
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (const d of data) peak = Math.max(peak, Math.abs(d - 128) / 128);
    emitLevel(Math.min(1, peak * 1.6));
    raf = requestAnimationFrame(meter);
  };
  meter();
  const cleanup = () => {
    cancelAnimationFrame(raf);
    emitLevel(0);
    proc.disconnect();
    src.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
  };
  return {
    async stop() {
      const rate = ctx.sampleRate;
      cleanup();
      const total = chunks.reduce((n, c) => n + c.length, 0);
      const all = new Float32Array(total);
      let off = 0;
      for (const c of chunks) {
        all.set(c, off);
        off += c.length;
      }
      return encodeWav(downsample(all, rate, 16000), 16000);
    },
    cancel: cleanup,
  };
}
