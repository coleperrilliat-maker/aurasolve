import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';
import {createServer} from '../server/index.js';
import {buildPost, localImageSize, renderMarkdown, renderPost, renderSitemap, renderLatestSection, webpSrcset} from '../server/blog.js';

const docs = join(import.meta.dirname, '../docs');
const HERO = '/blog/images/can-google-forms-detect-ai/hero-can-google-forms-detect-ai.jpg';

async function start(t) {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return path => fetch(base + path, {redirect: 'manual'});
}

// Minimal well-formedness check: every tag closes in order, attributes are
// quoted, and every & starts a predefined or numeric entity.
function assertWellFormedXml(xml) {
  const body = xml.replace(/^<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(body.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, ''), /&/, 'every & is escaped');
  const stack = [];
  for (const [, close, name, attrs, selfClose] of body.matchAll(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g)) {
    if (close) assert.equal(stack.pop(), name, `</${name}> closes the open element`);
    else if (!selfClose) stack.push(name);
    void attrs;
  }
  assert.deepEqual(stack, [], 'every element is closed');
  assert.equal(body.replace(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>/g, '').includes('<'), false, 'no malformed tags');
}

function blogSources() {
  const out = [];
  const walk = dir => {
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(?:jpe?g|png)$/i.test(entry.name)) out.push('/' + path.slice(docs.length + 1).split('\\').join('/'));
    }
  };
  walk(join(docs, 'blog/images'));
  return out;
}

test('every blog JPEG/PNG has full-size and 640px WebP variants from npm run images', () => {
  const sources = blogSources();
  assert.ok(sources.length > 10);
  for (const src of sources) {
    const base = src.replace(/\.(?:jpe?g|png)$/i, '');
    const original = localImageSize(src);
    const full = localImageSize(`${base}.webp`);
    const small = localImageSize(`${base}-640.webp`);
    assert.ok(full && small, `${src} has WebP variants; run npm run images`);
    assert.deepEqual(full, original, `${base}.webp matches the original size`);
    assert.equal(small.width, Math.min(640, original.width), `${base}-640.webp is 640px wide`);
    assert.ok(Math.abs(small.height - Math.round(original.height * small.width / original.width)) <= 1, `${base}-640.webp keeps the aspect ratio`);
  }
});

test('images are wrapped in <picture> with WebP sources only when the variants exist', () => {
  assert.equal(webpSrcset(HERO), `${HERO.replace('.jpg', '-640.webp')} 640w, ${HERO.replace('.jpg', '.webp')} 1280w`);
  assert.equal(webpSrcset('/blog/images/missing/nope.jpg'), '');
  assert.equal(webpSrcset('/x.png'), '');
  assert.equal(webpSrcset('/blog/images/../index.jpg'), '');
  assert.equal(webpSrcset('https://example.com/blog/images/a.jpg'), '');

  const withWebp = renderMarkdown(`![Alt text](${HERO})`);
  assert.ok(withWebp.includes(`<picture><source type="image/webp" srcset="${webpSrcset(HERO)}" sizes="(max-width: 800px) 100vw, 760px"><img src="${HERO}" alt="Alt text" width="1280" height="720" loading="lazy" decoding="async"></picture>`), withWebp);

  assert.equal(renderMarkdown('![Alt](/x.png)'), '<p><img src="/x.png" alt="Alt" loading="lazy" decoding="async"></p>\n', 'no variants: today\'s plain <img>');
  assert.equal(renderMarkdown('![Alt](/blog/images/missing/nope.jpg)'), '<p><img src="/blog/images/missing/nope.jpg" alt="Alt" loading="lazy" decoding="async"></p>\n');
});

const post = (slug, cover, extra = '') => buildPost(`${slug}.md`, `---\ntitle: ${slug}\ndescription: Desc.\ndate: 2026-03-01\ncover: ${cover}\ncoverAlt: Cover alt\n${extra}---\n\nBody with ![Figure](${HERO}).\n`);

test('post cover, cards and hero preload use WebP when available and the JPEG otherwise', () => {
  const withWebp = post('with-webp', HERO);
  const noWebp = post('no-webp', '/icon.png');
  const html = renderPost(withWebp, [withWebp, noWebp]);
  const srcset = webpSrcset(HERO);
  const head = html.slice(0, html.indexOf('</head>'));
  assert.ok(html.includes(`<figure class="post-cover"><picture><source type="image/webp" srcset="${srcset}" sizes="(max-width: 720px) 100vw, 760px"><img src="${HERO}" alt="Cover alt" width="1280" height="720" fetchpriority="high" decoding="async"></picture></figure>`));
  assert.ok(head.includes(`<link rel="preload" as="image" href="${HERO}" imagesrcset="${srcset}" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`));
  assert.ok(head.includes(`<meta property="og:image" content="https://aurasolve.io${HERO}">`), 'og:image stays the JPEG');
  assert.ok(head.includes(`<meta name="twitter:image" content="https://aurasolve.io${HERO}">`), 'twitter:image stays the JPEG');
  const posting = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1])).find(entry => entry['@type'] === 'BlogPosting');
  assert.deepEqual(posting.image, [`https://aurasolve.io${HERO}`], 'JSON-LD image stays the JPEG');
  assert.ok(html.includes('<div class="post-card-art"><img src="/icon.png"'), 'related card without variants keeps the plain <img>');

  const plain = renderPost(noWebp, [noWebp]);
  assert.ok(plain.includes('<figure class="post-cover"><img src="/icon.png" alt="Cover alt"'), 'cover without variants keeps the plain <img>');
  assert.ok(plain.includes('<link rel="preload" as="image" href="/icon.png" fetchpriority="high">'), 'preload without variants is unchanged');

  const home = renderLatestSection([withWebp]);
  assert.ok(home.includes(`<div class="post-card-art"><picture><source type="image/webp" srcset="${srcset}" sizes="(max-width: 720px) 100vw, 420px"><img src="${HERO}" alt="Cover alt" width="1280" height="720" sizes="(max-width: 720px) 100vw, 420px" loading="lazy" decoding="async"></picture></div>`));
});

test('sitemap lists cover and in-body images for indexable posts only, as well-formed XML', async () => {
  const indexable = buildPost('img-post.md', `---\ntitle: Img\ndescription: Desc.\ndate: 2026-03-01\ncover: ${HERO}\ncoverAlt: Cover\n---\n\n![A](${HERO}) ![B](/blog/images/x/a.png?w=1&h=2)\n`);
  const sample = post('sample-img', '/blog/images/og-default.png', 'sample: true\n');
  const crossPost = post('cross-img', '/blog/images/og-default.png', 'canonical: https://example.com/a\n');
  const xml = await renderSitemap([indexable, sample, crossPost], [{path: '/canvas-quiz-helper', lastmod: '2026-01-01', priority: '0.8'}]);
  assertWellFormedXml(xml);
  assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9" xmlns:image="http:\/\/www\.google\.com\/schemas\/sitemap-image\/1\.1">/);
  assert.equal(xml.split('xmlns:image=').length, 2, 'one image namespace');
  const block = xml.slice(xml.indexOf('<loc>https://aurasolve.io/blog/img-post</loc>'));
  const entry = block.slice(0, block.indexOf('</url>'));
  assert.deepEqual([...entry.matchAll(/<image:loc>([^<]+)<\/image:loc>/g)].map(match => match[1]), [
    `https://aurasolve.io${HERO}`,
    'https://aurasolve.io/blog/images/x/a.png?w=1&amp;h=2',
  ], 'cover first, each image once, & escaped once');
  assert.doesNotMatch(xml, /sample-img|cross-img|og-default/, 'non-indexable posts add no URLs or images');
  assert.doesNotMatch(xml.slice(xml.indexOf('/canvas-quiz-helper</loc>'), xml.indexOf('/blog</loc>')), /image:image/, 'pages without images get no image entries');
});

test('served pages render with WebP sources that resolve, and /sitemap.xml has image entries', async t => {
  const get = await start(t);
  const sitemap = await get('/sitemap.xml');
  assert.equal(sitemap.status, 200);
  const xml = await sitemap.text();
  assertWellFormedXml(xml);
  assert.ok(xml.includes(`<image:loc>https://aurasolve.io${HERO}</image:loc>`));
  assert.doesNotMatch(xml, /<loc>https:\/\/aurasolve\.io\/tools\/[^<]+<\/loc>/, '/tools/* pages stay out of the sitemap');
  for (const image of xml.matchAll(/<image:loc>https:\/\/aurasolve\.io([^<]+)<\/image:loc>/g)) {
    assert.ok(localImageSize(image[1].replace(/&amp;/g, '&')), `${image[1]} exists in docs/`);
  }

  for (const path of ['/blog/can-google-forms-detect-ai', '/blog', '/']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    const pictures = (html.match(/<picture>[\s\S]*?<\/picture>/g) || []).filter(picture => !picture.includes(' media="'));
    assert.ok(pictures.length, `${path} uses <picture>`);
    for (const picture of pictures) {
      assert.match(picture, /^<picture><source type="image\/webp" srcset="[^"]+" sizes="[^"]+"><img src="[^"]+\.(?:jpe?g|png)(?:\?v=\d+)?"[^>]* alt="[^"]*" width="\d+" height="\d+"[^>]*><\/picture>$/, picture);
    }
    const urls = new Set(pictures.flatMap(picture => /srcset="([^"]+)"/.exec(picture)[1].split(', ').map(item => item.split(' ')[0])));
    for (const url of [...urls].slice(0, 6)) {
      const image = await get(url);
      assert.equal(image.status, 200, url);
      assert.equal(image.headers.get('content-type'), 'image/webp', url);
      await image.arrayBuffer();
    }
  }
});
