import { pcmToWav, wavToPcm } from './audio';
import type { Lang } from './hms';

export interface SpeechToText { transcribe(pcm: Buffer, lang: Lang): Promise<string> }
export interface TextToSpeech { synthesize(text: string, lang: Lang): Promise<Buffer> }

const LOCALE: Record<Lang, string> = { en: 'en-IN', ta: 'ta-IN' };

export class SpeechError extends Error {}

/**
 * Sarvam AI speech recognition and synthesis (Indian English and Tamil). Written to Sarvam's
 * published REST API; not yet exercised against the live service (needs an account).
 */
export class SarvamSpeech implements SpeechToText, TextToSpeech {
  constructor(private readonly o: { apiKey: string; baseUrl: string; sttModel: string; ttsModel: string; speaker: string; timeoutMs?: number }) {}

  async transcribe(pcm: Buffer, lang: Lang): Promise<string> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(pcmToWav(pcm))], { type: 'audio/wav' }), 'utterance.wav');
    form.append('model', this.o.sttModel);
    form.append('language_code', LOCALE[lang]);
    const r = await this.post('/speech-to-text', form);
    return String((r as { transcript?: string }).transcript ?? '').trim();
  }

  async synthesize(text: string, lang: Lang): Promise<Buffer> {
    const r = (await this.post('/text-to-speech', JSON.stringify({ text, target_language_code: LOCALE[lang], speaker: this.o.speaker, model: this.o.ttsModel, speech_sample_rate: 8000 }), 'application/json')) as { audios?: string[] };
    const audio = r.audios?.[0];
    if (!audio) throw new SpeechError('Speech synthesis returned no audio');
    return wavToPcm(Buffer.from(audio, 'base64'));
  }

  private async post(path: string, body: FormData | string, contentType?: string): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(`${this.o.baseUrl.replace(/\/$/, '')}${path}`, {
        method: 'POST',
        headers: { 'api-subscription-key': this.o.apiKey, ...(contentType ? { 'Content-Type': contentType } : {}) },
        body,
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
      });
    } catch (e) {
      throw new SpeechError(`Speech service unreachable: ${(e as Error).message}`);
    }
    if (!res.ok) throw new SpeechError(`Speech service ${res.status}`);
    return res.json();
  }
}
