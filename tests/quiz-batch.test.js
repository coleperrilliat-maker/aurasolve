import test from 'node:test';
import assert from 'node:assert/strict';
import {createBudget} from '../server/auth.js';

test('a quiet daily budget counts questions and keeps a short batch under the cap', () => {
  const budget = createBudget(5, 60_000);
  assert.equal(budget('install', 5), true);
  assert.equal(budget('install', 1), false);
  assert.equal(budget('other', 3), true);
});

test('quiz prefetch sends five questions at a time and unlocks each batch on its own', async () => {
  const sent = [];
  const pending = [];
  globalThis.chrome = {runtime: {sendMessage(message) {
    sent.push(message.questions.map(question => question.id));
    return new Promise(resolve => pending.push(() => resolve({
      ok: true,
      data: {answers: message.questions.map(question => ({id: question.id, choices: ['A']}))},
    })));
  }}};
  const {createQuizCache} = await import(`../src/content/quiz-cache.js?batch=${Date.now()}`);
  const cache = createQuizCache();
  const questions = Array.from({length: 7}, (_, index) => ({id: `q${index + 1}`}));
  const done = cache.prime(questions, {delayMs: 0});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent, [['q1', 'q2', 'q3', 'q4', 'q5']]);
  let sixth = false;
  const later = cache.get('q6').then(answer => { sixth = true; return answer; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sixth, false);
  pending[0]();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(sent[1], ['q6', 'q7']);
  assert.deepEqual(cache.peek('q1'), {id: 'q1', choices: ['A']});
  assert.equal(cache.peek('q6'), null);
  assert.deepEqual(await cache.get('q1'), {id: 'q1', choices: ['A']});
  assert.equal(sixth, false);
  pending[1]();
  assert.deepEqual(await later, {id: 'q6', choices: ['A']});
  await done;
});
