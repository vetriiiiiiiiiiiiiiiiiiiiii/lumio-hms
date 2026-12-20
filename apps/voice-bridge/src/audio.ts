/** Telephone audio: 16-bit little-endian mono PCM at 8 kHz (what Exotel streams). */
export const SAMPLE_RATE = 8000;
export const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000; // 16
export const FRAME_BYTES = 320; // 20 ms

export function pcmToWav(pcm: Buffer, sampleRate = SAMPLE_RATE): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Reads 16-bit mono PCM out of a WAV file, resampling to 8 kHz if needed. */
export function wavToPcm(wav: Buffer): Buffer {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAV file');
  let off = 12, rate = SAMPLE_RATE, channels = 1, bits = 16;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4), size = wav.readUInt32LE(off + 4);
    if (id === 'fmt ') { channels = wav.readUInt16LE(off + 10); rate = wav.readUInt32LE(off + 12); bits = wav.readUInt16LE(off + 22); }
    if (id === 'data') {
      if (bits !== 16) throw new Error(`Unsupported WAV: ${bits}-bit`);
      let pcm = wav.subarray(off + 8, Math.min(wav.length, off + 8 + size));
      if (channels > 1) pcm = downmix(pcm, channels);
      return rate === SAMPLE_RATE ? Buffer.from(pcm) : resample(pcm, rate, SAMPLE_RATE);
    }
    off += 8 + size + (size % 2);
  }
  throw new Error('WAV has no data');
}

function downmix(pcm: Buffer, channels: number): Buffer {
  const frames = Math.floor(pcm.length / (2 * channels)), out = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) {
    let s = 0;
    for (let c = 0; c < channels; c++) s += pcm.readInt16LE((i * channels + c) * 2);
    out.writeInt16LE(Math.round(s / channels), i * 2);
  }
  return out;
}

/** Linear-interpolation resampler; good enough for speech on a phone line. */
export function resample(pcm: Buffer, from: number, to: number): Buffer {
  const n = Math.floor(pcm.length / 2), m = Math.floor((n * to) / from), out = Buffer.alloc(m * 2);
  for (let i = 0; i < m; i++) {
    const x = (i * from) / to, j = Math.floor(x), f = x - j;
    const a = pcm.readInt16LE(Math.min(j, n - 1) * 2), b = pcm.readInt16LE(Math.min(j + 1, n - 1) * 2);
    out.writeInt16LE(Math.round(a + (b - a) * f), i * 2);
  }
  return out;
}

/** Root-mean-square level of a frame, 0..32767. */
export function rms(frame: Buffer): number {
  const n = Math.floor(frame.length / 2);
  if (!n) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) { const v = frame.readInt16LE(i * 2); s += v * v; }
  return Math.sqrt(s / n);
}

/**
 * Splits the caller's audio into utterances: speech starts after a few loud frames and ends after
 * a stretch of quiet. Adapts to line noise so a hissy line is not taken for speech.
 */
export class UtteranceDetector {
  private noise = 200;
  private speaking = false;
  private loud = 0;
  private quiet = 0;
  private voiced = 0;
  private buf: Buffer[] = [];
  private bytes = 0;

  constructor(
    private readonly onUtterance: (pcm: Buffer) => void,
    private readonly onSpeechStart: () => void = () => undefined,
    /** minSpeechMs counts loud audio only, so a click followed by silence is not an utterance. */
    private readonly opts = { startFrames: 4, endSilenceMs: 700, minSpeechMs: 200, maxMs: 15_000 },
  ) {}

  get inSpeech() { return this.speaking; }

  push(chunk: Buffer) {
    for (let o = 0; o + FRAME_BYTES <= chunk.length; o += FRAME_BYTES) this.frame(chunk.subarray(o, o + FRAME_BYTES));
  }

  private frame(f: Buffer) {
    const level = rms(f);
    const isLoud = level > Math.max(500, this.noise * 3);
    if (!this.speaking) {
      if (!isLoud) this.noise = this.noise * 0.95 + level * 0.05;
      this.loud = isLoud ? this.loud + 1 : 0;
      this.buf.push(f); this.bytes += f.length;
      // Keep ~200 ms before speech so the first syllable is not clipped.
      while (this.bytes > 200 * BYTES_PER_MS) { this.bytes -= this.buf.shift()!.length; }
      if (this.loud >= this.opts.startFrames) { this.speaking = true; this.quiet = 0; this.voiced = this.loud * 20; this.onSpeechStart(); }
      return;
    }
    this.buf.push(f); this.bytes += f.length;
    this.quiet = isLoud ? 0 : this.quiet + 20;
    if (isLoud) this.voiced += 20;
    if (this.quiet >= this.opts.endSilenceMs || this.bytes >= this.opts.maxMs * BYTES_PER_MS) this.finish();
  }

  private finish() {
    const pcm = Buffer.concat(this.buf);
    const voiced = this.voiced;
    this.buf = []; this.bytes = 0; this.speaking = false; this.loud = 0; this.quiet = 0; this.voiced = 0;
    if (voiced >= this.opts.minSpeechMs) this.onUtterance(pcm);
  }
}
