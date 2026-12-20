import Anthropic from '@anthropic-ai/sdk';
import { ReceptionistAgent } from './agent';
import { loadConfig } from './config';
import { HmsBridge, type ToolSpec } from './hms';
import { createBridgeServer } from './server';
import { SarvamSpeech } from './speech';

const config = loadConfig();
// Structured logs on stderr (stdout stays free for process managers).
const log = (msg: string, extra: Record<string, unknown> = {}) => console.error(JSON.stringify({ level: 'info', msg, ...extra, time: new Date().toISOString() }));
const hms = new HmsBridge(config.HMS_API_URL, config.VOICE_BRIDGE_TOKEN);
// No key here means the SDK's own credential lookup (ANTHROPIC_API_KEY, or `ant auth login` on a dev machine).
const claude = new Anthropic(config.ANTHROPIC_API_KEY ? { apiKey: config.ANTHROPIC_API_KEY } : {});
const speech = new SarvamSpeech({ apiKey: config.SARVAM_API_KEY!, baseUrl: config.SARVAM_API_URL, sttModel: config.SARVAM_STT_MODEL, ttsModel: config.SARVAM_TTS_MODEL, speaker: config.SARVAM_TTS_SPEAKER });

let toolCache: { at: number; tools: ToolSpec[] } | undefined;
const tools = async () => {
  if (!toolCache || Date.now() - toolCache.at > 5 * 60_000) toolCache = { at: Date.now(), tools: await hms.tools() };
  return toolCache.tools;
};

const { server } = createBridgeServer({
  streamKey: config.BRIDGE_STREAM_KEY,
  deps: {
    hms, stt: speech, tts: speech, tools, log,
    makeAgent: (call, t, meter) => new ReceptionistAgent(claude, config.ANTHROPIC_MODEL, hms, call, t, config.MAX_TOOL_ROUNDS, (u) => meter.model(u)),
    rates: {
      usdInr: config.COST_USD_INR,
      claude: { input: config.COST_CLAUDE_INPUT_USD_PER_MTOK, output: config.COST_CLAUDE_OUTPUT_USD_PER_MTOK, cacheRead: config.COST_CLAUDE_CACHE_READ_USD_PER_MTOK, cacheWrite: config.COST_CLAUDE_CACHE_WRITE_USD_PER_MTOK },
      sttPaisePerMinute: config.COST_STT_PAISE_PER_MINUTE,
      ttsPaisePer10kChars: config.COST_TTS_PAISE_PER_10K_CHARS,
      telephonyPaisePerMinute: config.COST_TELEPHONY_PAISE_PER_MINUTE,
    },
    silencePromptMs: config.SILENCE_PROMPT_SECONDS * 1000,
    silencePromptsBeforeHangup: config.SILENCE_PROMPTS_BEFORE_HANGUP,
  },
});
server.listen(config.PORT, config.HOST, () => log('voice bridge listening', { port: config.PORT }));
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, () => server.close(() => process.exit(0)));
