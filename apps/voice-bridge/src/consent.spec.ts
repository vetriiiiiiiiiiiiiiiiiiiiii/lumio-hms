import { CostMeter } from './cost';
import { yesOrNo } from './consent';
import { CallRecorder } from './recorder';

describe('consent answers', () => {
  it.each([
    ['Yes', true], ['yeah sure', true], ['Okay.', true], ['Sure, go ahead', true], ['no problem', true], ['of course', true], ['I agree', true],
    ['ஆம்', true], ['சரி', true], ['ஓகே', true], ['பரவாயில்லை', true],
    ['No', false], ['no thanks', false], ["don't record", false], ['I do not agree', false], ['இல்லை', false], ['வேண்டாம்', false],
    ['What?', undefined], ['Hmm', undefined], ['', undefined], ['yes no', undefined], ['Nobody is here', undefined], ['I am not sure', undefined], ['maybe okay', undefined], ['தெரியவில்லை', undefined],
  ])('%j → %s', (text, want) => expect(yesOrNo(text as string)).toBe(want));
});

describe('call cost', () => {
  const rates = { usdInr: 100, claude: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }, sttPaisePerMinute: 60, ttsPaisePer10kChars: 1000, telephonyPaisePerMinute: 50 };
  it('adds the model, speech and phone line in paise', () => {
    const m = new CostMeter(rates);
    m.model({ input_tokens: 1_000_000, output_tokens: 0 }); // $4 = ₹400 = 40,000 paise
    m.model({ output_tokens: 100_000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 0 }); // $2 + $0.2 = 22,000 paise
    m.recognized(Buffer.alloc(16 * 60_000)); // one minute of caller audio = 60 paise
    m.spoken('x'.repeat(10_000)); // 1,000 paise
    expect(m.paise(61)).toBe(40_000 + 22_000 + 60 + 1_000 + 100); // 61 s = two started minutes
  });
  it('reports nothing rather than a partial figure when a price is missing', () => {
    expect(new CostMeter({ ...rates, telephonyPaisePerMinute: undefined }).paise(30)).toBeUndefined();
    expect(new CostMeter({ claude: {} }).paise(30)).toBeUndefined();
  });
});

describe('call recording', () => {
  const pcm = (n: number, v: number) => { const b = Buffer.alloc(n * 2); for (let i = 0; i < n; i++) b.writeInt16LE(v, i * 2); return b; };
  it('mixes the receptionist in where it spoke and cuts it where the caller interrupted', () => {
    const r = new CallRecorder();
    r.callerAudio(pcm(100, 10));
    r.agentAudio(pcm(300, 1000)); // starts at sample 100
    r.callerAudio(pcm(100, 10)); // caller talks over it after 100 samples
    r.cut();
    r.callerAudio(pcm(100, 10));
    const wav = r.wav()!;
    expect(wav.subarray(0, 4).toString()).toBe('RIFF');
    const data = wav.subarray(44);
    expect(data.length).toBe(300 * 2);
    expect(data.readInt16LE(50 * 2)).toBe(10);
    expect(data.readInt16LE(150 * 2)).toBe(1010);
    expect(data.readInt16LE(250 * 2)).toBe(10); // the cut part is gone
  });
  it('stops growing at its limit, and an empty call has no file', () => {
    expect(new CallRecorder().wav()).toBeNull();
    const r = new CallRecorder(10); // 10 ms
    r.callerAudio(pcm(80, 1));
    r.callerAudio(pcm(80, 1));
    expect(r.full).toBe(true);
    expect(r.wav()!.length).toBe(44 + 160);
  });
});
