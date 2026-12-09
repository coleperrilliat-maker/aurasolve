// Chrome can run this file more than once in the same page (extension reload,
// popup re-injection), so it must not declare anything at the top level.
(() => {
  // Shortcut and Solve-mode state live here so ⌘⇧X works even if app.js fails
  // or hasn't finished importing yet, and across every frame on matching sites.
  const applyHighlightState = value => {
    const on = Boolean(value);
    globalThis.__auraHighlight = on;
    globalThis.__auraSetHighlight?.(on);
  };
  if (!globalThis.__auraHighlightSync) {
    globalThis.__auraHighlightSync = true;
    try {
      chrome.runtime.onMessage.addListener(message => {
        if (message?.type === 'highlightChanged') applyHighlightState(message.on);
      });
    } catch {}
    try {
      chrome.runtime.sendMessage({type: 'highlightHere'}).then(response => {
        if (response?.ok && globalThis.__auraHighlight === undefined) applyHighlightState(response.data?.on);
      }).catch(() => {});
    } catch {}
  }
  if (!globalThis.__auraShortcutWatch && typeof window !== 'undefined') {
    globalThis.__auraShortcutWatch = true;
    window.addEventListener('keydown', event => {
      if (!event || event.repeat || event.altKey || event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = String(event.key || '').toLowerCase();
      if (key === 'a' || event.code === 'KeyA') {
        const target = event.target;
        const inputType = String(target?.type || '').toLowerCase();
        const inField = target && (
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          (target.tagName === 'INPUT' && !['radio', 'checkbox', 'button', 'submit', 'reset'].includes(inputType))
        );
        if (!inField && globalThis.__auraHighlight && /(^|\.)vhlcentral\.com$/i.test(location.hostname) && globalThis.__auraSolveVhlPage) {
          // For Cmd+Shift+A prevent Chrome's tab search; for plain Cmd+A let Chrome natively
          // highlight the whole page so the user sees it selected while AuraSolve fills it!
          if (event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
          }
          setTimeout(() => globalThis.__auraSolveVhlPage?.(), 0);
        }
        return;
      }
      if (!event.shiftKey) return;
      if (key !== 'x' && event.code !== 'KeyX') return;
      event.preventDefault();
      event.stopPropagation();
      globalThis.__auraLastShortcut = Date.now();
      try {
        chrome.runtime.sendMessage({type: 'toggleHighlight'}).then(response => {
          if (response?.ok) applyHighlightState(response.data?.on);
          else if (response?.code === 'paywall') globalThis.__auraShowPaywall?.(response.error);
        }).catch(() => {});
      } catch {}
    }, true);
  }
  // Highlight lives in this file because Chrome loads it directly.
  if (!globalThis.__auraProbe && typeof document !== 'undefined') {
    globalThis.__auraProbe = true;
    const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
    const blankOption = value => !value || /^(select|\[ select \]|\[ choose \])$/i.test(value);
    const letterOf = index => String.fromCharCode(65 + index);
    const cache = new Map();
    const mcCache = new Map();
    const mcInFlight = new Map();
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
    let lastHandled = null;
    let selectionVersion = 0;
    let restoringSelection = false;
    let restoreTimer = null;

    const captureSelection = selection => {
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
      try {
        return {
          range: selection.getRangeAt(0).cloneRange(),
          anchorNode: selection.anchorNode,
          anchorOffset: selection.anchorOffset,
          focusNode: selection.focusNode,
          focusOffset: selection.focusOffset,
          text: selection.toString(),
        };
      } catch {
        return null;
      }
    };

    const sameSelection = (a, b) => Boolean(
      a && b &&
      a.anchorNode === b.anchorNode &&
      a.anchorOffset === b.anchorOffset &&
      a.focusNode === b.focusNode &&
      a.focusOffset === b.focusOffset &&
      a.text === b.text
    );

    const withPreservedSelection = async (saved, expectedVersion, run) => {
      const shouldRestore = Boolean(saved?.range && selectionVersion === expectedVersion);
      if (shouldRestore) {
        clearTimeout(restoreTimer);
        restoringSelection = true;
      }
      try {
        return await run();
      } finally {
        if (shouldRestore) {
          try {
            if (saved.range.startContainer?.isConnected && saved.range.endContainer?.isConnected) {
              const selection = getSelection();
              if (selection) {
                selection.removeAllRanges();
                selection.addRange(saved.range);
                lastHandled = captureSelection(selection) || saved;
              }
            }
          } catch {}
          clearTimeout(restoreTimer);
          restoreTimer = setTimeout(() => { restoringSelection = false; }, 50);
        }
      }
    };

    const showPaywallCard = message => {
      if (typeof document === 'undefined' || !document.documentElement) return;
      document.getElementById('aurasolve-upgrade-card')?.remove();
      const host = document.createElement('div');
      host.id = 'aurasolve-upgrade-card';
      host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;';
      const shadow = host.attachShadow ? host.attachShadow({mode: 'open'}) : host;
      const resetAt = () => {
        const date = new Date();
        return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
      };
      const clock = ms => {
        const total = Math.max(0, Math.floor(ms / 1000));
        const h = String(Math.floor(total / 3600)).padStart(2, '0');
        const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
        const s = String(total % 60).padStart(2, '0');
        return `${h}:${m}:${s}`;
      };
      shadow.innerHTML = `<style>
        .card{box-sizing:border-box;width:min(330px,calc(100vw - 32px));padding:18px 18px 14px;border-radius:20px;background:rgba(255,255,255,.97);backdrop-filter:blur(10px);color:#142033;box-shadow:0 18px 48px rgba(20,32,51,.22),0 0 0 1px rgba(20,32,51,.08);font:400 13.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;text-align:center}
        .head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;text-align:left}
        .head strong{font-size:17px;font-weight:650;letter-spacing:-.02em}
        .x{width:26px;height:26px;border:0;border-radius:8px;background:#f2f4f8;color:#475467;font-size:17px;line-height:1;cursor:pointer}
        p{margin:0 0 12px;color:#5d6b82;font-size:13px;text-align:left}
        .timer{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 14px;padding:12px 14px;border-radius:14px;background:linear-gradient(135deg,#eef4ff,#f7f9ff);box-shadow:inset 0 0 0 1px rgba(31,111,235,.14);text-align:left}
        .timer span{color:#3f5f9b;font-size:12px;font-weight:550}
        .timer strong{color:#1554c0;font-size:20px;font-weight:700;letter-spacing:.04em;font-variant-numeric:tabular-nums}
        .go{width:100%;min-height:48px;padding:12px 16px;border:0;border-radius:14px;background:#1f6feb;color:#fff;font:600 15.5px/1.2 inherit;box-shadow:0 8px 20px rgba(31,111,235,.28);cursor:pointer}
        .go:hover{background:#1554c0}
        .go:disabled{opacity:.65;cursor:wait}
        .sub{margin:8px 0 0;color:#667085;font-size:11.5px;text-align:center}
      </style><div class="card" role="dialog" aria-label="Upgrade to AuraSolve Pro">
        <div class="head"><strong>Upgrade to Pro</strong><button class="x" type="button" aria-label="Close">×</button></div>
        <p class="msg"></p>
        <div class="timer"><span>Free resets in</span><strong class="clock">00:00:00</strong></div>
        <button class="go" type="button">Upgrade</button>
        <div class="sub">$8.99/week · Unlimited questions · Cancel anytime</div>
      </div>`;
      shadow.querySelector('.msg').textContent = message || "You've hit today's free limit. Upgrade to Pro for $8.99/week for unlimited questions, or wait for the reset below.";
      const clockNode = shadow.querySelector('.clock');
      const tick = () => { clockNode.textContent = clock(resetAt() - Date.now()); };
      tick();
      const timer = setInterval(tick, 1000);
      const close = () => { clearInterval(timer); host.remove(); };
      shadow.querySelector('.x').onclick = close;
      const go = shadow.querySelector('.go');
      go.onclick = async () => {
        go.disabled = true;
        go.textContent = 'Opening checkout…';
        try {
          await chrome.runtime.sendMessage({type: 'startCheckout', plan: 'weekly'});
          close();
        } catch {
          go.disabled = false;
          go.textContent = 'Upgrade';
        }
      };
      document.documentElement.append(host);
    };
    globalThis.__auraShowPaywall = showPaywallCard;
    const checkResponse = response => {
      if (response?.ok) return;
      if (response?.code === 'paywall') showPaywallCard(response.error);
      throw Object.assign(new Error(response?.error || 'AuraSolve could not answer.'), {code: response?.code});
    };

    const solveCanvasMC = async (root, savedSelection, expectedVersion) => {
      const mc = globalThis.__auraCanvasMC;
      if (!mc) return;
      const extracted = mc.extractCanvasMC(root);
      if (!extracted) return;

      let reply = mcCache.get(extracted.fingerprint);
      if (!reply) {
        let req = mcInFlight.get(extracted.fingerprint);
        if (!req) {
          req = chrome.runtime.sendMessage({
            type: 'quickSolve',
            prompt: extracted.prompt,
            effort: extracted.effort,
            needsVision: extracted.needsVision,
            rect: extracted.rect,
            devicePixelRatio: extracted.devicePixelRatio,
            fullTab: extracted.fullTab,
          }).finally(() => { mcInFlight.delete(extracted.fingerprint); });
          mcInFlight.set(extracted.fingerprint, req);
        }
        const response = await req;
        checkResponse(response);
        reply = String(response.data?.reply || '').trim();
        if (!reply) throw new Error('AuraSolve did not return an answer.');
      }

      if (extracted.kind === 'dropdown') {
        const parsed = mc.parseDropdownReply(reply, extracted.dropdowns);
        if (!parsed) throw new Error(`AuraSolve could not match reply "${reply}" to dropdown options.`);
        const result = await withPreservedSelection(savedSelection, expectedVersion, () => mc.selectAndVerifyDropdowns(extracted.dropdowns, parsed.picks));
        if (!result.ok) throw new Error('AuraSolve could not verify dropdown selections.');
        mcCache.set(extracted.fingerprint, reply);
        return;
      }

      if (extracted.kind === 'text') {
        const parsed = mc.parseTextReply(reply, extracted.fields);
        if (!parsed) throw new Error(`AuraSolve could not parse reply "${reply}" for written fields.`);
        const result = await withPreservedSelection(savedSelection, expectedVersion, () => mc.fillAndVerifyTextFields(extracted.fields, parsed.values));
        if (!result.ok) throw new Error('AuraSolve could not verify written answer in input box.');
        mcCache.set(extracted.fingerprint, reply);
        return;
      }

      if (extracted.kind === 'checkbox') {
        const parsed = mc.parseCheckboxReply(reply, extracted.choices);
        if (!parsed) throw new Error(`AuraSolve could not match reply "${reply}" to choices.`);
        const result = await withPreservedSelection(savedSelection, expectedVersion, () => mc.selectAndVerifyCheckboxes(extracted.choices, parsed.indices));
        if (!result.ok) throw new Error(`AuraSolve could not verify selection of choices ${parsed.letters.join(', ')}.`);
        mcCache.set(extracted.fingerprint, reply);
        return;
      }

      const parsed = mc.parseChoiceReply(reply, extracted.choices);
      if (!parsed) throw new Error(`AuraSolve could not match reply "${reply}" to a choice.`);

      const result = await withPreservedSelection(savedSelection, expectedVersion, () => mc.selectAndVerifyChoice(extracted.choices, parsed.index));
      if (!result.ok) throw new Error(`AuraSolve could not verify selection of choice ${parsed.letter}.`);
      mcCache.set(extracted.fingerprint, reply);
    };
    const solve = async (root, savedSelection, expectedVersion) => {
      const packed = pack(root);
      if (!packed) return;
      let lines = cache.get(packed.key);
      if (!lines) {
        const response = await chrome.runtime.sendMessage({type: 'quickSolve', prompt: packed.prompt});
        checkResponse(response);
        lines = answerLines(response.data?.reply);
        if (lines.length === 1 && packed.kind === 'dropdown' && packed.menus.length > 1) {
          const parts = lines[0].split(/\s*(?:,|;|\||\/)\s*/).filter(Boolean);
          if (parts.length === packed.menus.length) lines = parts;
        }
        if (!lines.length) throw new Error('AuraSolve did not return an answer.');
      }
      const applied = await withPreservedSelection(savedSelection, expectedVersion, () => apply(packed, lines));
      if (applied) cache.set(packed.key, lines);
    };
    const solveGoogleForm = async (root, savedSelection, expectedVersion) => {
      const gf = globalThis.__auraGForms;
      if (!gf) return solve(root, savedSelection, expectedVersion);
      const extracted = gf.extractGoogleFormQuestion(root);
      if (!extracted) return;

      let reply = mcCache.get(extracted.fingerprint);
      if (!reply) {
        let req = mcInFlight.get(extracted.fingerprint);
        if (!req) {
          req = chrome.runtime.sendMessage({
            type: 'quickSolve',
            prompt: extracted.prompt,
            effort: extracted.effort,
            needsVision: extracted.needsVision,
            rect: extracted.rect,
            devicePixelRatio: extracted.devicePixelRatio,
            fullTab: extracted.fullTab,
          }).finally(() => { mcInFlight.delete(extracted.fingerprint); });
          mcInFlight.set(extracted.fingerprint, req);
        }
        const response = await req;
        checkResponse(response);
        reply = String(response.data?.reply || '').trim();
        if (!reply) throw new Error('AuraSolve did not return an answer.');
      }

      await withPreservedSelection(savedSelection, expectedVersion, () => gf.applyGoogleFormReply(extracted, reply));
      mcCache.set(extracted.fingerprint, reply);
    };
    const withVhlReading = async extracted => {
      const vhl = globalThis.__auraVhl;
      if (!vhl?.fetchReadingContext) return extracted.prompt;
      const passage = await vhl.fetchReadingContext().catch(() => '');
      if (!passage) return extracted.prompt;
      return `${extracted.prompt}\n\nReading Passage (from the activity's Reading link):\n${passage}`;
    };
    const solveVhl = async (root, savedSelection, expectedVersion) => {
      const vhl = globalThis.__auraVhl;
      if (!vhl) return solve(root, savedSelection, expectedVersion);
      if (vhl.prepareVhlComboboxes) {
        await withPreservedSelection(savedSelection, expectedVersion, () => vhl.prepareVhlComboboxes(root));
      }
      const extracted = vhl.extractVhlQuestion(root);
      if (!extracted) return;

      let reply = mcCache.get(extracted.fingerprint);
      if (!reply) {
        let req = mcInFlight.get(extracted.fingerprint);
        if (!req) {
          req = withVhlReading(extracted).then(prompt => chrome.runtime.sendMessage({
            type: 'quickSolve',
            prompt,
            effort: extracted.effort,
            webSearch: extracted.webSearch,
            searchQuery: extracted.searchQuery,
          })).finally(() => { mcInFlight.delete(extracted.fingerprint); });
          mcInFlight.set(extracted.fingerprint, req);
        }
        const response = await req;
        checkResponse(response);
        reply = String(response.data?.reply || '').trim();
        if (!reply) throw new Error('AuraSolve did not return an answer.');
      }

      const applied = await withPreservedSelection(savedSelection, expectedVersion, () => vhl.applyVhlReply(extracted, reply));
      if (applied) mcCache.set(extracted.fingerprint, reply);
    };
    let vhlPagePending = false;
    const solveVhlPage = async () => {
      if (!isVhlHost || vhlPagePending) return;
      const vhl = globalThis.__auraVhl;
      if (!vhl?.extractVhlPage) return;
      const savedSelection = captureSelection(getSelection());
      const expectedVersion = selectionVersion;
      vhlPagePending = true;
      try {
        if (vhl.prepareVhlComboboxes) {
          await withPreservedSelection(savedSelection, expectedVersion, () => vhl.prepareVhlComboboxes(vhl.findAllVhlQuestionContainers?.() || document.body));
        }
        const extracted = vhl.extractVhlPage();
        if (!extracted) return;
        let reply = mcCache.get(extracted.fingerprint);
        if (!reply) {
          const prompt = await withVhlReading(extracted);
          const response = await chrome.runtime.sendMessage({
            type: 'quickSolve',
            prompt,
            effort: extracted.effort || 'none',
            webSearch: extracted.webSearch,
            searchQuery: extracted.searchQuery,
          });
          checkResponse(response);
          reply = String(response.data?.reply || '').trim();
          if (!reply) throw new Error('AuraSolve did not return an answer.');
        }
        const applied = await withPreservedSelection(savedSelection, expectedVersion, () => vhl.applyVhlPageReply(extracted, reply));
        if (applied) mcCache.set(extracted.fingerprint, reply);
      } catch (error) {
        console.warn('AuraSolve:', error?.message || error);
      } finally {
        vhlPagePending = false;
      }
    };
    globalThis.__auraSolveVhlPage = solveVhlPage;
    const hostName = typeof location !== 'undefined' ? location.hostname : '';
    const hostPort = typeof location !== 'undefined' ? location.port : '';
    const pathName = typeof location !== 'undefined' ? location.pathname || '' : '';
    const isPearsonHost = /(^|\.)(pearson\.com|pearsoncmg\.com|mypearson\.com|mathxl\.com|mymathlab\.com|pearsonmylabandmastering\.com)$/i.test(hostName);
    const isCanvasHost = /(^|\.)instructure\.com$/i.test(hostName) || /^canvas\./i.test(hostName) || ((hostName === 'localhost' || hostName === '127.0.0.1') && hostPort === '3000');
    const isGoogleFormHost = hostName === 'docs.google.com' || ((hostName === 'localhost' || hostName === '127.0.0.1') && /^\/forms(\/|$)/.test(pathName));
    const isVhlHost = /(^|\.)vhlcentral\.com$/i.test(hostName);

    const findVhlContainer = n => {
      if (!isVhlHost) return null;
      return globalThis.__auraVhl?.findVhlQuestionContainer?.(n) || null;
    };

    const findCanvasContainer = n => {
      if (isPearsonHost) return null;
      const el = n?.nodeType === 1 ? n : n?.parentElement;
      if (!el) return null;
      // On Pearson/generic pages, never hijack a generic .question or [data-testid="question"]
      // that belongs to MyMathLab / app.js.
      if (!isCanvasHost) {
        if (el.closest?.('[data-aura-question], div[id*="xl_player_layout"], .eqEditor, .xlFillin')) return null;
        return el.closest?.('.question_holder, .display_question, [data-automation="quiz_question"]') || null;
      }
      return globalThis.__auraCanvasMC?.findQuestionContainer?.(el) || el.closest?.('.question_holder, .display_question') || null;
    };

    const findFormContainer = n => {
      if (isPearsonHost) return null;
      const el = n?.nodeType === 1 ? n : n?.parentElement;
      if (!el) return null;
      if (!isGoogleFormHost && !el.closest?.('.Qr7Oae')) return null;
      return globalThis.__auraGForms?.findFormQuestion?.(el) || (() => {
        const f = el.closest?.('.Qr7Oae, [role="listitem"]');
        return f?.querySelector?.('[role="heading"]') ? f : null;
      })();
    };

    const go = () => {
      if (!globalThis.__auraHighlight) return;
      const selection = getSelection();
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
      const current = captureSelection(selection);
      if (!current || sameSelection(current, lastHandled)) return;
      const nodeEl = n => (n?.nodeType === 1 ? n : n?.parentElement);
      const anchorEl = nodeEl(selection.anchorNode);
      const focusEl = nodeEl(selection.focusNode);
      if (!anchorEl || (anchorEl.closest('input, textarea, select') && focusEl?.closest?.('input, textarea, select'))) return;
      if (isVhlHost) {
        const vhl = globalThis.__auraVhl;
        const range = selection.getRangeAt(0);
        const allContainers = vhl?.findAllVhlQuestionContainers?.() || [];
        const touched = allContainers.filter(c => {
          try { return range.intersectsNode(c); } catch { return false; }
        });
        if (touched.length >= 2) {
          lastHandled = current;
          solveVhlPage();
          return;
        }
        const anchorRoot = findVhlContainer(anchorEl);
        const focusRoot = findVhlContainer(focusEl);
        if (anchorRoot && focusRoot && anchorRoot !== focusRoot) {
          lastHandled = current;
          solveVhlPage();
          return;
        }
        const vhlRoot = touched[0] || anchorRoot || focusRoot;
        if (!vhlRoot || pending.has(vhlRoot)) return;
        pending.add(vhlRoot);
        lastHandled = current;
        const version = selectionVersion;
        solveVhl(vhlRoot, current, version)
          .catch(error => {
            lastHandled = null;
            console.warn('AuraSolve:', error?.message || error);
          })
          .finally(() => pending.delete(vhlRoot));
        return;
      }
      const holder = findCanvasContainer(anchorEl) || findCanvasContainer(focusEl);
      const otherHolder = findCanvasContainer(focusEl);
      if (holder && (!otherHolder || otherHolder === holder)) {
        if (pending.has(holder)) return;
        pending.add(holder);
        lastHandled = current;
        const version = selectionVersion;
        solveCanvasMC(holder, current, version)
          .catch(error => {
            lastHandled = null;
            console.warn('AuraSolve:', error?.message || error);
          })
          .finally(() => pending.delete(holder));
        return;
      }
      const root = findFormContainer(anchorEl) || findFormContainer(focusEl);
      const otherRoot = findFormContainer(focusEl);
      if (!root || (otherRoot && otherRoot !== root) || pending.has(root)) return;
      pending.add(root);
      lastHandled = current;
      const version = selectionVersion;
      solveGoogleForm(root, current, version)
        .catch(error => {
          lastHandled = null;
          console.warn('AuraSolve:', error?.message || error);
        })
        .finally(() => pending.delete(root));
    };
    document.getElementById('aurasolve-status')?.remove();
    document.addEventListener('selectionchange', () => {
      if (restoringSelection) return;
      selectionVersion++;
      const selection = getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) lastHandled = null;
    }, true);
    document.addEventListener('mouseup', go, true);
    document.addEventListener('pointerup', () => setTimeout(go, 0), true);
    document.addEventListener('keyup', event => {
      if (Date.now() - (globalThis.__auraLastShortcut || 0) < 400) return;
      if (String(event.key || '').toLowerCase() === 'x' || event.code === 'KeyX') return;
      if (event.key === 'Shift' || event.shiftKey) setTimeout(go, 0);
    }, true);
  }
  // Canvas and Google Forms run directly in canvas-mc.js + bootstrap.js and
  // do not need the Pearson app.js module graph.
  const host = typeof location !== 'undefined' ? location.hostname : '';
  const port = typeof location !== 'undefined' ? location.port : '';
  const skipApp =
    /(^|\.)instructure\.com$/i.test(host) ||
    /^canvas\./i.test(host) ||
    /(^|\.)vhlcentral\.com$/i.test(host) ||
    host === 'docs.google.com' ||
    ((host === 'localhost' || host === '127.0.0.1') && port === '3000');
  if (skipApp) return;

  // A tab that outlived an extension reload keeps a dead copy; start a fresh one.
  const alive = () => { try { return Boolean(chrome.runtime?.id) && globalThis.__auraAlive?.() !== false; } catch { return false; } };
  if (globalThis.__auraReady && alive()) return;
  globalThis.__auraReady = import(chrome.runtime.getURL("src/content/app.js")).then(module => module.start());
  globalThis.__auraReady.catch(error => {
    globalThis.__auraReady = null;
    console.warn("AuraSolve could not start. Open chrome://extensions and click Reload on AuraSolve, then refresh this page.", error.message);
  });
})();
