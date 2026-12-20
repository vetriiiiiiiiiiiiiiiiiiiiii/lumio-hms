import { BYTES_PER_MS } from './audio';

/** Prices used to work out what one call cost. Every one must be set, or no cost is reported. */
export interface CostRates {
  /** Rupees per US dollar, for the language model's dollar prices. */
  usdInr?: number;
  /** Claude prices in US dollars per million tokens. */
  claude: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  /** Speech recognition, paise per minute of caller audio. */
  sttPaisePerMinute?: number;
  /** Speech synthesis, paise per 10,000 characters. */
  ttsPaisePer10kChars?: number;
  /** The phone line, paise per started minute. */
  telephonyPaisePerMinute?: number;
}

export interface TokenUsage { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }

export class CostMeter {
  private tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  private sttMs = 0;
  private ttsChars = 0;

  constructor(private readonly rates: CostRates) {}

  model(u: TokenUsage) {
    this.tokens.input += u.input_tokens ?? 0;
    this.tokens.output += u.output_tokens ?? 0;
    this.tokens.cacheRead += u.cache_read_input_tokens ?? 0;
    this.tokens.cacheWrite += u.cache_creation_input_tokens ?? 0;
  }
  recognized(pcm: Buffer) { this.sttMs += pcm.length / BYTES_PER_MS; }
  spoken(text: string) { this.ttsChars += text.length; }

  /** Whole paise, or undefined if any price is missing (a partial figure would mislead). */
  paise(durationSeconds: number): number | undefined {
    const r = this.rates, c = r.claude;
    if ([r.usdInr, c.input, c.output, c.cacheRead, c.cacheWrite, r.sttPaisePerMinute, r.ttsPaisePer10kChars, r.telephonyPaisePerMinute].some((v) => v === undefined)) return undefined;
    const usd = (this.tokens.input * c.input! + this.tokens.output * c.output! + this.tokens.cacheRead * c.cacheRead! + this.tokens.cacheWrite * c.cacheWrite!) / 1_000_000;
    const total = usd * r.usdInr! * 100
      + (this.sttMs / 60_000) * r.sttPaisePerMinute!
      + (this.ttsChars / 10_000) * r.ttsPaisePer10kChars!
      + Math.max(1, Math.ceil(durationSeconds / 60)) * r.telephonyPaisePerMinute!; // a connected call bills at least one minute
    return Math.round(total);
  }

  get usage() { return { ...this.tokens, sttSeconds: Math.round(this.sttMs / 1000), ttsChars: this.ttsChars }; }
}
