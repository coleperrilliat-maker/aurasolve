import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadGForms() {
  const mcSrc = fs.readFileSync(new URL('../src/content/canvas-mc.js', import.meta.url), 'utf8');
  const gfSrc = fs.readFileSync(new URL('../src/content/gforms-solver.js', import.meta.url), 'utf8');
  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    Event: class Event { constructor(type, opts) { this.type = type; this.bubbles = Boolean(opts?.bubbles); } },
  });
  context.globalThis = context;
  vm.runInContext(mcSrc, context);
  vm.runInContext(gfSrc, context);
  // Running twice must not throw or overwrite.
  vm.runInContext(gfSrc, context);
  return {mc: context.__auraCanvasMC, gf: context.__auraGForms};
}

function el(tag, attrs = {}, children = []) {
  const dataset = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      dataset[camel] = v;
    }
  }
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    attrs: {...attrs},
    dataset,
    classList: {
      set: new Set(String(attrs.class || '').split(/\s+/).filter(Boolean)),
      contains(name) { return this.set.has(name); },
    },
    childNodes: [],
    children: [],
    parentElement: null,
    nextElementSibling: null,
    id: attrs.id || '',
    type: attrs.type || '',
    alt: attrs.alt || '',
    title: attrs.title || '',
    src: attrs.src || '',
    currentSrc: attrs.src || '',
    naturalWidth: attrs.naturalWidth || 0,
    naturalHeight: attrs.naturalHeight || 0,
    disabled: Boolean(attrs.disabled),
    readOnly: Boolean(attrs.readOnly),
    value: attrs.value ?? '',
    focused: false,
    events: [],
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    setAttribute(name, val) { this.attrs[name] = String(val); },
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); },
    get textContent() { return this._text !== undefined ? this._text : this.childNodes.map(c => c.textContent).join(''); },
    set textContent(v) { this._text = String(v ?? ''); },
    get innerText() { return this.textContent; },
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some(part => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (part.startsWith('[')) {
          const m = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (!m) return false;
          const val = this.getAttribute(m[1]);
          return m[2] === undefined ? val !== null : val === m[2];
        }
        const notType = part.match(/^([a-z0-9_-]+):not\(\[type\]\)$/i);
        if (notType) return this.tagName === notType[1].toUpperCase() && !this.type;
        const tm = part.match(/^([a-z0-9_-]+)(?:\[type="([^"]+)"\])?$/i);
        if (tm) return this.tagName === tm[1].toUpperCase() && (!tm[2] || this.type === tm[2]);
        return false;
      });
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    querySelectorAll(selector) {
      const out = [];
      const visit = cur => {
        for (const child of cur.children) {
          if (child.matches(selector)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    },
    querySelector(selector) {
      for (const branch of selector.split(',').map(s => s.trim())) {
        const parts = branch.split(/\s+/);
        if (parts.length === 1) {
          const hit = this.querySelectorAll(parts[0])[0];
          if (hit) return hit;
        } else {
          let parents = [this];
          for (const part of parts) parents = parents.flatMap(p => p.querySelectorAll(part));
          if (parents[0]) return parents[0];
        }
      }
      return null;
    },
    getBoundingClientRect() { return {left: 10, top: 20, right: 410, bottom: 240, width: 400, height: 220}; },
    focus() { this.focused = true; },
    blur() { this.focused = false; },
    dispatchEvent(evt) { this.events.push(evt?.type); },
    click() {
      const role = this.getAttribute('role');
      if (role === 'radio') {
        const group = this.closest('[role="radiogroup"]') || this.ownerDocument;
        for (const r of group?.querySelectorAll?.('[role="radio"]') || []) r.setAttribute('aria-checked', 'false');
        this.setAttribute('aria-checked', 'true');
      } else if (role === 'checkbox') {
        this.setAttribute('aria-checked', this.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
      } else if (role === 'option') {
        this.setAttribute('aria-selected', 'true');
        const box = this.closest('.Qr7Oae')?.querySelector('[role="listbox"]');
        if (box) box.textContent = this.dataset.value || this.textContent;
      }
    },
  };
  for (const child of children) {
    const c = typeof child === 'string' ? {nodeType: 3, textContent: child} : child;
    if (c.nodeType === 1) {
      if (node.children.length) node.children[node.children.length - 1].nextElementSibling = c;
      c.parentElement = node;
      node.children.push(c);
    }
    node.childNodes.push(c);
  }
  return node;
}

function attachDoc(root) {
  const doc = {
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const walk = n => {
    if (n.nodeType !== 1) return;
    n.ownerDocument = doc;
    for (const c of n.children) walk(c);
  };
  walk(root);
  return doc;
}

test('Google Forms radio & image detection uses vision + medium effort and selects choice', async () => {
  const {gf} = loadGForms();
  const r1 = el('div', {role: 'radio', 'data-value': 'x < 1', 'aria-checked': 'false'});
  const r2 = el('div', {role: 'radio', 'data-value': 'x <= 1', 'aria-checked': 'false'});
  const item = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['Which inequality is shown? *'])]),
    el('img', {src: 'https://lh3.googleusercontent.com/graph', alt: 'Number line', naturalWidth: 400, naturalHeight: 120}),
    el('div', {role: 'radiogroup'}, [el('label', {}, [r1, 'x < 1']), el('label', {}, [r2, 'x <= 1'])]),
  ]);
  attachDoc(item);

  const extracted = gf.extractGoogleFormQuestion(item);
  assert.equal(extracted.kind, 'radio');
  assert.equal(extracted.needsVision, true);
  assert.equal(extracted.effort, 'medium');
  assert.equal(extracted.questionText, 'Which inequality is shown?');
  assert.deepEqual([...extracted.choices.map(c => c.label)], ['x < 1', 'x <= 1']);

  await gf.applyGoogleFormReply(extracted, 'Question 1: B');
  assert.equal(r1.getAttribute('aria-checked'), 'false');
  assert.equal(r2.getAttribute('aria-checked'), 'true');
});

test('Google Forms checkboxes walk past nested listitem choices and toggle boxes cleanly', async () => {
  const {gf} = loadGForms();
  const c1 = el('div', {role: 'checkbox', 'data-answer-value': 'y = -x - 3', 'aria-checked': 'false'});
  const c2 = el('div', {role: 'checkbox', 'data-answer-value': 'y = -2x - 6', 'aria-checked': 'true'});
  const c3 = el('div', {role: 'checkbox', 'data-answer-value': 'y = -2x - 5', 'aria-checked': 'false'});
  const nestedLabel = el('span', {}, ['y = -2x - 6']);
  const item = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['Select all equations satisfied by (-2, -1).'])]),
    el('div', {role: 'list'}, [
      el('div', {role: 'listitem'}, [el('label', {}, [c1, 'y = -x - 3'])]),
      el('div', {role: 'listitem'}, [el('label', {}, [c2, nestedLabel])]),
      el('div', {role: 'listitem'}, [el('label', {}, [c3, 'y = -2x - 5'])]),
    ]),
  ]);
  attachDoc(item);

  // Highlighting inside a nested checkbox choice still resolves the outer question card
  assert.equal(gf.findFormQuestion(nestedLabel), item);

  const extracted = gf.extractGoogleFormQuestion(item);
  assert.equal(extracted.kind, 'checkbox');
  await gf.applyGoogleFormReply(extracted, 'Question 1: A, C');
  assert.equal(c1.getAttribute('aria-checked'), 'true');
  assert.equal(c2.getAttribute('aria-checked'), 'false');
  assert.equal(c3.getAttribute('aria-checked'), 'true');
});

test('Google Forms dropdown, multiple-choice grid, and checkbox grid extract, parse, and verify', async () => {
  const {gf} = loadGForms();

  // Dropdown
  const listbox = el('div', {role: 'listbox'}, [
    el('div', {role: 'option', 'data-value': ''}, ['Choose']),
    el('div', {role: 'option', 'data-value': 'Slope'}, ['Slope']),
    el('div', {role: 'option', 'data-value': 'Intercept'}, ['Intercept']),
  ]);
  const ddItem = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['What is m in y = mx + b?'])]),
    listbox,
  ]);
  attachDoc(ddItem);
  const ddEx = gf.extractGoogleFormQuestion(ddItem);
  assert.equal(ddEx.kind, 'dropdown');
  assert.equal(ddEx.effort, 'medium');
  await gf.applyGoogleFormReply(ddEx, 'What is m in y = mx + b?: Slope');
  assert.equal(listbox.textContent, 'Slope');

  // Multiple-choice Grid
  const g1a = el('div', {role: 'radio', 'data-value': 'x > -6', 'aria-checked': 'false'});
  const g1b = el('div', {role: 'radio', 'data-value': 'x <= 1', 'aria-checked': 'false'});
  const g2a = el('div', {role: 'radio', 'data-value': 'x > -6', 'aria-checked': 'false'});
  const g2b = el('div', {role: 'radio', 'data-value': 'x <= 1', 'aria-checked': 'false'});
  const gridItem = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['Match each description'])]),
    el('div', {role: 'radiogroup', 'aria-label': 'open circle, arrow right of -6'}, [g1a, g1b]),
    el('div', {role: 'radiogroup', 'aria-label': 'closed circle, arrow left of 1'}, [g2a, g2b]),
  ]);
  attachDoc(gridItem);
  const gridEx = gf.extractGoogleFormQuestion(gridItem);
  assert.equal(gridEx.kind, 'grid');
  assert.equal(gridEx.effort, 'medium');
  await gf.applyGoogleFormReply(gridEx, 'open circle, arrow right of -6: x > -6\nclosed circle, arrow left of 1: x ≤ 1');
  assert.equal(g1a.getAttribute('aria-checked'), 'true');
  assert.equal(g2b.getAttribute('aria-checked'), 'true');

  // Checkbox Grid
  const cg1a = el('div', {role: 'checkbox', 'data-answer-value': 'Even', 'aria-checked': 'false'});
  const cg1b = el('div', {role: 'checkbox', 'data-answer-value': 'Prime', 'aria-checked': 'false'});
  const cg2a = el('div', {role: 'checkbox', 'data-answer-value': 'Even', 'aria-checked': 'false'});
  const cg2b = el('div', {role: 'checkbox', 'data-answer-value': 'Prime', 'aria-checked': 'false'});
  const cgridItem = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['Classify each number'])]),
    el('div', {role: 'group', 'aria-label': '2'}, [cg1a, cg1b]),
    el('div', {role: 'group', 'aria-label': '4'}, [cg2a, cg2b]),
  ]);
  attachDoc(cgridItem);
  const cgridEx = gf.extractGoogleFormQuestion(cgridItem);
  assert.equal(cgridEx.kind, 'checkgrid');
  await gf.applyGoogleFormReply(cgridEx, '2: Even, Prime\n4: Even');
  assert.equal(cg1a.getAttribute('aria-checked'), 'true');
  assert.equal(cg1b.getAttribute('aria-checked'), 'true');
  assert.equal(cg2a.getAttribute('aria-checked'), 'true');
  assert.equal(cg2b.getAttribute('aria-checked'), 'false');
});

test('Google Forms written short-answer, paragraph, date, and time fields extract, parse, and verify', async () => {
  const {gf} = loadGForms();

  // Short answer equation
  const textInput = el('input', {type: 'text', 'aria-label': 'Your answer'});
  const textItem = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['Convert 2x - y = 6 into slope-intercept form.'])]),
    textInput,
  ]);
  attachDoc(textItem);
  const textEx = gf.extractGoogleFormQuestion(textItem);
  assert.equal(textEx.kind, 'text');
  await gf.applyGoogleFormReply(textEx, 'Question 1: y=2x-6');
  assert.equal(textInput.value, 'y = 2x - 6');

  // Paragraph
  const area = el('textarea', {'aria-label': 'Your answer'});
  const paraItem = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['Explain why parallel lines never meet.'])]),
    area,
  ]);
  attachDoc(paraItem);
  const paraEx = gf.extractGoogleFormQuestion(paraItem);
  assert.equal(paraEx.fields[0].kind, 'essay');
  await gf.applyGoogleFormReply(paraEx, 'Question 1: They share the same slope and different intercepts.');
  assert.equal(area.value, 'They share the same slope and different intercepts.');

  // Date (split month/day/year)
  const month = el('input', {type: 'text', 'aria-label': 'Month'});
  const day = el('input', {type: 'text', 'aria-label': 'Day of the month'});
  const year = el('input', {type: 'text', 'aria-label': 'Year'});
  const dateItem = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['When was the Declaration signed?'])]),
    month, day, year,
  ]);
  attachDoc(dateItem);
  const dateEx = gf.extractGoogleFormQuestion(dateItem);
  assert.equal(dateEx.kind, 'date');
  await gf.applyGoogleFormReply(dateEx, 'Question 1: 1776-07-04');
  assert.equal(month.value, '07');
  assert.equal(day.value, '04');
  assert.equal(year.value, '1776');

  // Time (split hour/minute + AM/PM listbox)
  const hour = el('input', {type: 'text', 'aria-label': 'Hour'});
  const minute = el('input', {type: 'text', 'aria-label': 'Minute'});
  const mer = el('div', {role: 'listbox'}, [
    el('div', {role: 'option', 'data-value': 'AM'}, ['AM']),
    el('div', {role: 'option', 'data-value': 'PM'}, ['PM']),
  ]);
  const timeItem = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['What time is 2:30 PM?'])]),
    hour, minute, mer,
  ]);
  attachDoc(timeItem);
  const timeEx = gf.extractGoogleFormQuestion(timeItem);
  assert.equal(timeEx.kind, 'time');
  await gf.applyGoogleFormReply(timeEx, 'Question 1: 14:30');
  assert.equal(hour.value, '02');
  assert.equal(minute.value, '30');
  assert.equal(mer.textContent, 'PM');
});

test('Google Forms grids handle hidden clone tables, real row/column DOM wrappers, async aria-checked, and markdown replies', async () => {
  const {gf} = loadGForms();

  // Simulate Wiz async aria-checked update (40ms after click) on grid radios without data-value.
  const asyncRadio = (ariaLabel) => {
    const r = el('div', {role: 'radio', 'aria-label': ariaLabel, 'aria-checked': 'false'});
    r.click = () => {
      setTimeout(() => {
        const group = r.closest('[role="radiogroup"]');
        if (group) {
          for (const other of group.querySelectorAll('[role="radio"]')) other.setAttribute('aria-checked', 'false');
        }
        r.setAttribute('aria-checked', 'true');
      }, 35);
    };
    return r;
  };

  const r1c1 = asyncRadio('Makes proteins, response for Ribosome');
  const r1c2 = asyncRadio('Controls entry and exit, response for Ribosome');
  const r1c3 = asyncRadio('Performs photosynthesis, response for Ribosome');
  const r2c1 = asyncRadio('Makes proteins, response for Cell membrane');
  const r2c2 = asyncRadio('Controls entry and exit, response for Cell membrane');
  const r2c3 = asyncRadio('Performs photosynthesis, response for Cell membrane');
  const r3c1 = asyncRadio('Makes proteins, response for Chloroplast');
  const r3c2 = asyncRadio('Controls entry and exit, response for Chloroplast');
  const r3c3 = asyncRadio('Performs photosynthesis, response for Chloroplast');

  // Real Google Forms wraps each row in a <span role="presentation"> inside [role="radiogroup"]
  // AND appends a duplicate .ufh7vf[aria-hidden="true"] shadow table with empty data-value radios.
  const makeRow = (rowName, cells) => el('div', {class: 'lLfZXe fnxRtf EzyPc', role: 'radiogroup'}, [
    el('span', {role: 'presentation', class: 'H2Gmcc'}, [
      el('div', {class: 'V4d7Ke wzWPxe OIC90c'}, [rowName]),
      ...cells.map(c => el('div', {class: 'V4d7Ke'}, [el('div', {class: 'd7L4fc'}, [c])])),
    ]),
  ]);

  const hiddenClone = el('div', {class: 'ufh7vf', 'aria-hidden': 'true'}, [
    el('div', {role: 'radiogroup'}, [
      el('div', {role: 'radio', 'data-value': '', 'aria-checked': 'false'}),
      el('div', {role: 'radio', 'data-value': '', 'aria-checked': 'false'}),
      el('div', {role: 'radio', 'data-value': '', 'aria-checked': 'false'}),
    ]),
  ]);

  const heading = el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['Match each item with its column. *'])]);
  const headerWrap = el('div', {class: 'M4DNQ'}, [heading]);
  const pointsBadge = el('div', {class: 'points'}, ['3 points']);
  const gridCard = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {class: 'z12JJ'}, [headerWrap, pointsBadge]),
    el('div', {class: 'gTGYUd'}, [
      el('div', {class: 'ssX1Bd'}, [
        el('div', {class: 'V4d7Ke wzWPxe'}, ['']),
        el('div', {class: 'V4d7Ke OIC90c'}, ['Makes proteins']),
        el('div', {class: 'V4d7Ke OIC90c'}, ['Controls entry and exit']),
        el('div', {class: 'V4d7Ke OIC90c'}, ['Performs photosynthesis']),
      ]),
      makeRow('Ribosome', [r1c1, r1c2, r1c3]),
      makeRow('Cell membrane', [r2c1, r2c2, r2c3]),
      makeRow('Chloroplast', [r3c1, r3c2, r3c3]),
    ]),
    hiddenClone,
  ]);
  attachDoc(gridCard);

  const ex = gf.extractGoogleFormQuestion(gridCard);
  assert.equal(ex.kind, 'grid');
  assert.equal(ex.gridRows.length, 3);
  assert.deepEqual([...ex.gridRows.map(r => r.label)], ['Ribosome', 'Cell membrane', 'Chloroplast']);
  assert.deepEqual([...ex.gridRows[0].options.map(o => o.label)], ['Makes proteins', 'Controls entry and exit', 'Performs photosynthesis']);
  assert.ok(!ex.questionText.includes('3 points'));

  // Simulate ASK_INSTRUCTIONS markdown formatting with **Answer:**, bold, bullets, dashes, and trailing tutor steps.
  const markdownReply = [
    '**Answer:**',
    '- **Ribosome:** **Makes proteins**',
    '- **Cell membrane** – Controls entry and exit',
    '- **Chloroplast** - Performs photosynthesis (in plant cells)',
    '- Ribosomes synthesize proteins.',
    '- Note: each row maps to one column.',
  ].join('\n');
  await gf.applyGoogleFormReply(ex, markdownReply);
  assert.equal(r1c1.getAttribute('aria-checked'), 'true');
  assert.equal(r2c2.getAttribute('aria-checked'), 'true');
  assert.equal(r3c3.getAttribute('aria-checked'), 'true');

  // Single-line semicolon-separated reply + nested outer [role="group"] checkbox grid.
  const b1a = el('div', {role: 'checkbox', 'aria-label': 'Alpha, response for First', 'aria-checked': 'false'});
  const b1b = el('div', {role: 'checkbox', 'aria-label': 'Beta, response for First', 'aria-checked': 'false'});
  const b2a = el('div', {role: 'checkbox', 'aria-label': 'Alpha, response for Second', 'aria-checked': 'false'});
  const b2b = el('div', {role: 'checkbox', 'aria-label': 'Beta, response for Second', 'aria-checked': 'false'});
  const nestedCheckGrid = el('div', {class: 'Qr7Oae', role: 'listitem'}, [
    el('div', {role: 'heading'}, [el('span', {class: 'M7eMe'}, ['Select all that apply per row'])]),
    el('div', {role: 'group'}, [
      el('div', {role: 'group'}, [
        el('span', {role: 'presentation'}, [el('div', {class: 'V4d7Ke wzWPxe'}, ['First']), b1a, b1b]),
      ]),
      el('div', {role: 'group'}, [
        el('span', {role: 'presentation'}, [el('div', {class: 'V4d7Ke wzWPxe'}, ['Second']), b2a, b2b]),
      ]),
    ]),
  ]);
  attachDoc(nestedCheckGrid);
  const cgEx = gf.extractGoogleFormQuestion(nestedCheckGrid);
  assert.equal(cgEx.kind, 'checkgrid');
  assert.equal(cgEx.gridRows.length, 2);
  assert.deepEqual([...cgEx.gridRows.map(r => r.label)], ['First', 'Second']);
  assert.deepEqual([...cgEx.gridRows[0].options.map(o => o.label)], ['Alpha', 'Beta']);

  await gf.applyGoogleFormReply(cgEx, '**Answer:**\n- **First:** **Alpha**, **Beta**\n- **Second** – Beta\n- Checked each row.');
  assert.equal(b1a.getAttribute('aria-checked'), 'true');
  assert.equal(b1b.getAttribute('aria-checked'), 'true');
  assert.equal(b2a.getAttribute('aria-checked'), 'false');
  assert.equal(b2b.getAttribute('aria-checked'), 'true');
});
