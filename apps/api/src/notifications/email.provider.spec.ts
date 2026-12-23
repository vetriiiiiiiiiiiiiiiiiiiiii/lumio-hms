import type { AppConfig } from '../common/config/env';
import { ResendEmailProvider } from './email.provider';

const message = { to: 'a@example.com', subject: 's', html: 'h', text: 't', template: 'x' };
const provider = (key?: string) => new ResendEmailProvider({ RESEND_API_KEY: key, EMAIL_FROM: 'Lumio <no-reply@example.com>' } as AppConfig);

describe('ResendEmailProvider', () => {
  afterEach(() => jest.restoreAllMocks());
  const answer = (status: number, body: string) => jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status }));

  it('says so when no key is set, and sends nothing', async () => {
    const f = answer(200, '{}');
    expect(await provider().send(message)).toEqual({ status: 'NOT_CONFIGURED' });
    expect(f).not.toHaveBeenCalled();
  });
  it('returns the message id', async () => {
    answer(200, '{"id":"m1"}');
    expect(await provider('re_x').send(message)).toEqual({ status: 'SENT', providerMessageId: 'm1' });
  });
  it('passes on why Resend refused', async () => {
    answer(403, '{"name":"validation_error","message":"The example.com domain is not verified."}');
    expect(await provider('re_x').send(message)).toEqual({ status: 'FAILED', error: 'HTTP 403', detail: 'The example.com domain is not verified.' });
  });
  it('copes with an answer that is not JSON', async () => {
    answer(502, '<html>');
    expect(await provider('re_x').send(message)).toEqual({ status: 'FAILED', error: 'HTTP 502' });
  });
});
