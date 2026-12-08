import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function loadCanvasMC() {
  const source = fs.readFileSync(new URL('../src/content/canvas-mc.js', import.meta.url), 'utf8');
  const context = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    Event: class Event { constructor(type, opts) { this.type = type; this.bubbles = Boolean(opts?.bubbles); } },
  });
  context.globalThis = context;
  vm.runInContext(source, context);
  // Running twice must not throw or overwrite.
  vm.runInContext(source, context);
  return context.__auraCanvasMC;
}

function el(tag, attrs = {}, children = []) {
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    attrs: {...attrs},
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
    checked: (attrs.type === 'radio' || attrs.type === 'checkbox') ? Boolean(attrs.checked) : undefined,
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; },
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); },
    get textContent() { return this._textOverride !== undefined ? this._textOverride : this.childNodes.map(c => c.textContent).join(''); },
    set textContent(v) { this._textOverride = String(v ?? ''); },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some(part => {
        if (part.startsWith('.')) return this.classList.contains(part.slice(1));
        if (part.startsWith('[')) {
          const m = part.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
          if (!m) return false;
          const val = this.getAttribute(m[1]);
          return m[2] === undefined ? val !== null : val === m[2];
        }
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
      // Support simple descendant selectors like "mjx-assistive-mml math"
      for (const branch of selector.split(',').map(s => s.trim())) {
        const parts = branch.split(/\s+/);
        if (parts.length === 1) {
          const hit = this.querySelectorAll(parts[0])[0];
          if (hit) return hit;
        } else {
          let parents = [this];
          for (const part of parts) {
            parents = parents.flatMap(p => p.querySelectorAll(part));
          }
          if (parents[0]) return parents[0];
        }
      }
      return null;
    },
    getBoundingClientRect() { return {left: 10, top: 20, width: 400, height: 220}; },
    click() {
      if (this.tagName === 'INPUT' && this.type === 'radio') {
        const group = this.ownerDocument?.querySelectorAll?.(`input[type="radio"]`) || [];
        for (const r of group) if (r.attrs.name === this.attrs.name) r.checked = false;
        this.checked = true;
      } else if (this.tagName === 'INPUT' && this.type === 'checkbox') {
        this.checked = !this.checked;
      }
    },
    focus() { this.focused = true; },
    blur() { this.focused = false; },
    dispatchEvent(evt) { this.events.push(evt?.type); },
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
  const byId = new Map();
  const doc = {
    getElementById: id => byId.get(id) || null,
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
  };
  const walk = n => {
    if (n.nodeType !== 1) return;
    n.ownerDocument = doc;
    if (n.id) byId.set(n.id, n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return doc;
}

test('letter mapping supports any number of answer choices', () => {
  const mc = loadCanvasMC();
  assert.equal(mc.letterForIndex(0), 'A');
  assert.equal(mc.letterForIndex(4), 'E');
  assert.equal(mc.letterForIndex(25), 'Z');
  assert.equal(mc.letterForIndex(26), 'AA');
  assert.equal(mc.indexForLetter('A'), 0);
  assert.equal(mc.indexForLetter('C'), 2);
  assert.equal(mc.indexForLetter('AA'), 26);
});

test('extracts KaTeX, MathJax v3, MathJax v2, MathML, superscripts, and Canvas equation images cleanly', () => {
  const mc = loadCanvasMC();

  // KaTeX without duplicating .katex-html
  const katex = el('span', {class: 'katex'}, [
    el('span', {class: 'katex-mathml'}, [
      el('math', {}, [
        el('semantics', {}, [
          el('mrow', {}, [el('mn', {}, ['3']), el('mo', {}, ['+']), el('mn', {}, ['4'])]),
          el('annotation', {encoding: 'application/x-tex'}, ['\\frac{3}{4}x + 1']),
        ]),
      ]),
    ]),
    el('span', {class: 'katex-html', 'aria-hidden': 'true'}, ['3 4 x + 1 garbled']),
  ]);
  const katexRes = mc.extractNodeContent(el('p', {}, ['Solve ', katex, ' = 7']));
  assert.equal(katexRes.text, 'Solve \\frac{3}{4}x + 1 = 7');
  assert.equal(katexRes.needsVision, false);

  // MathJax v3 with assistive MathML fraction and exponent
  const mjx3 = el('mjx-container', {}, [
    el('mjx-assistive-mml', {}, [
      el('math', {}, [
        el('mfrac', {}, [
          el('msup', {}, [el('mi', {}, ['x']), el('mn', {}, ['2'])]),
          el('mn', {}, ['5']),
        ]),
      ]),
    ]),
  ]);
  const mjx3Res = mc.extractNodeContent(el('p', {}, ['Evaluate ', mjx3]));
  assert.equal(mjx3Res.text, 'Evaluate (x^2)/5');
  assert.equal(mjx3Res.needsVision, false);

  // MathJax v2 skips visual wrapper when adjacent <script type="math/tex"> exists
  const mjx2Wrap = el('p', {}, [
    'Find ',
    el('span', {class: 'MathJax'}, ['visual duplicate']),
    el('script', {type: 'math/tex'}, ['\\sqrt{16} + 2']),
  ]);
  const mjx2Res = mc.extractNodeContent(mjx2Wrap);
  assert.equal(mjx2Res.text, 'Find \\sqrt{16} + 2');
  assert.equal(mjx2Res.needsVision, false);

  // Canvas equation image + HTML superscript
  const eqImg = el('img', {
    src: 'https://school.instructure.com/equation_images/%255Cfrac%257B1%257D%257B2%257D',
    alt: 'equation',
  });
  const supRes = mc.extractNodeContent(el('p', {}, ['Factor x', el('sup', {}, ['2']), ' + ', eqImg]));
  assert.equal(supRes.text, 'Factor x^2 + (1)/(2)');
  assert.equal(supRes.needsVision, false);
});

test('marks vision fallback when a non-equation graph image or drawing SVG is present', () => {
  const mc = loadCanvasMC();
  const withGraph = el('div', {}, [
    el('p', {}, ['What is the slope of the line shown below?']),
    el('img', {src: 'https://school.instructure.com/files/42/preview', alt: 'image', naturalWidth: 320, naturalHeight: 240}),
  ]);
  const res = mc.extractNodeContent(withGraph);
  assert.equal(res.needsVision, true);
  assert.equal(res.images.length, 1);

  const withSvg = el('div', {}, [
    el('p', {}, ['Identify the shaded angle:']),
    el('svg', {}, [el('path', {d: 'M0 0 L100 100'})]),
  ]);
  assert.equal(mc.extractNodeContent(withSvg).needsVision, true);

  // Non-equation image WITH descriptive alt text (e.g. "Number line") MUST still require vision!
  const withNamedAlt = el('div', {}, [
    el('p', {}, ['Which inequality is shown on the number line?']),
    el('img', {src: 'http://127.0.0.1:3000/files/99/preview', alt: 'Number line', naturalWidth: 500, naturalHeight: 80}),
  ]);
  const altRes = mc.extractNodeContent(withNamedAlt);
  assert.equal(altRes.needsVision, true);
  assert.equal(altRes.images.length, 1);

  // Visible SVG with aria-hidden="true" MUST still require vision!
  const withAriaHiddenSvg = el('div', {}, [
    el('p', {}, ['Which inequality is shown on the number line?']),
    el('div', {'aria-hidden': 'true'}, [el('svg', {'aria-hidden': 'true'}, [el('line', {x1: '0', x2: '100'}), el('circle', {cx: '50', cy: '10', r: '5'})])]),
  ]);
  const svgHiddenRes = mc.extractNodeContent(withAriaHiddenSvg);
  assert.equal(svgHiddenRes.needsVision, true);
  assert.equal(svgHiddenRes.images.length, 1);
});

test('image multiple-choice uses medium effort and parses **Answer:** and HTML-entity choice replies', async () => {
  const mc = loadCanvasMC();
  const labels = ['x &lt; 1', 'x &gt; 1', 'x &ge; 1', 'x &le; 1'];
  const answers = labels.map((text, idx) =>
    el('div', {class: 'answer'}, [
      el('label', {class: 'answer_row'}, [
        el('input', {type: 'radio', name: 'q8', id: `q8_a${idx}`, 'aria-labelledby': `q8_a${idx}_label`}),
        el('div', {class: 'answer_label', id: `q8_a${idx}_label`}, [text]),
      ]),
    ]),
  );
  const holder = el('div', {class: 'question_holder'}, [
    el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 8'])]),
    el('div', {class: 'question_text'}, [
      el('p', {}, ['Which inequality is shown on the number line?']),
      el('img', {src: 'http://127.0.0.1:3000/files/8/preview', alt: 'Number line graph', naturalWidth: 480, naturalHeight: 90}),
    ]),
    el('div', {class: 'answers'}, answers),
  ]);
  attachDoc(holder);

  const extracted = mc.extractCanvasMC(holder);
  assert.equal(extracted.kind, 'radio');
  assert.equal(extracted.needsVision, true);
  assert.equal(extracted.effort, 'medium');

  // Handles **Answer:** format with explanation steps AND HTML-entity matching
  assert.deepEqual(
    {...mc.parseChoiceReply('**Answer:** D (x <= 1)\n- Closed circle at 1 with arrow pointing left.', extracted.choices)},
    {index: 3, letter: 'D'},
  );
  assert.deepEqual(
    {...mc.parseChoiceReply('**Question 8:** D', extracted.choices)},
    {index: 3, letter: 'D'},
  );
  assert.deepEqual(
    {...mc.parseChoiceReply('**Answer:** \\( x \\le 1 \\)\n- Step 1', extracted.choices)},
    {index: 3, letter: 'D'},
  );
});

test('extracts Canvas MC preserving choice order, handles randomized numbers, formats prompt, parses reply, and verifies selection', async () => {
  const mc = loadCanvasMC();

  function buildQuestion(slope, choicesList) {
    const answers = choicesList.map((text, idx) =>
      el('div', {class: 'answer'}, [
        el('label', {class: 'answer_row'}, [
          el('input', {type: 'radio', name: 'q1', id: `q1_a${idx}`, 'aria-labelledby': `q1_a${idx}_label`}),
          el('div', {class: 'answer_label', id: `q1_a${idx}_label`}, [text]),
        ]),
      ]),
    );
    const holder = el('div', {class: 'question_holder'}, [
      el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 3'])]),
      el('div', {class: 'question_text'}, [`What is the slope of y = ${slope}x + 5?`]),
      el('div', {class: 'answers'}, answers),
    ]);
    attachDoc(holder);
    return holder;
  }

  const qA = buildQuestion(7, ['5', '-7', '7', '1/7', '0']);
  const qB = buildQuestion(9, ['5', '-9', '9', '1/9', '0']);

  const extractedA = mc.extractCanvasMC(qA);
  const extractedB = mc.extractCanvasMC(qB);

  assert.equal(extractedA.questionNumber, 3);
  assert.equal(extractedA.choices.length, 5);
  assert.deepEqual([...extractedA.choices.map(c => `${c.letter}.${c.label}`)], ['A.5', 'B.-7', 'C.7', 'D.1/7', 'E.0']);
  assert.equal(extractedA.needsVision, false);
  assert.notEqual(extractedA.fingerprint, extractedB.fingerprint);
  assert.match(extractedA.prompt, /Reply with ONLY:\nQuestion 3: <LETTER>/);
  assert.match(extractedA.prompt, /Question 3: What is the slope of y = 7x \+ 5\?/);
  assert.match(extractedA.prompt, /A\. 5\nB\. -7\nC\. 7\nD\. 1\/7\nE\. 0/);

  assert.deepEqual({...mc.parseChoiceReply('Question 3: C', extractedA.choices)}, {index: 2, letter: 'C'});
  assert.deepEqual({...mc.parseChoiceReply('Question 1: E', extractedA.choices)}, {index: 4, letter: 'E'});
  assert.deepEqual({...mc.parseChoiceReply('C', extractedA.choices)}, {index: 2, letter: 'C'});
  assert.deepEqual({...mc.parseChoiceReply('1/7', extractedA.choices)}, {index: 3, letter: 'D'});
  assert.equal(mc.parseChoiceReply('Question 3: Z', extractedA.choices), null);

  const selected = await mc.selectAndVerifyChoice(extractedA.choices, 2);
  assert.deepEqual({...selected}, {ok: true, letter: 'C'});
  assert.equal(extractedA.choices[2].input.checked, true);
  assert.equal(extractedA.choices[0].input.checked, false);
});

test('ignores Canvas questions with no answerable controls', () => {
  const mc = loadCanvasMC();
  const empty = el('div', {class: 'question_holder'}, [
    el('div', {class: 'question_text'}, ['Read the instructions above.']),
    el('div', {class: 'answers'}, []),
  ]);
  attachDoc(empty);
  assert.equal(mc.extractCanvasMC(empty), null);
});

test('extracts Canvas matching/dropdown questions with all options per part, uses medium effort, parses "part: answer", and verifies selections', async () => {
  const mc = loadCanvasMC();

  const optionPairs = [
    ['', '[ Choose ]'],
    ['101', 'x > -6'],
    ['102', 'x < 0'],
    ['103', 'x >= 4'],
    ['104', 'x <= 1'],
    ['105', 'x < -6'],
  ];

  const premises = [
    'open circle, arrow right of -6',
    'open circle, arrow left of 0',
    'closed circle, arrow right of 4',
    'closed circle, arrow left of 1',
  ];

  const selects = [];
  const rows = premises.map((text, idx) => {
    const opts = optionPairs.map(([val, label]) => {
      const o = el('option', {value: val}, [label]);
      o.text = label;
      o.selected = false;
      return o;
    });
    const select = el('select', {id: `q17_${idx}`, class: 'question_input'}, opts);
    select.options = opts;
    selects.push(select);
    return el('div', {class: 'answer'}, [
      el('div', {class: 'answer_match'}, [
        el('div', {class: 'answer_match_left'}, [text]),
        el('div', {class: 'answer_match_right'}, [select]),
      ]),
    ]);
  });

  const holder = el('div', {class: 'question_holder matching_question'}, [
    el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 17'])]),
    el('div', {class: 'question_text'}, ['Match each number-line description with its inequality.']),
    el('div', {class: 'answers'}, rows),
  ]);
  attachDoc(holder);

  const extracted = mc.extractCanvasMC(holder);
  assert.equal(extracted.kind, 'dropdown');
  assert.equal(extracted.effort, 'medium');
  assert.equal(extracted.questionNumber, 17);
  assert.equal(extracted.dropdowns.length, 4);
  assert.deepEqual(
    [...extracted.dropdowns.map(d => d.label)],
    premises,
  );
  // Placeholder "[ Choose ]" is stripped; all 5 real options are captured per dropdown
  assert.deepEqual(
    [...extracted.dropdowns[0].options.map(o => o.label)],
    ['x > -6', 'x < 0', 'x >= 4', 'x <= 1', 'x < -6'],
  );
  assert.match(extracted.prompt, /open circle, arrow right of -6: <EXACT OPTION>/);
  assert.match(extracted.prompt, /Options: x > -6 \| x < 0 \| x >= 4 \| x <= 1 \| x < -6/);

  // Parses exact "part: answer" format (including Unicode/LaTeX >= / <= normalization and any order)
  const reply = [
    'closed circle, arrow left of 1: \\( x \\le 1 \\)',
    'open circle, arrow right of -6: x > -6',
    'open circle, arrow left of 0: x < 0',
    'closed circle, arrow right of 4: x ≥ 4',
  ].join('\n');
  const parsed = mc.parseDropdownReply(reply, extracted.dropdowns);
  assert.ok(parsed);
  assert.deepEqual(
    [...parsed.picks.map(p => `${p.value}:${p.label}`)],
    ['101:x > -6', '102:x < 0', '103:x >= 4', '104:x <= 1'],
  );

  const res = await mc.selectAndVerifyDropdowns(extracted.dropdowns, parsed.picks);
  assert.equal(res.ok, true);
  assert.deepEqual([...selects.map(s => s.value)], ['101', '102', '103', '104']);
  assert.ok(selects.every(s => s.focused === false && s.events.includes('change')));
});

test('extracts inline Canvas Multiple Dropdowns questions with distinct options per dropdown', async () => {
  const mc = loadCanvasMC();
  const makeSelect = (id, pairs) => {
    const opts = pairs.map(([val, label]) => {
      const o = el('option', {value: val}, [label]);
      o.text = label;
      o.selected = false;
      return o;
    });
    const s = el('select', {id, class: 'question_input'}, opts);
    s.options = opts;
    return s;
  };
  const s1 = makeSelect('q20_1', [['', '[ Select ]'], ['a', 'positive'], ['b', 'negative']]);
  const s2 = makeSelect('q20_2', [['', '[ Select ]'], ['c', 'upward'], ['d', 'downward']]);
  const holder = el('div', {class: 'question_holder multiple_dropdowns_question'}, [
    el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 20'])]),
    el('div', {class: 'question_text'}, [
      'A line with slope 3 has a ',
      s1,
      ' slope and slants ',
      s2,
      ' from left to right.',
    ]),
  ]);
  attachDoc(holder);

  const extracted = mc.extractCanvasMC(holder);
  assert.equal(extracted.kind, 'dropdown');
  assert.equal(extracted.questionText, 'A line with slope 3 has a [Part 1] slope and slants [Part 2] from left to right.');
  assert.deepEqual([...extracted.dropdowns[0].options.map(o => o.label)], ['positive', 'negative']);
  assert.deepEqual([...extracted.dropdowns[1].options.map(o => o.label)], ['upward', 'downward']);

  const parsed = mc.parseDropdownReply('Part 1: positive\nPart 2: upward', extracted.dropdowns);
  assert.deepEqual([...parsed.picks.map(p => p.value)], ['a', 'c']);
  const res = await mc.selectAndVerifyDropdowns(extracted.dropdowns, parsed.picks);
  assert.equal(res.ok, true);
  assert.equal(s1.value, 'a');
  assert.equal(s2.value, 'c');
});

test('extracts Canvas written short-answer & equation questions, parses replies, writes and verifies input box', async () => {
  const mc = loadCanvasMC();
  const input = el('input', {type: 'text', class: 'question_input', name: 'question_5'});
  const holder = el('div', {class: 'question_holder'}, [
    el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 5'])]),
    el('div', {class: 'question_text'}, ['Convert 2x - y = 6 into slope-intercept form.']),
    el('div', {class: 'answers'}, [
      el('input', {type: 'hidden', name: 'authenticity_token', value: 'abc'}),
      el('textarea', {class: 'textarea_question_text'}, []),
      el('div', {class: 'answer'}, [input]),
    ]),
  ]);
  attachDoc(holder);

  const extracted = mc.extractCanvasMC(holder);
  assert.equal(extracted.kind, 'text');
  assert.equal(extracted.questionNumber, 5);
  assert.equal(extracted.fields.length, 1);
  assert.equal(extracted.fields[0].kind, 'text');
  assert.equal(extracted.needsVision, false);
  assert.match(extracted.prompt, /Question 5: <ANSWER>/);
  assert.match(extracted.prompt, /include BOTH sides/i);

  // Parses plain Question N format and spaces equation cleanly
  const p1 = mc.parseTextReply('Question 5: y=2x-6', extracted.fields);
  assert.deepEqual([...p1.values], ['y = 2x - 6']);

  // Also parses **Answer:** with LaTeX + tutor bullet steps cleanly
  const p2 = mc.parseTextReply('**Answer:** \\( y = -5x + 8 \\)\n- Step 1: Isolate y.', extracted.fields);
  assert.deepEqual([...p2.values], ['y = -5x + 8']);

  const res = await mc.fillAndVerifyTextFields(extracted.fields, p1.values);
  assert.equal(res.ok, true);
  assert.equal(input.value, 'y = 2x - 6');
  assert.equal(input.focused, false);
  assert.ok(input.events.includes('input'));
  assert.ok(input.events.includes('change'));
});

test('extracts Canvas numerical and fill-in-multiple-blanks questions and fills every blank in order', async () => {
  const mc = loadCanvasMC();

  // Numerical question with type="number"
  const numInput = el('input', {type: 'number', class: 'question_input numerical_question_input'});
  const numHolder = el('div', {class: 'question_holder numerical_question'}, [
    el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 6'])]),
    el('div', {class: 'question_text'}, ['Compute -3 / 4 as a number.']),
    el('div', {class: 'answers'}, [numInput]),
  ]);
  attachDoc(numHolder);

  const numEx = mc.extractCanvasMC(numHolder);
  assert.equal(numEx.kind, 'text');
  assert.equal(numEx.fields[0].kind, 'numeric');
  assert.match(numEx.prompt, /Question 6: <NUMBER>/);
  const numParsed = mc.parseTextReply('Question 6: \\frac{-3}{4}', numEx.fields);
  assert.deepEqual([...numParsed.values], ['-0.75']);
  const numRes = await mc.fillAndVerifyTextFields(numEx.fields, numParsed.values);
  assert.equal(numRes.ok, true);
  assert.equal(numInput.value, '-0.75');

  // Fill-in-Multiple-Blanks inline inside .question_text
  const blank1 = el('input', {type: 'text', class: 'question_input', name: 'q7_a'});
  const blank2 = el('input', {type: 'text', class: 'question_input', name: 'q7_b'});
  const fmbHolder = el('div', {class: 'question_holder fill_in_multiple_blanks_question'}, [
    el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 7'])]),
    el('div', {class: 'question_text'}, [
      'For y = 2x + 5, the slope is ',
      blank1,
      ' and the y-intercept is ',
      blank2,
      '.',
    ]),
  ]);
  attachDoc(fmbHolder);

  const fmbEx = mc.extractCanvasMC(fmbHolder);
  assert.equal(fmbEx.kind, 'text');
  assert.equal(fmbEx.fields.length, 2);
  assert.equal(fmbEx.questionText, 'For y = 2x + 5, the slope is [Blank 1] and the y-intercept is [Blank 2].');
  assert.match(fmbEx.prompt, /Blank 1: <ANSWER 1>\nBlank 2: <ANSWER 2>/);

  const fmbParsed = mc.parseTextReply('Blank 1: 2\nBlank 2: 5', fmbEx.fields);
  assert.deepEqual([...fmbParsed.values], ['2', '5']);

  // Preserves coordinate pairs when falling back to comma split
  const coordParsed = mc.parseTextReply('(-2, -1), (4, 1)', fmbEx.fields);
  assert.deepEqual([...coordParsed.values], ['(-2, -1)', '(4, 1)']);

  const fmbRes = await mc.fillAndVerifyTextFields(fmbEx.fields, fmbParsed.values);
  assert.equal(fmbRes.ok, true);
  assert.equal(blank1.value, '2');
  assert.equal(blank2.value, '5');
});

test('extracts Canvas essay textarea and TinyMCE iframe questions and preserves multi-line text', async () => {
  const mc = loadCanvasMC();
  const hiddenTextarea = el('textarea', {id: 'q8_input', class: 'question_input'});
  // Simulate TinyMCE hiding the backing textarea via a contenteditable iframe body
  const tinyBody = el('body', {contenteditable: 'true'});
  tinyBody.isContentEditable = true;
  const iframe = el('iframe', {id: 'q8_input_ifr'});
  iframe.contentDocument = {body: tinyBody};

  // Mark textarea hidden via [hidden] parent wrapper so TinyMCE fallback activates
  const essayHolder = el('div', {class: 'question_holder essay_question'}, [
    el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 8'])]),
    el('div', {class: 'question_text'}, ['Explain why parallel lines never intersect.']),
    el('div', {class: 'answers'}, [
      el('div', {hidden: ''}, [hiddenTextarea]),
      el('div', {class: 'tox-edit-area'}, [iframe]),
    ]),
  ]);
  attachDoc(essayHolder);

  const extracted = mc.extractCanvasMC(essayHolder);
  assert.equal(extracted.kind, 'text');
  assert.equal(extracted.fields.length, 1);
  assert.equal(extracted.fields[0].kind, 'essay');
  assert.equal(extracted.fields[0].isContentEditable, true);
  assert.equal(extracted.fields[0].textarea, hiddenTextarea);

  const parsed = mc.parseTextReply('Question 8: Parallel lines have the same slope.\nThey have different y-intercepts so they never cross.', extracted.fields);
  assert.deepEqual([...parsed.values], ['Parallel lines have the same slope.\nThey have different y-intercepts so they never cross.']);

  const res = await mc.fillAndVerifyTextFields(extracted.fields, parsed.values);
  assert.equal(res.ok, true);
  assert.equal(tinyBody.textContent, 'Parallel lines have the same slope.\nThey have different y-intercepts so they never cross.');
  assert.equal(hiddenTextarea.value, 'Parallel lines have the same slope.\nThey have different y-intercepts so they never cross.');
});

test('extracts Canvas checkbox questions, parses single or multiple letters, selects/unchecks boxes, and verifies all states', async () => {
  const mc = loadCanvasMC();
  const labels = ['y = 2x', 'y = 2x + 1', 'y = x + 2', 'y = -2x + 1', 'y = 2x + 4'];
  const answers = labels.map((text, idx) =>
    el('div', {class: 'answer'}, [
      el('label', {class: 'answer_row'}, [
        el('input', {type: 'hidden', name: `q12_a${idx}`, value: '0'}),
        el('input', {type: 'checkbox', name: `q12_a${idx}`, id: `q12_a${idx}`, 'aria-labelledby': `q12_a${idx}_label`, checked: idx === 2}),
        el('div', {class: 'answer_label', id: `q12_a${idx}_label`}, [text]),
      ]),
    ]),
  );
  const holder = el('div', {class: 'question_holder'}, [
    el('div', {class: 'header'}, [el('span', {class: 'question_name'}, ['Question 12'])]),
    el('div', {class: 'question_text'}, ['Select all lines parallel to y = 2x + 7.']),
    el('div', {class: 'answers'}, answers),
  ]);
  attachDoc(holder);

  const extracted = mc.extractCanvasMC(holder);
  assert.equal(extracted.kind, 'checkbox');
  assert.equal(extracted.questionNumber, 12);
  assert.equal(extracted.choices.length, 5);
  assert.match(extracted.prompt, /select-all-that-apply/i);
  assert.match(extracted.prompt, /Question 12: <LETTERS separated by commas>/);

  // Multi-box replies in various formats
  const multi = mc.parseCheckboxReply('Question 12: A, B, E', extracted.choices);
  assert.deepEqual([...multi.indices], [0, 1, 4]);
  assert.deepEqual([...multi.letters], ['A', 'B', 'E']);

  const spaced = mc.parseCheckboxReply('Question 12: A B E', extracted.choices);
  assert.deepEqual([...spaced.indices], [0, 1, 4]);

  const multiline = mc.parseCheckboxReply('A\nB\nE', extracted.choices);
  assert.deepEqual([...multiline.indices], [0, 1, 4]);

  // Single-box reply still works
  const single = mc.parseCheckboxReply('Question 12: B', extracted.choices);
  assert.deepEqual([...single.indices], [1]);
  assert.deepEqual([...single.letters], ['B']);

  // Selects A, B, E and unchecks previously checked C (index 2)
  const res = await mc.selectAndVerifyCheckboxes(extracted.choices, multi.indices);
  assert.equal(res.ok, true);
  assert.deepEqual([...res.letters], ['A', 'B', 'E']);
  assert.deepEqual(
    [...extracted.choices.map(c => c.input.checked)],
    [true, true, false, false, true],
  );
});
