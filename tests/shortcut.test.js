import test from 'node:test';
import assert from 'node:assert/strict';
import {isSolveShortcut, isShortcutKey} from '../src/shared/shortcut.js';

const press = extra => ({key: 'x', code: 'KeyX', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, repeat: false, ...extra});

test('Cmd+Shift+X and Ctrl+Shift+X toggle solve mode', () => {
  assert.equal(isSolveShortcut(press({metaKey: true, shiftKey: true, key: 'X'})), true);
  assert.equal(isSolveShortcut(press({ctrlKey: true, shiftKey: true})), true);
  assert.equal(isSolveShortcut(press({metaKey: true, shiftKey: true, key: '≈', code: 'KeyX'})), true);
  assert.equal(isSolveShortcut(press({metaKey: true})), false);
  assert.equal(isSolveShortcut(press({shiftKey: true})), false);
  assert.equal(isSolveShortcut(press({metaKey: true, shiftKey: true, altKey: true})), false);
  assert.equal(isSolveShortcut(press({metaKey: true, shiftKey: true, repeat: true})), false);
  assert.equal(isShortcutKey(press({key: 'X'})), true);
  assert.equal(isShortcutKey(press({key: 'Shift', code: 'ShiftLeft'})), false);
});
