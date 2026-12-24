import { BLACKOUT_DATES, getHolidayOrderWindow } from './cutoffs';
import { getDeliveryEstimate, getWeekdayEstimate } from './engine';
import { etPartsOf, type ETParts } from './timezone';

// Displays/signs use their own schedule. Do not change the banner engine's
// 10 PM cutoff, weekend production, HIT or Saturday delivery rules.
// 2 PM America/Los_Angeles is 5 PM America/New_York in both standard and
// daylight time. Reuse the timezone-safe calendar helpers, not device time.
export const SPECIALTY_CUTOFF_HOUR_ET = 17;
export const SPECIALTY_CUTOFF_LABEL = '2 p.m. Pacific / 5 p.m. Eastern';

export function getSpecialtyDeliveryEstimate(now = new Date(), blackoutDates = BLACKOUT_DATES) {
  const current = etPartsOf(now);
  if (getHolidayOrderWindow(current.ymd)?.includesSpecialty) {
    const { shipDate, deliveryDate, cutoffTime } = getDeliveryEstimate({ nowET: current, blackoutDates });
    return {
      holiday: true, cutoffTime, processingDate: shipDate, shipDate, deliveryDate,
      remainingMs: Math.max(0, cutoffTime.getTime() - now.getTime()),
    };
  }
  const estimate = getWeekdayEstimate(current, SPECIALTY_CUTOFF_HOUR_ET, blackoutDates);
  return {
    holiday: false, ...estimate,
    remainingMs: Math.max(0, estimate.cutoffTime.getTime() - now.getTime()),
  };
}

export function specialtyDateLabel(date: ETParts) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
  }).format(new Date(`${date.ymd}T12:00:00Z`));
}
