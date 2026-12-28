import test from 'node:test';
import assert from 'node:assert/strict';
import { businessInbox, inboxPublished } from './inbox-verification.mjs';
import { extractPage } from './discovery.mjs';
import { readIntroSources } from './dashboard-intro.mjs';
import { BUSINESS_CAMPAIGN } from './schools-policy.mjs';

const website = 'https://www.venue.example.test/';
const row = {
  email: 'schedule@venue.example.test', website, verified_source_url: website,
  segment: 'corporate team', outreach_campaign: BUSINESS_CAMPAIGN,
};

test('schedule is an exact same-domain corporate role and no new school role', async () => {
  assert.equal(businessInbox(row.email, website), null);
  assert.equal(businessInbox(' SCHEDULE@Venue.example.test ', website, {allowSchedule:true}), row.email);
  for (const address of ['schedule2@venue.example.test', 'schedule@unrelated.test', 'schedule@gmail.com',
    'patient@venue.example.test','schedule+office@venue.example.test','careers@venue.example.test'])
    assert.equal(businessInbox(address, website, {allowSchedule:true}), null);
  for (const overrides of [{outreach_campaign:null}, {segment:'Education'}, {outreach_campaign:'schools-2027'}]) {
    await assert.rejects(readIntroSources({...row,...overrides}, () => assert.fail('no page should be fetched')),
      {status:422,stage:'inbox_role'});
  }
});

test('exact publication survives encoded mailto links, entities and case, without hidden or partial matches', () => {
  for (const html of [
    '<a href="mailto:SCHEDULE%40VENUE.EXAMPLE.TEST?subject=Hello">Contact our team</a>',
    '<a href="mailto:schedule&#64;venue.example.test">Contact our team</a>',
    '<p>Our office email is Schedule&commat;Venue.Example.Test.</p>',
  ]) assert.equal(inboxPublished(extractPage({url:website,content:html}).text, row.email), true);
  for (const html of ['<script>schedule@venue.example.test</script>', '<!-- schedule@venue.example.test -->',
    '<a href="mailto:someone@venue.example.test?cc=schedule@venue.example.test">Email</a>',
    '<a href="mailto:other@venue.example.test,schedule@venue.example.test">Email</a>',
    'notschedule@venue.example.test', 'schedule@venue.example.test.invalid', 'schedule@venue.example.test.bad-2', 'schedule@venue.example.test2',
    'schedule [at] venue.example.test']) {
    assert.equal(inboxPublished(extractPage({url:website,content:html}).text, row.email), false, html);
  }
});

test('saved source wins over suggested URLs and the FAQ is found within the bounded crawl', async () => {
  const faq = website + 'faq', email = 'info@venue.example.test';
  const calls = [];
  const read = async url => {
    calls.push(url);
    if (url === website) return extractPage({url,content:
      '<a href="/locations">Locations</a><a href="/about">About</a><a href="/contact">Contact</a>' +
      '<a href="/faq">FAQ</a><a href="https://elsewhere.test/faq">Offsite</a>'});
    return {url,text:url === faq ? 'For business inquiries, email INFO@venue.example.test' : 'Office'};
  };
  const result = await readIntroSources({...row,email},read);
  assert.equal(result.contactPage.url,faq);
  assert.deepEqual(calls,[website,faq,website+'locations',website+'about']);
  calls.length=0;
  const direct=await readIntroSources({...row,email,verified_source_url:faq},read);
  assert.equal(calls[0],faq);
  assert.equal(direct.contactPage.url,faq);
});

test('an off-domain redirect, unreachable page and missing literal inbox fail with specific stages', async () => {
  await assert.rejects(readIntroSources(row,async()=>({url:'https://elsewhere.test',text:row.email})),
    {status:502,stage:'official_pages'});
  await assert.rejects(readIntroSources(row,async()=>{throw Error('private diagnostic');}),
    e => e.stage === 'official_pages' && !e.message.includes('private'));
  await assert.rejects(readIntroSources(row,async url=>({url,text:'Other contact'})),
    {status:422,stage:'inbox_publication',message:/full email address or its mailto link/});
});
