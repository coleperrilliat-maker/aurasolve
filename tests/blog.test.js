import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseFrontmatter, buildPost, loadAllPosts, parseSchema, renderMarkdown, renderPost, relatedPosts, imageSize} from '../server/blog.js';
import {createServer} from '../server/index.js';

const post = (fields, body = 'Some body text for the post.') => `---\n${fields}\n---\n\n${body}\n`;
const basics = 'title: "A title"\ndescription: A description.\ndate: 2026-01-05';

test('every post in content/blog is valid, so a typo fails the test run instead of hiding a post', async () => {
  const {posts, errors} = await loadAllPosts(fileURLToPath(new URL('../content/blog/', import.meta.url)));
  assert.deepEqual(errors, []);
  assert.ok(posts.length >= 1);
  assert.ok(posts.every(entry => !entry.slug.startsWith('_')), 'files starting with _ are never published');
});

test('every post shows a Home > Blog > post breadcrumb matching its BreadcrumbList, and links author and publisher to the site Organization', async () => {
  const {posts} = await loadAllPosts(fileURLToPath(new URL('../content/blog/', import.meta.url)));
  const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  for (const entry of posts) {
    const html = renderPost(entry, posts);
    const nav = html.match(/<nav class="post-crumbs" aria-label="Breadcrumb">(.*?)<\/nav>/)?.[1];
    assert.ok(nav, `${entry.slug} has a visible breadcrumb`);
    assert.ok(html.indexOf('class="post-crumbs"') < html.indexOf('<h1>'), `${entry.slug} breadcrumb sits above the H1`);
    const items = [...nav.matchAll(/<li([^>]*)>(.*?)<\/li>/g)];
    assert.deepEqual(items.map(match => match[2]), ['<a href="/">Home</a>', '<a href="/blog">Blog</a>', escape(entry.title)], entry.slug);
    assert.deepEqual(items.map(match => match[1]), ['', '', ' aria-current="page"'], `${entry.slug} marks only the last item current`);

    const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
    const crumbs = ld.find(item => item['@type'] === 'BreadcrumbList').itemListElement;
    assert.deepEqual(crumbs.map(item => item.item), ['https://aurasolve.io/', 'https://aurasolve.io/blog', entry.canonical || `https://aurasolve.io${entry.url}`], entry.slug);
    assert.deepEqual(crumbs.map(item => item.name), ['Home', 'Blog', entry.title], entry.slug);

    const posting = ld.find(item => item['@type'] === 'BlogPosting');
    if (entry.author === 'AuraSolve Team') assert.deepEqual(posting.author, {'@type': 'Organization', name: 'AuraSolve Team', url: 'https://aurasolve.io/'}, entry.slug);
    assert.equal(posting.publisher['@id'], 'https://aurasolve.io/#organization', entry.slug);
    assert.equal(posting.publisher['@type'], 'Organization');
    assert.equal(posting.publisher.name, 'AuraSolve');
    assert.equal(posting.publisher.url, 'https://aurasolve.io/');
    assert.equal(posting.publisher.logo.url, 'https://aurasolve.io/app-icon.png');
    for (const field of ['headline', 'image', 'datePublished', 'dateModified', 'mainEntityOfPage']) assert.ok(posting[field], `${entry.slug} keeps ${field}`);
  }
});

test('frontmatter reads quoted strings, booleans, inline lists and dash lists', () => {
  const {data, body} = parseFrontmatter('---\ntitle: "Colon: inside quotes"\nalt: \'It\'\'s fine\'\ndraft: true\ntags: [Math, Study tips]\nmore:\n  - One\n  - "Two"\n# comment\n---\nBody\n');
  assert.equal(data.title, 'Colon: inside quotes');
  assert.equal(data.alt, "It's fine");
  assert.equal(data.draft, true);
  assert.deepEqual(data.tags, ['Math', 'Study tips']);
  assert.deepEqual(data.more, ['One', 'Two']);
  assert.equal(body, 'Body\n');
  assert.throws(() => parseFrontmatter('no frontmatter'), /frontmatter/);
});

test('posts are validated with messages an author can act on', () => {
  const ok = buildPost('my-post.md', post(`${basics}\ntags: [Study Tips, study tips]`, '## Hello there\n\nText with [a link](https://example.com).\n\n![Alt](/x.png)\n\n## Follow your school\'s "rules"'));
  assert.equal(ok.url, '/blog/my-post');
  assert.equal(ok.author, 'AuraSolve Team');
  assert.deepEqual(ok.tags, [{name: 'study tips', slug: 'study-tips'}]);
  assert.equal(ok.readingMinutes, 1);
  assert.match(ok.html, /<h2 id="hello-there">Hello there<\/h2>/);
  assert.match(ok.html, /<h2 id="follow-your-school-s-rules">/, 'escaped quotes are not spelled out in anchors');
  assert.match(ok.html, /<a href="https:\/\/example.com" rel="noopener">a link<\/a>/);
  assert.match(ok.html, /<img src="\/x.png" alt="Alt" loading="lazy" decoding="async">/);
  const long = buildPost('long.md', post(basics, 'word '.repeat(1100)));
  assert.equal(long.readingMinutes, 5);
  const bad = [
    ['Bad_Name.md', post(basics), /file name/],
    ['x.md', post('description: d\ndate: 2026-01-05'), /"title" is required/],
    ['x.md', post('title: t\ndescription: d\ndate: 2026-02-30'), /"date" must be a real date/],
    ['x.md', post(`${basics}\ndescripton: typo`), /unknown field "descripton"/],
    ['x.md', post(`${basics}\ncover: /blog/images/x/cover.png`), /"coverAlt" is required/],
    ['x.md', post(`${basics}\ncover: https://elsewhere.com/a.png\ncoverAlt: a`), /"cover" must be a site path/],
    ['x.md', post(`${basics}\ndraft: yes`), /"draft" must be true or false/],
    ['x.md', post(basics, ''), /no body text/],
  ];
  for (const [name, source, message] of bad) assert.throws(() => buildPost(name, source), message);
});

test('posts with 4+ sections get an "On this page" list linking to the existing heading ids; short posts do not', () => {
  const long = buildPost('long-post.md', post(basics, 'Intro paragraph.\n\n## First *part*\n\nA.\n\n### Not listed\n\nB.\n\n## Second part\n\nC.\n\n## Second part\n\nD.\n\n<h2>Raw HTML heading</h2>\n\n<h2 id="kept-id">Raw with id</h2>\n\nE.'));
  assert.deepEqual(long.headings.map(heading => heading.id), ['first-part', 'second-part', 'second-part-1', 'raw-html-heading', 'kept-id']);
  const page = renderPost(long, [long]);
  const prose = page.slice(page.indexOf('<div class="prose">'));
  const toc = (prose.match(/<nav class="post-toc" aria-label="On this page">[\s\S]*?<\/nav>/) || [])[0];
  assert.ok(toc, 'TOC is rendered');
  assert.match(toc, /<details open>\s*<summary>On this page<\/summary>\s*<ol>/);
  const links = [...toc.matchAll(/<a href="#([^"]+)">([^<]*)<\/a>/g)].map(match => match[1]);
  assert.deepEqual(links, long.headings.map(heading => heading.id));
  assert.match(toc, /<a href="#first-part">First part<\/a>/, 'link text is plain heading text');
  const ids = new Set([...prose.matchAll(/<h2 id="([^"]+)"/g)].map(match => match[1]));
  for (const id of links) assert.ok(ids.has(id), `#${id} resolves to a heading`);
  assert.ok(prose.indexOf('Intro paragraph.') < prose.indexOf('post-toc'), 'intro stays above the TOC');
  assert.ok(prose.indexOf('post-toc') < prose.indexOf('<h2 id="first-part"'), 'TOC sits before the first section');

  const short = buildPost('short-post.md', post(basics, '## One\n\nA.\n\n## Two\n\nB.\n\n## Three\n\nC.'));
  assert.equal(short.headings.length, 3);
  assert.doesNotMatch(renderPost(short, [short]), /post-toc|On this page/);
});

const INLINE_CTA = /<aside class="inline-cta"[\s\S]*?<\/aside>/g;
const INLINE_LINK = '<a class="btn btn-primary" href="https://chromewebstore.google.com/detail/aurasolve/fmmkeamfcjpnmjcbgmmofejajeeogncm" target="_blank" rel="noopener" data-link-location="inline_cta">';
const prosePart = page => page.slice(page.indexOf('<div class="prose">'), page.indexOf('<footer class="post-foot">'));

test('posts get one tracked Add to Chrome card before the second section, outside the TOC and <details>', () => {
  const long = buildPost('long-post.md', post(basics, 'Intro.\n\n<details><summary>Q</summary>\n\n<h2>Hidden</h2>\n\n</details>\n\n## One\n\nA.\n\n## Two\n\nB.\n\n## Three\n\nC.\n\n## Four\n\nD.'));
  const prose = prosePart(renderPost(long, [long]));
  const cards = prose.match(INLINE_CTA) || [];
  assert.equal(cards.length, 1);
  assert.ok(cards[0].includes(INLINE_LINK), 'card links to the Chrome Web Store with link_location inline_cta');
  assert.ok(cards[0].includes('Get unstuck on tonight’s homework'));
  assert.ok(cards[0].includes('AuraSolve fills supported answers right on the page and shows the steps. Start free, no card required.'));
  const classes = [...cards[0].matchAll(/class="([^"]*)"/g)].flatMap(match => match[1].split(/\s+/));
  assert.ok(!classes.includes('cta') && !classes.includes('post-cta'), 'no .cta class, so the sticky install bar logic is unchanged');
  const at = prose.indexOf('<aside class="inline-cta"');
  assert.ok(prose.indexOf('<h2 id="one"') < at && at < prose.indexOf('<h2 id="two"'), 'card sits right before the second section');
  assert.ok(prose.indexOf('</nav>') < at && prose.indexOf('</details>') < at, 'card is outside the TOC and <details>');

  const single = buildPost('single.md', post(basics, 'Intro.\n\n## Only\n\nA.'));
  const singleProse = prosePart(renderPost(single, [single]));
  assert.equal((singleProse.match(INLINE_CTA) || []).length, 1);
  assert.ok(singleProse.indexOf('<aside class="inline-cta"') < singleProse.indexOf('<h2 id="only"'), 'one section: card goes before it');

  const none = buildPost('none.md', post(basics, 'Just a paragraph.\n\n### A small heading\n\nMore.'));
  assert.doesNotMatch(renderPost(none, [none]), /inline-cta/, 'no <h2>: no card');
});

test('every published post renders exactly one inline Add to Chrome card and keeps its JSON-LD', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const {posts} = await loadAllPosts(fileURLToPath(new URL('../content/blog/', import.meta.url)));
  const published = posts.filter(entry => !entry.draft && entry.date <= new Date().toISOString().slice(0, 10));
  assert.ok(published.length >= 3);
  for (const entry of published) {
    const html = await (await fetch(base + entry.url)).text();
    const cards = prosePart(html).match(INLINE_CTA) || [];
    if (!entry.headings.length) { assert.equal(cards.length, 0, entry.url); continue; }
    assert.equal((html.match(INLINE_CTA) || []).length, 1, `${entry.url} has one inline card`);
    assert.ok(cards[0].includes(INLINE_LINK), `${entry.url} card is tracked`);
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(match => match[1]);
    assert.ok(ld.every(json => !json.includes('inline-cta') && !json.includes('Get unstuck')), `${entry.url} JSON-LD untouched`);
  }
});

test('faq reads questions and answers from the visible FAQ section', () => {
  const body = '## Intro\n\nHi.\n\n## Common questions\n\n### Is it *free*?\nYes. Ten a day, see [pricing](/#pricing).\n\nCancel "anytime".\n\n### Does it submit?\nNo.\n\n## Try it\n\nNot a question.';
  const ok = buildPost('faq-post.md', post(`${basics}\nfaq: common-questions`, body));
  assert.deepEqual(ok.faq, [
    {question: 'Is it free?', answer: 'Yes. Ten a day, see pricing. Cancel "anytime".'},
    {question: 'Does it submit?', answer: 'No.'},
  ]);
  assert.equal(buildPost('plain.md', post(basics)).faq, null);
  assert.throws(() => buildPost('x.md', post(`${basics}\nfaq: missing-section`, body)), /"faq": no "## " heading with the anchor #missing-section/);
  assert.throws(() => buildPost('x.md', post(`${basics}\nfaq: intro`, body)), /"faq": no "## " heading/);
  assert.throws(() => buildPost('x.md', post(`${basics}\nfaq: Not An Anchor`, body)), /"faq" must be the anchor/);
});

test('a <slug>.schema.json sidecar adds JSON-LD the template does not already emit', () => {
  assert.deepEqual(parseSchema('{"@context": "https://schema.org", "@type": "ItemList", "name": "L"}'), [{'@context': 'https://schema.org', '@type': 'ItemList', name: 'L'}]);
  assert.deepEqual(parseSchema('{"@graph": [{"@type": "ItemList"}, {"@type": "HowTo"}]}').map(node => node['@type']), ['ItemList', 'HowTo']);
  for (const type of ['Article', 'BlogPosting', 'FAQPage', 'BreadcrumbList']) assert.throws(() => parseSchema(`[{"@type": "${type}"}]`, 'x.schema.json'), new RegExp(`x.schema.json: "${type}" is already on every post page`));
  assert.throws(() => parseSchema('[{"name": "no type"}]'), /needs an "@type"/);
  assert.throws(() => parseSchema('{oops'), /schema.json/);
  const withSchema = buildPost('p.md', post(basics, '![A](/blog/images/og-default.png)'), '{"@type": "ItemList"}');
  assert.deepEqual(withSchema.schema.map(node => node['@type']), ['ItemList']);
  assert.deepEqual(withSchema.images, ['/blog/images/og-default.png']);
  assert.deepEqual(buildPost('p.md', post(basics)).schema, []);
});

test('the best AI quiz solver extensions roundup is published with its Dec 23 refresh, SEO tags, images and structured data', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const url = 'https://aurasolve.io/blog/best-ai-quiz-solver-extensions';
  const res = await get('/blog/best-ai-quiz-solver-extensions');
  assert.equal(res.status, 200);
  const html = await res.text();
  const description = '8 quiz solver Chrome extensions compared for 2026: real free limits, weekly prices, and which show steps. AuraSolve starts with a free daily allowance, no card.';
  const hero = 'https://aurasolve.io/blog/images/best-ai-quiz-solver-extensions/hero-best-ai-quiz-solver-extensions.jpg';
  const title = 'Best AI Quiz Solver Extensions (2026): 8 Tools Compared, Prices Checked';
  for (const tag of [
    '<title>8 Best Quiz Solver Chrome Extensions (2026): Free and Paid</title>',
    `<h1>${title}</h1>`,
    `<meta name="description" content="${description}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    `<meta name="twitter:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above/i);
  assert.doesNotMatch(html, /10 (?:free )?questions a day/i, 'no AuraSolve daily number in the body, title or meta');

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io/, 'internal links are relative');
  assert.ok(prose.includes('You get <strong>a free daily allowance, no card needed</strong>'), 'short answer uses the free daily allowance wording');
  assert.ok(prose.includes('<strong>Free daily allowance, no card</strong>'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('FastSolve lists 10 multiple-choice solves a day'), 'FastSolve keeps its own daily figure');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve)'), 'keeps the spaced "Aura Solve" spelling');
  for (const fact of [
    '<strong>Prices checked Dec 23, 2026.</strong>',
    're-checked all vendor pages live on <strong>Dec 23, 2026</strong>',
    'Its Chrome Web Store listing shows 4.1 from 31 ratings (5K users).',
    '30 requests to start; when balance hits zero, 10 more after 12 hours, no card',
    '15 credits a week (up to 30 Chrome answers), no card required',
    'A daily allowance, 5 answers a day, 10 multiple-choice solves a day, 30 requests, or weekly credits',
    'Sources (re-checked Dec 23, 2026)',
  ]) assert.ok(prose.includes(fact), fact);
  assert.doesNotMatch(prose, /\b10 a day\b/, 'the ambiguous "10 a day" checklist item is gone');
  assert.ok(prose.includes('Read <a href="/blog/canvas-classic-vs-new-quizzes">Canvas Classic vs New Quizzes</a>, then see our <a href="/canvas-quiz-helper">Canvas quiz solver</a> page.'), 'Canvas section links the Classic vs New post and uses the "Canvas quiz solver" anchor');
  assert.doesNotMatch(prose, />Canvas quiz helper</, 'the old "Canvas quiz helper" anchor is gone');
  assert.ok(prose.includes('See our breakdown of <a href="/blog/free-ai-quiz-solver-extension">free AI quiz solver extensions</a>.'), 'free FAQ links the free roundup');
  assert.ok(prose.includes('It markets itself as &quot;The Invisible AI.&quot; See <a href="/blog/aurasolve-vs-fastsolve">AuraSolve vs FastSolve</a>.'), 'FastSolve note keeps its comparison link');
  assert.ok(prose.includes('<a href="/">aurasolve.io</a>'), 'sources link the homepage relatively');
  assert.ok(prose.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.ok(prose.includes('Only want the <a href="/blog/free-ai-quiz-solver-extension">free options</a>? We compare each free plan&#39;s limits and card rules separately.'), 'free options paragraph is kept');
  assert.ok(prose.includes('the answer lands on the page. See <a href="/blog/ai-multiple-choice-solver-extension">MCQ solver extensions</a>.'), 'quiz-page fillers bullet keeps its MCQ link');

  const pick = prose.indexOf('<h2 id="how-to-pick-a-quiz-solver-chrome-extension">How to pick a quiz solver Chrome extension</h2>');
  const types = prose.indexOf('<h2 id="which-type-of-tool-do-you-need">');
  assert.ok(pick > 0 && types > pick && prose.indexOf('<h2', pick + 1) === types, 'new section sits immediately before "Which type of tool do you need?"');
  const section = prose.slice(pick, types);
  assert.ok(section.includes('Four checks narrow it down fast:'));
  for (const href of ['/canvas-quiz-helper', '/google-forms-answer-extension', '/mylab-answers', '/install', '/quiz-solver-extension']) assert.ok(section.includes(`href="${href}"`), `new section links ${href}`);
  const toc = (prose.match(/<nav class="post-toc"[\s\S]*?<\/nav>/) || [])[0];
  assert.ok(toc, 'On this page list is rendered');
  assert.ok(toc.indexOf('href="#how-to-pick-a-quiz-solver-chrome-extension"') > 0 && toc.indexOf('href="#how-to-pick-a-quiz-solver-chrome-extension"') < toc.indexOf('href="#which-type-of-tool-do-you-need"'), 'On this page lists the new section in order');

  const faqStart = prose.indexOf('<h2 id="frequently-asked-questions">');
  const firstQuestion = prose.slice(faqStart).match(/<h3[^>]*>([^<]*)<\/h3>/)[1];
  assert.equal(firstQuestion, 'What is the best quiz solver Chrome extension?');

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/best-ai-quiz-solver-extensions\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.equal(local.length, 3);
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage', 'ItemList']);
  const [posting, , faq, list] = ld;
  assert.equal(posting.url, url);
  assert.equal(posting.headline, title);
  assert.equal(posting.description, description);
  assert.equal(posting.datePublished, '2026-12-09');
  assert.equal(posting.dateModified, '2026-12-23');
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(list.numberOfItems, list.itemListElement.length);
  assert.deepEqual(list.itemListElement.map(item => item.name), ['AuraSolve', 'QuizAce', 'FastSolve', 'Apex Vision AI', 'StudyOutlaws', 'Canvas Quiz Solver', 'CheatMate', 'Silent Student']);
  const schema = JSON.parse(await readFile(new URL('../content/blog/best-ai-quiz-solver-extensions.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(list, schema);
  assert.equal(faq.mainEntity.length, 9);
  assert.deepEqual(faq.mainEntity[0], {
    '@type': 'Question',
    name: 'What is the best quiz solver Chrome extension?',
    acceptedAnswer: {'@type': 'Answer', text: 'For answering questions right on the page in Canvas classic quizzes, Google Forms and Pearson MyLab, AuraSolve is our pick: a free daily allowance, no card needed, steps with every answer, and Pro is $8.99 a week, unlimited, cancel anytime. On other platforms, FastSolve lists the widest LMS range and StudyOutlaws covers K-12 game sites.'},
  });
  for (const question of faq.mainEntity) {
    const shown = question.name.replace(/"/g, '&quot;');
    assert.ok(html.includes(`>${shown}</h3>`), question.name);
  }

  const index = await (await get('/blog')).text();
  assert.match(index, /href="\/blog\/best-ai-quiz-solver-extensions"/);
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, /<loc>https:\/\/aurasolve.io\/blog\/best-ai-quiz-solver-extensions<\/loc>\n    <lastmod>2026-12-23<\/lastmod>/);
});

test('the Canvas Classic vs New Quizzes post is published with its Jan 1 SEO title and meta, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/canvas-classic-vs-new-quizzes';
  const url = `https://aurasolve.io${path}`;
  const title = 'Canvas Classic vs New Quizzes (2027): How to Tell Which You Have';
  const description = 'Spot Classic or New Quizzes in Canvas fast. See 2027 differences and practice quiz support, or try AuraSolve: a free daily allowance, no card needed.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/canvas-classic-vs-new-quizzes/hero-canvas-classic-vs-new-quizzes.jpg';
  for (const tag of [
    '<title>Canvas Classic vs New Quizzes: 2027 Differences Explained</title>',
    `<meta name="description" content="${description}">`,
    `<meta name="twitter:description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions|2H 2026/i);
  assert.match(html, /Updated <time datetime="2027-01-01">/, 'the post shows its Jan 1 update');

  const copy = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.doesNotMatch(copy + description, /10 (?:free )?questions/i, 'the post no longer prints an AuraSolve daily number');
  for (const phrase of [
    '<strong>AuraSolve works on Classic quizzes: start with a free daily allowance, no card needed.</strong>',
    '<td>Free daily allowance, no card needed</td>',
    'Start with a free daily allowance, no card needed. Pro is $8.99 a week',
    'It&#39;s free to try on Classic, with a free daily allowance, no card needed.',
    '<strong>Add AuraSolve to Chrome and start with a free daily allowance, no card needed.</strong>',
  ]) assert.ok(copy.includes(phrase), phrase);
  assert.ok(copy.includes('<td>10 multiple-choice answers per day</td>'), 'FastSolve keeps its own daily figure');
  assert.ok(copy.includes('<td>Available since Dec 19, 2026, depending on school setup</td>'), 'New Quizzes practice quizzes are listed as available');
  assert.doesNotMatch(copy, /planned for Q4 2026/i, 'practice quizzes are no longer described as planned');
  assert.doesNotMatch(copy, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  for (const href of ['/canvas-quiz-helper', '/blog/best-ai-quiz-solver-extensions', '/compare', '/blog/canvas-quiz-loader', '/blog/canvas-practice-quiz', '/blog/undetectable-google-forms-canvas-extensions', '/quiz-solver-extension', '/install', '/#pricing', '/#how', '/#faq']) {
    assert.ok(copy.includes(`href="${href}"`), `links ${href}`);
  }
  assert.doesNotMatch(copy, /owner asked the team|rewrite-archive/, 'the writer\'s change note is not published');

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/canvas-classic-vs-new-quizzes\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-canvas-classic-vs-new-quizzes.jpg', 'feature-comparison-two-columns.jpg', 'works-on-one-not-the-other.jpg']);
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const prose = html.slice(html.indexOf('<div class="prose">'));
  assert.ok(prose.indexOf('feature-comparison-two-columns.jpg') < prose.indexOf('<table>'), 'comparison image sits above the feature table');
  assert.ok(prose.indexOf('feature-comparison-two-columns.jpg') > prose.indexOf('id="what-s-different-classic-vs-new-quizzes"'));
  const helpers = prose.indexOf('id="which-ai-study-helpers-work-on-each"');
  assert.ok(helpers > 0 && prose.indexOf('works-on-one-not-the-other.jpg') > helpers && prose.indexOf('works-on-one-not-the-other.jpg') < prose.indexOf('<table>', helpers), 'helpers image sits above the tools table');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, , faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-10');
  assert.equal(posting.dateModified, '2027-01-01');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(posting.publisher.alternateName[0], 'Aura Solve');
  assert.equal(faq.mainEntity.length, 7);
  assert.equal(faq.mainEntity.find(question => question.name === 'Does AuraSolve work on Canvas New Quizzes?').acceptedAnswer.text, 'AuraSolve is built for Classic quizzes, and New Quizzes aren\'t listed as supported. Check which one your course uses first. It\'s free to try on Classic, with a free daily allowance, no card needed.');
  assert.match(faq.mainEntity[0].acceptedAnswer.text, /Instructure added the Practice Quiz type to New Quizzes on Dec 19, 2026/);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions/i, 'FAQ schema no longer prints a daily number');
  assert.ok(faq.mainEntity.some(question => question.name === 'Is it AuraSolve or Aura Solve?'));
  assert.match(html, /<section class="guide-links"/, 'post shows the related guides block');
  assert.match(html.slice(html.indexOf('<section class="guide-links"')), /href="\/canvas-quiz-helper"/);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2027-01-01</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');

  const helper = await (await get('/canvas-quiz-helper')).text();
  assert.ok(helper.includes(`Not sure which one you have? Our guide to <a href="${path}">Canvas Classic vs New Quizzes</a> shows how to tell`), '/canvas-quiz-helper links the post from its classic/new line');
  const related = helper.slice(helper.indexOf('<section class="guide-links related-pages"'));
  assert.ok(related.includes(`<a href="${path}">`), '/canvas-quiz-helper Related pages lists the post');
  const tools = await (await get('/tools')).text();
  assert.ok(tools.includes(`<li class="tool-card"><a href="${path}">`), '/tools lists the post');
});

test('the AuraSolve vs FastSolve post serves its Dec 19 refresh with SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/aurasolve-vs-fastsolve';
  const url = `https://aurasolve.io${path}`;
  const title = 'AuraSolve vs FastSolve (2026): Price, Platforms, Free Plan, and Which to Pick';
  const seoTitle = 'AuraSolve vs FastSolve (2026): Price, Plans, Is It Legit?';
  const description = 'AuraSolve ($8.99/wk) vs FastSolve ($9.99/wk): compare free plans, Canvas, Google Forms, MyLab, and Chrome Store ratings. Checked Dec 19, 2026.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/aurasolve-vs-fastsolve/hero-aurasolve-vs-fastsolve.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const body = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  for (const phrase of [
    'AuraSolve (also searched as Aura Solve) is our product, so we rank it first.',
    'Start with a free daily allowance, no card needed, get step-by-step explanations with every answer',
    '<td>4.1 from 31 ratings, 5K users</td>',
    'on Dec 19, 2026, the Chrome Web Store shows 4.1 from 31 ratings, 5K users and version 3.3.76, updated Dec 18, 2026.',
    '<strong>Prices and store stats re-checked Dec 19, 2026.</strong>',
    '<a href="https://fastsolve.app/free-trial" rel="noopener">free-trial page</a>',
  ]) assert.ok(body.includes(phrase), phrase);
  assert.doesNotMatch(body, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  for (const href of ['/', '/canvas-quiz-helper', '/google-forms-answer-extension', '/mylab-answers', '/blog/canvas-classic-vs-new-quizzes', '/blog/can-pearson-mylab-detect-ai', '/blog/are-ai-homework-extensions-safe', '/blog/undetectable-google-forms-canvas-extensions', '/blog/best-ai-quiz-solver-extensions', '/blog/ai-multiple-choice-solver-extension', '/blog/aurasolve-vs-cheatmate', '/compare', '/quiz-solver-extension', '/terms', '/install', '/#pricing']) {
    assert.ok(body.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  assert.equal(body.split('hero-aurasolve-vs-fastsolve.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/aurasolve-vs-fastsolve\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-aurasolve-vs-fastsolve.jpg', 'weekly-vs-long-plans.jpg', 'is-it-legit-checklist.jpg']);
  assert.match(images.find(img => img.includes('hero-aurasolve-vs-fastsolve.jpg')), /width="1200" height="630"/);
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const prose = html.slice(html.indexOf('<div class="prose">'));
  const pricing = prose.indexOf('<h2 id="price-8-99-vs-9-99-a-week-and-when-fastsolve-is-cheaper">Price: ');
  assert.ok(pricing > 0 && prose.indexOf('weekly-vs-long-plans.jpg') > pricing && prose.indexOf('weekly-vs-long-plans.jpg') < prose.indexOf('<table>', pricing), 'pricing image sits above the pricing table');
  const legit = prose.indexOf('>Is FastSolve legit? Is it safe?</h2>');
  assert.ok(legit > 0 && prose.indexOf('is-it-legit-checklist.jpg') > legit && prose.indexOf('is-it-legit-checklist.jpg') < prose.indexOf('a real product with an active listing', legit), 'checklist image sits under the legit heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.description, description);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-11');
  assert.equal(posting.dateModified, '2026-12-19');
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  assert.deepEqual(faq.mainEntity.map(question => question.name), [
    'Is FastSolve free?',
    'Is FastSolve legit?',
    'Does FastSolve work on Google Forms?',
    'Does AuraSolve work on Blackboard or Moodle?',
    'Does either tool press Submit?',
    'Which is cheaper per week?',
    'How much does AuraSolve cost?',
  ]);
  for (const question of faq.mainEntity) assert.ok(html.includes(`>${question.name}</h3>`), question.name);
  const answer = name => faq.mainEntity.find(question => question.name === name).acceptedAnswer.text;
  assert.match(answer('Is FastSolve legit?'), /a 4\.1 rating from 31 ratings \(checked Dec 19, 2026\)/);
  assert.match(answer('How much does AuraSolve cost?'), /^AuraSolve starts with a free daily allowance, no card needed\. Pro is \$8\.99 a week, unlimited, cancel anytime\./);
  assert.doesNotMatch(JSON.stringify(ld), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-19</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');

  const compare = await (await get('/compare')).text();
  assert.ok(compare.includes(`<li class="tool-card"><a href="${path}">`), '/compare lists the post');
  const roundup = await (await get('/blog/best-ai-quiz-solver-extensions')).text();
  const fastsolve = roundup.slice(roundup.indexOf('<strong>3. FastSolve.</strong>'), roundup.indexOf('<strong>4. Apex Vision AI.</strong>'));
  assert.ok(fastsolve.includes(`<a href="${path}">AuraSolve vs FastSolve</a>`), 'the roundup links the post from its FastSolve entry');
});

test('the MCQ solver extensions post serves its Jan 2 refresh with SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/ai-multiple-choice-solver-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Best AI Multiple Choice (MCQ) Solver Extensions (2027): Free & Paid Compared';
  const escapedTitle = title.replace('&', '&amp;');
  const seoTitle = 'MCQ Solver Extensions (2027): 7 AI Multiple Choice Tools';
  const description = 'Compare 7 AI MCQ solver extensions on free plans, prices and auto-fill. AuraSolve starts with a free daily allowance, no card needed. Checked Jan 2, 2027.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/ai-multiple-choice-solver-extension/hero-ai-multiple-choice-solver-extension.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${escapedTitle}</h1>`,
    `<meta property="og:title" content="${escapedTitle}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const body = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  for (const phrase of [
    'AuraSolve (also searched as Aura Solve) makes one of the tools compared, and we rank it first for its three platforms.',
    'Start with a free daily allowance, no card needed, get step-by-step explanations with every answer',
    '<td>None stated; pay as you go</td>',
    '<td>From $3 for 50 credits (a fast answer uses 0.5 credits), no subscription</td>',
    'WhatsTheAnswer&#39;s site no longer mentions free credits; packs start at 50 credits for $3.',
    'FastSolve&#39;s FAQ answers &quot;Yes&quot; to &quot;Is FastSolve really undetectable?&quot;. We haven&#39;t tested those claims and we don&#39;t make that promise for AuraSolve.',
    '<strong>Re-checked Jan 2, 2027.</strong>',
    '<td>$5.99/mo (120/mo), $9.99/mo (800/mo), $24.99/mo (unlimited); lower billed yearly ($5.42–$18.75/mo)</td>',
    '<td>$9 7-day pass (one-time), $12/month or $29 for 4 months, unlimited</td>',
    '<td>10 free AI answers/month, no card (3 instant + 7 after sign-in)</td>',
    '<a href="/blog/can-canvas-detect-chatgpt">Canvas ChatGPT detection guide</a>',
    '<a href="https://vezz.me/pricing" rel="noopener">Vezz me</a>',
  ]) assert.ok(body.includes(phrase), phrase);
  assert.doesNotMatch(body, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  for (const href of ['/', '/quiz-solver-extension', '/blog/free-ai-quiz-solver-extension', '/blog/undetectable-google-forms-canvas-extensions', '/blog/can-pearson-mylab-detect-ai', '/blog/can-canvas-detect-chatgpt', '/blog/canvas-classic-vs-new-quizzes', '/blog/are-ai-homework-extensions-safe', '/canvas-quiz-helper', '/google-forms-answer-extension', '/mylab-answers', '/blog/best-ai-quiz-solver-extensions', '/blog/aurasolve-vs-fastsolve', '/blog/aurasolve-vs-cheatmate', '/compare', '/tools', '/install', '/#pricing']) {
    assert.ok(body.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  assert.equal(body.split('hero-ai-multiple-choice-solver-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/ai-multiple-choice-solver-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-ai-multiple-choice-solver-extension.jpg', 'free-plans-day-month-credits.jpg', 'study-why-options-are-wrong.jpg']);
  assert.match(images.find(img => img.includes('hero-ai-multiple-choice-solver-extension.jpg')), /width="1200" height="630"/);
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const prose = html.slice(html.indexOf('<div class="prose">'));
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('free-plans-compared', 'free-plans-day-month-credits.jpg'), 'free plans image sits under its heading');
  assert.ok(under('use-it-to-learn-not-just-to-answer', 'study-why-options-are-wrong.jpg'), 'study image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.description, description);
  assert.equal(posting.datePublished, '2026-12-12');
  assert.equal(posting.dateModified, '2027-01-02');
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  assert.deepEqual(faq.mainEntity.map(question => question.name), [
    'What is the best free AI multiple choice solver extension?',
    'Can ChatGPT solve multiple choice questions?',
    'What is a QCM solver or MCQ answer finder?',
    'Does an MCQ solver work on Google Forms?',
    'Do these extensions press Submit?',
    'Is there an MCQ solver for screenshots?',
    'How much does AuraSolve cost?',
  ]);
  for (const question of faq.mainEntity) assert.ok(html.includes(`>${question.name}</h3>`), question.name);
  const answer = name => faq.mainEntity.find(question => question.name === name).acceptedAnswer.text;
  assert.match(answer('How much does AuraSolve cost?'), /^AuraSolve starts with a free daily allowance, no card needed\. Pro is \$8\.99 a week, unlimited, cancel anytime\./);
  assert.match(answer('What is a QCM solver or MCQ answer finder?'), /^QCM \(questionnaire à choix multiples\) is French for multiple choice questions, so a QCM solver — also searched as an MCQ answer finder AI or MCQs solver — is a tool that helps identify and explain multiple-choice answers\.$/);
  assert.doesNotMatch(JSON.stringify(ld), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2027-01-02</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');

  const compare = await (await get('/compare')).text();
  assert.ok(compare.includes(`<li class="tool-card"><a href="${path}">`), '/compare lists the post');
  const landing = await (await get('/quiz-solver-extension')).text();
  assert.ok(landing.includes(`<a href="${path}">MCQ solver extensions</a>`), '/quiz-solver-extension links the post');
  const roundup = await (await get('/blog/best-ai-quiz-solver-extensions')).text();
  assert.ok(roundup.includes(`<a href="${path}">MCQ solver extensions</a>`), 'the roundup links the post');
});

test('the screen-answer extensions post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/ai-extension-that-answers-questions-on-screen';
  const url = `https://aurasolve.io${path}`;
  const title = 'AI Extensions That Answer Questions on Your Screen (2026): Free and Paid Compared';
  const description = 'Find an AI that reads your screen and answers questions. Compare 9 extensions and prices, and try AuraSolve with a free daily allowance, no card needed.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/ai-extension-that-answers-questions-on-screen/hero-ai-extension-answers-questions-on-screen.jpg';
  for (const tag of [
    '<title>AI Extension That Answers Questions on Screen (Start Free)</title>',
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.doesNotMatch(html, /\$0\.99|first week|solver above|10 (?:free )?questions/i);
  assert.match(html, /AuraSolve \(also searched as Aura Solve\)/);

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/ai-extension-that-answers-questions-on-screen\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-ai-extension-answers-questions-on-screen.jpg', 'three-kinds-of-screen-helpers.jpg', 'page-text-vs-screenshot.jpg']);
  assert.match(images.find(img => img.includes('hero-ai-extension-answers-questions-on-screen.jpg')), /width="1200" height="630"/);
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const prose = html.slice(html.indexOf('<div class="prose">'));
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('is-there-an-ai-that-can-see-my-screen-and-answer-questions', 'three-kinds-of-screen-helpers.jpg'), 'helpers image sits under its heading');
  assert.ok(under('page-text-or-screenshot', 'page-text-vs-screenshot.jpg'), 'page text image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-13');
  assert.equal(posting.dateModified, '2026-12-29');
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  assert.equal(faq.mainEntity.length, 9);
  assert.ok(faq.mainEntity.some(question => question.name === 'How does an AI screen reader answer questions on screen?'), 'FAQ answers the screen reader query');
  for (const question of faq.mainEntity) assert.ok(html.includes(`>${question.name.replace(/'/g, '&#39;')}</h3>`), question.name);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-29</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io\//, 'internal links are relative');
  for (const link of ['/canvas-quiz-helper', '/blog/question-ai-extension', '/blog/answer-ai-extension']) assert.ok(prose.includes(`href="${link}"`), `links ${link}`);

  const compare = await (await get('/compare')).text();
  assert.ok(compare.includes(`<li class="tool-card"><a href="${path}">`), '/compare lists the post');
  for (const [landing, anchor] of [['/quiz-solver-extension', 'AI extensions that answer questions on screen'], ['/ai-homework-helper', 'AI extensions that answer questions on your screen']]) {
    const page = await get(landing);
    assert.equal(page.status, 200, landing);
    assert.ok((await page.text()).includes(`<a href="${path}">${anchor}</a>`), `${landing} links the post`);
  }
});

test('the best free AI quiz solver post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/free-ai-quiz-solver-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Best Free AI Quiz Solver (2026): What Each Free Plan Really Gives You';
  const description = 'Which AI quiz solvers are actually free with no card? Compare daily limits, hidden caps, and weekly prices for AuraSolve, Solvely, FastSolve, and QuizAce.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/free-ai-quiz-solver-extension/hero-free-ai-quiz-solver-limits.jpg';
  for (const tag of [
    '<title>Best Free AI Quiz Solver (2026): Real Limits, No-Card Picks</title>',
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.doesNotMatch(html, /\$0\.99|first week|solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.doesNotMatch(prose, /10 (?:free )?questions a day|10\/day|70 a week|AuraSolve's 70/i, 'no unconfirmed AuraSolve daily number');
  assert.ok(prose.includes('$3.99 intro week, then $8.99/week'), 'table shows Solvely\'s intro-week price');
  assert.ok(prose.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve)'), 'brand variant in the disclosure');
  assert.ok(prose.includes('checked Dec 22, 2026'), 'Dec 22 refresh date in the disclosure');
  assert.ok(prose.includes('$11.99/month Pro'), 'Ask Screen Pro price from the Dec 22 check');
  assert.ok(prose.includes('No card required for free plan; trials need a card'), 'StudyOutlaws free plan card rule from the Dec 22 check');
  assert.match(prose, /<td><strong>AuraSolve<\/strong><\/td>\s*<td><strong>Free daily allowance, number not stated<\/strong><\/td>/, 'weekly table states no AuraSolve number');
  assert.deepEqual([...prose.matchAll(/<a href="\/canvas-quiz-helper">([^<]+)<\/a>/g)].map(match => match[1]), ['Canvas quiz solver']);
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io/, 'internal links are relative');

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/free-ai-quiz-solver-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-free-ai-quiz-solver-limits.jpg', 'no-card-needed.jpg', 'learn-from-the-steps.jpg']);
  assert.match(images.find(img => img.includes('hero-free-ai-quiz-solver-limits.jpg')), /width="1200" height="630"/);
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('free-plans-compared', 'no-card-needed.jpg'), 'no-card image sits under its heading');
  assert.ok(under('use-your-free-answers-to-learn', 'learn-from-the-steps.jpg'), 'steps image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-14');
  assert.equal(posting.dateModified, '2026-12-22');
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  assert.equal(faq.mainEntity.length, 7);
  for (const question of faq.mainEntity) assert.ok(html.includes(`>${question.name}</h3>`), question.name);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-22</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');

  const compare = await (await get('/compare')).text();
  assert.ok(compare.includes(`<li class="tool-card"><a href="${path}">`), '/compare lists the post');
  const backlinks = {
    '/quiz-solver-extension': 'best free AI quiz solver',
    '/blog/best-ai-quiz-solver-extensions': 'free options',
    '/compare/solvely': 'Free AI quiz solver extensions compared',
  };
  for (const [page, anchor] of Object.entries(backlinks)) {
    const res = await get(page);
    assert.equal(res.status, 200, page);
    assert.ok((await res.text()).includes(`<a href="${path}">${anchor}</a>`), `${page} links the post as "${anchor}"`);
  }
});

test('the Canvas Quiz Loader post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/canvas-quiz-loader';
  const url = `https://aurasolve.io${path}`;
  const title = 'Canvas Quiz Loader (2026): Does It Still Work, Is It Safe, and What to Use Instead';
  const description = 'Does the Canvas Quiz Loader extension still work? See v0.6.0 fixes, safety notes, and free AI options for first attempts. Checked Dec 22, 2026.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/canvas-quiz-loader/hero-canvas-quiz-loader.jpg';
  for (const tag of [
    '<title>Canvas Quiz Loader Extension (2026): Fixes, Safety and Alt</title>',
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.doesNotMatch(html, /\$0\.99|first week|solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.doesNotMatch(prose, /10 (?:free )?questions a day|10\/day/i, 'no AuraSolve daily number');
  assert.ok(prose.includes('a free daily allowance, no card needed'), 'free plan wording');
  assert.ok(prose.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io/, 'internal links are relative');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve)'), 'brand variant in the disclosure');
  assert.ok(prose.includes('checked Dec 22, 2026'), 'Dec 22 refresh date in the disclosure');
  assert.ok(prose.includes('40K users'), 'user count from the Dec 22 check');
  assert.deepEqual([...prose.matchAll(/<a href="\/canvas-quiz-helper">([^<]+)<\/a>/g)].map(match => match[1]), ['Canvas quiz solver', 'Canvas quiz solver']);

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/canvas-quiz-loader\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-canvas-quiz-loader.jpg', 'troubleshooting-checklist.jpg', 'refill-vs-explain.jpg']);
  assert.match(images.find(img => img.includes('hero-canvas-quiz-loader.jpg')), /width="1200" height="630"/);
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('why-is-my-canvas-quiz-loader-not-working', 'troubleshooting-checklist.jpg'), 'checklist image sits under its heading');
  assert.ok(under('which-type-of-tool-do-you-need', 'refill-vs-explain.jpg'), 'refill-vs-explain image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-15');
  assert.equal(posting.dateModified, '2026-12-22');
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  assert.equal(faq.mainEntity.length, 8);
  for (const question of faq.mainEntity) assert.ok(html.includes(`>${question.name.replaceAll("'", '&#39;')}</h3>`), question.name);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.deepEqual([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]), ['/blog/quizlet-extension', '/blog/view-canvas-quiz-answers-after-submitting', '/blog/canvas-practice-quiz']);
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-22</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');

  const compare = await (await get('/compare')).text();
  assert.ok(compare.includes(`<li class="tool-card"><a href="${path}">`), '/compare lists the post');
  const helper = await (await get('/canvas-quiz-helper')).text();
  assert.ok(helper.includes(`<a href="${path}">Canvas Quiz Loader</a>`), '/canvas-quiz-helper links the post');
  for (const page of ['/blog/canvas-classic-vs-new-quizzes', '/quiz-solver-extension']) {
    const res = await get(page);
    assert.equal(res.status, 200, page);
    assert.ok((await res.text()).includes(`<a href="${path}">Canvas Quiz Loader</a>`), `${page} links the post as "Canvas Quiz Loader"`);
  }
});

test('the AI homework extensions safety post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/are-ai-homework-extensions-safe';
  const url = `https://aurasolve.io${path}`;
  const title = 'Are AI Homework Chrome Extensions Safe? Permissions Explained (2026)';
  const description = 'What AI homework Chrome extensions can access, what &#39;read and change all your data&#39; means, and the permissions of 8 tools, checked Dec 2026.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/are-ai-homework-extensions-safe/hero-are-ai-homework-extensions-safe.jpg';
  for (const tag of [
    '<title>Are AI Homework Extensions Safe? Permissions Explained 2026</title>',
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1);
  assert.doesNotMatch(html, /\$0\.99|first week|solver above/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.doesNotMatch(prose, /10 (?:free )?questions a day|10\/day/i, 'no AuraSolve daily number');
  assert.ok(prose.includes('a free daily allowance, no card needed'), 'free plan wording');
  assert.ok(prose.includes('Free daily allowance, no card needed'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('<td>10 questions/day</td>'), 'FastSolve keeps its own daily figure');
  assert.ok(prose.includes('$3.99 intro week, then $8.99/week'), 'table shows Solvely\'s intro-week price');
  assert.ok(prose.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io/, 'internal links are relative');

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/are-ai-homework-extensions-safe\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-are-ai-homework-extensions-safe.jpg', 'three-parts-of-safe.jpg', 'current-tab-vs-all-sites.jpg']);
  assert.match(images.find(img => img.includes('hero-are-ai-homework-extensions-safe.jpg')), /width="1200" height="630"/);
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('what-safe-means-for-an-ai-homework-extension', 'three-parts-of-safe.jpg'), 'three-parts image sits under its heading');
  assert.ok(under('what-does-read-and-change-all-your-data-on-all-websites-mean', 'current-tab-vs-all-sites.jpg'), 'current-tab image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-16');
  assert.equal(posting.dateModified, '2026-12-16');
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  assert.equal(faq.mainEntity.length, 8);
  for (const question of faq.mainEntity) assert.ok(html.includes(`>${question.name.replaceAll("'", '&#39;').replaceAll('"', '&quot;')}</h3>`), question.name);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.deepEqual([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]), ['/blog/quizlet-extension', '/blog/view-canvas-quiz-answers-after-submitting', '/blog/canvas-practice-quiz']);
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-16</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');

  const compare = await (await get('/compare')).text();
  assert.ok(compare.includes(`<li class="tool-card"><a href="${path}">`), '/compare lists the post');
  const solvely = await (await get('/compare/solvely')).text();
  assert.ok(solvely.includes(`<a href="${path}">are AI homework extensions safe?</a>`), '/compare/solvely links the post');
  const related = (await (await get('/ai-homework-helper')).text()).split('<section class="guide-links related-pages"')[1];
  assert.ok(related.includes(`<a href="${path}">`), '/ai-homework-helper Related pages lists the post');
  const privacy = await (await get('/privacy')).text();
  const permissions = privacy.slice(privacy.indexOf('<h2>Browser permissions</h2>'), privacy.indexOf('<h2>This website</h2>'));
  assert.ok(permissions.includes(`<a href="${path}">are AI homework extensions safe</a>`), '/privacy links the post from its Browser permissions section');
});

test('the Answer AI extension post serves its Dec 31 refresh with SEO tags, verified prices, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/answer-ai-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Answer AI Extension for Chrome (2026): AnswerAI vs AnswersAi vs Answerly, and Which Fits Your Quiz Page';
  const seoTitle = 'Answer AI Extension for Chrome (2026): Start Free Today';
  const description = 'Start with a free daily allowance, no card needed. Compare AuraSolve with the Answer AI extension for Chrome, AnswersAi and Answerly AI before you install.';
  const escapedDescription = description.replaceAll('&', '&amp;');
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/answer-ai-extension/hero-answer-ai-extension.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${escapedDescription}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(seoTitle.length <= 60 && !seoTitle.includes('&'), 'SEO title fits in 60 characters without an ampersand');
  assert.ok(description.length >= 110 && description.length <= 165, `description is ${description.length} characters`);
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);
  assert.match(html, /Updated <time datetime="2026-12-31">/, 'the post shows its updated date');

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.doesNotMatch(prose + description, /10 (?:free )?questions a day|10 a day/i, 'no AuraSolve daily number');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve)'), 'keeps the spaced brand spelling');
  assert.ok(prose.includes('Free daily allowance, no card needed'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https:\/\/aurasolve\.io/, 'internal links are relative');
  for (const href of ['/blog/are-ai-homework-extensions-safe', '/blog/ai-extension-that-answers-questions-on-screen', '/blog/best-ai-quiz-solver-extensions', '/blog/free-ai-quiz-solver-extension', '/blog/undetectable-google-forms-canvas-extensions', '/blog/question-ai-extension', '/google-forms-answer-extension', '/mylab-answers', '/quiz-solver-extension', '/ai-homework-helper', '/install', '/#pricing', '/']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
  }
  assert.deepEqual([...prose.matchAll(/<a href="\/canvas-quiz-helper">([^<]+)<\/a>/g)].map(match => match[1]), ['Canvas quiz solver', 'Canvas quiz solver']);
  for (const price of [
    'Free version with &quot;limited access&quot; (listing)',
    'iOS App Store: Pro-Weekly $2.99, Pro-Monthly $9.99, Pro-Yearly $71.90 or $99.99 (Dec 31, 2026)',
    'Paid app; FAQ says &quot;the first five questions for free on the mobile app&quot;',
    '$12.99/month, or $39.99/year ($3.33/month billed annually) per its FAQ',
    '$12.99/month (&quot;one plan, everything included&quot;, cancel anytime)',
    'Chrome: 1K users, 5.0 from 27 ratings. Firefox: 123 users, 3.0 from 2 reviews',
    'the Chrome Web Store showed 19 users and 1 rating (5.0) on Dec 31, 2026',
  ]) assert.ok(prose.includes(price), price);
  assert.doesNotMatch(prose, /Web Limited Plan|\$8\.33\/month|5 answers a day \(reset at midnight\)|200 Quiz Solver uses|17 users|18 users|2K users|740 users|100K users|1,392|12,532|Dec 17, 2026|Dec 24, 2026/, 'dropped older prices and store counts');
  for (const source of ['<a href="https://answersai.com/faq" rel="noopener">AnswersAi FAQ</a>', '<a href="https://getanswerlyai.com/" rel="noopener">Answerly AI homepage</a>', '<a href="https://answerai.pro/pricing" rel="noopener">AnswerAI pricing</a>', '<a href="/">aurasolve.io</a>']) {
    assert.ok(prose.includes(source), source);
  }
  assert.ok(prose.includes('>Sources (rechecked Dec 31, 2026)</h2>'), 'sources heading shows the recheck date');

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/answer-ai-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-answer-ai-extension.jpg', 'three-answer-ai-products.jpg', 'sidebar-vs-on-page.jpg']);
  assert.equal(prose.split('hero-answer-ai-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration (?:of|comparing) [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('which-answer-ai-do-you-mean', 'three-answer-ai-products.jpg'), 'three-products image sits under its heading');
  assert.ok(under('sidebar-vs-on-page-why-the-workflow-matters-on-a-quiz', 'sidebar-vs-on-page.jpg'), 'sidebar image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-17');
  assert.equal(posting.dateModified, '2026-12-31');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'"));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Is Answer AI free?',
    'What is the official Answer AI website?',
    'How much do AnswersAi and Answerly AI cost?',
    'Is the Answer AI extension safe?',
    'Does Answer AI work on Canvas?',
    'Is AnswerAI the same as AnswersAi?',
    "What's a free Answer AI alternative for Google Forms or MyLab?",
    'Which Answer AI Chrome extension is best for Canvas, Google Forms or MyLab?',
    'Which AI question solver extension answers questions on the page?',
    'How do I cancel Answer AI Pro?',
    'Is there an undetectable Answer AI alternative?',
  ]);
  const answer = name => faq.mainEntity.find(question => question.name === name).acceptedAnswer.text;
  for (const phrase of ['free version with limited access', 'Pro-Weekly $2.99 and Pro-Monthly $9.99', 'AuraSolve starts with a free daily allowance, no card needed.']) assert.ok(answer('Is Answer AI free?').includes(phrase), phrase);
  for (const site of ['answerai.pro', 'answersai.ai', 'answersai.com', 'getanswerlyai.com']) assert.ok(answer('What is the official Answer AI website?').includes(site), site);
  for (const phrase of ['$12.99/month', '$39.99/year', '$8.99 a week']) assert.ok(answer('How much do AnswersAi and Answerly AI cost?').includes(phrase), phrase);
  assert.equal(faq.mainEntity.length, 11, 'FAQPage has 11 questions');
  assert.doesNotMatch(JSON.stringify(faq), /free AI solver extension\?|AI problem solver extension/i, 'no free-solver or problem-solver FAQ');
  assert.ok(prose.includes('<a href="/quiz-solver-extension">free ai solver extension</a>'), 'free solver pointer links /quiz-solver-extension');
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|10 a day|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-31</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Question AI extension post is published with its SEO tags, verified prices, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/question-ai-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Question AI Extension (2027): Chrome Features, Shortcuts, Pricing, Safety, and Best Alternative';
  const seoTitle = 'Question AI Extension 2027: Is It Free and Safe to Use?';
  const description = 'Get the official Question AI Extension for Chrome and see what\'s free and if it\'s safe. Or try AuraSolve: a free daily allowance, no card needed.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/question-ai-extension/hero-question-ai-extension.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description.replaceAll('\'', '&#39;')}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) is our product.'), 'disclosure line');
  assert.ok(prose.includes('Free daily allowance, no card needed'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  for (const href of ['/blog/answer-ai-extension', '/blog/free-ai-quiz-solver-extension', '/blog/are-ai-homework-extensions-safe', '/ai-homework-helper', '/canvas-quiz-helper', '/blog/undetectable-google-forms-canvas-extensions', '/blog/quizard-extension', '/blog/can-pearson-mylab-detect-ai', '/install', '/#pricing', '/']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
  }
  assert.ok(prose.includes('<a href="/blog/answer-ai-extension">Answer AI extension</a> guide'), 'Answer AI routing line uses the "Answer AI extension" anchor');
  for (const price of [
    'Starter: 2 solves (free)',
    'Pro $3.99 intro week, then $8.99/week (Dec 25, 2026)',
    'US App Store: Plus-Weekly $6.99, Pro-Monthly $8.99 (Jan 1, 2027)',
    'US App Store: Pro-Weekly $2.99 (Dec 25, 2026)',
    'still returned <strong>404</strong> on Jan 1, 2027',
    'Re-checked Jan 1, 2027, it showed 100K users, 4.7 from 2.2K ratings (2,179 on chrome-stats.com)',
    'Yes, we offer a free version with limited usage.',
  ]) assert.ok(prose.includes(price), price);
  for (const [name, price] of [['Plus-Weekly', '$6.99'], ['Pro-Monthly', '$8.99'], ['DPro - Monthly', '$9.99'], ['Plus-Monthly', '$11.99']]) {
    assert.match(prose, new RegExp(`<td>Question\\.AI ${name}</td>\\s*<td>\\${price}</td>`), `${name} ${price}`);
  }
  assert.doesNotMatch(prose, /not checked today/i, 'no stale "price not checked" notes');
  assert.ok(prose.includes('<a href="https://solvely.ai/pricing" rel="noopener">solvely.ai/pricing</a>'), 'sources list Solvely pricing');
  assert.ok(prose.includes('Sources (retrieved Dec 18, 2026; key listings &amp; pricing re-checked Dec 25, 2026; QuestionAI Chrome listing &amp; App Store pricing Jan 1, 2027)'), 'sources heading notes the Jan 1 re-check');
  assert.doesNotMatch(prose, /QuestionAI Form Assistant/, 'the outdated listing quote is gone');

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/question-ai-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-question-ai-extension.jpg', 'browser-availability.jpg', 'sidebar-vs-on-page-question-ai.jpg']);
  assert.equal(prose.split('hero-question-ai-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('question-ai-for-firefox-and-safari-does-it-exist', 'browser-availability.jpg'), 'browser image sits under its heading');
  assert.ok(under('which-type-of-tool-do-you-need', 'sidebar-vs-on-page-question-ai.jpg'), 'sidebar image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-18');
  assert.equal(posting.dateModified, '2027-01-01');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'"));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Is the Question AI extension free?',
    'How do I add the Question AI extension to Chrome?',
    'Is there a Question AI app for iPhone or Android?',
    'What is the Question AI extension shortcut key?',
    'Is there a Question AI extension for Firefox or Safari?',
    'Is Question AI legit and safe for Chrome?',
    'Does Question AI or AuraSolve work on LockDown Browser or Google Forms locked mode?',
    "What's the best Question AI alternative for Canvas, Google Forms or MyLab?",
    'Is there a free AI question solver extension that fills quiz answers on the page?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2027-01-01</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');

  const helper = await get('/ai-homework-helper');
  assert.equal(helper.status, 200);
  const helperHtml = await helper.text();
  const helperProse = helperHtml.slice(helperHtml.indexOf('<div class="prose">'), helperHtml.indexOf('</article>'));
  assert.ok(helperProse.includes(`our <a href="${path}">Question AI extension</a> review`), '/ai-homework-helper links the post from its intro');
  assert.equal(helperProse.split(`href="${path}"`).length - 1, 2, '/ai-homework-helper links the post from its intro and Keep going');
});

test('the Pearson MyLab detection post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/can-pearson-mylab-detect-ai';
  const url = `https://aurasolve.io${path}`;
  const title = 'Can Pearson MyLab Detect AI, Tab Switching, or Extensions? (2026 Guide)';
  const seoTitle = 'Can Pearson MyLab Detect Cheating, AI or Tab Switching?';
  const description = 'What Pearson MyLab can see on homework vs LockDown Browser quizzes: time, tab switching, copy-paste, screenshots, ChatGPT and Gemini. Checked Dec 28, 2026.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/can-pearson-mylab-detect-ai/hero-can-pearson-mylab-detect-ai.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) is our product.'), 'disclosure line');
  assert.ok(prose.includes('Free daily allowance, no card needed'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('is currently unable to detect if an answer is being produced by ChatGPT'), 'quotes Pearson on ChatGPT detection');
  assert.ok(prose.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  for (const href of ['/blog/undetectable-google-forms-canvas-extensions', '/blog/can-canvas-detect-chatgpt', '/blog/can-google-forms-detect-ai', '/blog/are-ai-homework-extensions-safe', '/mylab-answers', '/blog/best-ai-quiz-solver-extensions', '/install', '/#pricing']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
  }
  for (const source of [
    '<a href="https://www.pearson.com/content/dam/global-store/en-ca/resources/overcoming-cheating-mylab-2.pdf" rel="noopener">',
    '<a href="https://support.pearson.com/getsupport/s/article/XL-MyLab-Courses-Using-the-Pearson-LockDown-Browser" rel="noopener">',
    '<a href="https://examclutch.com/pricing" rel="noopener">ExamClutch pricing</a>',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['Pearson AI Study Tool', 'Canvas Quiz Solver', 'Silent Student', 'Apex Vision AI', 'ExamClutch']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong></td>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/can-pearson-mylab-detect-ai\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-can-pearson-mylab-detect-ai.jpg', 'homework-vs-locked-test.jpg', 'on-page-mylab-practice.jpg']);
  assert.equal(prose.split('hero-can-pearson-mylab-detect-ai.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration (?:of|split in two)[^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('what-pearson-mylab-actually-tracks-on-homework-vs-proctored-tests', 'homework-vs-locked-test.jpg'), 'homework vs test image sits under its heading');
  assert.ok(under('where-aurasolve-fits-and-where-it-doesn-t', 'on-page-mylab-practice.jpg'), 'on-page practice image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-19');
  assert.equal(posting.dateModified, '2026-12-28');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'"));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Can Pearson MyLab detect cheating?',
    'Can Pearson MyLab detect AI like ChatGPT or Gemini?',
    'Can Pearson MyLab detect switching tabs?',
    'Can Pearson detect switching tabs during a quiz?',
    'Does Pearson know if you copy and paste?',
    'Can Pearson see if you screenshot?',
    'Does Pearson MyMathLab use LockDown Browser or record your webcam?',
    'Do Chrome extensions work inside Pearson LockDown Browser?',
    'What is the safest AI tool for Pearson MyLab practice?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-28</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Gauth AI Chrome extension post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/gauth-ai-chrome-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Gauth AI Chrome Extension: Is There an Official Extension in 2026? (+ 5 Alternatives)';
  const seoTitle = 'Gauth AI Chrome Extension (2026): What to Use Instead';
  const description = 'Looking for the Gauth extension for Chrome? No official one is live. Compare 5 alternatives and try AuraSolve with a free daily allowance, no card needed.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/gauth-ai-chrome-extension/hero-gauth-ai-chrome-extension.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) is our product.'), 'disclosure line');
  assert.ok(prose.includes('there is no live official Gauth Chrome extension on the Chrome Web Store'), 'short answer');
  assert.ok(prose.includes('Free daily allowance, no card needed'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('Gauth PLUS $11.99/month, $31.99/quarter or $99.99/year'), 'table lists Gauth PLUS prices');
  assert.ok(prose.includes('Add AuraSolve to Chrome and start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  for (const href of ['/blog/are-ai-homework-extensions-safe', '/blog/question-ai-extension', '/blog/best-ai-quiz-solver-extensions', '/blog/undetectable-google-forms-canvas-extensions', '/blog/can-pearson-mylab-detect-ai', '/install', '/#pricing', '/']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
  }
  for (const source of [
    '<a href="https://apps.apple.com/us/app/gauth-ai-study-companion/id1542571008" rel="noopener">',
    '<a href="https://www.gauth.com/plus" rel="noopener">Gauth pricing</a>',
    '<a href="https://chrome-stats.com/d/aahodnigalncogkhfolddkmkklijeoap" rel="noopener">',
    '<a href="https://chrome-stats.com/d/aljcineoligadngfdamhaennofmhflpb" rel="noopener">',
    '<a href="https://apexvision.ai/pricing" rel="noopener">Apex Vision AI pricing</a>',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['AuraSolve', 'Gauth \\(official\\)', 'Question\\.AI', 'Quizard AI', 'Apex Vision AI', 'Solvely']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/gauth-ai-chrome-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-gauth-ai-chrome-extension.jpg', 'spot-lookalike-extensions.jpg', 'three-types-of-homework-tools.jpg']);
  assert.equal(prose.split('hero-gauth-ai-chrome-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('why-searching-gauth-chrome-extension-is-confusing-right-now', 'spot-lookalike-extensions.jpg'), 'lookalike image sits under its heading');
  assert.ok(under('which-type-of-tool-do-you-actually-need', 'three-types-of-homework-tools.jpg'), 'tool types image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-20');
  assert.equal(posting.dateModified, '2026-12-29');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Does Gauth AI have an official Chrome extension in 2026?',
    'Why was the Gauth AI Chrome extension removed from the Chrome Web Store?',
    'Is there an "undetectable" Gauth Chrome extension for Canvas, Google Forms, or Pearson MyLab?',
    'What is the best free Chrome extension alternative to Gauth?',
    'How much does Gauth cost without a Chrome extension?',
    'Can I install the old Gauthmath extension in Chrome?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-29</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Quizard extension post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/quizard-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Quizard Extension (2026): Chrome Features, Free Limits, Pricing, "Not Working" Fixes, and an On-Page Alternative';
  const seoTitle = 'Quizard Extension (2026): Free Limits, Pricing, Not Working?';
  const description = 'Quizard extension explained (Dec 2026): what it does, free limits, US App Store prices, not-working checks, Quizard vs Quizzard, and alternatives compared.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/quizard-extension/hero-quizard-extension.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title.replaceAll('"', '&quot;')}</h1>`,
    `<meta property="og:title" content="${title.replaceAll('"', '&quot;')}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>AuraSolve makes one of the tools compared on this page</strong>'), 'disclosure line');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) is a Chrome extension built for practice'), 'brand spelling line');
  assert.ok(prose.includes('The Quizard extension is <strong>Quizard AI - Homework Tutor</strong>'), 'short answer');
  assert.ok(prose.includes('&quot;Quizzard&quot; with two z&#39;s is a different extension that searches public Quizlet study sets.'), 'Quizard and Quizzard are told apart');
  assert.doesNotMatch(prose, /Quizzzard|Quizzard AI/, 'no misspelled product names');
  assert.ok(prose.includes('A free daily allowance, no card needed; no API key'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('<td>Unlimited answers weekly</td>\n<td>$6.99</td>'), 'pricing table lists the US App Store weekly price');
  assert.ok(prose.includes('start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/quiz-solver-extension"/);
  for (const href of ['/blog/question-ai-extension', '/blog/gauth-ai-chrome-extension', '/canvas-quiz-helper', '/blog/best-ai-quiz-solver-extensions', '/blog/are-ai-homework-extensions-safe', '/blog/free-ai-quiz-solver-extension', '/install', '/']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
  }
  for (const source of [
    '<a href="https://chromewebstore.google.com/detail/quizard-ai-homework-tutor/kfnboibnjcpldbmeielppdepcpliogeb" rel="noopener">',
    '<a href="https://extension.quizard.ai/" rel="noopener">',
    '<a href="https://apps.apple.com/us/app/quizard-ai-homework-helper/id1667996582" rel="noopener">',
    '<a href="https://chromewebstore.google.com/detail/quizzard/oidgiplmcfbadgmofhjicgonldhkbooe" rel="noopener">',
    '<a href="https://quizzardapp.com/home" rel="noopener">',
    '<a href="https://apexvision.ai/pricing" rel="noopener">Apex Vision AI pricing</a>',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['Quizard AI', 'AuraSolve', 'Question\\.AI', 'Apex Vision AI', 'Quizzard']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/quizard-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-quizard-extension.jpg', 'quizard-vs-quizzard.jpg', 'extension-troubleshooting.jpg']);
  assert.equal(prose.split('hero-quizard-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('quizard-vs-quizzard-which-extension-did-you-mean', 'quizard-vs-quizzard.jpg'), 'Quizard vs Quizzard image sits under its heading');
  assert.ok(under('quizard-extension-not-working-quick-checks', 'extension-troubleshooting.jpg'), 'troubleshooting image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-21');
  assert.equal(posting.dateModified, '2026-12-21');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'What is the Quizard extension?',
    'Is Quizard the same as Quizzard?',
    'Is the Quizard extension free?',
    'Why is my Quizard extension not working?',
    'Is there a Quizard extension for Firefox?',
    'What is a good alternative to the Quizard extension for Canvas, Google Forms, or MyLab?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-21</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Photomath extension post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/photomath-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Photomath Extension (2026): Is There an Official Chrome or Firefox Add-On? Look-Alikes and Desktop Alternatives';
  const seoTitle = 'Photomath Extension (2026): Chrome, Firefox and Alternatives';
  const description = 'No official Photomath Chrome or Firefox extension exists; it&#39;s mobile only. See which store listings are look-alikes, Plus pricing, and desktop alternatives.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/photomath-extension/hero-photomath-extension.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>AuraSolve makes one of the tools compared on this page</strong>'), 'disclosure line');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) is a Chrome extension for practice'), 'brand spelling line');
  assert.ok(prose.includes('There is no official Photomath Chrome or Firefox extension.'), 'short answer');
  assert.ok(prose.includes('A free daily allowance, no card needed; no API key'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/blog/are-ai-homework-extensions-safe', '/blog/gauth-ai-chrome-extension', '/blog/best-ai-quiz-solver-extensions', '/mylab-answers', '/canvas-quiz-helper', '/install', '/terms', '/']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
  }
  for (const source of [
    '<a href="https://photomath.com/install/" rel="noopener">',
    '<a href="https://apps.apple.com/us/app/photomath/id919087726" rel="noopener">',
    '<a href="https://chromewebstore.google.com/detail/download-photomath-for-wi/aiifbedbcodomaamjeomhchffhajeobj" rel="noopener">',
    '<a href="https://chromewebstore.google.com/detail/photo-math-solver/dcnlmohkchmacikgjmnhleahhbnlfjaf" rel="noopener">',
    '<a href="https://www.wolframalpha.com/pro/pricing/students" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['Photomath', 'AuraSolve', 'Photo Math Solver', 'Mathway', 'Wolfram\\|Alpha', 'Apex Vision AI', 'QuizAce']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/photomath-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-photomath-extension.jpg', 'lookalike-store-listings.jpg', 'four-types-of-math-tools.jpg']);
  assert.equal(prose.split('hero-photomath-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('watch-out-what-s-actually-on-the-chrome-web-store-and-firefox-add-ons', 'lookalike-store-listings.jpg'), 'look-alike image sits under its heading');
  assert.ok(under('which-type-of-tool-do-you-actually-need', 'four-types-of-math-tools.jpg'), 'tool types image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-22');
  assert.equal(posting.dateModified, '2026-12-22');
  assert.equal(posting.description, description.replaceAll('&#39;', "'"));
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Does Photomath have an official Chrome extension?',
    'Is there a Photomath extension for Firefox?',
    'Is "Photo Math Solver" on the Chrome Web Store made by Photomath?',
    'Can you use Photomath on a PC or laptop?',
    'Is Photomath free in 2026, and is it owned by Google?',
    'Is Photomath still active in 2026?',
    'What is the best Photomath alternative for Canvas and Pearson MyLab?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-22</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Brainly extension post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/brainly-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Brainly Extension (2026): Official Chrome Add-On, Moderation Tool Mix-Up, Pricing and Alternatives';
  const seoTitle = 'Brainly Extension (2026): Official Chrome Add-On, Pricing';
  const description = 'Which Brainly Chrome extension is official? Compare the official 50K-user add-on, look-alike listings, 2026 pricing, Firefox status, and top alternatives.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/brainly-extension/hero-brainly-extension.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>AuraSolve makes one of the tools compared on this page</strong>'), 'disclosure line');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) is a Chrome extension for practice'), 'brand spelling line');
  assert.ok(prose.includes('The official Brainly Chrome extension is <strong>Brainly Homework Help</strong>'), 'short answer');
  assert.ok(prose.includes('A free daily allowance, no card needed; no API key'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.ok(prose.includes('<a href="/canvas-quiz-helper">Canvas quiz solver</a>'), 'Canvas quiz helper anchor');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/blog/photomath-extension', '/compare/solvely', '/canvas-quiz-helper', '/blog/are-ai-homework-extensions-safe', '/blog/undetectable-google-forms-canvas-extensions', '/install', '/terms', '/']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
  }
  for (const source of [
    '<a href="https://chromewebstore.google.com/detail/brainly-homework-help/gfecjpfhkebjjmanebmejoflhajdgbpa" rel="noopener">',
    '<a href="https://chromewebstore.google.com/detail/brainly-extension/ijofdkcgmllnglhpillpmbjabpollcln" rel="noopener">',
    '<a href="https://extensionauditor.com/scan/brainlyai-jidibbdfcjhbcmbfhjkelkfnmnhdebdl" rel="noopener">',
    '<a href="https://apps.apple.com/us/app/brainly-your-personal-tutor/id745089947" rel="noopener">',
    '<a href="https://ai-explorer.io/en/tools/brainly" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['Brainly Homework Help', 'AuraSolve', 'Apex Vision AI', 'Solvely', 'QuizAce', 'FastSolve']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/brainly-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-brainly-extension.jpg', 'which-listing-is-official.jpg', 'types-of-homework-tools.jpg']);
  assert.equal(prose.split('hero-brainly-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('which-brainly-extension-is-actually-official', 'which-listing-is-official.jpg'), 'official listing image sits under its heading');
  assert.ok(under('which-type-of-tool-do-you-actually-need', 'types-of-homework-tools.jpg'), 'tool types image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-23');
  assert.equal(posting.dateModified, '2026-12-23');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'What is the official Brainly Chrome extension?',
    'Is the "Brainly Extension" with 21 users official?',
    'Is Brainly free in 2026?',
    'Is there an official Brainly Firefox extension?',
    'Does Brainly Homework Help work on Canvas, Google Forms, or Pearson MyLab?',
    'What is the best Brainly extension alternative for practice quizzes?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-23</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Coursology extension post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/coursology-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Coursology Extension (2026): Both Chrome Add-Ons, Pricing, Daily Caps and Alternatives';
  const seoTitle = 'Coursology Extension (2026): Pricing, Caps and Alternatives';
  const description = 'Compare both official Coursology Chrome extensions, 2026 pricing, daily caps, Safari status, and top alternatives like AuraSolve and QuizAce.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/coursology-extension/hero-coursology-extension.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>AuraSolve makes one of the tools compared on this page</strong>'), 'disclosure line');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) is a Chrome extension for practice'), 'brand spelling line');
  assert.ok(prose.includes('Coursology has two official Chrome extensions from Coursology LLC'), 'short answer');
  assert.ok(prose.includes('A free daily allowance, no card needed; no API key'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.ok(prose.includes('<a href="/canvas-quiz-helper">Canvas quiz solver</a>'), 'Canvas quiz helper anchor');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/blog/canvas-classic-vs-new-quizzes', '/canvas-quiz-helper', '/blog/are-ai-homework-extensions-safe', '/blog/undetectable-google-forms-canvas-extensions', '/install', '/terms', '/']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
  }
  for (const source of [
    '<a href="https://chromewebstore.google.com/detail/coursology/ldgogjlogbecagpdpfomiiebiaeilgpd" rel="noopener">',
    '<a href="https://chromewebstore.google.com/detail/coursology-discuss/nopfbbnipoecogbaomeilghkalpahahe" rel="noopener">',
    '<a href="https://coursology.com/legal/acceptable-use" rel="noopener">',
    '<a href="https://apps.apple.com/us/app/coursology-learn-anything/id6451455173" rel="noopener">',
    '<a href="https://addons.mozilla.org/en-US/firefox/search/?q=coursology" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['AuraSolve', 'Coursology', 'QuizAce', 'Apex Vision AI', 'Solvely', 'FastSolve', 'StudyOutlaws']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/coursology-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-coursology-extension.jpg', 'pricing-and-daily-caps.jpg', 'types-of-study-extensions.jpg']);
  assert.equal(prose.split('hero-coursology-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('how-much-does-coursology-cost-free-tier-daily-caps-and-refunds', 'pricing-and-daily-caps.jpg'), 'pricing image sits under its heading');
  assert.ok(under('which-type-of-study-extension-do-you-actually-need', 'types-of-study-extensions.jpg'), 'extension types image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-24');
  assert.equal(posting.dateModified, '2026-12-24');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'What is the official Coursology Chrome extension?',
    'How much does Coursology cost?',
    'Is there a Coursology extension for Safari or Firefox?',
    'What is Coursology Discuss?',
    'Can I get a refund from Coursology?',
    'Why is my Coursology extension not working?',
    'Is Coursology the same as Curology?',
    'What is a good Coursology alternative for practice quizzes?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-24</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Can Canvas Detect ChatGPT post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/can-canvas-detect-chatgpt';
  const url = `https://aurasolve.io${path}`;
  const title = 'Can Canvas Detect ChatGPT, AI, Extensions, or Tab Switching? (2026 Guide)';
  const seoTitle = 'Can Canvas Detect ChatGPT, AI, or Extensions? (2026 Facts)';
  const description = 'Can Canvas detect ChatGPT, AI extensions, tab switching, or copy/paste? What Instructure logs, Turnitin, and proctoring tools actually see in 2026.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/can-canvas-detect-chatgpt/hero-can-canvas-detect-chatgpt.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>AuraSolve makes a Chrome study extension for Canvas classic quizzes, Google Forms, and Pearson MyLab</strong>'), 'disclosure line');
  assert.ok(prose.includes('<strong>AuraSolve (also searched as Aura Solve)</strong> is a Chrome extension for Canvas classic quizzes'), 'brand spelling line');
  assert.ok(prose.includes('Canvas itself has no built-in AI-writing detector.'), 'short answer');
  assert.ok(prose.includes('and promotional intro offers renewing at $9.99/week'), 'CheatMate intro offer is described without the banned price');
  assert.ok(prose.includes('A free daily allowance, no card needed'), 'table uses the free daily allowance wording');
  assert.ok(prose.includes('start with a free daily allowance, no card needed.'), 'closing call to action');
  assert.ok(prose.includes('<a href="/canvas-quiz-helper">Canvas quiz solver</a>'), 'Canvas quiz helper anchor');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/blog/canvas-classic-vs-new-quizzes', '/blog/are-ai-homework-extensions-safe', '/blog/undetectable-google-forms-canvas-extensions', '/canvas-quiz-helper', '/blog/can-pearson-mylab-detect-ai', '/install', '/terms', '/privacy']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  for (const source of [
    '<a href="https://community.instructure.com/en/instructure/discussion/634113/is-there-an-ai-generated-paper-detection-feature" rel="noopener">',
    '<a href="https://community.instructure.com/en/kb/articles/661037-unknown" rel="noopener">',
    '<a href="https://community.instructure.com/en/kb/articles/661091-how-do-i-use-the-moderate-page-in-new-quizzes" rel="noopener">',
    '<a href="https://developerdocs.instructure.com/services/canvas/openapi-reference/openapi_pageviews" rel="noopener">',
    '<a href="https://developer.chrome.com/docs/extensions/reference/api/management" rel="noopener">',
    '<a href="https://guides.turnitin.com/hc/en-us/articles/28234943089933-File-requirements-for-an-AI-writing-report" rel="noopener">',
    '<a href="https://honorlock.kb.help/using-honorlock-with-canvas/" rel="noopener">',
    '<a href="https://openai.com/index/introducing-chatgpt-atlas/" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['AuraSolve', 'Apex Vision AI', 'QuizAce', 'FastSolve', 'StudyOutlaws', 'CheatMate']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/can-canvas-detect-chatgpt\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-can-canvas-detect-chatgpt.jpg', 'essays-pdfs-and-discussions.jpg', 'tab-switching-and-split-screen.jpg']);
  assert.equal(prose.split('hero-can-canvas-detect-chatgpt.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) {
    assert.match(images.find(img => img.includes(src)), /alt="Illustration of [^"]+"/);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('can-canvas-detect-chatgpt-or-ai-writing-essays-pdfs-and-discussion-boards', 'essays-pdfs-and-discussions.jpg'), 'AI writing image sits under its heading');
  assert.ok(under('can-canvas-detect-switching-tabs-split-screen-or-leaving-the-quiz-page', 'tab-switching-and-split-screen.jpg'), 'tab switching image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-25');
  assert.equal(posting.dateModified, '2026-12-25');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Can Canvas detect ChatGPT for multiple choice questions?',
    'Can Canvas detect if you switch tabs or use split screen during a quiz?',
    'Can Canvas detect AI in discussion posts or uploaded PDFs?',
    'Can Canvas detect Chrome extensions, or is there an "undetectable" Canvas extension?',
    'Can Canvas detect ChatGPT Atlas?',
    'Can Canvas detect copy and paste or screenshots?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-25</lastmod>`));
    assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Knowt extension post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/knowt-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Knowt Extension (2026): Features, Pricing, Browser Support, Quizlet Import Fixes and Alternatives';
  const seoTitle = 'Knowt Extension (2026): Pricing, Fixes and Alternatives';
  const description = 'What the Knowt Chrome extension does, Safari/Opera/Firefox status, Quizlet import fixes, Ultra pricing ($7.99–$24.99/mo), safety notes, and alternatives.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cover = '/blog/images/knowt-extension/hero-knowt-extension.jpg';
  const hero = `https://aurasolve.io${cover}`;
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    `<link rel="preload" as="image" href="${cover}" imagesrcset="${cover.replace(/\.jpg$/, '-640.webp')} 640w, ${cover.replace(/\.jpg$/, '.webp')} 1280w" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>AuraSolve makes one of the tools compared on this page</strong>'), 'disclosure line');
  assert.ok(prose.includes('<strong>AuraSolve (also searched as Aura Solve)</strong> is a Chrome extension for Canvas classic quizzes'), 'brand spelling line');
  assert.ok(prose.includes('The Knowt extension imports Quizlet, Cram, and SlideShare flashcard sets into Knowt'), 'short answer');
  for (const fact of [
    '<strong>&quot;Knowt: Quizlet Import, AI Notes and Flashcards&quot;</strong> by KNOWT INC.',
    '<td>4.9 from 2.2K ratings</td>',
    '<td>4.6.27, updated December 23, 2026</td>',
    '<strong>The official Knowt browser extension is for Chrome.</strong>',
    'We found no official Knowt extension for Safari, Opera, or Firefox.',
    'now imports every card from large Quizlet sets, not just the first 100.',
    '<td>$7.99 per month, billed upfront for $95.99</td>',
    '<td>$24.99 per month</td>',
    'AI Summarizers: 1 summary per month',
    '&quot;$149.99/year (about $12.50/month) or $24.99/month,&quot;',
    'minus about 3.5% transaction fees',
    'Tooltivity reviewed Knowt version 4.5.3',
    'Pro $8.99/week, unlimited, cancel anytime',
    'Pro is $8.99 a week, unlimited, cancel anytime.',
    'A free daily allowance, no card needed',
    'AuraSolve asks for storage, activeTab, and scripting only.',
    'start with a free daily allowance, no card needed.',
  ]) assert.ok(prose.includes(fact), fact);
  assert.ok(prose.includes('<a href="/canvas-quiz-helper">Canvas quiz solver</a>'), 'Canvas quiz helper anchor');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/blog/are-ai-homework-extensions-safe', '/blog/coursology-extension', '/canvas-quiz-helper', '/blog/best-ai-quiz-solver-extensions', '/blog/can-canvas-detect-chatgpt', '/install', '/terms', '/privacy']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  for (const source of [
    '<a href="https://chromewebstore.google.com/detail/knowt-quizlet-import-ai-n/akegecpdcdbkjioddaingaedacjgfjhm" rel="noopener">',
    '<a href="https://knowt.com/plans" rel="noopener">',
    '<a href="https://help.knowt.com/en/articles/10298040-chrome-extension-is-not-working-on-quizlet" rel="noopener">',
    '<a href="https://help.knowt.com/en/articles/10298122-browser-and-device-compatibility" rel="noopener">',
    '<a href="https://help.knowt.com/en/articles/16905163-what-s-included-in-the-free-plan-for-students" rel="noopener">',
    '<a href="https://tooltivity.com/extensions/knowt/security" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['Knowt', 'AuraSolve', 'Quizlet Plus', 'Apex Vision AI', 'StudyOutlaws', 'QuizAce', 'Solvely']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/knowt-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-knowt-extension.jpg', 'quizlet-import-fixes.jpg', 'flashcards-vs-quiz-helpers.jpg']);
  assert.equal(prose.split('hero-knowt-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  assert.ok(html.includes(`<img src="${cover}" alt="Illustration of a laptop browser with a stack of flashcards`), 'the preloaded URL matches the cover <img>');
  for (const src of local) {
    const img = images.find(tag => tag.includes(src));
    assert.match(img, /alt="Illustration [^"]+"/);
    assert.match(img, /width="1280" height="720"/, src);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
    assert.deepEqual(imageSize(Buffer.from(await image.arrayBuffer())), {width: 1280, height: 720}, src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('knowt-chrome-extension-not-working-on-quizlet-how-to-fix-it', 'quizlet-import-fixes.jpg'), 'Quizlet fixes image sits under its heading');
  assert.ok(under('which-type-of-study-tool-do-you-need', 'flashcards-vs-quiz-helpers.jpg'), 'tool types image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-26');
  assert.equal(posting.dateModified, '2026-12-26');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Is there a Knowt Safari or Opera extension?',
    'Is Knowt completely free?',
    'Why is the Knowt Chrome extension not working on Quizlet?',
    'Is the Knowt Chrome extension safe?',
    'Does Knowt work on Canvas or Google Forms quizzes?',
    'How much is Knowt Ultra?',
    'What is the best alternative to Knowt for practice homework?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-26</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the Can Google Forms Detect AI post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/can-google-forms-detect-ai';
  const url = `https://aurasolve.io${path}`;
  const title = 'Can Google Forms Detect AI? Cheating, Tab Switching, Copy-Paste and Screenshots (2026)';
  const seoTitle = 'Can Google Forms Detect AI, Cheating or Tab Switching?';
  const description = 'Can Google Forms detect AI, cheating, tab switching, copy-paste or screenshots? What Google documents for normal quizzes, locked mode and proctor add-ons.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cover = '/blog/images/can-google-forms-detect-ai/hero-can-google-forms-detect-ai.jpg';
  const hero = `https://aurasolve.io${cover}`;
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    `<link rel="preload" as="image" href="${cover}" imagesrcset="${cover.replace(/\.jpg$/, '-640.webp')} 640w, ${cover.replace(/\.jpg$/, '.webp')} 1280w" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>This guide is published by AuraSolve, which makes a Chrome study extension for Google Forms, Canvas classic quizzes, and Pearson MyLab</strong>'), 'disclosure line');
  assert.ok(prose.includes('<strong>AuraSolve (also searched as Aura Solve)</strong> is a Chrome extension for Google Forms'), 'brand spelling line');
  assert.ok(prose.includes('<strong>The short answer:</strong> Google&#39;s Forms help pages document no AI detector.'), 'short answer');
  for (const fact of [
    '<strong>Google&#39;s Forms help pages document no AI-authorship detection.</strong>',
    '<strong>You can&#39;t generate summaries of quiz responses.</strong>',
    'Google refers to &quot;the timestamp when users submit them&quot; for downloaded responses.',
    '<strong>On a normal Google Forms quiz, Google&#39;s help pages document no tab-switch tracking.</strong>',
    '&quot;If a student exits the quiz, or opens any other tab, the teacher is notified via email.&quot;',
    '&quot;If a student reopens the quiz within 30 days, the teacher is notified via email.&quot;',
    'a Chromebook managed by the school for each student, and Chrome OS 75 and up',
    'Unmanaged devices can&#39;t access the Forms quiz.',
    '&quot;We cannot detect If the person responding to the Google Form takes a screenshot of their screen.&quot;',
    '&quot;your progress is automatically saved as a draft for 30 days.&quot;',
    '<strong>Google documents a submission timestamp, but no start time or time per question.</strong>',
    'Pro $8.99/week, unlimited, cancel anytime',
    'Pro is $8.99 a week, unlimited, cancel anytime.',
    'A free daily allowance, no card needed',
    '17 Chrome Web Store users on Dec 27, 2026',
    'AuraSolve does not run in Google Forms locked mode or LockDown Browser.',
    'start with a free daily allowance, no card needed.',
  ]) assert.ok(prose.includes(fact), fact);
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/blog/undetectable-google-forms-canvas-extensions', '/google-forms-answer-extension', '/blog/can-canvas-detect-chatgpt', '/blog/can-pearson-mylab-detect-ai', '/blog/best-ai-quiz-solver-extensions', '/install', '/terms', '/privacy']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  for (const source of [
    '<a href="https://support.google.com/docs/answer/7032287" rel="noopener">',
    '<a href="https://support.google.com/docs/answer/139706" rel="noopener">',
    '<a href="https://support.google.com/docs/answer/2917686" rel="noopener">',
    '<a href="https://support.google.com/docs/answer/10952360" rel="noopener">',
    '<a href="https://support.google.com/docs/answer/16232990" rel="noopener">',
    '<a href="https://support.google.com/docs/answer/7634943" rel="noopener">',
    '<a href="https://support.google.com/edu/classroom/answer/9095575" rel="noopener">',
    '<a href="https://www.autoproctor.co/add-timer-proctor-google-forms/" rel="noopener">',
    '<a href="https://help.autoproctor.co/what-gets-tracked-during-proctoring" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['AuraSolve', 'StudyOutlaws', 'QuizAce', 'Canvas Quiz Solver \\(canvasquiz\\.com\\)', 'FastSolve', 'Apex Vision AI']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/can-google-forms-detect-ai\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-can-google-forms-detect-ai.jpg', 'responses-and-timestamps.jpg', 'locked-mode-and-proctoring.jpg']);
  assert.equal(prose.split('hero-can-google-forms-detect-ai.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  assert.ok(html.includes(`<img src="${cover}" alt="Illustration of a laptop showing an online form with answer choices`), 'the preloaded URL matches the cover <img>');
  for (const src of local) {
    const img = images.find(tag => tag.includes(src));
    assert.match(img, /alt="Illustration [^"]+"/);
    assert.match(img, /width="1280" height="720"/, src);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
    assert.deepEqual(imageSize(Buffer.from(await image.arrayBuffer())), {width: 1280, height: 720}, src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('what-teachers-can-see-on-a-normal-google-forms-quiz', 'responses-and-timestamps.jpg'), 'responses image sits under its heading');
  assert.ok(under('google-forms-locked-mode-and-classroom-quiz-assignments', 'locked-mode-and-proctoring.jpg'), 'locked mode image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-27');
  assert.equal(posting.dateModified, '2026-12-27');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Can Google Forms detect AI use or AI-written answers?',
    'Can Google Forms detect cheating?',
    'Can Google Forms see if you switch tabs?',
    'Can Google Forms detect copy and paste or screenshots?',
    'Can teachers see how long you took on a Google Form?',
    'Does Google Forms locked mode detect tab switching?',
    'Is there an undetectable Google Forms extension?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-27</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the College Tools extension post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/college-tools-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'College Tools Extension (2026): Is It Now Mindko? Pricing, the Rename, and Alternatives';
  const seoTitle = 'College Tools Extension (2026): Now Mindko? Alternatives';
  const description = 'College Tools extension is now Mindko. How to spot the renamed listing, what it costs after the 3-day trial, and alternatives for Canvas, Forms and MyLab.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cover = '/blog/images/college-tools-extension/hero-college-tools-extension.jpg';
  const hero = `https://aurasolve.io${cover}`;
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    `<link rel="preload" as="image" href="${cover}" imagesrcset="${cover.replace(/\.jpg$/, '-640.webp')} 640w, ${cover.replace(/\.jpg$/, '.webp')} 1280w" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>This comparison is published by AuraSolve, which makes one of the tools compared</strong>'), 'disclosure line');
  assert.ok(prose.includes('<strong>AuraSolve (also searched as Aura Solve)</strong> is a Chrome extension for Canvas classic quizzes'), 'brand spelling line');
  assert.ok(prose.includes('<strong>The short answer:</strong> Yes. The College Tools extension is now listed on the Chrome Web Store as'), 'short answer');
  for (const fact of [
    '<strong>&quot;Homework Solver by Mindko (formerly College Tools)&quot;</strong>',
    '<code>iiikmhonbbmbdjfokdmmncdohjionkmf</code>',
    'Redirects to <a href="https://www.mindko.com/" rel="noopener">https://www.mindko.com/</a>',
    '3.2 out of 5 from 211 ratings',
    '<strong>Mindko has no public pricing page:</strong>',
    '$19.99/month',
    '$59.99/year',
    '&quot;All purchases are non-refundable.&quot;',
    'Unknown Charge from &#39;Lemsqzy* Collegetools&#39;',
    'Pro $8.99/week, unlimited, cancel anytime',
    'Pro is $8.99 a week, unlimited, cancel anytime.',
    'A free daily allowance, no card needed',
    '18 Chrome Web Store users on Dec 28, 2026',
    'never presses the final Submit for you.',
  ]) assert.ok(prose.includes(fact), fact);
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/blog/are-ai-homework-extensions-safe', '/canvas-quiz-helper', '/blog/free-ai-quiz-solver-extension', '/blog/best-ai-quiz-solver-extensions', '/blog/canvas-classic-vs-new-quizzes', '/install', '/terms']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  for (const source of [
    '<a href="https://chromewebstore.google.com/detail/homework-solver-by-mindko/iiikmhonbbmbdjfokdmmncdohjionkmf" rel="noopener">',
    '<a href="https://www.mindko.com/terms" rel="noopener">',
    '<a href="https://help.mindko.com/article/24-unknown-charge-from-lemsqzy-mindko" rel="noopener">',
    '<a href="https://apexvision.ai/pricing" rel="noopener">',
    '<a href="https://quizace.ai/pricing" rel="noopener">',
    '<a href="https://canvasquiz.com/" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  for (const tool of ['Mindko \\(formerly College Tools\\)', 'AuraSolve', 'Apex Vision AI', 'QuizAce', 'FastSolve', 'StudyOutlaws', 'Canvas Quiz Solver \\(canvasquiz\\.com\\)']) {
    assert.match(prose, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/college-tools-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-college-tools-extension.jpg', 'trial-and-billing.jpg', 'comparing-alternatives.jpg']);
  assert.equal(prose.split('hero-college-tools-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  assert.ok(html.includes(`<img src="${cover}" alt="Illustration of a smaller older browser card`), 'the preloaded URL matches the cover <img>');
  for (const src of local) {
    const img = images.find(tag => tag.includes(src));
    assert.match(img, /alt="Illustration [^"]+"/);
    assert.match(img, /width="1280" height="720"/, src);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
    assert.deepEqual(imageSize(Buffer.from(await image.arrayBuffer())), {width: 1280, height: 720}, src);
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('college-tools-and-mindko-pricing-and-free-trial', 'trial-and-billing.jpg'), 'billing image sits under its heading');
  assert.ok(under('college-tools-alternatives-compared-checked-dec-28-2026', 'comparing-alternatives.jpg'), 'alternatives image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-28');
  assert.equal(posting.dateModified, '2026-12-28');
  assert.equal(posting.description, description);
  assert.equal(posting.image[0], hero);
  assert.equal(posting.image.length, 3);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Is College Tools now Mindko?',
    'Is the College Tools extension still available?',
    'How much does Mindko (formerly College Tools) cost?',
    'Is there a free College Tools or Mindko plan?',
    'How do I cancel a College Tools subscription?',
    'Why does my statement say "Collegetools"?',
    'What is a good College Tools alternative for Canvas, Google Forms or Pearson MyLab?',
  ]);
  assert.doesNotMatch(JSON.stringify(faq), /10 (?:free )?questions|\$0\.99|first week/i);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-28</lastmod>`));
  assert.ok((await (await get('/blog/feed.xml')).text()).includes(`<link>${url}</link>`), 'feed lists the post');
});

test('the math solver Chrome extensions post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/math-solver-chrome-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Math Solver Chrome Extensions (2026): Free Limits, Prices, and Which Ones Fill In Answers';
  const seoTitle = 'Math Solver Chrome Extensions (2026): Free vs Paid Picks';
  const description = 'Compare math solver Chrome extensions by free limits, prices and step-by-step help, for PDFs, worksheets and Canvas or Pearson MyLab practice.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cover = '/blog/images/math-solver-chrome-extension/hero-math-solver-chrome-extension.jpg';
  const hero = `https://aurasolve.io${cover}`;
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    `<meta name="twitter:image" content="${hero}">`,
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    `<link rel="preload" as="image" href="${cover}" imagesrcset="${cover.replace(/\.jpg$/, '-640.webp')} 640w, ${cover.replace(/\.jpg$/, '.webp')} 1280w" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day/i);
  const fastSolveLimit = 'FastSolve lists 10 free questions per day, with no credit card required.';
  assert.equal(html.match(/10 free questions/gi).length, 1, '"10 free questions" appears once');
  assert.ok(html.includes(fastSolveLimit), '"10 free questions" appears only in the FastSolve sentence');

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>This comparison is published by AuraSolve, which makes one of the tools compared.</strong>'), 'disclosure line');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) is a good fit for practice'), 'brand spelling line');
  assert.ok(prose.includes('<strong>The short answer:</strong> There is no single best math solver Chrome extension'), 'short answer');
  for (const fact of [
    'AuraSolve starts with a free daily allowance, no card needed, and works on the quiz page',
    '<td>A free daily allowance, no card needed</td>',
    'AuraSolve offers a free daily allowance, no card needed.',
    'Start with a free daily allowance, no card needed.',
    '<td>10 questions per day, multiple-choice support; no credit card</td>',
    fastSolveLimit,
    'Pro $8.99/week, unlimited, cancel anytime',
    'Pro is $8.99 a week, unlimited, cancel anytime.',
    'Four weeks of AuraSolve Pro would cost $35.96 at $8.99 a week.',
    '$2.99/week (3-day free trial); $6.99/month; $19.99/year',
    'Microsoft Math was retired on July 7, 2025',
    'the Chrome Web Store showed 18 users and 1 rating (5.0) on Dec 29, 2026.',
    'AuraSolve never presses the final Submit button.',
  ]) assert.ok(prose.includes(fact), fact);
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/', '/blog/ai-extension-that-answers-questions-on-screen', '/blog/photomath-extension', '/canvas-quiz-helper', '/mylab-answers', '/google-forms-answer-extension', '/install', '/terms']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  for (const source of [
    '<a href="https://mathsolver.cloud/price/" rel="noopener">',
    '<a href="https://mathpal.study/" rel="noopener">',
    '<a href="https://math.photos/" rel="noopener">',
    '<a href="https://maths.free/pricing/" rel="noopener">',
    '<a href="https://apexvision.ai/subscriptions/" rel="noopener">',
    '<a href="https://fastsolve.app/lms/mymathlab" rel="noopener">',
    '<a href="https://en.wikipedia.org/wiki/Microsoft_Math_Solver" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  const table = prose.match(/<div class="table-wrap" role="region" aria-label="Math solver Chrome extensions compared \(December 2026\)" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(table, 'the comparison table sits in its own labelled scroll region');
  assert.equal((table.match(/<th[\s>]/g) || []).length, 7, 'the comparison table has 7 columns');
  for (const tool of ['Math Solver', 'MathPal', 'Math AI', 'Photo Math Solver', 'maths\\.free', 'AuraSolve', 'Apex Vision AI', 'FastSolve']) {
    assert.match(table, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/math-solver-chrome-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-math-solver-chrome-extension.jpg', 'math-worksheets-and-capture.jpg', 'free-and-paid-math-solving.jpg']);
  assert.equal(prose.split('hero-math-solver-chrome-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  assert.ok(html.includes(`<img src="${cover}" alt="Illustration of a college student writing in a notebook`), 'the preloaded URL matches the cover <img>');
  for (const src of local) {
    const img = images.find(tag => tag.includes(src));
    assert.match(img, /alt="Illustration [^"]+"/);
    assert.match(img, /width="1280" height="720"/, src);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
    assert.deepEqual(imageSize(Buffer.from(await image.arrayBuffer())), {width: 1280, height: 720}, src);
    for (const variant of [src.replace(/\.jpg$/, '.webp'), src.replace(/\.jpg$/, '-640.webp')]) {
      assert.ok(html.includes(variant), `${variant} is offered`);
      assert.equal((await get(variant)).status, 200, variant);
    }
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('what-a-math-solver-chrome-extension-does', 'math-worksheets-and-capture.jpg'), 'worksheets image sits under its heading');
  assert.ok(under('free-math-solver-extensions-what-free-means', 'free-and-paid-math-solving.jpg'), 'free and paid image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-29');
  assert.equal(posting.dateModified, '2026-12-29');
  assert.equal(posting.description, description);
  assert.deepEqual(posting.image, local.map(src => `https://aurasolve.io${src}`), 'JSON-LD images stay JPEG');
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'What is the best math solver Chrome extension?',
    'Is there a free math solver Chrome extension?',
    'Is there a Microsoft Math Solver extension for Chrome?',
    'Is there a math solver extension for Firefox or Safari?',
    'Which math solver extension works on Canvas or Pearson MyLab?',
    'Can AuraSolve solve DeltaMath problems?',
    'Are AI math solver answers always correct?',
  ]);
  assert.match(faq.mainEntity[1].acceptedAnswer.text, /AuraSolve offers a free daily allowance, no card needed\./);
  assert.doesNotMatch(JSON.stringify(ld), /10 (?:free )?questions|\$0\.99|first week|Try the free solver above/i);

  assert.equal(html.split(extensionReviewsRow('math-solver-chrome-extension')).length - 1, 1, 'the Extension reviews row appears once');
  for (const [linked, text] of EXTENSION_REVIEW_LINKS) assert.ok(html.includes(`<a href="/blog/${linked}">${text}</a>`), `Extension reviews row links ${linked}`);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-29</lastmod>`));
  for (const src of local) assert.ok(sitemap.includes(`<image:loc>https://aurasolve.io${src}</image:loc>`), `image sitemap lists ${src}`);
  assert.doesNotMatch(sitemap, /math-solver-chrome-extension\/[^<]*\.webp/, 'image sitemap stays JPEG');
  const feed = await (await get('/blog/feed.xml')).text();
  assert.ok(feed.includes(`<link>${url}</link>`), 'feed lists the post');
  assert.doesNotMatch(feed, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);
});

test('the Wizard quiz solver post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/wizard-quiz-solver';
  const url = `https://aurasolve.io${path}`;
  const title = 'Wizard Quiz Solver (2026): Wizard for Canvas vs Quiz Wizard, Pricing and Alternatives';
  const seoTitle = 'Wizard Quiz Solver (2026): Two Extensions Compared';
  const description = 'Wizard for Canvas vs Quiz Wizard: see which Chrome extension is which, plus free limits, prices, permissions and a practice-focused alternative.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cover = '/blog/images/wizard-quiz-solver/hero-wizard-quiz-solver.jpg';
  const hero = `https://aurasolve.io${cover}`;
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    `<meta name="twitter:image" content="${hero}">`,
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    `<link rel="preload" as="image" href="${cover}" imagesrcset="${cover.replace(/\.jpg$/, '-640.webp')} 640w, ${cover.replace(/\.jpg$/, '.webp')} 1280w" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>This comparison is published by AuraSolve, which makes one of the tools compared.</strong>'), 'disclosure line');
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) starts with a free daily allowance, no card needed.'), 'brand spelling line');
  assert.ok(prose.includes('<strong>The short answer:</strong> There is no single best &quot;Wizard quiz solver,&quot; because two different Chrome extensions go by similar names.'), 'short answer');
  for (const fact of [
    'AuraSolve starts with a free daily allowance, no card needed: it works on the quiz page with no tab switching and no API key',
    '<td>A free daily allowance, no card needed</td>',
    '<td>Pro $8.99/week, unlimited, cancel anytime</td>',
    'Pro is $8.99 a week, unlimited, cancel anytime.',
    'four weeks of AuraSolve Pro cost $35.96 (4 × $8.99).',
    '<code>hbofbijkdaghocnmlkenlfjbajkbaafb</code>',
    '<code>dbdlpnflbhppbhpleflgbecaloaombpj</code>',
    '<strong>Wizard</strong> offers 48 hours of unlimited access for free, followed by $7.99/month',
    'gives 50 free &quot;Spells&quot; every month with no credit card',
    'its return policy says all sales are final and no refunds are issued.',
    'the Chrome Web Store showed 19 users and 1 rating (5.0) on Dec 30, 2026.',
    'never presses the final Submit button for you.',
  ]) assert.ok(prose.includes(fact), fact);
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/', '/blog/quizard-extension', '/blog/are-ai-homework-extensions-safe', '/canvas-quiz-helper', '/mylab-answers', '/google-forms-answer-extension', '/terms', '/privacy']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  for (const source of [
    '<a href="https://canvaswizard.co/" rel="noopener">',
    '<a href="https://canvaswizard.co/page/refund-policy" rel="noopener">',
    '<a href="https://quizwizard.app/pricing" rel="noopener">',
    '<a href="https://quizwizard.app/legal/return-policy" rel="noopener">',
    '<a href="https://quizace.ai/pricing" rel="noopener">',
    '<a href="https://apexvision.ai/subscriptions/" rel="noopener">',
    '<a href="https://developer.chrome.com/docs/extensions/reference/api/debugger" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  const identity = prose.match(/<div class="table-wrap" role="region" aria-label="Which Wizard extension is which\?" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(identity, 'the extension identity table sits in its own labelled scroll region');
  assert.equal((identity.match(/<th[\s>]/g) || []).length, 6, 'the identity table has 6 columns');
  const table = prose.match(/<div class="table-wrap" role="region" aria-label="Wizard quiz solver alternatives compared \(December 2026\)" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(table, 'the comparison table sits in its own labelled scroll region');
  assert.equal((table.match(/<th[\s>]/g) || []).length, 7, 'the comparison table has 7 columns');
  for (const tool of ['Wizard', 'Quiz Wizard', 'AuraSolve', 'QuizAce', 'Apex Vision AI']) {
    assert.match(table, new RegExp(`<td><strong>${tool}</strong>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/wizard-quiz-solver\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-wizard-quiz-solver.jpg', 'wizard-trial-and-pricing.jpg', 'wizard-extensions-permissions.jpg']);
  assert.equal(prose.split('hero-wizard-quiz-solver.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  assert.ok(html.includes(`<img src="${cover}" alt="Illustration of a college student with two open books`), 'the preloaded URL matches the cover <img>');
  for (const src of local) {
    const img = images.find(tag => tag.includes(src));
    assert.match(img, /alt="Illustration [^"]+"/);
    assert.match(img, /width="1280" height="720"/, src);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
    assert.deepEqual(imageSize(Buffer.from(await image.arrayBuffer())), {width: 1280, height: 720}, src);
    for (const variant of [src.replace(/\.jpg$/, '.webp'), src.replace(/\.jpg$/, '-640.webp')]) {
      assert.ok(html.includes(variant), `${variant} is offered`);
      assert.equal((await get(variant)).status, 200, variant);
    }
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('is-wizard-quiz-solver-free-pricing-renewals-and-refunds', 'wizard-trial-and-pricing.jpg'), 'pricing image sits under its heading');
  assert.ok(under('are-these-wizard-extensions-safe-permissions-and-data', 'wizard-extensions-permissions.jpg'), 'permissions image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-30');
  assert.equal(posting.dateModified, '2026-12-30');
  assert.equal(posting.description, description);
  assert.deepEqual(posting.image, local.map(src => `https://aurasolve.io${src}`), 'JSON-LD images stay JPEG');
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'What is Wizard quiz solver?',
    'Are Wizard for Canvas and Quiz Wizard the same extension?',
    'Is Wizard quiz solver free?',
    'Is Quiz Wizard AI free?',
    'Does Wizard work on Google Forms or Pearson MyLab?',
    'Is there a Wizard quiz solver for Firefox or Safari?',
    'Is Wizard the same as Quizard?',
  ]);
  assert.match(faq.mainEntity[2].acceptedAnswer.text, /free 48-hour trial with unlimited access/);
  assert.doesNotMatch(JSON.stringify(ld), /\$0\.99|first week|Try the free solver above|10 questions a day/i);

  assert.equal(html.split(extensionReviewsRow('wizard-quiz-solver')).length - 1, 1, 'the Extension reviews row appears once');
  for (const [linked, text] of EXTENSION_REVIEW_LINKS) assert.ok(html.includes(`<a href="/blog/${linked}">${text}</a>`), `Extension reviews row links ${linked}`);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)].map(match => match[1]).includes(path), false, 'the post drops out of the homepage latest three');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-30</lastmod>`));
  for (const src of local) assert.ok(sitemap.includes(`<image:loc>https://aurasolve.io${src}</image:loc>`), `image sitemap lists ${src}`);
  assert.doesNotMatch(sitemap, /wizard-quiz-solver\/[^<]*\.webp/, 'image sitemap stays JPEG');
  const feed = await (await get('/blog/feed.xml')).text();
  assert.ok(feed.includes(`<link>${url}</link>`), 'feed lists the post');
  assert.doesNotMatch(feed, /\$0\.99|first week|Try the free solver above|10 questions a day/i);
});

test('the Canvas practice quiz post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/canvas-practice-quiz';
  const url = `https://aurasolve.io${path}`;
  const title = 'Canvas Practice Quiz: What It Is, Whether It Counts, and How to Practice Smarter (2026)';
  const seoTitle = 'Canvas Practice Quiz: What It Is and Does It Count (2026)';
  const description = 'What a Canvas practice quiz is, how it differs from a graded quiz, the new New Quizzes practice type (Dec 2026), and AI tools to practice with.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cover = '/blog/images/canvas-practice-quiz/hero-canvas-practice-quiz.jpg';
  const hero = `https://aurasolve.io${cover}`;
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    `<meta name="twitter:image" content="${hero}">`,
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    `<link rel="preload" as="image" href="${cover}" imagesrcset="${cover.replace(/\.jpg$/, '-640.webp')} 640w, ${cover.replace(/\.jpg$/, '.webp')} 1280w" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>This guide is published by the AuraSolve team. AuraSolve is our product.</strong>'), 'disclosure line');
  assert.ok(prose.includes('<strong>The short answer:</strong> A Canvas practice quiz is a scored quiz that doesn&#39;t count toward your final grade, and it doesn&#39;t appear in the Gradebook.'), 'short answer');
  for (const fact of [
    '<strong>Practice Quiz:</strong> correct and incorrect answers; ungraded.',
    'New Quizzes: &quot;This quiz does not count toward the final grade&quot;',
    '<strong>Instructors can&#39;t change the quiz type after creating the quiz.</strong>',
    '<td>Classic only; not New Quizzes</td>',
    '<td>Free daily allowance, no card needed</td>',
    '<td>$8.99/week, unlimited, cancel anytime</td>',
    'Pro is $8.99/week for unlimited solves, and you can cancel anytime.',
    'as of Dec 31, 2026, AuraSolve supports only Classic Quizzes in Canvas.',
    'the Chrome Web Store showed 19 users and 1 rating (5.0) on Dec 31, 2026.',
    'It never presses the final Submit button.',
  ]) assert.ok(prose.includes(fact), fact);
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  for (const href of ['/', '/blog/canvas-classic-vs-new-quizzes', '/canvas-quiz-helper', '/google-forms-answer-extension', '/mylab-answers', '/install', '/terms']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  for (const source of [
    '<a href="https://community.instructure.com/en/instructure/discussion/667901/practice-quizzes-are-coming-to-new-quizzes" rel="noopener">',
    '<a href="https://community.instructure.com/en/instructure/discussion/667859/canvas-release-notes-2026-12-19" rel="noopener">',
    '<a href="https://infocanvas.upenn.edu/guides/classic-quizzes/" rel="noopener">',
    '<a href="https://sites.udel.edu/canvas/2026/12/canvas-release-notes-december-19-2026/" rel="noopener">',
    '<a href="https://quizace.ai/pricing" rel="noopener">',
    '<a href="https://studyoutlaws.com/" rel="noopener">',
    '<a href="https://apexvision.ai/subscriptions/" rel="noopener">',
    '<a href="https://fastsolve.app/" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  const versus = prose.match(/<div class="table-wrap" role="region" aria-label="Canvas practice quiz vs graded quiz" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(versus, 'the practice vs graded table sits in its own labelled scroll region');
  assert.equal((versus.match(/<th[\s>]/g) || []).length, 3, 'the practice vs graded table has 3 columns');
  const table = prose.match(/<div class="table-wrap" role="region" aria-label="AI practice helpers for Canvas, compared \(December 2026\)" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(table, 'the comparison table sits in its own labelled scroll region');
  assert.equal((table.match(/<th[\s>]/g) || []).length, 7, 'the comparison table has 7 columns');
  for (const tool of ['AuraSolve', 'QuizAce', 'StudyOutlaws', 'Apex Vision AI', 'FastSolve']) {
    assert.ok(table.includes(`<tr>\n<td>${tool}</td>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/canvas-practice-quiz\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-canvas-practice-quiz.jpg', 'practice-vs-graded-quiz.jpg', 'review-practice-quiz-results.jpg']);
  assert.equal(prose.split('hero-canvas-practice-quiz.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  assert.ok(html.includes(`<img src="${cover}" alt="Illustration of a student writing beside blank study cards`), 'the preloaded URL matches the cover <img>');
  for (const src of local) {
    const img = images.find(tag => tag.includes(src));
    assert.match(img, /alt="Illustration [^"]+"/);
    assert.match(img, /width="1280" height="720"/, src);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
    assert.deepEqual(imageSize(Buffer.from(await image.arrayBuffer())), {width: 1280, height: 720}, src);
    for (const variant of [src.replace(/\.jpg$/, '.webp'), src.replace(/\.jpg$/, '-640.webp')]) {
      assert.ok(html.includes(variant), `${variant} is offered`);
      assert.equal((await get(variant)).status, 200, variant);
    }
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('canvas-practice-quiz-vs-graded-quiz', 'practice-vs-graded-quiz.jpg'), 'comparison image sits under its heading');
  assert.ok(under('how-to-find-your-canvas-practice-quiz-results', 'review-practice-quiz-results.jpg'), 'results image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-31');
  assert.equal(posting.dateModified, '2026-12-31');
  assert.equal(posting.description, description);
  assert.deepEqual(posting.image, local.map(src => `https://aurasolve.io${src}`), 'JSON-LD images stay JPEG');
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Does a Canvas practice quiz count toward my grade?',
    "What's the difference between a practice quiz and a graded quiz in Canvas?",
    'Does New Quizzes have practice quizzes now?',
    'Can I retake a Canvas practice quiz?',
    'Where do I see my practice quiz results?',
    'Is it OK to use AI on a practice quiz?',
    'Does AuraSolve work on New Quizzes practice quizzes?',
  ]);
  assert.match(faq.mainEntity[6].acceptedAnswer.text, /AuraSolve works only on Classic Quizzes in Canvas/);
  assert.doesNotMatch(JSON.stringify(ld), /\$0\.99|first week|Try the free solver above|10 questions a day/i);

  assert.equal(html.split(extensionReviewsRow('canvas-practice-quiz')).length - 1, 1, 'the Extension reviews row appears once');
  for (const [linked, text] of EXTENSION_REVIEW_LINKS) assert.ok(html.includes(`<a href="/blog/${linked}">${text}</a>`), `Extension reviews row links ${linked}`);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)][2][1], path, 'the homepage lists the post third, after the Quizlet extension and view Canvas quiz answers posts');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-31</lastmod>`));
  for (const src of local) assert.ok(sitemap.includes(`<image:loc>https://aurasolve.io${src}</image:loc>`), `image sitemap lists ${src}`);
  assert.doesNotMatch(sitemap, /canvas-practice-quiz\/[^<]*\.webp/, 'image sitemap stays JPEG');
  const feed = await (await get('/blog/feed.xml')).text();
  assert.ok(feed.includes(`<link>${url}</link>`), 'feed lists the post');
  assert.doesNotMatch(feed, /\$0\.99|first week|Try the free solver above|10 questions a day/i);
});

test('the view Canvas quiz answers post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/view-canvas-quiz-answers-after-submitting';
  const url = `https://aurasolve.io${path}`;
  const title = 'How to View Canvas Quiz Answers After Submitting (Classic and New Quizzes, 2027)';
  const seoTitle = 'How to View Canvas Quiz Answers After Submitting (2027)';
  const description = 'Learn how to view Canvas quiz answers after submitting in Classic and New Quizzes, see previous attempts, and understand missing or hidden results.';
  const banned = /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i;
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cover = '/blog/images/view-canvas-quiz-answers-after-submitting/hero-view-canvas-quiz-answers-after-submitting.jpg';
  const hero = `https://aurasolve.io${cover}`;
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    `<meta name="twitter:image" content="${hero}">`,
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    `<link rel="preload" as="image" href="${cover}" imagesrcset="${cover.replace(/\.jpg$/, '-640.webp')} 640w, ${cover.replace(/\.jpg$/, '.webp')} 1280w" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, banned);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>The AuraSolve team publishes this guide; AuraSolve is our product.</strong>'), 'disclosure line');
  assert.ok(prose.includes('<strong>The short answer:</strong> To view your Canvas quiz answers after submitting, open the course, click Quizzes, and open the quiz.'), 'short answer');
  for (const fact of [
    'A <strong>green flag</strong> marks a correct answer you chose, a <strong>red flag</strong> marks a wrong answer, and a <strong>gray flag</strong> marks the correct answer.',
    'Click <strong>View Results</strong> for a single-attempt quiz',
    'which is the score recorded in the Gradebook',
    '<strong>Hide results from students</strong>',
    '<td>Free daily allowance, no card needed</td>',
    '<td>$8.99/week, unlimited, cancel anytime</td>',
    'You can start with a free daily allowance, no card needed.',
    'it never presses the final Submit button.',
    'AuraSolve isn&#39;t a viewer for submitted quiz results and can&#39;t change submitted quizzes.',
  ]) assert.ok(prose.includes(fact), fact);
  assert.doesNotMatch(prose, /inspect element|page source|hidden answers|access code/i);
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  assert.doesNotMatch(prose, /href="\/(?:quiz-solver-extension|tools)[/"]/, 'no links to cooldown pages');
  const internal = [...new Set([...prose.matchAll(/href="(\/[^"#]*)"/g)].map(match => match[1]).filter(href => !href.startsWith('/blog/images/')))];
  assert.deepEqual(internal.sort(), ['/', '/blog/best-ai-quiz-solver-extensions', '/blog/can-canvas-detect-chatgpt', '/blog/canvas-classic-vs-new-quizzes', '/blog/canvas-practice-quiz', '/canvas-quiz-helper', '/google-forms-answer-extension', '/install', '/mylab-answers', '/terms']);
  for (const href of internal) assert.equal((await get(href)).status, 200, `${href} resolves`);
  for (const source of [
    '<a href="https://community.instructure.com/en/instructure/kb/articles/661358-how-do-i-view-quiz-results-as-a-student" rel="noopener">',
    '<a href="https://community.instructure.com/en/instructure/kb/articles/661360-how-do-i-view-my-quiz-results-as-a-student-in-new-quizzes" rel="noopener">',
    '<a href="https://community.instructure.com/en/instructure/kb/articles/660995-what-options-can-i-set-in-a-quiz" rel="noopener">',
    '<a href="https://community.instructure.com/en/instructure/kb/articles/661071-how-do-i-manage-quiz-results-in-new-quizzes" rel="noopener">',
    '<a href="https://community.instructure.com/en/instructure/kb/articles/661668-how-do-i-view-quiz-results-in-the-canvas-app-on-my-ios-device" rel="noopener">',
    '<a href="https://community.instructure.com/en/instructure/discussion/667859/canvas-release-notes-2026-12-19" rel="noopener">',
    '<a href="https://quizace.ai/pricing" rel="noopener">',
    '<a href="https://studyoutlaws.com/" rel="noopener">',
    '<a href="https://apexvision.ai/subscriptions/" rel="noopener">',
    '<a href="https://fastsolve.app/" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  const reasons = prose.match(/<div class="table-wrap" role="region" aria-label="Why can&#39;t I see my Canvas quiz answers or correct answers\?" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(reasons, 'the missing results table sits in its own labelled scroll region');
  assert.equal((reasons.match(/<th[\s>]/g) || []).length, 4, 'the missing results table has 4 columns');
  const table = prose.match(/<div class="table-wrap" role="region" aria-label="AI tools for practicing missed topics, compared \(January 2027\)" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(table, 'the comparison table sits in its own labelled scroll region');
  assert.equal((table.match(/<th[\s>]/g) || []).length, 7, 'the comparison table has 7 columns');
  for (const tool of ['AuraSolve', 'QuizAce', 'StudyOutlaws', 'Apex Vision AI', 'FastSolve']) {
    assert.ok(table.includes(`<tr>\n<td>${tool}</td>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/view-canvas-quiz-answers-after-submitting\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-view-canvas-quiz-answers-after-submitting.jpg', 'quiz-results-visibility.jpg', 'ask-instructor-to-review-quiz.jpg']);
  assert.equal(prose.split('hero-view-canvas-quiz-answers-after-submitting.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  assert.ok(html.includes(`<img src="${cover}" alt="Illustration of a student comparing a returned paper marked with a green check`), 'the preloaded URL matches the cover <img>');
  for (const src of local) {
    const img = images.find(tag => tag.includes(src));
    assert.match(img, /alt="Illustration [^"]+"/);
    assert.match(img, /width="1280" height="720"/, src);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
    assert.deepEqual(imageSize(Buffer.from(await image.arrayBuffer())), {width: 1280, height: 720}, src);
    for (const variant of [src.replace(/\.jpg$/, '.webp'), src.replace(/\.jpg$/, '-640.webp')]) {
      assert.ok(html.includes(variant), `${variant} is offered`);
      assert.equal((await get(variant)).status, 200, variant);
    }
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('which-instructor-settings-hide-canvas-quiz-results', 'quiz-results-visibility.jpg'), 'visibility image sits under its heading');
  assert.ok(under('why-can-t-i-see-my-canvas-quiz-answers-or-correct-answers', 'ask-instructor-to-review-quiz.jpg'), 'instructor image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2027-01-01');
  assert.equal(posting.dateModified, '2027-01-01');
  assert.equal(posting.description, description);
  assert.deepEqual(posting.image, local.map(src => `https://aurasolve.io${src}`), 'JSON-LD images stay JPEG');
  assert.deepEqual(crumbs.itemListElement.map(item => item.name), ['Home', 'Blog', title]);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'How do I view correct answers on a Canvas quiz?',
    'What does "quiz results are protected" mean in Canvas?',
    'Why can I see my score but not my answers in Canvas?',
    'Can I see previous attempts of a Canvas quiz?',
    'Why are my Canvas quiz results not showing yet?',
    'What should I do if my instructor hid the Canvas quiz answers?',
  ]);
  assert.match(faq.mainEntity[0].acceptedAnswer.text, /Correct answers appear only if your instructor allows them\./);
  assert.doesNotMatch(JSON.stringify(ld), banned);

  assert.equal(html.split(extensionReviewsRow('view-canvas-quiz-answers-after-submitting')).length - 1, 1, 'the Extension reviews row appears once');
  for (const [linked, text] of EXTENSION_REVIEW_LINKS) assert.ok(html.includes(`<a href="/blog/${linked}">${text}</a>`), `Extension reviews row links ${linked}`);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)][1][1], path, 'the homepage lists the post second, after the Quizlet extension post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2027-01-01</lastmod>`));
  for (const src of local) assert.ok(sitemap.includes(`<image:loc>https://aurasolve.io${src}</image:loc>`), `image sitemap lists ${src}`);
  assert.doesNotMatch(sitemap, /view-canvas-quiz-answers-after-submitting\/[^<]*\.webp/, 'image sitemap stays JPEG');
  const feed = await (await get('/blog/feed.xml')).text();
  assert.ok(feed.includes(`<link>${url}</link>`), 'feed lists the post');
  assert.doesNotMatch(feed, banned);
});

test('the Quizlet extension post is published with its SEO tags, images, structured data and links', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/quizlet-extension';
  const url = `https://aurasolve.io${path}`;
  const title = 'Quizlet Extension (2027): Is There an Official Chrome or Firefox Extension?';
  const seoTitle = 'Quizlet Extension (2027): Is It Official? Alternatives';
  const description = 'Is there an official Quizlet extension for Chrome or Firefox? See what Quizlet offers, compare third-party extensions, and choose an alternative.';
  const banned = /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i;
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const cover = '/blog/images/quizlet-extension/hero-quizlet-extension.jpg';
  const hero = `https://aurasolve.io${cover}`;
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<h1>${title}</h1>`,
    `<meta property="og:title" content="${title}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
    `<meta name="twitter:image" content="${hero}">`,
    '<meta property="og:image:width" content="1280">',
    '<meta property="og:image:height" content="720">',
    `<link rel="preload" as="image" href="${cover}" imagesrcset="${cover.replace(/\.jpg$/, '-640.webp')} 640w, ${cover.replace(/\.jpg$/, '.webp')} 1280w" imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`,
    '<meta name="robots" content="index,follow,max-image-preview:large">',
    `<nav class="post-crumbs" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/blog">Blog</a></li><li aria-current="page">${title}</li></ol></nav>`,
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.doesNotMatch(/<title>([^<]*)<\/title>/.exec(html)[1], /&/, 'SEO title has no ampersand');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, banned);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('<strong>The short answer:</strong> We couldn&#39;t find a current official Quizlet extension for Chrome or Firefox'), 'short answer');
  const disclosure = prose.indexOf('<strong>This comparison is published by AuraSolve, and AuraSolve is our product.</strong>');
  const disclaimer = prose.indexOf('<strong>Disclaimer:</strong> AuraSolve is independent and isn&#39;t affiliated with, endorsed by, or sponsored by Quizlet.');
  assert.ok(disclosure > 0 && disclaimer > disclosure, 'disclosure and non-affiliation disclaimer are present');
  assert.ok(disclaimer < prose.indexOf('<h2 id="is-there-an-official-quizlet-chrome-extension">'), 'both sit near the top, before the first topic section');
  for (const fact of [
    'None of these extensions is verified as an official Quizlet product.',
    'Images aren&#39;t exported, and you can&#39;t export a set you copied from another user.',
    'We couldn&#39;t confirm numeric prices on Quizlet&#39;s own pages, so those prices are not checked here.',
    '<td>Start with a free daily allowance, no card needed</td>',
    '<td>$8.99/week, unlimited, cancel anytime</td>',
    'Start with a free daily allowance, no card needed. Pro is $8.99/week, unlimited, cancel anytime.',
    'it never presses the final Submit button.',
    '<strong>AuraSolve does not work on Quizlet</strong>, and it doesn&#39;t import or export Quizlet sets.',
  ]) assert.ok(prose.includes(fact), fact);
  for (const match of prose.matchAll(/(\S+) affiliated with/g)) assert.equal(match[1], 'isn&#39;t', `"${match[0]}" denies the affiliation`);
  assert.doesNotMatch(prose, /partner(?:ed|ship)? with Quizlet|official Quizlet partner|endorsed by Quizlet(?!,? or)/i, 'nothing implies a Quizlet affiliation');
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  const internal = [...new Set([...prose.matchAll(/href="(\/[^"#]*)"/g)].map(match => match[1]).filter(href => !href.startsWith('/blog/images/')))];
  assert.deepEqual(internal.sort(), ['/', '/blog/are-ai-homework-extensions-safe', '/blog/best-ai-quiz-solver-extensions', '/blog/knowt-extension', '/canvas-quiz-helper', '/google-forms-answer-extension', '/install', '/mylab-answers', '/quiz-solver-extension']);
  for (const href of internal) assert.equal((await get(href)).status, 200, `${href} resolves`);
  for (const source of [
    '<a href="https://help.quizlet.com/hc/en-us/articles/360030788691-Browser-and-device-compatibility" rel="noopener">',
    '<a href="https://help.quizlet.com/hc/en-us/articles/45955621176589-Create-Quizlet-assignments-directly-in-Google-Classroom" rel="noopener">',
    '<a href="https://help.quizlet.com/hc/en-us/articles/360030841732-Studying-on-Quizlet" rel="noopener">',
    '<a href="https://help.quizlet.com/hc/en-us/articles/360034345672-Exporting-your-sets" rel="noopener">',
    '<a href="https://help.quizlet.com/hc/en-us/articles/360041181691-Subscribing-to-Quizlet" rel="noopener">',
    '<a href="https://quizlet.com/upgrade" rel="noopener">',
    '<a href="https://chromewebstore.google.com/search/quizlet?hl=en" rel="noopener">',
    '<a href="https://chromewebstore.google.com/detail/knowt-quizlet-import-ai-n/akegecpdcdbkjioddaingaedacjgfjhm?hl=en" rel="noopener">',
    '<a href="https://chromewebstore.google.com/detail/quizlet-quicklist/oagcgmfbkpelgahbgilehnmjajpgdflg?hl=en" rel="noopener">',
    '<a href="https://chromewebstore.google.com/detail/quizlet-to-anki/cgeebapijlelpceccbapfkpoaolbiccm?hl=en" rel="noopener">',
    '<a href="https://addons.mozilla.org/en-US/firefox/search/?q=quizlet" rel="noopener">',
    '<a href="https://knowt.com/plans" rel="noopener">',
    '<a href="https://apps.ankiweb.net/" rel="noopener">',
    '<a href="https://apexvision.ai/subscriptions/" rel="noopener">',
  ]) assert.ok(prose.includes(source), source);
  const thirdParty = prose.match(/<div class="table-wrap" role="region" aria-label="Third-party Quizlet extensions for Chrome: which does what\?" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(thirdParty, 'the third-party extensions table sits in its own labelled scroll region');
  assert.equal((thirdParty.match(/<th[\s>]/g) || []).length, 4, 'the third-party extensions table has 4 columns');
  const table = prose.match(/<div class="table-wrap" role="region" aria-label="Quizlet extensions and alternatives compared \(January 2027\)" tabindex="0">[\s\S]*?<\/div>/)?.[0];
  assert.ok(table, 'the comparison table sits in its own labelled scroll region');
  assert.equal((table.match(/<th[\s>]/g) || []).length, 7, 'the comparison table has 7 columns');
  for (const tool of ['Quizlet website', 'Knowt', 'Anki', 'Apex Vision AI', 'AuraSolve']) {
    assert.ok(table.includes(`<tr>\n<td>${tool}</td>`), `comparison table lists ${tool}`);
  }

  const images = html.match(/<img\b[^>]*>/g);
  for (const img of images) assert.match(img, /width="\d+" height="\d+"/, img);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/quizlet-extension\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-quizlet-extension.jpg', 'check-extension-developer.jpg', 'move-flashcards-between-study-tools.jpg']);
  assert.equal(prose.split('hero-quizlet-extension.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  assert.ok(html.includes(`<img src="${cover}" alt="Illustration of a student holding a blank flashcard beside an open wooden box of flashcards"`), 'the preloaded URL matches the cover <img>');
  for (const [file, alt] of [
    ['check-extension-developer.jpg', 'Illustration of a magnifying glass over puzzle pieces beside a stack of blank flashcards, representing checking an extension&#39;s developer'],
    ['move-flashcards-between-study-tools.jpg', 'Illustration of a student sitting on a sofa placing blank flashcards into a cardboard box'],
  ]) assert.ok(images.find(tag => tag.includes(file))?.includes(`alt="${alt}"`), `${file} keeps the writer's alt text`);
  for (const src of local) {
    const img = images.find(tag => tag.includes(src));
    assert.match(img, /alt="Illustration [^"]+"/);
    assert.match(img, /width="1280" height="720"/, src);
    const image = await get(src);
    assert.equal(image.status, 200, src);
    assert.equal(image.headers.get('content-type'), 'image/jpeg', src);
    assert.deepEqual(imageSize(Buffer.from(await image.arrayBuffer())), {width: 1280, height: 720}, src);
    for (const variant of [src.replace(/\.jpg$/, '.webp'), src.replace(/\.jpg$/, '-640.webp')]) {
      assert.ok(html.includes(variant), `${variant} is offered`);
      assert.equal((await get(variant)).status, 200, variant);
    }
  }
  const under = (heading, file) => {
    const start = prose.indexOf(`<h2 id="${heading}">`);
    const at = prose.indexOf(file);
    return start > 0 && at > start && at < prose.indexOf('<h2', start + 1);
  };
  assert.ok(under('is-there-an-official-quizlet-chrome-extension', 'check-extension-developer.jpg'), 'developer image sits under its heading');
  assert.ok(under('quizlet-extensions-and-alternatives-compared-january-2027', 'move-flashcards-between-study-tools.jpg'), 'flashcards image sits under its heading');

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, crumbs, faq] = ld;
  assert.equal(posting.headline, title);
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2027-01-02');
  assert.equal(posting.dateModified, '2027-01-02');
  assert.equal(posting.description, description);
  assert.deepEqual(posting.image, local.map(src => `https://aurasolve.io${src}`), 'JSON-LD images stay JPEG');
  assert.deepEqual(crumbs.itemListElement.map(item => item.name), ['Home', 'Blog', title]);
  assert.equal(crumbs.itemListElement.at(-1).item, url);
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"'));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Does Quizlet have an official Chrome extension?',
    'Is there a Quizlet extension for Firefox?',
    'Is Quizlet free to use in a browser?',
    'Does Quizlet Plus come with an extension?',
    'How do I export Quizlet flashcards to Anki?',
    'Is AuraSolve a Quizlet extension?',
  ]);
  assert.match(faq.mainEntity[5].acceptedAnswer.text, /^No\. AuraSolve does not work on Quizlet and isn't affiliated with Quizlet\./);
  assert.doesNotMatch(JSON.stringify(ld), banned);

  assert.equal(html.split(extensionReviewsRow('quizlet-extension')).length - 1, 1, 'the Extension reviews row appears once');
  for (const [linked, text] of EXTENSION_REVIEW_LINKS) assert.ok(html.includes(`<a href="/blog/${linked}">${text}</a>`), `Extension reviews row links ${linked}`);

  const index = await (await get('/blog')).text();
  assert.ok(index.includes(`<a class="post-card-link" href="${path}">`), '/blog lists the post');
  const home = await (await get('/')).text();
  const latest = home.slice(home.indexOf('<section class="home-blog"'));
  assert.equal([...latest.slice(0, latest.indexOf('</section>')).matchAll(/href="(\/blog\/[^"?]+)"/g)][0][1], path, 'the homepage leads with the post');
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2027-01-02</lastmod>`));
  assert.equal((sitemap.match(/<loc>/g) || []).length, 42, 'sitemap lists 42 URLs');
  assert.equal((sitemap.match(/<image:loc>/g) || []).length, 89, 'image sitemap lists 89 images (81 blog images plus 8 landing and comparison demo posters)');
  for (const src of local) assert.ok(sitemap.includes(`<image:loc>https://aurasolve.io${src}</image:loc>`), `image sitemap lists ${src}`);
  assert.doesNotMatch(sitemap, /quizlet-extension\/[^<]*\.webp/, 'image sitemap stays JPEG');
  const feed = await (await get('/blog/feed.xml')).text();
  assert.ok(feed.includes(`<link>${url}</link>`), 'feed lists the post');
  assert.doesNotMatch(feed, banned);
});

test('/blog index uses its SEO title and description while the RSS feed keeps the brand title', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const title = 'Canvas, Google Forms &amp; MyLab Quiz Help Guides | AuraSolve';
  const description = 'Guides to AI quiz solver extensions, Canvas quizzes, Google Forms and MyLab: honest comparisons, safety checks and how-tos, updated for 2026.';

  const index = await get('/blog');
  assert.equal(index.status, 200);
  const html = await index.text();
  for (const tag of [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${description}">`,
    `<meta name="twitter:title" content="${title}">`,
    `<meta name="twitter:description" content="${description}">`,
    `<p class="section-lead">${description}</p>`
  ]) assert.ok(html.includes(tag), `missing ${tag}`);
  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  const blog = ld.find(entry => entry['@type'] === 'Blog');
  assert.equal(blog.name, 'AuraSolve Blog');
  assert.equal(blog.description, description);

  const feed = await get('/blog/feed.xml');
  assert.equal(feed.status, 200);
  const rss = await feed.text();
  assert.match(rss, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.ok(rss.includes('<title>AuraSolve Blog</title>'));
  assert.ok(rss.includes(`<description>${description}</description>`));
  assert.doesNotMatch(rss, /&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)/i, 'every ampersand is escaped');
  const stack = [];
  for (const [, closing, name, selfClosing] of rss.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '').replace(/<\?[\s\S]*?\?>/g, '').matchAll(/<(\/?)([\w:.-]+)[^>]*?(\/?)>/g)) {
    if (selfClosing) continue;
    if (closing) assert.equal(stack.pop(), name, `unbalanced </${name}>`);
    else stack.push(name);
  }
  assert.deepEqual(stack, [], 'every element is closed');
});

test('/blog has a top install bar, a bottom CTA, BreadcrumbList JSON-LD and large image previews', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const store = 'https://chromewebstore.google.com/detail/aurasolve/fmmkeamfcjpnmjcbgmmofejajeeogncm';
  const html = await (await fetch(`${base}/blog`)).text();
  const main = html.slice(html.indexOf('<main class="blog">'), html.indexOf('</main>'));

  assert.ok(html.includes('<meta name="robots" content="index,follow,max-image-preview:large">'));
  const install = main.match(/<aside class="post-install" aria-label="Get AuraSolve">[\s\S]*?<\/aside>/)?.[0];
  assert.ok(install, 'install bar is inside <main>');
  assert.ok(main.indexOf('</header>') < main.indexOf('<aside class="post-install"') && main.indexOf('<aside class="post-install"') < main.indexOf('<ul class="post-grid">'), 'install bar sits between the header and the post grid');
  assert.ok(install.includes(`<a class="btn btn-primary" href="${store}" target="_blank" rel="noopener" data-link-location="blog_index_top">`));
  assert.ok(install.includes('Start free, no card required.'));
  const cta = main.match(/<section class="cta post-cta">[\s\S]*?<\/section>/)?.[0];
  assert.ok(cta, 'bottom CTA is inside <main>');
  assert.ok(main.indexOf('class="guide-links"') < main.indexOf('<section class="cta post-cta">'), 'CTA follows the guides block');
  assert.ok(cta.includes(`<a class="btn btn-ghost btn-lg" href="${store}" target="_blank" rel="noopener" data-link-location="blog_index_cta">Add to Chrome</a>`));
  assert.ok(cta.includes('Start free, no card required.'));

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['Blog', 'BreadcrumbList']);
  assert.deepEqual(ld[1], {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {'@type': 'ListItem', position: 1, name: 'Home', item: 'https://aurasolve.io/'},
      {'@type': 'ListItem', position: 2, name: 'Blog', item: 'https://aurasolve.io/blog'},
    ],
  });
  const {posts} = await loadAllPosts(fileURLToPath(new URL('../content/blog/', import.meta.url)));
  const bySlug = new Map(posts.map(post => [`https://aurasolve.io${post.url}`, post]));
  assert.ok(ld[0].blogPost.length > 0);
  for (const entry of ld[0].blogPost) {
    const post = bySlug.get(entry.url);
    assert.ok(post, entry.url);
    assert.equal(entry.dateModified, post.updated || post.date, entry.url);
    assert.equal(entry.image, `https://aurasolve.io${post.cover || '/blog/images/og-default.png'}`, entry.url);
  }

  const tag = posts.find(post => post.tags.length).tags[0].slug;
  const filtered = await (await fetch(`${base}/blog?tag=${tag}`)).text();
  assert.ok(filtered.includes('<meta name="robots" content="noindex,follow">'));
  assert.doesNotMatch(filtered, /max-image-preview/);
  assert.match(filtered, /data-link-location="blog_index_top"/);
  assert.match(filtered, /data-link-location="blog_index_cta"/);
});

test('/compare/solvely names Solvely\'s renamed Chrome listing and links it, with solvely.ai/extension for the homework extension', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const html = await (await fetch(`http://127.0.0.1:${server.address().port}/compare/solvely`)).text();
  assert.ok(html.includes('<a href="https://chromewebstore.google.com/detail/aedglnfjjccpifohekdeoogffomjcikm" rel="noopener">Solvely&#39;s Chrome Web Store listing</a>'), 'the listing link goes to the Chrome Web Store listing');
  assert.ok(html.includes('SolvelyAI: AI Writing Assistant, Humanizer, AI Detector &amp; Grammar Checker'), 'the copy names the listing\'s current title');
  assert.ok(html.includes('<a href="https://solvely.ai/extension" rel="noopener">Solvely&#39;s extension page</a>'), 'the extension page link stays');
  assert.match(html, /href="https:\/\/chromewebstore\.google\.com\/detail\/aurasolve\/fmmkeamfcjpnmjcbgmmofejajeeogncm"/, 'AuraSolve\'s own store link is unchanged');
});

test('internal links in every published post resolve', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const {posts} = await loadAllPosts(fileURLToPath(new URL('../content/blog/', import.meta.url)));
  const checked = new Map();
  for (const entry of posts.filter(entry => !entry.draft)) {
    const links = [...entry.html.matchAll(/href="(?:https:\/\/aurasolve\.io)?(\/[^"#?]*)/g)].map(match => match[1]);
    for (const link of new Set(links)) {
      if (!checked.has(link)) checked.set(link, (await fetch(base + link, {redirect: 'manual'})).status);
      assert.equal(checked.get(link), 200, `${entry.url} links ${link}`);
    }
  }
});

test('blog pages, SEO tags, sitemap and feed are served from the content folder', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aurasolve-blog-'));
  const previous = process.env.BLOG_CONTENT_DIR;
  process.env.BLOG_CONTENT_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.BLOG_CONTENT_DIR; else process.env.BLOG_CONTENT_DIR = previous;
    await rm(dir, {recursive: true, force: true});
  });
  await writeFile(join(dir, 'first-post.md'), post('title: "First <post> & more"\ndescription: "First description."\ndate: 2026-03-01\nupdated: 2026-03-04\nauthor: Jane Doe\ncover: /blog/images/og-default.png\ncoverAlt: Cover alt\ntags: [Math, Study tips]', '## Intro\n\nHello.'));
  await writeFile(join(dir, 'second-post.md'), post('title: Second post\nseoTitle: "Second post: short SEO title"\ndescription: Second description.\ndate: 2026-02-01\ntags: [Math]\nfaq: faq', '## FAQ\n\n### Is it free?\nYes.'));
  await writeFile(join(dir, 'unrelated-post.md'), post('title: Unrelated\ndescription: Third description.\ndate: 2026-01-01\ntags: [News]'));
  await writeFile(join(dir, 'sample-post.md'), post('title: Sample\ndescription: Sample description.\ndate: 2026-01-02\nsample: true'));
  await writeFile(join(dir, 'draft-post.md'), post('title: Draft\ndescription: Draft description.\ndate: 2026-01-03\ndraft: true'));
  await writeFile(join(dir, 'future-post.md'), post('title: Future\ndescription: Future description.\ndate: 2999-01-01'));
  await writeFile(join(dir, 'broken-post.md'), post('description: missing title\ndate: 2026-01-01'));
  await writeFile(join(dir, '_template.md'), post(basics));

  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const silence = console.error;
  console.error = () => {};
  t.after(() => { console.error = silence; });

  const index = await get('/blog');
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-security-policy'), /default-src 'self'/);
  const indexHtml = await index.text();
  assert.match(indexHtml, /<link rel="canonical" href="https:\/\/aurasolve.io\/blog">/);
  for (const slug of ['first-post', 'second-post', 'unrelated-post', 'sample-post']) assert.match(indexHtml, new RegExp(`href="/blog/${slug}"`));
  for (const slug of ['draft-post', 'future-post', 'broken-post', '_template']) assert.doesNotMatch(indexHtml, new RegExp(`/blog/${slug}"`));
  assert.match(indexHtml, /First &lt;post&gt; &amp; more/);
  assert.doesNotMatch(indexHtml, /First <post>/);
  assert.match(indexHtml, /Sample post<\/span>/);
  assert.match(indexHtml, /<time datetime="2026-03-01">March 1, 2026<\/time>/);
  const indexBlog = [...indexHtml.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1])).find(entry => entry['@type'] === 'Blog');
  const listed = Object.fromEntries(indexBlog.blogPost.map(entry => [entry.url, entry]));
  assert.equal(listed['https://aurasolve.io/blog/first-post'].dateModified, '2026-03-04');
  assert.equal(listed['https://aurasolve.io/blog/first-post'].image, 'https://aurasolve.io/blog/images/og-default.png');
  assert.equal(listed['https://aurasolve.io/blog/second-post'].dateModified, '2026-02-01');
  assert.equal(listed['https://aurasolve.io/blog/second-post'].image, 'https://aurasolve.io/blog/images/og-default.png');

  const filtered = await (await get('/blog?tag=study-tips')).text();
  assert.match(filtered, /href="\/blog\/first-post"/);
  assert.doesNotMatch(filtered, /href="\/blog\/second-post"/);
  assert.match(filtered, /<meta name="robots" content="noindex,follow">/);

  const webp = 'imagesrcset="/blog/images/og-default-640.webp 640w, /blog/images/og-default.webp 1200w"';
  const preload = `<link rel="preload" as="image" href="/blog/images/og-default.png" ${webp} imagesizes="(max-width: 720px) 100vw, 760px" type="image/webp" fetchpriority="high">`;
  const indexPreload = `<link rel="preload" as="image" href="/blog/images/og-default.png" ${webp} imagesizes="(max-width: 960px) 100vw, 640px" type="image/webp" fetchpriority="high">`;
  const headOf = page => page.slice(0, page.indexOf('</head>'));
  assert.ok(headOf(indexHtml).includes(indexPreload), '/blog preloads the featured post cover');
  assert.equal(indexHtml.split('<link rel="preload" as="image"').length, 2, '/blog preloads one image');
  assert.doesNotMatch(filtered, /<link rel="preload" as="image"/, 'tag pages have no featured cover to preload');
  const mathTag = await (await get('/blog?tag=math')).text();
  assert.ok(mathTag.indexOf('href="/blog/first-post"') > 0, 'tag pages still list posts with covers');
  assert.doesNotMatch(mathTag, /<link rel="preload" as="image"/);

  const article = await get('/blog/first-post');
  assert.equal(article.status, 200);
  const html = await article.text();
  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  const posting = ld.find(entry => entry['@type'] === 'BlogPosting');
  assert.equal(posting.headline, 'First <post> & more');
  assert.equal(posting.datePublished, '2026-03-01');
  assert.equal(posting.dateModified, '2026-03-04');
  assert.deepEqual(posting.author, {'@type': 'Person', name: 'Jane Doe'});
  assert.equal(posting.publisher['@id'], 'https://aurasolve.io/#organization');
  assert.deepEqual(posting.image, ['https://aurasolve.io/blog/images/og-default.png']);
  const breadcrumbList = ld.find(entry => entry['@type'] === 'BreadcrumbList');
  assert.ok(html.includes('<nav class="post-crumbs" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/blog">Blog</a></li><li aria-current="page">First &lt;post&gt; &amp; more</li></ol></nav>'), 'visible breadcrumb escapes the title');
  assert.deepEqual(breadcrumbList.itemListElement.map(item => [item.name, item.item]), [['Home', 'https://aurasolve.io/'], ['Blog', 'https://aurasolve.io/blog'], ['First <post> & more', 'https://aurasolve.io/blog/first-post']]);
  assert.doesNotMatch(html, /<\/script>.*<post>/, 'JSON-LD escapes < so it cannot close the script tag');
  for (const tag of [
    '<title>First &lt;post&gt; &amp; more · AuraSolve Blog</title>',
    '<meta name="description" content="First description.">',
    '<meta name="robots" content="index,follow,max-image-preview:large">',
    '<link rel="canonical" href="https://aurasolve.io/blog/first-post">',
    '<meta property="og:type" content="article">',
    '<meta property="og:title" content="First &lt;post&gt; &amp; more">',
    '<meta property="og:url" content="https://aurasolve.io/blog/first-post">',
    '<meta property="og:image" content="https://aurasolve.io/blog/images/og-default.png">',
    '<meta property="og:image:width" content="1200">',
    '<meta property="og:image:height" content="630">',
    '<meta property="article:published_time" content="2026-03-01">',
    '<meta name="twitter:card" content="summary_large_image">',
    '<meta name="twitter:image" content="https://aurasolve.io/blog/images/og-default.png">',
    '<h2 id="intro">Intro</h2>',
    '1 min read',
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(headOf(html).includes(preload), 'posts preload their cover in <head>');
  assert.ok(headOf(html).indexOf('rel="stylesheet" href="/blog.css') < headOf(html).indexOf(preload), 'the cover preload follows the stylesheets');
  assert.ok(html.includes('<img src="/blog/images/og-default.png" alt="Cover alt" width="1200" height="630" fetchpriority="high" decoding="async">'), 'the preloaded URL matches the cover <img>');
  for (const name of ['og:image:width', 'og:image:height']) assert.equal(html.split(`property="${name}"`).length, 2, `one ${name}`);
  const related = html.slice(html.indexOf('class="related"'));
  assert.ok(related.indexOf('/blog/second-post') > 0 && related.indexOf('/blog/second-post') < related.indexOf('/blog/sample-post'), 'posts sharing a tag are listed first');

  assert.ok(!ld.some(entry => entry['@type'] === 'FAQPage'), 'no FAQPage without a faq field');

  const second = await (await get('/blog/second-post')).text();
  assert.ok(second.includes('<title>Second post: short SEO title</title>'), 'seoTitle replaces the <title>');
  assert.ok(second.includes('<meta property="og:title" content="Second post">'), 'link previews keep the headline');
  assert.doesNotMatch(second, /<link rel="preload" as="image"/, 'posts without a cover preload nothing');
  assert.ok(second.includes('<meta property="og:image:width" content="1200">') && second.includes('<meta property="og:image:height" content="630">'), 'the default share image keeps its size tags');
  const secondLd = [...second.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(secondLd.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  assert.deepEqual(secondLd[2].mainEntity, [{'@type': 'Question', name: 'Is it free?', acceptedAnswer: {'@type': 'Answer', text: 'Yes.'}}]);

  const sample = await (await get('/blog/sample-post')).text();
  assert.match(sample, /<meta name="robots" content="noindex,follow">/);
  assert.match(sample, /class="post-notice"/);
  assert.match(sample, /<meta property="og:image" content="https:\/\/aurasolve.io\/blog\/images\/og-default.png">/);

  assert.equal((await get('/blog/draft-post')).status, 404);
  assert.equal((await get('/blog/future-post')).status, 404);
  assert.equal((await get('/blog/missing')).status, 404);
  const slash = await get('/blog/first-post/');
  assert.equal(slash.status, 301);
  assert.equal(slash.headers.get('location'), '/blog/first-post');
  assert.equal((await get('/blog/')).headers.get('location'), '/blog');
  const image = await get('/blog/images/og-default.png');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');

  const sitemap = await get('/sitemap.xml');
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get('content-type'), /application\/xml/);
  const xml = await sitemap.text();
  assert.match(xml, /<loc>https:\/\/aurasolve.io\/terms<\/loc>/, 'hand-written pages are kept');
  assert.match(xml, /<loc>https:\/\/aurasolve.io\/blog<\/loc>\n    <lastmod>2026-03-04<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/aurasolve.io\/blog\/first-post<\/loc>\n    <lastmod>2026-03-04<\/lastmod>/);
  assert.match(xml, /<loc>https:\/\/aurasolve.io\/blog\/second-post<\/loc>\n    <lastmod>2026-02-01<\/lastmod>/);
  for (const slug of ['sample-post', 'draft-post', 'future-post']) assert.doesNotMatch(xml, new RegExp(`/blog/${slug}<`));
  assert.equal(xml.match(/<urlset/g).length, 1);

  const robots = await (await get('/robots.txt')).text();
  assert.match(robots, /^Sitemap: https:\/\/aurasolve.io\/sitemap.xml$/m);

  const feed = await get('/blog/feed.xml');
  assert.match(feed.headers.get('content-type'), /application\/rss\+xml/);
  const rss = await feed.text();
  assert.match(rss, /<title>First &lt;post&gt; &amp; more<\/title>/);
  assert.doesNotMatch(rss, /sample-post/);

  const head = await fetch(base + '/blog/first-post', {method: 'HEAD'});
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('/blog/undetectable-google-forms-canvas-extensions serves the Dec 28 refresh', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = path => fetch(base + path, {redirect: 'manual'});
  const path = '/blog/undetectable-google-forms-canvas-extensions';
  const url = `https://aurasolve.io${path}`;
  const seoTitle = 'Undetectable Google Forms and Canvas Extensions? 2026 Facts';
  const description = 'Looking for an undetectable Google Forms or Canvas extension? See what Canvas logs and locked mode actually record — plus AuraSolve&#39;s free daily allowance.';
  const res = await get(path);
  assert.equal(res.status, 200);
  const html = await res.text();
  const hero = 'https://aurasolve.io/blog/images/undetectable-google-forms-canvas-extensions/hero-undetectable-extensions.jpg';
  for (const tag of [
    `<title>${seoTitle}</title>`,
    `<meta name="description" content="${description}">`,
    `<link rel="canonical" href="${url}">`,
    `<meta property="og:image" content="${hero}">`,
  ]) assert.ok(html.includes(tag), tag);
  assert.ok(/<title>([^<]*)<\/title>/.exec(html)[1].length <= 60, 'rendered SEO title fits in 60 characters');
  assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, 'the title is the only H1');
  assert.doesNotMatch(html, /\$0\.99|first week|Try the free solver above|10 questions a day|10 free questions/i);

  const prose = html.slice(html.indexOf('<div class="prose">'), html.indexOf('<footer class="post-foot">'));
  assert.ok(prose.includes('AuraSolve (also searched as Aura Solve) makes one of the tools mentioned.'), 'disclosure line');
  for (const phrase of [
    'That&#39;s <a href="/">AuraSolve</a>: <strong>a free daily allowance, no card needed</strong>.',
    'Teacher is emailed if a student exits the quiz, opens another tab, or reopens the quiz within 30 days',
    '<strong>Checked on Dec 18, 2026.</strong> Sources: <a href="https://support.google.com/docs/answer/7634943" rel="noopener">Google: Use locked mode for quizzes</a>',
    'and get <strong>a free daily allowance, no card needed</strong>.',
  ]) assert.ok(prose.includes(phrase), phrase);
  assert.doesNotMatch(prose, /href="https?:\/\/(?:www\.)?aurasolve\.io/, 'internal links are relative');
  for (const href of ['/google-forms-answer-extension', '/canvas-quiz-helper', '/mylab-answers', '/blog/canvas-classic-vs-new-quizzes', '/blog/can-google-forms-detect-ai', '/blog/can-canvas-detect-chatgpt', '/blog/can-pearson-mylab-detect-ai', '/blog/are-ai-homework-extensions-safe', '/blog/best-ai-quiz-solver-extensions', '/install', '/#pricing', '/']) {
    assert.ok(prose.includes(`href="${href}"`), `links ${href}`);
    assert.equal((await get(href)).status, 200, `${href} resolves`);
  }
  assert.ok(prose.includes('<a href="/canvas-quiz-helper">Canvas quiz solver</a>'), 'Keep reading uses the Canvas quiz solver anchor');
  assert.doesNotMatch(prose, />Canvas quiz helper</, 'the old "Canvas quiz helper" anchor is gone');

  const images = html.match(/<img\b[^>]*>/g);
  const local = [...new Set(images.map(img => /src="(\/blog\/images\/undetectable-google-forms-canvas-extensions\/[^"]+)"/.exec(img)?.[1]).filter(Boolean))];
  assert.deepEqual(local.map(src => src.split('/').pop()), ['hero-undetectable-extensions.jpg', 'quiz-log-timeline.jpg', 'locked-mode-extensions-off.jpg']);
  assert.equal(prose.split('hero-undetectable-extensions.jpg').length - 1, 0, 'the hero is rendered once, from the cover, not repeated in the body');
  for (const src of local) assert.equal((await get(src)).status, 200, src);

  const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map(match => JSON.parse(match[1]));
  assert.deepEqual(ld.map(entry => entry['@type']), ['BlogPosting', 'BreadcrumbList', 'FAQPage']);
  const [posting, , faq] = ld;
  assert.equal(posting.url, url);
  assert.equal(posting.datePublished, '2026-12-08');
  assert.equal(posting.dateModified, '2026-12-28');
  assert.equal(posting.description, description.replace('&#39;', "'"));
  const faqSection = prose.slice(prose.indexOf('<h2 id="frequently-asked-questions">'), prose.indexOf('<h2', prose.indexOf('<h2 id="frequently-asked-questions">') + 1));
  const visible = [...faqSection.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map(match => match[1].replaceAll('&#39;', "'"));
  assert.deepEqual(faq.mainEntity.map(question => question.name), visible, 'FAQPage questions match the visible FAQ');
  assert.deepEqual(visible, [
    'Is there an undetectable Google Forms extension?',
    'Is there an undetectable Canvas extension?',
    'Can Google Forms detect extensions?',
    'Can Canvas detect switching tabs?',
    'Does Canvas New Quizzes use the same quiz log as Classic Quizzes?',
    'Is there a free AuraSolve plan?',
    'Do extensions work in Google Forms locked mode?',
  ]);
  const answer = name => faq.mainEntity.find(question => question.name === name).acceptedAnswer.text;
  assert.match(answer('Does Canvas New Quizzes use the same quiz log as Classic Quizzes?'), /^No\. The Classic Quizzes "View Log" feature does not appear in New Quizzes, which has its own instructor moderation view\./);
  assert.equal(answer('Is there a free AuraSolve plan?'), 'Yes. You get a free daily allowance, no card needed. Pro is $8.99 a week, unlimited, cancel anytime.');
  assert.doesNotMatch(JSON.stringify(ld), /10 (?:free )?questions|\$0\.99|first week/i);

  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, new RegExp(`<loc>${url}</loc>\\s*<lastmod>2026-12-28</lastmod>`));
});

const relatedFixture = (slug, date, tags = ['Comparisons', 'Chrome extensions'], title = slug) => ({slug, title, date, tags: tags.map(name => ({name, slug: name.toLowerCase().replace(/\s+/g, '-')}))});

test('Keep reading links rotate across the library instead of piling onto the newest posts', () => {
  for (const tags of [['Comparisons', 'Chrome extensions'], []]) {
    const posts = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'].map((slug, i) => relatedFixture(`${slug}-tool`, `2026-12-${String(20 - i).padStart(2, '0')}`, tags));
    const inbound = Object.fromEntries(posts.map(entry => [entry.slug, 0]));
    for (const source of posts) {
      const picks = relatedPosts(source, posts).map(entry => entry.slug);
      assert.equal(picks.length, 3);
      assert.equal(new Set(picks).size, 3, `${source.slug} has no duplicate cards`);
      assert.ok(!picks.includes(source.slug), `${source.slug} does not link to itself`);
      assert.deepEqual(relatedPosts(source, [...posts].reverse()).map(entry => entry.slug), picks, 'order of the input does not change the picks');
      for (const slug of picks) inbound[slug]++;
    }
    for (const [slug, count] of Object.entries(inbound)) assert.equal(count, 3, `${slug} gets an even share of Keep reading links`);
  }
});

test('Keep reading prefers shared tags first, then shared topic words in the title or slug', () => {
  const canvas = relatedFixture('canvas-quiz-loader', '2026-12-01', ['Guides'], 'Canvas Quiz Loader (2026): Does It Still Work?');
  const posts = [
    relatedFixture('newest-unrelated', '2026-12-20', ['Guides'], 'Newest Unrelated Extension'),
    relatedFixture('newer-unrelated', '2026-12-19', ['Guides'], 'Newer Unrelated Extension'),
    relatedFixture('tag-match', '2026-12-18', ['Guides', 'Chrome extensions'], 'Something Else Entirely'),
    relatedFixture('can-pearson-mylab-detect-ai', '2026-12-10', ['Guides'], 'Can Pearson MyLab Detect AI?'),
    relatedFixture('undetectable-google-forms-canvas-extensions', '2026-12-05', ['Guides'], 'Undetectable Google Forms or Canvas Extension'),
    relatedFixture('canvas-classic-vs-new-quizzes', '2026-12-03', ['Guides'], 'Canvas Classic vs New Quizzes'),
    canvas,
  ];
  assert.deepEqual(relatedPosts(canvas, posts).map(entry => entry.slug), ['undetectable-google-forms-canvas-extensions', 'canvas-classic-vs-new-quizzes', 'newest-unrelated'], 'topical canvas posts outrank newer unrelated posts');
  const forms = relatedFixture('google-forms-guide', '2026-11-01', ['Guides'], 'Google Forms Guide');
  assert.equal(relatedPosts(forms, [...posts, forms])[0].slug, 'undetectable-google-forms-canvas-extensions');
  const pearson = relatedFixture('pearson-mylab-tips', '2026-11-02', ['Guides'], 'Pearson MyLab Tips');
  assert.equal(relatedPosts(pearson, [...posts, pearson])[0].slug, 'can-pearson-mylab-detect-ai');
  const tagged = relatedFixture('tagged-source', '2026-11-03', ['Guides', 'Chrome extensions'], 'Canvas tagged source');
  assert.equal(relatedPosts(tagged, [...posts, tagged])[0].slug, 'tag-match', 'shared tag count still outranks shared topic words');
});

test('every real blog post gets 3 distinct Keep reading cards, never itself', async () => {
  const {posts} = await loadAllPosts();
  const live = posts.filter(entry => !entry.draft);
  for (const source of live) {
    const html = renderPost(source, live);
    const section = html.slice(html.indexOf('<section class="related"'), html.indexOf('</section>', html.indexOf('<section class="related"')));
    const links = [...section.matchAll(/href="\/blog\/([a-z0-9-]+)"/g)].map(match => match[1]);
    assert.equal(links.length, 3, `${source.slug} shows 3 cards`);
    assert.equal(new Set(links).size, 3, `${source.slug} has no duplicate cards`);
    assert.ok(!links.includes(source.slug), `${source.slug} does not link to itself`);
    for (const slug of links) assert.ok(live.some(entry => entry.slug === slug), `${source.slug} links to a real post ${slug}`);
  }
});

test('Markdown tables render in a labelled, focusable scroll region named after the heading above them', () => {
  const html = renderMarkdown('| A | B |\n|:--|--:|\n| [x](/y) & <i> | **z** |\n\n## Plans & "prices"\n\nText.\n\n| C |\n|---|\n| d |\n\n### Weekly *cost*\n\n| E |\n|---|\n| f |\n');
  const wraps = [...html.matchAll(/<div class="table-wrap" role="region" aria-label="([^"]*)" tabindex="0">\n<table>[\s\S]*?<\/table>\n<\/div>/g)];
  assert.equal(wraps.length, 3, 'every table is wrapped');
  assert.equal((html.match(/<table>/g) || []).length, 3, 'the literal <table> tag is kept');
  assert.deepEqual(wraps.map(match => match[1]), ['Table', 'Plans &amp; &quot;prices&quot;', 'Weekly cost'], 'labels come from the latest heading, escaped, or fall back to "Table"');
  assert.match(wraps[0][0], /<th align="left">A<\/th>\n<th align="right">B<\/th>/, 'alignments are kept');
  assert.match(wraps[0][0], /<td align="left"><a href="\/y">x<\/a> &amp; <i><\/td>\n<td align="right"><strong>z<\/strong><\/td>/, 'inline links and formatting are kept');
  assert.match(renderMarkdown('| C |\n|---|\n| d |'), /aria-label="Table"/, 'heading state does not leak between calls');
});

const EXTENSION_REVIEW_LINKS = [
  ['question-ai-extension', 'Question AI extension'],
  ['answer-ai-extension', 'Answer AI extension comparison'],
  ['can-pearson-mylab-detect-ai', 'Can Pearson MyLab detect AI?'],
  ['canvas-quiz-loader', 'Canvas Quiz Loader'],
];
const extensionReviewsRow = slug => `<p class="guide-row"><span class="guide-row-label">Extension reviews</span>${EXTENSION_REVIEW_LINKS.filter(([linked]) => linked !== slug).map(([linked, text]) => `<a href="/blog/${linked}">${text}</a>`).join('')}</p>`;

test('every blog post shows one fixed Extension reviews row after Keep reading and before </main>, skipping itself', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const slugs = (await readdir(fileURLToPath(new URL('../content/blog/', import.meta.url)))).filter(file => file.endsWith('.md') && !file.startsWith('_')).map(file => file.slice(0, -3));
  assert.ok(slugs.length >= 22, `found ${slugs.length} posts`);
  assert.ok(slugs.includes('quizlet-extension'), 'the newest post is covered');
  for (const [slug] of EXTENSION_REVIEW_LINKS) assert.ok(slugs.includes(slug), `${slug} is a real post`);
  for (const slug of slugs) {
    const res = await fetch(`${base}/blog/${slug}`);
    assert.equal(res.status, 200, slug);
    const html = await res.text();
    const row = extensionReviewsRow(slug);
    assert.equal(html.split(row).length - 1, 1, `${slug} has the row exactly once`);
    assert.equal(html.split('Extension reviews').length - 1, 1, `${slug} has one Extension reviews label`);
    const related = html.indexOf('<section class="related" aria-labelledby="related-title">');
    assert.ok(related > 0, `${slug} has Keep reading`);
    const relatedEnd = html.indexOf('</section>', related) + '</section>'.length;
    assert.equal(html.slice(relatedEnd, html.indexOf('</main>')).trim(), row, `${slug} row sits between </section> and </main>`);
    assert.equal(row.includes(`href="/blog/${slug}"`), false, `${slug} does not link itself`);
    const links = [...row.matchAll(/<a href="\/blog\/[^"]+">/g)].length;
    assert.equal(links, EXTENSION_REVIEW_LINKS.some(([linked]) => linked === slug) ? 3 : 4, `${slug} link count`);
    assert.ok(html.includes('<p class="guide-row"><span class="guide-row-label">Guides</span>') || html.includes('<p class="guide-row"><span class="guide-row-label">Compare AuraSolve</span>'), `${slug} keeps its Related guides row`);
    assert.ok(html.indexOf('<section class="guide-links"') < related, `${slug} keeps the guides block before Keep reading`);
  }
});

test('the Extension reviews row is fixed even when a post has no related posts', () => {
  const lone = buildPost('canvas-quiz-loader.md', post('title: "Lone"\ndescription: Alone.\ndate: 2020-01-01'));
  const html = renderPost(lone, [lone]);
  assert.doesNotMatch(html, /<section class="related"/);
  assert.equal(html.split(extensionReviewsRow('canvas-quiz-loader')).length - 1, 1);
  assert.match(html, new RegExp(`${extensionReviewsRow('canvas-quiz-loader').replace(/[?]/g, '\\?')}\\s*</main>`));
  const other = buildPost('lone-other.md', post('title: "Other"\ndescription: Alone.\ndate: 2031-06-01\ntags: [Nothing]'));
  assert.equal(renderPost(other, [other]).split(extensionReviewsRow('lone-other')).length - 1, 1, 'date and tags do not matter');
});

test('the homepage and blog index do not get the blog post Extension reviews row', async t => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const home = await (await fetch(`${base}/`)).text();
  assert.equal(home.split('Extension reviews').length - 1, 1, 'homepage keeps its single Extension reviews row');
  assert.ok(home.includes('<p class="guide-row"><span class="guide-row-label">Extension reviews</span><a href="/blog/question-ai-extension">Question AI extension</a><a href="/blog/answer-ai-extension">Answer AI extension comparison</a><a href="/blog/canvas-quiz-loader">Canvas Quiz Loader</a></p>'), 'homepage row ends with the Canvas Quiz Loader link');
  assert.equal(home.split('>Canvas Quiz Loader</a>').length - 1, 1, 'homepage links Canvas Quiz Loader once');
  assert.ok(!home.includes('>Can Pearson MyLab detect AI?</a>'), 'homepage does not gain the MyLab link');
  assert.match(home, /href="blog\.css\?v=10"/, 'homepage loads the current blog.css');
  const source = await readFile(fileURLToPath(new URL('../docs/index.html', import.meta.url)), 'utf8');
  const chunks = source.split(/<!-- (?:home:faq-schema|home:guides|blog:latest) -->/);
  assert.equal(chunks.length, 4, 'docs/index.html keeps its three markers');
  let at = 0;
  for (const chunk of chunks) {
    const found = home.indexOf(chunk, at);
    assert.ok(found >= at, 'every static part of docs/index.html is served as written, in order');
    at = found + chunk.length;
  }
  assert.ok(home.startsWith(chunks[0]) && home.endsWith(chunks[3]));
  assert.doesNotMatch(await (await fetch(`${base}/blog`)).text(), /Extension reviews/, 'blog index unchanged');
});
