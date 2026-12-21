import { BYTES_PER_MS, UtteranceDetector } from './audio';
import type { ReceptionistAgent, AgentTurn } from './agent';
import type { HmsBridge, Lang, StartedCall, ToolSpec, TransferReason } from './hms';
import type { SpeechToText, TextToSpeech } from './speech';
import { CONSENT_PHRASES, consentQuestion, yesOrNo, type ConsentType } from './consent';
import { CostMeter, type CostRates } from './cost';
import { CallRecorder } from './recorder';

/** What the call session needs from the phone line (Exotel, or a test double). */
export interface CallLine {
  /** Sends audio; resolves when the caller has heard it (or it was cut off). */
  play(pcm: Buffer): Promise<void>;
  /** Stops audio that is still playing (the caller started speaking). */
  clear(): void;
  /** Ends the AI part of the call; transfer means the phone flow connects the caller to staff. */
  finish(transfer: boolean): void;
  /** Records the outcome early (before a goodbye or hold message), so a line that drops meanwhile still gets it. */
  decide(transfer: boolean): void;
}

export interface CallMeta { hospitalId: string; providerCallId: string; direction: 'INBOUND' | 'OUTBOUND'; callerNumber?: string; language: Lang; outboundScript?: string }

const PHRASES: Record<Lang, { again: string; still: string; bye: string; trouble: string }> = {
  en: {
    again: 'Sorry, I did not catch that. Could you say it again?',
    still: 'Are you still there?',
    bye: 'Thank you for calling. Goodbye.',
    trouble: 'Sorry, something went wrong on my side. I am connecting you to a member of our staff.',
  },
  ta: {
    again: 'மன்னிக்கவும், எனக்குப் புரியவில்லை. மீண்டும் சொல்ல முடியுமா?',
    still: 'நீங்கள் இன்னும் இணைப்பில் இருக்கிறீர்களா?',
    bye: 'அழைத்ததற்கு நன்றி. வணக்கம்.',
    trouble: 'மன்னிக்கவும், ஒரு சிக்கல் ஏற்பட்டது. உங்களை மருத்துவமனை ஊழியரிடம் இணைக்கிறேன்.',
  },
};

export interface SessionDeps {
  hms: HmsBridge;
  stt: SpeechToText;
  tts: TextToSpeech;
  tools: () => Promise<ToolSpec[]>;
  makeAgent: (call: StartedCall, tools: ToolSpec[], meter: CostMeter) => ReceptionistAgent;
  rates?: CostRates;
  silencePromptMs: number;
  silencePromptsBeforeHangup: number;
  log: (msg: string, extra?: Record<string, unknown>) => void;
}

/**
 * One phone call. Speech is cut into utterances; each is transcribed, screened for emergencies by
 * the HMS before the model sees it, answered, and spoken back. Whenever anything fails, the caller
 * is handed to a person rather than left in silence.
 */
export class CallSession {
  private call?: StartedCall;
  private agent?: ReceptionistAgent;
  private lang: Lang;
  private readonly detector: UtteranceDetector;
  private busy = false;
  /** The greeting and consent question are still being said: nothing the caller says is acted on yet. */
  private opening = true;
  private playing = false;
  private done = false;
  private seq = 0;
  private misses = 0;
  private prompts = 0;
  private silenceTimer?: NodeJS.Timeout;
  private readonly startedAt = Date.now();
  private exchanged = false;
  private ended = false;
  /** Waiting for the caller's yes or no to keeping a recording or transcript. */
  private consentFor: ConsentType[] = [];
  private consentAsks = 0;
  private transcriptOk = false;
  private recorder?: CallRecorder;
  private readonly meter: CostMeter;

  constructor(private readonly line: CallLine, private readonly meta: CallMeta, private readonly d: SessionDeps) {
    this.lang = meta.language;
    this.meter = new CostMeter(d.rates ?? { claude: {} });
    this.detector = new UtteranceDetector((pcm) => void this.onUtterance(pcm), () => this.onSpeechStart());
  }

  get callId() { return this.call?.callId; }

  async start() {
    try {
      this.call = await this.d.hms.start({ hospitalId: this.meta.hospitalId, provider: 'exotel', providerCallId: this.meta.providerCallId, direction: this.meta.direction, callerNumber: this.meta.callerNumber, language: this.meta.language });
      this.lang = this.call.language;
      this.agent = this.d.makeAgent(this.call, await this.d.tools(), this.meter);
      await this.say(this.meta.outboundScript ? `${this.call.greeting} ${this.meta.outboundScript}` : this.call.greeting);
      // Nothing is recorded or kept until the caller agrees on this call.
      this.consentFor = [...(this.call.recordCalls ? (['RECORDING'] as const) : []), ...(this.call.keepTranscripts ? (['TRANSCRIPT'] as const) : [])];
      if (this.consentFor.length) await this.say(consentQuestion(this.lang, this.consentFor));
      // Listen only now. Words that ended before this point (for example a "hello" over the greeting)
      // are not answered, so nothing reaches the model before the caller has been asked about keeping it.
      this.opening = false;
      this.armSilence();
    } catch (e) {
      // Receptionist off, HMS down, or speech failing: the caller goes to a person.
      this.d.log('call start failed; transferring', { error: (e as Error).message });
      await this.handOver('EXCEPTION', 'The AI receptionist could not start.', true);
    }
  }

  /** Raw caller audio from the line. */
  audio(pcm: Buffer) {
    if (this.done) return;
    this.recorder?.callerAudio(pcm);
    this.detector.push(pcm);
  }

  /** The caller hung up or the line closed. */
  async closed() {
    if (this.ended) return;
    this.ended = true;
    this.stop();
    if (!this.call) return;
    const durationSeconds = Math.round((Date.now() - this.startedAt) / 1000);
    const wav = this.recorder?.wav();
    if (wav && this.recorder) await this.d.hms.recording(this.call.callId, wav, this.recorder.seconds).catch((e) => this.d.log('recording upload failed', { error: (e as Error).message, callId: this.call?.callId }));
    const costPaise = this.meter.paise(durationSeconds);
    await this.d.hms.end(this.call.callId, { status: this.exchanged ? 'COMPLETED' : 'ABANDONED', durationSeconds, ...(costPaise !== undefined ? { costPaise } : {}) }).catch((e) => this.d.log('end failed', { error: (e as Error).message }));
  }

  private onSpeechStart() {
    this.clearSilence();
    if (this.playing) {
      // Barge-in: the caller talks over the receptionist, so stop speaking and listen.
      this.line.clear();
      this.recorder?.cut();
      this.playing = false;
    }
  }

  private async onUtterance(pcm: Buffer) {
    if (this.done || this.busy || this.opening || !this.call || !this.agent) return;
    this.busy = true;
    try {
      this.meter.recognized(pcm);
      const text = await this.d.stt.transcribe(pcm, this.lang);
      if (!text) {
        if (++this.misses >= 3) return void (await this.handOver('NOT_UNDERSTOOD'));
        await this.say(PHRASES[this.lang].again);
        return;
      }
      this.misses = 0;
      this.prompts = 0;
      this.exchanged = true;
      if (this.consentFor.length) return void (await this.consentAnswer(text));
      if (this.transcriptOk) void this.d.hms.transcript(this.call.callId, this.seq++, 'caller', text).catch(() => undefined);

      // Emergencies are screened by the HMS before the model sees the words.
      const screen = await this.d.hms.screen(this.call.callId, text);
      if (screen.emergency) {
        this.line.decide(true);
        await this.say(screen.say);
        return this.end(true);
      }

      const turn: AgentTurn = await this.agent.reply(text);
      if (turn.transfer) this.line.decide(true);
      if (turn.say) {
        if (this.transcriptOk) void this.d.hms.transcript(this.call.callId, this.seq++, 'agent', turn.say).catch(() => undefined);
        await this.say(turn.say);
      }
      if (turn.transfer) return void (await this.handOver(turn.transfer.reason, turn.transfer.note, !turn.say));
      if (turn.hangup) {
        if (!turn.say) await this.say(PHRASES[this.lang].bye);
        return this.end(false);
      }
    } catch (e) {
      this.d.log('turn failed; transferring', { error: (e as Error).message, callId: this.call?.callId });
      await this.handOver('EXCEPTION', 'The AI receptionist hit an error.', true);
    } finally {
      this.busy = false;
      this.armSilence();
    }
  }

  /** The caller's answer to the consent question. Unclear twice counts as no. */
  private async consentAnswer(text: string) {
    const answer = yesOrNo(text);
    if (answer === undefined && ++this.consentAsks < 2) return this.say(CONSENT_PHRASES[this.lang].again);
    const granted = answer === true;
    const types = this.consentFor;
    this.consentFor = [];
    for (const type of types) await this.d.hms.consent(this.call!.callId, type, granted).catch((e) => this.d.log('consent record failed', { error: (e as Error).message }));
    if (granted && types.includes('RECORDING')) this.recorder = new CallRecorder();
    this.transcriptOk = granted && types.includes('TRANSCRIPT');
    await this.say(CONSENT_PHRASES[this.lang][granted ? 'yes' : 'no']);
  }

  private async handOver(reason: TransferReason, note?: string, speak = true) {
    if (this.done) return;
    this.line.decide(true);
    let say: string | undefined;
    if (this.call) {
      try {
        say = (await this.d.hms.transfer(this.call.callId, reason, note)).say;
      } catch (e) {
        this.d.log('transfer record failed', { error: (e as Error).message });
      }
    }
    if (speak) await this.say(say ?? PHRASES[this.lang].trouble).catch(() => undefined);
    this.end(true);
  }

  private async say(text: string) {
    if (this.done || !text) return;
    this.meter.spoken(text);
    const pcm = await this.d.tts.synthesize(text, this.lang);
    this.recorder?.agentAudio(pcm);
    this.playing = true;
    try {
      await this.line.play(pcm);
    } finally {
      this.playing = false;
    }
  }

  private armSilence() {
    this.clearSilence();
    if (this.done) return;
    this.silenceTimer = setTimeout(() => void this.onSilence(), this.d.silencePromptMs);
    this.silenceTimer.unref?.();
  }

  private clearSilence() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = undefined;
  }

  private async onSilence() {
    if (this.done || this.busy || this.detector.inSpeech) return;
    try {
      if (this.prompts >= this.d.silencePromptsBeforeHangup) {
        await this.say(PHRASES[this.lang].bye);
        return this.end(false);
      }
      this.prompts++;
      await this.say(PHRASES[this.lang].still);
    } catch {
      return this.end(false);
    }
    this.armSilence();
  }

  private end(transfer: boolean) {
    if (this.done) return;
    this.stop();
    this.line.finish(transfer);
  }

  private stop() {
    this.done = true;
    this.clearSilence();
  }
}

/** How long a clip plays, for lines that cannot report playback. */
export const playMs = (pcm: Buffer) => Math.ceil(pcm.length / BYTES_PER_MS);
