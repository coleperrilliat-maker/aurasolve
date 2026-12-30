import {sendExtension} from '../shared/messaging.js';
import {questionRoot,snapshot,visible} from './detection.js';
import {bindHighlight, isShortcutKey} from '../shared/shortcut.js';
import {showStatus} from '../shared/status.js';

export function promptBox(root) {
  const named=root.querySelector('#top, [id$="_top"], [data-testid="question-text"], .question-text');
  if(named && visible(named))return named;
  // Split Pearson layouts may give their prompt panel a generated ID. Find
  // the smallest visible prose block, excluding the diagram and answer inputs.
  const blocks=[...root.querySelectorAll('p,div')].filter(el=>visible(el) &&
    !el.closest('#aurasolve-root') && !el.querySelector('input,select,textarea,svg,canvas,img,iframe') &&
    (el.textContent || '').trim().length>=35);
  const leaves=blocks.filter(el=>!blocks.some(child=>child!==el && el.contains(child)));
  return leaves[0] || root;
}

const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"], .mq-editable-field, .mathquill-editable, span.eqEditor, [data-aura-editor], #aurasolve-root';
const CHROME_SELECTOR = 'button, a, nav, [role="navigation"], [role="menubar"]';
const QUESTION_CONTROL_SELECTOR = [
  'input:not([type="hidden"])',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="slider"]',
  '[aria-haspopup="listbox"]',
  '.mq-editable-field',
  '.mathquill-editable',
  'span.eqEditor',
  '.acctable .inputcell',
  '.dijitSelect',
  '.xlFillin',
  '[data-aura-editor]',
  '[data-aura-graph]',
  '[data-aura-draggable]',
  '[draggable="true"]',
  '.dojoDndItem',
  'canvas',
].join(', ');

export function createUI() {
  // MyMathLab / Pearson uses highlight-to-solve (same as Google Forms & Canvas)
  // with no floating on-page Fill/Screenshot overlay buttons.
  globalThis.__auraUIStop?.();
  document.getElementById('aurasolve-root')?.remove();

  let running = false;
  let armed = Boolean(globalThis.__auraHighlight);
  let lastHandled = null;
  let selectionVersion = 0;
  let restoringSelection = false;
  let restoreTimer = null;
  let statusTimer = null;

  const flashStatus = (text, clearAfterMs = 0) => {
    clearTimeout(statusTimer);
    statusTimer = null;
    showStatus(text);
    if (text && clearAfterMs > 0) {
      statusTimer = setTimeout(() => { statusTimer = null; showStatus(''); }, clearAfterMs);
    }
  };

  globalThis.__auraStatus = flashStatus;

  const captureSelection = selection => {
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    try {
      const range = selection.getRangeAt(0).cloneRange();
      const text = selection.toString();
      if (!text.trim()) return null;
      return {
        range,
        startContainer: range.startContainer,
        startOffset: range.startOffset,
        endContainer: range.endContainer,
        endOffset: range.endOffset,
        text,
        hash: currentHash(),
      };
    } catch { return null; }
  };

  const sameSelection = (a, b) => Boolean(
    a && b &&
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset &&
    a.text === b.text &&
    a.hash === b.hash,
  );

  const restoreSelection = saved => {
    if (!saved?.range || !saved.startContainer?.isConnected || !saved.endContainer?.isConnected) return;
    try {
      const selection = getSelection();
      if (!selection) return;
      clearTimeout(restoreTimer);
      restoringSelection = true;
      selection.removeAllRanges();
      selection.addRange(saved.range);
    } catch {} finally {
      clearTimeout(restoreTimer);
      restoreTimer = setTimeout(() => { restoringSelection = false; }, 50);
    }
  };

  const withPreservedSelection = async (saved, expectedVersion, fn) => {
    const shouldRestore = Boolean(saved?.range && selectionVersion === expectedVersion);
    if (shouldRestore) {
      clearTimeout(restoreTimer);
      restoringSelection = true;
    }
    try {
      return await fn();
    } finally {
      if (shouldRestore) restoreSelection(saved);
    }
  };

  function currentHash() {
    try { return snapshot().hash || ''; } catch { return ''; }
  }

  function hasQuestionContext() {
    if (window !== window.top) return true;
    try { if (snapshot().fields.length) return true; } catch {}
    const root = questionRoot();
    if (root && [...root.querySelectorAll(QUESTION_CONTROL_SELECTOR)].some(visible)) return true;
    if ([...document.querySelectorAll(QUESTION_CONTROL_SELECTOR)].some(visible)) return true;
    // Top Pearson shell frames often host the active question player inside a large iframe.
    return [...document.querySelectorAll('iframe')].some(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 300 && rect.height > 200;
    });
  }

  async function fill(savedSelection, expectedVersion) {
    if (running) return;
    running = true;
    flashStatus('Reading this question…');
    try {
      await withPreservedSelection(savedSelection, expectedVersion, async () => {
        const result = await sendExtension({type: 'solve', mode: 'field'});
        if (!result?.solution?.supported || !result.solution.actions?.length || !result.planId) {
          throw new Error(result?.solution?.limitation || 'Could not fill this answer.');
        }
        await sendExtension({type: 'apply', planId: result.planId, fillOnly: true});
      });
      flashStatus('');
    } catch (error) {
      lastHandled = null;
      const msg = error?.message || 'Could not fill this question.';
      if (error?.code === 'paywall') flashStatus('');
      else flashStatus(msg, 4500);
      console.warn('AuraSolve:', msg);
    } finally {
      running = false;
    }
  }

  // ⌘⇧X / Ctrl+Shift+X (or the popup toggle) enables Solve mode across all frames.
  bindHighlight(on => {
    armed = Boolean(on);
    if (!armed) flashStatus('');
  });
  sendExtension({type: 'highlightHere'}).then(data => {
    if (globalThis.__auraHighlight === undefined) armed = Boolean(data?.on);
  }).catch(() => {});
  const onMessage = message => {
    if (message?.type !== 'highlightChanged') return;
    armed = Boolean(message.on);
    if (!armed) flashStatus('');
  };
  try { chrome.runtime.onMessage.addListener(onMessage); } catch {}

  function onPick() {
    if (!(armed || globalThis.__auraHighlight) || running) return;
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const current = captureSelection(selection);
    if (!current || sameSelection(current, lastHandled)) return;
    const nodeEl = n => (n?.nodeType === 1 ? n : n?.parentElement);
    const anchorEl = nodeEl(selection.anchorNode);
    const focusEl = nodeEl(selection.focusNode);
    const commonEl = nodeEl(selection.getRangeAt(0).commonAncestorContainer);
    const target = anchorEl || focusEl || commonEl;
    if (!target) return;
    // Skip only if the user is selecting text inside an answer input box they're editing,
    // not when a highlight across a question sentence brushes an inline math blank.
    if (anchorEl?.closest?.(EDITABLE_SELECTOR) && focusEl?.closest?.(EDITABLE_SELECTOR)) return;
    if (anchorEl?.closest?.(CHROME_SELECTOR) && focusEl?.closest?.(CHROME_SELECTOR)) return;
    // bootstrap.js already answers multiple choice it can tie to this highlight.
    if (globalThis.__auraSiteClaimed?.()) return;
    if (!hasQuestionContext()) return;
    lastHandled = current;
    const version = selectionVersion;
    fill(current, version);
  }

  const onSelectionChange = () => {
    if (restoringSelection) return;
    selectionVersion++;
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) lastHandled = null;
  };
  const resetHandled = () => { lastHandled = null; };
  const onPointerUp = () => setTimeout(onPick, 0);
  const onKeyUp = event => {
    if (Date.now() - (globalThis.__auraLastShortcut || 0) < 400) return;
    if (isShortcutKey(event)) return;
    if (event.key === 'Shift' || event.shiftKey) setTimeout(onPick, 0);
  };

  document.addEventListener('selectionchange', onSelectionChange, true);
  window.addEventListener('hashchange', resetHandled);
  window.addEventListener('popstate', resetHandled);
  document.addEventListener('mouseup', onPick, true);
  document.addEventListener('pointerup', onPointerUp, true);
  document.addEventListener('keyup', onKeyUp, true);

  globalThis.__auraUIStop = () => {
    clearTimeout(restoreTimer);
    clearTimeout(statusTimer);
    showStatus('');
    document.removeEventListener('selectionchange', onSelectionChange, true);
    window.removeEventListener('hashchange', resetHandled);
    window.removeEventListener('popstate', resetHandled);
    document.removeEventListener('mouseup', onPick, true);
    document.removeEventListener('pointerup', onPointerUp, true);
    document.removeEventListener('keyup', onKeyUp, true);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch {}
  };

  return {
    open: () => {},
    veil: () => {},
    refresh: async () => {},
  };
}
