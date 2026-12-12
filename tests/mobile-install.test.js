import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createServer} from '../server/index.js';

const UA = {
  desktopChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  macChrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  desktopFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  iPhone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  androidTablet: 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  iPadOS: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
};

async function loadAnalytics(navigator) {
  const source = await readFile(new URL('../docs/analytics.js', import.meta.url), 'utf8');
  const appended = [];
  const listeners = [];
  const element = () => ({});
  const context = {
    navigator,
    location: {pathname: '/', href: 'https://aurasolve.io/'},
    document: {
      createElement: element,
      head: {appendChild: node => appended.push(node)},
      addEventListener: (type, fn, capture) => listeners.push({type, fn, capture}),
    },
    Element: class {},
  };
  context.window = context;
  vm.runInNewContext(source, context);
  return {window: context, appended, listeners};
}

test('the install-sheet detector is false for desktop browsers and true for phones and tablets', async () => {
  const {window} = await loadAnalytics({userAgent: UA.desktopChrome, maxTouchPoints: 0, platform: 'Win32'});
  const detect = window.auraCannotInstallExtension;
  assert.equal(typeof detect, 'function');

  assert.equal(detect({userAgent: UA.desktopChrome, platform: 'Win32', maxTouchPoints: 0, userAgentData: {mobile: false}}), false);
  assert.equal(detect({userAgent: UA.desktopChrome, platform: 'Win32', maxTouchPoints: 10, userAgentData: {mobile: false}}), false, 'touchscreen Windows laptop');
  assert.equal(detect({userAgent: UA.macChrome, platform: 'MacIntel', maxTouchPoints: 0}), false);
  assert.equal(detect({userAgent: UA.desktopFirefox, platform: 'Linux x86_64', maxTouchPoints: 0}), false);

  assert.equal(detect({userAgent: UA.iPhone, platform: 'iPhone', maxTouchPoints: 5}), true);
  assert.equal(detect({userAgent: UA.android, platform: 'Linux armv81', maxTouchPoints: 5, userAgentData: {mobile: true}}), true);
  assert.equal(detect({userAgent: UA.androidTablet, platform: 'Linux armv81', maxTouchPoints: 5, userAgentData: {mobile: false}}), true);
  assert.equal(detect({userAgent: UA.iPadOS, platform: 'MacIntel', maxTouchPoints: 5}), true, 'iPadOS reports itself as a Mac');
  assert.equal(detect({userAgent: '', userAgentData: {mobile: true}}), true);
});

test('analytics.js only loads the install sheet on devices that cannot install the extension', async () => {
  const desktop = await loadAnalytics({userAgent: UA.desktopChrome, platform: 'Win32', maxTouchPoints: 0});
  assert.ok(!desktop.appended.some(node => String(node.src).includes('mobile-install.js')));
  const phone = await loadAnalytics({userAgent: UA.iPhone, platform: 'iPhone', maxTouchPoints: 5});
  assert.ok(phone.appended.some(node => String(node.src).startsWith('/mobile-install.js')));
  assert.ok(phone.listeners.some(entry => entry.type === 'click' && entry.capture === true));
});

test('the install sheet script and stylesheet are served', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const js = await fetch(`${base}/mobile-install.js?v=1`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);
  const body = await js.text();
  assert.match(body, /role: "dialog"/);
  assert.match(body, /https:\/\/aurasolve\.io\/install/);
  for (const event of ['mobile_install_sheet_open', 'mobile_install_copy_link', 'mobile_install_share']) assert.ok(body.includes(event), event);

  const css = await fetch(`${base}/mobile-install.css?v=1`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.match(await css.text(), /prefers-reduced-motion/);
});
