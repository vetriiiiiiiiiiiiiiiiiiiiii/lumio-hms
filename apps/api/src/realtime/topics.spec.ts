import { allowedTopics, topicFor } from './topics';

describe('live topics', () => {
  it.each([
    ['appointment.created', 'appointments'],
    ['patient.checked_in', 'appointments'],
    ['doctor.schedule_changed', 'appointments'],
    ['consultation.finalized', 'clinical'],
    ['lab.critical_value', 'lab'],
    ['radiology.report.verified', 'radiology'],
    ['pharmacy.medicine.ready', 'pharmacy'],
    ['inventory.stock.received', 'inventory'],
    ['billing.payment.received', 'billing'],
    ['bed.allocated', 'ipd'],
    ['patient.discharged', 'ipd'],
    ['voice.call.started', 'voice'],
    ['something.else', null],
    ['patient.registered', null],
  ])('%s → %s', (e, t) => expect(topicFor(e)).toBe(t));

  it('grants topics by permission', () => {
    expect(allowedTopics(new Set(['appointment.read']))).toEqual(['appointments']);
    expect(allowedTopics(new Set(['lab.order.read', 'billing.invoice.read']))).toEqual(['lab', 'billing']);
    expect(allowedTopics(new Set())).toEqual([]);
  });
});
