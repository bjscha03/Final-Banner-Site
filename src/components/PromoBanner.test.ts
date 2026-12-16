import { describe, expect, it } from 'vitest';
import { isHolidayDeliveryNoticeActive, isLaborDayShippingNoticeActive } from './PromoBanner';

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
