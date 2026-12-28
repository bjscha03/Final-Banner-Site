import test from 'node:test';
import assert from 'node:assert/strict';
import { handler } from '../api.mjs';
import { DRAFT_CONTRACT } from '../recovery-policy.mjs';
import { createTestDatabase } from './test-database.mjs';

const origin = 'https://campaign.example.test';
const env = {DANIEL_ALLOWED_HOST:new URL(origin).host, DANIEL_ADMIN_PASSWORD:'fixture-only'};
const scope = {expected_outreach_scope:'schools_only', outreach_scope:'schools_and_corporate'};
const reverse = {expected_outreach_scope:scope.outreach_scope, outreach_scope:scope.expected_outreach_scope};
const assignment = p => ({account_id:p.id, outreach_campaign:'business-2027'});
function prospect(tag, segment='corporate team', outreach_campaign=null) {
  return {
    name:'Fixture ' + tag, contact_name:'Fixture team', email:tag+'@example.test',
    website:'https://example.test', source_url:'https://example.test/contact',
    segment, outreach_campaign,
  };
}

// Use the actual authenticated API and PostgreSQL constraints in memory.
// No endpoint here authorizes a worker, mailbox operation or delivery.
async function fixture(t) {
  const f = await createTestDatabase({strictContract:DRAFT_CONTRACT,pacing:true});
  t.after(() => f.close());
  const {sql} = f;
  await sql`UPDATE daniel_sales.settings SET paused=true,auto_prospect=false,auto_followup=false,
    outreach_scope='schools_only',schools_intro_enabled=true WHERE id=1`;
  let session = '';
  async function request(path, input, {cookie=session, from=origin}={}) {
    const req = new Request(origin+'/api/daniel/'+path, {
      method:input === undefined ? 'GET' : 'POST',
      headers:{origin:from, cookie, 'content-type':'application/json'},
      body:JSON.stringify(input),
    });
    return handler(req, {}, {sql,env});
  }
  const login = await request('login',{password:env.DANIEL_ADMIN_PASSWORD});
  assert.equal(login.status,200);
  session = login.headers.get('set-cookie').split(';')[0];
  async function api(path, input, expected=200, options) {
    const response = await request(path,input,options);
    const result = await response.json();
    assert.equal(response.status,expected,path+' '+(result.error||''));
    return result;
  }
  const audit = () => sql`SELECT event_type,entity_type,entity_id,actor,metadata_json
    FROM daniel_sales.audit_events WHERE event_type IN
      ('outreach_scope_changed_while_paused','business_campaign_assigned') ORDER BY id`;
  const state = async () => (await sql`SELECT
    (SELECT to_jsonb(s) FROM daniel_sales.settings s WHERE id=1) AS settings,
    (SELECT jsonb_agg(a ORDER BY id) FROM daniel_sales.accounts a) AS accounts,
    (SELECT jsonb_agg(c ORDER BY id) FROM daniel_sales.contacts c) AS contacts,
    (SELECT jsonb_agg(m ORDER BY id) FROM daniel_sales.messages m) AS messages,
    (SELECT jsonb_agg(p ORDER BY id) FROM daniel_sales.approvals p) AS approvals,
    (SELECT count(*)::int FROM daniel_sales.runs) AS jobs`)[0];
  return {...f,api,audit,state};
}

test('scope and assignment require a session, same origin, and standalone reviewed payloads', async t => {
  const {api,audit,state} = await fixture(t);
  const p = await api('prospect',prospect('one'));
  const before = await state();
  for (const [path,input] of [['settings',scope],['campaign/assign',assignment(p)]]) {
    await api(path,input,401,{cookie:''});
    await api(path,input,403,{from:'https://outside.example.test'});
    for (const field of [{paused:false},{auto_prospect:true},{auto_followup:true},
      {auto_reply:true},{required_draft_contract:null},{cold_outreach_paused:true}]) {
      await api(path,{...input,...field},400);
    }
  }
  for (const input of [
    {outreach_scope:scope.outreach_scope},{expected_outreach_scope:'schools_only'},
    {...scope,outreach_scope:'all'},{...scope,expected_outreach_scope:'all'},
    {...scope,outreach_scope:'schools_only'},{...scope,outreach_scope:null},
    {...scope,outreach_scope:'unreviewed'},
  ]) await api('settings',input,400);
  await api('campaign/assign',{account_id:p.id},400);
  await api('campaign/assign',{...assignment(p),outreach_campaign:'schools-2027'},400);
  await api('campaign/assign',{...assignment(p),account_id:'invalid'},400);
  assert.deepEqual(await state(),before);
  assert.deepEqual(await audit(),[]);
});

test('changing scope in either direction preserves school records, pending approvals, draft contract and every execution switch', async t => {
  const {api,sql,state,audit} = await fixture(t);
  const school = await api('prospect',prospect('school','Education','schools-2027'));
  const [legacy] = await sql`INSERT INTO daniel_sales.messages
    (contact_id,opportunity_id,direction,kind,status,idempotency_key) VALUES
    (${school.contact_id},${school.opportunity_id},'outbound','intro','pending_approval','fixture-legacy') RETURNING id`;
  await sql`INSERT INTO daniel_sales.approvals(opportunity_id,message_id,request_type)
    VALUES (${school.opportunity_id},${legacy.id},'outbound_message')`;
  const original = await state();
  for (const change of [scope,reverse]) {
    const saved = await api('settings',change);
    assert.equal(saved.ok,true);
    const {controls,counts} = await api('controls');
    assert.deepEqual(saved.controls,controls);
    assert.equal(controls.outreachScope,change.outreach_scope);
    assert.equal(controls.requiredDraftContract,DRAFT_CONTRACT);
    assert.equal(counts.pending_approvals,1);
    assert.equal((await api('approval/request',{id:legacy.id})).status,'legacy_hold');
    await api('settings',change,409); // stale review, even when both scopes are valid
    const after = await state();
    assert.deepEqual(after,{...original,settings:{...original.settings,
      outreach_scope:change.outreach_scope,updated_at:after.settings.updated_at}});
  }
  assert.deepEqual(await audit(),[scope,reverse].map(change=>({
    actor:'Brandon',entity_type:'settings',entity_id:'1',event_type:'outreach_scope_changed_while_paused',
    metadata_json:{from:change.expected_outreach_scope,to:change.outreach_scope},
  })));
});

test('scope and enrollment reject newly active controls, armed waves, active workers and queued jobs', async t => {
  const {api,sql,db,state,audit} = await fixture(t);
  const p = await api('prospect',prospect('waiting'));
  await sql`ALTER TABLE daniel_sales.settings ADD COLUMN wave2_active boolean DEFAULT false, ADD COLUMN wave2_armed_at timestamptz`;
  for (const change of [
    ...['paused=false','auto_prospect=true','auto_followup=true','auto_reply=true','wave1_active=true',
      'wave1_armed_at=now()','wave2_active=true','wave2_armed_at=now()'].map(x=>'UPDATE daniel_sales.settings SET '+x),
    "INSERT INTO daniel_sales.worker_locks VALUES ('worker','fixture',now()+interval '1 hour')",
    "INSERT INTO daniel_sales.runs(status) VALUES ('running')",
    "INSERT INTO daniel_sales.runs(status) VALUES ('queued')",
  ]) {
    await db.exec('BEGIN');
    try {
      await sql(change);
      const before = await state();
      await api('settings',scope,409);
      await api('campaign/assign',assignment(p),409);
      assert.deepEqual(await state(),before,change);
      assert.deepEqual(await audit(),[]);
    } finally {
      await db.exec('ROLLBACK');
    }
  }
});

test('a failed audit insert rolls back the scope and both account and contact changes', async t => {
  const {sql,api,state,audit} = await fixture(t);
  const p = await api('prospect',prospect('audit'));
  await sql`ALTER TABLE daniel_sales.audit_events ADD CHECK
    (event_type NOT IN ('business_campaign_assigned','outreach_scope_changed_while_paused'))`;
  const before = await state();
  await api('settings',scope,500);
  await api('campaign/assign',assignment(p),500);
  assert.deepEqual(await state(),before);
  assert.deepEqual(await audit(),[]);
});

test('explicit assignment revalidates just one eligible unmarked account without moving schools, suppressed or previously reviewed accounts', async t => {
  const {sql,api,state,audit} = await fixture(t);
  const business = await api('prospect',prospect('one',' Retail Chain '));
  const school = await api('prospect',prospect('two','Education','schools-2027'));
  const other = await api('prospect',prospect('three','Restaurant'));
  const marked = await api('prospect',prospect('four','contractor','business-2027'));
  const reviewed = await api('prospect',prospect('five'));
  const suppressed = await api('prospect',prospect('six'));
  await sql`INSERT INTO daniel_sales.approvals(opportunity_id,request_type)
    VALUES (${reviewed.opportunity_id},'outbound_message')`;
  await sql`INSERT INTO daniel_sales.suppressions(email,reason,actor) VALUES ('six@example.test','fixture','test')`;
  await sql`UPDATE daniel_sales.contacts SET research='{"preserved":"source"}' WHERE id=${business.contact_id}`;
  const before = await state();
  for (const p of [school,other,marked,reviewed,suppressed]) await api('campaign/assign',assignment(p),409);
  assert.deepEqual(await state(),before);
  assert.deepEqual(await api('campaign/assign',assignment(business)),{ok:true,account:{id:business.id,outreach_campaign:'business-2027'}});
  await api('campaign/assign',assignment(business),409);
  const expected = structuredClone(before);
  expected.accounts.find(a=>a.id===business.id).outreach_campaign='business-2027';
  expected.contacts.find(c=>c.id===business.contact_id).research.requires_revalidation=true;
  assert.deepEqual(await state(),expected);
  assert.deepEqual(await audit(),[{actor:'Brandon',entity_type:'account',entity_id:business.id,
    event_type:'business_campaign_assigned',metadata_json:{campaign:'business-2027'}}]);
});

test('add and import accept business-2027 only on the six approved segments and keep unmarked records unassigned', async t => {
  const {api,state} = await fixture(t);
  await api('settings',scope);
  await api('prospect',prospect('restaurant','Restaurant Franchisee','business-2027'));
  await api('prospect',prospect('unmarked'));
  await api('prospect',prospect('bad','Education','business-2027'),400);
  const batch = ['retail chain','property management','contractor','event organization','corporate team']
    .map((segment,i)=>prospect('fixture'+i,segment,'business-2027'));
  batch.push(prospect('school','Education','schools-2027'),prospect('wrong-school','contractor','schools-2027'),
    prospect('wrong-business','Education','business-2027'),prospect('similar','retail','business-2027'));
  const result = await api('import',{prospects:batch});
  assert.equal(result.created,6);
  assert.deepEqual(result.errors.map(e=>e.row),[7,8,9]);
  const {accounts,contacts,approvals,messages,jobs} = await state();
  assert.equal(accounts.length,8);
  assert.equal(accounts.filter(a=>a.outreach_campaign==='business-2027').length,6);
  assert.equal(accounts.filter(a=>a.outreach_campaign==='schools-2027').length,1);
  for (const a of accounts) {
    const c = contacts.find(c=>c.account_id===a.id);
    assert.deepEqual(c.research,a.outreach_campaign ? {requires_revalidation:true} : {});
  }
  assert.equal(approvals,null);
  assert.equal(messages,null);
  assert.equal(jobs,0);
});
