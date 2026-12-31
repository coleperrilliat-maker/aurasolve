import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile, readdir} from 'node:fs/promises';
import {createServer} from '../server/index.js';
import {ICON_LINKS} from '../server/blog.js';

const docs = new URL('../docs/', import.meta.url);
const PNG_SIGNATURE = '89504e470d0a1a0a';

async function start(t) {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return (path, headers = {}) => fetch(base + path, {redirect: 'manual', headers});
}
const pngSize = data => {
  assert.equal(data.subarray(0, 8).toString('hex'), PNG_SIGNATURE, 'is a PNG');
  return {width: data.readUInt32BE(16), height: data.readUInt32BE(20)};
};
const head = html => html.slice(0, html.indexOf('</head>'));
function assertIconLinks(html, where) {
  const top = head(html);
  for (const link of ICON_LINKS) assert.ok(top.includes(link), `${where} links ${link}`);
  assert.doesNotMatch(top, /<link rel="(?:icon|apple-touch-icon)"[^>]*href="\/?icon\.png/, `${where} no longer links the 128px icon.png`);
  const sizes = [...top.matchAll(/<link rel="icon" type="image\/png" sizes="(\d+)x\1"/g)].map(match => Number(match[1]));
  assert.ok(sizes.length && sizes.every(size => size % 48 === 0), `${where} PNG icons are multiples of 48px: ${sizes}`);
}

test('site icons are generated from the app icon at sizes Google and browsers accept', async () => {
  for (const size of [48, 96, 192, 512]) {
    assert.deepEqual(pngSize(await readFile(new URL(`favicon-${size}.png`, docs))), {width: size, height: size}, `favicon-${size}.png`);
  }
  assert.deepEqual(pngSize(await readFile(new URL('apple-touch-icon.png', docs))), {width: 180, height: 180});
  const apple = await readFile(new URL('apple-touch-icon.png', docs));
  assert.equal(apple[25] & 4, 0, 'apple-touch-icon has an opaque background (no alpha channel)');

  const ico = await readFile(new URL('favicon.ico', docs));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1, 'ICO type is icon');
  const count = ico.readUInt16LE(4);
  const sizes = [];
  for (let index = 0; index < count; index++) {
    const entry = 6 + 16 * index;
    const size = ico.readUInt8(entry) || 256;
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    assert.deepEqual(pngSize(ico.subarray(offset, offset + length)), {width: size, height: size});
    sizes.push(size);
  }
  assert.deepEqual(sizes, [16, 32, 48]);
  await readFile(new URL('icon.png', docs));
});

test('/favicon.ico, the icons and /site.webmanifest are served with the right types and caching', async t => {
  const get = await start(t);
  const ico = await get('/favicon.ico');
  assert.equal(ico.status, 200);
  assert.match(ico.headers.get('content-type'), /^image\/(?:x-icon|vnd\.microsoft\.icon)$/);
  assert.match(ico.headers.get('cache-control'), /max-age=\d{4,}/);
  assert.deepEqual(Buffer.from(await ico.arrayBuffer()), await readFile(new URL('favicon.ico', docs)));

  for (const path of ['/favicon-48.png?v=4', '/favicon-96.png?v=4', '/favicon-192.png?v=4', '/favicon-512.png?v=4', '/apple-touch-icon.png?v=4']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('content-type'), 'image/png', path);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable', path);
  }
  assert.equal((await get('/icon.png?v=3')).status, 200, 'the old icon URL keeps working');

  const res = await get('/site.webmanifest');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/manifest+json');
  assert.match(res.headers.get('cache-control'), /^public, max-age=\d+/);
  const manifest = await res.json();
  assert.equal(manifest.name, 'AuraSolve');
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
  assert.deepEqual(manifest.icons.map(icon => icon.sizes), ['192x192', '512x512']);
  for (const icon of manifest.icons) {
    const file = await get(icon.src);
    assert.equal(file.status, 200, icon.src);
    const [width] = icon.sizes.split('x').map(Number);
    assert.deepEqual(pngSize(Buffer.from(await file.arrayBuffer())), {width, height: width}, icon.src);
  }
});

test('the HTML Content-Security-Policy allows the same-origin web manifest', async t => {
  const get = await start(t);
  const csp = (await get('/')).headers.get('content-security-policy');
  assert.match(csp, /(?:^|; )manifest-src 'self'(?:;|$)/);
});

// Auth and payment pages are never edited, so they keep their original /icon.png link.
const UNTOUCHED_PAGES = new Set(['login.html', 'pay.html', 'account.html', 'auth-done.html']);

test('every static page in docs/ links the favicon set and the web manifest', async () => {
  const pages = (await readdir(docs)).filter(name => name.endsWith('.html') && !UNTOUCHED_PAGES.has(name));
  assert.ok(pages.length >= 5);
  for (const name of pages) assertIconLinks(await readFile(new URL(name, docs), 'utf8'), `docs/${name}`);
});

test('every rendered page (home, install, blog, posts, catalog pages, 404s) links the favicon set and manifest', async t => {
  const get = await start(t);
  const catalog = JSON.parse(await readFile(new URL('../content/pages/catalog.json', import.meta.url), 'utf8'));
  const catalogPaths = catalog.pages.filter(page => page.template !== 'link').map(page => page.path);
  for (const template of ['hub', 'landing', 'compare', 'tool']) assert.ok(catalog.pages.some(page => page.template === template), template);

  const blog = await (await get('/blog')).text();
  const posts = [...new Set([...blog.matchAll(/href="(\/blog\/[a-z0-9-]+)"/g)].map(match => match[1]))];
  assert.ok(posts.length > 3, 'blog index lists posts');

  for (const path of ['/', '/install', '/privacy', '/terms', '/blog', ...posts, ...catalogPaths]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assertIconLinks(await res.text(), path);
  }
  for (const path of ['/no-such-page', '/blog/no-such-post']) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assertIconLinks(await res.text(), path);
  }
});
