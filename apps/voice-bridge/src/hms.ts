/** The HMS side of a call. The bridge never touches the database: everything goes through these routes. */
export type Lang = 'en' | 'ta';
export interface StartedCall { callId: string; callNumber: string; language: Lang; greeting: string; policy: string | string[]; tools: string[]; recordCalls: boolean; keepTranscripts: boolean; timezone: string }
export interface ToolSpec { name: string; parameters: Record<string, unknown> }
export type ScreenResult = { emergency: false } | { emergency: true; say: string; transferTo: string };
export type TransferReason = 'CALLER_REQUEST' | 'NOT_UNDERSTOOD' | 'BOOKING_FAILED' | 'COMPLAINT' | 'ACCOUNT_HELP' | 'EXCEPTION' | 'EMERGENCY';

export class HmsError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export class HmsBridge {
  constructor(private readonly baseUrl: string, private readonly token: string, private readonly timeoutMs = 10_000) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/voice/bridge${path}`, {
        method,
        headers: { Authorization: `Bearer ${this.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new HmsError(`HMS unreachable: ${(e as Error).message}`, 0);
    }
    const json = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
    if (!res.ok) throw new HmsError(json?.error?.message ?? `HMS ${res.status}`, res.status, json?.error?.code);
    return json as T;
  }

  tools() { return this.call<ToolSpec[]>('GET', '/tools'); }
  start(body: { hospitalId: string; provider: string; providerCallId: string; direction: 'INBOUND' | 'OUTBOUND'; callerNumber?: string; language: Lang }) { return this.call<StartedCall>('POST', '/calls', body); }
  screen(callId: string, text: string) { return this.call<ScreenResult>('POST', `/calls/${callId}/screen`, { text }); }
  /** A tool's own refusals come back as ok:false in a 200; only real failures throw. */
  tool(callId: string, name: string, input: unknown) { return this.call<Record<string, unknown>>('POST', `/calls/${callId}/tools/${encodeURIComponent(name)}`, input ?? {}); }
  transfer(callId: string, reason: TransferReason, note?: string) { return this.call<{ transferTo: string; say: string }>('POST', `/calls/${callId}/transfer`, { reason, note }); }
  transcript(callId: string, seq: number, speaker: 'caller' | 'agent', text: string) { return this.call<unknown>('POST', `/calls/${callId}/transcript`, { seq, speaker, text: text.slice(0, 2000) }); }
  consent(callId: string, type: 'RECORDING' | 'TRANSCRIPT', granted: boolean) { return this.call<unknown>('POST', `/calls/${callId}/consent`, { type, granted }); }
  /** Uploads the call recording (only allowed after the caller agreed; the HMS checks again). */
  async recording(callId: string, wav: Buffer, durationSeconds: number): Promise<void> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'call.wav');
    form.append('durationSeconds', String(durationSeconds));
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/voice/bridge/calls/${callId}/recording`, { method: 'POST', headers: { Authorization: `Bearer ${this.token}` }, body: form, signal: AbortSignal.timeout(60_000) });
    } catch (e) {
      throw new HmsError(`HMS unreachable: ${(e as Error).message}`, 0);
    }
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      throw new HmsError(json?.error?.message ?? `HMS ${res.status}`, res.status, json?.error?.code);
    }
  }
  end(callId: string, body: { status: 'COMPLETED' | 'FAILED' | 'ABANDONED'; durationSeconds?: number; errorCode?: string }) { return this.call<unknown>('POST', `/calls/${callId}/end`, body); }
}
