// Controlled Gmail acceptance must never issue coupons against the store.
// Use the restricted preview role on the same isolated Neon branch, with the
// checkout fixture in a different database. Do not fall back to DATABASE_URL.
import {neon} from '@neondatabase/serverless';
import {gmailTestRecipients} from './config.mjs';

export function testCheckout(env) {
  if(!gmailTestRecipients(env).length) throw Error('Controlled Gmail testing is disabled or expired');
  const url=new URL(env.DANIEL_DATABASE_URL);
  if(url.pathname!=='/daniel_preview' || url.username!=='daniel_preview_app')
    throw Error('Controlled Gmail testing requires the isolated preview database');
  url.pathname='/daniel_qa_checkout';
  return neon(url.href);
}
