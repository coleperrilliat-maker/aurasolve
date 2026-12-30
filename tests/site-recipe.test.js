import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
process.env.INSTALL_SECRET ||= 'site-recipe-test-secret';
const {createServer, setBillingDeps} = await import('../server/index.js');
const {createMemoryRecipes, accountId} = await import('../server/recipes.js');
const {issueSession} = await import('../server/billing.js');
import {readHost, readRecipe} from '../src/shared/site-recipe.js';
import {siteVerdict} from '../src/shared/site-check.js';

test('recipes accept only simple layout selectors and public hosts', () => {
  assert.deepEqual(readRecipe({v: 1, list: 'div.grid', choice: 'div.cell', note: 'x'}), {v: 1, list: 'div.grid', choice: 'div.cell'});
  for (const choice of ['button', 'button.a, body', 'div.a > button', 'a[href="x"]', '#id', '*', 'div.a:hover', '']) assert.equal(readRecipe({v: 1, list: null, choice}), null, choice);
  assert.equal(readHost('WWW.IXL.com'), 'www.ixl.com');
  for (const host of ['localhost', '127.0.0.1', '10.0.0.4', 'printer.local', 'wiki.corp', 'a b.com', 'x.com/path', '[::1]']) assert.equal(readHost(host), null, host);
});

test('a layout learned by one account is offered to the next, and failures retire it', async t => {
  const recipes = createMemoryRecipes();
  setBillingDeps({recipes});
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const {token} = await (await fetch(`${base}/api/v1/install`, {method: 'POST', body: '{}'})).json();
  const call = (path, body, email) => fetch(`${base}/api/v1/sites/${path}`, {method: 'POST', body: JSON.stringify(body), headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(email ? {'x-aurasolve-session': issueSession(email)} : {})}});
  const listed = async email => (await (await call('lookup', {host: 'www.ixl.com'}, email)).json()).recipes;
  const recipe = {v: 1, list: null, choice: 'div.SelectableTile'};

  assert.equal((await call('lookup', {host: 'www.ixl.com'})).status, 401);
  assert.equal((await call('learn', {host: 'www.ixl.com', recipe: {...recipe, choice: 'body'}, ok: true}, 'a@b.co')).status, 400);
  assert.equal((await call('learn', {host: 'localhost', recipe, ok: true}, 'a@b.co')).status, 400);
  assert.deepEqual(await listed('c@d.co'), []);
  assert.equal((await call('learn', {host: 'www.ixl.com', recipe, ok: true}, 'a@b.co')).status, 200);
  assert.deepEqual(await listed('c@d.co'), [recipe]);
  assert.equal((await call('learn', {host: 'www.ixl.com', recipe, ok: false}, 'c@d.co')).status, 200);
  assert.deepEqual(await listed('e@f.co'), [], 'one success and one failure is not trusted for new accounts');
  assert.deepEqual(await listed('c@d.co'), []);
  assert.deepEqual(await listed('a@b.co'), [recipe], 'the account it works for keeps it');
  assert.doesNotMatch(accountId('a@b.co'), /a@b/);
});

test('the site check card describes what each page can do', () => {
  const frame = {host: 'quiz.example.com', origin: 'https://quiz.example.com', single: 0, multiple: 0, fields: 0, frames: []};
  assert.equal(siteVerdict([]).state, 'blocked');
  assert.match(siteVerdict([{...frame, single: 1}]).detail, /Found 1 multiple-choice question\. .*highlight it/);
  assert.equal(siteVerdict([{...frame, single: 1, graded: true}]).state, 'graded');
  assert.equal(siteVerdict([frame]).state, 'none');
  assert.match(siteVerdict([{...frame, frames: ['https://player.example.net']}]).detail, /embedded from another site/);
  assert.match(siteVerdict([{...frame, fields: 2}]).detail, /answer boxes/);
  assert.equal(siteVerdict([{...frame, host: 'mylab.pearson.com', fields: 2}]).state, 'ok');
});
