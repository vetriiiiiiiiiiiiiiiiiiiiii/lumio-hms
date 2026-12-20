import { BYTES_PER_MS, pcmToWav } from './audio';

/**
 * A recording of both sides of the call, made only after the caller agreed. The caller's stream is
 * the clock (it arrives in real time, including while the receptionist speaks); the receptionist's
 * speech is mixed in where it started, and cut where the caller interrupted it.
 */
export class CallRecorder {
  private readonly caller: Buffer[] = [];
  private callerBytes = 0;
  private readonly agent: Array<{ at: number; pcm: Buffer }> = [];

  constructor(private readonly maxMs = 30 * 60_000) {}

  get full() { return this.callerBytes >= this.maxMs * BYTES_PER_MS; }

  callerAudio(pcm: Buffer) {
    if (this.full) return;
    this.caller.push(Buffer.from(pcm));
    this.callerBytes += pcm.length;
  }

  agentAudio(pcm: Buffer) {
    if (!this.full) this.agent.push({ at: this.callerBytes, pcm });
  }

  /** The caller talked over the receptionist: the rest of that clip was never heard. */
  cut() {
    const last = this.agent.at(-1);
    if (!last) return;
    const heard = this.callerBytes - last.at;
    if (heard >= 0 && heard < last.pcm.length) last.pcm = last.pcm.subarray(0, heard - (heard % 2));
  }

  get seconds() { return Math.round(this.length() / BYTES_PER_MS / 1000); }

  private length() {
    return Math.max(this.callerBytes, ...this.agent.map((a) => a.at + a.pcm.length));
  }

  /** Both sides mixed into one 8 kHz WAV file, or null if nothing was captured. */
  wav(): Buffer | null {
    const len = this.length();
    if (!len) return null;
    const mix = new Int32Array(Math.ceil(len / 2));
    let o = 0;
    for (const b of this.caller) {
      for (let i = 0; i + 1 < b.length; i += 2) mix[(o + i) / 2]! += b.readInt16LE(i);
      o += b.length;
    }
    for (const a of this.agent) for (let i = 0; i + 1 < a.pcm.length; i += 2) mix[(a.at + i) / 2]! += a.pcm.readInt16LE(i);
    const out = Buffer.alloc(mix.length * 2);
    for (let i = 0; i < mix.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, mix[i]!)), i * 2);
    return pcmToWav(out);
  }
}
