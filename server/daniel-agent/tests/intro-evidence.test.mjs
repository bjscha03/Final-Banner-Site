import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyIntroContact } from '../dashboard-intro.mjs';
import { modelJSON, validateEvidence } from '../discovery.mjs';

const website = 'https://gardens.example.test/';
const faq = website + 'faq';
const contact = {
  contact_id: 'b22ce998-a43b-440a-a358-d3ce92226420',
  name: 'River Gardens', website, verified_source_url: website,
  segment: 'event organization', outreach_campaign: 'business-2027',
  email: 'info@gardens.example.test', research: { requires_revalidation: true },
};
const tours = 'Garden tours take place every Saturday.';
const entrance = 'Visitors check in at the east gate.';
const pages = [
  { url: website, text: contact.email + ' ' + tours, links: [faq] },
  { url: faq, text: entrance },
];

// Exercise the dashboard preflight with no database writes, network or delivery worker.
function fixture(overrides = {}) {
  const sql = async (query, args) => {
    assert.match(query, /^\s*SELECT\b/i);
    assert.deepEqual(args, [contact.contact_id]);
    return [contact];
  };
  const seen = {};
  const research = async (_env, _prompt, input, options) => {
    if (options?.search) return { responseId: 'search', value: { none: true } };
    if (input.candidate) {
      seen.review = input.candidate;
      return { responseId: 'review', value: { approved: true } };
    }
    seen.format = options?.format;
    return { responseId: 'extraction', value: {
      company: contact.name, website, contact_url: website,
      email: contact.email, segment: contact.segment,
      recurring_buyer: true, opportunity: 'A directional banner for Saturday tours',
      facts: [{ quote: tours }, { quote: entrance }], ...overrides,
    } };
  };
  const run = () => verifyIntroContact(sql, { OPENAI_API_KEY: 'offline-fixture' }, contact.contact_id, {
    research, readPage: async url => pages.find(page => page.url === url),
  });
  return { seen, run };
}

test('intro extraction requires a boolean and grounds each quote on its own official page before review', async () => {
  const { seen, run } = fixture();
  const { evidence } = await run();
  assert.equal(seen.format.type, 'json_schema');
  assert.equal(seen.format.strict, true);
  assert.equal(seen.format.schema.properties.recurring_buyer.type, 'boolean');
  assert.equal(Object.hasOwn(seen.format.schema.properties.facts.items.properties, 'url'), false);
  const facts = [{ quote: tours, url: website }, { quote: entrance, url: faq }];
  assert.deepEqual(seen.review.facts, facts);
  assert.deepEqual(evidence.facts, facts);
  assert.equal(evidence.reviewer.response_id, 'review');
});

for (const [name, overrides, code] of [
  ['string true', { recurring_buyer: 'true' }, 'recurring_buyer_type'],
  ['negative recurring-buyer assessment', { recurring_buyer: false }, 'not_recurring'],
  ['unrelated opportunity', { opportunity: 'Saturday ticket reservations' }, 'signage_opportunity'],
  ['only one quote', { facts: [{ quote: tours }] }, 'fact_count'],
  ['fabricated quote', { facts: [{ quote: tours }, { quote: 'Private fixture claims go here.' }] }, 'quote_not_found'],
  ['altered quote', { facts: [{ quote: tours }, { quote: entrance.replace('east', 'west') }] }, 'quote_not_found'],
  ['duplicate quotes', { facts: [{ quote: tours }, { quote: tours.toUpperCase() }] }, 'duplicate_quotes'],
]) {
  test('intro preflight rejects ' + name + ' with a safe, specific explanation', async () => {
    const { seen, run } = fixture(overrides);
    await assert.rejects(run(), error => {
      assert.equal(error.stage, 'evidence_extraction');
      assert.equal(error.status, 422);
      assert.ok(error.message.includes('[' + code + ']'), error.message);
      if (code === 'quote_not_found') assert.match(error.message, /\b2\b/);
      assert.doesNotMatch(error.message, /private fixture|visitors check in|gardens\.example/i);
      return true;
    });
    assert.equal(seen.review, undefined);
  });
}

test('an explicit wrong citation cannot borrow the literal quote from another page', async () => {
  const { seen, run } = fixture({ facts: [{ quote: tours, url: website }, { quote: entrance, url: website }] });
  await assert.rejects(run(), { status: 422, stage: 'evidence_extraction', message: /\[quote_wrong_page\] Fact 2\b/ });
  assert.equal(seen.review, undefined);
});

test('only the dashboard quote extractor can omit URLs, and its schema reaches the provider intact', async () => {
  const { run, seen } = fixture();
  await run();
  assert.throws(() => validateEvidence({ ...seen.review, facts: [{quote:tours}, {quote:entrance}] }, pages),
    {code:'source_missing'});
  const fetcher = async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body).text.format, seen.format);
    return Response.json({id:'fixture', output:[{type:'message', content:[
      {type:'output_text', text:JSON.stringify({recurring_buyer:false})},
    ]}]});
  };
  const result = await modelJSON({OPENAI_API_KEY:'fixture'}, 'Extract facts', {}, {format:seen.format, fetcher});
  assert.equal(result.value.recurring_buyer, false);
});
