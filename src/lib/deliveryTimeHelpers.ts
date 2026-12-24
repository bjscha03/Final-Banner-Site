/** Compatibility utilities for date formatting and custom production cutoffs. */
import { BLACKOUT_DATES as AUTHORITATIVE_BLACKOUT_DATES, getHolidayOrderWindow, isClosedDate, STANDARD_CUTOFF } from './delivery/cutoffs';
import { atETClock, etPartsOf, getDeliveryEstimate, getWeekdayEstimate } from './delivery/engine';

// Business timezone for all calculations
export const BUSINESS_TIMEZONE = 'America/Kentucky/Louisville';

// Blackout dates (holidays), sourced from the authoritative delivery engine
// list in `./delivery/cutoffs` so there is only ever one Labor Day (and
// other holiday) calendar for the entire codebase.
export const BLACKOUT_DATES: string[] = AUTHORITATIVE_BLACKOUT_DATES;

export interface DeliveryConfig {
  cutoffHour: number;        // Eastern hour for a custom production cutoff
  businessStartHour: number; // Default: 9 (9 AM ET)
  blackoutDates?: string[];
}

export const DEFAULT_CONFIG: DeliveryConfig = {
  cutoffHour: STANDARD_CUTOFF.hour,
  businessStartHour: 9,
  blackoutDates: BLACKOUT_DATES,
};

/**
 * Format a date to 'YYYY-MM-DD' in a specific timezone
 */
export function formatDateInTz(date: Date, timezone: string): string {
  return date.toLocaleDateString('en-CA', { timeZone: timezone });
}

/**
 * Get hour in a specific timezone (0-23)
 */
export function getHourInTz(date: Date, timezone: string): number {
  return parseInt(date.toLocaleString('en-US', { 
    timeZone: timezone, 
    hour: 'numeric', 
    hour12: false 
  }), 10);
}

/**
 * Get minutes in a specific timezone
 */
export function getMinutesInTz(date: Date, timezone: string): number {
  return parseInt(date.toLocaleString('en-US', { 
    timeZone: timezone, 
    minute: '2-digit' 
  }), 10);
}

/**
 * Get day of week in a specific timezone (0 = Sunday, 6 = Saturday)
 */
export function getDayOfWeekInTz(date: Date, timezone: string): number {
  const dayStr = date.toLocaleDateString('en-US', { 
    timeZone: timezone, 
    weekday: 'short' 
  });
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return days.indexOf(dayStr);
}

/**
 * Check if a date is a weekend in business timezone
 */
export function isWeekend(date: Date, timezone: string = BUSINESS_TIMEZONE): boolean {
  const day = getDayOfWeekInTz(date, timezone);
  return day === 0 || day === 6;
}

/**
 * Check if a date is a blackout date (holiday)
 */
export function isBlackoutDate(date: Date, blackoutDates: string[] = BLACKOUT_DATES): boolean {
  const dateStr = formatDateInTz(date, BUSINESS_TIMEZONE);
  return isClosedDate(dateStr, blackoutDates);
}

/**
 * Check if a date is a business day
 */
export function isBusinessDay(
  date: Date, 
  timezone: string = BUSINESS_TIMEZONE,
  blackoutDates: string[] = BLACKOUT_DATES
): boolean {
  return !isWeekend(date, timezone) && !isBlackoutDate(date, blackoutDates);
}

/**
 * Add days to a date
 */
export function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

/**
 * Add hours to a date
 */
export function addHours(date: Date, hours: number): Date {
  return new Date(date.getTime() + hours * 60 * 60 * 1000);
}

/**
 * Add minutes to a date
 */
export function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60 * 1000);
}

/**
 * Get next business day from a given date
 */
export function getNextBusinessDay(
  date: Date,
  blackoutDates: string[] = BLACKOUT_DATES
): Date {
  let next = addDays(date, 1);
  while (!isBusinessDay(next, BUSINESS_TIMEZONE, blackoutDates)) {
    next = addDays(next, 1);
  }
  return next;
}

/**
 * Ensure date is a business day, advancing if necessary
 */
export function ensureBusinessDay(
  date: Date,
  blackoutDates: string[] = BLACKOUT_DATES
): Date {
  let result = new Date(date);
  while (!isBusinessDay(result, BUSINESS_TIMEZONE, blackoutDates)) {
    result = addDays(result, 1);
  }
  return result;
}

/**
 * Create a Date object set to a specific hour in business timezone on a given day
 */
export function setHourInBusinessTz(date: Date, targetHour: number): Date {
  const dateStr = formatDateInTz(date, BUSINESS_TIMEZONE);
  const [year, month, day] = dateStr.split('-').map(Number);
  
  // Initial guess: EST is UTC-5, EDT is UTC-4
  let guess = new Date(Date.UTC(year, month - 1, day, targetHour + 5, 0, 0, 0));
  
  // Iterate to handle DST correctly
  for (let attempt = 0; attempt < 48; attempt++) {
    const currentHour = getHourInTz(guess, BUSINESS_TIMEZONE);
    const currentDateStr = formatDateInTz(guess, BUSINESS_TIMEZONE);
    
    if (currentHour === targetHour && currentDateStr === dateStr) {
      return guess;
    }
    
    const diff = targetHour - currentHour;
    guess = addHours(guess, diff || 1);
  }
  
  return guess;
}

// The default estimate and holiday overrides always follow checkout. Only
// callers supplying a custom production cutoff use the legacy weekday rule.
function estimateForConfig(now: Date, config?: DeliveryConfig) {
  const current = etPartsOf(now);
  const blackoutDates = config?.blackoutDates ?? BLACKOUT_DATES;
  if (!config || config.cutoffHour === STANDARD_CUTOFF.hour || getHolidayOrderWindow(current.ymd)) {
    return getDeliveryEstimate({ nowET: current, blackoutDates });
  }
  return getWeekdayEstimate(current, config.cutoffHour, blackoutDates);
}

export function getNextCutoffTime(now: Date, config?: DeliveryConfig): Date {
  return estimateForConfig(now, config).cutoffTime;
}

export function getEstimatedDeliveryDate(orderTime: Date, config?: DeliveryConfig): Date {
  const { deliveryDate } = estimateForConfig(orderTime, config);
  return atETClock(deliveryDate, config?.businessStartHour ?? 12);
}

/**
 * Format delivery date for display
 */
export function formatDeliveryDate(date: Date, userTimezone?: string): string {
  const tz = userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return date.toLocaleDateString('en-US', {
    timeZone: tz,
    weekday: 'long',
    month: 'short',
    day: 'numeric'
  });
}

/**
 * Get user's timezone
 */
export function getUserTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
