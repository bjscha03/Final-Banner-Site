import { dailyLimit } from './outreach-controls.mjs';
// Fail-closed pure policy, shared by the worker and tests.
const stages = new Set([
  'researched','qualified','contacted','replied','interested',
  'quote_requested','quote_pending_approval','quoted','negotiation',
  'won','lost','nurture','do_not_contact',
]);
const closed = new Set(['won','lost','do_not_contact']);
export function validateOpportunity(o) {
  if (!stages.has(o.stage)) return {ok:false,reason:'invalid_stage'};
  if (!closed.has(o.stage) && (!o.next_action || !o.next_action_at || !Number.isFinite(Date.parse(o.next_action_at))))
    return {ok:false,reason:'missing_next_action'};
  return {ok:true};
}
export function easternDate(now) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
}
export function easternBusinessDay(now) {
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const hour=Number(parts.find(p=>p.type==='hour')?.value);
  // Seven days a week (Brandon's order, Jan 2, 2027): only the 08:00-20:00
  // ET clock gates sending now; the weekday exclusion is gone. The name is
  // kept because discovery, the watchdog and the send guard all share it.
  return hour>=8 && hour<20;
}
export function eligibleSend({contact,kind,now=new Date(),sentToday=0,unansweredFollowups=0,lastFollowupAt,verifiedSource,providerAllowed=true,limits={}}) {
  if(!providerAllowed)return {ok:false,reason:'provider_blocked'};
  if(!contact || contact.suppressed_at || contact.opted_out || contact.bounced || contact.declined)
    return {ok:false,reason:'suppressed'};
  if(!contact.email || !verifiedSource || !contact.verified_source_url)
    return {ok:false,reason:'unverified_contact'};
  if(!easternBusinessDay(now))return {ok:false,reason:'outside_business_hours'};
  if(kind!=='intro' && kind!=='followup')return {ok:false,reason:'invalid_kind'};
  if(sentToday>=dailyLimit(limits,kind))return {ok:false,reason:'daily_cap'};
  if(contact.replied)return {ok:false,reason:'reply_received'};
  if(kind==='followup') {
    if(unansweredFollowups>=3)return {ok:false,reason:'followup_limit'};
    if(lastFollowupAt) {
      const date=new Date(lastFollowupAt);
      if(!Number.isFinite(date.getTime()))return {ok:false,reason:'invalid_followup_date'};
      let businessDays=0;
      const d=new Date(date);
      while(d<now) {
        d.setUTCDate(d.getUTCDate()+1);
        const wd=d.getUTCDay();
        if(wd!==0 && wd!==6 && d<=now)businessDays++;
      }
      if(businessDays<4)return {ok:false,reason:'followup_too_soon'};
    }
  }
  return {ok:true};
}
export function classifyInbound(text='') {
  const s=text.toLowerCase();
  if(/unsubscribe|remove me|stop (emailing|contacting)|do not contact/.test(s))return 'unsubscribe';
  if(/not interested|no thanks|please don't contact/.test(s))return 'decline';
  if(/refund|lawsuit|legal notice|chargeback|dispute/.test(s))return 'escalate';
  if(/quote|pricing|how much|estimate/.test(s))return 'quote_request';
  if(/meeting|schedule a call|book a call/.test(s))return 'meeting_request';
  return 'needs_review';
}
export function shouldAutoReply() {
  return false; // Permanent owner directive: Brandon and John handle replies.
}
// Exempt only the approved published vinyl-banner shipping threshold.
export function routinePolicyText(text,facts={}) {
  if(!/\$20 or more/.test(facts.vinyl_banner_shipping || ''))return text;
  return String(text).split(/\n\s*\n/).map(paragraph=>
    /vinyl[- ]banners?/i.test(paragraph) && /free next[- ]day air shipping/i.test(paragraph)
      ? paragraph.replace(/\borders of \$20 or more\b/gi,'qualifying orders')
      : paragraph
  ).join('\n\n');
}
