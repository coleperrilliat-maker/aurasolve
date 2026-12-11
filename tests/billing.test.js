import test from 'node:test';
process.env.INSTALL_SECRET = 'unit-test-secret';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer, setBillingDeps} from '../server/index.js';
import {createChallenge, checkChallenge, issueSession, readSession, issueHandoff, readHandoff, pkceChallenge, createStripe, normalizeEmail, verifyStripeEvent, freeAllowance, freeSolves, upgradeMessage, dayKey} from '../server/billing.js';
import crypto from 'node:crypto';

test('free allowance gives 10 questions every day and resets the next day', () => {
  const previous = process.env.FREE_SOLVES;
  delete process.env.FREE_SOLVES;
  assert.equal(freeSolves(), 0);
  if (previous === undefined) delete process.env.FREE_SOLVES; else process.env.FREE_SOLVES = previous;
  const day1 = Date.UTC(2026, 0, 10, 15, 0, 0);
  const day2 = Date.UTC(2026, 0, 11, 0, 1, 0);
  assert.equal(freeAllowance({used: 0, day: '', now: day1, total: 10}).freeLeft, 10);
  assert.equal(freeAllowance({used: 9, day: dayKey(day1), now: day1, total: 10}).freeLeft, 1);
  const usedUp = freeAllowance({used: 10, day: dayKey(day1), now: day1, total: 10});
  assert.equal(usedUp.freeLeft, 0);
  assert.match(upgradeMessage(usedUp), /\$0\.99/);
  assert.match(upgradeMessage(usedUp), /\$8\.99\/week/);
  const nextDay = freeAllowance({used: 10, day: dayKey(day1), now: day2, total: 10});
  assert.equal(nextDay.freeUsed, 0);
  assert.equal(nextDay.freeLeft, 10);
});

test('stripe webhooks only accept a fresh signed payload', () => {
  const raw = JSON.stringify({id: 'evt_1', type: 'invoice.paid'});
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac('sha256', 'whsec_test').update(`${timestamp}.${raw}`).digest('hex');
  assert.equal(verifyStripeEvent(raw, `t=${timestamp},v1=${signature}`, 'whsec_test').type, 'invoice.paid');
  assert.equal(verifyStripeEvent(raw, `t=${timestamp},v1=${signature}`, 'whsec_other'), null);
  assert.equal(verifyStripeEvent(raw, `t=${timestamp - 1000},v1=${signature}`, 'whsec_test'), null);
});

test('sign-in codes only work for the right code, email, and time', () => {
  const {code, challenge} = createChallenge('a@b.co', 1000);
  assert.equal(checkChallenge(challenge, code, 2000), 'a@b.co');
  assert.equal(checkChallenge(challenge, code === '000000' ? '000001' : '000000', 2000), null);
  assert.equal(checkChallenge(challenge, code, 1000 + 11 * 60_000), null);
  const [body, sig] = challenge.split('.');
  const forged = Buffer.from(JSON.stringify({email: 'x@y.co', expires: 9e15})).toString('base64url');
  assert.equal(checkChallenge(`${forged}.${sig}`, code, 2000), null);
  assert.ok(body);
});

test('sessions are signed and expire', () => {
  const session = issueSession('a@b.co', 0);
  assert.equal(readSession(session, 1000), 'a@b.co');
  assert.equal(readSession(session, 91 * 86_400_000), null);
  assert.equal(readSession(session.replace(/.$/, c => c === 'A' ? 'B' : 'A'), 1000), null);
  assert.equal(normalizeEmail(' Me@Example.COM '), 'me@example.com');
  assert.equal(normalizeEmail('nope'), null);
});

test('a login handoff works only for the extension that started it, and only once', async t => {
  const verifier = 'verifier-value-verifier-value-verifier';
  const challenge = pkceChallenge(verifier);
  const handoff = issueHandoff('a@b.co', challenge, 1000);
  assert.equal(readHandoff(handoff, verifier, 2000).email, 'a@b.co');
  assert.equal(readHandoff(handoff, 'not-the-verifier-not-the-verifier', 2000), null);
  assert.equal(readHandoff(handoff, verifier, 1000 + 3 * 60_000), null);

  delete process.env.STRIPE_SECRET_KEY;
  let sent = null;
  setBillingDeps({mailer: async (email, code) => { sent = {email, code}; }});
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const origin = base;
  const web = (path, body, cookie) => fetch(base + path, {method: 'POST', body: JSON.stringify(body || {}), headers: {origin, 'content-type': 'application/json', ...(cookie ? {cookie} : {})}});
  const blocked = await web('/api/v1/auth/web/start', {email: 'a@b.co'});
  assert.equal(blocked.status, 200);
  const evil = await fetch(base + '/api/v1/auth/web/start', {method: 'POST', body: JSON.stringify({email: 'a@b.co'}), headers: {origin: 'https://evil.example', 'content-type': 'application/json'}});
  assert.equal(evil.status, 403);
  const {challenge: emailChallenge} = await blocked.json();
  const verified = await web('/api/v1/auth/web/verify', {challenge: emailChallenge, code: sent.code});
  const body = await verified.json();
  assert.equal(body.email, 'a@b.co');
  assert.equal(body.session, undefined);
  const cookie = (verified.headers.getSetCookie?.() || [verified.headers.get('set-cookie')]).find(Boolean).split(';')[0];
  assert.match(cookie, /^aura_session=/);
  const handed = await (await web('/api/v1/auth/handoff', {challenge}, cookie)).json();
  const {token} = await (await fetch(base + '/api/v1/install', {method: 'POST', body: '{}'})).json();
  const redeem = (proof) => fetch(base + '/api/v1/auth/redeem', {method: 'POST', body: JSON.stringify({handoff: handed.handoff, verifier: proof}), headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'}});
  assert.equal((await redeem('not-the-verifier-not-the-verifier')).status, 400);
  const ok = await (await redeem(verifier)).json();
  assert.equal(ok.account.email, 'a@b.co');
  assert.equal(readSession(ok.session, Date.now()), 'a@b.co');
  assert.equal((await redeem(verifier)).status, 400);
});

test('checkout charges the weekly price up front and keeps the monthly intro on a first subscription', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  const calls = [];
  const fake = async (url, options) => {
    const {pathname, search} = new URL(url);
    const body = new URLSearchParams(options.body || '');
    calls.push(`${options.method} ${pathname}`);
    const json = data => ({ok: true, status: 200, json: async () => data});
    if (pathname === '/v1/prices' && options.method === 'GET') return json({data: []});
    if (pathname === '/v1/products') return json({id: 'prod_1'});
    if (pathname === '/v1/prices') return json({id: `price_${body.get('lookup_key')}`});
    if (pathname.startsWith('/v1/coupons/')) return {ok: false, status: 404, json: async () => ({error: {message: 'No such coupon'}})};
    if (pathname === '/v1/coupons') return json({id: body.get('id')});
    if (pathname === '/v1/promotion_codes' && options.method === 'GET') return json({data: [{id: 'promo_1', code: 'AURAFREE'}]});
    if (pathname === '/v1/checkout/sessions') {
      assert.equal(options.headers['Stripe-Version'], '2026-11-18.endive');
      assert.equal(body.get('ui_mode'), null);
      assert.equal(body.get('payment_method_types[0]'), null);
      assert.equal(body.get('payment_method_collection'), 'if_required');
      if (body.get('discounts[0][coupon]')) assert.equal(body.get('allow_promotion_codes'), null);
      else assert.equal(body.get('allow_promotion_codes'), 'true');
      assert.match(body.get('success_url'), /\/account\?checkout=complete&session_id=\{CHECKOUT_SESSION_ID\}$/);
      assert.match(body.get('cancel_url'), /\/pay\?canceled=1$/);
      assert.match(body.get('integration_identifier'), /^aurasolve_checkout_[a-z]{8}$/);
      const extra = body.get('line_items[1][price]') ? `+${body.get('line_items[1][price]')}` : '';
      const trial = body.get('subscription_data[trial_period_days]') ? `/trial${body.get('subscription_data[trial_period_days]')}` : '';
      return json({url: `https://checkout.test/${body.get('line_items[0][price]')}${extra}${trial}/${body.get('discounts[0][coupon]') || 'full'}`});
    }
    assert.fail(`unexpected ${pathname}${search}`);
  };
  const stripe = createStripe(fake);
  const first = await stripe.checkout({email: 'a@b.co', customerId: 'cus_1', hadSubscription: false}, 'weekly', 'https://x');
  assert.equal(first, 'https://checkout.test/price_aurasolve_weekly/aurasolve_first_week');
  const returning = await stripe.checkout({email: 'a@b.co', customerId: 'cus_1', hadSubscription: true}, 'weekly', 'https://x');
  assert.equal(returning, 'https://checkout.test/price_aurasolve_weekly/full');
  const monthly = await stripe.checkout({email: 'a@b.co', customerId: 'cus_1', hadSubscription: false}, 'monthly', 'https://x');
  assert.equal(monthly, 'https://checkout.test/price_aurasolve_monthly/aurasolve_first_month');
  const again = await stripe.checkout({email: 'a@b.co', customerId: 'cus_1', hadSubscription: true}, 'monthly', 'https://x');
  assert.equal(again, 'https://checkout.test/price_aurasolve_monthly/full');
  const yearly = await stripe.checkout({email: 'a@b.co', customerId: 'cus_1', hadSubscription: false}, 'yearly', 'https://x');
  assert.equal(yearly, 'https://checkout.test/price_aurasolve_yearly/full');
  assert.equal(calls.filter(call => call === 'POST /v1/products').length, 1);
  assert.equal(calls.filter(call => call === 'POST /v1/prices').length, 3);
  delete process.env.STRIPE_SECRET_KEY;
});

test('account finds active subscription across duplicate Stripe customers and creates customers idempotently', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  const idempotencyKeys = [];
  const stripe = createStripe(async (url, options) => {
    const {pathname, searchParams} = new URL(url);
    const json = data => ({ok: true, status: 200, json: async () => data});
    if (pathname === '/v1/customers' && options.method === 'GET') {
      if (searchParams.get('email') === 'dup@x.co') return json({data: [{id: 'cus_empty', metadata: {}}, {id: 'cus_paid', metadata: {}}]});
      return json({data: []});
    }
    if (pathname === '/v1/customers' && options.method === 'POST') {
      idempotencyKeys.push(options.headers['Idempotency-Key']);
      return json({id: 'cus_new', metadata: {free_used: 0}});
    }
    if (pathname === '/v1/subscriptions') {
      const cid = searchParams.get('customer');
      if (cid === 'cus_paid') return json({data: [{status: 'active', current_period_end: 2_000_000_000, items: {data: [{price: {lookup_key: 'aurasolve_weekly'}}]}}]});
      return json({data: []});
    }
    assert.fail(`unexpected ${pathname}`);
  });
  const dup = await stripe.account('dup@x.co');
  assert.equal(dup.paid, true);
  assert.equal(dup.customerId, 'cus_paid');
  assert.equal(dup.plan, 'weekly');
  assert.equal(dup.hadSubscription, true);

  const fresh = await stripe.account('new@x.co');
  assert.equal(fresh.paid, false);
  assert.equal(fresh.customerId, 'cus_new');
  assert.match(idempotencyKeys[0], /^cust_[a-f0-9]{24}$/);
  delete process.env.STRIPE_SECRET_KEY;
});

test('with the paywall on, solving needs sign-in, then a paid plan (no free trial)', async t => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  t.after(() => { delete process.env.STRIPE_SECRET_KEY; });
  let sent = null;
  const accounts = {'free@x.co': {freeLeft: 2, paid: false}, 'out@x.co': {freeLeft: 0, paid: false}, 'paid@x.co': {freeLeft: 0, paid: true, plan: 'monthly'}};
  setBillingDeps({
    mailer: async (email, code) => { sent = {email, code}; },
    stripe: {
      account: async email => ({email, customerId: 'cus', freeUsed: 0, freeTotal: 5, hadSubscription: false, ...accounts[email]}),
      useFree: async () => {},
      checkout: async () => 'https://checkout.test/session',
      portal: async () => 'https://billing.test/portal',
    },
  });
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const {token} = await (await fetch(base + '/api/v1/install', {method: 'POST', body: '{}'})).json();
  const post = (path, body, session) => fetch(base + path, {method: 'POST', body: JSON.stringify(body), headers: {authorization: `Bearer ${token}`, ...(session ? {'x-aurasolve-session': session} : {})}});
  const solveBody = {mode: 'field', snapshot: {question: {text: 'x'}}};

  const anonymous = await post('/api/v1/solve', solveBody);
  assert.equal(anonymous.status, 402);
  assert.equal((await anonymous.json()).code, 'signin');

  const signIn = async email => {
    const {challenge} = await (await post('/api/v1/auth/start', {email})).json();
    assert.equal(sent.email, email);
    const wrong = await post('/api/v1/auth/verify', {challenge, code: sent.code === '111111' ? '222222' : '111111'});
    assert.equal(wrong.status, 400);
    const ok = await (await post('/api/v1/auth/verify', {challenge, code: sent.code})).json();
    assert.equal(ok.account.email, email);
    assert.equal('customerId' in ok.account, false);
    return ok.session;
  };

  const free = await signIn('free@x.co');
  assert.notEqual((await post('/api/v1/solve', solveBody, free)).status, 402);
  const out = await signIn('out@x.co');
  const blocked = await post('/api/v1/solve', solveBody, out);
  assert.equal(blocked.status, 402);
  assert.equal((await blocked.json()).code, 'paywall');
  assert.equal((await (await post('/api/v1/checkout', {plan: 'weekly'}, out)).json()).url, 'https://checkout.test/session');
  const paid = await signIn('paid@x.co');
  assert.notEqual((await post('/api/v1/solve', solveBody, paid)).status, 402);
  assert.equal((await post('/api/v1/checkout', {plan: 'weekly'}, paid)).status, 409);
  assert.equal((await (await post('/api/v1/portal', {}, paid)).json()).url, 'https://billing.test/portal');
  const account = await (await post('/api/v1/account', {}, paid)).json();
  assert.equal(account.plan, 'monthly');

  // Site checkout uses the web cookie session (Get started → login → pay on site).
  setBillingDeps({
    mailer: async (email, code) => { sent = {email, code}; },
    stripe: {
      account: async email => ({email, customerId: 'cus', freeUsed: 0, freeTotal: 0, freeLeft: 0, hadSubscription: false, ...accounts[email]}),
      useFree: async () => {},
      checkout: async () => 'https://checkout.test/web',
      portal: async () => 'https://billing.test/portal',
    },
  });
  const start = await fetch(base + '/api/v1/auth/web/start', {method: 'POST', headers: {origin: base, 'content-type': 'application/json'}, body: JSON.stringify({email: 'out@x.co'})});
  assert.equal(start.status, 200);
  const {challenge} = await start.json();
  const verified = await fetch(base + '/api/v1/auth/web/verify', {method: 'POST', headers: {origin: base, 'content-type': 'application/json'}, body: JSON.stringify({challenge, code: sent.code})});
  const cookie = (verified.headers.getSetCookie?.() || [verified.headers.get('set-cookie')]).find(Boolean).split(';')[0];
  const sessionInfo = await (await fetch(base + '/api/v1/auth/session', {headers: {cookie}})).json();
  assert.equal(sessionInfo.signedIn, true);
  assert.equal(sessionInfo.paid, false);
  const webCheckout = await fetch(base + '/api/v1/auth/web/checkout', {method: 'POST', headers: {origin: base, 'content-type': 'application/json', cookie}, body: JSON.stringify({plan: 'weekly'})});
  assert.equal(webCheckout.status, 200);
  assert.equal((await webCheckout.json()).url, 'https://checkout.test/web');
});

test('COMP_EMAILS unlocks Pro without a Stripe subscription', async t => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  process.env.COMP_EMAILS = 'Creator@gmail.com, other@example.com';
  t.after(() => { delete process.env.STRIPE_SECRET_KEY; delete process.env.COMP_EMAILS; });
  setBillingDeps({
    stripe: {
      account: async email => ({email, customerId: 'cus', paid: false, plan: null, status: null, freeUsed: 0, freeTotal: 0, freeLeft: 0, hadSubscription: false}),
    },
  });
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const {token} = await (await fetch(base + '/api/v1/install', {method: 'POST', body: '{}'})).json();
  const post = (path, body, session) => fetch(base + path, {method: 'POST', body: JSON.stringify(body), headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-aurasolve-session': session}});
  const solveBody = {mode: 'field', snapshot: {question: {text: 'x'}}};
  const comped = issueSession('creator@gmail.com');
  const account = await (await post('/api/v1/account', {}, comped)).json();
  assert.equal(account.paid, true);
  assert.equal(account.comped, true);
  assert.equal(account.plan, 'comp');
  assert.equal('customerId' in account, false);
  assert.notEqual((await post('/api/v1/solve', solveBody, comped)).status, 402);
  assert.equal((await post('/api/v1/checkout', {plan: 'monthly'}, comped)).status, 409);
  assert.equal((await post('/api/v1/portal', {}, comped)).status, 400);
  const stranger = issueSession('stranger@gmail.com');
  assert.equal((await post('/api/v1/solve', solveBody, stranger)).status, 402);
});

test('with no Stripe key sign-in is still required but a plan is not', async t => {
  delete process.env.STRIPE_SECRET_KEY;
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const {token} = await (await fetch(base + '/api/v1/install', {method: 'POST', body: '{}'})).json();
  const response = await fetch(base + '/api/v1/solve', {method: 'POST', body: JSON.stringify({mode: 'field', snapshot: {}}), headers: {authorization: `Bearer ${token}`}});
  assert.equal(response.status, 402);
  assert.equal((await response.json()).code, 'signin');
  const signed = await fetch(base + '/api/v1/solve', {method: 'POST', body: JSON.stringify({mode: 'field', snapshot: {}}), headers: {authorization: `Bearer ${token}`, 'x-aurasolve-session': issueSession('signed@example.com')}});
  assert.notEqual(signed.status, 402);
  const plans = await (await fetch(base + '/api/v1/plans')).json();
  assert.deepEqual(plans.plans.map(plan => plan.price), ['$0.99 first week', '$4.99 first month', '$40.00/year']);
});
