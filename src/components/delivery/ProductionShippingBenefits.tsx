import { Plane, Timer, Truck } from 'lucide-react';
import '@/styles/production-shipping-benefits.css';
import { useHolidaySchedule } from '@/hooks/useHolidaySchedule';

export default function ProductionShippingBenefits({ freight = false }: { freight?: boolean }) {
  const ShippingIcon = freight ? Truck : Plane;
  const holiday = useHolidaySchedule();
  return (
    <ul className="production-shipping-benefits" aria-label="Ordering benefits">
      <li><Timer aria-hidden="true" /><div><strong>{holiday ? 'HOLIDAY' : '24 HOUR'}</strong><span>{holiday ? 'SCHEDULE' : 'PRODUCTION'}</span>{holiday && <small>See delivery dates</small>}</div></li>
      <li><ShippingIcon aria-hidden="true" /><div><strong>{freight ? 'OVERSIZED' : 'FREE NEXT-DAY'}</strong><span>{freight ? 'SHIPPING' : 'AIR SHIPPING'}</span><small>{freight ? 'May ship by freight' : 'On orders $20+'}</small></div></li>
    </ul>
  );
}
