import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import PromoBanner, { isHolidayDeliveryNoticeActive, isLaborDayShippingNoticeActive } from './PromoBanner';

describe('Labor Day shipping notice schedule', () => {
  it('is active from September 1 through September 7 Eastern time', () => {
    expect(isLaborDayShippingNoticeActive(Date.parse('2026-09-01T04:00:00Z'))).toBe(true);
    expect(isLaborDayShippingNoticeActive(Date.parse('2026-09-08T03:59:59Z'))).toBe(true);
  });

  it('is hidden outside the announced ordering window', () => {
    expect(isLaborDayShippingNoticeActive(Date.parse('2026-09-01T03:59:59Z'))).toBe(false);
    expect(isLaborDayShippingNoticeActive(Date.parse('2026-09-08T04:00:00Z'))).toBe(false);
  });
});

describe('Holiday delivery notice schedule', () => {
  it('is active from December 15, 2026 through January 5, 2027 Eastern time', () => {
    expect(isHolidayDeliveryNoticeActive(Date.parse('2026-12-15T05:00:00Z'))).toBe(true);
    expect(isHolidayDeliveryNoticeActive(Date.parse('2027-01-06T04:59:59Z'))).toBe(true);
  });

  it('is hidden outside the announced window', () => {
    expect(isHolidayDeliveryNoticeActive(Date.parse('2026-12-15T04:59:59Z'))).toBe(false);
    expect(isHolidayDeliveryNoticeActive(Date.parse('2027-01-06T05:00:00Z'))).toBe(false);
  });
});

describe('Holiday delivery decorations', () => {
  function renderAt(instant: string) {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(instant));
    try {
      return renderToStaticMarkup(createElement(PromoBanner, { showStandardPromo: true }));
    } finally {
      clock.mockRestore();
    }
  }

  it('keeps the decoration hidden from assistive technology and the notice unchanged', () => {
    const markup = renderAt('2026-12-15T05:00:00Z');
    expect(markup).toContain('aria-label="Holiday delivery schedule"');
    expect(markup).toMatch(/<div [^>]*aria-hidden="true"/);
    expect(markup.replace(/<[^>]+>/g, '')).toBe(
      'Holiday Delivery Schedule — Orders placed Dec 23–27 will deliver Dec 29. Orders placed Dec 30–Jan 3 will deliver Jan 5.',
    );
  });

  it('leaves the standard promo and Labor Day notice undecorated', () => {
    for (const instant of ['2027-01-06T05:00:00Z', '2026-09-03T12:00:00Z']) {
      expect(renderAt(instant)).not.toMatch(/<div [^>]*aria-hidden="true"/);
    }
  });
});
