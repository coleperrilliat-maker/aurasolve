import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const manifest = JSON.parse(readFileSync(new URL('../extensions/aurasolve-homework/manifest.json', import.meta.url), 'utf8'));
const popup = readFileSync(new URL('../extensions/aurasolve-homework/popup.html', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../extensions/aurasolve-homework/src/background/worker.js', import.meta.url), 'utf8');
const panel = readFileSync(new URL('../extensions/aurasolve-homework/src/content/command-panel.js', import.meta.url), 'utf8');

test('AuraSolve Homework is a separate extension with only the switch', () => {
  assert.equal(manifest.name, 'AuraSolve Homework');
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.equal(manifest.background.service_worker, 'src/background/worker.js');
  assert.match(popup, /id="panel"/);
  assert.match(popup, /Homework/);
  assert.doesNotMatch(popup, /Account|Settings|Solve mode|Chat|How to use/);
  assert.match(worker, /fillPage/);
  assert.match(worker, /setCommand/);
  assert.match(panel, /Fill Full Page/);
  assert.match(panel, /Screenshot/);
  assert.match(panel, /Ask anything/);
});
