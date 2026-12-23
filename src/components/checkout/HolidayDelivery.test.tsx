import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import CheckoutDeliverySummary from './CheckoutDeliverySummary';
import PromoBanner from '../PromoBanner';

vi.mock('@/store/cart', () => ({
  useCartStore: () => ({
    items: [{ product_type: 'banner' }, { product_type: 'specialty' }],
    sameDayHitService: true, saturdayDelivery: true,
  }),
}));

afterEach(() => { vi.useRealTimers(); });

it.each([
  ['2026-12-23T12:05:00-05:00', 'Mon, Dec 28', 'Tue, Dec 29'],
  ['2026-12-30T12:05:00-05:00', 'Mon, Jan 4', 'Tue, Jan 5'],
  ['2027-01-03T23:59:59-05:00', 'Mon, Jan 4', 'Tue, Jan 5'],
])('both checkout groups match the live holiday notice at %s', (when, ship, delivery) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(when));
  const notice = renderToStaticMarkup(<PromoBanner />);
  const checkout = renderToStaticMarkup(<CheckoutDeliverySummary />);
  expect(notice).toContain(`will deliver ${delivery.split(', ')[1]}.`);
  expect(checkout.split(ship)).toHaveLength(3);
  expect(checkout.split(delivery)).toHaveLength(3);
  expect(checkout).toContain('Holiday dates assume timely artwork approval.');
  expect(checkout).not.toContain('5 p.m. Eastern');
});
