import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import OrderDeliveryEstimate from './OrderDeliveryEstimate';

describe('saved order status estimates', () => {
  const order = { created_at: '2026-12-23T17:05:00Z', items: [{ product_type: 'banner' }] };

  it.each(['paid', 'in_production', 'shipped'])('shows the same holiday dates as admin when %s', status => {
    const saved = { ...order, status };
    const customer = renderToStaticMarkup(<OrderDeliveryEstimate order={saved} customerView />);
    const admin = renderToStaticMarkup(<OrderDeliveryEstimate order={saved} />);
    for (const html of [customer, admin]) {
      expect(html).toContain('Monday, Dec 28, 2026');
      expect(html).toContain('Tuesday, Dec 29, 2026');
    }
    expect(customer).toContain('Expected shipment');
    expect(customer).toContain('Expected delivery');
  });

  it.each(['pending', 'failed', 'refunded', 'canceled', 'cancelled', 'fulfilled', 'delivered', 'on_hold'])(
    'keeps the estimate admin-only when %s', status => {
      const saved = { ...order, status };
      expect(renderToStaticMarkup(<OrderDeliveryEstimate order={saved} customerView />)).toBe('');
      expect(renderToStaticMarkup(<OrderDeliveryEstimate order={saved} />)).toContain('Delivery date');
    },
  );
});
