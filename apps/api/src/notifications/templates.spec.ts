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

  it('texts appointments, prescriptions, bills, receipts, reports and scans', () => {
    for (const e of ['appointment.created', 'appointment.reminder', 'prescription.created', 'billing.invoice.created', 'billing.payment.received', 'lab.report.released', 'radiology.report.released', 'discharge_summary.released']) {
      expect(TEXT_EVENTS.has(e)).toBe(true);
    }
    for (const e of VOICE_EVENTS) expect(TEXT_EVENTS.has(e)).toBe(true);
  });

  it('texts say only that something is ready, for whom, and where: never results, diagnoses or medicines', () => {
    const allowed = new Set(['patientFirstName', 'hospitalName', 'hospitalPhone', 'reference', 'date', 'time', 'doctorName', 'tokenNumber', 'amount', 'portalUrl']);
    for (const e of TEXT_EVENTS) {
      const t = DEFAULT_TEMPLATES[e]!;
      for (const [, v] of t.body.matchAll(/{{\s*(\w+)\s*}}/g)) expect(allowed.has(v!)).toBe(true);
      expect(t.body).not.toMatch(/result|diagnos|positive|negative|mg\b|tablet/i);
    }
    // A shared family number: every document message names the person it is for.
    for (const e of ['prescription.created', 'billing.invoice.created', 'lab.report.released', 'radiology.report.released', 'discharge_summary.released', 'appointment.created']) {
      expect(DEFAULT_TEMPLATES[e]!.body).toContain('{{patientFirstName}}');
    }
  });
});
