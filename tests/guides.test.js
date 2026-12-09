import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from '../server/index.js';
import {visiblePosts} from '../server/blog.js';
import {guidesForPost, renderFooterGuides} from '../server/guides.js';

const pagesDir = fileURLToPath(new URL('../content/pages/', import.meta.url));
const docsDir = fileURLToPath(new URL('../docs/', import.meta.url));
const catalog = JSON.parse(await readFile(join(pagesDir, 'catalog.json'), 'utf8'));
const title = path => catalog.pages.find(entry => entry.path === path).title;
const KEYWORD_PAGES = ['/canvas-quiz-helper', '/google-forms-answer-extension', '/mylab-answers', '/ai-homework-helper', '/quiz-solver-extension'];
const COMPARE_PAGES = ['/compare/cheatbro', '/compare/solvely', '/compare/apex-vision'];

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

test('the footer links the guides and comparisons on every template, static pages in sync', async t => {
  const get = await start(t);
  const posts = await visiblePosts();
  const expected = renderFooterGuides();
  for (const file of ['index.html', 'privacy.html', 'terms.html']) {
    assert.ok((await readFile(join(docsDir, file), 'utf8')).includes(expected), `docs/${file} footer matches the catalog`);
  }
  for (const path of ['/', '/terms', '/privacy', '/blog', posts[0].url, '/canvas-quiz-helper', '/compare/solvely', '/tools']) {
    const html = await (await get(path)).text();
    const footer = html.slice(html.indexOf('<footer class="footer">'), html.lastIndexOf('</footer>'));
    for (const link of [...KEYWORD_PAGES, ...COMPARE_PAGES, '/compare', '/tools']) assert.ok(footer.includes(`href="${link}"`), `${path} footer links ${link}`);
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
