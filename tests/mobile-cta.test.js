import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createServer} from '../server/index.js';

const UA = {
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  iPhone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iPadOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
};
const SCRIPT_TAG = /<script src="\/mobile-cta\.js\?v=\d+" defer><\/script>/;

async function start(t) {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return path => fetch(base + path, {redirect: 'manual'});
}

async function loadScript({coarse, navigator}) {
  const source = await readFile(new URL('../docs/mobile-cta.js', import.meta.url), 'utf8');
  const appended = [];
  const queried = [];
  const context = {
    navigator,
    location: {pathname: '/', origin: 'https://aurasolve.io'},
    matchMedia: query => ({matches: query === '(pointer: coarse)' && coarse}),
    document: {
      readyState: 'complete',
      head: {appendChild: node => appended.push(node)},
      createElement: () => ({}),
      querySelectorAll: selector => { queried.push(selector); return []; },
      documentElement: {classList: {add() {}}},
    },
  };
  context.window = context;
  vm.runInNewContext(source, context);
  return {window: context, appended, queried};
}

test('mobile-cta.js is included after analytics.js on the homepage, /install, blog, landing and hub pages', async t => {
  const get = await start(t);
  const paths = ['/', '/install', '/blog', '/blog/wizard-quiz-solver', '/canvas-quiz-helper', '/compare/cheatbro', '/tools', '/tools/ai-math-solver'];
  for (const path of paths) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    const html = await response.text();
    assert.match(html, SCRIPT_TAG, path);
    const analytics = html.search(/<script src="\/?analytics\.js\?v=\d+" defer>/);
    assert.ok(analytics > 0 && analytics < html.search(SCRIPT_TAG), `${path}: analytics.js loads first so the shared detector exists`);
    assert.match(html, /chromewebstore\.google\.com[^"]*"[^>]*>[\s\S]*?Add to Chrome/, `${path}: Add to Chrome link unchanged`);
  }
});

test('the mobile CTA script and stylesheet are served', async t => {
  const get = await start(t);
  const js = await get('/mobile-cta.js?v=1');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  const body = await js.text();
  for (const text of ['Send to my computer', 'Chrome extensions install on a computer.', 'Link copied - open it on your computer', 'mobile_save_link', 'navigator.share', 'clipboard.writeText'])
    assert.ok(body.includes(text), text);
  const css = await get('/mobile-cta.css?v=1');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
});

test('link_location areas match the add_to_chrome_click areas in analytics.js', async () => {
  const analytics = await readFile(new URL('../docs/analytics.js', import.meta.url), 'utf8');
  const {window} = await loadScript({coarse: false, navigator: {userAgent: UA.desktopChrome}});
  assert.ok(analytics.includes(`link.closest("${window.auraMobileCta.AREAS}")`));
});

test('only touch phones and tablets get the send-to-computer action', async () => {
  const {window} = await loadScript({coarse: false, navigator: {userAgent: UA.desktopChrome}});
  const {isMobile} = window.auraMobileCta;
  const win = (coarse, navigator, shared) => ({navigator, matchMedia: () => ({matches: coarse}), auraCannotInstallExtension: shared});

  assert.equal(isMobile(win(false, {userAgent: UA.desktopChrome, platform: 'Win32', maxTouchPoints: 0})), false);
  assert.equal(isMobile(win(true, {userAgent: UA.desktopChrome, platform: 'Win32', maxTouchPoints: 10})), false, 'touchscreen Windows laptop');
  assert.equal(isMobile(win(false, {userAgent: UA.iPhone, platform: 'iPhone', maxTouchPoints: 5})), false, 'mobile UA with a fine pointer');
  assert.equal(isMobile(win(true, {userAgent: UA.iPhone, platform: 'iPhone', maxTouchPoints: 5})), true);
  assert.equal(isMobile(win(true, {userAgent: UA.android, platform: 'Linux armv81', maxTouchPoints: 5})), true);
  assert.equal(isMobile(win(true, {userAgent: UA.iPadOS, platform: 'MacIntel', maxTouchPoints: 5})), true, 'iPadOS reports itself as a Mac');
  assert.equal(isMobile(win(true, {userAgent: UA.desktopChrome}, () => true)), true, 'uses the analytics.js detector when present');
});

test('desktop browsers load nothing and leave the page untouched', async () => {
  const desktop = await loadScript({coarse: false, navigator: {userAgent: UA.desktopChrome, platform: 'Win32', maxTouchPoints: 0}});
  assert.equal(desktop.appended.length, 0);
  assert.equal(desktop.queried.length, 0);
  const phone = await loadScript({coarse: true, navigator: {userAgent: UA.iPhone, platform: 'iPhone', maxTouchPoints: 5}});
  assert.ok(phone.queried.length > 0, 'phones look for CTAs');
});
