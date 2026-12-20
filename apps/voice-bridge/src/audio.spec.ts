import { FRAME_BYTES, pcmToWav, resample, rms, UtteranceDetector, wavToPcm } from './audio';
import { toE164 } from './exotel';

import { silence, tone } from './test-utils/audio';

describe('audio', () => {
  it('round-trips PCM through WAV', () => {
    const pcm = tone(100);
    expect(wavToPcm(pcmToWav(pcm)).equals(pcm)).toBe(true);
  });

  it('resamples 16 kHz speech to 8 kHz', () => {
    const wav = pcmToWav(resample(tone(200), 8000, 16000), 16000);
    expect(wavToPcm(wav).length).toBe(tone(200).length);
  });

  it('rejects files that are not WAV', () => {
    expect(() => wavToPcm(Buffer.from('not audio at all, really'))).toThrow('Not a WAV');
  });

  it('measures loudness', () => {
    expect(rms(silence(20))).toBe(0);
    expect(rms(tone(20))).toBeGreaterThan(5000);
  });

  it('cuts speech into utterances at pauses and ignores line hiss', () => {
    const got: number[] = [];
    let starts = 0;
    const d = new UtteranceDetector((p) => got.push(p.length), () => starts++);
    const hiss = Buffer.alloc(FRAME_BYTES * 50);
    for (let i = 0; i < hiss.length / 2; i++) hiss.writeInt16LE(Math.round((Math.random() - 0.5) * 300), i * 2);
    d.push(hiss);
    d.push(Buffer.concat([tone(800), silence(900), tone(500), silence(900)]));
    expect(starts).toBe(2);
    expect(got).toHaveLength(2);
    expect(got[0]!).toBeGreaterThan(800 * 16);
  });

  it('drops clicks too short to be speech', () => {
    const got: number[] = [];
    const d = new UtteranceDetector((p) => got.push(p.length));
    d.push(Buffer.concat([tone(90), silence(1000)]));
    expect(got).toHaveLength(0);
  });

  it('normalizes Indian numbers from Exotel', () => {
    expect(toE164('09876543210')).toBe('+919876543210');
    expect(toE164('919876543210')).toBe('+919876543210');
    expect(toE164('+919876543210')).toBe('+919876543210');
    expect(toE164('9876543210')).toBe('+919876543210');
    expect(toE164('12345')).toBeUndefined();
    expect(toE164(undefined)).toBeUndefined();
  });
});
