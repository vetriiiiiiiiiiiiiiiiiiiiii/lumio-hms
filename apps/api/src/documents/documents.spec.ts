import { fontRuns, renderPdf } from './pdf';
import { fmtDob, invoiceSpec, labSpec, money, prescriptionSpec, receiptSpec } from './specs';

const ctx = { hospital: { name: 'Hospital A', address: 'Chennai', footer: 'Footer text' }, timeZone: 'Asia/Kolkata', documentId: 'doc-1', generatedAt: new Date('2026-12-20T06:00:00Z') };
const patient = { globalPatientId: 'LUM-P-000001', fullName: 'அனிதா Anitha', dateOfBirth: '1992-05-05', gender: 'FEMALE' };
const latin = (cp: number) => cp < 0x0b80;
const tamil = (cp: number) => cp >= 0x0b80 && cp <= 0x0bff;

describe('saved document rendering', () => {
  it('splits text into runs per font, keeping spaces with their run', () => {
    expect(fontRuns('Anitha அனிதா R', [latin, tamil])).toEqual([
      { font: 0, text: 'Anitha ' },
      { font: 1, text: 'அனிதா ' },
      { font: 0, text: 'R' },
    ]);
    expect(fontRuns('', [latin])).toEqual([]);
    expect(fontRuns('☃', [latin, tamil])).toEqual([{ font: 0, text: '☃' }]);
  });

  it('formats money in rupees and dates of birth without shifting the day', () => {
    expect(money(1234.5)).toBe('₹1,234.50');
    expect(money(150000)).toBe('₹1,50,000.00');
    expect(fmtDob('1992-01-01')).toBe('01 Jan 1992');
  });

  it('renders a valid multi-page PDF with Tamil text', async () => {
    const spec = prescriptionSpec(
      {
        prescriptionNumber: 'RX-1', status: 'FINALIZED', version: 2, notes: 'Rest', finalizedAt: '2026-12-20T05:00:00Z', createdAt: '2026-12-20T05:00:00Z',
        prescriber: { fullName: 'Dr A', specialization: 'Cardiology', qualifications: 'MD', registrationNumber: 'TN-1', registrationCouncil: 'TNMC' },
        items: Array.from({ length: 60 }, (_, i) => ({ medicineName: `Medicine ${i}`, strength: '5 mg', form: 'TABLET', dose: '1', route: 'ORAL', frequency: 'Daily', durationDays: 1, quantity: 1, timing: null, instructions: null })),
        patient, visit: { visitNumber: 'V-1' }, allergies: ['Penicillin'],
      },
      ctx,
    );
    expect(spec.status).toBe('Final · version 2');
    expect(spec.blocks[0]).toEqual({ kind: 'notice', tone: 'warning', text: 'Recorded allergies: Penicillin' });
    expect(spec.signatures).toEqual([['Prescribed by', 'Dr A, MD, 20 Dec 2026, 10:30'], ['Registration', 'TN-1, TNMC']]);
    const pdf = await renderPdf(spec);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThan(1);
  });

  it('marks a lab report partial and lists tests not yet reported', () => {
    const spec = labSpec(
      {
        id: 'o', reportNumber: 'LR-1', orderNumber: 'LO-1', orderedAt: '2026-12-20T05:00:00Z', hospital: { name: 'H', addressLine1: null, city: null, state: null, phone: null }, patient, doctor: 'Dr A',
        tests: [
          { name: 'CBC', ready: true, version: 2, underCorrection: true, collectedAt: null, sampleNumber: 'S1', releasedAt: null, verifiedBy: 'Dr V', results: [{ name: 'Hb', value: '9', unit: 'g/dL', referenceText: '12-15', flag: 'LOW', comment: null }, { name: 'WBC', value: '7', unit: null, referenceText: null, flag: 'NORMAL', comment: null }] },
          { name: 'K', ready: false, version: null, underCorrection: false, collectedAt: null, sampleNumber: null, releasedAt: null, verifiedBy: null, results: [] },
        ],
      } as never,
      ctx,
    );
    expect(spec.status).toBe('Partial · 1 of 2 tests reported');
    expect(spec.blocks.map((b) => b.kind)).toEqual(['heading', 'notice', 'table', 'para', 'heading', 'para', 'para']);
    expect(spec.blocks[0]).toEqual({ kind: 'heading', text: 'CBC (corrected, version 2)' });
    expect(spec.blocks[2]).toMatchObject({ boldRows: [0] });
    expect(spec.signatures).toEqual([['Verified by', 'Dr V']]);
  });

  const invoice = {
    invoiceNumber: 'INV-1', status: 'FINALIZED', visit: null, patient, subtotal: 100, discountTotal: 0, taxTotal: 0, total: 100, amountPaid: 40, amountRefunded: 0, balance: 60, notes: null,
    createdAt: '2026-12-20T05:00:00Z', finalizedAt: '2026-12-20T05:00:00Z', cancelledAt: null, cancelReason: null,
    items: [{ description: 'Consult', quantity: 1, unitPrice: 100, discount: 0, taxRatePercent: 0, taxAmount: 0, lineTotal: 100 }],
    payments: [{ id: 'p1', receiptNumber: 'RC-1', amount: 40, method: 'CASH', reference: null, receivedAt: '2026-12-20T05:30:00Z' }],
    refunds: [],
  } as never;

  it('shows what is due on an invoice and the payment on its receipt', () => {
    const inv = invoiceSpec(invoice, ctx);
    expect(inv.patient).toContainEqual(['Status', 'Payment due']);
    expect(inv.blocks[1]).toMatchObject({ kind: 'kv', items: expect.arrayContaining([['Balance due', '₹60.00']]) });
    const rc = receiptSpec(invoice, 'p1', ctx);
    expect(rc.number).toBe('RC-1');
    expect(rc.blocks[0]).toMatchObject({ items: expect.arrayContaining([['Amount received', '₹40.00'], ['Balance after this payment', '₹60.00']]) });
    expect(() => receiptSpec(invoice, 'nope', ctx)).toThrow();
  });
});
