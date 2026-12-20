import { notifiableEvents, templatePlaceholders } from '@lumio/validation';
import { DEFAULT_TEMPLATES, render, TEXT_EVENTS, VOICE_EVENTS } from './templates';

describe('notification templates', () => {
  it('has wording for every notifiable event', () => {
    expect(Object.keys(DEFAULT_TEMPLATES).sort()).toEqual([...notifiableEvents].sort());
  });

  it.each(Object.entries(DEFAULT_TEMPLATES))('%s uses only safe placeholders and no clinical words', (_e, t) => {
    for (const m of `${t.title} ${t.body}`.matchAll(/\{\{\s*([a-zA-Z]+)\s*\}\}/g)) expect(templatePlaceholders).toContain(m[1]);
    expect(`${t.title} ${t.body}`).not.toMatch(/diagnos|result:|positive|negative|dose/i);
  });

  it('fills placeholders and tidies gaps from missing values', () => {
    expect(render('Hi {{patientFirstName}}, token {{tokenNumber}}.', { patientFirstName: 'Asha', tokenNumber: '7' })).toBe('Hi Asha, token 7.');
    expect(render('With {{doctorName}} .', {})).toBe('With.');
    expect(render('{{ hospitalName }}  ok', { hospitalName: 'A' })).toBe('A ok');
  });

  it('keeps texts and calls to the events that need them', () => {
    expect(TEXT_EVENTS.has('lab.report.released')).toBe(false);
    expect(TEXT_EVENTS.has('appointment.reminder')).toBe(true);
    for (const e of VOICE_EVENTS) expect(TEXT_EVENTS.has(e)).toBe(true);
  });
});
