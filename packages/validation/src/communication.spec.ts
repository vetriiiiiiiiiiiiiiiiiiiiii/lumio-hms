import { liveEventsQuerySchema, notificationPreferencesSchema, notificationTemplateSchema, voiceCallStartSchema, voiceConfigSchema, voiceFaqSchema, voiceToolSchemas } from './index';

const U = '6f1c1b1e-1a2b-4c3d-8e4f-5a6b7c8d9e01';
const ok = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(true);
const bad = (s: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) => expect(s.safeParse(v).success).toBe(false);

describe('notification schemas', () => {
  it('preferences cover the four optional channels, each once', () => {
    ok(notificationPreferencesSchema, { preferences: [{ channel: 'SMS', enabled: true }] });
    bad(notificationPreferencesSchema, { preferences: [{ channel: 'PORTAL', enabled: false }] });
    bad(notificationPreferencesSchema, { preferences: [] });
  });

  it.each([
    [{ eventType: 'appointment.created', channel: 'PORTAL', body: 'Booked for {{date}} at {{time}}' }, true],
    [{ eventType: 'appointment.created', channel: 'EMAIL', subject: 'At {{hospitalName}}', body: 'Hello {{patientFirstName}}' }, true],
    [{ eventType: 'appointment.created', channel: 'PORTAL', body: 'Your {{diagnosis}}' }, false],
    [{ eventType: 'appointment.created', channel: 'EMAIL', subject: '{{labValue}}', body: 'Hello there' }, false],
    [{ eventType: 'lab.result.entered', channel: 'PORTAL', body: 'Hello there' }, false],
    [{ eventType: 'appointment.created', channel: 'SMS', body: 'x'.repeat(321) }, false],
    [{ eventType: 'appointment.created', channel: 'FAX', body: 'Hello there' }, false],
  ])('template %j → %p', (v, valid) => expect(notificationTemplateSchema.safeParse(v).success).toBe(valid));

  it('parses live topics', () => {
    expect(liveEventsQuerySchema.parse({ topics: 'lab,billing' }).topics).toEqual(['lab', 'billing']);
    bad(liveEventsQuerySchema, { topics: 'lab,secrets' });
  });
});

describe('voice schemas', () => {
  it.each([
    [{ enabled: true }, true],
    [{ languages: ['en', 'ta'] }, true],
    [{ languages: ['fr'] }, false],
    [{ phoneNumber: '+914412345678' }, true],
    [{ phoneNumber: '04412345678' }, false],
    [{ workingHours: [{ day: 7, open: '08:00', close: '09:00' }] }, false],
    [{ transcriptRetentionDays: 400 }, false],
    [{ emergencyNumber: '108' }, true],
    [{}, false],
  ])('config %j → %p', (v, valid) => expect(voiceConfigSchema.safeParse(v).success).toBe(valid));

  it('FAQ needs real text', () => {
    ok(voiceFaqSchema, { question: 'Where do I park?', answer: 'In the basement.' });
    bad(voiceFaqSchema, { question: 'x', answer: 'y' });
  });

  it('call start needs a safe provider name', () => {
    ok(voiceCallStartSchema, { hospitalId: U, provider: 'exotel', providerCallId: 'abc' });
    bad(voiceCallStartSchema, { hospitalId: U, provider: 'Exotel Inc', providerCallId: 'abc' });
  });

  it('booking-type tools demand the caller’s confirmation', () => {
    bad(voiceToolSchemas.create_appointment, { patientId: U, doctorStaffId: U, startAt: '2026-12-21T10:00:00+05:30' });
    bad(voiceToolSchemas.create_appointment, { patientId: U, doctorStaffId: U, startAt: '2026-12-21T10:00:00+05:30', callerConfirmed: false });
    ok(voiceToolSchemas.create_appointment, { patientId: U, doctorStaffId: U, startAt: '2026-12-21T10:00:00+05:30', callerConfirmed: true });
    bad(voiceToolSchemas.cancel_appointment, { patientId: U, appointmentId: U });
    bad(voiceToolSchemas.register_patient, { fullName: 'A B', dateOfBirth: '1990-01-01', phone: '+919876543210' });
  });
});
