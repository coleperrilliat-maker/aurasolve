import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {cp, mkdtemp, readFile, rm, writeFile, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from '../server/index.js';
import {buildPage, hubItems, loadPages, relatedLinks, renderPage, validateCatalog} from '../server/pages.js';
import {visiblePosts} from '../server/blog.js';

const pagesDir = fileURLToPath(new URL('../content/pages/', import.meta.url));
const catalog = JSON.parse(await readFile(join(pagesDir, 'catalog.json'), 'utf8'));
const served = catalog.pages.filter(entry => entry.template !== 'link');
const STORE = 'https://chromewebstore.google.com/detail/aurasolve/fmmkeamfcjpnmjcbgmmofejajeeogncm';
const KEYWORD_PAGES = ['/canvas-quiz-helper', '/google-forms-answer-extension', '/mylab-answers', '/ai-homework-helper', '/quiz-solver-extension'];
const COMPARE_PAGES = ['/compare/cheatbro', '/compare/solvely', '/compare/apex-vision'];
const DEMO_PAGES = {'/canvas-quiz-helper': 'canvas', '/google-forms-answer-extension': 'forms', '/mylab-answers': 'pearson', '/ai-homework-helper': 'forms', '/quiz-solver-extension': 'forms', '/compare/cheatbro': 'forms', '/compare/solvely': 'forms', '/compare/apex-vision': 'forms'};
const POSTER_SIZES = {forms: [1280, 720], canvas: [1280, 746], pearson: [1280, 712]};
const TOOL_PAGES = ['ai-math-solver', 'physics-ai-solver', 'chemistry-ai-solver', 'biology-ai-solver', 'statistics-ai-solver', 'ai-homework-helper', 'google-forms-answer-helper', 'mylab-math-help'].map(slug => `/tools/${slug}`);

async function start(t) {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return (path, headers = {}) => fetch(base + path, {redirect: 'manual', headers});
}
const jsonLd = html => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1]));
const tag = (html, pattern) => (html.match(pattern) || [])[1];
const sitemapLocs = xml => [...xml.matchAll(/<loc>https:\/\/aurasolve\.io([^<]*)<\/loc>/g)].map(match => match[1]);

test('the catalog and every page copy file are valid', () => {
  const {errors, pages} = loadPages(pagesDir);
  assert.deepEqual(errors, []);
  assert.deepEqual(pages.map(page => page.path), served.map(entry => entry.path));
  for (const path of [...KEYWORD_PAGES, ...COMPARE_PAGES, ...TOOL_PAGES, '/tools', '/compare']) assert.ok(served.some(entry => entry.path === path), path);
  assert.ok(!served.some(entry => entry.path === '/compare/cheatmate'), 'no separate CheatMate comparison page');
});

test('catalog and copy mistakes fail with a message an editor can act on', () => {
  const base = {categories: [{id: 'guides', title: 'Guides', description: 'D'}], pages: [{path: '/a-page', template: 'landing', category: 'guides', title: 'T', description: 'D'}]};
  assert.deepEqual(validateCatalog(base).errors, []);
  const broken = (change, message) => {
    const copy = structuredClone(base);
    change(copy.pages[0], copy);
    assert.ok(validateCatalog(copy).errors.some(error => message.test(error)), message);
  };
  broken(page => { page.path = '/Bad_Path'; }, /"path" must look like/);
  broken(page => { page.template = 'other'; }, /"template" must be one of/);
  broken(page => { page.category = 'nope'; }, /"category" must be one of/);
  broken(page => { page.indexable = 'no'; }, /"indexable" must be true or false/);
  broken(page => { page.tittle = 'x'; }, /unknown field "tittle"/);
  broken((page, copy) => { copy.pages.push({...page}); }, /listed more than once/);
  broken(page => { page.template = 'tool'; }, /tool pages live under \/tools\//);

  const entry = {path: '/a-page', template: 'landing'};
  const front = 'title: T\nseo_title: S\nmeta_description: D\ncanonical_url: "https://aurasolve.io/a-page"';
  const page = buildPage(entry, `---\n${front}\n---\n# Heading\n\nIntro **line**.\n\n## Frequently asked questions\n\n### Q?\nA.\n`);
  assert.equal(page.introHtml, 'Intro <strong>line</strong>.');
  assert.deepEqual(page.faq, [{question: 'Q?', answer: 'A.'}]);
  assert.throws(() => buildPage(entry, `---\n${front.replace('/a-page"', '/other"')}\n---\n# H\n\nI.\n`), /"canonical_url" must be https:\/\/aurasolve.io\/a-page/);
  assert.throws(() => buildPage(entry, `---\n${front}\n---\nNo heading.\n`), /must start with one "# " heading/);
  assert.throws(() => buildPage(entry, `---\n${front}\n---\n# H\n\nI.\n\n# Again\n`), /use "# " only once/);
  assert.throws(() => buildPage(entry, `---\n${front}\nlayot: x\n---\n# H\n\nI.\n`), /unknown field "layot"/);
  assert.throws(() => buildPage({path: '/hub', template: 'hub'}, `---\n${front.replace('/a-page"', '/hub"')}\n---\n# H\n\nI.\n`), /<!-- catalog --> marker/);
});

test('every new page returns 200 with unique SEO tags, valid JSON-LD and the Add to Chrome CTA', async t => {
  const get = await start(t);
  const seen = {title: new Map(), description: new Map(), canonical: new Map()};
  for (const {path} of served) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('content-type'), /text\/html/, path);
    assert.match(res.headers.get('content-security-policy'), /default-src 'self'/, path);
    const html = await res.text();
    const title = tag(html, /<title>([^<]+)<\/title>/);
    const description = tag(html, /<meta name="description" content="([^"]+)">/);
    const canonical = tag(html, /<link rel="canonical" href="([^"]+)">/);
    assert.equal(canonical, `https://aurasolve.io${path}`, path);
    for (const [key, value] of Object.entries({title, description, canonical})) {
      assert.ok(value, `${path} ${key}`);
      assert.ok(!seen[key].has(value), `${path} repeats the ${key} of ${seen[key].get(value)}`);
      seen[key].set(value, path);
    }
    assert.ok(title.length <= 60, `${path} title is ${title.length} characters`);
    assert.ok(description.length >= 110 && description.length <= 165, `${path} description is ${description.length} characters`);
    const shareImage = DEMO_PAGES[path] ? `https://aurasolve.io/demos/posters/${DEMO_PAGES[path]}.jpg` : 'https://aurasolve.io/og-image.jpg';
    for (const share of [
      `<meta property="og:url" content="${canonical}">`,
      `<meta property="og:image" content="${shareImage}">`,
      `<meta property="og:image:width" content="${DEMO_PAGES[path] ? 1280 : 1200}">`,
      '<meta name="twitter:card" content="summary_large_image">',
      `<meta name="twitter:image" content="${shareImage}">`,
    ]) assert.ok(html.includes(share), `${path} ${share}`);
    assert.match(html, /<meta property="og:title" content="[^"]+">/);
    assert.match(html, /<meta name="twitter:description" content="[^"]+">/);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${path} has one H1`);
    for (const img of html.match(/<img\b[^>]*>/g)) assert.match(img, /width="\d+" height="\d+"/, `${path} ${img}`);
    assert.ok(html.includes(`href="${STORE}"`) && />[^<]*Add to Chrome<\/a>/.test(html), `${path} links to the Chrome Web Store`);
    assert.match(html, /<aside class="install-bar" id="install-bar"/, `${path} has the sticky install bar`);
    assert.match(html, /<script src="\/install-bar\.js\?v=\d+" defer><\/script>/, `${path} loads the install-bar script`);
    assert.match(html, /<script src="\/analytics.js\?v=\d+" defer><\/script>/, `${path} loads GA4`);
    assert.equal((html.match(/property="og:image:width"/g) || []).length, 1, `${path} has one og:image:width`);
    assert.equal((html.match(/property="og:image:height"/g) || []).length, 1, `${path} has one og:image:height`);
    assert.doesNotMatch(html, /<link rel="preload" as="image"/, `${path} has no hero image to preload`);
    assert.match(html, /<nav class="footer-links"[^>]*>[\s\S]*href="\/tools"[\s\S]*href="\/compare"/, `${path} footer links the hubs`);

    const ld = jsonLd(html);
    const types = ld.map(entry => entry['@type']);
    const pageType = path === '/tools' || path === '/compare' ? 'CollectionPage' : 'WebPage';
    assert.ok(types.includes(pageType) && types.includes('BreadcrumbList'), `${path} ${types}`);
    const webPage = ld.find(entry => entry['@type'] === pageType);
    assert.equal(webPage.url, canonical);
    const crumbs = ld.find(entry => entry['@type'] === 'BreadcrumbList').itemListElement;
    assert.equal(crumbs[0].item, 'https://aurasolve.io/');
    assert.equal(crumbs.at(-1).item, canonical);
    const showsFaq = /<h2 id="frequently-asked-questions">/.test(html);
    assert.equal(types.includes('FAQPage'), showsFaq, `${path} has FAQPage only with a visible FAQ`);
    if (showsFaq) {
      const faq = ld.find(entry => entry['@type'] === 'FAQPage').mainEntity;
      assert.ok(faq.length >= 3 && faq.length <= 9, `${path} has ${faq.length} FAQ questions`);
      for (const question of faq) assert.ok(html.includes(`>${question.name.replace(/'/g, '&#39;').replace(/"/g, '&quot;')}</h3>`) || html.includes(question.name), `${path} shows "${question.name}"`);
    }
    assert.doesNotMatch(html, /12,000/, `${path} doesn't reuse the homepage's student count`);
  }
});

test('landing and comparison pages show their platform demo above the fold; hubs and tool pages do not', async t => {
  const get = await start(t);
  for (const [path, id] of Object.entries(DEMO_PAGES)) {
    const [width, height] = POSTER_SIZES[id];
    for (const file of [`${id}.jpg`, `${id}.webp`, `${id}-640.webp`]) await access(new URL(`../docs/demos/posters/${file}`, import.meta.url));
    await access(new URL(`../docs/demos/${id}.mp4`, import.meta.url));
    const html = await (await get(path)).text();
    assert.equal((html.match(/<figure class="page-demo"/g) || []).length, 1, `${path} has one demo figure`);
    const figure = html.match(/<figure class="page-demo"[\s\S]*?<\/figure>/)[0];
    assert.ok(html.indexOf('<aside class="post-install"') < html.indexOf('<figure class="page-demo"'), `${path} demo follows the install bar`);
    assert.ok(html.indexOf('<figure class="page-demo"') < html.indexOf('<div class="prose">'), `${path} demo comes before the prose`);
    assert.ok(figure.includes(`data-demo="${id}"`), `${path} shows the ${id} demo`);
    assert.ok(figure.includes(`<source type="image/webp" srcset="/demos/posters/${id}-640.webp?v=1 640w, /demos/posters/${id}.webp?v=1 1280w" sizes="`), `${path} WebP source`);
    const img = figure.match(/<img\b[^>]*>/)[0];
    assert.ok(img.includes(`src="/demos/posters/${id}.jpg?v=1"`), `${path} JPG fallback`);
    assert.ok(img.includes(`width="${width}" height="${height}"`), `${path} ${img}`);
    assert.match(img, /fetchpriority="high"/);
    assert.match(img, /decoding="async"/);
    assert.doesNotMatch(img, /loading=/, `${path} demo is not lazy-loaded`);
    assert.match(img, /alt="AuraSolve answering a [^"]+ in Chrome"/);
    assert.match(figure, new RegExp(`<button type="button" class="page-demo-play" data-demo-video="/demos/${id}\\.mp4" aria-label="[^"]+" hidden>`), `${path} play button`);
    assert.doesNotMatch(figure, /<video/, `${path} loads no video before the click`);
    assert.match(html, /<script src="\/page-demo\.js\?v=\d+" defer><\/script>/, `${path} loads page-demo.js`);
    assert.ok(html.includes(`<meta property="og:image:height" content="${height}">`), `${path} og:image:height`);

    const webPage = jsonLd(html).find(entry => entry['@type'] === 'WebPage');
    const image = {'@type': 'ImageObject', url: `https://aurasolve.io/demos/posters/${id}.jpg`, contentUrl: `https://aurasolve.io/demos/posters/${id}.jpg`, width, height};
    for (const key of ['primaryImageOfPage', 'image']) {
      assert.deepEqual({...webPage[key], caption: undefined}, {...image, caption: undefined}, `${path} ${key}`);
      assert.match(webPage[key].caption, /^AuraSolve answering/);
    }
  }
  for (const path of ['/tools', '/compare', ...TOOL_PAGES]) {
    const html = await (await get(path)).text();
    assert.doesNotMatch(html, /page-demo|\/demos\/posters\//, `${path} has no demo`);
    const webPage = jsonLd(html).find(entry => ['WebPage', 'CollectionPage'].includes(entry['@type']));
    assert.equal(webPage.primaryImageOfPage.url, 'https://aurasolve.io/og-image.jpg', `${path} keeps the generic image`);
    assert.equal(webPage.image, undefined, path);
  }
  const blogPost = await (await get('/blog/aurasolve-vs-cheatmate')).text();
  assert.doesNotMatch(blogPost, /page-demo/, 'blog posts have no demo figure');

  const xml = await (await get('/sitemap.xml')).text();
  const urlEntry = path => xml.slice(xml.indexOf(`<loc>https://aurasolve.io${path}</loc>`)).split('</url>')[0];
  for (const [path, id] of Object.entries(DEMO_PAGES)) assert.ok(urlEntry(path).includes(`<image:loc>https://aurasolve.io/demos/posters/${id}.jpg</image:loc>`), `${path} sitemap image`);
  for (const path of ['/tools', '/compare']) assert.doesNotMatch(urlEntry(path), /image:image/, `${path} sitemap entry has no image`);

  const valid = {categories: [{id: 'guides', title: 'Guides', description: 'D'}], pages: [{path: '/a-page', template: 'landing', category: 'guides', title: 'T', description: 'D', demo: 'pearson'}]};
  assert.deepEqual(validateCatalog(valid).errors, []);
  valid.pages[0].demo = 'moodle';
  assert.ok(validateCatalog(valid).errors.some(error => /"demo" is one of/.test(error)));
});

test('a catalog "demo" field overrides the platform inferred from the path', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aurasolve-pages-'));
  const previous = process.env.PAGES_CONTENT_DIR;
  t.after(async () => {
    if (previous === undefined) delete process.env.PAGES_CONTENT_DIR; else process.env.PAGES_CONTENT_DIR = previous;
    await rm(dir, {recursive: true, force: true});
  });
  await cp(pagesDir, dir, {recursive: true});
  const changed = structuredClone(catalog);
  changed.pages.find(entry => entry.path === '/compare/solvely').demo = 'canvas';
  await writeFile(join(dir, 'catalog.json'), JSON.stringify(changed));
  process.env.PAGES_CONTENT_DIR = dir;
  const get = await start(t);
  const html = await (await get('/compare/solvely')).text();
  assert.match(html, /<figure class="page-demo" data-demo="canvas">/);
  assert.ok(html.includes('<meta property="og:image" content="https://aurasolve.io/demos/posters/canvas.jpg">'));
});

test('keyword pages have 600-1000 words of copy, link each other, the homepage and the blog', async t => {
  const get = await start(t);
  const {pages} = loadPages(pagesDir);
  for (const path of KEYWORD_PAGES) {
    const page = pages.find(entry => entry.path === path);
    assert.ok(page.words >= 600 && page.words <= 1000, `${path} has ${page.words} words`);
    const html = await (await get(path)).text();
    for (const other of KEYWORD_PAGES.filter(entry => entry !== path)) assert.ok(html.includes(`href="${other}"`), `${path} links ${other}`);
    assert.match(html, /href="\/#(?:how|pricing|features|faq)"/, `${path} links the homepage`);
    assert.match(html, /href="\/blog\/[a-z0-9-]+"/, `${path} links a blog post`);
    assert.doesNotMatch(html, /solver above/i, `${path} doesn't point at a solver box that isn't there`);
  }
});

test('tool pages are noindex, out of the sitemap, and show the solve-on-your-quiz CTA in the solver slot', async t => {
  const get = await start(t);
  const xml = await (await get('/sitemap.xml')).text();
  const locs = sitemapLocs(xml);
  const overlap = {'/tools/ai-homework-helper': '/ai-homework-helper', '/tools/google-forms-answer-helper': '/google-forms-answer-extension', '/tools/mylab-math-help': '/mylab-answers'};
  for (const path of TOOL_PAGES) {
    assert.equal(catalog.pages.find(entry => entry.path === path).indexable, false, path);
    const html = await (await get(path)).text();
    assert.ok(html.includes('<meta name="robots" content="noindex, follow">'), path);
    assert.ok(!locs.includes(path), `${path} is not in the sitemap`);
    assert.match(html, /<section class="post-install solver-slot" id="solver" data-solver-slot="[a-z0-9-]+"[^>]*>[\s\S]*?Free plan: 10 questions a day, no card\.[\s\S]*?Add to Chrome<\/a>\s*<\/section>/, `${path} solver slot`);
    for (const banned of [/upload/i, /Daily limits may apply/, /press solve/i, /Paste your question/]) assert.doesNotMatch(html, banned, `${path} ${banned}`);
    if (overlap[path]) assert.ok(html.includes(`href="${overlap[path]}"`), `${path} links its keyword page ${overlap[path]}`);
  }
  const hub = await (await get('/tools')).text();
  assert.ok(hub.includes('<meta name="robots" content="index,follow,max-image-preview:large">'), 'the /tools hub stays indexable');
  for (const path of ['/tools', '/compare', ...KEYWORD_PAGES, ...COMPARE_PAGES]) {
    assert.ok(locs.includes(path), `${path} is in the sitemap`);
    assert.match(await (await get(path)).text(), /<meta name="robots" content="index,follow,max-image-preview:large">/, `${path} is indexable`);
  }
  assert.equal(new Set(locs).size, locs.length, 'no duplicate sitemap URLs');
  assert.equal(xml.match(/<urlset/g).length, 1);
  assert.ok(locs.includes('/blog/aurasolve-vs-cheatmate') && locs.includes('/terms'), 'blog and hand-written pages are kept');
});

test('flipping indexable in the catalog adds a tool page to the sitemap and drops noindex', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aurasolve-pages-'));
  const previous = process.env.PAGES_CONTENT_DIR;
  t.after(async () => {
    if (previous === undefined) delete process.env.PAGES_CONTENT_DIR; else process.env.PAGES_CONTENT_DIR = previous;
    await rm(dir, {recursive: true, force: true});
  });
  await cp(pagesDir, dir, {recursive: true});
  const flipped = structuredClone(catalog);
  flipped.pages.find(entry => entry.path === '/tools/ai-math-solver').indexable = true;
  await writeFile(join(dir, 'catalog.json'), JSON.stringify(flipped));
  process.env.PAGES_CONTENT_DIR = dir;
  const get = await start(t);
  const html = await (await get('/tools/ai-math-solver')).text();
  assert.ok(html.includes('<meta name="robots" content="index,follow,max-image-preview:large">'));
  assert.doesNotMatch(html, /noindex/);
  const locs = sitemapLocs(await (await get('/sitemap.xml')).text());
  assert.ok(locs.includes('/tools/ai-math-solver'));
  assert.ok(!locs.includes('/tools/physics-ai-solver'), 'other tool pages keep their own flag');
});

test('the /tools and /compare hubs are built from the catalog', async t => {
  const get = await start(t);
  const tools = await (await get('/tools')).text();
  for (const entry of catalog.pages.filter(entry => entry.template !== 'hub')) assert.ok(tools.includes(`<li class="tool-card"><a href="${entry.path}">`), `/tools lists ${entry.path}`);
  const compare = await (await get('/compare')).text();
  const cards = [...compare.slice(0, compare.indexOf('</article>')).matchAll(/<li class="tool-card"><a href="([^"]+)">/g)].map(match => match[1]);
  assert.deepEqual(cards, ['/blog/best-ai-quiz-solver-extensions', '/blog/aurasolve-vs-cheatmate', '/blog/aurasolve-vs-fastsolve', '/blog/ai-multiple-choice-solver-extension', '/blog/ai-extension-that-answers-questions-on-screen', '/blog/free-ai-quiz-solver-extension', '/blog/canvas-quiz-loader', '/blog/are-ai-homework-extensions-safe', ...COMPARE_PAGES]);
  assert.match(compare, /Prices checked December 2026\./);
  const table = compare.slice(compare.indexOf('<table>'), compare.indexOf('</table>'));
  for (const column of ['Free tier', 'Starting price', 'Platforms', 'Shows steps', 'Skip it if']) assert.ok(table.includes(`>${column}</th>`), column);
  for (const name of ['AuraSolve', 'CheatMate', 'CheatBro', 'Solvely', 'Apex Vision AI']) assert.match(table, new RegExp(`<td>(?:<strong>|<a href="[^"]+">)${name}`), `${name} row`);
  assert.ok(table.includes('<a href="/blog/aurasolve-vs-cheatmate">CheatMate</a>'), 'the CheatMate row links the blog comparison');
});

test('no page repeats the unsourced CheatMate price', async t => {
  const get = await start(t);
  for (const {path} of served) {
    const html = await (await get(path)).text();
    assert.doesNotMatch(html, /\$0\.99/, path);
    assert.doesNotMatch(html, /\$0\.99[^<]{0,40}first week|first week[^<]{0,40}\$0\.99/i, path);
    assert.doesNotMatch(html, /first week/i, path);
  }
});

function assertNoDailyNumber(html, path) {
  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
  assert.ok(prose.toLowerCase().includes('free daily allowance, no card'), `${path} table uses the free daily allowance wording`);
  assert.ok(html.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), `${path} closing call to action`);
  assert.doesNotMatch(prose + tag(html, /<p class="post-lead">([\s\S]*?)<\/p>/) + tag(html, /<meta name="description" content="([^"]+)">/), /10 (?:free )?(?:questions|a day)/i, `${path} copy no longer prints a daily number`);
  assert.doesNotMatch(JSON.stringify(jsonLd(html).find(entry => entry['@type'] === 'FAQPage')), /10 (?:free )?questions/i, `${path} FAQ schema no longer prints a daily number`);
  assert.doesNotMatch(html, /solver above/i, path);
}

test('/quiz-solver-extension serves the Dec 31 refresh and /compare/solvely its Dec 30 refresh', async t => {
  const get = await start(t);
  const refreshed = {
    '/quiz-solver-extension': {
      title: 'AI Quiz Solver Chrome Extension (Free): MCQ, Forms, MyLab',
      description: 'Free AI quiz solver Chrome extension with step-by-step answers and on-page auto-fill. A free daily allowance, no card needed. Re-checked Dec 31, 2026.',
      h1: 'AI Quiz Solver Chrome Extension: Free Daily Allowance, Auto-Fill &amp; Steps',
      sections: ['Why students pick AuraSolve (also searched as Aura Solve)', 'Multiple choice (QCM), multi-select and more', 'How it works in 3 steps', 'AuraSolve vs the alternatives', 'Frequently asked questions', 'Keep going', 'Start free'],
      faq: ['Is there a free AI quiz solver extension?', 'Does it solve multiple-choice (QCM) questions?', 'Is it an AI problem solver extension, or only for quizzes?', 'What platforms does the quiz solver extension support?', 'Does it work on Canvas New Quizzes?', 'Can AuraSolve be detected, and does it work on proctored exams?'],
      links: ['/blog/best-ai-quiz-solver-extensions', '/blog/ai-multiple-choice-solver-extension', '/blog/aurasolve-vs-fastsolve', '/blog/canvas-classic-vs-new-quizzes', '/compare/solvely', '/blog/question-ai-extension', '/blog/quizard-extension', '/canvas-quiz-helper'],
      modified: '2026-12-31',
    },
    '/compare/solvely': {
      title: 'Is Solvely AI Free? 2 Solves, Then $8.99/wk (2026)',
      description: 'Is Solvely AI free? Only 2 Starter solves, then a $3.99 intro week and $8.99/wk. AuraSolve gives a free daily allowance, no card needed. Compare both.',
      h1: 'AuraSolve vs Solvely (2026): Free Plan, Pricing, Which to Pick',
      sections: ['Is Solvely free? What each free plan gets you'],
      faq: ['Is Solvely free?', 'Is the Solvely extension safe? What data does it collect?', 'Does AuraSolve submit for me?'],
      links: ['/blog/best-ai-quiz-solver-extensions', '/blog/aurasolve-vs-fastsolve', '/blog/free-ai-quiz-solver-extension', '/blog/are-ai-homework-extensions-safe', '/canvas-quiz-helper'],
      modified: '2026-12-30',
    },
  };
  for (const [path, want] of Object.entries(refreshed)) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.equal(tag(html, /<title>([^<]+)<\/title>/), want.title, path);
    assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), want.description, path);
    assert.equal(tag(html, /<link rel="canonical" href="([^"]+)">/), `https://aurasolve.io${path}`, path);
    assert.equal(tag(html, /<h1>([^<]+)<\/h1>/), want.h1, path);
    for (const section of want.sections) assert.ok(html.includes(`>${section}</h2>`), `${path} has "${section}"`);
    assert.match(html, /Aura Solve/, `${path} keeps the spaced "Aura Solve" spelling`);
    const ld = jsonLd(html);
    assert.equal(ld.filter(entry => entry['@type'] === 'FAQPage').length, 1, `${path} has one FAQPage`);
    assert.equal(ld.filter(entry => entry['@type'] === 'WebPage').length, 1, `${path} has one WebPage`);
    assert.equal(ld.find(entry => entry['@type'] === 'WebPage').dateModified, want.modified, path);
    const questions = ld.find(entry => entry['@type'] === 'FAQPage').mainEntity.map(entry => entry.name);
    for (const question of want.faq) {
      assert.ok(questions.includes(question), `${path} FAQPage has "${question}"`);
      assert.ok(html.includes(`>${question.replace(/'/g, '&#39;')}</h3>`), `${path} shows "${question}"`);
    }
    for (const link of want.links) assert.ok(html.includes(`href="${link}"`), `${path} links ${link}`);
    if (path === '/quiz-solver-extension') assertNoDailyNumber(html, path);
    assert.doesNotMatch(html, /href="[^"]*\/compare-solvely"/, `${path} doesn't link the 404 /compare-solvely`);
  }
  const quiz = await (await get('/quiz-solver-extension')).text();
  const quizProse = quiz.slice(quiz.indexOf('<div class="prose">'), quiz.indexOf('</article>'));
  assert.ok(quizProse.includes('Reviews: <a href="/blog/answer-ai-extension">Answer AI extension comparison</a> · <a href="/blog/question-ai-extension">Question AI extension</a> · <a href="/blog/quizard-extension">Quizard extension</a>.'), 'links the Question AI and Quizard reviews');
  assert.ok(quizProse.indexOf('href="/blog/answer-ai-extension"') < quizProse.indexOf('href="/blog/question-ai-extension"'), 'Question AI link follows the Answer AI link');
  assert.deepEqual([...quizProse.matchAll(/<a href="\/canvas-quiz-helper">([^<]+)<\/a>/g)].map(match => match[1]), ['Canvas quiz solver']);
  assert.doesNotMatch(quizProse, />Canvas quiz helper</, 'the old "Canvas quiz helper" anchor is gone');
  const solvely = await (await get('/compare/solvely')).text();
  assert.ok(solvely.includes('$3.99 intro week, then $8.99/week; or $12.99/month billed monthly; or $67.99/year billed yearly'), 'comparison table shows Solvely\'s Dec 23 prices');
  assert.equal((await get('/compare-solvely')).status, 404, 'the route stays /compare/solvely');
  const xml = await (await get('/sitemap.xml')).text();
  for (const [path, want] of Object.entries(refreshed)) assert.match(xml, new RegExp(`<loc>https://aurasolve\\.io${path}</loc>\\s*<lastmod>${want.modified}</lastmod>`), `${path} sitemap lastmod`);
});

test('/mylab-answers and /blog/aurasolve-vs-cheatmate serve their latest refreshes', async t => {
  const get = await start(t);
  const refreshed = {
    '/mylab-answers': {
      title: 'Pearson MyLab and MyMathLab Answers With Steps | AuraSolve',
      description: 'MyMathLab and My Pearson Lab answers with steps, plus MyCompLab and MyITLab. AuraSolve works on MyLab practice pages. Free daily allowance, no card needed.',
      h1: 'Pearson MyLab and MyMathLab Answers With Steps',
      sections: ['MyMathLab homework answers, with the work shown', 'Works across MyLab courses: MyMathLab, MyCompLab, MyITLab and more', 'Looking for a Pearson auto answer extension?', 'Keep going', 'Start free'],
      faq: ['Is there a free plan?', 'Can I get My Pearson Lab and MyMathLab answers with AuraSolve?', 'Does AuraSolve work on MyCompLab, MyITLab or MyLabsPlus?', 'Does AuraSolve work on proctored exams or in LockDown Browser?', 'Is AuraSolve always right?'],
      links: ['/blog/can-pearson-mylab-detect-ai', '/blog/best-ai-quiz-solver-extensions', '/blog/ai-multiple-choice-solver-extension', '/blog/aurasolve-vs-cheatmate', '/blog/undetectable-google-forms-canvas-extensions', '/tools/mylab-math-help', '/tools/ai-math-solver', '/tools', '/compare', '/install', '/#pricing', '/#how', '/#features', '/#faq'],
      schema: 'WebPage',
      end: '</article>',
      modified: '2026-12-29',
    },
    '/blog/aurasolve-vs-cheatmate': {
      title: 'AuraSolve vs CheatMate (2026): Free Plan vs Hidden Price',
      description: 'AuraSolve vs CheatMate (Study Buddy, 2.4★ on Chrome Web Store). Compare pricing, platforms, and step-by-step help. Start free with AuraSolve, no card needed.',
      h1: 'AuraSolve vs CheatMate (2026): Pricing, Platforms, and Which One to Pick',
      sections: ['Keep reading', 'Start free with AuraSolve'],
      faq: ['Is there a free AuraSolve plan?', 'Is CheatMate free?', 'Is CheatMate the same as Study Buddy?', 'What are CheatMate glasses?', 'How much do CheatMate glasses cost?', 'Is CheatMate a Chrome extension or smart glasses?', 'Does AuraSolve submit for me?', 'Does AuraSolve work on Blackboard or Moodle?', 'Is it AuraSolve or Aura Solve?'],
      links: ['/quiz-solver-extension', '/blog/best-ai-quiz-solver-extensions', '/blog/ai-multiple-choice-solver-extension', '/blog/aurasolve-vs-fastsolve', '/compare/solvely', '/canvas-quiz-helper', '/mylab-answers', '/install', '/#pricing', '/#how', '/#faq'],
      schema: 'BlogPosting',
      end: '<footer class="post-foot">',
      modified: '2026-12-29',
    },
  };
  for (const [path, want] of Object.entries(refreshed)) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf(want.end));
    assert.equal(tag(html, /<title>([^<]+)<\/title>/), want.title, path);
    assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), want.description, path);
    assert.ok(want.description.length >= 110 && want.description.length <= 165, `${path} description is ${want.description.length} characters`);
    assert.equal(tag(html, /<link rel="canonical" href="([^"]+)">/), `https://aurasolve.io${path}`, path);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${path} has one H1`);
    assert.equal(tag(html, /<h1>([^<]+)<\/h1>/), want.h1, path);
    for (const section of want.sections) assert.ok(html.includes(`>${section}</h2>`), `${path} has "${section}"`);
    assert.match(html, /Aura Solve/, `${path} keeps the spaced "Aura Solve" spelling`);
    assert.doesNotMatch(prose + want.description, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions|solver above/i, `${path} copy and meta have no banned phrases`);
    assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, `${path} internal links stay relative`);
    const ld = jsonLd(html);
    assert.equal(ld.filter(entry => entry['@type'] === 'FAQPage').length, 1, `${path} has one FAQPage`);
    assert.equal(ld.filter(entry => entry['@type'] === want.schema).length, 1, `${path} has one ${want.schema}`);
    assert.equal(ld.find(entry => entry['@type'] === want.schema).dateModified, want.modified, path);
    assert.doesNotMatch(JSON.stringify(ld), /10 (?:free )?questions|\$0\.99|first week/i, `${path} JSON-LD has no banned phrases`);
    const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
    const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'"));
    assert.deepEqual(visible, want.faq, `${path} visible FAQ`);
    assert.deepEqual(ld.find(entry => entry['@type'] === 'FAQPage').mainEntity.map(entry => entry.name), visible, `${path} FAQPage matches the visible FAQ`);
    for (const link of want.links) {
      assert.ok(prose.includes(`href="${link}"`), `${path} links ${link}`);
      if (!link.includes('#')) assert.equal((await get(link)).status, 200, `${link} resolves`);
    }
  }

  const mylab = await (await get('/mylab-answers')).text();
  assertNoDailyNumber(mylab, '/mylab-answers');
  assert.ok(mylab.includes('AuraSolve (also searched as Aura Solve)'), '/mylab-answers keeps the spaced spelling in the intro');
  assert.match(mylab, /Pearson auto answer/, '/mylab-answers shows the "pearson auto answer" copy');
  const mylabProse = mylab.slice(mylab.indexOf('<div class="prose">'), mylab.indexOf('</article>'));
  const section = mylabProse.slice(mylabProse.indexOf('>Looking for a Pearson auto answer extension?</h2>'), mylabProse.indexOf('<h2', mylabProse.indexOf('>Looking for a Pearson auto answer extension?</h2>')));
  assert.ok(section.includes('href="/blog/can-pearson-mylab-detect-ai"'), 'the auto answer section links the detection post');
  const proctored = mylabProse.slice(mylabProse.indexOf('LockDown Browser?</h3>'), mylabProse.indexOf('<h2', mylabProse.indexOf('LockDown Browser?</h3>')));
  assert.ok(proctored.includes('href="/blog/can-pearson-mylab-detect-ai"'), 'the proctored-exams FAQ links the detection post');
  const keepGoing = mylabProse.slice(mylabProse.indexOf('>Keep going</h2>'), mylabProse.indexOf('>Start free</h2>'));
  assert.ok(keepGoing.includes('href="/blog/can-pearson-mylab-detect-ai"'), 'Keep going links the detection post');
  assert.doesNotMatch(mylabProse, /free daily allowance, no card(?! needed)/i, 'AuraSolve free-plan copy says "no card needed"');
  assert.ok(mylabProse.includes('$7.99/month for 500 requests'), 'keeps the Dec 9 Apex Vision AI row');

  const post = await (await get('/blog/aurasolve-vs-cheatmate')).text();
  const postProse = post.slice(post.indexOf('<div class="prose">'), post.indexOf('<footer class="post-foot">'));
  assert.match(post, /Updated <time datetime="2026-12-29">/, 'the post shows its updated date');
  for (const phrase of ['2.4 (18 ratings)', 'rated <strong>2.4 out of 5</strong> from 18 ratings', 'renewals at $9.99 or $5.99 a week', 'CHEATMATE AR Chess Glasses', 'Checked on Dec 27, 2026.']) assert.ok(postProse.includes(phrase), phrase);
  assert.doesNotMatch(postProse, /2\.7 \(15 ratings\)|2\.7 out of 5|15 ratings|sends you back to the homepage|Checked on Dec 8|Checked on Dec 20/, 'dropped Dec 8 and Dec 20 store and pricing facts');
  const platforms = postProse.slice(postProse.indexOf('<h2 id="platforms">'), postProse.indexOf('<h2', postProse.indexOf('<h2 id="platforms">') + 1));
  assert.ok(platforms.includes('<a href="/quiz-solver-extension">AuraSolve quiz solver extension</a>'), 'Platforms keeps the /quiz-solver-extension link');
  assert.ok(post.includes('/blog/images/aurasolve-vs-cheatmate/hero-aurasolve-vs-cheatmate.jpg'), 'the post keeps its cover image');
  assert.equal(postProse.split('hero-aurasolve-vs-cheatmate.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const file of ['pricing-transparency.jpg', 'step-by-step-explanations.jpg']) {
    assert.ok(postProse.includes(`src="/blog/images/aurasolve-vs-cheatmate/${file}"`), file);
    assert.equal((await get(`/blog/images/aurasolve-vs-cheatmate/${file}`)).status, 200, file);
  }
  const keepReading = postProse.slice(postProse.indexOf('>Keep reading</h2>'), postProse.indexOf('>Start free with AuraSolve</h2>'));
  for (const link of ['/blog/best-ai-quiz-solver-extensions', '/blog/ai-multiple-choice-solver-extension', '/blog/aurasolve-vs-fastsolve', '/compare/solvely', '/canvas-quiz-helper', '/mylab-answers']) assert.ok(keepReading.includes(`href="${link}"`), `Keep reading links ${link}`);

  const xml = await (await get('/sitemap.xml')).text();
  for (const [path, want] of Object.entries(refreshed)) assert.match(xml, new RegExp(`<loc>https://aurasolve\\.io${path}</loc>\\s*<lastmod>${want.modified}</lastmod>`), `${path} sitemap lastmod`);
});

test('/tools links the Question AI and Answer AI extension posts with plain links', async t => {
  const get = await start(t);
  const html = await (await get('/tools')).text();
  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
  assert.ok(prose.includes('<a href="/blog/question-ai-extension">Question AI extension</a>'), 'links /blog/question-ai-extension');
  assert.ok(prose.includes('<a href="/blog/answer-ai-extension">Answer AI extension comparison</a>'), 'links /blog/answer-ai-extension');
  assert.deepEqual([...prose.matchAll(/<a href="\/canvas-quiz-helper">([^<]+)<\/a>/g)].map(match => match[1]), ['Canvas quiz solver'], 'How to pick a page anchor');
  assert.equal(tag(html, /<title>([^<]+)<\/title>/), 'Free AI Answer Extension &amp; Tools for Canvas | AuraSolve');
  assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), 'Free AI answer extension for Canvas quizzes, Google Forms and MyLab. Step-by-step answers in Chrome, free to start, no card. Try it free.');
  for (const path of ['/blog/question-ai-extension', '/blog/answer-ai-extension']) assert.equal((await get(path)).status, 200, path);
});

test('/ai-homework-helper serves the Dec 24 refresh', async t => {
  const get = await start(t);
  const path = '/ai-homework-helper';
  const seoTitle = 'AI Homework Helper Extension: Free With Steps | AuraSolve';
  const description = 'Free AI homework helper Chrome extension with steps right on Canvas, Google Forms and MyLab. Start with a free daily allowance, no card needed.';
  const res = await get(path);
  assert.equal(res.status, 200, path);
  const html = await res.text();
  assert.ok(seoTitle.length <= 60 && !seoTitle.includes('&'), 'SEO title fits in 60 characters without an ampersand');
  assert.equal(tag(html, /<title>([^<]+)<\/title>/), seoTitle);
  assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), description);
  assert.equal(tag(html, /<h1>([^<]+)<\/h1>/), 'AI Homework Helper That Works on Your Homework Page');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'keeps one H1');
  for (const section of ['A free AI extension that answers questions where you are', 'AuraSolve vs the alternatives', 'Keep going', 'Start free']) assert.ok(html.includes(`>${section}</h2>`), `has "${section}"`);
  assert.doesNotMatch(html, />Good to know<\/h2>/, '"Is AuraSolve always right?" moved into the FAQ');

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
  const lead = tag(html, /<p class="post-lead">([\s\S]*?)<\/p>/);
  assert.ok((lead + prose).includes('AuraSolve (also searched as Aura Solve)'), 'keeps the spaced brand spelling');
  assert.doesNotMatch(prose + lead + seoTitle + description, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions|solver above/i, 'copy and meta have no banned phrases');
  assert.doesNotMatch(prose + lead, /10 (?:free )?questions/i, 'copy no longer prints a daily number');
  assert.doesNotMatch(JSON.stringify(jsonLd(html)), /10 (?:free )?questions|\$0\.99|first week/i, 'JSON-LD has no banned phrases');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  for (const phrase of [
    'Free daily allowance, no card needed',
    'Pro $8.99/week, unlimited, cancel anytime',
    '30 free requests to start; 10 more after 12 hours when empty, no card',
    'Paid tiers; Mastermind is $19.99/month in Chrome',
    'Unlimited from $6.99/week, or $4.99 for a 24-hour pass (48-hour refund)',
    'Its homepage doesn&#39;t list free-trial limits',
    'AuraSolve, Apex Vision AI and QuizAce rechecked Dec 24, 2026',
    'Add AuraSolve to Chrome and start on a free daily allowance, no card needed.',
  ]) assert.ok(prose.includes(phrase), phrase);
  assert.doesNotMatch(prose, /\$12\.99\/month|Pricing not published|rechecked Dec 14/, 'dropped Dec 14 table facts');
  assert.deepEqual([...prose.matchAll(/<a href="\/canvas-quiz-helper">([^<]+)<\/a>/g)].map(match => match[1]), ['Canvas quiz solver']);
  assert.doesNotMatch(prose, />Canvas quiz helper</, 'the old "Canvas quiz helper" anchor is gone');
  for (const link of ['/blog/question-ai-extension', '/blog/answer-ai-extension', '/blog/free-ai-quiz-solver-extension', '/blog/ai-multiple-choice-solver-extension', '/blog/ai-extension-that-answers-questions-on-screen', '/blog/aurasolve-vs-cheatmate', '/blog/undetectable-google-forms-canvas-extensions', '/canvas-quiz-helper', '/google-forms-answer-extension', '/mylab-answers', '/quiz-solver-extension', '/tools/ai-homework-helper', '/tools/ai-math-solver', '/tools', '/install', '/#how', '/#features', '/#pricing', '/#faq', '/']) {
    assert.ok(prose.includes(`href="${link}"`), `links ${link}`);
    if (!link.includes('#')) assert.equal((await get(link)).status, 200, `${link} resolves`);
  }

  const ld = jsonLd(html);
  assert.equal(ld.filter(entry => entry['@type'] === 'FAQPage').length, 1, 'one FAQPage');
  assert.equal(ld.find(entry => entry['@type'] === 'WebPage').dateModified, '2026-12-24');
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'"));
  assert.deepEqual(visible, [
    'Is there a free AI extension that answers homework questions?',
    'Is there a free plan?',
    'Which sites does the extension work on?',
    'How is the extension different from the homework examples page?',
    "Does AuraSolve write essays?",
    'Does AuraSolve work on proctored exams or in LockDown Browser?',
    'Is AuraSolve always right?',
  ]);
  assert.deepEqual(ld.find(entry => entry['@type'] === 'FAQPage').mainEntity.map(entry => entry.name), visible, 'FAQPage matches the visible FAQ');
  const xml = await (await get('/sitemap.xml')).text();
  assert.match(xml, new RegExp(`<loc>https://aurasolve\\.io${path}</loc>\\s*<lastmod>2026-12-24</lastmod>`), 'sitemap lastmod');
});

test('/canvas-quiz-helper serves the Dec 21 refresh', async t => {
  const get = await start(t);
  const path = '/canvas-quiz-helper';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.equal(tag(html, /<title>([^<]+)<\/title>/), 'Canvas Quiz Solver: Free AI Canvas Quiz Answers | AuraSolve');
  assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), 'Free Canvas quiz solver extension for classic quizzes: highlight a question to get Canvas quiz answers filled in with steps. Free daily allowance, no card.');
  assert.equal(tag(html, /<h1>([^<]+)<\/h1>/), 'Canvas Quiz Solver &amp; Helper: Free AI Answers With Steps on the Quiz Page');
  assert.ok(html.includes('>A Canvas quiz solver built for the quiz page</h2>'), 'keyword section');
  assert.match(html, /AuraSolve \(also searched as Aura Solve\)/);
  assert.doesNotMatch(html, /\$0\.99|first week|solver above/i);
  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
  assert.doesNotMatch(prose + tag(html, /<meta name="description" content="([^"]+)">/), /10 (?:free )?questions/i, 'copy no longer prints a daily number');
  assert.ok(prose.includes('Free daily allowance, no card needed'), 'table uses the free daily allowance wording');
  assert.ok(html.includes('Add AuraSolve to Chrome and start on a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io\//, 'internal links are relative');
  for (const link of ['/blog/canvas-quiz-loader', '/blog/question-ai-extension', '/blog/canvas-classic-vs-new-quizzes', '/blog/free-ai-quiz-solver-extension']) assert.ok(prose.includes(`href="${link}"`), `links ${link}`);
  const ld = jsonLd(html);
  assert.equal(ld.filter(entry => entry['@type'] === 'FAQPage').length, 1);
  assert.equal(ld.find(entry => entry['@type'] === 'WebPage').dateModified, '2026-12-21');
  const questions = ld.find(entry => entry['@type'] === 'FAQPage').mainEntity.map(entry => entry.name);
  assert.equal(questions[0], "What's the best free Canvas quiz solver extension?");
  assert.ok(questions.includes('How do I get Canvas quiz answers with steps without leaving the page?'), 'new FAQ');
  const xml = await (await get('/sitemap.xml')).text();
  assert.match(xml, /<loc>https:\/\/aurasolve\.io\/canvas-quiz-helper<\/loc>\s*<lastmod>2026-12-21<\/lastmod>/);
});

test('/google-forms-answer-extension serves the Dec 25 refresh', async t => {
  const get = await start(t);
  const path = '/google-forms-answer-extension';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.equal(tag(html, /<title>([^<]+)<\/title>/), 'Google Forms Answer Extension: Free Form Solver | AuraSolve');
  assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), 'Free Google Forms answer extension and AI form solver for Chrome. Fill answers with steps or run AutoPilot. Free daily allowance, no card needed.');
  assert.equal(tag(html, /<h1>([^<]+)<\/h1>/), 'Google Forms Answer Extension: Free AI Answers With Steps');
  for (const section of ['A free AI form solver for Google Forms', 'Good to know']) assert.ok(html.includes(`>${section}</h2>`), `has "${section}"`);
  assert.match(html, /Aura Solve/, 'keeps the spaced "Aura Solve" spelling');
  assert.doesNotMatch(html, /\$0\.99|first week|solver above/i);
  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
  assert.ok(prose.includes('Free daily allowance, no card needed'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('$12.99/month or $89.99/year'), 'QuizAce row lists the yearly plan');
  assert.ok(prose.includes('$7.99/month (Knowledge Kickstart, 500 requests/mo'), 'Apex Vision row lists the Dec 25 plans');
  assert.ok(prose.includes('Renews at $9.99/week after 1 week'), 'CheatMate row quotes its homepage price');
  assert.ok(prose.includes('<strong>Checked on Dec 25, 2026.</strong>'), 'table is dated Dec 25');
  assert.ok(prose.includes('<a href="/canvas-quiz-helper">Canvas quiz solver</a>'), 'Canvas quiz solver anchor');
  assert.doesNotMatch(prose, />Canvas quiz helper</, 'the old "Canvas quiz helper" anchor is gone');
  assert.ok(html.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose + tag(html, /<p class="post-lead">([\s\S]*?)<\/p>/), /10 (?:free )?questions/i, 'copy no longer prints a daily number');
  assert.doesNotMatch(prose, /no install/i, 'does not promise a no-install web solver');
  const ld = jsonLd(html);
  assert.equal(ld.filter(entry => entry['@type'] === 'FAQPage').length, 1, 'one FAQPage');
  assert.equal(ld.find(entry => entry['@type'] === 'WebPage').dateModified, '2026-12-25');
  const questions = ld.find(entry => entry['@type'] === 'FAQPage').mainEntity.map(entry => entry.name);
  assert.ok(questions.length >= 3 && questions.length <= 6, `${questions.length} FAQ questions`);
  for (const question of ['Is there a free Google Forms solver extension?', 'Does it work on Microsoft Forms?']) {
    assert.ok(questions.includes(question), `FAQPage has "${question}"`);
    assert.ok(html.includes(`>${question}</h3>`), `shows "${question}"`);
  }
  for (const moved of ['Do I need an API key?', 'Is AuraSolve always right?']) assert.ok(!questions.includes(moved) && prose.includes(moved), `"${moved}" moved to Good to know`);
  for (const link of ['/blog/free-ai-quiz-solver-extension', '/blog/ai-multiple-choice-solver-extension', '/blog/ai-extension-that-answers-questions-on-screen', '/blog/question-ai-extension', '/blog/quizard-extension', '/blog/can-canvas-detect-chatgpt']) assert.ok(html.includes(`href="${link}"`), `links ${link}`);
  assert.ok(prose.includes('<a href="/blog/can-google-forms-detect-ai">Can Google Forms detect AI?</a>'), 'Keep going links the Google Forms AI detection post');
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io\//, 'links internal pages with relative URLs');
  const xml = await (await get('/sitemap.xml')).text();
  assert.match(xml, new RegExp(`<loc>https://aurasolve\\.io${path}</loc>\\s*<lastmod>2026-12-25</lastmod>`), 'sitemap lastmod');
});

test('page URLs have one form: trailing slashes, .html, /compare/cheatmate and /compare/fastsolve are 301s', async t => {
  const get = await start(t);
  for (const {path} of served) {
    for (const variant of [`${path}/`, `${path}.html`]) {
      const res = await get(variant);
      assert.equal(res.status, 301, variant);
      assert.equal(res.headers.get('location'), path, variant);
    }
  }
  assert.equal((await get('/mylab-answers/?ref=x')).headers.get('location'), '/mylab-answers?ref=x');
  for (const rival of ['cheatmate', 'fastsolve']) {
    for (const old of [`/compare/${rival}`, `/compare/${rival}/`, `/compare/${rival}.html`]) {
      const res = await get(old);
      assert.equal(res.status, 301, old);
      assert.equal(res.headers.get('location'), `/blog/aurasolve-vs-${rival}`, old);
    }
  }
  const www = await get('/canvas-quiz-helper', {'x-forwarded-host': 'www.aurasolve.io'});
  assert.equal(www.status, 301);
  assert.equal(www.headers.get('location'), 'https://aurasolve.io/canvas-quiz-helper');
  const http = await get('/compare/cheatmate', {'x-forwarded-host': 'aurasolve.io', 'x-forwarded-proto': 'http'});
  assert.equal(http.headers.get('location'), 'https://aurasolve.io/blog/aurasolve-vs-cheatmate');
  const fastsolve = await get('/compare/fastsolve', {'x-forwarded-host': 'aurasolve.io', 'x-forwarded-proto': 'http'});
  assert.equal(fastsolve.headers.get('location'), 'https://aurasolve.io/blog/aurasolve-vs-fastsolve');
  const locs = sitemapLocs(await (await get('/sitemap.xml')).text());
  assert.ok(!locs.includes('/compare/cheatmate') && !locs.includes('/compare/fastsolve'));
  await assert.rejects(access(join(pagesDir, 'compare', 'cheatmate.md')));
  await assert.rejects(access(join(pagesDir, 'compare', 'fastsolve.md')));
  for (const missing of ['/tools/no-such-tool', '/compare/no-such-tool']) {
    const res = await get(missing);
    assert.equal(res.status, 404, missing);
    assert.match(await res.text(), /noindex,follow/);
  }
});

test('internal links on every new page resolve', async t => {
  const get = await start(t);
  const checked = new Map();
  for (const {path} of served) {
    const html = await (await get(path)).text();
    const links = new Set([...html.matchAll(/href="(\/[^"#?]*)/g)].map(match => match[1]).filter(link => !/\.(?:png|css|js|xml)$/.test(link) && link !== '/start'));
    for (const link of links) {
      if (!checked.has(link)) checked.set(link, (await get(link)).status);
      assert.equal(checked.get(link), 200, `${path} links ${link}`);
    }
  }
});

test('landing, comparison and hub pages end with a server-rendered Related pages block from the catalog', async t => {
  const get = await start(t);
  const noindex = new Set(served.filter(entry => entry.indexable === false).map(entry => entry.path));
  const titles = new Map(catalog.pages.map(entry => [entry.path, entry.title]));
  const block = html => tag(html, /<section class="guide-links related-pages"[^>]*>([\s\S]*?)<\/section>/);
  for (const path of [...KEYWORD_PAGES, ...COMPARE_PAGES, '/tools', '/compare']) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    const related = block(html);
    assert.ok(related, `${path} has a Related pages block`);
    assert.ok(html.indexOf('related-pages') > html.indexOf('</article>') && html.indexOf('related-pages') < html.indexOf('class="cta post-cta"'), `${path}: block sits between the article and the final CTA`);
    const links = [...related.matchAll(/<a href="([^"]+)"><h3>([^<]*)<\/h3>/g)].map(match => ({path: match[1], title: match[2]}));
    assert.ok(links.length >= 3 && links.length <= 6, `${path} links ${links.length} pages`);
    assert.ok(!links.some(link => link.path === path), `${path} links itself`);
    assert.ok(!links.some(link => noindex.has(link.path) || link.path.startsWith('/tools/')), `${path} links a noindex page`);
    for (const link of links.filter(link => !link.path.startsWith('/blog/'))) assert.equal(link.title, titles.get(link.path), `${path}: ${link.path} uses its catalog title`);
    const blog = links.filter(link => link.path.startsWith('/blog/'));
    assert.ok(blog.length >= 1 && blog.length <= 2, `${path} links ${blog.length} posts`);
  }
  const landing = block(await (await get('/canvas-quiz-helper')).text());
  for (const path of KEYWORD_PAGES.filter(path => path !== '/canvas-quiz-helper')) assert.match(landing, new RegExp(`href="${path}"`));
  assert.match(landing, /href="\/tools"/);
  assert.ok(landing.indexOf('href="/mylab-answers"') < landing.indexOf('href="/tools"') && landing.indexOf('href="/tools"') < landing.indexOf('href="/blog/'), 'siblings, then the hub, then posts');
  const compare = block(await (await get('/compare/solvely')).text());
  for (const path of COMPARE_PAGES.filter(path => path !== '/compare/solvely')) assert.match(compare, new RegExp(`href="${path}"`));
  assert.match(compare, /href="\/compare"/);
  assert.ok(!/href="\/canvas-quiz-helper"/.test(compare), 'comparison pages list comparisons, not landing pages');
  const mylab = block(await (await get('/mylab-answers')).text());
  assert.match(mylab, /href="\/blog\/can-pearson-mylab-detect-ai"/);
  assert.doesNotMatch(mylab, /href="\/blog\/canvas-classic-vs-new-quizzes"/);
  const forms = block(await (await get('/google-forms-answer-extension')).text());
  assert.match(forms, /href="\/blog\/undetectable-google-forms-canvas-extensions"/);
  assert.doesNotMatch(forms, /href="\/blog\/canvas-classic-vs-new-quizzes"/);
  for (const path of TOOL_PAGES) assert.ok(!block(await (await get(path)).text()), `${path} has no Related pages block`);
});

const INLINE_CTA = /<aside class="inline-cta"[\s\S]*?<\/aside>/g;
const INLINE_LINK = `<a class="btn btn-primary" href="${STORE}" target="_blank" rel="noopener" data-link-location="inline_cta">`;
const pageProse = html => html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
// Elements open at `at`, for checking the card is not nested in one of them.
const openAt = (html, at) => {
  const open = [];
  for (const match of html.slice(0, at).matchAll(/<(\/?)(nav|details|table|blockquote)\b[^>]*>/g)) {
    if (match[1]) open.splice(open.lastIndexOf(match[2]), 1); else open.push(match[2]);
  }
  return open;
};
const topLevelH2 = html => {
  const spots = [];
  let depth = 0;
  for (const match of html.matchAll(/<(\/?)(details|nav|aside|blockquote|table|figure)\b[^>]*>|<h2[\s>]/g)) {
    if (match[2]) depth += match[1] ? -1 : 1;
    else if (!depth) spots.push(match.index);
  }
  return spots;
};

test('landing and comparison pages get an "On this page" list linking to their existing heading ids', async t => {
  const get = await start(t);
  for (const path of [...KEYWORD_PAGES, ...COMPARE_PAGES]) {
    const html = await (await get(path)).text();
    const prose = pageProse(html);
    const tocs = prose.match(/<nav class="post-toc" aria-label="On this page">[\s\S]*?<\/nav>/g) || [];
    assert.equal(tocs.length, 1, `${path} has one TOC`);
    assert.match(tocs[0], /<details open>\s*<summary>On this page<\/summary>\s*<ol>/, path);
    const links = [...tocs[0].matchAll(/<a href="#([^"]+)">([^<]*)<\/a>/g)].map(match => match[1]);
    const sourceIds = [...loadPages().pages.find(entry => entry.path === path).html.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1]);
    assert.ok(links.length >= 4, `${path} lists its sections`);
    assert.deepEqual(links, sourceIds, `${path} TOC keeps the existing h2 ids, in order`);
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, `${path} ids stay unique`);
    assert.ok(prose.indexOf('post-toc') < prose.indexOf('<h2'), `${path} TOC sits before the first section`);
  }
});

test('landing and comparison pages get one tracked Add to Chrome card mid-page, not right under the install bar', async t => {
  const get = await start(t);
  for (const path of [...KEYWORD_PAGES, ...COMPARE_PAGES]) {
    const html = await (await get(path)).text();
    assert.equal((html.match(INLINE_CTA) || []).length, 1, `${path} has exactly one inline card`);
    assert.equal((html.match(/data-link-location="inline_cta"/g) || []).length, 1, path);
    const prose = pageProse(html);
    const card = prose.match(INLINE_CTA)[0];
    assert.ok(card.includes(INLINE_LINK), `${path} card links to the Chrome Web Store with link_location inline_cta`);
    const at = prose.indexOf('<aside class="inline-cta"');
    assert.deepEqual(openAt(prose, at), [], `${path} card is not inside nav, details, table or blockquote`);
    const without = prose.slice(0, at) + prose.slice(at + card.length);
    const spots = topLevelH2(without);
    const expected = spots.length >= 6 ? Math.ceil(spots.length / 2) - 1 : spots.length >= 4 ? 2 : 1;
    assert.ok(/^\s*$/.test(without.slice(at, without.indexOf('<h2', at))), `${path} card is right before a heading`);
    assert.equal(spots.indexOf(without.indexOf('<h2', at)), expected, `${path} card sits right before top-level h2 #${expected + 1} of ${spots.length}`);
    assert.ok(at > prose.indexOf('</nav>'), `${path} card comes after the TOC`);
    const afterInstall = html.slice(html.indexOf('<aside class="post-install"'));
    assert.doesNotMatch(afterInstall, /^<aside class="post-install"[\s\S]*?<\/aside>\s*<div class="prose">\s*<aside class="inline-cta"/, `${path} card is not directly under the install bar`);
  }
});

test('the inline card goes before the second section with 2-3 sections, the third with 4-5, and is left out with one', () => {
  const entry = {path: '/a-page', template: 'landing', category: 'guides', title: 'T', description: 'D'};
  const front = 'title: T\nseo_title: S\nmeta_description: D\ncanonical_url: "https://aurasolve.io/a-page"';
  const empty = {categories: [], entries: [], pages: []};
  const render = body => pageProse(renderPage(buildPage(entry, `---\n${front}\n---\n# Heading\n\nIntro.\n\n${body}`), empty, []));
  const sections = n => Array.from({length: n}, (_, i) => `## Part ${i + 1}\n\nText ${i + 1}.\n`).join('\n');
  const before = (prose, id) => {
    const at = prose.indexOf('<aside class="inline-cta"');
    return at > 0 && prose.slice(at).replace(INLINE_CTA, '').trimStart().startsWith(`<h2 id="${id}"`);
  };

  const three = render(sections(3));
  assert.doesNotMatch(three, /post-toc/, 'under 4 sections: no TOC');
  assert.equal((three.match(INLINE_CTA) || []).length, 1);
  assert.ok(before(three, 'part-2'), '3 sections: before the second');
  assert.ok(before(render(sections(2)), 'part-2'), '2 sections: before the second');
  assert.ok(before(render(sections(5)), 'part-3'), '5 sections: before the third');
  assert.ok(before(render(sections(7)), 'part-4'), '7 sections: before the fourth');
  assert.doesNotMatch(render(sections(1)), /inline-cta/, 'one section: no card right under the install bar');

  const nested = render(`<details><summary>Q</summary>\n\n<h2>Hidden one</h2>\n\n</details>\n\n<table><tr><td><h2>In a table</h2></td></tr></table>\n\n<blockquote>\n\n<h2>Quoted</h2>\n\n</blockquote>\n\n## Part 1\n\nA.\n\n<h2 id="kept">Part 2</h2>\n\nB.\n\n## Part 3\n\nC.\n\n## Part 4\n\nD.`);
  const toc = nested.match(/<nav class="post-toc"[\s\S]*?<\/nav>/)[0];
  assert.ok(toc.includes('<a href="#kept">Part 2</a>'), 'existing h2 ids are kept');
  assert.ok(toc.includes('<a href="#hidden-one">Hidden one</a>'), 'missing ids are added');
  assert.ok(nested.includes('<h2 id="hidden-one">Hidden one</h2>'));
  assert.ok(before(nested, 'part-3'), 'nested headings do not count as top-level spots');
  assert.deepEqual(openAt(nested, nested.indexOf('<aside class="inline-cta"')), []);
});

test('tool pages get no TOC or inline card and stay noindex; hubs get no inline card', async t => {
  const get = await start(t);
  for (const path of TOOL_PAGES) {
    const html = await (await get(path)).text();
    assert.doesNotMatch(html, /post-toc|inline-cta|data-link-location="inline_cta"/, path);
    assert.ok(html.includes('<meta name="robots" content="noindex, follow">'), `${path} stays noindex`);
  }
  for (const path of ['/tools', '/compare']) assert.doesNotMatch(await (await get(path)).text(), /inline-cta|data-link-location="inline_cta"/, path);
});

test('the /tools and /compare hubs get an "On this page" list right under the install bar covering every section', async t => {
  const get = await start(t);
  const expected = {
    '/tools': ['extension-guides', 'comparisons', 'subject-tools', 'how-to-pick-a-page', 'frequently-asked-questions'],
    '/compare': ['side-by-side', 'read-the-full-comparisons', 'how-we-compare', 'frequently-asked-questions'],
  };
  for (const [path, sections] of Object.entries(expected)) {
    const html = await (await get(path)).text();
    const article = html.slice(html.indexOf('<article'), html.indexOf('</article>'));
    const tocs = article.match(/<nav class="post-toc" aria-label="On this page">[\s\S]*?<\/nav>/g) || [];
    assert.equal(tocs.length, 1, `${path} has one TOC`);
    assert.match(tocs[0], /<details open>\s*<summary>On this page<\/summary>\s*<ol>/, path);
    assert.match(article, /<\/aside>\s*<nav class="post-toc"/, `${path} TOC sits right after the install bar`);
    assert.ok(article.indexOf('<aside class="post-install"') < article.indexOf('post-toc'), path);
    assert.ok(article.indexOf('post-toc') < article.indexOf('<h2'), `${path} TOC comes before the first section`);
    const links = [...tocs[0].matchAll(/<a href="#([^"]+)">([^<]*)<\/a>/g)];
    const h2s = [...article.matchAll(/<h2 id="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/g)];
    assert.equal((article.match(/<h2[\s>]/g) || []).length, h2s.length, `${path} every h2 has an id`);
    assert.deepEqual(links.map(match => match[1]), h2s.map(match => match[1]), `${path} TOC lists every h2, in order`);
    assert.deepEqual(links.map(match => match[1]), sections, path);
    for (const [, id] of links) assert.equal((html.match(new RegExp(`\\sid="${id}"`, 'g')) || []).length, 1, `${path} #${id} resolves to one element`);
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, `${path} ids stay unique`);
  }
});

test('a hub catalog heading never reuses an id from the page copy', () => {
  const entry = {path: '/hub', template: 'hub', lists: ['guides'], title: 'Hub', description: 'D'};
  const front = 'title: T\nseo_title: S\nmeta_description: D\ncanonical_url: "https://aurasolve.io/hub"';
  const hub = buildPage(entry, `---\n${front}\n---\n# Heading\n\nIntro.\n\n## Guides\n\nA.\n\n<!-- catalog -->\n\n## Two\n\nB.\n\n## Three\n\nC.\n`);
  const small = {categories: [{id: 'guides', title: 'Guides', description: 'D'}], entries: [{path: '/a-page', template: 'landing', category: 'guides', title: 'A', description: 'D'}], pages: []};
  const html = renderPage(hub, small, []);
  const ids = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(ids.slice(0, 4), ['guides', 'guides-1', 'two', 'three']);
  assert.ok(html.includes('aria-labelledby="guides-1"'));
  assert.ok(html.includes('<a href="#guides-1">Guides</a>'));
});

test('the hubs are CollectionPages with an ItemList of their indexable entries and no /tools/* URLs', async t => {
  const get = await start(t);
  const locs = new Set(sitemapLocs(await (await get('/sitemap.xml')).text()));
  for (const path of ['/tools', '/compare']) {
    const html = await (await get(path)).text();
    const ld = jsonLd(html);
    assert.ok(!ld.some(entry => entry['@type'] === 'WebPage'), `${path} is not a plain WebPage`);
    const collection = ld.find(entry => entry['@type'] === 'CollectionPage');
    assert.equal(collection['@id'], `https://aurasolve.io${path}#webpage`);
    const list = collection.mainEntity;
    assert.equal(list['@type'], 'ItemList');
    assert.equal(list.numberOfItems, list.itemListElement.length);
    assert.ok(list.numberOfItems > 0, path);
    const urls = list.itemListElement.map(item => item.url);
    assert.deepEqual(list.itemListElement.map(item => item.position), urls.map((_, index) => index + 1), `${path} positions are 1-based and in order`);
    assert.equal(new Set(urls).size, urls.length, `${path} has no duplicate items`);
    assert.equal(urls.filter(url => url.includes('/tools/')).length, 0, `${path} ItemList has zero /tools/* URLs`);
    const hub = catalog.pages.find(entry => entry.path === path);
    for (const item of list.itemListElement) {
      assert.equal(item['@type'], 'ListItem');
      const itemPath = item.url.replace('https://aurasolve.io', '');
      const entry = catalog.pages.find(candidate => candidate.path === itemPath);
      assert.ok(entry && hub.lists.includes(entry.category), `${path} lists ${itemPath} from its own categories`);
      assert.equal(item.name, entry.title);
      assert.ok(!['hub', 'tool'].includes(entry.template) && entry.indexable !== false, `${itemPath} is indexable content`);
      assert.ok(locs.has(itemPath), `${itemPath} is in the sitemap`);
      assert.ok(html.includes(`<li class="tool-card"><a href="${itemPath}">`), `${itemPath} is a visible card`);
    }
    const order = catalog.pages.map(entry => entry.path);
    const paths = urls.map(url => url.replace('https://aurasolve.io', ''));
    assert.deepEqual([...paths].sort((a, b) => order.indexOf(a) - order.indexOf(b)), paths, `${path} keeps catalog order`);
  }
  const compare = jsonLd(await (await get('/compare')).text()).find(entry => entry['@type'] === 'CollectionPage').mainEntity.itemListElement.map(item => item.url.replace('https://aurasolve.io', ''));
  assert.deepEqual(compare, [...catalog.pages.filter(entry => entry.category === 'compare').map(entry => entry.path)]);
  const tools = jsonLd(await (await get('/tools')).text()).find(entry => entry['@type'] === 'CollectionPage').mainEntity.itemListElement.map(item => item.url.replace('https://aurasolve.io', ''));
  assert.deepEqual(tools, catalog.pages.filter(entry => ['guides', 'compare'].includes(entry.category)).map(entry => entry.path));
  for (const path of [...KEYWORD_PAGES, ...COMPARE_PAGES, ...TOOL_PAGES]) {
    const ld = jsonLd(await (await get(path)).text());
    assert.ok(!ld.some(entry => entry['@type'] === 'CollectionPage' || entry.mainEntity?.['@type'] === 'ItemList'), `${path} has no ItemList`);
  }
});

test('hub ItemLists leave out tool pages, noindex pages, hubs, duplicates and links to unpublished posts', () => {
  const pages = loadPages(pagesDir);
  const tools = pages.pages.find(entry => entry.path === '/tools');
  const flipped = pages.pages.map(entry => entry.path === '/tools/ai-math-solver' || entry.path === '/compare/solvely' ? {...entry, indexable: entry.path === '/tools/ai-math-solver'} : entry);
  const entries = [
    ...pages.entries.map(entry => entry.path === '/compare/solvely' ? {...entry, indexable: false} : entry),
    {path: '/blog/aurasolve-vs-cheatmate', template: 'link', category: 'compare', title: 'Duplicate', description: 'D'},
    {path: '/blog/draft-post', template: 'link', category: 'compare', title: 'Draft', description: 'D'},
    {path: '/blog/sample-post', template: 'link', category: 'compare', title: 'Sample', description: 'D'},
    {path: '/blog/cross-post', template: 'link', category: 'compare', title: 'Cross-post', description: 'D'},
    {path: '/blog/missing-post', template: 'link', category: 'compare', title: 'Missing', description: 'D'},
    {path: '/tools/some-link', template: 'link', category: 'tools', title: 'Tool link', description: 'D'},
  ];
  const posts = [
    {url: '/blog/aurasolve-vs-cheatmate'},
    {url: '/blog/draft-post', draft: true},
    {url: '/blog/sample-post', sample: true},
    {url: '/blog/cross-post', canonical: 'https://example.com/post'},
    {url: '/tools/some-link'},
  ];
  const items = hubItems(tools, {...pages, pages: flipped, entries}, posts).map(entry => entry.path);
  assert.deepEqual(items, [...KEYWORD_PAGES, '/blog/aurasolve-vs-cheatmate', '/compare/cheatbro', '/compare/apex-vision']);
  assert.ok(!items.some(path => path.startsWith('/tools/')), 'even a flipped or linked /tools/* URL stays out');
  assert.deepEqual(hubItems(pages.pages.find(entry => entry.path === '/canvas-quiz-helper'), pages, posts), [], 'only hubs have items');
});

test('Add to Chrome buttons on content pages carry a GA4 link_location', async t => {
  const get = await start(t);
  const link = location => new RegExp(`<a class="btn btn-primary" href="${STORE}" target="_blank" rel="noopener" data-link-location="${location}">[\\s\\S]*?Add to Chrome</a>`);
  const bottom = `<a class="btn btn-ghost btn-lg" href="${STORE}" target="_blank" rel="noopener" data-link-location="page_bottom_cta">Add to Chrome</a>`;
  for (const {path, template} of served) {
    const html = await (await get(path)).text();
    const install = html.match(/<aside class="post-install"[\s\S]*?<\/aside>/);
    if (template === 'tool') {
      assert.equal(install, null, path);
      assert.match(html.match(/<section class="post-install solver-slot"[\s\S]*?<\/section>/)[0], link('page_solver_slot'), `${path} solver slot`);
      assert.doesNotMatch(html, /page_install_bar/, path);
    } else {
      assert.match(install[0], link('page_install_bar'), `${path} install bar`);
      assert.doesNotMatch(html, /page_solver_slot/, path);
    }
    assert.ok(html.match(/<section class="cta post-cta">[\s\S]*?<\/section>/)[0].includes(bottom), `${path} bottom CTA`);
    assert.ok(html.includes('<a class="btn btn-primary btn-lg" href="/start" data-start><span data-start-label>Get started</span>'), `${path} keeps the Get started button`);
  }
  const analytics = await readFile(fileURLToPath(new URL('../docs/analytics.js', import.meta.url)), 'utf8');
  assert.match(analytics, /link\.dataset\.linkLocation \|\|/, 'analytics.js reports data-link-location first');
});

test('Related pages follows the catalog: noindex pages drop out and new pages appear', () => {
  const pages = loadPages(pagesDir);
  const page = path => pages.pages.find(entry => entry.path === path);
  const posts = [
    {slug: 'old', url: '/blog/old', title: 'Old', description: 'D', date: '2026-01-01', tags: []},
    {slug: 'new', url: '/blog/new', title: 'New', description: 'D', date: '2026-02-01', tags: []},
    {slug: 'draft', url: '/blog/draft', title: 'Draft', description: 'D', date: '2026-03-01', tags: [], draft: true},
    {slug: 'sample', url: '/blog/sample', title: 'Sample', description: 'D', date: '2026-03-01', tags: [], sample: true},
  ];
  const paths = (path, catalog = pages) => relatedLinks(page(path), catalog, posts).map(link => link.path);
  assert.deepEqual(paths('/compare/cheatbro'), ['/compare/solvely', '/compare/apex-vision', '/compare', '/blog/old', '/blog/new']);
  assert.deepEqual(paths('/compare/solvely'), ['/compare/cheatbro', '/compare/apex-vision', '/compare', '/blog/old', '/blog/new']);
  assert.deepEqual(paths('/tools/ai-math-solver'), []);
  const hidden = {...pages, pages: pages.pages.map(entry => entry.path === '/compare/solvely' ? {...entry, indexable: false} : entry)};
  assert.ok(!paths('/compare/cheatbro', hidden).includes('/compare/solvely'));
  const added = {path: '/compare/new-tool', template: 'compare', category: 'compare', title: 'AuraSolve vs New', description: 'New comparison.'};
  const grown = {...pages, entries: [...pages.entries, added], pages: [...pages.pages, {...added, indexable: true}]};
  assert.ok(paths('/compare/cheatbro', grown).includes('/compare/new-tool'));
});

const RELATED_PAGES = [...KEYWORD_PAGES, ...COMPARE_PAGES, '/tools', '/compare'];
const relatedPosts = (pages, posts, path) => relatedLinks(pages.pages.find(entry => entry.path === path), pages, posts).filter(link => link.path.startsWith('/blog/')).map(link => link.path);

test('Related pages picks posts on the page topic, not the same catalog-listed posts everywhere', async () => {
  const pages = loadPages(pagesDir);
  const posts = await visiblePosts();
  const blog = path => relatedPosts(pages, posts, path);
  assert.ok(blog('/mylab-answers').includes('/blog/can-pearson-mylab-detect-ai'), '/mylab-answers links the MyLab post');
  assert.ok(!blog('/mylab-answers').includes('/blog/canvas-classic-vs-new-quizzes'));
  assert.ok(blog('/google-forms-answer-extension').includes('/blog/undetectable-google-forms-canvas-extensions'), '/google-forms-answer-extension links the Google Forms post');
  assert.ok(!blog('/google-forms-answer-extension').includes('/blog/canvas-classic-vs-new-quizzes'));
  assert.ok(blog('/canvas-quiz-helper').every(path => path.includes('canvas')), '/canvas-quiz-helper links Canvas posts');
  assert.ok(blog('/ai-homework-helper').some(path => path.includes('homework')), '/ai-homework-helper links a homework post');
  assert.ok(blog('/quiz-solver-extension').some(path => path.includes('quiz-solver')), '/quiz-solver-extension links a quiz solver post');

  const compare = COMPARE_PAGES.map(path => blog(path).join());
  assert.ok(new Set(compare).size > 1, `comparison pages don't all link the same posts: ${compare.join(' | ')}`);
  const comparisons = posts.filter(post => post.tags.some(tag => tag.name === 'Comparisons') && /\b(?:vs|compared|alternatives?)\b/i.test(post.title));
  assert.ok(comparisons.length >= 2);
  for (const path of [...COMPARE_PAGES, '/compare']) {
    assert.ok(!blog(path).includes('/blog/canvas-quiz-loader'), `${path} links comparison posts before /blog/canvas-quiz-loader`);
    assert.ok(blog(path).some(url => comparisons.some(post => post.url === url)), `${path} links a comparison post`);
  }
  const distinct = new Set(RELATED_PAGES.flatMap(blog));
  assert.ok(distinct.size >= 10, `Related pages reach ${distinct.size} posts`);
  assert.deepEqual(RELATED_PAGES.map(blog), RELATED_PAGES.map(blog), 'the same posts give the same links');
});

test('Related pages never links draft, sample or cross-posted posts, and catalog listing never beats the topic', () => {
  const pages = loadPages(pagesDir);
  const post = (slug, title, extra = {}) => ({slug, url: `/blog/${slug}`, title, description: 'D', date: '2026-06-01', tags: [], ...extra});
  const posts = [
    post('pearson-mylab-answers-draft', 'Pearson MyLab answers', {draft: true}),
    post('pearson-mylab-answers-sample', 'Pearson MyLab answers', {sample: true}),
    post('pearson-mylab-answers-elsewhere', 'Pearson MyLab answers', {canonical: 'https://example.com/mylab'}),
    post('canvas-classic-vs-new-quizzes', 'Canvas Classic vs New Quizzes', {tags: [{name: 'Guides', slug: 'guides'}]}),
    post('mylab-homework-tips', 'MyLab homework tips', {date: '2026-01-01'}),
    post('unrelated', 'Unrelated', {date: '2026-01-02'}),
  ];
  const hidden = new Set(posts.filter(entry => entry.draft || entry.sample || entry.canonical).map(entry => entry.url));
  for (const path of RELATED_PAGES) assert.ok(!relatedPosts(pages, posts, path).some(url => hidden.has(url)), `${path} skips draft, sample and cross-posted posts`);
  assert.deepEqual(relatedPosts(pages, posts, '/mylab-answers'), ['/blog/mylab-homework-tips'], 'the MyLab post beats the catalog-listed Canvas post');
  assert.deepEqual(relatedPosts(pages, posts, '/canvas-quiz-helper'), ['/blog/canvas-classic-vs-new-quizzes']);
});

test('header and footer link the hubs on the static pages too', async t => {
  const get = await start(t);
  for (const path of ['/', '/terms', '/privacy', '/blog']) {
    const html = await (await get(path)).text();
    assert.match(html, /<nav class="nav-center"[\s\S]*?href="\/tools"[\s\S]*?<\/nav>/, `${path} header`);
    assert.match(html, /<nav class="footer-links"[\s\S]*?href="\/tools"[\s\S]*?href="\/compare"[\s\S]*?<\/nav>/, `${path} footer`);
  }
});

test('the footer links /install with the "Install AuraSolve" anchor, except on /install itself', async t => {
  const get = await start(t);
  const footerLinks = html => {
    const from = html.indexOf('<nav class="footer-links"');
    return from < 0 ? '' : html.slice(from, html.indexOf('</nav>', from));
  };
  for (const path of ['/', '/tools', '/blog', '/terms', '/privacy', '/blog/canvas-classic-vs-new-quizzes', '/canvas-quiz-helper', '/compare/solvely']) {
    const footer = footerLinks(await (await get(path)).text());
    assert.ok(footer.includes('<a href="/install">Install AuraSolve</a>'), `${path} footer links /install as "Install AuraSolve"`);
  }
  assert.doesNotMatch(footerLinks(await (await get('/install')).text()), /href="\/install"/, '/install footer does not link to itself');
});

test('/compare/solvely serves the Dec 30 refresh without regressing earlier fixes', async t => {
  const get = await start(t);
  const html = await (await get('/compare/solvely')).text();
  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
  const description = tag(html, /<meta name="description" content="([^"]+)">/);
  assert.ok(html.includes('AuraSolve (also searched as Aura Solve)'), 'the intro keeps the spaced brand spelling');
  for (const phrase of [
    'Its pricing page lists a <strong>Starter tier with 2 solves</strong> (no reset period or card requirement stated)',
    'Pro is <strong>$3.99 for the intro week, then $8.99/week</strong>, or <strong>$12.99/month</strong>, or <strong>$67.99/year</strong>.',
    'You get <strong>a free daily allowance, no card needed</strong>',
    '<td><strong>a free daily allowance, no card needed</strong></td>',
    '<li><strong>Weekly:</strong> $3.99 intro week, then $8.99/week',
    '<li><strong>Monthly:</strong> $12.99 per month, billed monthly',
    '<li><strong>Yearly:</strong> $67.99 per year, billed yearly',
    '4.4 (211 ratings), 90K users',
    '5.0 (1 rating), 19 users',
    '<strong>Checked Dec 30, 2026</strong> (Solvely monthly and yearly prices as listed Dec 23, 2026).',
    'Add AuraSolve to Chrome and start with a free daily allowance, no card needed.',
    '<a href="/canvas-quiz-helper">Canvas quiz solver</a>',
    '<a href="/blog/free-ai-quiz-solver-extension">Free AI quiz solver extensions compared</a>',
    '<a href="/blog/are-ai-homework-extensions-safe">are AI homework extensions safe?</a>',
  ]) assert.ok(prose.includes(phrase), phrase);
  assert.doesNotMatch(prose, />Canvas quiz helper</, 'the old "Canvas quiz helper" anchor is gone');
  assert.doesNotMatch(prose, /clear limit|number up front/i, 'stale free-plan wording is gone');
  assert.doesNotMatch(html, /A free plan with a number|10 a day, no card/, 'the old "10 a day" bullet is gone');
  assert.doesNotMatch(prose + description, /10 free questions|10 questions (?:a|every) day/i, 'no "10 questions a day" wording in the copy or meta');
  const faq = jsonLd(html).find(entry => entry['@type'] === 'FAQPage');
  const answer = name => faq.mainEntity.find(entry => entry.name === name).acceptedAnswer.text;
  assert.equal(answer('Is there a free AuraSolve plan?'), 'Yes. AuraSolve includes a free daily allowance, no card needed. Want unlimited? Pro is $8.99 a week, unlimited, cancel anytime.');
  assert.equal(faq.mainEntity.length, 7, 'seven FAQs');
  assert.match(answer('Is Solvely free?'), /Starter tier with 2 solves[\s\S]*\$12\.99\/month billed monthly, or \$67\.99\/year billed yearly\. AuraSolve gives you a free daily allowance, no card needed, and Pro at \$8\.99 a week, unlimited, cancel anytime\.$/);
  assert.ok(!faq.mainEntity.some(entry => entry.name === 'How much does Solvely cost?'), 'the cost FAQ is merged into "Is Solvely free?"');
  assert.match(answer('Is the Solvely extension safe? What data does it collect?'), /^Solvely's Chrome Web Store listing \(publisher Aignite Inc, checked Dec 30, 2026\)/);
  assert.equal(answer('Does AuraSolve submit for me?'), 'No. AuraSolve never presses the final Submit button. That\'s always your call.');
  assert.ok(!faq.mainEntity.some(entry => entry.name === 'How much is Solvely per week?'), 'the old per-week FAQ is replaced');
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions/i, 'FAQ schema no longer prints a daily number');
  assert.ok(html.includes('<a href="https://solvely.ai/extension" rel="noopener">Solvely&#39;s extension page</a>'), 'keeps the solvely.ai/extension link');
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io/, 'internal links stay relative');
  assert.match(html, /Aura Solve/, 'keeps the spaced "Aura Solve" spelling');
  assert.doesNotMatch(html, /\$0\.99|first week|solver above/i);
});
test('/compare/cheatbro serves the Dec 17 refresh', async t => {
  const get = await start(t);
  const res = await get('/compare/cheatbro');
  assert.equal(res.status, 200);
  const html = await res.text();
  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
  const title = 'Is CheatBro Free? AuraSolve vs CheatBro (2026) Compared';
  assert.equal(tag(html, /<title>([^<]+)<\/title>/), title);
  assert.ok(title.length <= 60, `title is ${title.length} characters`);
  assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), 'Is CheatBro free? Its store listing caps free use at 4 AI questions a day. AuraSolve starts free with no card, a posted price and steps with every answer.');
  assert.equal(tag(html, /<link rel="canonical" href="([^"]+)">/), 'https://aurasolve.io/compare/cheatbro');
  assert.ok(html.includes('>Is CheatBro free? Free plans compared</h2>'), 'free plan section heading');
  for (const phrase of ['Free daily allowance, no card', '175 users', 'Windows, Mac and Chromebook', 'Checked on Dec 17, 2026.', '10–20 seconds', 'Add AuraSolve to Chrome and start with a free daily allowance, no card needed.']) {
    assert.ok(prose.includes(phrase), phrase);
  }
  assert.doesNotMatch(prose, /after Google sign-in|bigger free plan/, 'dropped Dec 8 wording');
  assert.doesNotMatch(prose, /10 free questions|10 questions (?:a|every) day/i, 'no daily number in the article body');
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io/, 'internal links stay relative');
  assert.match(html, /AuraSolve \(also searched as Aura Solve\)/, 'disclosure keeps the spaced spelling');
  for (const link of ['/compare/solvely', '/compare/apex-vision', '/blog/best-ai-quiz-solver-extensions']) assert.ok(prose.includes(`href="${link}"`), `links ${link}`);
  assert.doesNotMatch(html, /compare-cheatbro/, 'no /compare-cheatbro slug');
  const ld = jsonLd(html);
  assert.equal(ld.filter(entry => entry['@type'] === 'WebPage').length, 1, 'one WebPage');
  assert.equal(ld.find(entry => entry['@type'] === 'WebPage').dateModified, '2026-12-17');
  const faq = ld.filter(entry => entry['@type'] === 'FAQPage');
  assert.equal(faq.length, 1, 'one FAQPage');
  const questions = faq[0].mainEntity.map(entry => entry.name);
  assert.equal(questions.length, 9);
  for (const question of ['How much does CheatBro cost?', 'Does CheatBro work on Mac or Chromebook?', 'What\'s a good CheatBro alternative?']) {
    assert.ok(questions.includes(question), `FAQPage has "${question}"`);
    assert.ok(html.includes(`>${question.replace(/'/g, '&#39;')}</h3>`), `shows "${question}"`);
  }
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions/i, 'FAQ schema no longer prints a daily number');
  const xml = await (await get('/sitemap.xml')).text();
  assert.match(xml, /<loc>https:\/\/aurasolve\.io\/compare\/cheatbro<\/loc>\s*<lastmod>2026-12-17<\/lastmod>/, 'sitemap lastmod');
});

test('/install serves the Dec 16 title and meta, keeps its install steps, and links the quiz solver page and roundup in its body', async t => {
  const get = await start(t);
  const res = await get('/install');
  assert.equal(res.status, 200);
  const html = await res.text();
  const title = 'Install AuraSolve Free: Add the AI Homework Helper to Chrome';
  const description = 'Install AuraSolve from the Chrome Web Store in one click. Works on Canvas quizzes, Google Forms and MyLab. Free to start, no card required.';
  assert.equal(tag(html, /<title>([^<]+)<\/title>/), title);
  assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), description);
  for (const meta of ['og:title', 'twitter:title']) assert.ok(html.includes(`"${meta}" content="${title}">`), meta);
  for (const meta of ['og:description', 'twitter:description']) assert.ok(html.includes(`"${meta}" content="${description}">`), meta);
  const page = jsonLd(html)[0]['@graph'].find(entry => entry['@type'] === 'WebPage');
  assert.equal(page.name, title);
  assert.equal(page.description, description);
  assert.doesNotMatch(html, /\$0\.99|first week|solver above/i);

  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'));
  assert.deepEqual([...main.matchAll(/<h3>([^<]+)<\/h3>/g)].slice(0, 3).map(match => match[1]), ['Add to Chrome', 'Pin it and sign in', 'Turn on Solve mode'], 'install steps are unchanged');
  const worksOn = main.slice(main.indexOf('id="works-on"'), main.indexOf('id="faq"'));
  for (const href of ['/quiz-solver-extension', '/blog/best-ai-quiz-solver-extensions']) {
    assert.equal(main.split(`href="${href}"`).length - 1, 1, `/install body links ${href} once`);
    assert.ok(worksOn.includes(`href="${href}"`), `${href} sits in "Where it works", after the steps`);
  }
});

test('the homepage body links the AI quiz solver extensions roundup', async t => {
  const get = await start(t);
  const html = await (await get('/')).text();
  const main = html.slice(html.indexOf('<main>'), html.indexOf('</main>'));
  const features = main.slice(main.indexOf('id="features"'), main.indexOf('id="reviews"'));
  assert.equal(main.split('href="/blog/best-ai-quiz-solver-extensions"').length - 1, 1, 'one body link to the roundup');
  assert.ok(features.includes('<a href="/blog/best-ai-quiz-solver-extensions">roundup of AI quiz solver extensions</a>'), 'the link sits in the features lead');
  for (const href of ['/quiz-solver-extension', '/mylab-answers']) assert.ok(main.includes(`href="${href}"`), `homepage body still links ${href}`);
});

test('/blog/aurasolve-vs-cheatmate links /quiz-solver-extension from its Platforms section', async t => {
  const get = await start(t);
  const html = await (await get('/blog/aurasolve-vs-cheatmate')).text();
  const platforms = html.slice(html.indexOf('<h2 id="platforms">'), html.indexOf('<h2 id="trust-what-s-in-the-store">'));
  assert.ok(platforms.includes('you&#39;re set. See how the <a href="/quiz-solver-extension">AuraSolve quiz solver extension</a> works on each.'), 'Platforms links the quiz solver page');
});

test('Dec 16 SEO titles fit in 60 characters after HTML escaping', async t => {
  const get = await start(t);
  for (const path of ['/blog/canvas-classic-vs-new-quizzes', '/compare/solvely', '/install']) {
    const title = tag(await (await get(path)).text(), /<title>([^<]+)<\/title>/);
    assert.ok(title.length <= 60, `${path} title is ${title.length} characters`);
  }
});

test('/ai-homework-helper and /quiz-solver-extension link the Answer AI extension post from their body copy', async t => {
  const get = await start(t);
  const want = {
    '/ai-homework-helper': {link: 'our <a href="/blog/answer-ai-extension">Answer AI extension</a> comparison', count: 2},
    '/quiz-solver-extension': {link: '<a href="/blog/answer-ai-extension">Answer AI extension comparison</a>', count: 1},
  };
  for (const [path, {link, count}] of Object.entries(want)) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
    assert.ok(prose.includes(link), `${path} links the post`);
    assert.equal(prose.split('href="/blog/answer-ai-extension"').length - 1, count, `${path} links the post ${count} time(s)`);
    assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io\/blog\/answer-ai-extension"/, `${path} links the post with a relative URL`);
  }
  assert.equal((await get('/blog/answer-ai-extension')).status, 200, 'the linked post is live');
});

test('/compare/apex-vision serves the Dec 18 refresh', async t => {
  const get = await start(t);
  const res = await get('/compare/apex-vision');
  assert.equal(res.status, 200);
  const html = await res.text();
  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('</article>'));
  const title = 'Is Apex Vision AI Free? AuraSolve vs Apex Vision (2026)';
  const description = 'Is Apex Vision AI free? You get 30 requests then 10 every 12h; paid plans cap requests. AuraSolve starts free with no card and unlimited Pro at $8.99/week.';
  assert.equal(tag(html, /<title>([^<]+)<\/title>/), title);
  assert.ok(title.length <= 60, `title is ${title.length} characters`);
  assert.equal(tag(html, /<meta name="description" content="([^"]+)">/), description);
  assert.equal(tag(html, /<link rel="canonical" href="([^"]+)">/), 'https://aurasolve.io/compare/apex-vision');
  assert.doesNotMatch(html, /compare-apex-vision/, 'no /compare-apex-vision slug');
  for (const phrase of [
    'You get <strong>a free daily allowance, no card needed</strong>',
    '30 requests to start; when balance hits zero, 10 more after 12 hours, no card',
    'Knowledge Kickstart $7.99/month (500 requests), Savvy Scholar $14.99/month (1,000), Mastermind $19.99/month (2,000)',
    '1-day trial if eligible on Knowledge Kickstart and Savvy Scholar (card required); none on Mastermind',
    '&quot;100+ learning platforms&quot; including Canvas, Blackboard, Moodle, Top Hat, Pearson and Schoology',
    '5.0 (1 rating), 18 users',
    'Checked on Dec 18, 2026.',
    'Add AuraSolve to Chrome and get a free daily allowance, no card needed.',
  ]) assert.ok(prose.includes(phrase), phrase);
  assert.doesNotMatch(prose, /McGraw Hill|standard accuracy on MCQs|Checked on Dec 8/, 'dropped Dec 8 facts');
  assert.doesNotMatch(prose + description, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i, 'no banned phrases in the copy or meta');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links stay relative');
  assert.match(html, /AuraSolve \(also searched as Aura Solve\) makes one of the tools compared\./, 'disclosure keeps the spaced spelling');
  for (const link of ['/compare/cheatbro', '/compare/solvely', '/blog/best-ai-quiz-solver-extensions', '/blog/free-ai-quiz-solver-extension', '/blog/are-ai-homework-extensions-safe', '/#pricing', '/install']) {
    assert.ok(prose.includes(`href="${link}"`), `links ${link}`);
    assert.equal((await get(link)).status, 200, `${link} resolves`);
  }

  const ld = jsonLd(html);
  const webPage = ld.find(entry => entry['@type'] === 'WebPage');
  assert.equal(webPage.dateModified, '2026-12-18');
  const faq = ld.filter(entry => entry['@type'] === 'FAQPage');
  assert.equal(faq.length, 1, 'one FAQPage');
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'"));
  assert.deepEqual(faq[0].mainEntity.map(entry => entry.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, ['Is there a free AuraSolve plan?', 'Is Apex Vision AI free?', 'Does Apex Vision AI have a mobile app?', 'Does Apex Vision AI work on Google Forms?', 'Does AuraSolve submit for me?', 'Is AuraSolve undetectable?']);
  const answer = name => faq[0].mainEntity.find(entry => entry.name === name).acceptedAnswer.text;
  for (const fact of ['30 free requests', '10 more requests after 12 hours', '$7.99 a month for 500 requests', '1-day trial if eligible, card required']) assert.ok(answer('Is Apex Vision AI free?').includes(fact), fact);
  assert.match(answer('Does Apex Vision AI work on Google Forms?'), /100\+ learning platforms .*Schoology/);
  assert.doesNotMatch(JSON.stringify(ld), /10 (?:free )?questions|\$0\.99|first week/i, 'JSON-LD has no banned phrases');
  for (const fact of ['30 requests', 'Knowledge Kickstart', '$7.99', 'Savvy Scholar', '$14.99', 'Mastermind', '$19.99']) assert.ok(prose.includes(fact), fact);

  const xml = await (await get('/sitemap.xml')).text();
  assert.match(xml, /<loc>https:\/\/aurasolve\.io\/compare\/apex-vision<\/loc>\s*<lastmod>2026-12-18<\/lastmod>/, 'sitemap lastmod');
});

test('comparison tables sit in a labelled scroll region and never contain the inline card', async t => {
  const get = await start(t);
  for (const path of ['/compare', '/compare/solvely', '/blog/aurasolve-vs-cheatmate']) {
    const prose = pageProse(await (await get(path)).text());
    const tables = (prose.match(/<table>/g) || []).length;
    assert.ok(tables >= 1, `${path} has a table`);
    assert.equal((prose.match(/<\/table>/g) || []).length, tables, `${path} closes every table`);
    const wraps = [...prose.matchAll(/<div class="table-wrap" role="region" aria-label="([^"]+)" tabindex="0">\n<table>[\s\S]*?<\/table>\n<\/div>/g)];
    assert.equal(wraps.length, tables, `${path} wraps every table`);
    for (const [wrap, label] of wraps) {
      assert.ok(!/[<>]/.test(label), `${path} table label is plain text`);
      assert.ok(!wrap.includes('inline-cta'), `${path} inline card is not inside a table`);
    }
    const at = prose.indexOf('<aside class="inline-cta"');
    if (at >= 0) assert.deepEqual(openAt(prose, at), [], `${path} card is not inside a table`);
  }
});
