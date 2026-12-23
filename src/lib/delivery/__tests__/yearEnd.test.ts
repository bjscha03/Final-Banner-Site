import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { getHolidayOrderWindow } from '../cutoffs';
import { etPartsOf, getDeliveryEstimate } from '../engine';
import { getOrderDeliveryEstimate } from '../orderEstimate';
import { getSpecialtyDeliveryEstimate } from '../specialty';
import { isSameDayWindowOpen, qualifiesForSaturdayDelivery } from '../../sameDayService';
import { getEstimatedDeliveryDate, getNextCutoffTime } from '../../deliveryTimeHelpers';

const require = createRequire(import.meta.url);
const server = require('../../../../netlify/functions/_shared/delivery/orderEstimate.cjs');
const rush = require('../../../../netlify/functions/_shared/sameDayService.cjs');

describe('year-end holiday schedule in Eastern time', () => {
  const windows = [
    {
      days: ['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'],
      shipDate: '2026-12-28', deliveryDate: '2026-12-29',
    },
    {
      days: ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'],
      shipDate: '2027-01-04', deliveryDate: '2027-01-05',
    },
  ];
  for (const { days, shipDate, deliveryDate } of windows) {
    it.each(days)('keeps every shipment on schedule, including stale rush flags, on %s', day => {
      for (const clock of ['00:00:00', '12:05:00', '23:59:59']) {
        const now = new Date(`${day}T${clock}-05:00`);
        const cutoff = new Date(`${shipDate}T00:00:00-05:00`);
        const estimate = getDeliveryEstimate({ nowET: etPartsOf(now), isHitSelected: true, isSaturdaySelected: true });
        expect(estimate).toMatchObject({
          shipDate: { ymd: shipDate }, deliveryDate: { ymd: deliveryDate }, cutoffTime: cutoff, hitAvailable: false,
        });
        expect(getNextCutoffTime(now)).toEqual(cutoff);
        expect(etPartsOf(getEstimatedDeliveryDate(now)).ymd).toBe(deliveryDate);
        expect(isSameDayWindowOpen(now)).toBe(false);
        expect(rush.isSameDayWindowOpen(now)).toBe(false);
        expect(rush.reconcileSameDayFlags({
          now, items: [{ product_type: 'banner', quantity: 1, line_total_cents: 8000 }],
          requestedSameDay: true, requestedSaturday: true,
        })).toMatchObject({ sameDay: false, saturday: false, fees: { totalAddOnCents: 0 } });

        const order = {
          created_at: now.toISOString(), same_day_hit_service: true, saturday_delivery: true,
          items: [{ product_type: 'banner' }, { product_type: 'specialty' }],
        };
        const saved = getOrderDeliveryEstimate(order);
        expect(saved.shipments).toMatchObject([{ shipDate, deliveryDate }, { shipDate, deliveryDate }]);
        expect(server.getOrderDeliveryEstimate(order)).toEqual(saved);
      }
    });
  }

  it.each([
    ['2026-12-23T04:59:59.999Z', false], ['2026-12-23T05:00:00Z', true],
    ['2026-12-28T04:59:59.999Z', true], ['2026-12-28T05:00:00Z', false],
    ['2026-12-30T04:59:59.999Z', false], ['2026-12-30T05:00:00Z', true],
    ['2027-01-04T04:59:59.999Z', true], ['2027-01-04T05:00:00Z', false],
    ['2027-12-23T17:05:00Z', false],
  ] as const)('limits the published windows to the exact ET dates at %s', (iso, active) => {
    expect(Boolean(getHolidayOrderWindow(etPartsOf(new Date(iso)).ymd))).toBe(active);
  });

  it.each([
    ['2026-12-22T17:05:00Z', '2026-12-23', '2026-12-24'],
    ['2026-12-28T05:00:00Z', '2026-12-29', '2026-12-30'],
    ['2026-12-29T17:05:00Z', '2026-12-30', '2026-12-31'],
    ['2027-01-04T05:00:00Z', '2027-01-05', '2027-01-06'],
  ])('preserves normal operations outside the windows at %s', (created_at, shipDate, deliveryDate) => {
    expect(getOrderDeliveryEstimate({ created_at })).toMatchObject({ shipDate, deliveryDate });
    expect(isSameDayWindowOpen(new Date(created_at))).toBe(true);
  });

  it.each([
    ['2026-12-22T22:01:00-05:00', '2026-12-24', '2026-12-28'],
    ['2026-12-29T22:01:00-05:00', '2026-12-31', '2027-01-04'],
    ['2028-12-21T12:00:00-05:00', '2028-12-22', '2028-12-26'],
  ])('skips closed transit days even for orders placed before a holiday at %s', (created_at, shipDate, deliveryDate) => {
    expect(getOrderDeliveryEstimate({ created_at })).toMatchObject({ shipDate, deliveryDate });
    expect(getSpecialtyDeliveryEstimate(new Date(created_at))).toMatchObject({
      shipDate: { ymd: shipDate }, deliveryDate: { ymd: deliveryDate },
    });
  });

  it.each(['2027-12-24', '2027-12-31'])('cannot promise a closed Saturday on %s', day => {
    const now = new Date(`${day}T10:00:00-05:00`);
    expect(qualifiesForSaturdayDelivery(now)).toBe(false);
    expect(rush.qualifiesForSaturdayDelivery(now)).toBe(false);
    expect(getDeliveryEstimate({ nowET: etPartsOf(now), isHitSelected: true, isSaturdaySelected: true }).deliveryDate.dayOfWeek).toBe(1);
  });

  it('advances both dates if the scheduled reopening is also closed', () => {
    const nowET = etPartsOf(new Date('2026-12-23T17:05:00Z'));
    expect(getDeliveryEstimate({ nowET, blackoutDates: ['2026-12-28'] })).toMatchObject({
      shipDate: { ymd: '2026-12-29' }, deliveryDate: { ymd: '2026-12-30' },
    });
  });
});
