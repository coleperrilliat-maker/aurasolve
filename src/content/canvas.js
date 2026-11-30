import {sendExtension} from '../shared/messaging.js';
import {matchOption, selectionLooksActive} from '../shared/form-answer.js';
import {needsFullEquation, spaceEquation, textWithEquations} from '../shared/equation-text.js';
import {asFormAnswer} from './quiz-cache.js';
import {answerFromFills, fillsFromReply, shotPrompt} from '../shared/fills.js';
import {showStatus} from '../shared/status.js';
import {bindHighlight, isShortcutKey} from '../shared/shortcut.js';

// Canvas classic quizzes. Solve this and ⌘⇧X fill the question on screen.
// Highlight still fills when Solve mode is on. Nothing scrolls the page.
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
function inFrame() {
  try { return globalThis !== globalThis.top; }
  catch { return true; }
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const busy = new WeakSet();
let lastKey = '';
let highlight = false;

const QUESTION = '.question_holder, .display_question, .question';
const nodes = new Map();

function looseQuestionRoots() {
  const roots = [];
  const radios = [...document.querySelectorAll('input[type="radio"], [role="radio"]')].filter(el => !el.closest('#aurasolve-root, nav, header, footer'));
  const groups = new Map();
  for (const radio of radios) {
    const name = radio.name || radio.getAttribute('name') || radio.closest('[role="radiogroup"]')?.id || radio.id || `radio-${groups.size}`;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(radio);
  }
  for (const group of groups.values()) {
    let root = group[0].parentElement;
    while (root && !group.every(radio => root.contains(radio))) root = root.parentElement;
    if (root && !roots.some(existing => existing === root || existing.contains(root))) {
      const nested = roots.findIndex(existing => root.contains(existing));
      if (nested >= 0) roots.splice(nested, 1, root);
      else roots.push(root);
    }
  }
  for (const field of document.querySelectorAll('textarea, select, input[type="text"], input[type="number"]')) {
    if (field.closest('#aurasolve-root, nav, header, footer') || roots.some(root => root.contains(field))) continue;
    const root = field.closest('fieldset, [role="group"], article, [data-testid*="question" i]') || field.parentElement;
    if (root && !roots.includes(root)) roots.push(root);
  }
  return roots;
}

export function questionRoots() {
  const holders = [...document.querySelectorAll('.question_holder')];
  if (holders.length) return holders;
  const named = [...document.querySelectorAll('[name^="question_"]')];
  const seen = new Set();
  const roots = [];
  for (const el of named) {
    const id = el.name?.match(/question_\d+/)?.[0];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    roots.push(el.closest('.question_holder, .display_question, .question') || el.parentElement);
  }
  const found = roots.filter(Boolean);
  return found.length ? found : looseQuestionRoots();
}

export function questionBlock(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  return el?.closest?.('.question_holder') || el?.closest?.(QUESTION) || null;
}

function choiceText(input) {
  const ids = String(input.getAttribute?.('aria-labelledby') || '').split(/\s+/).filter(Boolean);
  if (ids.length && input.ownerDocument?.getElementById) {
    const text = clean(ids.map(id => input.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(' '));
    if (text) return text;
  }
  const label = input.id && input.ownerDocument?.querySelector ? input.ownerDocument.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
  const marked = input.closest?.('label')?.querySelector?.('.answer_label');
  return clean(label?.innerText || marked?.textContent || input.closest('.answer, .answer_group')?.innerText || input.getAttribute('aria-label') || '');
}

function selectOptions(select) {
  return [...select.options].map(option => clean(option.text || option.value)).filter(value => value && !/^(select|\[ select \]|\[ choose \])$/i.test(value));
}

function sideText(node, select) {
  if (!node || node === select || node.contains?.(select)) return '';
  if (node.querySelector?.('select, input, textarea')) return '';
  return clean(textWithEquations(node) || node.textContent);
}

// Canvas matching puts the left item beside the dropdown, not in the question
// sentence. The label has to be that item or every row looks the same.
export function premiseText(select) {
  if (select.id && select.ownerDocument?.querySelector) {
    const labeled = clean(select.ownerDocument.querySelector(`label[for="${CSS.escape(select.id)}"]`)?.textContent || '');
    if (labeled) return labeled;
  }
  const ids = String(select.getAttribute?.('aria-labelledby') || '').split(/\s+/).filter(Boolean);
  if (ids.length && select.ownerDocument?.getElementById) {
    const text = clean(ids.map(id => select.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(' '));
    if (text) return text;
  }
  const row = select.closest?.('tr, .answer_match, fieldset, li');
  if (row) {
    const left = [...row.querySelectorAll('.answer_match_left, .matching_answer_text, .answer_text, legend, td, th')].map(node => sideText(node, select)).find(Boolean);
    if (left) return left;
  }
  const answer = select.closest?.('.answer');
  if (answer && answer.querySelectorAll('select').length === 1) {
    const left = [...answer.querySelectorAll('.answer_match_left, .matching_answer_text, .answer_text, legend')].map(node => sideText(node, select)).find(Boolean);
    if (left) return left;
  }
  return '';
}

function siblingText(select) {
  let text = '';
  let node = select.previousSibling;
  for (let hops = 0; node && hops < 4 && text.length < 160; hops++, node = node.previousSibling) text = `${node.textContent || ''}${text}`;
  return clean(text);
}

function selectLabel(select, index) {
  return premiseText(select) || siblingText(select) || clean(select.getAttribute('aria-label')) || `Item ${index + 1}`;
}

function matchingQuestion(selects) {
  const lists = selects.map(selectOptions);
  if (lists.length < 2 || lists.some(list => list.length < 2)) return false;
  const key = list => list.join('\n');
  return lists.every(list => key(list) === key(lists[0]));
}

function answerField(el) {
  if (!el || el.disabled) return false;
  if (el.classList?.contains('textarea_question_text') || el.classList?.contains('textarea_text_after_answers')) return false;
  if (el.closest?.('[hidden]')) return false;
  if (typeof getComputedStyle === 'function') {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

function textFields(root) {
  // Short-answer boxes live inside .answers. Skip the hidden quiz editor
  // and a text field sitting in a multiple-choice row.
  return [...root.querySelectorAll('input.question_input, input[type="text"], input[type="number"], input:not([type]), textarea')].filter(el => {
    const type = String(el.type || '').toLowerCase();
    if (['radio', 'checkbox', 'hidden', 'button', 'submit', 'file', 'image'].includes(type)) return false;
    if (!answerField(el)) return false;
    const choice = el.closest('.answer');
    if (choice?.querySelector('input[type="radio"], input[type="checkbox"]')) return false;
    return true;
  });
}

function focusedControl(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  const row = el?.closest?.('.answer');
  if (!row || row.querySelector('input[type="radio"], input[type="checkbox"]')) return null;
  const selects = [...row.querySelectorAll('select')].filter(answerField);
  const texts = textFields(row);
  if (selects.length === 1 && !texts.length) return selects[0];
  if (texts.length === 1 && !selects.length) return texts[0];
  return null;
}

function questionImages(root) {
  const boxes = [root.querySelector('.question_text'), root.querySelector('.answers')].filter(Boolean);
  if (!boxes.length) boxes.push(root);
  const box = {querySelectorAll: selector => boxes.flatMap(item => [...item.querySelectorAll(selector)])};
  const seen = new Set();
  const images = [];
  for (const img of box.querySelectorAll('img')) {
    const src = img.currentSrc || img.src || '';
    if (!/^https?:/i.test(src) || seen.has(src) || images.length >= 4) continue;
    if (img.naturalWidth && img.naturalWidth < 12 && img.naturalHeight < 12) continue;
    seen.add(src);
    images.push({label: images.length ? `Figure ${images.length + 1}` : 'Figure', src});
  }
  return images;
}

export function readCanvas(root) {
  const box = root.querySelector('.question_text');
  const title = (clean(box ? textWithEquations(box) : '') || clean(root.innerText)).slice(0, 4000);
  if (!title) return null;
  const usable = el => el && el.type !== 'hidden' && !el.closest('[hidden]');
  const radios = [...root.querySelectorAll('input[type="radio"]')].filter(usable);
  const ariaRadios = radios.length ? [] : [...root.querySelectorAll('[role="radio"]')].filter(el => el.getAttribute('aria-disabled') !== 'true');
  const boxes = [...root.querySelectorAll('input[type="checkbox"]')].filter(usable);
  const selects = [...root.querySelectorAll('select')].filter(el => usable(el) && selectOptions(el).length);
  const texts = textFields(root);
  const rect = root.getBoundingClientRect();
  const base = {
    title,
    description: '',
    fullTab: inFrame(),
    rect: {x: Math.max(0, rect.left), y: Math.max(0, rect.top), width: Math.max(40, rect.width), height: Math.max(40, rect.height)},
    devicePixelRatio: globalThis.devicePixelRatio || 1,
    images: questionImages(root),
    rows: [],
  };
  const choices = radios.length ? radios : ariaRadios;
  if (choices.length) return {...base, kind: 'radio', options: choices.map(choiceText), controls: choices};
  if (boxes.length) return {...base, kind: 'checkbox', options: boxes.map(choiceText), controls: boxes};
  if (selects.length) return {...base, kind: 'dropdown', options: [], controls: selects};
  if (texts.length) return {...base, kind: texts.some(el => el.tagName === 'TEXTAREA') && texts.length === 1 ? 'paragraph' : 'text', options: [], controls: texts};
  return null;
}

function typeInto(el, value) {
  el.focus({preventScroll: true});
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
  setter ? setter.call(el, value) : (el.value = value);
  el.dispatchEvent(new Event('input', {bubbles: true}));
  el.dispatchEvent(new Event('change', {bubbles: true}));
  el.blur();
}

function setChecked(input, on) {
  const checked = input.checked === true || input.getAttribute?.('aria-checked') === 'true';
  if (checked === on) return;
  input.click();
  if (typeof input.checked === 'boolean' && input.checked !== on) {
    input.checked = on;
    input.dispatchEvent(new Event('input', {bubbles: true}));
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }
}

function showNote(root, text) {
  if (!root) return;
  let note = root.querySelector(':scope > .aurasolve-note');
  if (!text) { note?.remove(); return; }
  if (!note) {
    note = document.createElement('div');
    note.className = 'aurasolve-note';
    note.setAttribute('role', 'status');
    note.style.cssText = 'margin:8px 0 0;font:13px/1.35 Inter,sans-serif';
    root.append(note);
  }
  note.style.color = text === 'Reading this question…' ? '#444' : '#9f1239';
  note.textContent = text;
}

function chooseSelect(select, wanted) {
  const options = [...select.options];
  const labels = options.map(option => clean(option.text || option.value));
  const pick = matchOption(labels, wanted);
  const option = options.find((item, index) => labels[index] === pick);
  if (!option) throw new Error('AuraSolve couldn\'t match its answer to a dropdown.');
  select.value = option.value;
  select.dispatchEvent(new Event('input', {bubbles: true}));
  select.dispatchEvent(new Event('change', {bubbles: true}));
}

async function solveOne(question) {
  const data = await sendExtension({
    type: 'shotSolve',
    question: {
      rect: question.rect,
      devicePixelRatio: question.devicePixelRatio,
      fullTab: question.fullTab,
      prompt: shotPrompt(question),
    },
  });
  const answer = answerFromFills(question, fillsFromReply(data.reply));
  const filled = answer.choices.length || String(answer.text || '').trim() || answer.blanks.length;
  if (!filled) throw new Error('AuraSolve didn\'t return an answer.');
  return answer;
}

function pack(id, read) {
  if (read.kind === 'dropdown' && read.controls.length) {
    const matching = matchingQuestion(read.controls);
    const title = matching
      ? `${read.title}\nMatching: each blank label is the left item. Put the matching right item in that blank, copied from its options. Use each option at most once. Extra options are distractors.`
      : read.title;
    return {id, kind: 'dropdowns', title, options: [], images: read.images, blanks: read.controls.map((select, index) => ({label: selectLabel(select, index), options: selectOptions(select)}))};
  }
  if (read.kind === 'text' || read.kind === 'paragraph') {
    const label = needsFullEquation(read.title) ? 'Full equation' : 'Answer';
    return {id, kind: read.kind, title: read.title, options: [], images: read.images, blanks: read.controls.map((_, index) => ({label: read.controls.length === 1 ? label : `Blank ${index + 1}`, options: []}))};
  }
  return {id, kind: read.kind, title: read.title, options: read.options || [], blanks: []};
}

function questionKey(root, index) {
  const named = root.querySelector?.('[id^="question_"]')?.id
    || root.querySelector?.('[name^="question_"]')?.name?.match(/question_\d+/)?.[0];
  return named || root.id || `c${index}`;
}

function collect() {
  nodes.clear();
  const payload = [];
  questionRoots().forEach((root, index) => {
    const read = readCanvas(root);
    if (!read) return;
    const id = questionKey(root, index);
    nodes.set(id, root);
    payload.push(pack(id, read));
  });
  return payload;
}

// The solved answer and the exact control to click, kept until the question
// text changes. Highlighting only plays this back.
const plans = new Map();

function fingerprint(read) {
  const fields = read.controls.map(el => {
    if (String(el.tagName).toUpperCase() === 'SELECT') return `${premiseText(el)}:${selectOptions(el).join('|')}`;
    if (el.type === 'radio' || el.type === 'checkbox') return choiceText(el);
    return 'text';
  });
  return `${read.kind}\0${read.title}\0${fields.join('\n')}`;
}

function clicksFor(read, answer) {
  const form = asFormAnswer(answer);
  const clicks = [];
  if (read.kind === 'radio' || read.kind === 'checkbox') {
    const labels = read.controls.map(choiceText);
    const wanted = new Set((form.choices || []).map(choice => matchOption(labels, choice)).filter(Boolean));
    const pick = read.kind === 'radio' ? matchOption(labels, form.choices[0]) : null;
    if (read.kind === 'radio' && !pick) return null;
    if (read.kind === 'checkbox' && !wanted.size) return null;
    read.controls.forEach((el, index) => clicks.push({el, op: 'check', on: read.kind === 'radio' ? labels[index] === pick : wanted.has(labels[index])}));
  } else if (read.kind === 'dropdown') {
    read.controls.forEach((select, index) => {
      const options = [...select.options];
      const labels = options.map(option => clean(option.text || option.value));
      const picked = form.blanks[index] || (read.controls.length === 1 ? form.choices[0] : '');
      const match = matchOption(labels, picked);
      const option = options.find((item, optionIndex) => labels[optionIndex] === match);
      if (!option) return;
      clicks.push({el: select, op: 'select', value: option.value});
    });
    if (clicks.length !== read.controls.length) return null;
  } else {
    read.controls.forEach((el, index) => {
      const text = form.blanks[index] || (index === 0 ? (form.text || form.choices[0]) : '');
      if (!clean(text)) return;
      clicks.push({el, op: 'type', value: /=/.test(text) ? spaceEquation(text) : String(text).trim()});
    });
    if (clicks.length !== read.controls.length) return null;
  }
  return clicks.length ? {fingerprint: fingerprint(read), clicks} : null;
}

function storePlan(id, root, answer) {
  const read = readCanvas(root);
  const plan = read && clicksFor(read, answer);
  if (!plan) return false;
  plans.set(id, plan);
  return true;
}

function applyClick(click) {
  if (!click.el?.isConnected) return false;
  if (click.op === 'check') setChecked(click.el, click.on);
  else if (click.op === 'select') {
    click.el.value = click.value;
    click.el.dispatchEvent(new Event('input', {bubbles: true}));
    click.el.dispatchEvent(new Event('change', {bubbles: true}));
  } else if (click.op === 'type') typeInto(click.el, click.value);
  return true;
}

function release(root, focus) {
  const id = idFor(root);
  const plan = id && plans.get(id);
  const read = readCanvas(root);
  if (!plan || !read || plan.fingerprint !== fingerprint(read)) return false;
  const clicks = focus ? plan.clicks.filter(click => click.el === focus) : plan.clicks;
  if (!clicks.length || clicks.some(click => !click.el?.isConnected)) return false;
  clicks.forEach(applyClick);
  return true;
}

function rememberFilled(root) {
  const id = idFor(root);
  const read = readCanvas(root);
  if (!id || !read) return;
  const clicks = read.controls.map(el => {
    if (read.kind === 'radio' || read.kind === 'checkbox') return {el, op: 'check', on: Boolean(el.checked)};
    if (read.kind === 'dropdown') return {el, op: 'select', value: el.value};
    return {el, op: 'type', value: el.value};
  });
  plans.set(id, {fingerprint: fingerprint(read), clicks});
}

function prime() {}

function cancelPrime() {
  plans.clear();
}

function idFor(root) {
  for (const [id, node] of nodes) if (node === root) return id;
  const index = questionRoots().indexOf(root);
  return index >= 0 ? questionKey(root, index) : null;
}

async function answer(root, focus) {
  if (release(root, focus)) return {ok: true, title: clean(root.querySelector('.question_text')?.innerText).slice(0, 80)};
  if (busy.has(root)) return {ok: false, error: 'Already filling this question.'};
  busy.add(root);
  const title = clean(root.querySelector('.question_text')?.innerText).slice(0, 80);
  try {
    const read = readCanvas(root);
    if (!read) {
      lastKey = '';
      showStatus('This question can\'t be filled from here.');
      return {ok: false, error: 'This question can\'t be filled from here.'};
    }
    const readControls = read.controls;
    const only = focus && readControls.includes(focus) ? focus : null;
    const controls = only ? [only] : readControls;
    const {controls: _controls, ...question} = read;
    const id = idFor(root) || questionKey(root, questionRoots().indexOf(root));
    showNote(root, 'Reading this question…');
    showStatus('Reading this question…');
    const packed = pack(id, read);
    const cached = await solveOne({
      ...packed,
      kind: read.kind,
      options: read.options || [],
      rect: read.rect,
      devicePixelRatio: read.devicePixelRatio,
      fullTab: read.fullTab,
    });
    if (storePlan(id, root, cached) && release(root, focus)) {
      showNote(root, '');
      showStatus('');
      getSelection()?.removeAllRanges();
      return {ok: true, title: title || clean(read.title).slice(0, 80)};
    }
    if (question.kind === 'radio' || question.kind === 'checkbox') {
      const result = cached ? asFormAnswer(cached) : await solveOne(question);
      const choices = Array.isArray(result.choices) ? result.choices : [];
      const labels = controls.map(choiceText);
      if (question.kind === 'radio') {
        const pick = matchOption(labels, choices[0]);
        const target = controls.find((el, index) => labels[index] === pick);
        if (!target) throw new Error('AuraSolve couldn\'t match its answer to a choice.');
        setChecked(target, true);
      } else {
        const wanted = new Set(choices.map(choice => matchOption(labels, choice)).filter(Boolean));
        if (!wanted.size) throw new Error('AuraSolve couldn\'t match its answer to a choice.');
        controls.forEach((el, index) => setChecked(el, wanted.has(labels[index])));
      }
    } else if (question.kind === 'dropdown') {
      let blanks = Array.isArray(cached?.blanks) ? cached.blanks : [];
      const matching = matchingQuestion(controls);
      for (let index = 0; index < controls.length; index++) {
        const select = controls[index];
        const at = readControls.indexOf(select);
        const options = selectOptions(select);
        const picked = blanks[at] || (!only && controls.length === 1 ? cached?.choices?.[0] : '');
        const used = controls.slice(0, index).map(earlier => clean(blanks[readControls.indexOf(earlier)])).filter(Boolean);
        const result = picked ? {choices: [picked]} : await solveOne({
          ...question,
          kind: 'dropdown',
          title: matching
            ? `${question.title}\nMatching row "${selectLabel(select, at)}". Choose one option and do not repeat: ${used.join(', ') || 'none yet'}.`
            : `${question.title}\nFill only this dropdown: ${selectLabel(select, at)}`,
          options: matching ? options.filter(option => !used.includes(option)) : options,
        });
        chooseSelect(select, result.choices?.[0]);
        blanks[at] = result.choices?.[0] || picked;
        await pause(40);
      }
    } else {
      const blanks = cached?.blanks || [];
      for (let index = 0; index < controls.length; index++) {
        const at = readControls.indexOf(controls[index]);
        const cachedText = blanks[at] || (at === 0 ? (cached?.text || cached?.choices?.[0]) : '');
        const written = String(cachedText || '').trim();
        if (!written) throw new Error('AuraSolve didn\'t return an answer.');
        typeInto(controls[index], /=/.test(written) ? spaceEquation(written) : written);
      }
    }
    rememberFilled(root);
    showNote(root, '');
    showStatus('');
    getSelection()?.removeAllRanges();
    return {ok: true, title: title || clean(read.title).slice(0, 80)};
  } catch (error) {
    lastKey = '';
    showNote(root, error.message || 'AuraSolve could not fill this question.');
    showStatus(error.message || 'AuraSolve could not fill this question.');
    console.warn('AuraSolve:', error.message);
    return {ok: false, error: error.message || 'Couldn\'t fill this question.', title};
  } finally {
    busy.delete(root);
  }
}

function selectionTarget() {
  const selection = getSelection();
  if (!selectionLooksActive(selection)) return null;
  const node = selection.anchorNode;
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  if (!el || el.closest('input, textarea, select')) return null;
  const root = questionBlock(node);
  if (!root || !root.contains(selection.anchorNode) || !root.contains(selection.focusNode)) return null;
  const focus = focusedControl(node);
  const key = `${questionKey(root, questionRoots().indexOf(root))}\0${focus?.id || ''}`;
  return {root, focus, key};
}

function firstRealOption(select) {
  return [...select.options].find(option => {
    const label = clean(option.text || option.value);
    return label && !/^(select|\[ select \]|\[ choose \])$/i.test(label);
  }) || null;
}

// Highlight test: no model call. Mark the first choice, or the written box.
function markFirst(root) {
  const read = readCanvas(root);
  if (!read?.controls?.length) {
    showStatus('This question can\'t be filled from here.');
    return;
  }
  if (read.kind === 'radio' || read.kind === 'checkbox') setChecked(read.controls[0], true);
  else if (read.kind === 'dropdown') {
    for (const select of read.controls) {
      const option = firstRealOption(select);
      if (!option) continue;
      select.value = option.value;
      select.dispatchEvent(new Event('input', {bubbles: true}));
      select.dispatchEvent(new Event('change', {bubbles: true}));
    }
  } else {
    const field = read.controls[0];
    field.click();
    typeInto(field, '1');
  }
  showStatus('');
  getSelection()?.removeAllRanges();
}

function onSelect() {}

export function startCanvas() {
  globalThis.__auraCanvasStop?.();
  let href = location.href;
  const drop = () => {
    if (location.href === href) return;
    href = location.href;
    highlight = false;
    cancelPrime();
  };
  bindHighlight(on => {
    highlight = on;
    if (highlight) prime();
    else { cancelPrime(); showStatus(''); }
  });
  const onMessage = message => {
    if (message?.type !== 'highlightChanged') return;
    highlight = Boolean(message.on);
    if (highlight) prime();
    else { cancelPrime(); showStatus(''); }
  };
  sendExtension({type: 'highlightHere'}).then(data => {
    highlight = Boolean(data?.on);
    if (highlight) prime();
  }).catch(() => {});
  window.addEventListener('hashchange', drop);
  window.addEventListener('popstate', drop);
  const keyup = event => { if (isShortcutKey(event)) return; if (event.key === 'Shift' || event.shiftKey) onSelect(); };
  document.addEventListener('mouseup', onSelect, true);
  document.addEventListener('pointerup', onSelect, true);
  document.addEventListener('keyup', keyup, true);
  try { chrome.runtime.onMessage.addListener(onMessage); } catch {}
  globalThis.__auraCanvasStop = () => {
    cancelPrime();
    document.removeEventListener('mouseup', onSelect, true);
    document.removeEventListener('pointerup', onSelect, true);
    document.removeEventListener('keyup', keyup, true);
    showStatus('');
    window.removeEventListener('hashchange', drop);
    window.removeEventListener('popstate', drop);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch {}
  };
}
