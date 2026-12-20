import type { WebSocket } from 'ws';
import { playMs, type CallLine } from './call';

/**
 * Exotel Voicebot applet stream: JSON text frames over a WebSocket, audio as base64 16-bit 8 kHz
 * mono PCM. Incoming events: connected, start, media, dtmf, mark, stop. Outgoing: media, mark, clear.
 * Written to Exotel's published Voicebot protocol; verify with a real Exotel account before go-live.
 */
export interface ExotelStart {
  stream_sid: string;
  call_sid: string;
  from?: string;
  to?: string;
  custom_parameters?: Record<string, string>;
}
export type ExotelEvent =
  | { event: 'connected' }
  | { event: 'start'; stream_sid?: string; start: ExotelStart }
  | { event: 'media'; stream_sid?: string; media: { payload: string } }
  | { event: 'dtmf'; dtmf: { digit: string } }
  | { event: 'mark'; mark: { name: string } }
  | { event: 'stop'; stop?: { reason?: string } };

const CHUNK = 3200; // 100 ms; Exotel wants multiples of 320 bytes

export class ExotelLine implements CallLine {
  private n = 0;
  private readonly marks = new Map<string, () => void>();

  constructor(private readonly ws: WebSocket, private readonly streamSid: string, private readonly onFinish: (transfer: boolean) => void) {}

  play(pcm: Buffer): Promise<void> {
    if (this.ws.readyState !== this.ws.OPEN) return Promise.resolve();
    for (let o = 0; o < pcm.length; o += CHUNK) {
      let chunk = pcm.subarray(o, o + CHUNK);
      if (chunk.length % 320) chunk = Buffer.concat([chunk, Buffer.alloc(320 - (chunk.length % 320))]);
      this.send({ event: 'media', stream_sid: this.streamSid, media: { payload: chunk.toString('base64') } });
    }
    const name = `say-${++this.n}`;
    this.send({ event: 'mark', stream_sid: this.streamSid, mark: { name } });
    // Exotel echoes the mark once the audio has played; fall back to the clip's length.
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        this.marks.delete(name);
        resolve();
      };
      const t = setTimeout(done, playMs(pcm) + 2000);
      t.unref?.();
      this.marks.set(name, done);
    });
  }

  clear() {
    this.send({ event: 'clear', stream_sid: this.streamSid });
    for (const done of [...this.marks.values()]) done();
  }

  marked(name: string) {
    this.marks.get(name)?.();
  }

  decide(transfer: boolean) {
    this.onFinish(transfer);
  }

  finish(transfer: boolean) {
    this.onFinish(transfer);
    for (const done of [...this.marks.values()]) done();
    // Closing the stream ends the Voicebot applet; the Exotel flow then asks /exotel/after-bot.
    if (this.ws.readyState === this.ws.OPEN) this.ws.close(1000, transfer ? 'transfer' : 'done');
  }

  private send(m: unknown) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(m));
  }
}

/** Exotel numbers ("09876543210", "919876543210", "+919876543210") to E.164; anything else is dropped. */
export function toE164(n: string | undefined): string | undefined {
  if (!n) return undefined;
  const d = n.replace(/\D/g, '');
  if (n.trim().startsWith('+') && d.length >= 10 && d.length <= 15) return `+${d}`;
  if (d.length === 10) return `+91${d}`;
  if (d.length === 11 && d.startsWith('0')) return `+91${d.slice(1)}`;
  if (d.length === 12 && d.startsWith('91')) return `+${d}`;
  return undefined;
}
