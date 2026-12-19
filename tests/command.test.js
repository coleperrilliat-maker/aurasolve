import test from 'node:test';
import assert from 'node:assert/strict';
import {localSteps, parseModelSteps, stepLabel} from '../src/shared/command.js';

test('plain page instructions become a closed list of actions', () => {
  assert.deepEqual(localSteps('Fill Full Page'), [{kind: 'fill'}]);
  assert.deepEqual(localSteps('screenshot'), [{kind: 'screenshot'}]);
  assert.deepEqual(localSteps('click next'), [{kind: 'next'}]);
  assert.deepEqual(localSteps('check my answer'), [{kind: 'check'}]);
  assert.deepEqual(localSteps('fill the page then click next'), [{kind: 'fill'}, {kind: 'next'}]);
  assert.deepEqual(localSteps('press ok'), [{kind: 'dismiss'}]);
  assert.deepEqual(localSteps('similar question'), [{kind: 'similar'}]);
  assert.deepEqual(localSteps(''), []);
  assert.deepEqual(localSteps('   '), []);
  assert.equal(localSteps('explain the hinge theorem'), null);
});

test('handing in the assignment is never a click', () => {
  const steps = localSteps('fill the page then submit the assignment');
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, 'reply');
  assert.match(steps[0].text, /hand in/i);
  assert.equal(localSteps('save best score')[0].kind, 'reply');
});

test('model plans stay inside the same actions', () => {
  assert.deepEqual(parseModelSteps('{"steps":[{"kind":"fill"},{"kind":"next"}]}'), [{kind: 'fill'}, {kind: 'next'}]);
  assert.equal(parseModelSteps('Sure {"steps":[{"kind":"reply","text":"Add 3."}]} extra')[0].text, 'Add 3.');
  assert.equal(parseModelSteps('{"steps":[{"kind":"submit"}]}'), null);
  assert.equal(parseModelSteps('{"steps":[{"kind":"reply"}]}'), null);
  assert.equal(parseModelSteps('not json'), null);
  assert.equal(stepLabel('check'), 'Pressed Check answer');
});
