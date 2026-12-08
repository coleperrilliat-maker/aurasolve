import test from 'node:test';
import assert from 'node:assert/strict';

test('hosted checkout page renders plan summary, prevents duplicate clicks, and redirects to Stripe Checkout', async () => {
  const ids = ['pay-error', 'pay-retry', 'pay-logout', 'pay-status', 'pay-content', 'pay-account', 'pay-title', 'pay-description', 'line-label', 'line-price', 'due', 'pay'];
  const nodes = Object.fromEntries(ids.map(id => [id, {hidden: true, disabled: true, textContent: id === 'pay' ? 'Continue to Stripe checkout' : ''}]));
  globalThis.document = {getElementById: id => nodes[id]};
  const redirected = [];
  globalThis.location = {
    origin: 'https://example.test',
    search: '',
    assign: url => redirected.push(url),
    replace: () => assert.fail('Unexpected replace'),
    reload: () => {},
  };
  let checkoutCalls = 0;
  let resolveCheckout;
  globalThis.fetch = async url => {
    if (String(url).includes('/session')) {
      return {ok: true, json: async () => ({signedIn: true, paywall: true, paid: false, email: 'test@example.com', introEligible: true})};
    }
    checkoutCalls++;
    await new Promise(resolve => { resolveCheckout = resolve; });
    return {ok: true, json: async () => ({url: 'https://checkout.stripe.com/c/pay/cs_test_123'})};
  };

  await import('../docs/pay.js');
  assert.equal(nodes['pay-content'].hidden, false);
  assert.equal(nodes.pay.disabled, false);
  assert.equal(nodes['pay-account'].textContent, 'Signed in as test@example.com');

  const first = nodes.pay.onclick();
  await new Promise(resolve => setImmediate(resolve));
  await nodes.pay.onclick();
  assert.equal(checkoutCalls, 1);
  assert.equal(nodes.pay.disabled, true);

  resolveCheckout();
  await first;
  assert.deepEqual(redirected, ['https://checkout.stripe.com/c/pay/cs_test_123']);
});
