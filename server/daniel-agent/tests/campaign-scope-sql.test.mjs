import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateDraft } from '../ai.mjs';
import { statements } from '../migrate.mjs';
import { DRAFT_CONTRACT } from '../recovery-policy.mjs';
import { createTestDatabase } from './test-database.mjs';

const migration = await readFile(new URL('../migrations/011_schools_and_corporate.sql', import.meta.url), 'utf8');
const corporate = ['restaurant franchisee', 'retail chain', 'property management',
  'contractor', 'event organization', 'corporate team'];

// Exercise the two real PostgreSQL entry points in a disposable database.
// Only the AI provider is stubbed. No delivery worker or provider runs.
async function fixture(t) {
  const f = await createTestDatabase({strictContract: DRAFT_CONTRACT});
  t.after(() => f.close());
  const {sql, db} = f;
  const [account] = await sql`INSERT INTO daniel_sales.accounts(name,segment)
      VALUES ('Fixture Events','event organization') RETURNING id`;
  const [contact] = await sql`INSERT INTO daniel_sales.contacts(account_id,email,verified_source_url,research)
      VALUES (${account.id},'team@example.test','https://example.test',
        '{"verified":true,"reviewer":{"response_id":"fixture"},"facts":[{"quote":"Guests enter through the conference hall."},{"quote":"A registration table serves visitors."}]}') RETURNING id,email`;
  const ids = {};
  for (const kind of ['intro', 'followup']) {
    const draft = await generateDraft(sql, contact.id, kind, {OPENAI_API_KEY:'fixture'}, async () =>
      Response.json({choices:[{message:{content:JSON.stringify({
        subject:'Registration banners', body:'Could a vinyl banner direct guests to registration?',
        classification:kind === 'intro' ? 'routine_product' : 'followup',
        requires_approval:false, reason:'Fixture copy', fact_ids:['products'],
      })}}]}));
    const [m] = await sql`INSERT INTO daniel_sales.messages
      (contact_id,kind,direction,status,approved_at,idempotency_key,ai_metadata,subject,body)
      VALUES (${contact.id},${kind},'outbound','queued',now(),${kind},${JSON.stringify(draft.ai_metadata)}::jsonb,
              ${draft.subject},${draft.body}) RETURNING id`;
    ids[kind] = m.id;
  }
  async function check(segment, campaign, kind, allowed) {
    await sql`UPDATE daniel_sales.accounts SET segment=${segment},outreach_campaign=${campaign} WHERE id=${account.id}`;
    for (const gmailTest of [false, true]) {
      await db.exec('BEGIN');
      try {
        const rows = gmailTest
          ? await sql`SELECT * FROM daniel_sales.claim_test_message(${ids[kind]},999,${contact.email})`
          : await sql`SELECT * FROM daniel_sales.claim_message(${ids[kind]},999)`;
        assert.equal(rows.length, allowed ? 1 : 0, JSON.stringify({segment,campaign,kind,gmailTest}));
        const [m] = await sql`SELECT status,attempt_count FROM daniel_sales.messages WHERE id=${ids[kind]}`;
        assert.equal(m.status, allowed ? 'sending' : 'queued');
        assert.equal(m.attempt_count, allowed ? 1 : 0);
        const [q] = await sql`SELECT coalesce(sum(reserved_count),0)::int AS n FROM daniel_sales.daily_limits`;
        assert.equal(q.n, allowed ? 1 : 0);
      } finally {
        await db.exec('ROLLBACK');
      }
    }
  }
  return {...f, check, ids, contact};
}

test('011 claim and test claim enforce each exact campaign pair for intros and follow-ups', async t => {
  const {sql, check} = await fixture(t);
  await sql`UPDATE daniel_sales.settings SET outreach_scope='schools_and_corporate',schools_intro_enabled=true`;
  for (const kind of ['intro', 'followup']) {
    await check(' Education ', 'schools-2027', kind, true);
    for (const segment of corporate) {
      await check(' ' + segment.toUpperCase() + ' ', 'business-2027', kind, true);
      await check(segment, 'schools-2027', kind, false);
      await check(segment, null, kind, false);
    }
    for (const [segment, campaign] of [
      ['Education', 'business-2027'], ['Education', null], ['Education', 'schools-2026'],
      ['corporate team', 'business-2026'], ['corporate team', 'BUSINESS-2027'],
      ['corporate team', 'business-2027 '], ['corporate team lead', 'business-2027'],
      ['restaurant', 'business-2027'], [null, 'business-2027'], [null, null],
    ]) await check(segment, campaign, kind, false);
  }
});

test('011 isolates switches for the combined scope and retains schools_only and all claim rules', async t => {
  const {sql, check, ids} = await fixture(t);
  const school = (ok, kind='intro') => check('Education','schools-2027',kind,ok);
  const business = (ok, kind='intro') => check('contractor','business-2027',kind,ok);
  await sql`UPDATE daniel_sales.settings SET outreach_scope='schools_and_corporate',
      schools_intro_enabled=true,auto_prospect=false,auto_followup=false`;
  await school(true);
  await business(false);
  await school(false, 'followup');
  await business(false, 'followup');
  await sql`UPDATE daniel_sales.settings SET schools_intro_enabled=false,auto_followup=true`;
  await school(false);
  await business(false);
  await school(true, 'followup');
  await business(true, 'followup');
  await sql`UPDATE daniel_sales.settings SET auto_prospect=true`;
  await school(true);
  await business(true);
  await sql`UPDATE daniel_sales.settings SET paused=true`;
  await business(false);
  await sql`UPDATE daniel_sales.settings SET paused=false,cold_outreach_paused=true`;
  await school(false);
  await sql`UPDATE daniel_sales.settings SET cold_outreach_paused=false,outreach_scope='schools_only'`;
  await school(true);
  await business(false);
  await business(false, 'followup');
  await sql`UPDATE daniel_sales.settings SET outreach_scope='all'`;
  await check('Other',null,'intro',true);
  await sql`UPDATE daniel_sales.settings SET schools_intro_enabled=true,auto_prospect=false`;
  await school(false);
  await sql`UPDATE daniel_sales.settings SET auto_prospect=true,outreach_scope='schools_and_corporate'`;
  await sql`UPDATE daniel_sales.messages SET ai_metadata='{}' WHERE id=${ids.intro}`;
  await business(false);
  await school(false);
});

const configure = await readFile(new URL('../configure-schools-and-corporate.sql', import.meta.url), 'utf8');
const apply = (sql, ...scripts) => sql.transaction(scripts.flatMap(statements).map(stmt => sql(stmt)));

test('011 replays without selecting a scope, enrolling a contact, rewriting approvals or replacing the roster policy', async t => {
  const {sql, contact} = await fixture(t);
  await sql`UPDATE daniel_sales.settings SET paused=true,auto_prospect=false,auto_followup=false,
      outreach_scope='schools_only',schools_intro_enabled=true`;
  const [legacy] = await sql`INSERT INTO daniel_sales.messages
      (contact_id,direction,status,kind,idempotency_key)
      VALUES (${contact.id},'outbound','pending_approval','intro','legacy') RETURNING id`;
  await sql`INSERT INTO daniel_sales.approvals(message_id,request_type) VALUES(${legacy.id},'legacy')`;
  const snapshot = () => sql`SELECT
    (SELECT to_jsonb(s) FROM daniel_sales.settings s WHERE id=1) AS settings,
    (SELECT jsonb_agg(a ORDER BY id) FROM daniel_sales.accounts a) AS accounts,
    (SELECT jsonb_agg(m ORDER BY id) FROM daniel_sales.messages m) AS messages,
    (SELECT jsonb_agg(p ORDER BY id) FROM daniel_sales.approvals p) AS approvals,
    pg_get_functiondef('daniel_sales.wave1_policy(uuid)'::regprocedure) AS policy`;
  const before = await snapshot();
  await apply(sql, migration);
  await apply(sql, migration);
  assert.deepEqual(await snapshot(), before);
  await assert.rejects(async () => {
    await sql`UPDATE daniel_sales.settings SET outreach_scope='other'`;
  }, {code:'23514'});
  const [eligibility] = await sql`SELECT
    daniel_sales.campaign_eligible('all',null,null) AS unrestricted,
    daniel_sales.campaign_eligible(null,'schools-2027','Education') AS missing,
    daniel_sales.campaign_eligible('other','business-2027','contractor') AS unknown`;
  assert.deepEqual(eligibility, {unrestricted:true,missing:false,unknown:false});
});

test('011 and guarded scope selection roll back together on a stale state, and change only the paused scope once', async t => {
  const {sql} = await fixture(t);
  // Model the additional production controls absent from fresh databases.
  await sql`ALTER TABLE daniel_sales.settings ADD COLUMN wave2_active boolean NOT NULL DEFAULT false,
      ADD COLUMN wave2_armed_at timestamptz`;
  await sql`CREATE TABLE daniel_sales.holiday_2026_control(id integer PRIMARY KEY,armed boolean,active_owner text)`;
  await sql`INSERT INTO daniel_sales.holiday_2026_control VALUES (1,false,NULL)`;
  await sql`UPDATE daniel_sales.settings SET outreach_scope='schools_only',schools_intro_enabled=true,
      auto_prospect=false,auto_followup=false,paused=true`;
  const settings = async () => (await sql`SELECT * FROM daniel_sales.settings WHERE id=1`)[0];
  const audit = () => sql`SELECT * FROM daniel_sales.audit_events WHERE event_type='outreach_scope_changed_while_paused'`;
  // Recreate the old CHECK to prove rollback of the schema change itself.
  await sql`ALTER TABLE daniel_sales.settings DROP CONSTRAINT settings_outreach_scope_check,
      ADD CONSTRAINT settings_outreach_scope_check CHECK (outreach_scope IN ('all','schools_only'))`;
  await sql`UPDATE daniel_sales.holiday_2026_control SET armed=true`;
  await assert.rejects(apply(sql, migration, configure), /inactive holiday control/);
  await assert.rejects(async () => {
    await sql`UPDATE daniel_sales.settings SET outreach_scope='schools_and_corporate'`;
  }, {code:'23514'});
  await sql`UPDATE daniel_sales.holiday_2026_control SET armed=false`;
  await sql`INSERT INTO daniel_sales.worker_locks VALUES ('worker','fixture',now()+interval '1 hour')`;
  await assert.rejects(apply(sql, migration, configure), /worker or dispatch claim/);
  await sql`DELETE FROM daniel_sales.worker_locks WHERE owner='fixture'`;
  for (const [unsafe, restore] of [
    ['paused=false','paused=true'],['auto_prospect=true','auto_prospect=false'],
    ['auto_followup=true','auto_followup=false'],['auto_reply=true','auto_reply=false'],
    ['wave1_armed_at=now()','wave1_armed_at=NULL'],['wave2_active=true','wave2_active=false'],
    ["outreach_scope='all'","outreach_scope='schools_only'"],
  ]) {
    await sql('UPDATE daniel_sales.settings SET '+unsafe);
    const before = await settings();
    await assert.rejects(apply(sql, migration, configure), /differ from the reviewed state/);
    assert.deepEqual(await settings(), before);
    await sql('UPDATE daniel_sales.settings SET '+restore);
  }
  assert.equal((await audit()).length,0);
  const before = await settings();
  await apply(sql, migration, configure);
  const after = await settings();
  assert.deepEqual(after,{...before,outreach_scope:'schools_and_corporate',updated_at:after.updated_at});
  await apply(sql, configure);
  assert.deepEqual(await settings(),after);
  assert.equal((await audit()).length,1);
});
