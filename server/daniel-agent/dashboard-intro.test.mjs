import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestDatabase } from './tests/test-database.mjs';
import { createProspect } from './store.mjs';
import { checkIntroContact, draftDashboardIntro, verifyIntroContact } from './dashboard-intro.mjs';
import { introductionEvidenceEligible } from './automation.mjs';
import { DRAFT_CONTRACT } from './recovery-policy.mjs';
import { generateDraft } from './ai.mjs';
import { handler } from './api.mjs';
import { runIntroJob } from './intro-jobs.mjs';
import { hash } from './auth.mjs';
import { testCheckout } from './gmail-test.mjs';
import { discover } from './discovery.mjs';

const env = { OPENAI_API_KEY: 'offline-test-only' };
const website = 'https://garden.example.test';
const source = website + '/visit';
const email = 'info@garden.example.test';
const facts = ['Our weekend garden tours run every Saturday.', 'Tour visitors enter through the east gate.']
  .map(quote => ({ url: source, quote }));
const company = {
  website, company: 'East Gardens', email, contact_url: source, segment: 'event venue',
  recurring_buyer: true, opportunity: 'Vinyl check-in banners for weekend garden tours', facts,
};

async function setup(t, inbox = email) {
  const { sql, close } = await createTestDatabase({ strictContract: DRAFT_CONTRACT });
  t.after(close);
  const p = await createProspect(sql, {
    name: company.company, website, segment: company.segment, source_url: source, email: inbox,
    contact_name: 'East Gardens team', notes: 'These notes do not count as evidence.',
  }, 'test');
  const calls = [];
  const opts = {
    readPage: async url => ({ url, text: email + ' ' + facts.map(f => f.quote).join(' ') }),
    research: async (_env, _prompt, input, options) => {
      if (options?.search) {
        calls.push('search');
        return { value: company, responseId: 'search-id' };
      }
      if (input.draft) {
        calls.push('content');
        assert.equal(input.draft.subject, 'East gate check-in');
        assert.equal(input.draft.body, input.draft.body.trim());
        return { value: { approved: true }, responseId: 'content-id' };
      }
      if (input.candidate) {
        calls.push('qualification');
        return { value: { approved: true, reason: 'Confirmed' }, responseId: 'qualification-id' };
      }
      calls.push('extract');
      return { value: company, responseId: 'extract-id' };
    },
    draft: (query, id, kind, config) => generateDraft(query, id, kind, config, async () => {
      calls.push('generate');
      const completion = {
        subject: '  East gate check-in  ',
        body: '  Could a vinyl banner mark east gate check-in for your weekend garden tours?  ',
        classification: 'routine_product', requires_approval: false, reason: 'Verified tours', fact_ids: ['products'],
      };
      return Response.json({ model: 'fixture', choices: [{ message: { content: JSON.stringify(completion) } }] });
    }),
  };
  const run = (custom = {}) => draftDashboardIntro(sql, env, p.contact_id, 'test', { ...opts, ...custom });
  return { sql, ...p, opts, calls, run };
}

test('manual prospect gets independent exact-contact research, strict generation and a reviewed draft only', async t => {
  const { sql, contact_id, run, calls } = await setup(t);
  assert.equal((await checkIntroContact(sql, contact_id)).needsResearch, true);
  const message = await run({ runId: 'first-job' });
  assert.deepEqual(calls, ['search', 'extract', 'qualification', 'generate', 'content']);
  assert.equal(message.status, 'draft');
  assert.equal(message.subject, 'East gate check-in');
  assert.equal(message.ai_metadata.generation_contract, DRAFT_CONTRACT);
  const contact = await checkIntroContact(sql, contact_id);
  assert.equal(contact.needsResearch, false);
  assert.equal(contact.email, email);
  assert.equal(contact.research.reviewer.response_id, 'qualification-id');
  assert.equal(introductionEvidenceEligible(message, contact.research), true);
  assert.deepEqual(await sql`SELECT stage FROM daniel_sales.opportunities`, [{ stage: 'researched' }]);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.approvals`, []);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.tasks`, []);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.runs`, []);
  calls.length = 0;
  await run();
  assert.deepEqual(calls, ['generate', 'content']);
  await sql`UPDATE daniel_sales.contacts SET research=research || '{"verified_at":"2020-01-01T00:00:00Z"}'::jsonb`;
  calls.length = 0;
  await run();
  assert.deepEqual(calls, ['search', 'extract', 'qualification', 'generate', 'content']);
});

test('unqualified personal inbox receives an actionable error before any provider or draft write', async t => {
  const { sql, run, calls } = await setup(t, 'personal-fixture@gmail.com');
  await assert.rejects(run(), { status: 422, message: /controlled Gmail test.*deploy preview/ });
  assert.deepEqual(calls, []);
  assert.deepEqual(await sql`SELECT research FROM daniel_sales.contacts`, [{ research: {} }]);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.messages`, []);
});

test('identity substitution, unverified quotes and rejected qualification cannot write research', async t => {
  const { sql, run, opts } = await setup(t);
  for (const replacement of [{ email: 'hello@garden.example.test' }, { website: 'https://substitute.example.test' }]) {
    await assert.rejects(run({ research: async () => ({ responseId: 'id', value: { ...company, ...replacement } }) }), { status: 422 });
  }
  await assert.rejects(run({ readPage: async url => ({ url, text: email }) }), { status: 422 });
  await assert.rejects(run({ research: (...args) =>
    args[2].candidate ? { value: { approved: false }, responseId: 'rejection' } : opts.research(...args) }), { status: 422 });
  assert.deepEqual(await sql`SELECT email, research FROM daniel_sales.contacts`, [{ email, research: {} }]);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.messages`, []);
});

test('provider diagnostics stay private and independent rejection can never produce a draft', async t => {
  const { sql, run, opts } = await setup(t);
  await assert.rejects(run({ research: () => { throw Error('private fixture details'); } }),
    e => e.status === 502 && !e.message.includes('private'));
  await assert.rejects(run({ research: (...args) =>
    args[2].draft ? { value: { approved: false }, responseId: 'rejection' } : opts.research(...args) }),
    { status: 422, message: /did not pass independent content review/ });
  await assert.rejects(run({ draft: () => { throw Error('private fixture details'); } }),
    e => e.status === 502 && !e.message.includes('private'));
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.messages`, []);
});

test('research and draft generation stop on concurrent changes or pending approval', async t => {
  const { sql, run, opts, opportunity_id } = await setup(t);
  await assert.rejects(run({ research: async (...args) => {
    if (args[2].candidate) await sql`UPDATE daniel_sales.accounts SET notes='changed'`;
    return opts.research(...args);
  } }), { status: 409 });
  assert.deepEqual(await sql`SELECT research FROM daniel_sales.contacts`, [{ research: {} }]);
  await assert.rejects(run({ research: async (...args) => {
    if (args[2].draft) await sql`INSERT INTO daniel_sales.approvals (opportunity_id,request_type) VALUES (${opportunity_id},'test')`;
    return opts.research(...args);
  } }), { status: 409 });
  await assert.rejects(run(), { status: 409, message: /pending approval/ });
  assert.deepEqual(await sql`SELECT decision FROM daniel_sales.approvals`, [{ decision: 'pending' }]);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.messages`, []);
});

test('another contact on the same account can stop research before and during review', async t => {
  const { sql, run, opts, id: account_id } = await setup(t);
  await assert.rejects(run({ research: async (...args) => {
    if (args[2].candidate) await sql`INSERT INTO daniel_sales.contacts(account_id,email,verified_source_url,replied_at)
      VALUES (${account_id},'hello@garden.example.test',${source},now())`;
    return opts.research(...args);
  } }), { status: 409 });
  await assert.rejects(run(), { status: 409, message: /already replied/ });
  assert.deepEqual(await sql`SELECT research FROM daniel_sales.contacts WHERE email=${email}`, [{ research: {} }]);
  assert.deepEqual(await sql`SELECT * FROM daniel_sales.messages`, []);
});


async function dashboard(t, inbox) {
  const fixture = await setup(t, inbox);
  const { sql, contact_id } = fixture;
  const server = {...env, DANIEL_ALLOWED_HOST:'private.test', DANIEL_CRON_SECRET:'test-only', CONTEXT:'production'};
  await sql`INSERT INTO daniel_sales.sessions(token_hash,actor,expires_at) VALUES(${hash('user')},'test',now()+interval '1 hour')`;
  const jobs = [];
  const post = (fields={},fetcher) => handler(new Request('https://private.test/api/daniel/draft/ai',{
    method:'POST', headers:{origin:'https://private.test',cookie:'daniel_session=user'},
    body:JSON.stringify({kind:'intro',contact_id,...fields}),
  }), {}, {sql,env:server,jobFetch:fetcher || (async (url,req)=>{
    assert.equal(url,'https://private.test/api/internal/daniel-agent/job');
    assert.equal(req.headers.authorization,'Bearer test-only');
    jobs.push(JSON.parse(req.body));
    return new Response(null,{status:202});
  })});
  const status = id => handler(new Request('https://private.test/api/daniel/draft/ai/status?id='+id,{
    headers:{cookie:'daniel_session=user'},
  }), {}, {sql,env:server});
  return {...fixture,server,jobs,post,status};
}

test('authenticated unverified Gmail intro returns specific 422 and never queues, including with forged input', async t => {
  const {post,jobs,sql} = await dashboard(t,'sampletest@gmail.com');
  const result = await post({research:{verified:true},gmailTest:true,kind:'intro'});
  assert.equal(result.status,422);
  assert.match((await result.json()).error,/controlled Gmail test/);
  assert.equal(jobs.length,0);
  assert.deepEqual(await sql`SELECT metadata_json->>'stage' AS stage FROM daniel_sales.audit_events
    WHERE event_type='dashboard_intro_failed'`,[{stage:'inbox_role'}]);
  assert.deepEqual(await sql`SELECT id FROM daniel_sales.runs`,[]);
  assert.equal((await post({kind:'reply'})).status,409);
});

test('dashboard jobs use server inputs, run once and only save reviewed drafts, even while paused', async t => {
  const {post,sql,server,opts,jobs,status,calls,contact_id} = await dashboard(t);
  await sql`UPDATE daniel_sales.settings SET paused=true,auto_prospect=false,auto_followup=false`;
  const result = await post({actor:'fake',discover:true,sendReport:true,gmailTest:true,runId:'ignore'});
  assert.equal(result.status,202);
  const {runId} = await result.json();
  assert.deepEqual(jobs,[{runId,action:'dashboard-intro'}]);
  assert.equal((await post({contact_id:contact_id.toUpperCase()})).status,409);
  assert.equal((await (await status(runId)).json()).status,'intro_queued');
  await runIntroJob(sql,server,runId,opts);
  await runIntroJob(sql,server,runId,opts);
  assert.deepEqual(calls,['search','extract','qualification','generate','content']);
  const [message] = await sql`SELECT id,status FROM daniel_sales.messages`;
  assert.equal(message.status,'draft');
  const saved = await (await status(runId)).json();
  assert.equal(saved.status,'intro_saved');
  assert.equal(saved.message_id,message.id);
  assert.deepEqual(await sql`SELECT id FROM daniel_sales.approvals`,[]);
  assert.deepEqual(await sql`SELECT name FROM daniel_sales.worker_locks`,[]);
  assert.deepEqual(await sql`SELECT paused,auto_prospect,auto_reply,auto_followup FROM daniel_sales.settings`,
    [{paused:true,auto_prospect:false,auto_reply:false,auto_followup:false}]);
});

test('draft status and audit identify a failed quote without exposing source text', async t => {
  const { post, sql, server, opts, status } = await dashboard(t);
  const { runId } = await (await post()).json();
  const research = async (...args) => {
    const result = await opts.research(...args);
    if (args[2].pages && !args[2].candidate)
      result.value = { ...company, facts: [facts[0], {quote:'Unsupported private model text.'}] };
    return result;
  };
  await runIntroJob(sql, server, runId, { ...opts, research });
  const failed = await (await status(runId)).json();
  assert.equal(failed.status, 'intro_failed');
  assert.equal(failed.stage, 'evidence_extraction');
  assert.match(failed.error, /\[quote_not_found\] Fact 2\b/);
  assert.doesNotMatch(failed.error, /private model text/);
  const [audit] = await sql`SELECT metadata_json FROM daniel_sales.audit_events
    WHERE event_type='dashboard_intro_failed' AND entity_id=${runId}`;
  assert.equal(audit.metadata_json.error, failed.error);
  assert.deepEqual(await sql`SELECT id FROM daniel_sales.messages`, []);
});

test('a queue error releases the lock, and a reviewer outage exposes no provider data', async t => {
  const {post,sql,server,opts,status} = await dashboard(t);
  assert.equal((await post({},async()=>new Response(null,{status:502}))).status,503);
  const {runId} = await (await post()).json();
  await runIntroJob(sql,server,runId,{...opts,research:async()=>{throw Error('private request details')}});
  const failed = await (await status(runId)).json();
  assert.equal(failed.status,'intro_failed');
  assert.equal(failed.stage,'evidence_extraction');
  const audit = await sql`SELECT metadata_json FROM daniel_sales.audit_events
    WHERE event_type='dashboard_intro_failed' ORDER BY id`;
  assert.deepEqual(audit.map(x=>x.metadata_json.stage),['queue','evidence_extraction']);
  assert.doesNotMatch(JSON.stringify(audit),/private request details/);
  assert.match(failed.error,/research or review service/);
  assert.doesNotMatch(failed.error,/private/);
  assert.deepEqual(await sql`SELECT id FROM daniel_sales.messages`,[]);
  assert.deepEqual(await sql`SELECT name FROM daniel_sales.worker_locks`,[]);
});

test('controlled acceptance cannot issue promotions through the live database or a production host', () => {
  const cfg = {CONTEXT:'deploy-preview',DANIEL_GMAIL_TEST_RECIPIENTS:'test@example.test',
    DANIEL_GMAIL_TEST_UNTIL:new Date(Date.now()+3600000).toISOString(),
    DANIEL_DATABASE_URL:'postgres://daniel_preview_app:fixture@preview.test/daniel_preview',
    DATABASE_URL:'postgres://store:fixture@store.test/live'};
  assert.equal(typeof testCheckout(cfg),'function');
  assert.throws(()=>testCheckout({...cfg,CONTEXT:'production'}),/disabled/);
  assert.throws(()=>testCheckout({...cfg,DANIEL_DATABASE_URL:cfg.DATABASE_URL}),/isolated preview/);
  assert.throws(()=>testCheckout({...cfg,DANIEL_GMAIL_TEST_UNTIL:'2000-01-01'}),/expired/);
});

test('preview resumes one researched but undrafted QA inbox, with no second prospect or approval on replay', async t => {
  const {sql, contact_id} = await setup(t,'acceptance@example.test');
  const config={...env,CONTEXT:'deploy-preview',DANIEL_GMAIL_TEST_RECIPIENTS:'acceptance@example.test',
    DANIEL_GMAIL_TEST_UNTIL:new Date(Date.now()+3600000).toISOString()};
  const proof={...company,verified:true,qa:true,reviewer:{response_id:'qualified'},research_response_id:'search',
    verified_at:new Date().toISOString(),facts:[{url:source,quote:'We operate 243 restaurants in multiple states.'},...facts]};
  await sql`UPDATE daniel_sales.contacts SET research=${JSON.stringify(proof)}::jsonb WHERE id=${contact_id}`;
  await sql`UPDATE daniel_sales.opportunities SET stage='qualified'`;
  const [settings]=await sql`SELECT * FROM daniel_sales.settings`;
  let reviewCount=0, draftCount=0;
  const options={gmailTest:true,promoSql:sql,runId:'first',
    draft:(query,id,kind,config)=>generateDraft(query,id,kind,config,async(_url,req)=>{
      draftCount++;
      const input=JSON.parse(JSON.parse(req.body).messages.at(-1).content);
      assert.equal(input.intro_anchor_quote.quote,facts[0].quote);
      const valid={subject:'East garden check-in',body:'A vinyl banner could mark check-in at your weekend garden tours. Would an east gate layout help?',reason:'Based on the verified tour schedule.',classification:'routine_product',requires_approval:false,fact_ids:['products']};
      return Response.json({model:'fixture',choices:[{message:{content:JSON.stringify(valid)}}]});
    }),
    research:async (_env,_prompt,input)=>{
      assert.match(input.draft.subject,/^\[Daniel QA /);
      reviewCount++;
      return {responseId:'review-id',value:{approved:true,reason:'Grounded'}};
    }};
  const result=await discover(sql,config,settings,options);
  assert.equal(result.contactId,contact_id);
  assert.equal(result.approvalStatus,'approved');
  await assert.rejects(discover(sql,config,settings,{...options,runId:'second'}),/cannot be resumed/);
  assert.equal(reviewCount,1);
  assert.equal(draftCount,1);
  assert.deepEqual(await sql`SELECT id FROM daniel_sales.contacts`,[{id:contact_id}]);
  assert.deepEqual(await sql`SELECT status FROM daniel_sales.messages`,[{status:'queued'}]);
  assert.deepEqual(await sql`SELECT decision FROM daniel_sales.approvals`,[{decision:'approved'}]);
});

test('read-only preflight follows the official FAQ even when search misses the exact business inbox', async t => {
  const { sql, contact_id, opts } = await setup(t);
  const faq = website + '/faq';
  await sql`UPDATE daniel_sales.contacts SET verified_source_url=${website}`;
  const readPage = async url => ({
    url, text: url === faq ? email.toUpperCase() : facts.map(f=>f.quote).join(' '),
    links: [faq,source],
  });
  for (const search of [
    () => { throw Error('private provider error'); },
    () => ({responseId:'miss',value:{none:true}}),
    () => ({responseId:'substitute',value:{...company,email:'marketing@garden.example.test'}}),
  ]) {
    const research = (...args) => args[3]?.search ? search() : opts.research(...args);
    const result = await verifyIntroContact(sql,env,contact_id,{research,readPage});
    assert.equal(result.source,faq);
    assert.equal(result.evidence.email,email);
    assert.equal(result.evidence.reviewer.response_id,'qualification-id');
    assert.equal(result.evidence.research_response_id,undefined);
  }
  assert.deepEqual(await sql`SELECT verified_source_url,research FROM daniel_sales.contacts`,
    [{verified_source_url:website,research:{}}]);
  assert.deepEqual(await sql`SELECT id FROM daniel_sales.messages`,[]);
  assert.deepEqual(await sql`SELECT id FROM daniel_sales.approvals`,[]);
});

test('corporate scheduling inboxes require independent proof of appropriate business use', async t => {
  const inbox = 'schedule@garden.example.test';
  const { sql, contact_id, opts, run } = await setup(t,inbox);
  await sql`UPDATE daniel_sales.accounts SET segment='corporate team',outreach_campaign='business-2027'`;
  const readPage = async url => ({url,text:'Business and office inquiries: ' + inbox + ' ' + facts.map(f=>f.quote).join(' ')});
  const research = purpose => async (...args) => {
    if (args[2].draft) return opts.research(...args);
    if (args[2].candidate) {
      assert.match(args[1],/appointment-only/);
      return {value:{approved:true,business_inquiries:purpose},responseId:'inbox-review'};
    }
    return {value:{...company,email:inbox.toUpperCase()},responseId:'fixture-id'};
  };
  for (const value of [undefined,false,'true']) {
    await assert.rejects(verifyIntroContact(sql,env,contact_id,{research:research(value),readPage}),
      {status:422,stage:'inbox_purpose',message:/booking-only or patient-only/});
  }
  assert.deepEqual(await sql`SELECT email,research FROM daniel_sales.contacts`,[{email:inbox,research:{}}]);
  const result = await run({research:research(true),readPage});
  assert.equal(result.status,'draft');
  assert.equal(result.ai_metadata.generation_contract,DRAFT_CONTRACT);
  assert.equal((await checkIntroContact(sql,contact_id)).needsResearch,false);
  assert.deepEqual(await sql`SELECT id FROM daniel_sales.approvals`,[]);
});
