import {schoolIntroductionsEnabled} from './schools-policy.mjs';
export const OUTREACH_CEILINGS=Object.freeze({intro:25,followup:15});
export const REPLY_MODE='manual_only';
export const SEND_SLOT_MINUTES=15;
export const MAX_DISCOVERY_RUNS=48;
export function dailyLimit(settings={},kind){
 if(!Object.hasOwn(OUTREACH_CEILINGS,kind))return 0;
 const value=settings[kind==='intro'?'intro_daily_limit':'followup_daily_limit'];
 return Number.isInteger(value)&&value>=0?Math.min(value,OUTREACH_CEILINGS[kind]):OUTREACH_CEILINGS[kind];
}
export function configurationReady(settings={}){
 return settings.reply_mode===REPLY_MODE && settings.auto_reply===false
  && typeof settings.auto_followup==='boolean' && typeof settings.auto_prospect==='boolean'
  && Number.isInteger(settings.intro_daily_limit) && settings.intro_daily_limit>=0 && settings.intro_daily_limit<=25
  && Number.isInteger(settings.followup_daily_limit) && settings.followup_daily_limit>=0 && settings.followup_daily_limit<=15
  && typeof settings.outreach_pacing_enabled==='boolean'
  && Number.isInteger(settings.discovery_interval_minutes) && settings.discovery_interval_minutes>=15 && settings.discovery_interval_minutes<=60
  && Number.isInteger(settings.discovery_daily_limit) && settings.discovery_daily_limit>=0 && settings.discovery_daily_limit<=MAX_DISCOVERY_RUNS;
}
export function automationEnabled(settings={},kind){
 if(settings.paused||settings.cold_outreach_paused)return false;
 if(kind==='intro')return settings.auto_prospect===true || schoolIntroductionsEnabled(settings);
 if(kind==='followup')return settings.auto_followup===true;
 return false;
}
export function sendKindAllowed(settings={},kind){return automationEnabled(settings,kind);}
export function easternWindow(now=new Date()){
 const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
 const elapsed=Number(p.find(x=>x.type==='hour').value)*60+Number(p.find(x=>x.type==='minute').value)-480;
 // Seven days a week (Brandon's order, Jan 2, 2027): the window is the
 // 08:00-20:00 ET clock only; weekends dispatch like any other day.
 return {open:elapsed>=0&&elapsed<720,elapsedMinutes:elapsed};
}
export function pacedAllowance(settings={},kind,now=new Date()){
 const cap=dailyLimit(settings,kind),window=easternWindow(now);
 if(!window.open||cap===0)return 0;
 if(settings.outreach_pacing_enabled===false)return cap;
 return Math.min(cap,1+Math.floor(window.elapsedMinutes*cap/720));
}
export function discoveryInterval(settings={}){
 const minutes=settings.discovery_interval_minutes;
 return Number.isInteger(minutes)&&minutes>=15&&minutes<=60?minutes:15;
}
export function discoverySlot(settings={},now=new Date()){return 'outreach:'+Math.floor(+now/(discoveryInterval(settings)*60000));}
export function discoveryLimit(settings={}){
 const n=settings.discovery_daily_limit;
 return Number.isInteger(n)&&n>=0?Math.min(n,MAX_DISCOVERY_RUNS):MAX_DISCOVERY_RUNS;
}
export function controlsSnapshot(settings={}){
 const configured=configurationReady(settings);
 return {businessReleaseActive:settings.business_release!=null,
  businessReleaseCount:Object.keys(settings.business_release ?? {}).length,
  configurationReady:configured,paused:settings.paused===true,coldOutreachPaused:settings.cold_outreach_paused===true,autoReply:settings.auto_reply===true,replyMode:settings.reply_mode || null,enforcedReplyMode:REPLY_MODE,autoFollowup:settings.auto_followup===true,autoProspect:settings.auto_prospect===true,outreachScope:settings.outreach_scope || 'all',schoolsIntroEnabled:settings.schools_intro_enabled===true,introDailyLimit:configured?dailyLimit(settings,'intro'):null,followupDailyLimit:configured?dailyLimit(settings,'followup'):null,outreachPacingEnabled:settings.outreach_pacing_enabled===true,sendSlotMinutes:SEND_SLOT_MINUTES,discoveryIntervalMinutes:configured?discoveryInterval(settings):null,discoveryDailyLimit:configured?discoveryLimit(settings):null,requiredDraftContract:settings.required_draft_contract || null};
}
