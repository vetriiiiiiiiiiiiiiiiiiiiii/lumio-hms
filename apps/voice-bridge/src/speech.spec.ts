import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { pcmToWav } from './audio';
import { SarvamSpeech, SpeechError } from './speech';

describe('Sarvam speech adapter', () => {
  let server: Server;
  let url: string;
  const seen: Array<{ path: string; headers: Record<string, unknown>; body: string }> = [];
  let status = 200;
  beforeAll(async () => {
    server = createServer((req, res) => {
      const c: Buffer[] = [];
      req.on('data', (d: Buffer) => c.push(d));
      req.on('end', () => {
        seen.push({ path: req.url!, headers: req.headers, body: Buffer.concat(c).toString('latin1') });
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(req.url === '/speech-to-text' ? JSON.stringify({ transcript: ' vanakkam ' }) : JSON.stringify({ audios: [pcmToWav(Buffer.alloc(320)).toString('base64')] }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));
  const s = () => new SarvamSpeech({ apiKey: 'sarvam-test', baseUrl: url, sttModel: 'saarika:v2.5', ttsModel: 'bulbul:v2', speaker: 'anushka' });

  it('sends the utterance as WAV with the Tamil locale and returns the transcript', async () => {
    expect(await s().transcribe(Buffer.alloc(3200), 'ta')).toBe('vanakkam');
    const r = seen.at(-1)!;
    expect(r.headers['api-subscription-key']).toBe('sarvam-test');
    expect(r.body).toContain('ta-IN');
    expect(r.body).toContain('RIFF');
  });

  it('asks for 8 kHz speech and returns phone-line PCM', async () => {
    const pcm = await s().synthesize('Hello', 'en');
    expect(pcm.length).toBe(320);
    expect(JSON.parse(seen.at(-1)!.body)).toMatchObject({ text: 'Hello', target_language_code: 'en-IN', speech_sample_rate: 8000 });
  });

  it('reports failures as speech errors', async () => {
    status = 500;
    await expect(s().synthesize('x', 'en')).rejects.toBeInstanceOf(SpeechError);
    status = 200;
  });
});
