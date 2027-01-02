import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from '../server/index.js';
import {visiblePosts} from '../server/blog.js';
import {guidesForPost, popularGuides, POPULAR_GUIDES, renderFooterGuides} from '../server/guides.js';

const pagesDir = fileURLToPath(new URL('../content/pages/', import.meta.url));
const blogDir = fileURLToPath(new URL('../content/blog/', import.meta.url));
const docsDir = fileURLToPath(new URL('../docs/', import.meta.url));
const catalog = JSON.parse(await readFile(join(pagesDir, 'catalog.json'), 'utf8'));
const title = path => catalog.pages.find(entry => entry.path === path).title;
const KEYWORD_PAGES = ['/canvas-quiz-helper', '/google-forms-answer-extension', '/mylab-answers', '/ai-homework-helper', '/quiz-solver-extension'];
const BLOG_COMPARISONS = ['/blog/aurasolve-vs-cheatmate', '/blog/aurasolve-vs-fastsolve'];
const COMPARE_PAGES = [...BLOG_COMPARISONS, '/compare/cheatbro', '/compare/solvely', '/compare/apex-vision'];
const ROUNDUPS = catalog.pages.filter(entry => entry.template === 'link' && entry.category === 'compare' && !entry.title.startsWith('AuraSolve vs ')).map(entry => entry.path);

async function start(t) {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  return (path, headers = {}) => fetch(base + path, {redirect: 'manual', headers});
}
const section = (html, className) => {
  const start = html.indexOf(`<section class="${className}"`);
  return start < 0 ? '' : html.slice(start, html.indexOf('</section>', start));
};
const anchors = html => [...html.matchAll(/<a href="([^"]+)">(?:<h3>)?([^<]+)/g)].map(match => ({href: match[1], text: match[2]}));
const linksTo = (html, path) => anchors(html).some(link => link.href === path);

test('the homepage links every new keyword, comparison and hub page with its catalog title', async t => {
  const get = await start(t);
  const html = await (await get('/')).text();
  const guides = section(html, 'home-guides');
  assert.ok(guides, 'homepage has the Popular guides section');
  assert.ok(!html.includes('<!-- home:guides -->'));
  for (const path of [...KEYWORD_PAGES, ...COMPARE_PAGES]) {
    assert.ok(anchors(guides).some(link => link.href === path && link.text === title(path)), `${path} linked as "${title(path)}"`);
  }
  for (const hub of ['/compare', '/tools']) assert.match(guides, new RegExp(`href="${hub}"`), `${hub} linked`);
});

test('the homepage renders the Extension reviews row right after Compare AuraSolve', async t => {
  const get = await start(t);
  const guides = section(await (await get('/')).text(), 'home-guides');
  const rows = [...guides.matchAll(/<p class="guide-row"><span class="guide-row-label">([^<]+)<\/span>([\s\S]*?)<\/p>/g)];
  const labels = rows.map(match => match[1]);
  const at = labels.indexOf('Extension reviews');
  assert.ok(at > 0, 'Extension reviews row present');
  assert.equal(labels[at - 1], 'Compare AuraSolve', 'directly after Compare AuraSolve');
  assert.equal(rows[at][2], '<a href="/blog/question-ai-extension">Question AI extension</a><a href="/blog/answer-ai-extension">Answer AI extension comparison</a><a href="/blog/canvas-quiz-loader">Canvas Quiz Loader</a>');
  assert.ok(rows[at][2].endsWith('<a href="/blog/answer-ai-extension">Answer AI extension comparison</a><a href="/blog/canvas-quiz-loader">Canvas Quiz Loader</a>'), 'row ends with Canvas Quiz Loader, right after Answer AI');
  const blog = section(await (await get('/blog/question-ai-extension')).text(), 'guide-links');
  assert.ok(!blog.includes('Extension reviews'), 'blog guides block unchanged');
});

test('the footer links the guides and comparisons on every template, static pages in sync', async t => {
  const get = await start(t);
  const posts = await visiblePosts();
  const expected = renderFooterGuides();
  for (const file of ['index.html', 'install.html', 'privacy.html', 'terms.html']) {
    assert.ok((await readFile(join(docsDir, file), 'utf8')).includes(expected), `docs/${file} footer matches the catalog`);
  }
  for (const path of ['/', '/install', '/terms', '/privacy', '/blog', posts[0].url, '/blog/aurasolve-vs-cheatmate', '/canvas-quiz-helper', '/compare/solvely', '/tools', '/no-such-page']) {
    const html = await (await get(path)).text();
    const footer = html.slice(html.indexOf('<footer class="footer">'), html.lastIndexOf('</footer>'));
    for (const link of [...KEYWORD_PAGES, ...COMPARE_PAGES, '/compare', '/tools']) assert.ok(footer.includes(`href="${link}"`), `${path} footer links ${link}`);
  }
});

test('every public page renders the full footer with the landing pages, /compare, /install and Popular guides', async t => {
  const get = await start(t);
  const popular = popularGuides();
  assert.deepEqual(popular.map(entry => entry.path), POPULAR_GUIDES.map(slug => `/blog/${slug}`), 'every popular slug exists and is published');
  for (const {path, title: postTitle} of popular) {
    const source = await readFile(join(blogDir, `${path.split('/').pop()}.md`), 'utf8');
    assert.ok(source.includes(`title: "${postTitle}"`), `${path} anchor is its front matter title`);
  }
  const pages = ['/blog/question-ai-extension', '/blog/can-google-forms-detect-ai', '/blog/quizlet-extension', '/canvas-quiz-helper', '/mylab-answers', '/compare/cheatbro', '/tools', '/compare', '/blog', '/', '/install'];
  for (const path of pages) {
    const response = await get(path);
    assert.equal(response.status, 200, path);
    const html = await response.text();
    const footer = html.slice(html.indexOf('<footer class="footer">'), html.lastIndexOf('</footer>'));
    assert.ok(footer.includes('<nav class="footer-col" aria-label="Popular guides">'), `${path} footer has the Popular guides column`);
    const links = [...KEYWORD_PAGES, '/compare', ...popular.map(entry => entry.path).filter(link => link !== path)];
    if (path !== '/install') links.push('/install');
    for (const link of links) assert.ok(footer.includes(`href="${link}"`), `${path} footer links ${link}`);
    const guides = footer.slice(footer.indexOf('<div class="footer-guides">'), footer.indexOf('<div class="footer-left">'));
    const hrefs = anchors(guides).map(link => link.href);
    assert.equal(new Set(hrefs).size, hrefs.length, `${path} footer columns list each link once`);
    if (path.startsWith('/blog/')) assert.ok(!hrefs.includes(path) || COMPARE_PAGES.includes(path), `${path} Popular guides doesn't link the post itself`);
  }
  const popularColumn = html => {
    const start = html.indexOf('<nav class="footer-col" aria-label="Popular guides">');
    return anchors(html.slice(start, html.indexOf('</nav>', start))).map(link => link.href);
  };
  assert.deepEqual(popularColumn(renderFooterGuides()), popular.map(entry => entry.path).filter(link => !COMPARE_PAGES.includes(link)), 'links already in Compare stay out of Popular guides');
  assert.ok(!popularColumn(renderFooterGuides('/blog/question-ai-extension')).includes('/blog/question-ai-extension'));
  for (const file of ['index.html', 'install.html']) {
    const html = await readFile(join(docsDir, file), 'utf8');
    for (const {path, title: postTitle} of popular) {
      assert.ok(html.includes(`href="${path}"`), `docs/${file} footer links ${path}`);
      if (!COMPARE_PAGES.includes(path)) assert.ok(popularColumn(html).includes(path) && html.includes(`<a href="${path}">${postTitle.replace(/&/g, '&amp;')}</a>`), `docs/${file} Popular guides links ${path} by its title`);
    }
  }
});

test('Popular guides skips slugs that have no published post', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'popular-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await writeFile(join(dir, 'answer-ai-extension.md'), '---\ntitle: "Answer AI"\ndescription: "x"\ndate: 2026-01-01\n---\nBody\n');
  await writeFile(join(dir, 'can-google-forms-detect-ai.md'), '---\ntitle: "Forms"\ndescription: "x"\ndate: 2026-01-01\ndraft: true\n---\nBody\n');
  const previous = process.env.BLOG_CONTENT_DIR;
  process.env.BLOG_CONTENT_DIR = dir;
  t.after(() => { if (previous === undefined) delete process.env.BLOG_CONTENT_DIR; else process.env.BLOG_CONTENT_DIR = previous; });
  assert.deepEqual(popularGuides(), [{path: '/blog/answer-ai-extension', title: 'Answer AI'}]);
});

test('the Compare lists include the CheatMate and FastSolve blog comparisons once, without roundups', async t => {
  const get = await start(t);
  const compareColumn = html => {
    const start = html.indexOf('<nav class="footer-col" aria-label="Compare">');
    return html.slice(start, html.indexOf('</nav>', start));
  };
  const footer = anchors(compareColumn(renderFooterGuides()));
  assert.deepEqual(footer.map(link => link.href), [...COMPARE_PAGES, '/compare']);
  assert.ok(footer.some(link => link.href === '/blog/aurasolve-vs-cheatmate' && link.text === 'AuraSolve vs CheatMate'));
  assert.ok(footer.some(link => link.href === '/blog/aurasolve-vs-fastsolve' && link.text === 'AuraSolve vs FastSolve'));
  assert.ok(ROUNDUPS.length > 0);
  for (const path of ['/', '/install', '/no-such-page', '/canvas-quiz-helper', '/compare/apex-vision', '/blog/aurasolve-vs-cheatmate', '/blog/aurasolve-vs-fastsolve', '/blog']) {
    const html = await (await get(path)).text();
    const guides = (section(html, 'home-guides') || section(html, 'guide-links')).replace(/<p class="guide-row"><span class="guide-row-label">Extension reviews<\/span>[\s\S]*?<\/p>/, '');
    const modules = {footer: compareColumn(html), guides};
    for (const [name, module] of Object.entries(modules)) {
      if (!module) continue;
      const hrefs = anchors(module).map(link => link.href);
      assert.equal(new Set(hrefs).size, hrefs.length, `${path} ${name} lists each link once`);
      for (const roundup of ROUNDUPS) assert.ok(!hrefs.includes(roundup), `${path} ${name} leaves out roundup ${roundup}`);
    }
    for (const link of BLOG_COMPARISONS) assert.ok(anchors(modules.footer).some(anchor => anchor.href === link), `${path} footer links ${link}`);
  }
  const home = section(await (await get('/')).text(), 'home-guides');
  for (const link of BLOG_COMPARISONS) assert.ok(anchors(home).some(anchor => anchor.href === link && anchor.text === title(link)), `homepage Compare AuraSolve row links ${link}`);
  for (const path of ['/blog/aurasolve-vs-cheatmate', '/blog/aurasolve-vs-fastsolve']) {
    const block = section(await (await get(path)).text(), 'guide-links');
    const other = BLOG_COMPARISONS.find(link => link !== path);
    assert.ok(!linksTo(block, path), `${path} Compare block doesn't link the post itself`);
    assert.ok(linksTo(block, other), `${path} Compare block links ${other}`);
  }
});

test('the blog index and every post render a Related guides block with /compare and keyword pages', async t => {
  const get = await start(t);
  const posts = await visiblePosts();
  assert.ok(posts.length >= 2);
  for (const path of ['/blog', ...posts.map(post => post.url)]) {
    const html = await (await get(path)).text();
    const block = section(html, 'guide-links');
    assert.ok(block, `${path} has the block`);
    assert.ok(linksTo(block, '/compare'), `${path} links /compare`);
    assert.ok(KEYWORD_PAGES.filter(page => linksTo(block, page)).length >= 2, `${path} links at least two keyword pages`);
    for (const link of anchors(block)) assert.ok(!link.href.startsWith('/tools/'), `${path} never links noindex tool pages`);
  }
});

test('posts get guides matched on slug, title and tags', () => {
  const forms = guidesForPost({slug: 'undetectable-google-forms-canvas-extensions', title: 'Is There an Undetectable Google Forms Extension?', tags: [{name: 'Guides'}]});
  assert.deepEqual(forms.keyword.map(entry => entry.path), ['/google-forms-answer-extension', '/canvas-quiz-helper', '/mylab-answers']);
  assert.equal(forms.aboutComparing, false);
  const versus = guidesForPost({slug: 'aurasolve-vs-solvely-review', title: 'AuraSolve vs Solvely', tags: [{name: 'Comparisons'}]});
  assert.equal(versus.aboutComparing, true);
  assert.equal(versus.compare[0].path, '/compare/solvely');
  assert.equal(guidesForPost({slug: 'study-tips', title: 'Study tips', tags: []}).keyword.length, 3, 'falls back to the default set');
});

test('every link in the new blocks resolves', async t => {
  const get = await start(t);
  const posts = await visiblePosts();
  const checked = new Map();
  for (const path of ['/', '/blog', ...posts.map(post => post.url)]) {
    const html = await (await get(path)).text();
    const blocks = section(html, 'home-guides') + section(html, 'guide-links') + html.slice(html.indexOf('<div class="footer-guides">'), html.lastIndexOf('</footer>'));
    for (const {href} of anchors(blocks)) {
      if (!href.startsWith('/')) continue;
      if (!checked.has(href)) checked.set(href, (await get(href)).status);
      assert.equal(checked.get(href), 200, `${path} links ${href}`);
    }
  }
});
