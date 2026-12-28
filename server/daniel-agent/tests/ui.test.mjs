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
            url.endsWith("/data") ? response : { ok: true, id: "test" },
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
