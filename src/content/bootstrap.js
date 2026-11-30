// Chrome can run this file more than once in the same page (extension reload,
// popup re-injection), so it must not declare anything at the top level.
(() => {
  // Highlight lives in this file because Chrome loads it directly.
  if (!globalThis.__auraProbe) {
    globalThis.__auraProbe = true;
    const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
    const blankOption = value => !value || /^(select|\[ select \]|\[ choose \])$/i.test(value);
    const letterOf = index => String.fromCharCode(65 + index);
    const cache = new Map();
    const pending = new WeakSet();
    const INTRO = {
      radio: 'Reply with only the letter of the correct choice.',
      checkbox: 'Reply with only the letter of every correct choice, one per line.',
      dropdown: 'Reply with one letter per line, in the same order as the parts. Nothing else.',
      text: 'Reply with only the characters to type. One line per blank, in order. Nothing else.',
    };
    const choiceText = input => {
      const ids = String(input.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
      const labelled = ids.map(id => document.getElementById(id)?.innerText).filter(Boolean).join(' ');
      if (clean(labelled)) return clean(labelled);
      return clean(input.closest('label')?.innerText || input.closest('.answer')?.innerText || input.getAttribute('aria-label') || '');
    };
    const equationText = img => {
      const alt = clean(img.alt || img.title || '');
      if (alt && !/^(image|img|equation|latex|math|formula|picture|photo)$/i.test(alt)) return alt;
      const match = String(img.currentSrc || img.src || '').match(/equation_images\/([^/?#]+)/i);
      if (!match) return '';
      try { return decodeURIComponent(match[1]).replace(/\\left|\\right|\\,/g, ''); } catch { return ''; }
    };
    const blockText = box => {
      const parts = [];
      const walk = node => {
        if (!node) return;
        if (node.nodeType === 3) { parts.push(node.textContent || ''); return; }
        if (node.nodeType !== 1) return;
        const tag = node.tagName;
        if (tag === 'IMG') { const eq = equationText(node); if (eq) parts.push(` ${eq} `); return; }
        if (tag === 'SELECT' || tag === 'BUTTON' || tag === 'STYLE' || tag === 'SCRIPT') return;
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          const type = String(node.type || '').toLowerCase();
          const style = getComputedStyle(node);
          if (!['hidden', 'radio', 'checkbox', 'button', 'submit', 'file', 'image'].includes(type) && style.display !== 'none' && style.visibility !== 'hidden') parts.push(' ____ ');
          return;
        }
        for (const child of node.childNodes) walk(child);
      };
      walk(box);
      return clean(parts.join(' ')).slice(0, 4000);
    };
    const usable = el => {
      if (!el) return false;
      const type = String(el.type || '').toLowerCase();
      if (['hidden', 'button', 'submit', 'file', 'image'].includes(type)) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const choiceIndex = (choices, answer) => {
      const raw = clean(answer).replace(/^["'`]+|["'`]+$/g, '');
      const folded = raw.toLowerCase();
      const exact = choices.findIndex(choice => clean(choice).toLowerCase() === folded);
      if (exact >= 0) return exact;
      const letter = raw.match(/^(?:the\s+)?(?:answer\s*(?:is|:)\s*)?([A-Z])(?:[).:\s]|$)(?:\s*.*)?$/i);
      if (letter) {
        const index = letter[1].toUpperCase().charCodeAt(0) - 65;
        if (index >= 0 && index < choices.length) return index;
      }
      const rest = raw.replace(/^(?:the\s+)?(?:answer\s*(?:is|:)\s*)/i, '').replace(/^[A-Z][).:\s]\s*/i, '');
      if (!rest || rest.toLowerCase() === folded) return -1;
      return choices.findIndex(choice => clean(choice).toLowerCase() === rest.toLowerCase());
    };
    const answerLines = reply => String(reply || '').replace(/\r/g, '').split('\n')
      .map(line => line.replace(/^[\s>*-]+/, '').replace(/^(?:answer|fill)\s*:\s*/i, '').trim())
      .filter(line => line && !/^steps?:/i.test(line));
    const typeInto = (field, value) => {
      let written = clean(value).replace(/[−–—]/g, '-');
      if (/=/.test(written)) {
        const raw = written.replace(/\s+/g, '');
        let out = '';
        for (const ch of raw) {
          if (ch === '=' || ch === '+') { out = `${out.trimEnd()} ${ch} `; continue; }
          if (ch === '-') {
            const prev = out.trimEnd().slice(-1);
            const unary = !prev || '=(+-*/^'.includes(prev);
            out = unary ? `${out.trimEnd()}${prev === '=' ? ' ' : ''}-` : `${out.trimEnd()} - `;
            continue;
          }
          out += ch;
        }
        written = out.replace(/\s+/g, ' ').trim();
      }
      field.focus({preventScroll: true});
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
      setter ? setter.call(field, written) : (field.value = written);
      field.dispatchEvent(new Event('input', {bubbles: true}));
      field.dispatchEvent(new Event('change', {bubbles: true}));
      field.blur();
    };
    const chooseSelect = (select, answer) => {
      const options = [...select.options].filter(item => !blankOption(clean(item.text || item.value)));
      const labels = options.map(item => clean(item.text || item.value));
      const index = choiceIndex(labels, answer);
      if (index < 0) return false;
      options[index].selected = true;
      select.value = options[index].value;
      select.dispatchEvent(new Event('input', {bubbles: true}));
      select.dispatchEvent(new Event('change', {bubbles: true}));
      return select.value === options[index].value;
    };
    const pack = root => {
      const canvas = root.matches?.('.question_holder, .display_question');
      const title = blockText(root.querySelector?.('.question_text, [role="heading"]') || root);
      if (!title) return null;
      if (canvas) {
        const radios = [...root.querySelectorAll('input[type="radio"]')].filter(usable);
        const boxes = radios.length ? [] : [...root.querySelectorAll('input[type="checkbox"]')].filter(usable);
        const choices = (radios.length ? radios : boxes);
        if (choices.length) {
          const labels = choices.map(choiceText);
          const lines = labels.map((label, index) => `${letterOf(index)}) ${label}`);
          const kind = radios.length ? 'radio' : 'checkbox';
          return {kind, key: `${title}\n${lines.join('\n')}`, prompt: `${INTRO[kind]}\n\nQuestion: ${title}\n${lines.join('\n')}`, labels, inputs: choices};
        }
        const menus = [...root.querySelectorAll('select')].filter(menu => [...menu.options].some(item => !blankOption(clean(item.text || item.value))));
        if (menus.length) {
          const parts = menus.map((menu, index) => {
            const row = menu.closest('tr, .answer_match, .answer');
            const named = menu.id && root.querySelector(`label[for="${CSS.escape(menu.id)}"]`);
            const left = clean(named?.innerText) || [...(row?.querySelectorAll('td, th, .answer_match_left') || [])].map(node => clean(node.innerText)).find(Boolean) || `Part ${index + 1}`;
            const labels = [...menu.options].map(item => clean(item.text || item.value)).filter(label => !blankOption(label));
            return `${left}: ${labels.map((label, option) => `${letterOf(option)}) ${label}`).join('  ')}`;
          });
          return {kind: 'dropdown', key: `${title}\n${parts.join('\n')}`, prompt: `${INTRO.dropdown}\n\nQuestion: ${title}\n${parts.join('\n')}`, menus};
        }
        const fields = [...root.querySelectorAll('input, textarea')].filter(el => usable(el) && !el.classList.contains('textarea_question_text') && !el.classList.contains('textarea_text_after_answers') && !['radio', 'checkbox'].includes(String(el.type || '').toLowerCase()) && !el.closest('.answer')?.querySelector('input[type="radio"], input[type="checkbox"]'));
        if (!fields.length) return null;
        return {kind: 'text', key: `${title}\n${fields.length}`, prompt: `${INTRO.text}\n\nQuestion: ${title}\nBlanks: ${fields.length}`, fields};
      }
      const radios = [...root.querySelectorAll('[role="radio"]')];
      const boxes = radios.length ? [] : [...root.querySelectorAll('[role="checkbox"]')];
      const controls = radios.length ? radios : boxes;
      if (controls.length) {
        const labels = controls.map(el => clean(el.getAttribute('aria-label') || el.innerText));
        const lines = labels.map((label, index) => `${letterOf(index)}) ${label}`);
        const kind = radios.length ? 'radio' : 'checkbox';
        return {kind, key: `${title}\n${lines.join('\n')}`, prompt: `${INTRO[kind]}\n\nQuestion: ${title}\n${lines.join('\n')}`, labels, inputs: controls};
      }
      const listbox = [...root.querySelectorAll('[role="listbox"]')].find(box => box.getAttribute('aria-label') && !/time|hour|minute/i.test(box.getAttribute('aria-label') || ''));
      const options = listbox ? [...root.querySelectorAll('[role="option"]')].filter(el => clean(el.dataset.value || el.innerText)) : [];
      if (listbox && options.length) {
        const labels = options.map(el => clean(el.dataset.value || el.innerText));
        const lines = [...new Set(labels)].map((label, index) => `${letterOf(index)}) ${label}`);
        return {kind: 'listbox', key: `${title}\n${lines.join('\n')}`, prompt: `${INTRO.radio}\n\nQuestion: ${title}\n${lines.join('\n')}`, labels: [...new Set(labels)], listbox, options};
      }
      const fields = [...root.querySelectorAll('textarea, input[type="text"], input[type="number"], input[type="email"], input:not([type])')].filter(usable);
      if (!fields.length) return null;
      return {kind: 'text', key: `${title}\n${fields.length}`, prompt: `${INTRO.text}\n\nQuestion: ${title}\nBlanks: ${fields.length}`, fields};
    };
    const setOn = (input, on) => {
      const checked = () => input.checked === true || input.getAttribute('aria-checked') === 'true';
      if (checked() === on) return true;
      (input.closest('label') || input).click();
      if (checked() === on) return true;
      if (typeof input.checked === 'boolean') {
        input.checked = on;
        input.dispatchEvent(new Event('input', {bubbles: true}));
        input.dispatchEvent(new Event('change', {bubbles: true}));
        return input.checked === on;
      }
      return false;
    };
    const apply = (packed, lines) => {
      if (packed.kind === 'radio') {
        const index = lines.map(line => choiceIndex(packed.labels, line)).find(item => item >= 0);
        if (index == null || index < 0) return false;
        return setOn(packed.inputs[index], true);
      }
      if (packed.kind === 'checkbox') {
        const pieces = lines.flatMap(line => line.split(/\s*(?:,|;|\||\/|\band\b)\s*/i)).map(clean).filter(Boolean);
        const wanted = new Set(pieces.map(piece => choiceIndex(packed.labels, piece)).filter(item => item >= 0));
        if (!wanted.size) return false;
        packed.inputs.forEach((input, index) => setOn(input, wanted.has(index)));
        return packed.inputs.every((input, index) => (input.checked === true) === wanted.has(index));
      }
      if (packed.kind === 'dropdown') {
        return packed.menus.every((menu, index) => chooseSelect(menu, lines[index] || ''));
      }
      if (packed.kind === 'listbox') {
        const index = lines.map(line => choiceIndex(packed.labels, line)).find(item => item >= 0);
        if (index == null || index < 0) return false;
        const wanted = packed.labels[index];
        const target = packed.options.filter(el => clean(el.dataset.value || el.innerText) === wanted).at(-1);
        if (!target) return false;
        packed.listbox.click();
        target.click();
        return true;
      }
      let wrote = false;
      packed.fields.forEach((field, index) => {
        const line = lines[index];
        if (!line) return;
        typeInto(field, line.replace(/^(?:the\s+)?answer\s*(?:is|:)\s*/i, '').replace(/^["'`]+|["'`]+$/g, ''));
        wrote = true;
      });
      return wrote;
    };
    const solve = async root => {
      const packed = pack(root);
      if (!packed) return;
      let lines = cache.get(packed.key);
      if (!lines) {
        const response = await chrome.runtime.sendMessage({type: 'quickSolve', prompt: packed.prompt});
        if (!response?.ok) throw new Error(response?.error || 'AuraSolve could not answer.');
        lines = answerLines(response.data?.reply);
        if (lines.length === 1 && packed.kind === 'dropdown' && packed.menus.length > 1) {
          const parts = lines[0].split(/\s*(?:,|;|\||\/)\s*/).filter(Boolean);
          if (parts.length === packed.menus.length) lines = parts;
        }
        if (!lines.length) throw new Error('AuraSolve did not return an answer.');
      }
      if (apply(packed, lines)) cache.set(packed.key, lines);
    };
    const go = () => {
      const selection = getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
      const node = selection.anchorNode;
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      if (!el || el.closest('input, textarea, select')) return;
      const holder = el.closest('.question_holder, .display_question');
      const form = holder ? null : el.closest('.Qr7Oae, [role="listitem"]');
      const root = holder || (form?.querySelector('[role="heading"]') ? form : null);
      if (!root || !root.contains(selection.focusNode) || pending.has(root)) return;
      pending.add(root);
      selection.removeAllRanges();
      solve(root).catch(error => console.warn('AuraSolve:', error?.message || error)).finally(() => pending.delete(root));
    };
    document.getElementById('aurasolve-status')?.remove();
    document.addEventListener('mouseup', go, true);
    document.addEventListener('pointerup', () => setTimeout(go, 0), true);
    document.addEventListener('keyup', event => { if (event.key === 'Shift' || event.shiftKey) setTimeout(go, 0); }, true);
  }
  // A tab that outlived an extension reload keeps a dead copy; start a fresh one.
  const alive = () => { try { return Boolean(chrome.runtime?.id) && globalThis.__auraAlive?.() !== false; } catch { return false; } };
  if (globalThis.__auraReady && alive()) return;
  globalThis.__auraReady = import(chrome.runtime.getURL("src/content/app.js")).then(module => module.start());
  globalThis.__auraReady.catch(error => {
    globalThis.__auraReady = null;
    console.warn("AuraSolve could not start. Open chrome://extensions and click Reload on AuraSolve, then refresh this page.", error.message);
  });
})();
