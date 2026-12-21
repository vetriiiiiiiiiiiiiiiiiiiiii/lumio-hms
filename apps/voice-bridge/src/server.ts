import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { CallSession, type SessionDeps } from './call';
import { ExotelLine, toE164, type ExotelEvent } from './exotel';
import type { Lang } from './hms';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DECISION_TTL_MS = 10 * 60_000;

function keyOk(given: string | null, expected: string) {
  if (!given) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * HTTP + WebSocket server:
 *   WS  /exotel/stream?key=…&hospital=<uuid>&lang=en|ta   Exotel Voicebot applet stream
 *   GET /exotel/after-bot?key=…&CallSid=…                 Exotel Passthru: 200 = connect to staff, 404 = hang up
 *   GET /health
 */
export function createBridgeServer(o: { streamKey: string; deps: SessionDeps }): { server: Server; activeCalls: () => number } {
  const decisions = new Map<string, { transfer: boolean; at: number }>();
  const sessions = new Set<CallSession>();
  const remember = (callSid: string, transfer: boolean) => {
    const now = Date.now();
    for (const [k, v] of decisions) if (now - v.at > DECISION_TTL_MS) decisions.delete(k);
    decisions.set(callSid, { transfer, at: now });
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://bridge');
    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, activeCalls: sessions.size }));
    }
    if (req.method === 'GET' && url.pathname === '/exotel/after-bot') {
      if (!keyOk(url.searchParams.get('key'), o.streamKey)) { res.writeHead(401); return res.end(); }
      const d = decisions.get(url.searchParams.get('CallSid') ?? '');
      // Unknown calls (the bridge restarted, or never answered) go to a person: never strand a caller.
      res.writeHead(!d || d.transfer ? 200 : 404, { 'Content-Type': 'text/plain' });
      return res.end(!d || d.transfer ? 'transfer' : 'hangup');
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  server.on('upgrade', (req: IncomingMessage, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://bridge');
    const hospital = url.searchParams.get('hospital') ?? '';
    if (url.pathname !== '/exotel/stream' || !keyOk(url.searchParams.get('key'), o.streamKey) || !UUID.test(hospital)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return socket.destroy();
    }
    const lang: Lang = url.searchParams.get('lang') === 'ta' ? 'ta' : 'en';
    wss.handleUpgrade(req, socket, head, (ws) => handle(ws, hospital, lang));
  });

  function handle(ws: WebSocket, hospitalId: string, lang: Lang) {
    let session: CallSession | undefined;
    let line: ExotelLine | undefined;
    let callSid = '';
    // Each message is handled in arrival order, but only once everything the previous one set off has
    // run. Several messages can arrive in one network read (more often when the server is busy): a
    // "clip finished" mark followed by the caller's audio must leave the receptionist listening before
    // that audio is handled, or the caller's words are dropped as if it were still speaking.
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return;
      setImmediate(() => onMessage(raw));
    });
    const onMessage = (raw: RawData) => {
      let m: ExotelEvent;
      try { m = JSON.parse(raw.toString()) as ExotelEvent; } catch { return; }
      if (m.event === 'start' && !session) {
        const s = m.start;
        callSid = s.call_sid;
        const p = s.custom_parameters ?? {};
        const outbound = p.direction === 'OUTBOUND';
        line = new ExotelLine(ws, s.stream_sid ?? m.stream_sid ?? '', (transfer) => remember(callSid, transfer));
        session = new CallSession(line, {
          hospitalId, providerCallId: callSid, direction: outbound ? 'OUTBOUND' : 'INBOUND',
          callerNumber: outbound ? undefined : toE164(s.from), language: p.lang === 'ta' ? 'ta' : lang,
          outboundScript: outbound && typeof p.script === 'string' ? p.script.slice(0, 500) : undefined,
        }, o.deps);
        sessions.add(session);
        void session.start();
      } else if (m.event === 'media' && session) {
        session.audio(Buffer.from(m.media.payload, 'base64'));
      } else if (m.event === 'mark' && line) {
        line.marked(m.mark.name);
      } else if (m.event === 'stop') {
        ws.close(1000);
      }
    };
    ws.on('close', () => {
      if (!session) return;
      // Hung up without a decision: nothing to connect.
      if (callSid && !decisions.has(callSid)) remember(callSid, false);
      const s = session;
      session = undefined;
      void s.closed().finally(() => sessions.delete(s));
    });
    ws.on('error', () => ws.close());
  }

  return { server, activeCalls: () => sessions.size };
}
