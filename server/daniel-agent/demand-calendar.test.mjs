import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSeason, waveFor, openingWaves, resolveTouchConflict, easterSunday, memorialDay, laborDay, thanksgiving } from './demand-calendar.mjs';

test('calendar anchors land on the real 2027 dates', () => {
  assert.equal(easterSunday(2027).toISOString().slice(0, 10), '2027-03-28');
  assert.equal(memorialDay(2027).toISOString().slice(0, 10), '2027-05-31');
  assert.equal(laborDay(2027).toISOString().slice(0, 10), '2027-09-06');
  assert.equal(thanksgiving(2027).toISOString().slice(0, 10), '2027-11-25');
});

test('every event carries two waves ahead of the event, wave1 before wave2', () => {
  for (const e of buildSeason(2027)) {
    assert.ok(e.wave1Start < e.wave1End && e.wave1End < e.wave2Start, e.id);
    assert.ok(e.wave2Start < e.wave2End && e.wave2End < e.eventStart, e.id);
  }
});

test('waveFor classifies dates inside and outside the windows', () => {
  const [e] = buildSeason(2027).filter(x => x.id === 'school-graduation');
  assert.equal(waveFor(e, e.wave1Start), 'wave1');
  assert.equal(waveFor(e, e.wave2End), 'wave2');
  assert.equal(waveFor(e, e.eventStart), null);
});

test('grand-opening waves straddle opening day', () => {
  const w = openingWaves('2027-04-15');
  assert.ok(w.wave1Start < w.wave1End && w.wave1End < '2027-04-15');
  assert.equal(w.wave2Start, '2027-04-15');
  assert.equal(w.wave2End, '2027-04-21');
});

test('deconfliction: event wave wins the week, generic touch shifts', () => {
  const clash = resolveTouchConflict({ date: '2027-05-05', kind: 'generic', scheduled: [{ date: '2027-05-07', kind: 'event' }] });
  assert.equal(clash.shifted, true);
  assert.equal(clash.date, '2027-05-12');
  const free = resolveTouchConflict({ date: '2027-05-05', kind: 'generic', scheduled: [{ date: '2027-05-14', kind: 'event' }] });
  assert.equal(free.shifted, false);
  const event = resolveTouchConflict({ date: '2027-05-05', kind: 'event', scheduled: [{ date: '2027-05-06', kind: 'generic' }] });
  assert.equal(event.shifted, false);
});
