import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { html } from "../web/page.mjs";
const data = {
  accounts: [],
  contacts: [],
  opportunities: [],
  messages: [],
  tasks: [],
  approvals: [],
  suppressions: [],
  events: [],
  meetings: [],
  reports: [],
  runs: [],
  settings: { paused: false },
  mailbox: null,
  deliveries: [],
  limits: [],
  config: {
    aiConfigured: true,
    oauthRedirect: "https://preview.test/api/daniel/oauth/callback",
    liveEmailEnabled: false,
  },
};
function mount(signed = true, response = data, handler) {
  const calls = [],
    errors = [];
  const dom = new JSDOM(html(signed), {
    url: "https://preview.test/daniel",
    runScripts: "dangerously",
    beforeParse(w) {
      w.HTMLDialogElement.prototype.showModal = function () {
        this.open = true;
      };
      w.HTMLDialogElement.prototype.close = function () {
        this.open = false;
      };
      w.fetch = async (url, options) => {
        calls.push({ url, body: options?.body && JSON.parse(options.body) });
        if (handler && !url.endsWith("/data")) return handler(url, options);
        return {
          ok: true,
          json: async () =>
            url.endsWith("/data") ? structuredClone(response) : { ok: true, id: "test" },
        };
      };
      w.addEventListener("error", (e) => errors.push(e.message));
    },
  });
  return { dom, calls, errors, doc: dom.window.document };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
test("all nine CRM views render without script errors", async () => {
  const { dom, doc, errors } = mount();
  await tick();
  for (const b of doc.querySelectorAll("[data-tab]")) {
    b.click();
    await tick();
    assert.equal(doc.querySelector("#heading").textContent, b.textContent);
    assert.ok(doc.querySelector("#content").innerHTML.length > 0);
  }
  assert.deepEqual(errors, []);
  dom.window.close();
});
test("prospect form submits correctly to authenticated API", async () => {
  const { dom, doc, calls } = mount();
  await tick();
  doc.querySelector('[data-action="add-prospect"]').click();
  assert.equal(doc.querySelector("dialog").open, true);
  for (const [name, value] of Object.entries({
    name: "QA Franchise",
    website: "https://example.com",
    contact_name: "Buyer",
    email: "buyer@example.test",
    source_url: "https://example.com/contact",
  }))
    doc.querySelector('[name="' + name + '"]').value = value;
  const form = doc.querySelector("#modal-form"),
    submit = form.querySelector("button.primary");
  form.dispatchEvent(
    new dom.window.SubmitEvent("submit", {
      bubbles: true,
      cancelable: true,
      submitter: submit,
    }),
  );
  await tick();
  const call = calls.find((c) => c.url.endsWith("/prospect"));
  assert.ok(call);
  assert.equal(call.body.name, "QA Franchise");
  dom.window.close();
});
test("anonymous page has no CRM controls or data", () => {
  const { dom, doc } = mount(false);
  assert.ok(doc.querySelector("#login"));
  assert.equal(doc.querySelector("#content"), null);
  assert.equal(doc.querySelector("nav"), null);
  dom.window.close();
});

const prospectData = () => ({
  ...data,
  accounts:[{id:'account',name:'Garden Club',segment:'events',website:'https://garden.test'}],
  contacts:[{id:'contact',account_id:'account',name:'Test',email:'qa@example.test'}],
  opportunities:[{id:'opp',account_id:'account',stage:'researched',next_action:'Review'}],
});
test('the dashboard keeps the business inbox explanation visible without offering a shortcut', async () => {
  const error='Use the controlled Gmail test in a deploy preview.';
  const {dom,doc,calls,errors}=mount(true,prospectData(),()=>({ok:false,status:422,json:async()=>({error})}));
  await tick();
  doc.querySelector('[data-action="open"]').click();
  doc.querySelector('[data-action="ai-intro"]').click();
  await tick();
  assert.equal(doc.querySelector('[role=alert]').textContent,error);
  assert.deepEqual(calls.filter(c=>c.body),[{url:'/api/daniel/draft/ai',body:{contact_id:'contact',kind:'intro'}}]);
  assert.deepEqual(errors,[]);
  dom.window.close();
});
test('pending intro status survives a refresh and prevents another click', async () => {
  const response=prospectData();
  response.runs=[{status:'intro_running',summary:{contactId:'contact'},started_at:new Date().toISOString()}];
  const {dom,doc,errors}=mount(true,response);
  await tick();
  doc.querySelector('[data-action="open"]').click();
  assert.match(doc.querySelector('#content').textContent,/Checking official sources/);
  assert.equal(doc.querySelector('[data-action="ai-intro"]'),null);
  assert.deepEqual(errors,[]);
  dom.window.close();
});
test('controlled test actions require a non-live, time-limited deploy preview', async () => {
  for(const [context,enabled,live,shown] of [['production',true,true,false],['production',true,false,false],
    ['deploy-preview',false,false,false],['deploy-preview',true,false,true]]){
    const {dom,doc,errors}=mount(true,{...data,config:{...data.config,deploymentContext:context,
      gmailTestEnabled:enabled,liveEmailEnabled:live}});
    await tick();
    doc.querySelector('[data-tab="8"]').click();
    assert.equal(!!doc.querySelector('[data-action="qa-run"]'),shown);
    assert.deepEqual(errors,[]);
    dom.window.close();
  }
});

const disabledAutomation = {
  paused:true, auto_prospect:false, auto_followup:false, auto_reply:false,
  reply_mode:'manual_only', schools_intro_enabled:true,
  wave1_active:false, wave1_armed_at:null, outreach_scope:'schools_only',
};
const businessSegments=['restaurant franchisee','retail chain','property management','contractor','event organization','corporate team'];
const readyAccount = () => {
  const response=prospectData();
  response.settings={...disabledAutomation};
  response.accounts[0].segment='corporate team';
  return response;
};
const choose = (doc,name,value) => {
  const field=doc.querySelector('[name="'+name+'"]');
  field.value=value;
  field.dispatchEvent(new doc.defaultView.Event('change',{bubbles:true}));
};
const submitModal = async doc => {
  const form=doc.querySelector('#modal-form');
  form.dispatchEvent(new doc.defaultView.SubmitEvent('submit',{
    bubbles:true,cancelable:true,submitter:form.querySelector('button.primary'),
  }));
  await tick();
};

test('scope changes require explicit confirmation and send exactly the old and new values',async()=>{
  for(const [previous,next] of [['schools_only','schools_and_corporate'],['schools_and_corporate','schools_only']]){
    const response=readyAccount();
    response.settings.outreach_scope=previous;
    const {dom,doc,calls,errors}=mount(true,response);
    await tick();
    doc.querySelector('[data-tab="8"]').click();
    const select=doc.querySelector('[name=outreach_scope]');
    assert.equal(select.value,previous);
    assert.deepEqual([...select.options].map(o=>o.value),['schools_only','schools_and_corporate']);
    const review=doc.querySelector('[data-action=review-scope]');
    assert.equal(review.disabled,true);
    assert.match(doc.querySelector('#content').textContent,/eligibility only/i);
    choose(doc,'outreach_scope',next);
    review.click();
    assert.match(doc.querySelector('dialog').textContent,/Daniel stays paused/);
    doc.querySelector('#close-modal').click();
    assert.equal(calls.some(c=>c.body),false);
    review.click();
    await submitModal(doc);
    assert.deepEqual(calls.filter(c=>c.body),[{url:'/api/daniel/settings',body:{
      outreach_scope:next,expected_outreach_scope:previous,
    }}]);
    assert.deepEqual(errors,[]);
    dom.window.close();
  }
});

test('scope controls stay locked for incomplete, active, automated or armed settings',async()=>{
  for(const patch of [{paused:false},{auto_prospect:true},{auto_followup:true},{auto_reply:true},
    {reply_mode:'auto'},{wave1_active:true},{wave1_armed_at:'2026-12-19T12:00:00Z'},
    {wave2_active:true},{wave2_armed_at:'2026-12-19T12:00:00Z'},
    {wave1_active:undefined},{outreach_scope:'all'},{outreach_scope:undefined}]){
    const response=readyAccount();
    Object.assign(response.settings,patch);
    const {dom,doc,calls}=mount(true,response);
    await tick();
    doc.querySelector('[data-tab="8"]').click();
    assert.equal(doc.querySelector('[name=outreach_scope]').disabled,true);
    choose(doc,'outreach_scope','schools_and_corporate');
    const review=doc.querySelector('[data-action=review-scope]');
    assert.equal(review.disabled,true);
    review.click();
    assert.equal(doc.querySelector('dialog').open,false);
    assert.equal(calls.some(c=>c.body),false);
    dom.window.close();
  }
});

test('a stale-scope conflict stays in the confirmation dialog without a retry',async()=>{
  const {dom,doc,calls}=mount(true,readyAccount(),()=>({ok:false,status:409,json:async()=>({error:'Scope changed. Refresh first.'})}));
  await tick();
  doc.querySelector('[data-tab="8"]').click();
  choose(doc,'outreach_scope','schools_and_corporate');
  doc.querySelector('[data-action=review-scope]').click();
  await submitModal(doc);
  assert.equal(doc.querySelector('dialog').open,true);
  assert.match(doc.querySelector('#form-error').textContent,/Scope changed/);
  assert.equal(calls.filter(c=>c.body).length,1);
  dom.window.close();
});

test('new prospects default to no campaign and preserve explicit segment and campaign pairs',async()=>{
  for(const [segment,campaign] of [['corporate team',''],['Education','schools-2027'],...businessSegments.map(s=>[s,'business-2027'])]){
    const {dom,doc,calls,errors}=mount(true,readyAccount());
    await tick();
    doc.querySelector('[data-action=add-prospect]').click();
    choose(doc,'segment',segment);
    assert.equal(doc.querySelector('[name=outreach_campaign]').value,'');
    choose(doc,'outreach_campaign',campaign);
    await submitModal(doc);
    const request=calls.find(c=>c.url==='/api/daniel/prospect');
    assert.equal(request.body.segment,segment);
    assert.equal(request.body.outreach_campaign,campaign||undefined);
    assert.equal(calls.filter(c=>c.body).length,1);
    assert.deepEqual(errors,[]);
    dom.window.close();
  }
});

test('mismatched campaigns remain in the form for correction',async()=>{
  for(const [segment,campaign] of [['Education','business-2027'],['retail chain','schools-2027']]){
    const {dom,doc,calls}=mount(true,readyAccount());
    await tick();
    doc.querySelector('[data-action=add-prospect]').click();
    choose(doc,'segment',segment);
    choose(doc,'outreach_campaign',campaign);
    await submitModal(doc);
    assert.match(doc.querySelector('#form-error').textContent,new RegExp(campaign));
    assert.equal(calls.some(c=>c.body),false);
    dom.window.close();
  }
});

test('JSON import preserves explicit per-row campaign choices and campaign labels are searchable',async()=>{
  const response=readyAccount();
  response.accounts[0].outreach_campaign='business-2027';
  const {dom,doc,calls,errors}=mount(true,response,()=>({ok:true,json:async()=>({created:3,errors:[]})}));
  await tick();
  doc.querySelector('[data-tab="1"]').click();
  const search=doc.querySelector('#prospect-search');
  for(const [campaign,shown] of [['schools-2027',false],['Business-2027',true]]){
    search.value=campaign;
    search.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
    assert.equal(!!doc.querySelector('[data-action=open]'),shown);
  }
  assert.match(doc.querySelector('#prospect-list').textContent,/business-2027/);
  doc.querySelector('[data-action=import]').click();
  const prospects=[
    {segment:'corporate team',outreach_campaign:'business-2027'},
    {segment:'retail chain',outreach_campaign:'business-2027'},
    {segment:'retail chain'},
  ];
  assert.match(doc.querySelector('dialog').textContent,/outreach_campaign/);
  doc.querySelector('[name=prospects]').value=JSON.stringify(prospects);
  await submitModal(doc);
  assert.deepEqual(calls.filter(c=>c.body),[{url:'/api/daniel/import',body:{prospects}}]);
  assert.deepEqual(errors,[]);
  dom.window.close();
});

test('assignment for an unmarked researched business is intentional and confined to that account',async()=>{
  const {dom,doc,calls,errors}=mount(true,readyAccount());
  await tick();
  doc.querySelector('[data-action=open]').click();
  const assign=doc.querySelector('[data-action=assign-business]');
  assign.click();
  const confirm=doc.querySelector('dialog');
  assert.match(confirm.textContent,/Garden Club/);
  assert.match(confirm.textContent,/business-2027/);
  doc.querySelector('#close-modal').click();
  assert.equal(calls.some(c=>c.body),false);
  assign.click();
  await submitModal(doc);
  assert.deepEqual(calls.filter(c=>c.body),[{url:'/api/daniel/campaign/assign',body:{
    account_id:'account',outreach_campaign:'business-2027',
  }}]);
  assert.deepEqual(errors,[]);
  dom.window.close();
});

test('no campaign reassignment for marked, suppressed, contacted, ambiguous, unsupported or active accounts',async()=>{
  for(const change of [
    d=>d.accounts[0].outreach_campaign='schools-2027',d=>d.accounts[0].segment='Education',
    d=>d.contacts[0].suppressed_at='today',d=>d.contacts[0].replied_at='today',
    d=>d.opportunities[0].stage='contacted',d=>d.settings.paused=false,
    d=>d.approvals=[{opportunity_id:'opp',decision:'pending'}],
    d=>d.approvals=[{opportunity_id:'opp',decision:'rejected'}],
    d=>d.messages=[{contact_id:'contact',status:'draft'}],
    d=>d.contacts.push({...d.contacts[0],id:'other'}),
    d=>d.opportunities.push({...d.opportunities[0],id:'other'}),
    d=>d.runs=[{status:'running',summary:{}}],
    d=>d.runs=[{status:'intro_queued',started_at:new Date().toISOString(),summary:{contactId:'contact'}}],
  ]){
    const response=readyAccount();
    change(response);
    const {dom,doc}=mount(true,response);
    await tick();
    doc.querySelector('[data-action=open]').click();
    assert.equal(doc.querySelector('[data-action=assign-business]'),null);
    dom.window.close();
  }
});

test('a newly queued intro shows the worker’s reason without waiting for a dashboard reload',async()=>{
  const response=readyAccount();
  const {dom,doc,calls,errors}=mount(true,response,url=>({ok:true,json:async()=>url.endsWith('draft/ai')?
    {status:'intro_queued',runId:'review'}:
    {status:'intro_failed',stage:'verification',error:'The inbox needs verification.'}}));
  await tick();
  const originalTimer=dom.window.setTimeout;
  dom.window.setTimeout=(fn,delay,...args)=>originalTimer(fn,delay===4000?1:delay,...args);
  doc.querySelector('[data-action=open]').click();
  doc.querySelector('[data-action=ai-intro]').click();
  await tick();
  await tick();
  assert.equal(doc.querySelector('[role=alert]').textContent,'verification · The inbox needs verification.');
  assert.deepEqual(calls.map(c=>c.url),['/api/daniel/data','/api/daniel/draft/ai','/api/daniel/draft/ai/status?id=review']);
  assert.deepEqual(errors,[]);
  dom.window.close();
});

test('a background intro failure remains visible with its stage after account refresh',async()=>{
  const response=readyAccount();
  const job={id:'review',status:'intro_running',started_at:new Date().toISOString(),summary:{contactId:'contact'}};
  response.runs=[job];
  const {dom,doc,calls,errors}=mount(true,response,async()=>{
    job.status='intro_failed';
    job.summary.stage='qualification';
    job.summary.error='Unverified inbox <check>';
    return {ok:true,json:async()=>({status:job.status,error:job.summary.error,stage:job.summary.stage})};
  });
  await tick();
  const originalTimer=dom.window.setTimeout;
  dom.window.setTimeout=(fn,delay,...args)=>originalTimer(fn,delay===4000?1:delay,...args);
  doc.querySelector('[data-action=open]').click();
  await tick();
  await tick();
  assert.equal(doc.querySelector('[role=alert]').textContent,'qualification · Unverified inbox <check>');
  assert.equal(doc.querySelector('check'),null);
  assert.equal(calls.filter(c=>c.url.endsWith('/data')).length,1);
  doc.querySelector('#refresh').click();
  await tick();
  assert.match(doc.querySelector('[role=alert]').textContent,/qualification/);
  doc.querySelector('[data-tab="8"]').click();
  assert.match(doc.querySelector('#content').textContent,/qualification · Unverified inbox <check>/);
  assert.equal(doc.querySelector('check'),null);
  assert.equal(calls.filter(c=>c.url.includes('draft/ai/status')).length,1);
  assert.equal(calls.some(c=>c.body),false);
  assert.deepEqual(errors,[]);
  dom.window.close();
});

test('an interrupted intro status check stays visible and blocks another draft until refresh',async()=>{
  const response=readyAccount();
  response.runs=[{id:'review',status:'intro_running',started_at:new Date().toISOString(),summary:{contactId:'contact'}}];
  const {dom,doc,calls,errors}=mount(true,response,()=>{throw Error('Disconnected')});
  await tick();
  const originalTimer=dom.window.setTimeout;
  dom.window.setTimeout=(fn,delay,...args)=>originalTimer(fn,delay===4000?1:delay,...args);
  doc.querySelector('[data-action=open]').click();
  await tick();
  assert.match(doc.querySelector('[role=alert]').textContent,/Could not confirm/);
  assert.equal(doc.querySelector('[data-action=ai-intro]'),null);
  doc.querySelector('[data-action=back]').click();
  doc.querySelector('[data-action=open]').click();
  assert.match(doc.querySelector('[role=alert]').textContent,/Refresh the account/);
  assert.equal(calls.filter(c=>c.url.includes('draft/ai/status')).length,1);
  assert.equal(calls.some(c=>c.body),false);
  assert.deepEqual(errors,[]);
  dom.window.close();
});
