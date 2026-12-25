// Demand calendar for the Daniel outreach engine.
//
// Living data, code-defined rules: every recurring demand moment for BOF's
// segments is expressed once as a rule (fixed date, nth weekday, Easter
// offset, or season window). buildSeason(year) turns the rules into dated
// events with two outreach waves per event:
//   Wave 1: T-42..T-28 days  (planning angle — get ahead of the need)
//   Wave 2: T-14..T-10 days  (deadline angle — 24-hour production + free
//                             next-day air is the closer; non-responders only)
// The dated output is seeded into daniel_sales.demand_events (migration 010)
// so the calendar can be reviewed and refreshed quarterly from the database
// without code changes; regenerate the seed by re-running buildSeason().
//
// Grand openings are not recurring: openingWaves() gives the wave windows
// for a single dated opening record (daniel_sales.opening_records).

export const WAVE1_LEAD_DAYS = Object.freeze({ start: 42, end: 28 });
export const WAVE2_LEAD_DAYS = Object.freeze({ start: 14, end: 10 });

export const REGION_SCHOOLS_CHURCHES = 'KY/IN/OH first';
export const REGION_LOCAL = 'Louisville metro + KY/IN/OH';
export const REGION_NATIONAL = 'National';

// Prospecting sources for the grand-opening feed. Detection is worthless
// without verification: an opening enters outreach only with a real business
// name, a location, a dated opening, and a found contact.
export const OPENING_SOURCES = Object.freeze([
  { type: 'local_news', label: 'Local business news and "coming soon" coverage' },
  { type: 'chamber', label: 'Chamber of commerce announcements' },
  { type: 'permits_filings', label: 'New business filings and permits' },
  { type: 'franchise', label: 'Franchise opening announcements' },
  { type: 'shopping_center', label: 'Shopping-center tenant announcements' },
]);

const DAY = 86400000;
function utc(y, m, d) { return new Date(Date.UTC(y, m - 1, d)); }
function iso(d) { return d.toISOString().slice(0, 10); }
function addDays(d, n) { return new Date(+d + n * DAY); }
function nthWeekday(y, m, weekday, n) {
  const first = utc(y, m, 1);
  const delta = (weekday - first.getUTCDay() + 7) % 7;
  return addDays(first, delta + (n - 1) * 7);
}
function lastWeekday(y, m, weekday) {
  const next = utc(y, m + 1, 1);
  const last = addDays(next, -1);
  const delta = (last.getUTCDay() - weekday + 7) % 7;
  return addDays(last, -delta);
}
export function easterSunday(year) {
  // Anonymous Gregorian computus.
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(year, month, day);
}
export function memorialDay(year) { return lastWeekday(year, 5, 1); }
export function laborDay(year) { return nthWeekday(year, 9, 1, 1); }
export function thanksgiving(year) { return nthWeekday(year, 11, 4, 4); }

// Each definition anchors on the demand date (or the start of a demand
// window). Angles are prompts for the draft engine, not finished copy.
const DEFS = [
  // ---- Schools (segment: Education) ----
  { id: 'school-back-to-school', segment: 'Education', name: 'Back-to-school', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 8, 1), angle1: 'New school year signage planned before the rush', angle2: 'Classes start soon — banners delivered before day one' },
  { id: 'school-fall-sports', segment: 'Education', name: 'Fall sports kickoff (football/soccer/volleyball)', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 8, 15), angle1: 'Fall schedules are set — stadium and gym signage planned early', angle2: 'Season opener is close — sponsor and senior banners on a deadline' },
  { id: 'school-homecoming', segment: 'Education', name: 'Homecoming', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 10, 1), angle1: 'Homecoming week signage planned with the fall calendar', angle2: 'Homecoming is days away — parade and game banners still possible' },
  { id: 'school-fall-senior-night', segment: 'Education', name: 'Fall senior night', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 10, 22), angle1: 'Senior night dates are on the calendar — photo banners need lead time', angle2: 'Senior night is next week — 24-hour production saves the date' },
  { id: 'school-fall-playoffs', segment: 'Education', name: 'Fall playoffs / championships', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 11, 5), angle1: 'Playoff runs need send-off and bracket signage', angle2: 'Playoff game this week — send-off banners on a 24-hour turnaround' },
  { id: 'school-winter-sports', segment: 'Education', name: 'Winter sports kickoff (basketball/wrestling)', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 11, 20), angle1: 'Gym signage refreshed before the first home game', angle2: 'First home game is close — gym banners delivered in time' },
  { id: 'school-winter-senior-night', segment: 'Education', name: 'Winter senior night', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y + 1, 2, 12), angle1: 'Senior night dates are set — photo banners planned early', angle2: 'Senior night is next week — order before the deadline lands' },
  { id: 'school-basketball-postseason', segment: 'Education', name: 'Basketball postseason', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y + 1, 3, 1), angle1: 'Tournament season signage planned before districts', angle2: 'Tournament week — send-off banners on a deadline' },
  { id: 'school-spring-sports', segment: 'Education', name: 'Spring sports kickoff (baseball/softball/track)', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y + 1, 3, 15), angle1: 'Field signage and sponsor banners planned before opening day', angle2: 'Opening day is close — field banners delivered in time' },
  { id: 'school-spring-senior-night', segment: 'Education', name: 'Spring senior night', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y + 1, 5, 1), angle1: 'Senior night and graduation season signage in one plan', angle2: 'Senior night is next week — photo banners on 24-hour production' },
  { id: 'school-graduation', segment: 'Education', name: 'Graduation', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y + 1, 5, 20), angle1: 'Graduation banners and ceremony signage ordered before the May rush', angle2: 'Graduation is days away — banners still deliverable in time' },
  { id: 'school-summer-refresh', segment: 'Education', name: 'Summer gym / facility refresh', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 6, 15), angle1: 'Empty buildings in summer are the cheapest time to re-sign a gym', angle2: 'Crews are scheduled — signage decisions close before school returns' },
  // ---- Churches ----
  { id: 'church-easter', segment: 'Church', name: 'Easter', region: REGION_SCHOOLS_CHURCHES, anchor: y => easterSunday(y + 1), angle1: 'Easter is the highest-attendance Sunday of the year — welcome signage planned early', angle2: 'Easter is close — welcome and parking banners still in time' },
  { id: 'church-vbs', segment: 'Church', name: 'Vacation Bible School', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 6, 15), angle1: 'VBS themes and dates are set — banners planned with registration', angle2: 'VBS starts soon — theme banners on a deadline' },
  { id: 'church-back-to-school', segment: 'Church', name: 'Back-to-school outreach', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 8, 1), angle1: 'Backpack and school-supply outreach events planned for August', angle2: 'Outreach event is close — banners delivered before the weekend' },
  { id: 'church-fall-festival', segment: 'Church', name: 'Fall festivals / trunk-or-treat', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 10, 25), angle1: 'Fall festival signage planned while the event is being organized', angle2: 'Festival weekend is close — banners on 24-hour production' },
  { id: 'church-christmas', segment: 'Church', name: 'Christmas programs', region: REGION_SCHOOLS_CHURCHES, anchor: y => utc(y, 12, 10), angle1: 'Christmas program and candlelight signage planned before December fills up', angle2: 'Program dates are days away — banners still deliverable' },
  // ---- Business cycles ----
  { id: 'biz-trade-show-spring', segment: 'Trade Show', name: 'Spring trade-show / expo season', region: REGION_NATIONAL, anchor: y => utc(y + 1, 2, 15), angle1: 'Booth graphics planned before exhibitor deadlines', angle2: 'Show opens soon — booth banners on a 24-hour turnaround' },
  { id: 'biz-patio-season', segment: 'Restaurant/Bar', name: 'Patio season opening', region: REGION_LOCAL, anchor: y => utc(y + 1, 3, 20), angle1: 'Patio signage and hours banners ready before the first warm weekend', angle2: 'Patio opens soon — banners delivered this week' },
  { id: 'biz-real-estate-spring', segment: 'Real Estate', name: 'Spring real-estate market', region: REGION_LOCAL, anchor: y => utc(y + 1, 3, 15), angle1: 'Listing season signage — riders, open-house and sold banners — planned early', angle2: 'Listings are live — open-house banners on a deadline' },
  { id: 'biz-dealer-memorial-day', segment: 'Auto Dealer', name: 'Memorial Day tent sale', region: REGION_LOCAL, anchor: y => memorialDay(y + 1), angle1: 'Tent-sale lot signage planned before the holiday weekend', angle2: 'Sale weekend is close — lot banners delivered in time' },
  { id: 'biz-july-4th', segment: 'Municipal/Events', name: 'July 4th events', region: REGION_LOCAL, anchor: y => utc(y, 7, 4), angle1: 'Parade, festival and sponsor signage planned before July', angle2: 'The 4th is days away — event banners on 24-hour production' },
  { id: 'biz-county-fairs', segment: 'Municipal/Events', name: 'County fair season', region: REGION_LOCAL, anchor: y => utc(y, 8, 1), angle1: 'Fair booths, sponsor walls and livestock signage planned early', angle2: 'Fair week is close — booth banners delivered in time' },
  { id: 'biz-state-fair', segment: 'Municipal/Events', name: 'Kentucky State Fair', region: REGION_LOCAL, anchor: y => utc(y, 8, 19), angle1: 'State Fair exhibitor signage planned before move-in', angle2: 'Move-in is close — exhibitor banners on a deadline' },
  { id: 'biz-dealer-labor-day', segment: 'Auto Dealer', name: 'Labor Day tent sale', region: REGION_LOCAL, anchor: y => laborDay(y), angle1: 'Labor Day lot signage planned before the holiday weekend', angle2: 'Sale weekend is close — lot banners delivered in time' },
  { id: 'biz-trade-show-fall', segment: 'Trade Show', name: 'Fall trade-show / expo season', region: REGION_NATIONAL, anchor: y => utc(y, 9, 15), angle1: 'Fall show graphics planned before exhibitor deadlines', angle2: 'Show opens soon — booth banners on a 24-hour turnaround' },
  { id: 'biz-black-friday', segment: 'Retail', name: 'Black Friday / holiday retail', region: REGION_LOCAL, anchor: y => addDays(thanksgiving(y), 1), angle1: 'Holiday sale signage planned before November', angle2: 'Black Friday is days away — sale banners still deliverable' },
];

export function buildSeason(year) {
  return DEFS.map(def => {
    const anchor = def.anchor(year);
    return {
      id: def.id, segment: def.segment, name: def.name, region: def.region,
      eventStart: iso(anchor), eventEnd: iso(anchor),
      wave1Start: iso(addDays(anchor, -WAVE1_LEAD_DAYS.start)),
      wave1End: iso(addDays(anchor, -WAVE1_LEAD_DAYS.end)),
      wave2Start: iso(addDays(anchor, -WAVE2_LEAD_DAYS.start)),
      wave2End: iso(addDays(anchor, -WAVE2_LEAD_DAYS.end)),
      angleWave1: def.angle1, angleWave2: def.angle2,
    };
  }).sort((a, b) => a.eventStart.localeCompare(b.eventStart));
}

export function waveFor(event, dateISO) {
  if (dateISO >= event.wave1Start && dateISO <= event.wave1End) return 'wave1';
  if (dateISO >= event.wave2Start && dateISO <= event.wave2End) return 'wave2';
  return null;
}

export function upcomingEvents(year, fromISO, days = 60) {
  const to = iso(addDays(new Date(fromISO + 'T00:00:00Z'), days));
  return buildSeason(year).filter(e => e.wave2End >= fromISO && e.wave1Start <= to);
}

// Grand-opening waves for one dated opening record: Wave 1 runs before
// opening day (grand-opening banner + now-open signage is a day-one need);
// Wave 2 lands inside opening week, non-responders only.
export function openingWaves(openingDateISO) {
  const d = new Date(openingDateISO + 'T00:00:00Z');
  return {
    wave1Start: iso(addDays(d, -28)), wave1End: iso(addDays(d, -3)),
    wave2Start: iso(d), wave2End: iso(addDays(d, 6)),
  };
}

function isoWeekKey(dateISO) {
  const d = new Date(dateISO + 'T00:00:00Z');
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return iso(addDays(d, -day));
}
function nextBusinessDay(dateISO) {
  let d = new Date(dateISO + 'T00:00:00Z');
  do { d = addDays(d, 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return iso(d);
}

// Touch deconfliction: a contact never receives a generic cadence touch and
// an event wave in the same week. The event wave wins; the generic touch
// shifts to the same weekday the following week. Stop rules (reply, bounce,
// unsubscribe) are enforced upstream and always override this.
export function resolveTouchConflict({ date, kind, scheduled = [] }) {
  if (kind !== 'generic') return { date, shifted: false };
  const week = isoWeekKey(date);
  const clash = scheduled.some(t => t.kind === 'event' && isoWeekKey(t.date) === week);
  if (!clash) return { date, shifted: false };
  let shifted = iso(addDays(new Date(date + 'T00:00:00Z'), 7));
  const dow = new Date(shifted + 'T00:00:00Z').getUTCDay();
  if (dow === 0 || dow === 6) shifted = nextBusinessDay(shifted);
  return { date: shifted, shifted: true, reason: 'event_wave_priority' };
}
