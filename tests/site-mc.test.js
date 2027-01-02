import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {JSDOM} from 'jsdom';

const source = ['canvas-mc.js', 'site-mc.js'].map(name => fs.readFileSync(new URL(`../src/content/${name}`, import.meta.url), 'utf8'));
function load(body, {recipes, script = ''} = {}) {
  const {window} = new JSDOM(`<!doctype html><title>Quiz</title><body>${body}</body>`, {url: 'https://quiz.example.com/q', runScripts: 'outside-only', pretendToBeVisual: true});
  // jsdom has no layout; treat anything not display:none as drawn.
  window.Element.prototype.getClientRects = function () {
    for (let node = this; node; node = node.parentElement) if (window.getComputedStyle(node).display === 'none') return [];
    return [{}];
  };
  if (recipes) window.__auraRecipes = recipes;
  source.forEach(code => window.eval(code));
  if (script) window.eval(script);
  const $ = selector => window.document.querySelector(selector);
  return {window, $, site: window.__auraSiteMC};
}
const labels = question => Array.from(question.choices, choice => choice.label);

test('Moodle: each question is read separately, without the "Select one" filler or the flag box', async () => {
  const block = (n, text, options) => `<div class="que"><div class="info">Question ${n}<input type="checkbox" name="flag${n}"><label>Flag</label></div><div class="content"><div class="qtext" id="q${n}">${text}</div><div class="ablock"><div class="prompt">Select one:</div><div class="answer">${options.map((option, i) => `<div><input type="radio" name="q${n}" id="q${n}_${i}"><label for="q${n}_${i}">${'abc'[i]}. ${option}</label></div>`).join('')}</div></div></div></div>`;
  const {site, $} = load(`<form>${block(1, 'Capital of France?', ['Rome', 'Paris', 'Bern'])}${block(2, 'Capital of Italy?', ['Rome', 'Paris', 'Bern'])}</form><button>Next page</button>`);
  assert.equal(site.scan().length, 2);
  const question = site.find($('#q2').firstChild);
  assert.match(question.text, /Capital of Italy\?/);
  assert.doesNotMatch(question.text, /France/);
  assert.deepEqual(labels(question), ['Rome', 'Paris', 'Bern']);
  assert.match(site.extract(question).prompt, /A\. Rome\nB\. Paris\nC\. Bern/);
  assert.equal((await site.select(question, [0])).ok, true);
  assert.equal($('#q2_0').checked, true);
  assert.equal($('#q1_0').checked, false);
});

test('flat markup: a highlight picks the choices that follow it', () => {
  const {site, $} = load(`<h2>Unit 4</h2><p id="a">What is 2 + 2?</p><p><input type="radio" name="a">3<br><input type="radio" name="a">4</p><p id="b">What is 3 + 3?</p><p><input type="radio" name="b">6<br><input type="radio" name="b">7</p>`);
  const first = site.find($('#a').firstChild), second = site.find($('#b').firstChild);
  assert.deepEqual(labels(first), ['3', '4']);
  assert.deepEqual(labels(second), ['6', '7']);
  assert.doesNotMatch(second.text, /2 \+ 2/);
});

test('choice tiles without inputs are selected, verified by their look, and learned without page text', async () => {
  const {site, $, window} = load(`<main><section class="problem"><p id="q">Which number is prime?</p><div class="tiles">${[4, 7, 9].map(n => `<div class="answer-tile" tabindex="0">${n}</div>`).join('')}</div></section><button>Submit</button></main>`,
    {script: `document.querySelectorAll('.answer-tile').forEach(el => el.addEventListener('click', () => { document.querySelectorAll('.answer-tile').forEach(o => o.classList.toggle('picked', o === el)); }));`});
  let submitted = 0;
  $('button').addEventListener('click', () => submitted++);
  const question = site.find($('#q').firstChild);
  assert.deepEqual(labels(question), ['4', '7', '9']);
  const recipe = {...site.learn(question)};
  assert.deepEqual(recipe, {v: 1, list: 'div.tiles', choice: 'div.answer-tile'});
  const result = await site.select(question, [1]);
  assert.equal(result.ok && result.confirmed, true);
  assert.equal(window.document.querySelector('.picked').textContent, '7');
  assert.equal(submitted, 0);
});

test('a click the page ignores is reported instead of claimed', async () => {
  const {site, $} = load('<main><p id="q">Which is a mammal?</p><div><button class="choice">Cat</button><button class="choice">Newt</button></div></main>');
  assert.equal((await site.select(site.find($('#q').firstChild), [0])).ok, false);
});

test('a saved layout finds choices the site check alone would miss', () => {
  const body = '<main><p id="q">Sort the shape: 3 sides</p><div class="grid"><div class="cell" tabindex="0">Triangle</div><div class="cell" tabindex="0">Square</div></div></main>';
  assert.equal(load(body).site.scan().length, 0);
  const taught = load(body, {recipes: [{v: 1, list: 'div.grid', choice: 'div.cell'}]});
  assert.equal(taught.site.summary().learned, true);
  assert.equal(taught.site.summary().single, 1);
  // Highlighting gives the page the same second chance, which is how it is learned.
  const fresh = load(body.replace('Sort the shape: 3 sides', 'Which shape has 3 sides?'));
  assert.deepEqual(labels(fresh.site.find(fresh.$('#q').firstChild)), ['Triangle', 'Square']);
});

test('a hostile saved layout cannot aim at links or action buttons', () => {
  const {site} = load('<main><p>Which plan?</p><div class="x"><button class="b">Submit</button><button class="b">Delete account</button></div><div class="x"><a class="b" href="/pay">Pro</a><a class="b" href="/free">Free</a></div></main>',
    {recipes: [{v: 1, list: 'div.x', choice: 'button.b'}, {v: 1, list: 'div.x', choice: 'a.b'}]});
  assert.equal(site.scan().length, 0);
});

test('ARIA select-all questions toggle only what is needed', async () => {
  const {site, $} = load(`<div><p id="q">Select all even numbers</p><div>${[1, 2, 4].map(n => `<div role="checkbox" aria-checked="${n === 1}" tabindex="0">${n}</div>`).join('')}</div></div>`,
    {script: `document.querySelectorAll('[role=checkbox]').forEach(el => el.addEventListener('click', () => setTimeout(() => el.setAttribute('aria-checked', String(el.getAttribute('aria-checked') !== 'true')), 20)));`});
  const question = site.find($('#q').firstChild);
  assert.equal(question.kind, 'checkbox');
  assert.equal((await site.select(question, [1, 2])).ok, true);
  assert.deepEqual([...$('div').querySelectorAll('[role=checkbox]')].map(el => el.getAttribute('aria-checked')), ['false', 'true', 'true']);
});

test('text questions, menus and Pearson players are left to the general solver', () => {
  const mixed = load('<div id="one"><p id="t">Type 2 + 2</p><input type="text"></div><div><p>Pick one color?</p><input type="radio" name="c" id="r"><label for="r">Red</label><input type="radio" name="c" id="s"><label for="s">Blue</label></div>');
  assert.equal(mixed.site.find(mixed.$('#t').firstChild), null);
  const pearson = load('<div data-aura-question><p id="p">Which?</p><label><input type="radio" name="c">A</label><label><input type="radio" name="c">B</label></div>');
  assert.equal(pearson.site.find(pearson.$('#p').firstChild), null);
  const plain = load('<nav><button class="option">Home</button><button class="option">About</button></nav><p id="n">What is new today?</p>');
  assert.equal(plain.site.scan().length, 0);
  assert.equal(plain.site.find(plain.$('#n').firstChild), null);
});

test('graded wording is reported, and practice wording is not', () => {
  const choices = '<p>Which?</p><label><input type="radio" name="c">A</label><label><input type="radio" name="c">B</label>';
  assert.equal(load(`<h1>Final Exam</h1>${choices}`).site.summary().graded, true);
  assert.equal(load(`<h1>Practice for the final exam</h1>${choices}`).site.summary().graded, false);
});
