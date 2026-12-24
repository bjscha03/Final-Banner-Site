/**
 * Operational cutoff constants for the dynamic delivery timer system.
 *
 * Standard cutoff:
 *   Orders placed BEFORE 22:00 ET ship next business day.
 *   Orders placed AT or AFTER 22:00 ET ship the business day AFTER.
 *
 * Weekend lock:
 *   Any order placed Thursday >= 22:00 ET, or any time Fri/Sat/Sun, ships
 *   the following Monday (or next non-blackout business day).
 *
 * HIT (Same-Day Hit Service) window:
 *   Open from 22:01 ET (previous calendar day) up to but NOT including
 *   1:00 PM ET. Outside this window the option is hidden.
 *   HIT is unavailable while the weekend lock is in effect.
 */

export const STANDARD_CUTOFF = { hour: 22, minute: 0 } as const;

/** Window opens AT 22:01 ET on the previous calendar day (inclusive). */
export const HIT_OPEN  = { hour: 22, minute: 1 } as const;
/** Window closes AT 1:00 PM ET (exclusive). 1:00:00 PM ET is closed. */
export const HIT_CLOSE = { hour: 13, minute: 0 } as const;

/**
 * Eastern order dates, inclusive start and exclusive end. Orders in each
 * window ship on the first operating day at or after the end of the window.
 * Earlier orders may still ship during a window (e.g. Dec 22 → Dec 23).
 */
export const THANKSGIVING_SCHEDULE = {
  startDate: '2026-11-25', endDateExclusive: '2026-11-30', includesSpecialty: false,
} as const;

export const YEAR_END_ORDER_WINDOWS = [
  { startDate: '2026-12-23', endDateExclusive: '2026-12-28', includesSpecialty: true },
  { startDate: '2026-12-30', endDateExclusive: '2027-01-04', includesSpecialty: true },
] as const;

const HOLIDAY_ORDER_WINDOWS = [THANKSGIVING_SCHEDULE, ...YEAR_END_ORDER_WINDOWS];

export function getHolidayOrderWindow(ymd: string) {
  return HOLIDAY_ORDER_WINDOWS.find(w => ymd >= w.startDate && ymd < w.endDateExclusive);
}

export function isThanksgivingOrderWindow(ymd: string): boolean {
  return getHolidayOrderWindow(ymd) === THANKSGIVING_SCHEDULE;
}

/** Full production and carrier closures, including transit for earlier orders. */
export const BLACKOUT_DATES: string[] = [
  '2026-09-07', // Labor Day
  '2026-11-26', // Thanksgiving
];

export function isClosedDate(ymd: string, blackoutDates = BLACKOUT_DATES): boolean {
  return ymd.endsWith('-12-25') || ymd.endsWith('-01-01') || blackoutDates.includes(ymd);
}
