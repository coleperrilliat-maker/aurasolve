// Multiple choice on any website. Finds questions from native inputs, ARIA
// roles, or clickable answer tiles, and picks the answer for the highlighted
// one. Loaded as a classic content script after canvas-mc.js.
(() => {
  if (globalThis.__auraSiteMC) return;
  const mc = globalThis.__auraCanvasMC;
  if (!mc || typeof document === 'undefined') return;

  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const MAX_CHOICES = 10;
  const SKIP_ZONE = 'nav, footer, [role="navigation"], [role="menu"], [role="menubar"], [role="toolbar"], [role="tablist"], [role="search"], [role="banner"], form[action*="search" i], #aurasolve-root, #aurasolve-upgrade-card, #aurasolve-status';
  const PLAYER = '[data-aura-question], div[id*="xl_player_layout"], .eqEditor, .xlFillin';
  const STATE_CLASS = /(?:^|[-_])(?:is)?(?:selected|checked|active|chosen|picked|focus(?:ed)?|hover(?:ed)?|pressed|disabled|correct|incorrect|wrong|right|visited)(?:$|[-_])/i;
  const ON_CLASS = /(?:^|[-_])(?:is)?(?:selected|checked|active|chosen|picked|pressed)(?:$|[-_])/i;
  const OFF_CLASS = /(?:^|[-_])(?:un|not?[-_]?|in|de)(?:selected|checked|active|chosen|picked|pressed)/i;
  const HINT = /choice|answer|option|response|alternative|selectable|distractor/i;
  const ACTION = /^(?:submit|next|previous|prev|back|check|skip|continue|finish|done|save|clear|reset|hint|help|cancel|close|report|flag|start|begin|quit|exit|retry|try again|review|log ?in|sign ?(?:in|up|out)|log ?out|share|print|menu|settings|accept|reject|agree|decline|ok|okay|got it|learn more|show|hide|view|download|buy|add to|delete|remove|turn in)\b(?!.*\?)/i;
  const QUESTION_WORDS = /\?|_{2,}|\b(?:which|what|who|whose|when|where|why|how|solve|find|choose|select|calculate|evaluate|simplify|identify|complete|determine|pick|true or false)\b/i;
  const MULTI = /\b(?:select|choose|check|mark|pick)\s+(?:all|two|three|four|2|3|4|every|each)\b|\ball that apply\b/i;
  const TEXT_FIELD = 'input:not([type]), input[type="text"], input[type="number"], textarea, select, [contenteditable="true"], [role="textbox"], .eqEditor, .xlFillin';

  const elementOf = node => node?.nodeType === 1 ? node : node?.parentElement || null;
  const visible = el => {
    if (!el?.isConnected || !el.getClientRects().length || el.closest('[hidden], [aria-hidden="true"]')) return false;
    return getComputedStyle(el).visibility !== 'hidden';
  };
  const labelsOf = input => {
    const named = clean(input.getAttribute('aria-labelledby')).split(' ').filter(Boolean).map(id => document.getElementById(id)).filter(Boolean);
    if (named.length) return named;
    const own = [...(input.labels || [])];
    return own.length ? own : [input.closest('label')].filter(Boolean);
  };
  // Many sites hide the real input and draw their own circle, so a visible label counts.
  const reachable = input => visible(input) || labelsOf(input).some(visible) || Boolean(input.parentElement && visible(input.parentElement));
  const commonAncestor = els => {
    let node = els[0]?.parentElement || null;
    while (node && !els.every(el => node.contains(el))) node = node.parentElement;
    return node;
  };
  const holds = (node, els) => els.some(el => node.contains(el));
  function groupByAncestor(els) {
    const groups = new Map();
    for (const el of els) {
      let node = el.parentElement;
      while (node && els.filter(other => node.contains(other)).length < 2) node = node.parentElement;
      if (!node) continue;
      if (!groups.has(node)) groups.set(node, []);
      groups.get(node).push(el);
    }
    return [...groups.values()];
  }
  const splitBy = (els, keyOf) => {
    const groups = new Map();
    for (const el of els) {
      const key = keyOf(el);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(el);
    }
    return groups;
  };

  function contentOf(node, skip) {
    // The shared reader skips buttons, but here a button can be the choice itself.
    const roots = node.tagName === 'BUTTON' ? [...node.childNodes] : [node];
    const parts = roots.map(item => mc.extractNodeContent(item, {skipSelectors: skip ? [skip] : []}));
    return {text: clean(parts.map(part => part.text).join(' ')), needsVision: parts.some(part => part.needsVision)};
  }
  // "Question 3", "Select one:" and point counts are not the question itself.
  const meaningful = text => clean(clean(text)
    .replace(/\bquestion\s*\d+(?:\s*(?:of|\/)\s*\d+)?\b[.:]?/gi, ' ')
    .replace(/\b(?:select|choose|pick|check|mark)\s+(?:one(?: or more)?(?: answers?| options?)?|all that apply|(?:the|an?|your) (?:(?:correct|best|right|one) )?(?:answers?|options?|choices?|response))\b[.:]?/gi, ' ')
    .replace(/\b\d+(?:\.\d+)?\s*(?:points?|pts?|marks?)\b/gi, ' ')
    .replace(/\b(?:answers?|multiple choice|required|not yet answered|flag question)\b:?/gi, ' ')
    .replace(/^[\s\d.):*-]+$/, ' '));

  function stemOf(rows, others) {
    const skip = el => rows.includes(el);
    const list = commonAncestor(rows);
    let node = list;
    while (node) {
      const own = contentOf(node, skip);
      if (meaningful(own.text).length >= 3 || (own.needsVision && node !== list)) return {root: node, extra: [], ...own};
      const parent = node.parentElement;
      if (!parent || parent === document.body || parent === document.documentElement || holds(parent, others)) break;
      node = parent;
    }
    if (!node) return null;
    // Flat markup: the question is a run of siblings above the choices.
    const extra = [], texts = [];
    let needsVision = false, length = 0;
    for (let prev = node.previousSibling, hops = 0; prev && hops < 12 && extra.length < 6 && length < 3000; prev = prev.previousSibling, hops++) {
      if (prev.nodeType === 3) { if (clean(prev.textContent)) texts.unshift(clean(prev.textContent)); continue; }
      if (prev.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE)$/.test(prev.tagName)) continue;
      if (holds(prev, others) || others.includes(prev) || prev.matches('nav, header, footer')) break;
      const part = contentOf(prev);
      extra.unshift(prev);
      if (part.text) { texts.unshift(part.text); length += part.text.length; }
      needsVision ||= part.needsVision;
    }
    const text = clean(`${texts.join(' ')} ${contentOf(node, skip).text}`);
    if (meaningful(text).length < 3 && !needsVision) return null;
    return {root: node, extra, text, needsVision};
  }

  const rowOf = (el, group) => {
    let row = el;
    while (row.parentElement && !group.some(other => other !== el && row.parentElement.contains(other))) row = row.parentElement;
    return row;
  };
  function choiceFrom(el, group, native) {
    if (!native) return {el, row: el, clickTarget: el, ...contentOf(el), aria: clean(el.getAttribute('aria-label'))};
    const row = rowOf(el, group);
    const labels = labelsOf(el);
    let read = {text: '', needsVision: false};
    for (const label of labels) {
      const part = contentOf(label);
      read = {text: clean(`${read.text} ${part.text}`), needsVision: read.needsVision || part.needsVision};
    }
    if (!read.text && !read.needsVision) read = row === el ? textAfter(el) : contentOf(row);
    return {el, row, clickTarget: el.closest('label') || labels.find(label => label.tagName === 'LABEL') || el, ...read, aria: clean(el.getAttribute('aria-label'))};
  }
  // <input> Paris <br> <input> Rome: the label is loose text after the input.
  function textAfter(el) {
    const parts = [];
    let needsVision = false;
    for (let next = el.nextSibling; next && !(next.nodeType === 1 && (/^(INPUT|BR)$/.test(next.tagName) || next.querySelector('input'))); next = next.nextSibling) {
      if (next.nodeType === 3) parts.push(next.textContent);
      else if (next.nodeType === 1) { const part = contentOf(next); parts.push(part.text); needsVision ||= part.needsVision; }
    }
    return {text: clean(parts.join(' ')), needsVision};
  }
  const prefixOf = text => text.match(/^\(?([A-Za-z])\s*[).:]\s+|^\(([A-Za-z])\)\s*/);
  const lettered = texts => texts.length > 1 && texts.every((text, index) => {
    const found = prefixOf(text) || text.match(/^([A-Z])(?=\s|$)/);
    return (found?.[1] || found?.[2] || '').toUpperCase() === mc.letterForIndex(index);
  });

  function assemble(group, others, native, multi, extraInfo = {}) {
    if (group.length < 2 || group.length > MAX_CHOICES) return null;
    if (group.every(el => el.disabled || el.getAttribute('aria-disabled') === 'true')) return null;
    const choices = group.map(el => choiceFrom(el, group, native));
    if (choices.some(choice => !choice.text && !choice.aria && !choice.needsVision)) return null;
    const stem = stemOf(choices.map(choice => choice.row), others);
    if (!stem) return null;
    const texts = choices.map(choice => choice.text || choice.aria);
    const strip = lettered(texts);
    choices.forEach((choice, index) => {
      choice.letter = mc.letterForIndex(index);
      choice.label = (strip ? texts[index].replace(prefixOf(texts[index])?.[0] || '', '') || texts[index] : texts[index]).slice(0, 600);
      choice.input = choice.el;
    });
    return {...stem, choices, native, kind: multi || (!native && MULTI.test(stem.text)) ? 'checkbox' : 'radio', ...extraInfo};
  }

  /* ---------- Candidates ---------- */
  const stableClasses = el => [...el.classList].filter(name =>
    /^[A-Za-z][\w-]{1,39}$/.test(name) && !STATE_CLASS.test(name) && !/\d{3,}|\d[A-Za-z]+\d|^(?:css|sc|jss|svelte|emotion)-/.test(name));
  const signature = el => `${el.tagName}|${el.getAttribute('role') || ''}|${stableClasses(el).sort().join('.')}`;
  const clickable = el => {
    if (el.tagName === 'BUTTON' || el.hasAttribute('onclick') || /^(button|option|radio|checkbox)$/.test(el.getAttribute('role') || '') || el.tabIndex >= 0) return true;
    return getComputedStyle(el).cursor === 'pointer' && getComputedStyle(el.parentElement || el).cursor !== 'pointer';
  };
  const tile = el => {
    if (el.tagName === 'A' && el.hasAttribute('href') && !/^(?:#|javascript:)/i.test(el.getAttribute('href'))) return false;
    if (!visible(el) || el.closest(SKIP_ZONE) || el.querySelector('input, select, textarea, a[href], button, [role="button"], [role="radio"], [role="checkbox"]')) return false;
    if (el.getAttribute('aria-haspopup') || el.getAttribute('aria-expanded')) return false;
    const text = clean(el.textContent) || clean(el.getAttribute('aria-label'));
    return text.length <= 300 && !ACTION.test(text) && (Boolean(text) || Boolean(el.querySelector('img, svg, canvas')));
  };
  const hinted = group => {
    const list = commonAncestor(group);
    return [...group, list, list?.parentElement].some(el => el && HINT.test(`${typeof el.className === 'string' ? el.className : ''} ${el.getAttribute('data-testid') || ''} ${el.id || ''}`))
      || lettered(group.map(el => clean(el.textContent)));
  };
  const TILES = 'button, [role="button"], [role="option"], [onclick], [tabindex], li, [class*="choice" i], [class*="answer" i], [class*="option" i], [class*="response" i], [class*="selectable" i], [class*="alternative" i], [class*="tile" i], [class*="card" i]';
  function tileGroups(taken) {
    const free = [...document.querySelectorAll(TILES)].slice(0, 3000)
      .filter(el => !taken.some(other => other.contains(el) || el.contains(other)) && tile(el) && clickable(el));
    return [...splitBy(free, signature).values()].filter(els => els.length > 1 && els.length <= 200).flatMap(groupByAncestor)
      .filter(group => group.length >= 2 && group.length <= MAX_CHOICES);
  }

  const query = (selector, root = document) => { try { return [...root.querySelectorAll(selector)]; } catch { return []; } };
  const recipeKey = recipe => `${recipe.list || ''}>${recipe.choice}`;
  function recipeGroups(recipe) {
    const lists = recipe.list ? query(recipe.list) : null;
    if (lists) return lists.map(list => query(recipe.choice, list)).filter(group => group.length);
    return groupByAncestor(query(recipe.choice).slice(0, 300));
  }

  function scan({loose = false} = {}) {
    const found = [];
    const add = (els, native, multi, info) => { if (els.length >= 2) found.push({els, native, multi, info}); };
    const taken = () => found.flatMap(item => item.els);

    const inputs = [...document.querySelectorAll('input[type="radio"], input[type="checkbox"]')]
      .filter(el => !el.closest(SKIP_ZONE) && !el.closest(PLAYER) && reachable(el));
    const radios = inputs.filter(el => el.type === 'radio');
    const loners = [];
    for (const group of splitBy(radios, el => el.name ? `${[...document.forms].indexOf(el.form)}|${el.name}` : '').values()) {
      if (group.length > 1 && group[0].name) add(group, true, false);
      else loners.push(...group);
    }
    for (const group of groupByAncestor(loners)) add(group, true, false);
    const boxes = inputs.filter(el => el.type === 'checkbox');
    const named = [...splitBy(boxes, el => el.name).entries()];
    const sets = named.length && named.every(([name, group]) => name && group.length > 1) ? named.map(([, group]) => group) : groupByAncestor(boxes);
    // Flag and "mark for review" boxes only meet in a container that holds other questions.
    for (const group of sets) if (!holds(commonAncestor(group), radios)) add(group, true, true);

    for (const role of ['radio', 'checkbox']) {
      const known = taken();
      const els = [...document.querySelectorAll(`[role="${role}"]`)]
        .filter(el => el.tagName !== 'INPUT' && !el.closest(SKIP_ZONE) && !el.closest(PLAYER) && visible(el) && !known.some(other => el.contains(other) || other.contains(el)));
      const grouped = splitBy(els, el => role === 'radio' ? el.closest('[role="radiogroup"]') : null);
      for (const [box, group] of grouped) for (const part of box ? [group] : groupByAncestor(group)) {
        if (role === 'radio' || !holds(commonAncestor(part), known)) add(part, false, role === 'checkbox');
      }
    }

    const recipes = Array.isArray(globalThis.__auraRecipes) ? globalThis.__auraRecipes : [];
    for (const recipe of recipes) for (const group of recipeGroups(recipe)) {
      const known = taken();
      const match = found.find(item => group.some(el => item.els.includes(el)));
      if (match) { match.info = {recipe, ...match.info}; continue; }
      const els = group.filter(el => !el.matches('input') && tile(el));
      if (els.length >= 2 && !els.some(el => known.some(other => el.contains(other) || other.contains(el)))) add(els, false, false, {recipe});
    }

    for (const els of tileGroups(taken())) {
      const strong = hinted(els);
      if (!strong && !loose) continue;
      const known = taken();
      if (els.some(el => known.some(other => el.contains(other) || other.contains(el)))) continue;
      add(els, false, false, {guess: true, loose: !strong});
    }

    const all = taken();
    return found.map(item => {
      const question = assemble(item.els, all.filter(el => !item.els.includes(el)), item.native, item.multi, item.info);
      if (!question || (question.guess && !question.recipe && !QUESTION_WORDS.test(question.text) && !lettered(item.els.map(el => clean(el.textContent))))) return null;
      return question;
    }).filter(Boolean).sort((a, b) => a.choices[0].el.compareDocumentPosition(b.choices[0].el) & 4 ? -1 : 1);
  }

  const textFields = root => [...root.querySelectorAll(TEXT_FIELD)].filter(el => visible(el) && !el.closest(SKIP_ZONE) &&
    !/search|login|user ?name|email|password|coupon|zip|phone/i.test([el.type, el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' ')));

  // The question the highlight belongs to, or null so other handlers can try.
  function find(node) {
    const start = elementOf(node);
    if (!start || start.closest(SKIP_ZONE) || start.closest(PLAYER)) return null;
    const pick = questions => {
      const inside = questions.filter(question => question.root.contains(start) || question.extra.some(el => el.contains(start)));
      if (inside.length) return inside.reduce((best, question) => best.root.contains(question.root) ? question : best);
      for (let box = start; box && box !== document.documentElement; box = box.parentElement) {
        const near = questions.filter(question => question.choices.some(choice => box.contains(choice.el)));
        if (near.length === 1) return near[0];
        if (near.length) return near.find(question => start.compareDocumentPosition(question.choices[0].el) & 4) || null;
        if (textFields(box).length) return null;
      }
      return null;
    };
    const strict = scan();
    let question = pick(strict);
    if (!question && !strict.length) question = pick(scan({loose: true}));
    // A question that also has boxes to type in goes to the general solver.
    if (!question || textFields(question.root).length) return null;
    return question;
  }

  /* ---------- Prompt ---------- */
  function rectOf(question) {
    const boxes = [question.root, ...question.extra].map(el => el.getBoundingClientRect());
    const left = Math.max(0, Math.min(...boxes.map(box => box.left)));
    const top = Math.max(0, Math.min(...boxes.map(box => box.top)));
    const right = Math.min(innerWidth, Math.max(...boxes.map(box => box.right)));
    const bottom = Math.min(innerHeight, Math.max(...boxes.map(box => box.bottom)));
    return right - left >= 40 && bottom - top >= 40 ? {x: left, y: top, width: right - left, height: bottom - top} : null;
  }
  // A lone question often sits beside its passage or diagram.
  function widen(question, alone) {
    if (!alone || question.extra.length) return question;
    const skip = el => question.choices.some(choice => choice.row === el);
    let best = question;
    for (let node = question.root.parentElement; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      if (node.querySelector('nav, footer, header')) break;
      const read = contentOf(node, skip);
      if (read.text.length > 3500) break;
      if (read.needsVision && !question.needsVision && !/\b(?:figure|graph|diagram|picture|image|shown|chart|map|table|above|below|passage)\b/i.test(question.text)) break;
      best = {...question, root: node, text: read.text, needsVision: read.needsVision};
    }
    return best;
  }
  function extract(question) {
    const wide = widen(question, scan().length <= 1);
    const needsVision = wide.needsVision || question.choices.some(choice => choice.needsVision);
    let framed = true;
    try { framed = window !== window.top; } catch {}
    return {
      kind: question.kind,
      choices: question.choices,
      prompt: mc.buildPrompt({kind: question.kind, questionNumber: 1, questionText: wide.text, choices: question.choices, needsVision}),
      fingerprint: ['site', question.kind, question.text, ...question.choices.map(choice => choice.label)].join('\n'),
      needsVision,
      effort: needsVision ? 'medium' : 'low',
      rect: rectOf(wide),
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      fullTab: framed,
    };
  }
  const fingerprintOf = question => ['site', question.kind, question.text, ...question.choices.map(choice => choice.label)].join('\n');
  // Pages often redraw while the answer is loading, so look the question up again.
  function current(question) {
    const wanted = fingerprintOf(question);
    return [...scan(), ...(question.loose ? scan({loose: true}) : [])].find(item => fingerprintOf(item) === wanted) || null;
  }

  /* ---------- Selecting ---------- */
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  function stateOf(el) {
    const nodes = [el, ...el.querySelectorAll('input, [aria-checked], [aria-selected], [data-state]')].slice(0, 6);
    let known = false;
    for (const node of nodes) {
      if (typeof node.checked === 'boolean' && /^(radio|checkbox)$/.test(node.type)) { known = true; if (node.checked) return true; }
      for (const name of ['aria-checked', 'aria-selected', 'aria-pressed']) {
        const value = node.getAttribute(name);
        if (value === 'true') return true;
        if (value === 'false') known = true;
      }
      if (/^(checked|on|selected|active)$/.test(node.getAttribute('data-state') || '') || node.getAttribute('data-selected') === 'true') return true;
    }
    if ([...el.classList].some(name => ON_CLASS.test(name) && !OFF_CLASS.test(name))) return true;
    return known ? false : null;
  }
  const lookOf = el => {
    const style = getComputedStyle(el);
    return [el.className, el.getAttribute('style'), style.backgroundColor, style.borderTopColor, style.borderTopWidth, style.color, style.boxShadow, style.outlineWidth, el.innerHTML.length].join('|');
  };
  async function settle(check) {
    for (let attempt = 0; attempt < 10; attempt++) {
      await wait(40);
      if (check()) return true;
    }
    return false;
  }
  function pressEvents(el) {
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
      const Kind = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Kind(type, {bubbles: true, cancelable: true, composed: true, button: 0}));
    }
  }
  async function press(els, el) {
    const before = els.map(lookOf);
    const index = els.indexOf(el);
    const landed = () => !el.isConnected || stateOf(el) === true || lookOf(el) !== before[index];
    el.click();
    if (!await settle(landed)) {
      pressEvents(el);
      if (!await settle(landed)) return 'none';
    }
    if (!el.isConnected) return 'moved';
    if (stateOf(el) === true) return 'on';
    // No state is exposed: accept only a visible change that is unique to this choice.
    return stateOf(el) === null && els.every((other, at) => other === el || lookOf(other) !== lookOf(el)) ? 'changed' : 'none';
  }
  async function select(question, indices) {
    if (question.native) {
      const result = question.kind === 'checkbox'
        ? await mc.selectAndVerifyCheckboxes(question.choices, indices)
        : await mc.selectAndVerifyChoice(question.choices, indices[0]);
      return {ok: result.ok, confirmed: result.ok};
    }
    const els = question.choices.map(choice => choice.el);
    if (question.kind === 'radio') {
      const target = els[indices[0]];
      if (stateOf(target) === true) return {ok: true, confirmed: true};
      const result = await press(els, target);
      if (result === 'moved') return {ok: true, confirmed: false};
      const alone = els.every(el => el === target || stateOf(el) !== true);
      return {ok: result !== 'none' && alone, confirmed: result !== 'none' && alone};
    }
    const wanted = new Set(indices);
    for (const [index, el] of els.entries()) {
      const on = stateOf(el) === true;
      if (on === wanted.has(index)) continue;
      if (on) { el.click(); await settle(() => stateOf(el) !== true); continue; }
      const result = await press(els, el);
      if (result === 'moved') return {ok: false, confirmed: false};
      if (result === 'none') return {ok: false, confirmed: false};
    }
    const exact = els.every((el, index) => stateOf(el) === null || stateOf(el) === wanted.has(index));
    return {ok: exact, confirmed: exact};
  }

  /* ---------- Learning ---------- */
  const shared = els => {
    const [first, ...rest] = els;
    const tag = first.tagName.toLowerCase();
    if (rest.some(el => el.tagName !== first.tagName)) return null;
    const names = stableClasses(first).filter(name => rest.every(el => el.classList.contains(name))).slice(0, 4);
    const role = first.getAttribute('role') || '';
    const type = tag === 'input' ? first.type : '';
    const attr = type ? `[type="${type}"]` : /^[a-z]{1,20}$/.test(role) && rest.every(el => el.getAttribute('role') === role) ? `[role="${role}"]` : '';
    return {selector: `${tag}${names.map(name => `.${name}`).join('')}${attr}`, specific: Boolean(names.length || attr)};
  };
  // Layout only: tag, class and role names. Never page text, ids, or addresses.
  function learn(question) {
    const els = question.choices.map(choice => choice.el);
    const choice = shared(els);
    if (!choice) return null;
    const box = commonAncestor(els);
    const list = box && box !== document.body && box !== document.documentElement ? shared([box]) : null;
    if (!choice.specific && !list?.specific) return null;
    const recipe = {v: 1, list: list?.specific ? list.selector : null, choice: choice.selector};
    const own = recipeGroups(recipe).find(group => group.includes(els[0]));
    if (!own || own.length !== els.length || !els.every(el => own.includes(el))) return null;
    return recipe;
  }

  /* ---------- Site check ---------- */
  function looksGraded() {
    if (document.querySelector('[data-graded="true"]')) return true;
    const text = clean([document.title, ...[...document.querySelectorAll('h1, h2, h3, [role="heading"], .breadcrumb, .assignment-title, [class*="instruction" i]')].filter(visible).slice(0, 40).map(el => el.textContent)].join(' . ')).slice(0, 6000);
    if (/\b(?:ungraded|not graded|non-graded|practice)\b/i.test(text)) return false;
    return /\b(?:final exam|midterm|proctored|graded (?:quiz|assignment|test|exam|homework)|(?:is|will be) graded|counts? towards? your (?:final |course )?grade)\b/i.test(text);
  }
  function summary() {
    const questions = scan();
    return {
      host: location.hostname,
      origin: location.origin,
      single: questions.filter(question => question.kind === 'radio').length,
      multiple: questions.filter(question => question.kind === 'checkbox').length,
      fields: textFields(document).length,
      learned: questions.some(question => question.recipe),
      graded: looksGraded(),
      // Frames from other sites that Chrome may not let AuraSolve open.
      frames: [...document.querySelectorAll('iframe')].filter(frame => {
        const box = frame.getBoundingClientRect();
        return visible(frame) && box.width > 300 && box.height > 200;
      }).map(frame => { try { return new URL(frame.src, location.href).origin; } catch { return ''; } }).filter(origin => /^https?:/.test(origin)),
    };
  }

  globalThis.__auraSiteMC = {scan, find, extract, current, select, learn, recipeKey, summary};
})();
