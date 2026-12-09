import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadVhlHelper() {
  const code = fs.readFileSync(new URL('../src/content/vhl-solver.js', import.meta.url), 'utf8');
  const ctx = {
    globalThis: {},
    window: {},
    document: {querySelector: () => null, querySelectorAll: () => [], title: ''},
    getComputedStyle: () => ({display: 'block', visibility: 'visible', opacity: '1', cursor: 'pointer'}),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(code, ctx);
  return ctx.__auraVhl;
}

test('vhl matchLabelIndex matches exact, accented, and letter answers', () => {
  const vhl = loadVhlHelper();
  const labels = ['tienes', 'tienen', 'tenemos', 'tiene'];
  assert.equal(vhl.matchLabelIndex(labels, 'tienen'), 1);
  assert.equal(vhl.matchLabelIndex(labels, 'B'), 1);
  assert.equal(vhl.matchLabelIndex(labels, 'B) tienen'), 1);
  assert.equal(vhl.matchLabelIndex(['está', 'están', 'estoy'], 'esta'), 0);
  assert.equal(vhl.matchLabelIndex(['está', 'están', 'estoy'], 'están'), 1);
});

test('vhl parseReplyLines strips prefixes and blank lines', () => {
  const vhl = loadVhlHelper();
  assert.deepEqual([...vhl.parseReplyLines('Answer: tienen\n\nSteps:\n- plural')], ['tienen', 'plural']);
  assert.deepEqual([...vhl.parseReplyLines('- tiene\n- vienen')], ['tiene', 'vienen']);
});

test('vhl parsePageReply parses numbered whole-page answers and positional fallback', () => {
  const vhl = loadVhlHelper();
  assert.deepEqual(
    [...vhl.parsePageReply('1: tengo\n2: B\n3: viene | tienes', 3)],
    ['tengo', 'B', 'viene | tienes'],
  );
  assert.deepEqual(
    [...vhl.parsePageReply('Item 1: A\nItem 2: está\nItem 3: C', 3)],
    ['A', 'está', 'C'],
  );
  assert.deepEqual(
    [...vhl.parsePageReply('tengo\ntiene', 2)],
    ['tengo', 'tiene'],
  );
});
