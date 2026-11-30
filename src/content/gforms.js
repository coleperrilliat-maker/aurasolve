import {sendExtension} from '../shared/messaging.js';
import {matchOption, selectionLooksActive, classifyFormControls, parseFormDate, parseFormTime} from '../shared/form-answer.js';
import {answerFromFills, fillsFromReply, shotPrompt} from '../shared/fills.js';
import {showStatus} from '../shared/status.js';
import {bindHighlight, isShortcutKey} from '../shared/shortcut.js';

// Google Forms: highlight anything in a question (even a space between words)
// and AuraSolve answers that whole question. No on-page button.
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const busy = new WeakSet();
const saved = new Map();
let lastKey = '';

function inFrame() {
  try { return globalThis !== globalThis.top; }
  catch { return true; }
}

function optionLabel(el) {
  return clean(el.dataset.value ?? el.dataset.answerValue ?? el.getAttribute('aria-label') ?? el.innerText);
}

const TEXT_FIELD = 'input[type="text"], input[type="email"], input[type="number"], input[type="url"], input:not([type])';

// Checkbox choices are their own nested role="listitem", so the question is
// the nearest listitem that has a heading, not simply the closest one.
export function questionItem(node) {
  let el = node?.nodeType === 1 ? node : node?.parentElement;
  let found = null;
  while (el) {
    const item = el.closest?.('.Qr7Oae, [role="listitem"]');
    if (!item) break;
    found = found || item;
    if (item.querySelector('[role="heading"]')) return item;
    el = item.parentElement;
  }
  return found;
}

function rowLabel(group, index) {
  return clean(group.getAttribute('aria-label') || group.querySelector('[role="presentation"], div')?.innerText) || `Row ${index + 1}`;
}

function gridGroups(item) {
  const radios = [...item.querySelectorAll('[role="radiogroup"]')];
  if (radios.length > 1) return {multi: false, groups: radios, control: '[role="radio"]'};
  const boxes = [...item.querySelectorAll('[role="group"]')].filter(group => group.querySelector('[role="checkbox"]'));
  if (boxes.length > 1) return {multi: true, groups: boxes, control: '[role="checkbox"]'};
  return null;
}

function dateFields(item) {
  const native = item.querySelector('input[type="date"]');
  const part = pattern => [...item.querySelectorAll('input')].find(el => pattern.test(el.getAttribute('aria-label') || ''));
  return {native, month: part(/month/i), day: part(/day/i), year: part(/year/i)};
}

function timeFields(item) {
  const part = pattern => [...item.querySelectorAll('input')].find(el => pattern.test(el.getAttribute('aria-label') || ''));
  return {native: item.querySelector('input[type="time"]'), hour: part(/hour/i), minute: part(/minute/i), meridiem: item.querySelector('[role="listbox"]')};
}

function questionImages(item) {
  const seen = new Set(), out = [];
  let count = 0;
  for (const img of item.querySelectorAll('img')) {
    const src = img.currentSrc || img.src || img.dataset.src || '';
    if (!/^https?:/.test(src) || seen.has(src) || out.length >= 10) continue;
    if (img.naturalWidth && img.naturalWidth < 16 && img.naturalHeight < 16) continue;
    seen.add(src);
    const control = img.closest('label')?.querySelector('[role="radio"], [role="checkbox"]');
    out.push({label: control ? `Picture for option "${optionLabel(control)}"` : `Question image ${++count}`, src});
  }
  return out;
}

export function readQuestion(item) {
  const title = clean(item.querySelector('[role="heading"] .M7eMe, [role="heading"]')?.innerText).replace(/\s*\*$/, '');
  const description = clean(item.querySelector('[role="heading"]')?.parentElement?.nextElementSibling?.innerText);
  const radios = [...item.querySelectorAll('[role="radio"]')];
  const boxes = [...item.querySelectorAll('[role="checkbox"]')];
  const listbox = item.querySelector('[role="listbox"]');
  const date = dateFields(item);
  const time = timeFields(item);
  const isDate = Boolean(date.native || (date.month && date.day) || (date.year && date.month));
  const isTime = Boolean(time.native || (time.hour && time.minute));
  const text = item.querySelector(TEXT_FIELD);
  const area = item.querySelector('textarea');
  const grid = gridGroups(item);
  const images = questionImages(item);
  const classified = classifyFormControls({
    title,
    radios: radios.map(optionLabel),
    boxes: boxes.map(optionLabel),
    listbox: listbox && !isTime ? [...listbox.querySelectorAll('[role="option"]')].map(el => clean(el.dataset.value)).filter(Boolean) : [],
    text: Boolean(text),
    area: Boolean(area),
    radiogroups: item.querySelectorAll('[role="radiogroup"]').length,
    grid: grid && {multi: grid.multi, rows: grid.groups.map(rowLabel), columns: [...grid.groups[0].querySelectorAll(grid.control)].map(optionLabel)},
    date: isDate,
    time: isTime,
    images: images.length,
  });
  if (!classified) return null;
  const {kind, options, rows} = classified;
  const rect = item.getBoundingClientRect();
  // Never read window.top geometry here. In a cross-origin LMS iframe that
  // throws a SecurityError and used to abort every highlight.
  return {
    kind, title: classified.title, description, options, rows, images,
    hasImage: true,
    // LMS embeds are always iframes; send the whole tab so the crop can't miss.
    fullTab: inFrame(),
    rect: {
      x: Math.max(0, rect.left),
      y: Math.max(0, rect.top),
      width: Math.max(40, Math.min(innerWidth, rect.right) - Math.max(0, rect.left)),
      height: Math.max(40, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)),
    },
    devicePixelRatio,
  };
}

function pointOf(el) {
  const rect = el.getBoundingClientRect();
  return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
}

async function press(el) {
  const point = pointOf(el);
  if (point.x < 0 || point.y < 0) return;
  await sendExtension({type: 'pressPoint', point});
}

async function choose(el, wantedOn = true) {
  const on = () => el.getAttribute('aria-checked') === 'true';
  if (on() === wantedOn) return;
  el.click();
  await pause(30);
  if (on() === wantedOn) return;
  await press(el);
  await pause(80);
  if (on() !== wantedOn) throw new Error('AuraSolve couldn\'t select that choice.');
}

function typeInto(el, value) {
  el.focus({preventScroll: true});
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
  setter ? setter.call(el, value) : (el.value = value);
  el.dispatchEvent(new Event('input', {bubbles: true}));
  el.dispatchEvent(new Event('change', {bubbles: true}));
  el.blur();
}

async function fill(item, question, answer) {
  const choices = Array.isArray(answer?.choices) ? answer.choices : [];
  if (question.kind === 'radio') {
    const radios = [...item.querySelectorAll('[role="radio"]')];
    const labels = radios.map(optionLabel);
    const pick = matchOption(labels, choices[0]);
    const target = radios.find((el, index) => labels[index] === pick);
    if (!target) throw new Error('AuraSolve couldn\'t match its answer to a choice.');
    await choose(target, true);
    return;
  }
  if (question.kind === 'checkbox') {
    const boxes = [...item.querySelectorAll('[role="checkbox"]')];
    const labels = boxes.map(optionLabel);
    const wanted = new Set(choices.map(choice => matchOption(labels, choice)).filter(Boolean));
    if (!wanted.size) throw new Error('AuraSolve couldn\'t match its answer to a choice.');
    for (let index = 0; index < boxes.length; index++) await choose(boxes[index], wanted.has(labels[index]));
    return;
  }
  if (question.kind === 'dropdown') {
    const listbox = item.querySelector('[role="listbox"]');
    const options = () => [...item.querySelectorAll('[role="option"]')].filter(el => el.dataset.value);
    const known = [...item.querySelectorAll('[role="option"]')].map(el => clean(el.dataset.value)).filter(Boolean);
    const pick = matchOption(known.length ? known : (question.options || []), choices[0]);
    if (!listbox || !pick) throw new Error('AuraSolve couldn\'t match its answer to a choice.');
    listbox.click();
    await pause(200);
    if (!options().some(el => clean(el.dataset.value) === pick)) {
      await press(listbox);
      await pause(350);
    }
    const target = options().filter(el => clean(el.dataset.value) === pick).at(-1);
    if (!target) throw new Error('AuraSolve couldn\'t match its answer to a choice.');
    target.click();
    await pause(80);
    if (!clean(listbox.innerText).toLowerCase().includes(pick.toLowerCase())) await press(target);
    return;
  }
  if (question.kind === 'grid' || question.kind === 'checkgrid') {
    const grid = gridGroups(item);
    const rows = Array.isArray(answer?.rows) ? answer.rows : [];
    if (!grid || !rows.length) throw new Error('AuraSolve didn\'t return an answer.');
    const labels = grid.groups.map(rowLabel);
    for (const entry of rows) {
      const group = grid.groups[labels.indexOf(matchOption(labels, entry?.row))];
      if (!group) continue;
      const cells = [...group.querySelectorAll(grid.control)];
      const names = cells.map(optionLabel);
      const wanted = new Set((entry.choices || []).map(choice => matchOption(names, choice)).filter(Boolean));
      if (!wanted.size) throw new Error('AuraSolve couldn\'t match its answer to a choice.');
      for (let index = 0; index < cells.length; index++) {
        const wantedOn = wanted.has(names[index]);
        if (!grid.multi && !wantedOn) continue;
        await choose(cells[index], wantedOn);
      }
    }
    return;
  }
  if (question.kind === 'date') {
    const date = parseFormDate(answer?.text);
    if (!date) throw new Error('AuraSolve didn\'t return a date.');
    const fields = dateFields(item);
    if (fields.native) { typeInto(fields.native, date.iso); return; }
    if (fields.month) typeInto(fields.month, String(date.month).padStart(2, '0'));
    if (fields.day) typeInto(fields.day, String(date.day).padStart(2, '0'));
    if (fields.year) typeInto(fields.year, String(date.year));
    return;
  }
  if (question.kind === 'time') {
    const time = parseFormTime(answer?.text);
    if (!time) throw new Error('AuraSolve didn\'t return a time.');
    const fields = timeFields(item);
    const minute = String(time.minute).padStart(2, '0');
    if (fields.native) { typeInto(fields.native, `${String(time.hour).padStart(2, '0')}:${minute}`); return; }
    typeInto(fields.hour, String(fields.meridiem ? time.hour12 : time.hour).padStart(2, '0'));
    typeInto(fields.minute, minute);
    if (fields.meridiem) {
      fields.meridiem.click();
      await pause(200);
      const wanted = time.pm ? /^p/i : /^a/i;
      let target = [...item.querySelectorAll('[role="option"]')].filter(el => wanted.test(clean(el.dataset.value || el.innerText))).at(-1);
      if (!target) {
        await press(fields.meridiem);
        await pause(350);
        target = [...item.querySelectorAll('[role="option"]')].filter(el => wanted.test(clean(el.dataset.value || el.innerText))).at(-1);
      }
      if (target) {
        target.click();
        await pause(80);
        if (!wanted.test(clean(fields.meridiem.innerText))) await press(target);
      }
    }
    return;
  }
  const field = item.querySelector(question.kind === 'paragraph' ? 'textarea' : TEXT_FIELD);
  if (!field || !clean(answer?.text)) throw new Error('AuraSolve didn\'t return an answer.');
  typeInto(field, String(answer.text).trim());
}

function formItems() {
  const items = [];
  for (const item of document.querySelectorAll('.Qr7Oae, [role="listitem"]')) {
    if (items.includes(item) || !item.querySelector('[role="heading"]')) continue;
    const parent = item.parentElement?.closest?.('.Qr7Oae, [role="listitem"]');
    if (parent?.querySelector('[role="heading"]')) continue;
    items.push(item);
  }
  return items;
}

function showNote(item, text) {
  if (!item) return;
  let note = item.querySelector(':scope > .aurasolve-note');
  if (!text) { note?.remove(); return; }
  if (!note) {
    note = document.createElement('div');
    note.className = 'aurasolve-note';
    note.setAttribute('role', 'status');
    note.style.cssText = 'margin:8px 0 0;font:13px/1.35 Inter,sans-serif';
    item.append(note);
  }
  note.style.color = text === 'Reading this question…' ? '#444' : '#9f1239';
  note.textContent = text;
}

function formKey(question) {
  return [question.kind, question.title, ...(question.options || []), ...(question.rows || [])].join('\n');
}

function prime() {}

function cancelPrime() {
  saved.clear();
}

async function shotAnswer(question) {
  const data = await sendExtension({
    type: 'shotSolve',
    question: {
      rect: question.rect,
      devicePixelRatio: question.devicePixelRatio,
      fullTab: question.fullTab,
      prompt: shotPrompt({
        ...question,
        blanks: (question.rows || []).map(row => ({label: row, options: question.options || []})),
      }),
    },
  });
  const answer = answerFromFills(question, fillsFromReply(data.reply));
  const filled = answer.choices.length || String(answer.text || '').trim() || answer.blanks.length || (answer.rows || []).some(row => row.choices?.length);
  if (!filled) throw new Error('AuraSolve didn\'t return an answer.');
  return answer;
}

async function answer(item) {
  if (busy.has(item)) return;
  busy.add(item);
  showNote(item, 'Reading this question…');
  showStatus('Reading this question…');
  try {
    const question = readQuestion(item);
    if (!question) { lastKey = ''; showNote(item, ''); showStatus('This question can\'t be filled from here.'); return; }
    const key = formKey(question);
    let result = saved.get(key);
    if (!result) {
      result = await shotAnswer(question);
      saved.set(key, result);
    }
    await fill(item, question, result);
    showNote(item, '');
    showStatus('');
    getSelection()?.removeAllRanges();
  } catch (error) {
    lastKey = '';
    showNote(item, error.message || 'AuraSolve could not fill this question.');
    showStatus(error.message || 'AuraSolve could not fill this question.');
    console.warn('AuraSolve:', error.message);
  } finally {
    busy.delete(item);
  }
}

export function questionFromSelection(selection, root = document) {
  if (!selectionLooksActive(selection)) return null;
  let range;
  try { range = selection.getRangeAt(0); } catch { return null; }
  if (!range || range.collapsed) return null;
  const node = range.commonAncestorContainer;
  const item = questionItem(node);
  if (!item || !root.contains(item)) return null;
  if (!item.contains(selection.anchorNode) || !item.contains(selection.focusNode)) return null;
  return item;
}

let highlight = false;
function markFirst(item) {
  const question = readQuestion(item);
  if (!question) {
    showStatus('This question can\'t be filled from here.');
    return;
  }
  if (question.kind === 'radio') {
    const radio = item.querySelector('[role="radio"]');
    if (radio?.getAttribute('aria-checked') !== 'true') radio?.click();
  } else if (question.kind === 'checkbox') {
    const box = item.querySelector('[role="checkbox"]');
    if (box?.getAttribute('aria-checked') !== 'true') box?.click();
  } else if (question.kind === 'dropdown') {
    const listbox = item.querySelector('[role="listbox"]');
    const option = [...item.querySelectorAll('[role="option"]')].find(el => clean(el.dataset.value));
    listbox?.click();
    option?.click();
  } else if (question.kind === 'grid' || question.kind === 'checkgrid') {
    const grid = gridGroups(item);
    for (const group of grid?.groups || []) {
      const cell = group.querySelector(grid.control);
      if (cell?.getAttribute('aria-checked') !== 'true') cell?.click();
    }
  } else {
    const field = item.querySelector(question.kind === 'paragraph' ? 'textarea' : TEXT_FIELD);
    if (field) { field.click(); typeInto(field, '1'); }
  }
  showStatus('');
  getSelection()?.removeAllRanges();
}

function onSelect() {}

async function solveAll() {
  highlight = true;
  let filled = 0;
  const items = formItems();
  for (const item of items) {
    await answer(item);
    filled++;
  }
  return {filled, total: items.length};
}

export function startForms() {
  globalThis.__auraFormsStop?.();
  // Solve mode starts off on every page. It only turns on for this document.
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
  const onSettings = (message, _sender, reply) => {
    if (message?.type === 'formsSolveAll') {
      solveAll().then(result => reply({ok: true, data: result})).catch(error => reply({ok: false, error: error.message}));
      return true;
    }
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
  try { chrome.runtime.onMessage.addListener(onSettings); } catch {}
  const keyup = event => { if (isShortcutKey(event)) return; if (event.key === 'Shift' || event.shiftKey) onSelect(); };
  document.addEventListener('mouseup', onSelect, true);
  document.addEventListener('pointerup', onSelect, true);
  document.addEventListener('keyup', keyup, true);
  globalThis.__auraForms = {solveAll};
  globalThis.__auraFormsStop = () => {
    cancelPrime();
    document.removeEventListener('mouseup', onSelect, true);
    document.removeEventListener('pointerup', onSelect, true);
    document.removeEventListener('keyup', keyup, true);
    showStatus('');
    window.removeEventListener('hashchange', drop);
    window.removeEventListener('popstate', drop);
    try { chrome.runtime.onMessage.removeListener(onSettings); } catch {}
    try { delete globalThis.__auraForms; } catch {}
  };
}
