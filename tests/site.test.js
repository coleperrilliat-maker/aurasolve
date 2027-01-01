import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {gunzipSync, brotliDecompressSync} from 'node:zlib';
import {createServer} from '../server/index.js';
import {imageSize, localImageSize, buildPost} from '../server/blog.js';

async function start(t) {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return (path, headers = {}) => fetch(base + path, {redirect: 'manual', headers});
}
const jsonLd = html => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1]));
const tag = (html, pattern) => (html.match(pattern) || [])[1];

test('homepage has its SEO title, share tags, valid structured data and the latest blog posts', async t => {
  const get = await start(t);
  const html = await (await get('/')).text();
  const title = 'AuraSolve (Aura Solve): AI Homework Helper for Canvas, Google Forms &amp; MyLab';
  assert.ok(html.includes(`<title>${title}</title>`));
  assert.ok(html.includes(`<meta property="og:title" content="${title}">`));
  assert.ok(html.includes(`<meta name="twitter:title" content="${title}">`));
  assert.ok(html.includes('<meta property="og:image" content="https://aurasolve.io/og-image.jpg">'));
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  for (const img of html.match(/<img\b[^>]*>/g)) assert.match(img, /width="\d+" height="\d+"/, img);

  const graph = jsonLd(html).flatMap(entry => entry['@graph'] || [entry]);
  const app = graph.find(entry => entry['@type'] === 'SoftwareApplication');
  assert.ok(graph.some(entry => entry['@type'] === 'Organization'));
  assert.equal(app.name, 'AuraSolve');
  assert.match(app.installUrl, /^https:\/\/chromewebstore\.google\.com\/detail\/aurasolve\//);
  assert.deepEqual(app.offers.map(offer => [offer.name, offer.price, offer.priceCurrency]), [['Free', '0', 'USD'], ['Pro', '8.99', 'USD']]);
  assert.ok(!('aggregateRating' in app) && !('review' in app), 'no invented ratings');

  assert.doesNotMatch(html, /<!-- blog:latest -->/);
  assert.match(html, /<section class="home-blog"[\s\S]*href="\/blog\/view-canvas-quiz-answers-after-submitting"[\s\S]*href="\/blog\/canvas-practice-quiz"[\s\S]*href="\/blog\/wizard-quiz-solver"[\s\S]*href="\/blog">All posts/);
  const og = await readFile(new URL('../docs/og-image.jpg', import.meta.url));
  assert.deepEqual(imageSize(og), {width: 1200, height: 630});
});

test('homepage FAQPage JSON-LD matches the visible FAQ word for word and leaves out pricing questions', async t => {
  const get = await start(t);
  const res = await get('/');
  assert.equal(res.status, 200);
  const html = await res.text();
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(match => match[1]);
  for (const block of blocks) assert.doesNotThrow(() => JSON.parse(block), 'every JSON-LD block is valid JSON');
  assert.doesNotMatch(html, /<!-- home:faq-schema -->/);

  const text = value => value.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const section = html.match(/<section class="faq" id="faq">([\s\S]*?)<\/section>/)[1];
  const visible = [...section.matchAll(/<summary>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/g)].map(match => ({question: text(match[1]), answer: text(match[2])}));
  assert.equal(visible.length, 10);

  const faqPages = blocks.map(block => JSON.parse(block)).flatMap(entry => entry['@graph'] || [entry]).filter(entry => entry['@type'] === 'FAQPage');
  assert.equal(faqPages.length, 1);
  const questions = faqPages[0].mainEntity;
  assert.equal(questions.length, 8);
  for (const entry of questions) {
    assert.equal(entry['@type'], 'Question');
    assert.equal(entry.acceptedAnswer['@type'], 'Answer');
    const match = visible.find(item => item.question === entry.name);
    assert.ok(match, `schema question "${entry.name}" is a visible <summary> in #faq`);
    assert.equal(entry.acceptedAnswer.text, match.answer, `answer to "${entry.name}" matches the visible answer`);
  }
  const names = questions.map(entry => entry.name);
  for (const pricing of ['Is AuraSolve free?', 'How do I cancel?']) {
    assert.ok(visible.some(item => item.question === pricing), `"${pricing}" is still on the page`);
    assert.ok(!names.includes(pricing), `"${pricing}" stays out of the schema`);
  }
  assert.deepEqual(names, visible.map(item => item.question).filter(name => !['Is AuraSolve free?', 'How do I cancel?'].includes(name)));
  assert.doesNotMatch(JSON.stringify(faqPages[0]), /\$\d|subscription|charged/i, 'no price or billing wording in the FAQ schema');
});

test('the "Aura Solve" spelling is in the homepage title, structured data, brand line and every footer', async t => {
  const get = await start(t);
  const store = 'https://chromewebstore.google.com/detail/aurasolve/fmmkeamfcjpnmjcbgmmofejajeeogncm';
  const names = ['Aura Solve', 'AuraSolve AI', 'aurasolve'];
  const html = await (await get('/')).text();
  assert.match(tag(html, /<title>([^<]+)<\/title>/), /Aura Solve/);
  assert.match(html, /<meta property="og:title" content="[^"]*Aura Solve[^"]*">/);
  assert.match(html, /<meta name="twitter:title" content="[^"]*Aura Solve[^"]*">/);
  assert.ok(html.includes('<meta name="description" content="Chrome extension that fills in answers and shows the steps on Canvas quizzes, Google Forms, and Pearson MyLab. No card required to start.">'), 'meta description unchanged');
  const graph = jsonLd(html).flatMap(entry => entry['@graph'] || [entry]);
  const org = graph.find(entry => entry['@type'] === 'Organization');
  const site = graph.find(entry => entry['@type'] === 'WebSite');
  assert.deepEqual(org.alternateName, names);
  assert.deepEqual(org.sameAs, [store]);
  assert.deepEqual(site.alternateName, names);
  assert.equal(site.name, 'AuraSolve');
  assert.equal(site.url, 'https://aurasolve.io/');
  const brandLine = 'AuraSolve (Aura Solve) is a free Chrome extension that gives step-by-step answers for Canvas quizzes, Google Forms and MyLab.';
  assert.ok(html.indexOf(brandLine) > html.indexOf('<section class="hero">') && html.indexOf(brandLine) < html.indexOf('<section class="schools"'), 'brand line sits right under the hero');

  const footerLine = '<span>AuraSolve, also searched as Aura Solve. © 2026 aurasolve.io</span>';
  for (const path of ['/', '/privacy', '/terms', '/blog', '/blog/canvas-classic-vs-new-quizzes', '/canvas-quiz-helper', '/compare/solvely', '/tools', '/tools/ai-math-solver', '/no-such-page']) {
    const page = await (await get(path)).text();
    const from = page.indexOf('<footer class="footer">');
    const footer = page.slice(from, page.indexOf('</footer>', from));
    assert.ok(footer.includes(footerLine), `${path} footer`);
    assert.doesNotMatch(footer, /© \d{4} AuraSolve\./, `${path} has no old copyright line`);
  }

  for (const path of ['/blog', '/blog/canvas-classic-vs-new-quizzes', '/canvas-quiz-helper']) {
    const nodes = jsonLd(await (await get(path)).text());
    const publishers = nodes.map(node => node.publisher).filter(Boolean);
    assert.ok(publishers.length, `${path} has a publisher`);
    for (const publisher of publishers) {
      assert.deepEqual(publisher.alternateName, names, `${path} publisher`);
      assert.deepEqual(publisher.sameAs, [store], `${path} publisher sameAs`);
    }
  }
  const page = jsonLd(await (await get('/canvas-quiz-helper')).text()).find(node => node['@type'] === 'WebPage');
  assert.deepEqual(page.isPartOf, {'@type': 'WebSite', name: 'AuraSolve', alternateName: names, url: 'https://aurasolve.io/'});
});

test('content templates, the homepage and /install ship a sticky install bar; login and account pages do not', async t => {
  const get = await start(t);
  const analytics = await readFile(new URL('../docs/analytics.js', import.meta.url), 'utf8');
  assert.match(analytics, /\.install-bar/);

  const reference = await (await get('/blog')).text();
  const blogCss = reference.match(/href="\/blog\.css\?v=(\d+)"/)[1];
  const barJs = reference.match(/src="\/install-bar\.js\?v=(\d+)"/)[1];

  for (const path of ['/', '/install', '/blog/aurasolve-vs-cheatmate', '/canvas-quiz-helper', '/compare/solvely', '/blog', '/compare', '/tools']) {
    const html = await (await get(path)).text();
    assert.equal((html.match(/id="install-bar"/g) || []).length, 1, `${path} has one install bar`);
    // docs/index.html and install.html pin their own blog.css version, bumped separately.
    const css = ['/', '/install'].includes(path) ? '\\d+' : blogCss;
    assert.match(html, new RegExp(`href="/?blog\\.css\\?v=${css}"`), `${path} loads the current blog.css`);
    assert.match(html, new RegExp(`src="/install-bar\\.js\\?v=${barJs}"`), `${path} loads the current install-bar.js`);
    assert.match(html, /<aside class="install-bar" id="install-bar"[^>]*aria-label="Add AuraSolve to Chrome"/, path);
    assert.match(html, new RegExp(`class="install-bar"[\\s\\S]*?href="${'https://chromewebstore.google.com/detail/aurasolve/fmmkeamfcjpnmjcbgmmofejajeeogncm'}"[^>]*target="_blank"[^>]*rel="noopener"[\\s\\S]*?Add to Chrome`), path);
    assert.match(html, /id="install-bar-close"[^>]*aria-label="Dismiss"/, path);
    assert.match(html, /No card required/, path);
    assert.match(html, /<script src="\/install-bar\.js\?v=\d+" defer><\/script>/, path);
    assert.match(html, /<script type="application\/ld\+json">/, `${path} keeps JSON-LD`);
  }

  for (const path of ['/login', '/account']) {
    const html = await (await get(path)).text();
    assert.doesNotMatch(html, /class="install-bar"/, path);
    assert.doesNotMatch(html, /install-bar\.js/, path);
  }

  const script = await get('/install-bar.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type'), /javascript/);
  assert.match(await script.text(), /aura_install_bar_dismissed/);
});

test('the CSP lets GA4 send hits and is otherwise unchanged', async t => {
  const get = await start(t);
  const csp = (await get('/')).headers.get('content-security-policy');
  const connect = csp.split(';').map(part => part.trim()).find(part => part.startsWith('connect-src'));
  for (const host of ['https://*.google-analytics.com', 'https://analytics.google.com', 'https://*.analytics.google.com', 'https://*.googletagmanager.com', 'https://stats.g.doubleclick.net', 'https://www.google.com']) assert.ok(connect.split(' ').includes(host), host);
  assert.match(csp, /default-src 'self'; script-src 'self' https:\/\/www\.googletagmanager\.com; style-src 'self' https:\/\/fonts\.googleapis\.com;/);
  assert.match(csp, /frame-ancestors 'none'; base-uri 'self'; form-action 'self' https:\/\/checkout\.stripe\.com https:\/\/billing\.stripe\.com$/);
});

test('marketing pages have one URL each and unknown pages get an HTML 404', async t => {
  const get = await start(t);
  for (const [from, to] of [['/index.html', '/'], ['/terms.html', '/terms'], ['/privacy/', '/privacy'], ['/install.html?ref=x', '/install?ref=x']]) {
    const res = await get(from);
    assert.equal(res.status, 301, from);
    assert.equal(res.headers.get('location'), to, from);
  }
  const www = await get('/blog?tag=x', {'x-forwarded-host': 'www.aurasolve.io'});
  assert.equal(www.status, 301);
  assert.equal(www.headers.get('location'), 'https://aurasolve.io/blog?tag=x');
  const http = await get('/terms', {'x-forwarded-host': 'aurasolve.io', 'x-forwarded-proto': 'http'});
  assert.equal(http.headers.get('location'), 'https://aurasolve.io/terms');
  assert.equal((await get('/login', {'x-forwarded-host': 'www.aurasolve.io'})).status, 200, 'sign-in pages are never redirected');
  assert.equal((await get('/terms', {'x-forwarded-host': 'aurasolve.io', 'x-forwarded-proto': 'https'})).status, 200);

  for (const path of ['/no-such-page', '/no-such-page.html']) {
    const res = await get(path);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(await res.text(), /<meta name="robots" content="noindex,follow">[\s\S]*couldn’t find that page/);
  }
  const api = await get('/api/v1/no-such-route');
  assert.equal(api.status, 404);
  assert.match(api.headers.get('content-type'), /application\/json/);
});

function rawGet(get, path, encoding) {
  return get('/').then(res => new Promise((resolve, reject) => {
    const url = new URL(path, res.url);
    http.get(url, {headers: {'accept-encoding': encoding}}, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({headers: response.headers, body: Buffer.concat(chunks)}));
    }).on('error', reject);
  }));
}

test('text responses are compressed and static files revalidate', async t => {
  const get = await start(t);
  const plain = await readFile(new URL('../docs/style.css', import.meta.url), 'utf8');
  const br = await rawGet(get, '/style.css', 'br');
  assert.equal(br.headers['content-encoding'], 'br');
  assert.match(br.headers.vary, /Accept-Encoding/);
  assert.equal(brotliDecompressSync(br.body).toString(), plain);
  const identity = await rawGet(get, '/style.css', 'identity');
  assert.equal(identity.headers['content-encoding'], undefined);
  assert.equal(identity.body.toString(), plain);
  const home = await rawGet(get, '/', 'gzip');
  assert.equal(home.headers['content-encoding'], 'gzip');
  assert.match(gunzipSync(home.body).toString(), /<section class="home-blog"/);
  const post = await rawGet(get, '/blog/aurasolve-vs-cheatmate', 'gzip, br');
  assert.equal(post.headers['content-encoding'], 'br');
  assert.match(brotliDecompressSync(post.body).toString(), /<h1>AuraSolve vs CheatMate/);

  const modified = (await get('/style.css')).headers.get('last-modified');
  assert.ok(modified);
  assert.equal((await get('/style.css', {'if-modified-since': modified})).status, 304);
  assert.match((await get('/icon.png')).headers.get('cache-control'), /max-age=86400/);
});

test('versioned CSS, JS and images are cached for a year; unversioned ones keep short caching', async t => {
  const get = await start(t);
  const immutable = 'public, max-age=31536000, immutable';
  for (const path of ['/style.css?v=80', '/blog.css?v=10', '/nav.js?v=4', '/icon.png?v=3']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get('cache-control'), immutable, path);
  }
  const modified = (await get('/style.css?v=80')).headers.get('last-modified');
  const notModified = await get('/style.css?v=80', {'if-modified-since': modified});
  assert.equal(notModified.status, 304);
  assert.equal(notModified.headers.get('cache-control'), immutable);

  for (const path of ['/style.css', '/nav.js']) assert.equal((await get(path)).headers.get('cache-control'), 'public, max-age=300', path);
  assert.match((await get('/icon.png')).headers.get('cache-control'), /max-age=86400/);
  for (const path of ['/style.css?v=abc', '/icon.png?v=abc']) assert.doesNotMatch((await get(path)).headers.get('cache-control'), /immutable/, path);
});

test('homepage images are versioned so they get the year-long cache, and the hero preload is the video poster', async t => {
  const get = await start(t);
  const html = await (await get('/')).text();
  const urls = new Set();
  for (const match of html.matchAll(/\b(?:src|poster)="([^"]+)"/g)) urls.add(match[1]);
  for (const match of html.matchAll(/\bsrcset="([^"]+)"/g)) for (const item of match[1].split(', ')) urls.add(item.split(' ')[0]);
  const images = [...urls].filter(url => !/^(?:https?:)?\/\/|^\/blog\//.test(url) && /\.(?:jpe?g|png|webp)(?:\?|$)/.test(url));
  assert.ok(images.length > 40);
  for (const url of images) {
    assert.match(url, /\?v=\d+$/, url);
    const res = await get(url.startsWith('/') ? url : `/${url}`);
    assert.equal(res.status, 200, url);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable', url);
    await res.arrayBuffer();
  }
  const poster = html.match(/<video id="demo-video"[^>]* poster="([^"]+)"/)[1];
  assert.ok(html.includes(`<link rel="preload" as="image" href="${poster}" type="image/webp" fetchpriority="high">`), 'the preloaded image is the poster the video shows');
});

test('static sitemap pages let search engines show large image previews', async t => {
  const get = await start(t);
  for (const path of ['/', '/install', '/privacy', '/terms']) {
    const html = await (await get(path)).text();
    assert.equal((html.match(/<meta name="robots"/g) || []).length, 1, path);
    assert.ok(html.includes('<meta name="robots" content="index,follow,max-image-preview:large">'), path);
  }
});

test('blog images carry their size so anchor links land in the right place', async t => {
  assert.deepEqual(localImageSize('/blog/images/og-default.png'), {width: 1200, height: 630});
  assert.deepEqual(localImageSize('/logos/mit.webp'), {width: 453, height: 80});
  assert.deepEqual(localImageSize('/blog/images/aurasolve-vs-cheatmate/pricing-transparency.jpg'), {width: 1280, height: 720});
  assert.equal(localImageSize('/../package.json'), null);
  const post = buildPost('sized.md', '---\ntitle: T\ndescription: D\ndate: 2026-01-05\n---\n\n![Alt](/blog/images/og-default.png)\n');
  assert.match(post.html, /<img src="\/blog\/images\/og-default.png" alt="Alt" width="1200" height="630" loading="lazy" decoding="async">/);

  const get = await start(t);
  const html = await (await get('/blog/aurasolve-vs-cheatmate')).text();
  for (const img of html.match(/<img\b[^>]*>/g)) assert.match(img, /width="\d+" height="\d+"/, img);
  const install = html.indexOf('class="post-install"');
  assert.ok(install > 0 && install < html.indexOf('class="prose"'), 'install call to action sits above the article');
  assert.match(html.slice(install, install + 800), /href="https:\/\/chromewebstore\.google\.com\/detail\/aurasolve\/[a-z]+"[^>]*>.*Add to Chrome/s);
});

test('public pages share one nav.js version, defer their scripts, size their share image once and preload blog covers', async t => {
  const get = await start(t);
  const home = await (await get('/')).text();
  const nav = home.match(/<script type="module" src="\/?nav\.js\?v=(\d+)"><\/script>/)[1];
  assert.match(home, /<script src="script\.js\?v=\d+" defer><\/script>/, 'homepage script.js is deferred');
  assert.ok(home.includes('<link rel="preload" as="video" href="demos/forms.mp4" type="video/mp4">'), 'homepage keeps its video preload');

  const paths = ['/', '/install', '/privacy', '/terms', '/blog', '/blog/aurasolve-vs-cheatmate', '/blog/question-ai-extension', '/blog/best-ai-quiz-solver-extensions', '/canvas-quiz-helper', '/compare', '/compare/solvely', '/tools', '/tools/ai-math-solver', '/no-such-page'];
  for (const path of paths) {
    const html = await (await get(path)).text();
    const head = html.slice(0, html.indexOf('</head>'));
    assert.deepEqual([...html.matchAll(/src="\/?nav\.js\?v=(\d+)"/g)].map(match => match[1]), [nav], `${path} loads nav.js?v=${nav} once`);
    assert.match(html, /<script src="\/?analytics\.js\?v=\d+" defer><\/script>/, `${path} defers analytics.js`);
    for (const script of html.match(/<script\b[^>]*\bsrc="[^"]+"[^>]*>/g)) assert.match(script, /\b(defer|async)\b|type="module"/, `${path} ${script} is not render-blocking`);
    for (const name of ['og:image:width', 'og:image:height']) assert.equal(head.split(`property="${name}"`).length, 2, `${path} has one ${name}`);
    for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => JSON.parse(block[1]), `${path} JSON-LD is valid`);

    const hero = path === '/blog'
      ? html.match(/<li class="post-card is-featured">[\s\S]*?<img src="([^"]+)"[^>]*fetchpriority="high"/)?.[1]
      : html.match(/<figure class="post-cover">(?:<picture>[\s\S]*?)?<img src="([^"]+)"/)?.[1];
    const preloads = [...head.matchAll(/<link rel="preload" as="image" href="([^"]+)"[^>]* fetchpriority="high">/g)].map(match => match[1]);
    if (path.startsWith('/blog')) {
      assert.ok(hero, `${path} has a hero cover`);
      assert.deepEqual(preloads, [hero], `${path} preloads its hero cover`);
    } else if (path !== '/') {
      assert.deepEqual(preloads, [], `${path} preloads no image`);
    }
  }
});
