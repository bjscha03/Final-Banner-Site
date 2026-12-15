import {createRequire} from 'node:module';
import {expect,it} from 'vitest';
import {getPromoDiscountSubtotalCents,resolveBestDiscount} from './discount-resolver';
const require=createRequire(import.meta.url);
const {computeTotals}=require('../../netlify/functions/_shared/checkoutTotals.cjs');
const items=[{id:'banner',product_type:'banner',width_in:24,height_in:24,quantity:1,line_total_cents:10000},{id:'sign',product_type:'yard_sign',quantity:1,line_total_cents:10000},{id:'display',product_type:'specialty',quantity:1,line_total_cents:10000}];
it.each([['daniel-schools-25-2027',2500],['louisville-neighbors-25-v1',2500],['unapproved-campaign',0]])('client and server agree on banner-only campaign %s', (campaign,expected)=>{
 const discount={code:'SAMPLE25',campaign,discountPercentage:25,discountScope:'banner_lines' as const};
 const client=resolveBestDiscount({subtotalCents:30000,quantity:1,promoDiscount:discount,promoSubtotalCents:getPromoDiscountSubtotalCents(items,30000,discount)});
 expect(client.appliedDiscountAmountCents).toBe(expected);
 expect(computeTotals(items,0,{minFloorCents:2000,freeShipping:true},discount).applied_discount_cents).toBe(expected);
});
it('does not discount a cart containing only non-banner products',()=>{
 const discount={code:'SAMPLE25',campaign:'daniel-schools-25-2027',discountPercentage:25,discountScope:'banner_lines' as const};
 expect(getPromoDiscountSubtotalCents(items.slice(1),20000,discount)).toBe(0);
 expect(computeTotals(items.slice(1),0,{},discount).applied_discount_cents).toBe(0);
});
