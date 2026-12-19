import { addDays, zonedToUtc } from '../scheduling/time';

/** Amounts are computed in whole paise to avoid floating-point drift, then stored as rupees. */
export const paise = (rupeeAmount: number) => Math.round(rupeeAmount * 100);
export const rupees = (p: number) => p / 100;

/**
 * One invoice line. Prices are tax-exclusive: tax is charged on (quantity × unit price − discount),
 * rounded to the paisa.
 */
export function lineAmounts(quantity: number, unitPrice: number, discount: number, taxRatePercent: number) {
  const gross = paise(quantity * unitPrice);
  const net = gross - paise(discount);
  if (net < 0) throw new RangeError('Discount exceeds the line amount');
  const tax = Math.round((net * taxRatePercent) / 100);
  return { gross: rupees(gross), taxAmount: rupees(tax), lineTotal: rupees(net + tax) };
}

/** UTC instants bounding one local calendar day in the hospital's time zone. */
export function zonedDayRange(date: string, timeZone: string) {
  return { start: zonedToUtc(date, 0, timeZone), end: zonedToUtc(addDays(date, 1), 0, timeZone) };
}
