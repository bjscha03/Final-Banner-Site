import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import OrderConfirmation from './OrderConfirmation';
import AdminOrderNotification from './AdminOrderNotification';

it.each([
  ['2026-12-23T17:05:00Z', 'Monday, Dec 28, 2026', 'Tuesday, Dec 29, 2026'],
  ['2027-01-01T17:05:00Z', 'Monday, Jan 4, 2027', 'Tuesday, Jan 5, 2027'],
  ['2026-12-16T17:05:00Z', 'Thursday, Dec 17, 2026', 'Friday, Dec 18, 2026'],
])('both React emails use the original order time %s', (created_at, ship, delivery) => {
  const order = {
    id: 'test-order', number: 'TEST', created_at, customerName: 'Test', email: 'test@example.com',
    items: [{ name: '72 × 36 banner', product_type: 'banner', price: 80, quantity: 1, options: '13oz vinyl' }],
    subtotal: 80, tax: 0, total: 80,
  };
  for (const email of [
    <OrderConfirmation order={order} to={order.email} />,
    <AdminOrderNotification order={order} invoiceUrl="https://example.com" />,
  ]) {
    const html = renderToStaticMarkup(email);
    expect(html).toContain(`Expected shipment: ${ship}`);
    expect(html).toContain(delivery);
  }
});
