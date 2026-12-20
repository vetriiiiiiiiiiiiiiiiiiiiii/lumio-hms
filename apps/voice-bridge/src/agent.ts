import Anthropic from '@anthropic-ai/sdk';
import { HmsError, type HmsBridge, type Lang, type StartedCall, type ToolSpec, type TransferReason } from './hms';

export type AgentTurn = { say: string; transfer?: { reason: TransferReason; note?: string }; hangup?: boolean };

const TRANSFER_REASONS: TransferReason[] = ['CALLER_REQUEST', 'NOT_UNDERSTOOD', 'BOOKING_FAILED', 'COMPLAINT', 'ACCOUNT_HELP', 'EXCEPTION'];

/** Tools that act on the call itself rather than on HMS data. */
const CALL_TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'transfer_to_staff',
    description: 'Hand the call to a human receptionist. Use when the caller asks for a person, when you cannot help, when a booking fails, for complaints, account problems or anything needing approval. Say a short sentence first.',
    input_schema: { type: 'object', properties: { reason: { type: 'string', enum: TRANSFER_REASONS }, note: { type: 'string', maxLength: 300, description: 'One line for the staff member; no medical details.' } }, required: ['reason'], additionalProperties: false },
  },
  {
    name: 'end_call',
    description: 'End the call after the caller has nothing more and you have said goodbye.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
];

const VOICE_RULES = (lang: Lang, timezone: string) => [
  'You are speaking on a telephone line. Your words are turned into speech.',
  'Reply in one to three short spoken sentences. No lists, symbols, markdown or emoji. Say times as people say them, for example "ten thirty in the morning".',
  lang === 'ta' ? 'The caller chose Tamil. Reply in natural spoken Tamil.' : 'Reply in clear Indian English unless the caller speaks Tamil, then reply in Tamil.',
  'Before booking, rescheduling or cancelling, read the details back and wait for the caller to agree; then call the tool with callerConfirmed true.',
  'Say an appointment is booked, moved or cancelled only when the tool result says so. If a tool refuses or fails, say so plainly and offer to transfer the call.',
  `The hospital's time zone is ${timezone}.`,
].join('\n');

/**
 * One call's conversation with the language model. The model can read or change HMS data only by
 * calling the HMS's approved tools; their results come back to it as tool results.
 */
export class ReceptionistAgent {
  private readonly messages: Anthropic.Beta.BetaMessageParam[] = [];
  private readonly tools: Anthropic.Beta.BetaTool[];
  private readonly system: string;

  constructor(
    private readonly client: Anthropic,
    private readonly model: string,
    private readonly hms: HmsBridge,
    private readonly call: StartedCall,
    hmsTools: ToolSpec[],
    private readonly maxRounds = 6,
    private readonly onUsage: (u: Anthropic.Beta.BetaUsage) => void = () => undefined,
  ) {
    const allowed = new Set(call.tools);
    this.tools = [
      ...hmsTools.filter((t) => allowed.has(t.name)).map((t) => ({
        name: t.name,
        description: `Lumio HMS: ${t.name.replace(/_/g, ' ')}.`,
        input_schema: { type: 'object' as const, ...stripMeta(t.parameters) },
      })),
      ...CALL_TOOLS,
    ];
    const policy = Array.isArray(call.policy) ? call.policy.join('\n') : call.policy;
    this.system = `${policy}\n\n${VOICE_RULES(call.language, call.timezone)}`;
    // The greeting has already been spoken; the model continues from it.
    this.messages.push({ role: 'user', content: '(The call has been answered.)' }, { role: 'assistant', content: call.greeting });
  }

  async reply(callerText: string): Promise<AgentTurn> {
    this.messages.push({ role: 'user', content: callerText });
    for (let round = 0; round < this.maxRounds; round++) {
      const res = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 4096,
        system: this.system,
        tools: this.tools,
        messages: this.messages,
        // Phone replies must come fast; short answers need little reasoning.
        output_config: { effort: 'low' },
        cache_control: { type: 'ephemeral' },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
      this.onUsage(res.usage);
      // Thinking and fallback blocks are passed back unchanged.
      this.messages.push({ role: 'assistant', content: res.content });
      const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join(' ').trim();

      if (res.stop_reason === 'refusal') return { say: '', transfer: { reason: 'EXCEPTION', note: 'The assistant could not continue this conversation.' } };
      const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      if (res.stop_reason !== 'tool_use' || uses.length === 0) {
        if (!text) return { say: '', transfer: { reason: 'NOT_UNDERSTOOD' } };
        return { say: text };
      }

      const transfer = uses.find((u) => u.name === 'transfer_to_staff');
      if (transfer) {
        const i = transfer.input as { reason?: string; note?: string };
        const reason = (TRANSFER_REASONS as string[]).includes(i.reason ?? '') ? (i.reason as TransferReason) : 'CALLER_REQUEST';
        return { say: text, transfer: { reason, note: typeof i.note === 'string' ? i.note.slice(0, 300) : undefined } };
      }
      if (uses.some((u) => u.name === 'end_call')) return { say: text, hangup: true };

      // Independent tool calls run together; all results go back in one message.
      const results = await Promise.all(uses.map((u) => this.runTool(u)));
      this.messages.push({ role: 'user', content: results });
    }
    return { say: '', transfer: { reason: 'NOT_UNDERSTOOD', note: 'Too many steps for one request.' } };
  }

  private async runTool(u: Anthropic.Beta.BetaToolUseBlock): Promise<Anthropic.Beta.BetaToolResultBlockParam> {
    try {
      const out = await this.hms.tool(this.call.callId, u.name, u.input);
      return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) };
    } catch (e) {
      const msg = e instanceof HmsError ? `${e.code ?? 'ERROR'}: ${e.message}` : 'The hospital system did not answer.';
      return { type: 'tool_result', tool_use_id: u.id, content: msg, is_error: true };
    }
  }
}

/** JSON Schema keywords the tool input schema does not need. */
function stripMeta(schema: Record<string, unknown>): Record<string, unknown> {
  const { $schema: _s, type: _t, ...rest } = schema;
  return rest;
}
