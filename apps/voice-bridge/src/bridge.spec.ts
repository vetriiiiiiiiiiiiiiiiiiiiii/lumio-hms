import Anthropic from '@anthropic-ai/sdk';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { ReceptionistAgent } from './agent';
import { HmsBridge } from './hms';
import { createBridgeServer } from './server';
import type { SpeechToText, TextToSpeech } from './speech';
import { silence, tone } from './test-utils/audio';

const HOSPITAL = '7d1c6c1e-2f4a-4b7e-9c1a-0d6b2e9f4a11';
const KEY = 'k'.repeat(40);
const CALL_ID = '0b8f5a2e-7c3d-4e9a-8f1b-2c6d4e8a9b10';

type Seen = { path: string; body: unknown; headers: IncomingMessage['headers'] };
const listen = async (s: Server) => { await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; };
const readBody = (req: IncomingMessage) => new Promise<unknown>((r) => { const c: Buffer[] = []; req.on('data', (d: Buffer) => c.push(d)); req.on('end', () => r(c.length ? JSON.parse(Buffer.concat(c).toString()) : undefined)); });

describe('voice bridge (Exotel stream → speech → Claude → HMS tools)', () => {
  const hmsSeen: Seen[] = [];
  const claudeSeen: Seen[] = [];
  let claudeReplies: unknown[] = [];
  let hmsStartFails = false;
  const emergencyWords = 'chest pain';
  let hms: Server, claude: Server, bridge: Server;
  let bridgeUrl: string;
  const heard: string[] = [];
  const spoken: string[] = [];
  let utterances: string[] = [];

  const stt: SpeechToText = { transcribe: async () => utterances.shift() ?? '' };
  const tts: TextToSpeech = { synthesize: async (text) => { spoken.push(text); return tone(40); } };

  beforeAll(async () => {
    hms = createServer(async (req, res) => {
      const body = await readBody(req);
      hmsSeen.push({ path: `${req.method} ${req.url}`, body, headers: req.headers });
      const send = (s: number, b: unknown) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (req.headers.authorization !== `Bearer ${'t'.repeat(40)}`) return send(401, { error: { code: 'UNAUTHORIZED' } });
      const u = req.url!;
      if (u === '/api/v1/voice/bridge/tools') return send(200, [{ name: 'get_available_slots', parameters: { $schema: 'x', type: 'object', properties: { doctorId: { type: 'string' } }, additionalProperties: false } }, { name: 'not_allowed_here', parameters: { type: 'object' } }]);
      if (u === '/api/v1/voice/bridge/calls') return hmsStartFails ? send(409, { error: { code: 'VOICE_AGENT_DISABLED', message: 'off' } }) : send(201, { callId: CALL_ID, callNumber: 'LUM-CALL-000001', language: 'en', greeting: 'Hello, I am the AI virtual receptionist.', policy: ['You are an AI virtual receptionist.'], tools: ['get_available_slots'], recordCalls: false, keepTranscripts: true, timezone: 'Asia/Kolkata' });
      if (u.endsWith('/screen')) return send(201, String((body as { text: string }).text).includes(emergencyWords) ? { emergency: true, say: 'Please call 112 now.', transferTo: '+914400000000' } : { emergency: false });
      if (u.includes('/tools/get_available_slots')) return send(201, { ok: true, slots: ['2026-12-21T05:00:00.000Z'] });
      if (u.endsWith('/transfer')) return send(201, { transferTo: '+914400000000', say: 'Connecting you to our staff.' });
      return send(201, {});
    });
    claude = createServer(async (req, res) => {
      const body = await readBody(req);
      claudeSeen.push({ path: req.url!, body, headers: req.headers });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(claudeReplies.shift()));
    });
    const hmsUrl = await listen(hms);
    const claudeUrl = await listen(claude);
    const hmsClient = new HmsBridge(`${hmsUrl}/api/v1`, 't'.repeat(40));
    const client = new Anthropic({ apiKey: 'test-key', baseURL: claudeUrl, maxRetries: 0 });
    const { server } = createBridgeServer({
      streamKey: KEY,
      deps: {
        hms: hmsClient, stt, tts, tools: () => hmsClient.tools(), log: () => undefined,
        makeAgent: (call, t) => new ReceptionistAgent(client, 'claude-opus-5-5', hmsClient, call, t, 4),
        silencePromptMs: 60_000, silencePromptsBeforeHangup: 2,
      },
    });
    bridge = server;
    bridgeUrl = await listen(bridge);
  });
  afterAll(async () => { for (const s of [bridge, hms, claude]) await new Promise((r) => s.close(r)); });
  beforeEach(() => { hmsSeen.length = 0; claudeSeen.length = 0; spoken.length = 0; heard.length = 0; hmsStartFails = false; });

  const msg = (id: string, content: unknown[], stop: string) => ({ id, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } });

  /** A simulated Exotel call: say each utterance as speech, echo marks, collect what the bridge does. */
  async function call(opts: { sid: string; speech: number; from?: string; key?: string; waitFor?: () => boolean }) {
    const ws = new WebSocket(`${bridgeUrl.replace('http', 'ws')}/exotel/stream?key=${opts.key ?? KEY}&hospital=${HOSPITAL}&lang=en`);
    const events: Array<{ event: string; mark?: { name: string } }> = [];
    const closed = new Promise<number>((r) => ws.on('close', (code) => r(code)));
    await new Promise<void>((r, j) => { ws.on('open', () => r()); ws.on('error', j); });
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      events.push(m);
      if (m.event === 'mark') ws.send(JSON.stringify({ event: 'mark', mark: { name: m.mark.name } }));
    });
    ws.send(JSON.stringify({ event: 'connected' }));
    ws.send(JSON.stringify({ event: 'start', start: { stream_sid: `MZ${opts.sid}`, call_sid: opts.sid, from: opts.from ?? '09876543210', to: '04440000000' } }));
    const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };
    await until(() => events.some((e) => e.event === 'mark'));
    for (let i = 0; i < opts.speech; i++) {
      const before = events.filter((e) => e.event === 'mark').length;
      ws.send(JSON.stringify({ event: 'media', media: { payload: Buffer.concat([tone(600), silence(900)]).toString('base64') } }));
      await until(() => events.filter((e) => e.event === 'mark').length > before || ws.readyState !== ws.OPEN);
    }
    if (opts.waitFor) await until(opts.waitFor);
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ event: 'stop', stop: { reason: 'callended' } }));
    const code = await closed;
    await until(() => hmsSeen.some((s) => s.path.endsWith('/end')));
    const after = await fetch(`${bridgeUrl}/exotel/after-bot?key=${KEY}&CallSid=${opts.sid}`);
    return { events, code, afterBot: after.status };
  }

  it('greets, answers with live data from an HMS tool, and ends the call politely', async () => {
    utterances = ['Is Dr Rao free tomorrow?', 'No, that is all. Bye.'];
    claudeReplies = [
      msg('m1', [{ type: 'tool_use', id: 'tu1', name: 'get_available_slots', input: { doctorId: 'd1' } }], 'tool_use'),
      msg('m2', [{ type: 'text', text: 'Dr Rao is free at ten thirty tomorrow morning.' }], 'end_turn'),
      msg('m3', [{ type: 'text', text: 'Thank you for calling. Goodbye.' }, { type: 'tool_use', id: 'tu2', name: 'end_call', input: {} }], 'tool_use'),
    ];
    const r = await call({ sid: 'CA1', speech: 2 });
    expect(spoken).toEqual(['Hello, I am the AI virtual receptionist.', 'Dr Rao is free at ten thirty tomorrow morning.', 'Thank you for calling. Goodbye.']);
    expect(r.events.filter((e) => e.event === 'media').length).toBeGreaterThan(0);
    expect(r.afterBot).toBe(404); // goodbye: the Exotel flow hangs up

    const start = hmsSeen.find((s) => s.path === 'POST /api/v1/voice/bridge/calls')!;
    expect(start.body).toEqual({ hospitalId: HOSPITAL, provider: 'exotel', providerCallId: 'CA1', direction: 'INBOUND', callerNumber: '+919876543210', language: 'en' });
    const order = hmsSeen.map((s) => s.path.replace(`/api/v1/voice/bridge/calls/${CALL_ID}`, '')).filter((p) => !p.includes('transcript'));
    expect(order.indexOf('POST /screen')).toBeLessThan(order.indexOf('POST /tools/get_available_slots'));
    expect(hmsSeen.find((s) => s.path.includes('/tools/get_available_slots'))!.body).toEqual({ doctorId: 'd1' });
    expect(hmsSeen.filter((s) => s.path.endsWith('/transcript')).map((s) => (s.body as { speaker: string }).speaker)).toEqual(['caller', 'agent', 'caller', 'agent']);
    expect(hmsSeen.find((s) => s.path.endsWith('/end'))!.body).toMatchObject({ status: 'COMPLETED' });

    // What reached Claude: the right model, fast settings, fallbacks, only approved tools, the tool result.
    const first = claudeSeen[0]!;
    expect(first.path).toMatch(/^\/v1\/messages/);
    expect(String(first.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
    const b = first.body as { tools: Array<{ name: string }>; system: string; thinking?: unknown };
    expect(b).toMatchObject({ model: 'claude-opus-5-5', output_config: { effort: 'low' }, fallbacks: 'default' });
    expect(b.thinking).toBeUndefined();
    expect(b.tools.map((t) => t.name)).toEqual(['get_available_slots', 'transfer_to_staff', 'end_call']);
    expect(b.system).toContain('AI virtual receptionist');
    const second = claudeSeen[1]!.body as { messages: unknown[] };
    const last = second.messages.at(-1);
    expect(last).toEqual({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: JSON.stringify({ ok: true, slots: ['2026-12-21T05:00:00.000Z'] }) }] });
  });

  it('screens for emergencies before the model and hands over to staff', async () => {
    utterances = ['I have chest pain and cannot breathe'];
    claudeReplies = [];
    const r = await call({ sid: 'CA2', speech: 1 });
    expect(spoken.at(-1)).toBe('Please call 112 now.');
    expect(claudeSeen).toHaveLength(0);
    expect(r.afterBot).toBe(200); // the Exotel flow connects to the hospital
  });

  it('transfers when the model asks to, recording why', async () => {
    utterances = ['I want to complain about my bill'];
    claudeReplies = [msg('m1', [{ type: 'text', text: 'I will connect you to a colleague.' }, { type: 'tool_use', id: 't', name: 'transfer_to_staff', input: { reason: 'COMPLAINT', note: 'Billing complaint' } }], 'tool_use')];
    const r = await call({ sid: 'CA3', speech: 1 });
    expect(r.afterBot).toBe(200);
    expect(hmsSeen.find((s) => s.path.endsWith('/transfer'))!.body).toEqual({ reason: 'COMPLAINT', note: 'Billing complaint' });
    // The model already said its handover line, so the HMS's hold message is not repeated.
    expect(spoken.at(-1)).toBe('I will connect you to a colleague.');
  });

  it('hands over instead of failing silently when Claude is unavailable or refuses', async () => {
    utterances = ['Book me in please'];
    claudeReplies = [{ type: 'error', error: { type: 'api_error', message: 'boom' } }];
    // The stand-in answers 200 with an error body; the SDK cannot parse a message out of it.
    const r = await call({ sid: 'CA4', speech: 1 });
    expect(r.afterBot).toBe(200);
    expect(hmsSeen.find((s) => s.path.endsWith('/transfer'))!.body).toMatchObject({ reason: 'EXCEPTION' });

    utterances = ['Something'];
    claudeReplies = [msg('m1', [], 'refusal')];
    const r2 = await call({ sid: 'CA5', speech: 1 });
    expect(r2.afterBot).toBe(200);
  });

  it('sends callers to a person when the receptionist is off for the hospital', async () => {
    hmsStartFails = true;
    const r = await call({ sid: 'CA6', speech: 0, waitFor: () => false });
    expect(r.afterBot).toBe(200);
    expect(spoken.at(-1)).toContain('connecting you');
  });

  it('asks again when it hears nothing it can understand, then transfers', async () => {
    utterances = ['', '', ''];
    const r = await call({ sid: 'CA7', speech: 3 });
    expect(spoken.filter((s) => s.startsWith('Sorry, I did not catch that'))).toHaveLength(2);
    expect(r.afterBot).toBe(200);
    expect(hmsSeen.find((s) => s.path.endsWith('/transfer'))!.body).toMatchObject({ reason: 'NOT_UNDERSTOOD' });
  });

  it('refuses streams without the key and unknown paths', async () => {
    const ws = new WebSocket(`${bridgeUrl.replace('http', 'ws')}/exotel/stream?key=wrong&hospital=${HOSPITAL}`);
    await expect(new Promise((r, j) => { ws.on('open', r); ws.on('error', j); })).rejects.toThrow(/401/);
    expect((await fetch(`${bridgeUrl}/exotel/after-bot?key=wrong&CallSid=CA1`)).status).toBe(401);
    expect((await fetch(`${bridgeUrl}/health`)).status).toBe(200);
    // A call the bridge never saw goes to a person.
    expect((await fetch(`${bridgeUrl}/exotel/after-bot?key=${KEY}&CallSid=unknown`)).status).toBe(200);
  });
});
