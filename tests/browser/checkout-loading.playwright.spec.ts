import { expect, test, type Page } from '@playwright/test';
import { CHECKOUT_ITEM } from './checkoutHarness';

// Exercise the compiled production app, real stripe-js loader and React
// Elements lifecycle. Only the remote SDK/network is substituted; no charge.
const sdk = (fieldFails = false) => `window.Stripe = function() {
  const forbidden = () => { throw Error('Payment submission is forbidden in loading QA'); };
  return { createToken: forbidden, createPaymentMethod: forbidden, confirmCardPayment: forbidden,
    createConfirmationToken: forbidden, _registerWrapper() {}, registerAppInfo() {},
    elements() { const created = {}; return {
      update() {}, on() {}, off() {}, submit: forbidden, getElement(type) { return created[type]; },
      create(type) {
        const listeners = {}; let node, timer;
        const element = {
          on(name, callback) { listeners[name] = callback; }, off(name) { delete listeners[name]; }, update() {},
          mount(target) { node = document.createElement('div'); node.dataset.loadingQaField = type;
            node.textContent = type === 'payment' ? 'Secure fields QA fixture' : '';
            target.appendChild(node); timer = setTimeout(() => {
              if (type === 'payment' && ${fieldFails}) listeners.loaderror?.({error:{message:'Fixture iframe load failure'}});
              else listeners.ready?.(type === 'expressCheckout' ? {availablePaymentMethods:{}} : {});
            }, 50);
          }, destroy() { clearTimeout(timer); node?.remove(); }, unmount() { node?.remove(); }
        }; created[type] = element; return element;
      }
    }; }
  };
};`;

async function setup(page: Page) {
  const writes: string[] = [];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(item => {
    // Keep reloads honest: seed only once so we can assert draft survival.
    if (!sessionStorage.getItem('loading-qa-seeded')) {
      localStorage.setItem('cart-storage', JSON.stringify({state:{items:[item],_cartOwnerId:null},version:0}));
      sessionStorage.setItem('loading-qa-seeded', '1');
    }
    localStorage.setItem('botf_internal_traffic_device', '1');
    sessionStorage.setItem('preview_access_granted', 'true');
  }, CHECKOUT_ITEM);
  await page.route('https://assets.example.test/**', route => route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="480" height="240"><rect width="480" height="240" fill="navy"/></svg>'}));
  await page.route('**/.netlify/functions/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (/stripe-charge|create-order|capture|payment-status/.test(path)) writes.push(path);
    if (process.env.LIVE_STRIPE === '1' && path.endsWith('/stripe-config')) return route.continue();
    const body = path.endsWith('/stripe-config') ? {enabled:true,environment:'test',publishableKey:'pk_test_loading_qa'}
      : path.endsWith('/validate-discount-code') ? {valid:false,reason:'First order offer is not available for this QA cart'}
      : path.endsWith('/cart-load') ? {cartData:[CHECKOUT_ITEM]}
      : {success:true,enabled:false};
    await route.fulfill({json:body});
  });
  return {writes, errors};
}

test('a rejected Stripe SDK loads again automatically without an unhandled rejection', async ({page}) => {
  const {writes, errors} = await setup(page);
  let requests = 0;
  await page.route('https://js.stripe.com/**', route => ++requests === 1
    ? route.fulfill({status:503,contentType:'text/javascript',body:'Unavailable'})
    : route.fulfill({contentType:'text/javascript',body:sdk()}));
  await page.goto('/checkout');
  await expect(page.locator('.checkout-pay-button')).toHaveText(/^Pay \$/);
  await expect(page.locator('.checkout-pay-button')).toBeEnabled();
  expect(requests).toBe(2);
  expect(errors).toEqual([]); expect(writes).toEqual([]);
});

async function seedUnfinishedEmail(page: Page) {
  await page.addInitScript(() => {
    sessionStorage.setItem('bof-checkout-customer-v1', JSON.stringify({
      version:1,updatedAt:Date.now(),customer:{email:'unfinished-email',street:'123 QA Street',shippingSame:true},
    }));
  });
}

test('SDK retry is independent of pending eligibility for an unfinished email', async ({page}) => {
  const {writes, errors} = await setup(page);
  await seedUnfinishedEmail(page);
  let requests = 0;
  await page.route('https://js.stripe.com/**', route => ++requests === 1
    ? route.fulfill({status:503,contentType:'text/javascript',body:'Unavailable'})
    : route.fulfill({contentType:'text/javascript',body:sdk()}));
  await page.goto('/checkout');
  await expect(page.getByTestId('first-order-eligibility')).toContainText('Checking');
  await expect.poll(() => requests).toBe(2);
  await expect(page.locator('.checkout-pay-button')).toHaveText(/^Pay \$/);
  await expect(page.locator('.checkout-pay-button')).toBeDisabled();
  await expect(page.locator('#stripe-email')).toHaveValue('unfinished-email');
  expect(errors).toEqual([]); expect(writes).toEqual([]);
});

test('manual SDK retry stays usable while eligibility still blocks Pay', async ({page}) => {
  const {writes, errors} = await setup(page);
  await seedUnfinishedEmail(page);
  let requests = 0, recover = false;
  await page.route('https://js.stripe.com/**', route => {
    requests++;
    return route.fulfill({status:recover?200:503,contentType:'text/javascript',body:recover?sdk():'Unavailable'});
  });
  await page.goto('/checkout');
  await expect.poll(() => requests).toBe(2);
  const retry = page.getByRole('button',{name:'Retry payment form',exact:true});
  await expect(retry).toBeEnabled();
  await expect(page.locator('.checkout-pay-button')).toBeDisabled();
  recover = true;
  await retry.click();
  await expect(page.locator('.checkout-pay-button')).toHaveText(/^Pay \$/);
  await expect(page.locator('.checkout-pay-button')).toBeDisabled();
  await expect(page.locator('#stripe-email')).toHaveValue('unfinished-email');
  await expect(page.locator('#stripe-street')).toHaveValue('123 QA Street');
  expect(requests).toBe(3); expect(errors).toEqual([]); expect(writes).toEqual([]);
});

test('persistent SDK failures stop after one automatic retry and a manual retry recovers the saved draft', async ({page}) => {
  const {writes, errors} = await setup(page);
  let requests = 0, recover = false;
  await page.route('https://js.stripe.com/**', route => {
    requests++;
    return route.fulfill({status:recover?200:503,contentType:'text/javascript',body:recover?sdk():'Unavailable'});
  });
  await page.goto('/checkout');
  await expect.poll(() => requests).toBe(2);
  await page.locator('#stripe-email').fill('loading-qa@example.test');
  await page.locator('#stripe-street').fill('123 QA Street');
  await expect(page.getByRole('button', {name:'Retry payment form',exact:true})).toBeVisible();
  await page.waitForTimeout(2000); // bounded retry must stay stopped
  expect(requests).toBe(2);
  recover = true;
  await page.getByRole('button', {name:'Retry payment form',exact:true}).click();
  await expect(page.locator('.checkout-pay-button')).toHaveText(/^Pay \$/);
  await expect(page.locator('#stripe-email')).toHaveValue('loading-qa@example.test');
  await expect(page.locator('#stripe-street')).toHaveValue('123 QA Street');
  expect(requests).toBe(3); expect(errors).toEqual([]); expect(writes).toEqual([]);
});

test('a slow mobile SDK can finish after 15 seconds without a false timeout', async ({page}) => {
  const {writes, errors} = await setup(page);
  await page.route('https://js.stripe.com/**', async route => {
    await new Promise(resolve => setTimeout(resolve, 15_000));
    await route.fulfill({contentType:'text/javascript',body:sdk()});
  });
  await page.goto('/checkout', {waitUntil:'domcontentloaded'});
  await expect(page.locator('.checkout-pay-button')).toHaveText(/^Pay \$/, {timeout:25_000});
  await expect(page.getByRole('button',{name:'Retry payment form',exact:true})).toHaveCount(0);
  expect(errors).toEqual([]); expect(writes).toEqual([]);
});

test('failed payment iframes retry once then offer manual recovery without submitting', async ({page}) => {
  const {writes, errors} = await setup(page);
  await page.route('https://js.stripe.com/**', route => route.fulfill({contentType:'text/javascript',body:sdk(true)}));
  await page.goto('/checkout');
  await expect(page.getByRole('button',{name:'Retry payment form',exact:true})).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(page.locator('.checkout-pay-button')).toBeDisabled();
  await expect(page.getByRole('button',{name:'Retry payment form',exact:true})).toBeEnabled();
  await expect(page.locator('[data-loading-qa-field="payment"]')).toHaveCount(1);
  expect(errors).toEqual([]); expect(writes).toEqual([]);
});

test('a stalled SDK offers a manual page retry after 30 seconds and retains the draft', async ({page}) => {
  const {writes, errors} = await setup(page);
  let requests = 0;
  let release!: () => void;
  const stalled = new Promise<void>(resolve => { release = resolve; });
  await page.route('https://js.stripe.com/**', async route => {
    if (++requests === 1) {
      await stalled;
      await route.abort().catch(() => {}); // old document has already gone
    } else await route.fulfill({contentType:'text/javascript',body:sdk()});
  });
  try {
    await page.goto('/checkout', {waitUntil:'domcontentloaded'});
    await page.locator('#stripe-email').fill('stalled-qa@example.test');
    const retry = page.getByRole('button',{name:'Retry payment form',exact:true});
    await expect(retry).toBeVisible({timeout:40_000});
    expect(requests).toBe(1);
    await retry.click();
    await expect(page.locator('.checkout-pay-button')).toHaveText(/^Pay \$/);
    await expect(page.locator('#stripe-email')).toHaveValue('stalled-qa@example.test');
    expect(requests).toBe(2); expect(errors).toEqual([]); expect(writes).toEqual([]);
  } finally { release(); }
});

test('live Stripe hosted fields load without a payment', async ({page}) => {
  test.skip(process.env.LIVE_STRIPE !== '1', 'Run explicitly against production after deployment');
  const {writes, errors} = await setup(page);
  await page.goto('/checkout');
  await expect(page.locator('.checkout-pay-button')).toHaveText(/^Pay \$/, {timeout:60_000});
  await expect(page.locator('.checkout-pay-button')).toBeEnabled();
  await expect(page.locator('iframe[title="Secure payment input frame"]')).toBeVisible();
  expect(errors).toEqual([]); expect(writes).toEqual([]);
});

for (const path of ['/google-ads-banner','/design','/blog/how-to-repair-vinyl-banner','/blog/print-ready-banner-artwork-guide']) {
  test(`reported route renders: ${path}`, async ({page}) => {
    const {errors} = await setup(page);
    await page.goto(path);
    if (path.startsWith('/blog/')) await expect(page.locator('main h1').first()).toBeVisible();
    else await expect(page.getByLabel(/^Upload (?:your )?artwork$/i).first()).toBeVisible();
    await expect(page.getByRole('button',{name:'Reload page',exact:true})).toHaveCount(0);
    if (path.startsWith('/blog/')) await expect(page.locator('article h2').first()).toBeVisible();
    expect(errors).toEqual([]);
  });
}
