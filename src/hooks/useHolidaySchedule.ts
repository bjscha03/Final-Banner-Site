import { useEffect, useState } from 'react';
import { getHolidayOrderWindow } from '@/lib/delivery/cutoffs';
import { etPartsOf } from '@/lib/delivery/timezone';

/** Hydrate without stale build-time dates, then refresh across ET boundaries. */
export function useHolidaySchedule() {
  const [active, setActive] = useState<ReturnType<typeof getHolidayOrderWindow>>();
  useEffect(() => {
    const refresh = () => setActive(getHolidayOrderWindow(etPartsOf(new Date()).ymd));
    refresh();
    const timer = window.setInterval(refresh, 1000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return active;
}
