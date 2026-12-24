/**
 * Customer-facing copy + countdown formatting for the Dynamic Delivery
 * Timer. Kept separate from the engine so that the engine remains a pure
 * data layer that can be unit-tested independently of UI strings.
 */

import { SPECIALTY_CUTOFF_LABEL } from './specialty';
import { YEAR_END_ORDER_WINDOWS } from './cutoffs';
import { DeliveryEstimate, formatWeekdayLong, getDeliveryEstimate } from './engine';
import { addDaysET, ET_TIME_ZONE, etPartsOf, midnightET } from './timezone';

/** Keep the promo bar's promises tied to the checkout calendar. */
const monthDay = new Intl.DateTimeFormat('en-US', { timeZone: ET_TIME_ZONE, month: 'short', day: 'numeric' });
export const yearEndDeliveryNotice = YEAR_END_ORDER_WINDOWS.map(window => {
  const start = etPartsOf(midnightET(window.startDate));
  const last = addDaysET(etPartsOf(midnightET(window.endDateExclusive)), -1);
  const endLabel = start.month === last.month ? last.day : monthDay.format(last.date);
  const { deliveryDate } = getDeliveryEstimate({ nowET: start });
  return `Orders placed ${monthDay.format(start.date)}–${endLabel} will deliver ${monthDay.format(deliveryDate.date)}.`;
}).join(' ');

export function specialtyShippingDetails(holiday: boolean) {
  return holiday
    ? 'Holiday dates assume timely artwork approval.'
    : `Complete your order and artwork approval before ${SPECIALTY_CUTOFF_LABEL}, Monday–Friday, for shipment the next business day. After the cutoff, allow one additional business day. Orders after Friday’s cutoff and over the weekend ship Tuesday. Holidays shift these dates to the next business days.`;
}

/** Format milliseconds → "HH:MM:SS" (clamped at zero). */
export function formatCountdown(ms: number): string {
  const clamped = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/** Standard countdown line with the engine's expected ship and delivery days. */
export function standardLine(estimate: DeliveryEstimate, remainingMs: number): string {
  return `Order within ${formatCountdown(remainingMs)} for expected shipment ${formatWeekdayLong(estimate.shipDate)} and expected delivery ${formatWeekdayLong(estimate.deliveryDate)}.`;
}

/**
 * HIT countdown line. `estimate` should be computed with
 * `isHitSelected = true` so both dates reflect the faster service.
 */
export function hitOfferLine(estimate: DeliveryEstimate, remainingMs: number): string {
  return `Add HIT Service within ${formatCountdown(remainingMs)} for expected shipment ${formatWeekdayLong(estimate.shipDate)} and expected delivery ${formatWeekdayLong(estimate.deliveryDate)}.`;
}

/** Confirmation line shown once HIT has been selected. */
export function hitSelectedLine(estimate: DeliveryEstimate): string {
  return `Same-Day Hit Service active — expected to ship ${formatWeekdayLong(estimate.shipDate)} and arrive ${formatWeekdayLong(estimate.deliveryDate)}.`;
}

/** Weekend-lock line. */
export function weekendLockLine(estimate: DeliveryEstimate): string {
  return `Orders placed now are expected to ship ${formatWeekdayLong(estimate.shipDate)} and arrive ${formatWeekdayLong(estimate.deliveryDate)}.`;
}
