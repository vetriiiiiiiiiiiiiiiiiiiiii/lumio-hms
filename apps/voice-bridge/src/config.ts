import { z } from 'zod';

const opt = z.string().optional().transform((v) => (v ? v : undefined));

/** Everything the bridge needs, from the environment. Secrets never have defaults. */
export const configSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(4100),
    HOST: z.string().default('127.0.0.1'),
    /** The HMS API, e.g. https://hms.lumiodigital.store/api/v1 */
    HMS_API_URL: z.url(),
    /** The same value as the API's VOICE_BRIDGE_TOKEN. */
    VOICE_BRIDGE_TOKEN: z.string().min(32),
    /** Exotel's stream URL must carry ?key=<this>; Exotel cannot sign WebSocket requests. */
    BRIDGE_STREAM_KEY: z.string().min(32),
    /** Claude: an API key (or ant auth login on a developer machine). */
    ANTHROPIC_API_KEY: opt,
    ANTHROPIC_MODEL: z.string().default('claude-opus-5-5'),
    /** Speech recognition and synthesis (Sarvam AI supports Tamil and Indian English). */
    SPEECH_PROVIDER: z.enum(['sarvam']).default('sarvam'),
    SARVAM_API_KEY: opt,
    SARVAM_API_URL: z.url().default('https://api.sarvam.ai'),
    SARVAM_STT_MODEL: z.string().default('saarika:v2.5'),
    SARVAM_TTS_MODEL: z.string().default('bulbul:v2'),
    SARVAM_TTS_SPEAKER: z.string().default('anushka'),
    /** Seconds of caller silence before a prompt, and prompts before ending the call. */
    SILENCE_PROMPT_SECONDS: z.coerce.number().min(3).max(60).default(8),
    SILENCE_PROMPTS_BEFORE_HANGUP: z.coerce.number().int().min(1).max(5).default(2),
    /** Model turns the receptionist may take for one caller utterance (tool calls included). */
    MAX_TOOL_ROUNDS: z.coerce.number().int().min(1).max(12).default(6),
    /**
     * Prices for the per-call cost shown on the AI receptionist dashboard. A cost is reported only
     * when every price is set. Claude prices default to the published list price of the default
     * model (US$ per million tokens); the others depend on your own contracts and have no default.
     */
    COST_USD_INR: z.coerce.number().positive().optional(),
    COST_CLAUDE_INPUT_USD_PER_MTOK: z.coerce.number().min(0).default(4),
    COST_CLAUDE_OUTPUT_USD_PER_MTOK: z.coerce.number().min(0).default(20),
    COST_CLAUDE_CACHE_READ_USD_PER_MTOK: z.coerce.number().min(0).default(0.2),
    COST_CLAUDE_CACHE_WRITE_USD_PER_MTOK: z.coerce.number().min(0).default(5),
    COST_STT_PAISE_PER_MINUTE: z.coerce.number().min(0).optional(),
    COST_TTS_PAISE_PER_10K_CHARS: z.coerce.number().min(0).optional(),
    COST_TELEPHONY_PAISE_PER_MINUTE: z.coerce.number().min(0).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.SPEECH_PROVIDER === 'sarvam' && !env.SARVAM_API_KEY) ctx.addIssue({ code: 'custom', path: ['SARVAM_API_KEY'], message: 'required when SPEECH_PROVIDER=sarvam' });
  });

export type BridgeConfig = z.output<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const r = configSchema.safeParse(env);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Voice bridge configuration is invalid:\n${lines}`);
  }
  return r.data;
}
