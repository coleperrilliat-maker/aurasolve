import test from 'node:test';
import assert from 'node:assert/strict';
import {answerFromFills, fillsFromReply, shotPrompt} from '../src/shared/fills.js';

test('screenshot replies keep only the Fill lines', () => {
  const reply = 'Fill:\n0\ny = 2x - 16\nSteps:\n- slope is 2\n- intercept is -16\n';
  assert.deepEqual(fillsFromReply(reply), ['0', 'y = 2x - 16']);
});

test('a copied choice becomes the click, and the same lines fill each blank', () => {
  const radio = answerFromFills({kind: 'radio', options: ['0', 'undefined', '-16']}, ['0']);
  assert.deepEqual(radio.choices, ['0']);
  const matching = answerFromFills({kind: 'dropdown', options: []}, ['up', 'down']);
  assert.deepEqual(matching.blanks, ['up', 'down']);
  assert.match(shotPrompt({kind: 'dropdown', blanks: [{label: 'slope', options: ['up', 'down']}]}), /Blank 1 \(slope\): up \| down/);
});
