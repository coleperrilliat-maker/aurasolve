// Canvas question extractor, prompt formatter, reply parser, and verified
// answer applier (multiple choice, checkboxes, dropdowns/matching, and
// written/text inputs). Loaded as a classic content script before bootstrap.js
// so it works in every frame without dynamic imports.
(() => {
  if (globalThis.__auraCanvasMC) return;

  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const GENERIC_ALT = /^(image|img|equation|latex|math|formula|picture|photo|icon)$/i;
  const GENERIC_FIELD_LABEL = /^(answer|blank|input|text|response|type\s+your\s+answer|enter\s+(?:your\s+)?answer|question\s*\d*|choose|select)$/i;
  const BLANK_OPTION = /^(?:select|choose|\[\s*(?:select|choose)\s*\]|--\s*(?:select|choose)\s*--|-+)$/i;
  const NON_TEXT_TYPES = new Set(['hidden', 'radio', 'checkbox', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color']);
  const EQUATION_HINT = /slope-intercept|slope intercept|standard form|point-slope|point slope|equal sign|write (?:an?|the) equation/i;

  function letterForIndex(index) {
    let n = index;
    let out = '';
    do {
      out = String.fromCharCode(65 + (n % 26)) + out;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return out;
  }

  function indexForLetter(letter) {
    const cleanLetter = String(letter || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (!cleanLetter) return -1;
    let value = 0;
    for (let i = 0; i < cleanLetter.length; i++) {
      value = value * 26 + (cleanLetter.charCodeAt(i) - 64);
    }
    return value - 1;
  }

  function decodeEquationSrc(src) {
    const match = String(src || '').match(/equation_images\/([^/?#]+)/i);
    if (!match) return '';
    let text = match[1];
    for (let pass = 0; pass < 2 && /%[0-9a-f]{2}/i.test(text); pass++) {
      try { text = decodeURIComponent(text); } catch { break; }
    }
    return clean(text
      .replace(/\\left|\\right|\\,/g, '')
      .replace(/\\times|\\cdot/g, '*')
      .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)')
      .replace(/[{}]/g, ''));
  }

  function wrapIfCompound(text) {
    const trimmed = clean(text);
    if (!trimmed) return '';
    return /^[a-z0-9.]+$/i.test(trimmed) ? trimmed : `(${trimmed})`;
  }

  function extractMathML(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1) return '';
    const tag = String(node.tagName || '').toLowerCase().replace(/^.*:/, '');
    const children = [...(node.children || [])];

    if (tag === 'semantics') {
      const tex = node.querySelector?.('annotation[encoding*="tex" i], annotation[encoding*="latex" i], annotation');
      if (tex && clean(tex.textContent)) return clean(tex.textContent);
      return children.length ? extractMathML(children[0]) : clean(node.textContent);
    }
    if (tag === 'annotation' || tag === 'annotation-xml') return '';
    if (tag === 'mfrac' && children.length >= 2) {
      return `${wrapIfCompound(extractMathML(children[0]))}/${wrapIfCompound(extractMathML(children[1]))}`;
    }
    if (tag === 'msup' && children.length >= 2) {
      return `${wrapIfCompound(extractMathML(children[0]))}^${wrapIfCompound(extractMathML(children[1]))}`;
    }
    if (tag === 'msub' && children.length >= 2) {
      return `${wrapIfCompound(extractMathML(children[0]))}_${wrapIfCompound(extractMathML(children[1]))}`;
    }
    if (tag === 'msubsup' && children.length >= 3) {
      return `${wrapIfCompound(extractMathML(children[0]))}_${wrapIfCompound(extractMathML(children[1]))}^${wrapIfCompound(extractMathML(children[2]))}`;
    }
    if (tag === 'msqrt') {
      const inner = clean(children.map(extractMathML).join(' '));
      return inner ? `sqrt(${inner})` : '';
    }
    if (tag === 'mroot' && children.length >= 2) {
      return `root(${clean(extractMathML(children[1]))}, ${clean(extractMathML(children[0]))})`;
    }
    if (tag === 'mtable') {
      return children.map(extractMathML).filter(Boolean).join('; ');
    }
    if (tag === 'mtr' || tag === 'mlabeledtr') {
      return children.map(extractMathML).filter(Boolean).join(', ');
    }
    if (tag === 'mfenced') {
      const open = node.getAttribute?.('open') ?? '(';
      const close = node.getAttribute?.('close') ?? ')';
      const sep = node.getAttribute?.('separators') ?? ',';
      return `${open}${children.map(extractMathML).join(sep[0] || ',')}${close}`;
    }
    if (['mi', 'mn', 'mo', 'mtext', 'ms'].includes(tag)) {
      return clean(node.textContent);
    }
    if (!children.length) return clean(node.textContent);
    return clean(children.map(extractMathML).join(' '));
  }

  function isVisuallyHidden(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute?.('hidden')) return true;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return true;
    }
    return false;
  }

  function isHiddenElement(el) {
    if (isVisuallyHidden(el)) return true;
    if (el?.getAttribute?.('aria-hidden') === 'true') {
      // Do not hide visible graphics (e.g. number-line SVGs or figures) that only use aria-hidden for screen readers.
      if (el.querySelector?.('img, svg, canvas')) return false;
      return true;
    }
    return false;
  }

  function adjacentMathScript(el) {
    let sibling = el?.nextElementSibling;
    for (let hops = 0; sibling && hops < 3; hops++, sibling = sibling.nextElementSibling) {
      if (String(sibling.tagName || '').toUpperCase() === 'SCRIPT' && /math\/(tex|mml)/i.test(sibling.type || sibling.getAttribute?.('type') || '')) {
        return sibling;
      }
    }
    return null;
  }

  function extractFromMathContainer(el, state) {
    const direct = clean(el.getAttribute?.('data-tex') || el.getAttribute?.('data-latex') || el.getAttribute?.('data-equation-content') || '');
    if (direct) return direct;

    const annotation = el.querySelector?.('annotation[encoding*="tex" i], annotation[encoding*="latex" i], annotation');
    if (annotation && clean(annotation.textContent)) return clean(annotation.textContent);

    const math = el.querySelector?.('mjx-assistive-mml math, .MJX_Assistive_MathML math, .katex-mathml math, math');
    if (math) {
      const parsed = clean(extractMathML(math));
      if (parsed) return parsed;
    }

    const dataMathml = el.getAttribute?.('data-mathml');
    if (dataMathml && typeof DOMParser === 'function') {
      try {
        const doc = new DOMParser().parseFromString(dataMathml, 'application/xml');
        const parsed = clean(extractMathML(doc.documentElement));
        if (parsed) return parsed;
      } catch {}
    }

    const aria = clean(el.getAttribute?.('aria-label') || '');
    if (aria && !GENERIC_ALT.test(aria)) return aria;

    const svg = el.querySelector?.('svg');
    if (svg) {
      const svgText = extractSvgText(svg);
      if (svgText) return svgText;
      state.needsVision = true;
      return '';
    }

    return clean(el.textContent || '');
  }

  function extractSvgText(svg) {
    const label = clean(svg.getAttribute?.('aria-label') || '');
    if (label && !GENERIC_ALT.test(label)) return label;
    const title = clean(svg.querySelector?.('title')?.textContent || '');
    const desc = clean(svg.querySelector?.('desc')?.textContent || '');
    const texts = [...(svg.querySelectorAll?.('text, tspan') || [])]
      .map(node => clean(node.textContent))
      .filter(Boolean);
    return clean([title, desc, ...texts].filter(Boolean).join(' '));
  }

  function extractNodeContent(root, {skipSelectors = [], blankMap = null, dropdownMap = null} = {}) {
    const parts = [];
    const images = [];
    const state = {needsVision: false};

    const shouldSkip = el => skipSelectors.some(selector => typeof selector === 'function' ? selector(el) : el.matches?.(selector));

    const walk = node => {
      if (!node) return;
      if (node.nodeType === 3) {
        parts.push(node.textContent || '');
        return;
      }
      if (node.nodeType !== 1) return;
      if (shouldSkip(node)) return;

      const tag = String(node.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (blankMap?.has(node)) parts.push(` [Blank ${blankMap.get(node)}] `);
        return;
      }
      if (tag === 'SELECT') {
        if (dropdownMap?.has(node)) parts.push(` [Part ${dropdownMap.get(node)}] `);
        return;
      }
      if (tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'BUTTON') return;

      if (tag === 'SCRIPT') {
        const type = String(node.type || node.getAttribute?.('type') || '');
        if (/math\/tex/i.test(type)) {
          const tex = clean(node.textContent);
          if (tex) parts.push(` ${tex} `);
        } else if (/math\/mml/i.test(type) && typeof DOMParser === 'function') {
          try {
            const doc = new DOMParser().parseFromString(node.textContent || '', 'application/xml');
            const parsed = clean(extractMathML(doc.documentElement));
            if (parsed) parts.push(` ${parsed} `);
          } catch {
            state.needsVision = true;
          }
        }
        return;
      }

      // KaTeX container: read math source once, never duplicate .katex-html.
      if (node.classList?.contains('katex') || node.classList?.contains('katex-display')) {
        const expr = extractFromMathContainer(node, state);
        if (expr) parts.push(` ${expr} `);
        return;
      }

      // MathJax v3 container.
      if (tag === 'MJX-CONTAINER') {
        const expr = extractFromMathContainer(node, state);
        if (expr) parts.push(` ${expr} `);
        return;
      }

      // MathJax v2 visual wrappers: skip if adjacent <script type="math/tex"> carries the exact source.
      if (
        node.classList?.contains('MathJax') ||
        node.classList?.contains('MathJax_Display') ||
        node.classList?.contains('MathJax_SVG') ||
        node.classList?.contains('MathJax_Preview') ||
        node.classList?.contains('MJX_Assistive_MathML')
      ) {
        if (adjacentMathScript(node)) return;
        const expr = extractFromMathContainer(node, state);
        if (expr) parts.push(` ${expr} `);
        return;
      }

      // Native MathML.
      if (tag === 'MATH') {
        const expr = clean(extractMathML(node));
        if (expr) parts.push(` ${expr} `);
        return;
      }

      // Equation or figure image.
      if (tag === 'IMG') {
        if (isVisuallyHidden(node)) return;
        const src = String(node.currentSrc || node.src || node.getAttribute?.('src') || '');
        const eqAttr = clean(node.getAttribute?.('data-equation-content') || '');
        const alt = clean(node.alt || node.getAttribute?.('alt') || '');
        const title = clean(node.title || node.getAttribute?.('title') || '');
        const isEquationImg = Boolean(eqAttr || /equation_images\//i.test(src) || node.classList?.contains('equation_image'));
        if (isEquationImg) {
          const direct = [eqAttr, alt, title].find(val => val && !GENERIC_ALT.test(val));
          const decoded = direct || decodeEquationSrc(src);
          if (decoded) {
            parts.push(` ${decoded} `);
            return;
          }
        }
        const width = node.naturalWidth || node.width || 0;
        const height = node.naturalHeight || node.height || 0;
        if (!width || !height || width >= 16 || height >= 16) {
          state.needsVision = true;
          images.push(src || alt || title || 'img');
          const caption = [alt, title].find(val => val && !GENERIC_ALT.test(val));
          parts.push(caption ? ` [image: ${caption}] ` : ' [image] ');
        }
        return;
      }

      // Standalone SVG (graph, diagram, number line, or rendered math glyph).
      if (tag === 'SVG') {
        if (isVisuallyHidden(node)) return;
        const rect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null;
        if (rect && rect.width > 0 && rect.height > 0 && rect.width < 16 && rect.height < 16) return;
        const svgText = extractSvgText(node);
        if (svgText) parts.push(` ${svgText} `);
        const shapes = node.querySelectorAll?.('path, circle, ellipse, line, rect, polygon, polyline, use, image') || [];
        if (shapes.length > 0 || !svgText) {
          state.needsVision = true;
          images.push(`svg:${shapes.length}:${svgText.slice(0, 60)}`);
        }
        return;
      }

      if (tag === 'CANVAS') {
        if (!isVisuallyHidden(node)) {
          state.needsVision = true;
          images.push('canvas');
          parts.push(' [figure] ');
        }
        return;
      }

      if (isHiddenElement(node)) return;

      const eqStored = clean(node.getAttribute?.('data-equation-content') || '');
      if (eqStored) {
        parts.push(` ${eqStored} `);
        return;
      }

      if (tag === 'SUP' || tag === 'SUB') {
        const beforeLen = parts.length;
        for (const child of node.childNodes || []) walk(child);
        const extracted = clean(parts.splice(beforeLen).join(' '));
        if (extracted) {
          const token = `${tag === 'SUP' ? '^' : '_'}${wrapIfCompound(extracted)}`;
          if (parts.length && !/\s$/.test(parts[parts.length - 1])) parts[parts.length - 1] += token;
          else parts.push(token);
        }
        return;
      }

      if (tag === 'BR') {
        parts.push(' ');
        return;
      }

      for (const child of node.childNodes || []) walk(child);
    };

    walk(root);
    return {
      text: clean(parts.join(' ')).replace(/(\[(?:Blank|Part) \d+\])\s+([.,?!;:])/g, '$1$2').slice(0, 4000),
      needsVision: state.needsVision,
      images,
    };
  }

  function usableChoice(el, expectedType) {
    if (!el || el.disabled) return false;
    if (el.getAttribute?.('aria-disabled') === 'true') return false;
    if (el.closest?.('[hidden]')) return false;
    const type = String(el.type || '').toLowerCase();
    if (el.tagName === 'INPUT' && type !== expectedType) return false;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(el);
      // Note: Canvas New Quizzes / custom choices sometimes visually hide the
      // native <input> with opacity:0 or clip while keeping its label visible.
      if (style && style.display === 'none') return false;
    }
    return true;
  }

  function findQuestionContainer(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;
    const classic = el.closest?.('.question_holder') || el.closest?.('.display_question, .question');
    if (classic) return classic;
    const modern = el.closest?.('[data-automation="quiz_question"], [data-testid*="question"]');
    if (modern) return modern;
    return null;
  }

  function questionNumberFor(root) {
    const heading = clean(root.querySelector?.('.question_name, .header .name, [data-automation="question_title"]')?.textContent || '');
    const match = heading.match(/(\d+)/);
    if (match) return Number(match[1]);
    const all = [...(root.ownerDocument?.querySelectorAll?.('.question_holder, [data-automation="quiz_question"]') || [])];
    const index = all.indexOf(root);
    return index >= 0 ? index + 1 : 1;
  }

  function extractChoiceLabel(input, root) {
    const doc = input.ownerDocument || document;
    const ids = String(input.getAttribute?.('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    if (ids.length && doc.getElementById) {
      const nodes = ids.map(id => doc.getElementById(id)).filter(Boolean);
      if (nodes.length) {
        const extracted = nodes.map(node => extractNodeContent(node));
        return {
          text: clean(extracted.map(item => item.text).join(' ')),
          needsVision: extracted.some(item => item.needsVision),
          images: extracted.flatMap(item => item.images),
        };
      }
    }
    if (input.id && doc.querySelector && typeof CSS !== 'undefined' && CSS.escape) {
      const explicitLabel = doc.querySelector(`label[for="${CSS.escape(input.id)}"]`);
      if (explicitLabel) return extractNodeContent(explicitLabel);
    }
    const labelBox = input.closest?.('label')?.querySelector?.('.answer_label')
      || input.closest?.('.answer')?.querySelector?.('.answer_label, .answer_text')
      || input.closest?.('label')
      || input.closest?.('.answer');
    if (labelBox) return extractNodeContent(labelBox);
    const aria = clean(input.getAttribute?.('aria-label') || '');
    if (aria) return {text: aria, needsVision: false, images: []};
    return extractNodeContent(input);
  }

  function inFrame() {
    try { return globalThis !== globalThis.top; } catch { return true; }
  }

  function isEditorChrome(el) {
    return Boolean(el?.closest?.('.tox, .mce-tinymce, .rce-wrapper, [role="toolbar"], #aurasolve-root'));
  }

  function isBlankOption(label) {
    const text = clean(label);
    return !text || BLANK_OPTION.test(text);
  }

  function extractSelectOptions(select) {
    const raw = [...(select?.options || select?.querySelectorAll?.('option') || [])];
    const out = [];
    for (const opt of raw) {
      if (opt.disabled) continue;
      const label = clean(opt.text || opt.textContent || opt.value);
      const value = String(opt.value ?? opt.getAttribute?.('value') ?? label);
      if (isBlankOption(label)) continue;
      out.push({index: out.length, value, label, option: opt});
    }
    return out;
  }

  function usableSelect(el) {
    if (!el || el.disabled) return false;
    if (el.getAttribute?.('aria-disabled') === 'true') return false;
    if (el.closest?.('[hidden]') || isEditorChrome(el)) return false;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    }
    return extractSelectOptions(el).length > 0;
  }

  function extractSelectLabel(select, root, inline, index) {
    const doc = select.ownerDocument || document;
    const ids = String(select.getAttribute?.('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    if (ids.length && doc?.getElementById) {
      const extracted = ids.map(id => extractNodeContent(doc.getElementById(id)));
      const text = clean(extracted.map(item => item.text).join(' '));
      if (text && !GENERIC_FIELD_LABEL.test(text)) {
        return {
          text,
          needsVision: extracted.some(item => item.needsVision),
          images: extracted.flatMap(item => item.images),
        };
      }
    }
    if (select.id && doc?.querySelector && typeof CSS !== 'undefined' && CSS.escape) {
      const explicit = doc.querySelector(`label[for="${CSS.escape(select.id)}"]`);
      if (explicit) {
        const res = extractNodeContent(explicit);
        if (res.text && !GENERIC_FIELD_LABEL.test(res.text)) return res;
      }
    }
    if (!inline) {
      const row = select.closest?.('tr, .answer_match, fieldset, li') || select.closest?.('.answer');
      if (row) {
        const candidates = [...row.querySelectorAll('.answer_match_left, .matching_answer_text, .answer_text, legend, td, th')];
        for (const node of candidates) {
          if (node === select || node.contains?.(select)) continue;
          if (node.querySelector?.('select, input, textarea')) continue;
          const res = extractNodeContent(node);
          if (res.text && !GENERIC_FIELD_LABEL.test(res.text)) return res;
        }
        if (row.querySelectorAll('select').length === 1) {
          const res = extractNodeContent(row);
          if (res.text && !GENERIC_FIELD_LABEL.test(res.text)) return res;
        }
      }
    }
    const aria = clean(select.getAttribute?.('aria-label') || '');
    if (aria && !GENERIC_FIELD_LABEL.test(aria)) return {text: aria, needsVision: false, images: []};
    return {text: `Part ${index + 1}`, needsVision: false, images: []};
  }

  function extractDropdowns(root, stemBox) {
    const selects = [...root.querySelectorAll('select')].filter(usableSelect);
    if (!selects.length) return [];
    const items = selects.map((select, index) => {
      const inline = Boolean(stemBox && (stemBox.contains ? stemBox.contains(select) : select.closest?.('.question_text, [data-automation="question_text"]') === stemBox));
      const labelRes = extractSelectLabel(select, root, inline, index);
      return {
        index,
        number: index + 1,
        select,
        label: labelRes.text,
        needsVision: labelRes.needsVision,
        images: labelRes.images,
        inline,
        options: extractSelectOptions(select),
      };
    });
    // Ensure unique part labels if two rows share identical text.
    const counts = new Map();
    for (const item of items) {
      const k = item.label.toLowerCase();
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    for (const item of items) {
      if ((counts.get(item.label.toLowerCase()) || 0) > 1) {
        item.label = `Part ${item.number} (${item.label})`;
      }
    }
    return items;
  }

  function usableTextInput(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.getAttribute?.('aria-disabled') === 'true' || el.getAttribute?.('aria-readonly') === 'true') return false;
    if (el.closest?.('[hidden]') || isEditorChrome(el)) return false;
    if (el.classList?.contains('textarea_question_text') || el.classList?.contains('textarea_text_after_answers')) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT') {
      const type = String(el.type || '').toLowerCase();
      if (NON_TEXT_TYPES.has(type)) return false;
    }
    const answerRow = el.closest?.('.answer');
    if (answerRow?.querySelector?.('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]')) return false;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(el);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    }
    return true;
  }

  function extractFieldLabel(el, root, inline) {
    const doc = el.ownerDocument || document;
    const ids = String(el.getAttribute?.('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    if (ids.length && doc?.getElementById) {
      const text = clean(ids.map(id => extractNodeContent(doc.getElementById(id)).text).filter(Boolean).join(' '));
      if (text && !GENERIC_FIELD_LABEL.test(text)) return text;
    }
    if (el.id && doc?.querySelector && typeof CSS !== 'undefined' && CSS.escape) {
      const explicit = doc.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      const text = explicit ? extractNodeContent(explicit).text : '';
      if (text && !GENERIC_FIELD_LABEL.test(text)) return text;
    }
    const direct = [el.getAttribute?.('aria-label'), el.getAttribute?.('placeholder')].map(clean).find(v => v && !GENERIC_FIELD_LABEL.test(v));
    if (direct) return direct;
    if (!inline) {
      const row = el.closest?.('.answer');
      if (row && row.querySelectorAll('input, textarea').length <= 2) {
        const text = extractNodeContent(row).text;
        if (text && !GENERIC_FIELD_LABEL.test(text)) return text;
      }
    }
    return '';
  }

  function classifyTextField(el, root, isContentEditable) {
    const tag = String(el.tagName || '').toUpperCase();
    if (isContentEditable || tag === 'TEXTAREA' || root.classList?.contains('essay_question') || root.querySelector?.('.essay_question')) {
      return 'essay';
    }
    const type = String(el.type || '').toLowerCase();
    const inputMode = String(el.getAttribute?.('inputmode') || '').toLowerCase();
    if (
      type === 'number' ||
      inputMode === 'decimal' ||
      inputMode === 'numeric' ||
      el.classList?.contains('numerical_question_input') ||
      root.classList?.contains('numerical_question') ||
      root.querySelector?.('.numerical_question')
    ) {
      return 'numeric';
    }
    return 'text';
  }

  function extractTextFields(root, stemBox) {
    const rawInputs = [...root.querySelectorAll('input, textarea')].filter(usableTextInput);
    if (rawInputs.length) {
      return rawInputs.map((input, index) => {
        const inline = Boolean(stemBox && (stemBox.contains ? stemBox.contains(input) : input.closest?.('.question_text, [data-automation="question_text"]') === stemBox));
        return {
          index,
          number: index + 1,
          input,
          textarea: null,
          isContentEditable: false,
          kind: classifyTextField(input, root, false),
          label: extractFieldLabel(input, root, inline),
          inline,
        };
      });
    }

    // Fallback for Canvas Essay rich-text editors (contenteditable or TinyMCE iframe).
    const editables = [...root.querySelectorAll('[contenteditable="true"]')].filter(el => {
      if (el.closest?.('[hidden], #aurasolve-root')) return false;
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(el);
        if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
      }
      return true;
    });
    if (editables.length) {
      return editables.map((el, index) => ({
        index,
        number: index + 1,
        input: el,
        textarea: null,
        isContentEditable: true,
        kind: 'essay',
        label: extractFieldLabel(el, root, false),
        inline: false,
      }));
    }

    const iframes = [...root.querySelectorAll('iframe')].filter(frame => !frame.closest?.('[hidden], #aurasolve-root'));
    const tinyFields = [];
    for (const frame of iframes) {
      try {
        const body = frame.contentDocument?.body;
        if (!body) continue;
        const editable = body.isContentEditable || body.getAttribute?.('contenteditable') === 'true';
        if (!editable) continue;
        const baseId = String(frame.id || '').replace(/_ifr$/, '');
        const pairedTextarea = (baseId && root.ownerDocument?.getElementById?.(baseId))
          || root.querySelector('textarea.question_input, .answers textarea')
          || null;
        tinyFields.push({
          index: tinyFields.length,
          number: tinyFields.length + 1,
          input: body,
          textarea: pairedTextarea,
          isContentEditable: true,
          kind: 'essay',
          label: pairedTextarea ? extractFieldLabel(pairedTextarea, root, false) : '',
          inline: false,
        });
      } catch {}
    }
    return tinyFields;
  }

  function extractCanvasMC(root) {
    if (!root) return null;
    const questionNumber = questionNumberFor(root);
    const stemBox = root.querySelector('.question_text, [data-automation="question_text"]');
    const box = typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null;
    let rect = null;
    if (box) {
      const vw = Number(globalThis.innerWidth) || 0;
      const vh = Number(globalThis.innerHeight) || 0;
      const boxRight = typeof box.right === 'number' ? box.right : box.left + box.width;
      const boxBottom = typeof box.bottom === 'number' ? box.bottom : box.top + box.height;
      const left = Math.max(0, box.left);
      const top = Math.max(0, box.top);
      const right = vw ? Math.min(vw, boxRight) : boxRight;
      const bottom = vh ? Math.min(vh, boxBottom) : boxBottom;
      if (right - left >= 40 && bottom - top >= 40) {
        rect = {x: left, y: top, width: right - left, height: bottom - top};
      }
    }

    // Support multiple-choice (radio), multiple-answers (checkbox), and written/text questions.
    const nativeRadios = [...root.querySelectorAll('input[type="radio"]')].filter(el => usableChoice(el, 'radio'));
    const ariaRadios = nativeRadios.length ? [] : [...root.querySelectorAll('[role="radio"]')].filter(el => usableChoice(el, 'radio'));
    const radioInputs = nativeRadios.length ? nativeRadios : ariaRadios;

    let kind = 'radio';
    let inputs = radioInputs;
    if (inputs.length < 2) {
      const nativeBoxes = [...root.querySelectorAll('input[type="checkbox"]')].filter(el => usableChoice(el, 'checkbox'));
      const ariaBoxes = nativeBoxes.length ? [] : [...root.querySelectorAll('[role="checkbox"]')].filter(el => usableChoice(el, 'checkbox'));
      inputs = nativeBoxes.length ? nativeBoxes : ariaBoxes;
      kind = 'checkbox';
    }

    if (inputs.length >= 2) {
      const stem = stemBox
        ? extractNodeContent(stemBox)
        : extractNodeContent(root, {skipSelectors: ['.answers', '.answer', '[role="radiogroup"]', '[role="group"]', '.question_points_holder', '.header']});

      // Preserve exact original DOM order of choices.
      const choices = inputs.map((input, index) => {
        const label = extractChoiceLabel(input, root);
        const clickTarget = input.closest?.('label') || input;
        return {
          index,
          letter: letterForIndex(index),
          label: label.text,
          needsVision: label.needsVision,
          images: label.images,
          input,
          clickTarget,
        };
      });

      const needsVision = Boolean(
        stem.needsVision ||
        stem.text.length < 3 ||
        choices.some(choice => choice.needsVision || !choice.label)
      );

      const prompt = buildPrompt({kind, questionNumber, questionText: stem.text, choices, needsVision});
      const fingerprint = [
        kind,
        stem.text,
        ...stem.images,
        ...choices.map(choice => `${choice.letter}:${choice.label}:${choice.images.join(',')}`),
      ].join('\n');

      return {
        kind,
        effort: needsVision ? 'medium' : 'low',
        questionNumber,
        questionText: stem.text,
        choices,
        fields: [],
        dropdowns: [],
        needsVision,
        rect,
        devicePixelRatio: globalThis.devicePixelRatio || 1,
        fullTab: inFrame(),
        fingerprint,
        prompt,
      };
    }

    // Support matching & multiple-dropdown questions with smarter reasoning.
    const dropdowns = extractDropdowns(root, stemBox);
    if (dropdowns.length) {
      const dropdownMap = new Map(dropdowns.map(item => [item.select, item.number]));
      const stem = stemBox
        ? extractNodeContent(stemBox, {dropdownMap})
        : extractNodeContent(root, {
          skipSelectors: ['.answers', '.answer', '.question_points_holder', '.header'],
          dropdownMap,
        });

      const needsVision = Boolean(
        stem.needsVision ||
        stem.text.length < 3 ||
        dropdowns.some(item => item.needsVision)
      );

      const prompt = buildPrompt({kind: 'dropdown', questionNumber, questionText: stem.text, dropdowns, needsVision});
      const fingerprint = [
        'dropdown',
        stem.text,
        ...stem.images,
        ...dropdowns.map(item => `${item.number}:${item.label}:${item.images.join(',')}:${item.options.map(o => o.label).join('|')}`),
      ].join('\n');

      return {
        kind: 'dropdown',
        effort: 'medium',
        questionNumber,
        questionText: stem.text,
        choices: [],
        fields: [],
        dropdowns,
        needsVision,
        rect,
        devicePixelRatio: globalThis.devicePixelRatio || 1,
        fullTab: inFrame(),
        fingerprint,
        prompt,
      };
    }

    const fields = extractTextFields(root, stemBox);
    if (!fields.length) return null;

    const blankMap = new Map(fields.map(field => [field.input, field.number]));
    const stem = stemBox
      ? extractNodeContent(stemBox, {blankMap})
      : extractNodeContent(root, {
        skipSelectors: ['.question_points_holder', '.header', '.tox', '.mce-tinymce'],
        blankMap,
      });

    const answersBox = root.querySelector('.answers');
    const answersMedia = answersBox && answersBox !== stemBox
      ? extractNodeContent(answersBox, {skipSelectors: ['.tox', '.mce-tinymce']})
      : {needsVision: false, images: []};

    const needsVision = Boolean(stem.needsVision || answersMedia.needsVision || stem.text.length < 3);
    const prompt = buildPrompt({kind: 'text', questionNumber, questionText: stem.text, fields, needsVision});
    const fingerprint = [
      'text',
      stem.text,
      ...stem.images,
      ...answersMedia.images,
      ...fields.map(field => `${field.number}:${field.kind}:${field.label}`),
    ].join('\n');

    return {
      kind: 'text',
      effort: needsVision ? 'medium' : 'low',
      questionNumber,
      questionText: stem.text,
      choices: [],
      fields,
      dropdowns: [],
      needsVision,
      rect,
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      fullTab: inFrame(),
      fingerprint,
      prompt,
    };
  }

  function buildPrompt({kind = 'radio', questionNumber, questionText, choices = [], fields = [], dropdowns = [], needsVision}) {
    const n = Number(questionNumber) || 1;
    const visionNote = needsVision
      ? '\nUse the attached screenshot to carefully read every image, number line (check open vs closed circle, endpoint value, and arrow direction), graph, diagram, or picture choice (choices are listed top-to-bottom as A, B, C, ...).'
      : '';
    if (kind === 'dropdown') {
      const formatLines = dropdowns.map(item => `${item.label}: <EXACT OPTION>`).join('\n');
      const partBlocks = dropdowns.map(item => {
        const useLines = item.options.some(opt => opt.label.includes('|') || opt.label.length > 48);
        const optionsText = useLines
          ? `   Options:\n${item.options.map(opt => `   - ${opt.label}`).join('\n')}`
          : `   Options: ${item.options.map(opt => opt.label).join(' | ')}`;
        return `${item.number}. ${item.label}\n${optionsText}`;
      }).join('\n');
      return [
        `Solve this matching/dropdown question accurately. Carefully evaluate EVERY question part against ALL of its available dropdown options and double-check all math, inequality directions, open/closed circle rules, and signs before answering.`,
        `For each part, copy the chosen option EXACTLY as written in that part's Options list.`,
        `Reply with ONLY one line per part in exact order, using this exact format:`,
        formatLines,
        `No explanation, no extra text.${visionNote}`,
        '',
        `Question ${n}: ${questionText || '[see image]'}`,
        partBlocks,
      ].join('\n');
    }
    if (kind === 'text') {
      const eqNote = EQUATION_HINT.test(questionText || '')
        ? '\nIf the answer is an equation, include BOTH sides in plain text with spaces around = and binary +/- (e.g. y = 2x - 6 or y = -5x + 8), no LaTeX.'
        : '';
      if (fields.length <= 1) {
        const field = fields[0] || {kind: 'text', label: ''};
        const labelLine = field.label ? `\nBlank label: ${field.label}` : '';
        if (field.kind === 'essay') {
          return [
            `Answer this written question accurately, clearly, and concisely.`,
            `Use plain text only (no markdown bullets, no LaTeX delimiters).`,
            `Reply with ONLY:`,
            `Question ${n}: <ANSWER>`,
            `No extra preamble or meta-commentary.${visionNote}`,
            '',
            `Question ${n}: ${questionText || '[see image]'}${labelLine}`,
          ].join('\n');
        }
        if (field.kind === 'numeric') {
          return [
            `Solve this numerical question accurately. Double-check all arithmetic and signs before answering.`,
            `Reply with ONLY the final plain number (no commas, no units unless explicitly requested, no LaTeX):`,
            `Question ${n}: <NUMBER>`,
            `No explanation, no extra text.${visionNote}`,
            '',
            `Question ${n}: ${questionText || '[see image]'}${labelLine}`,
          ].join('\n');
        }
        return [
          `Solve this short-answer question accurately. Double-check all arithmetic, signs, and formatting before answering.`,
          `Use plain text only (no LaTeX backslashes, no \\( \\), no $ signs).${eqNote}`,
          `Reply with ONLY:`,
          `Question ${n}: <ANSWER>`,
          `No explanation, no extra text.${visionNote}`,
          '',
          `Question ${n}: ${questionText || '[see image]'}${labelLine}`,
        ].join('\n');
      }
      const blankTemplate = fields.map(field => `Blank ${field.number}: <ANSWER ${field.number}>`).join('\n');
      const blankHints = fields
        .filter(field => field.label)
        .map(field => `Blank ${field.number} label: ${field.label}`)
        .join('\n');
      return [
        `Solve this fill-in-the-blank question accurately. Double-check all arithmetic, signs, and formatting for EVERY blank before answering.`,
        `Use plain text only (no LaTeX backslashes, no \\( \\), no $ signs).${eqNote}`,
        `Reply with ONLY one line per blank in exact order:`,
        blankTemplate,
        `No explanation, no extra text.${visionNote}`,
        '',
        `Question ${n}: ${questionText || '[see image]'}${blankHints ? `\n${blankHints}` : ''}`,
      ].join('\n');
    }
    const choiceLines = choices.map(choice => `${choice.letter}. ${choice.label || '[see image]'}`).join('\n');
    if (kind === 'checkbox') {
      return [
        `Solve this select-all-that-apply question accurately. Test EVERY choice individually (one or more may be correct) and double-check all arithmetic and signs before answering.`,
        `Reply with ONLY:`,
        `Question ${n}: <LETTERS separated by commas>`,
        `Example: Question ${n}: A, C, E`,
        `No explanation, no extra text.${visionNote}`,
        '',
        `Question ${n}: ${questionText || '[see image]'}`,
        choiceLines,
      ].join('\n');
    }
    return [
      `Solve this multiple-choice question accurately. Check every choice and double-check all arithmetic and signs before answering.`,
      `Reply with ONLY:`,
      `Question ${n}: <LETTER>`,
      `No explanation, no extra text.${visionNote}`,
      '',
      `Question ${n}: ${questionText || '[see image]'}`,
      choiceLines,
    ].join('\n');
  }

  function decodeCommonEntities(text) {
    return String(text ?? '')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&le;/gi, '<=')
      .replace(/&ge;/gi, '>=')
      .replace(/&ne;/gi, '!=')
      .replace(/&amp;/gi, '&')
      .replace(/&minus;/gi, '-');
  }

  function parseChoiceReply(reply, choices) {
    const raw = String(reply || '').replace(/\r/g, '').trim();
    const text = clean(raw).replace(/^["'`*]+|["'`*]+$/g, '');
    if (!text || !Array.isArray(choices) || !choices.length) return null;

    // Primary expected format: "Question 1: B" or "**Question 1:** B" (prefer the final match if multiple appear).
    const qMatches = [...text.matchAll(/question\s*\d*\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*\(?([A-Z]+)\)?(?:\b|[).\s*]|$)/gi)];
    for (let i = qMatches.length - 1; i >= 0; i--) {
      const index = indexForLetter(qMatches[i][1]);
      if (index >= 0 && index < choices.length) return {index, letter: choices[index].letter};
    }

    // Check first/Answer line in case the model replied with "**Answer:** D (...)\n- step 1..."
    const lines = raw.split('\n').map(l => clean(l)).filter(Boolean);
    const ansLine = lines.find(l => /^(?:\*\*)?(?:the\s+)?(?:final\s+|correct\s+)?answer\s*(?:\*\*)?\s*(?:is|:)/i.test(l)) || lines[0] || text;
    const afterAns = ansLine
      .replace(/^(?:\*\*)?(?:the\s+)?(?:final\s+|correct\s+)?answer\s*(?:\*\*)?\s*(?:is|:)\s*(?:\*\*)?\s*/i, '')
      .replace(/^["'`*]+|["'`*]+$/g, '')
      .trim();

    // Bare letter or "Answer: B" or "(D) x <= 1"
    const bareMatch = afterAns.match(/^\(?([A-Z]+)\)?(?:[).:\s*]|$)/i);
    if (bareMatch) {
      const index = indexForLetter(bareMatch[1]);
      if (index >= 0 && index < choices.length) return {index, letter: choices[index].letter};
    }

    // Exact or normalized text match against choice labels (including HTML entities like "x &le; 1").
    const candRaw = afterAns || text;
    const folded = candRaw.toLowerCase();
    const exactIndex = choices.findIndex(choice => choice.label && clean(choice.label).toLowerCase() === folded);
    if (exactIndex >= 0) return {index: exactIndex, letter: choices[exactIndex].letter};

    const candNorm = compactDropdownText(decodeCommonEntities(candRaw));
    if (candNorm) {
      const normIndex = choices.findIndex(choice => choice.label && compactDropdownText(decodeCommonEntities(choice.label)) === candNorm);
      if (normIndex >= 0) return {index: normIndex, letter: choices[normIndex].letter};
    }

    return null;
  }

  function parseCheckboxReply(reply, choices) {
    const raw = String(reply || '').replace(/\r/g, '').trim();
    if (!raw || !Array.isArray(choices) || !choices.length) return null;

    const wanted = new Set();
    const addIndex = index => {
      if (index >= 0 && index < choices.length) wanted.add(index);
    };

    const allLines = raw.split('\n').map(line => clean(line).replace(/^[\s>*•-]+/, '').replace(/^["'`*]+|["'`*]+$/g, '')).filter(Boolean);
    const qLines = allLines.filter(line => /^question\s*\d*\s*(?:\*\*)?\s*:/i.test(line));
    const aLines = !qLines.length ? allLines.filter(line => /^(?:the\s+)?(?:final\s+|correct\s+)?answers?\s*(?:\*\*)?\s*(?:are|is|:)/i.test(line)) : [];
    const lines = qLines.length ? [qLines[qLines.length - 1]] : (aLines.length ? [aLines[aLines.length - 1]] : allLines);
    for (const line of lines) {
      const stripped = line
        .replace(/^question\s*\d*\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, '')
        .replace(/^(?:the\s+)?(?:final\s+|correct\s+)?answers?\s*(?:\*\*)?\s*(?:are|is|:)\s*(?:\*\*)?\s*/i, '')
        .trim();
      if (!stripped) continue;

      // Exact full-line match against a choice label (e.g. "y = 2x + 1").
      const exactLine = choices.findIndex(choice => choice.label && clean(choice.label).toLowerCase() === stripped.toLowerCase());
      if (exactLine >= 0) {
        addIndex(exactLine);
        continue;
      }

      // Space-separated letters like "A C E" with no commas.
      if (/^[A-Z](?:\s+[A-Z])+$/i.test(stripped)) {
        for (const piece of stripped.split(/\s+/)) addIndex(indexForLetter(piece));
        continue;
      }

      // Split comma / semicolon / pipe / "and" separated tokens (e.g. "A, C, E" or "A, B, and D").
      const tokens = stripped.split(/\s*(?:,|;|\||\band\b|&)\s*/i).map(clean).filter(Boolean);
      for (const token of tokens) {
        const cleanTok = token.replace(/^["'`(*]+|["'`)*]+$/g, '');
        const exactTok = choices.findIndex(choice => choice.label && clean(choice.label).toLowerCase() === cleanTok.toLowerCase());
        if (exactTok >= 0) {
          addIndex(exactTok);
          continue;
        }
        const letterMatch = cleanTok.match(/^([A-Z]+)(?:[).:\s]|$)/i);
        if (letterMatch) {
          const idx = indexForLetter(letterMatch[1]);
          if (idx >= 0 && idx < choices.length) addIndex(idx);
        }
      }
    }

    if (!wanted.size) return null;
    const indices = [...wanted].sort((a, b) => a - b);
    return {indices, letters: indices.map(i => choices[i].letter)};
  }

  function isChoiceSelected(input) {
    if (!input) return false;
    if (typeof input.checked === 'boolean') return input.checked === true;
    return input.getAttribute?.('aria-checked') === 'true';
  }

  function verifySelection(choices, index) {
    const target = choices[index];
    if (!target || !isChoiceSelected(target.input)) return false;
    return choices.every((choice, i) => i === index || !isChoiceSelected(choice.input));
  }

  function verifyCheckboxSelection(choices, wantedSet) {
    if (!Array.isArray(choices) || !choices.length || !wantedSet?.size) return false;
    return choices.every((choice, i) => isChoiceSelected(choice.input) === wantedSet.has(i));
  }

  function setCheckboxState(choice, on) {
    const {input, clickTarget} = choice;
    if (isChoiceSelected(input) !== on) {
      if (clickTarget && clickTarget !== input) clickTarget.click();
      if (isChoiceSelected(input) !== on) input.click();
    }
    if (isChoiceSelected(input) !== on && typeof input.checked === 'boolean') {
      input.checked = on;
      input.dispatchEvent(new Event('input', {bubbles: true}));
      input.dispatchEvent(new Event('change', {bubbles: true}));
    }
    input.blur?.();
  }

  async function selectAndVerifyCheckboxes(choices, indices) {
    const wanted = new Set(Array.isArray(indices) ? indices : []);
    if (!Array.isArray(choices) || !choices.length || !wanted.size) return {ok: false, letters: []};
    choices.forEach((choice, i) => setCheckboxState(choice, wanted.has(i)));
    let verified = verifyCheckboxSelection(choices, wanted);
    if (!verified) {
      choices.forEach((choice, i) => {
        if (isChoiceSelected(choice.input) !== wanted.has(i)) setCheckboxState(choice, wanted.has(i));
      });
      verified = verifyCheckboxSelection(choices, wanted);
    }
    // Wait one tick to confirm Canvas/React did not revert any checkbox.
    await new Promise(resolve => setTimeout(resolve, 40));
    if (!verifyCheckboxSelection(choices, wanted)) {
      choices.forEach((choice, i) => {
        if (isChoiceSelected(choice.input) !== wanted.has(i)) setCheckboxState(choice, wanted.has(i));
      });
      verified = verifyCheckboxSelection(choices, wanted);
    }
    choices.forEach(choice => choice.input.blur?.());
    const sorted = [...wanted].filter(i => i >= 0 && i < choices.length).sort((a, b) => a - b);
    return {ok: verified, letters: sorted.map(i => choices[i].letter)};
  }

  function triggerRadio(choice) {
    const {input, clickTarget} = choice;
    if (!isChoiceSelected(input)) {
      if (clickTarget && clickTarget !== input) clickTarget.click();
      if (!isChoiceSelected(input)) input.click();
    }
    if (!isChoiceSelected(input) && typeof input.checked === 'boolean') {
      input.checked = true;
      input.dispatchEvent(new Event('input', {bubbles: true}));
      input.dispatchEvent(new Event('change', {bubbles: true}));
    }
    input.blur?.();
  }

  async function selectAndVerifyChoice(choices, index) {
    const target = choices?.[index];
    if (!target) return {ok: false, letter: ''};
    triggerRadio(target);
    let verified = verifySelection(choices, index);
    if (!verified) {
      // Retry directly on the input if label click was swallowed.
      target.input.click();
      if (!isChoiceSelected(target.input) && typeof target.input.checked === 'boolean') {
        target.input.checked = true;
        target.input.dispatchEvent(new Event('input', {bubbles: true}));
        target.input.dispatchEvent(new Event('change', {bubbles: true}));
      }
      target.input.blur?.();
      verified = verifySelection(choices, index);
    }
    // Wait one tick to confirm Canvas/React did not revert the radio.
    await new Promise(resolve => setTimeout(resolve, 40));
    if (!verifySelection(choices, index)) {
      triggerRadio(target);
      verified = verifySelection(choices, index);
    }
    target.input.blur?.();
    return {ok: verified, letter: target.letter};
  }

  function stripLatexToPlain(text) {
    let out = String(text ?? '');
    out = out.replace(/\\\[([\s\S]*?)\\\]/g, '$1');
    out = out.replace(/\\\(([\s\S]*?)\\\)/g, '$1');
    out = out.replace(/\$\$([\s\S]*?)\$\$/g, '$1');
    // Unwrap $...$ only when it wraps math, not currency like "$25".
    out = out.replace(/\$([^$\n]+)\$/g, (match, inner) => {
      const trimmed = inner.trim();
      if (/^\d+(?:,\d{3})*(?:\.\d+)?$/.test(trimmed)) return match;
      return inner;
    });
    out = out
      .replace(/\\(?:left|right|big|Big|bigg|Bigg)\b/g, '')
      .replace(/\\[,;:! ]/g, ' ')
      .replace(/\\(?:text|mathrm|mathbf|operatorname)\{([^{}]*)\}/g, '$1')
      .replace(/\\(?:times|cdot)\b/g, '*')
      .replace(/\\div\b/g, '/')
      .replace(/\\(?:leq|le)\b/g, '<=')
      .replace(/\\(?:geq|ge)\b/g, '>=')
      .replace(/\\(?:neq|ne)\b/g, '!=')
      .replace(/\\pm\b/g, '+/-')
      .replace(/\\pi\b/g, 'pi')
      .replace(/\\infty\b/g, 'infinity')
      .replace(/\^\s*\{\\circ\}|\^\s*\\circ|\\degree\b/g, '°');
    for (let pass = 0; pass < 4 && /\\(?:d?frac)\{[^{}]+\}\{[^{}]+\}/.test(out); pass++) {
      out = out.replace(/\\(?:d?frac)\{([^{}]+)\}\{([^{}]+)\}/g, (_, num, den) => {
        const n = clean(num);
        const d = clean(den);
        const wrapN = /^-?[a-z0-9.]+$/i.test(n) ? n : `(${n})`;
        const wrapD = /^[a-z0-9.]+$/i.test(d) ? d : `(${d})`;
        return `${wrapN}/${wrapD}`;
      });
    }
    for (let pass = 0; pass < 3 && /\\sqrt\{[^{}]+\}/.test(out); pass++) {
      out = out.replace(/\\sqrt\{([^{}]+)\}/g, (_, inner) => `sqrt(${clean(inner)})`);
    }
    out = out.replace(/([_^])\{([^{}]+)\}/g, (_, op, inner) => {
      const val = clean(inner);
      return /^[a-z0-9.]+$/i.test(val) ? `${op}${val}` : `${op}(${val})`;
    });
    return out;
  }

  function spaceEquation(value) {
    const raw = String(value ?? '').replace(/[−–—]/g, '-').replace(/\s+/g, '');
    if (!raw || !/=/.test(raw) || /[<>!]/.test(raw)) return clean(value);
    let out = '';
    for (const ch of raw) {
      if (ch === '=' || ch === '+') {
        out = `${out.trimEnd()} ${ch} `;
        continue;
      }
      if (ch === '-') {
        const prev = out.trimEnd().slice(-1);
        const unary = !prev || '=(+-*/^'.includes(prev);
        out = unary ? `${out.trimEnd()}${prev === '=' ? ' ' : ''}-` : `${out.trimEnd()} - `;
        continue;
      }
      out += ch;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  function looksLikeEquation(value) {
    if (!value || !/=/.test(value) || /[<>!]/.test(value) || value.length > 80) return false;
    const longWords = value.match(/\b[a-z]{3,}\b/gi) || [];
    return longWords.length < 3;
  }

  function unwrapOuterQuotes(text) {
    let out = text.trim();
    if (/^\*\*[\s\S]+\*\*$/.test(out)) out = out.slice(2, -2).trim();
    if (/^`[^`]+`$/.test(out)) out = out.slice(1, -1).trim();
    if ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'"))) {
      if (out.length >= 2) out = out.slice(1, -1).trim();
    }
    return out;
  }

  function formatTextForField(rawValue, field = {kind: 'text'}) {
    let text = String(rawValue ?? '').replace(/\r/g, '');
    if (field.kind === 'essay') {
      text = stripLatexToPlain(text)
        .replace(/^\*\*|\*\*$/g, '')
        .split('\n')
        .map(line => line.replace(/[ \t]+/g, ' ').trimEnd())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return text;
    }

    text = unwrapOuterQuotes(clean(stripLatexToPlain(text).replace(/[−–—]/g, '-')));
    if (!text) return '';

    if (field.kind === 'numeric') {
      // Strip trailing sentence period (e.g. "42." -> "42") and thousands commas.
      text = text.replace(/^([+-]?\d[\d,]*(?:\.\d+)?)\.$/, '$1');
      if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) {
        text = text.replace(/,/g, '');
      }
      text = text.replace(/^([+-])\s+(\d)/, '$1$2');
      // Native <input type="number"> rejects slashes, so convert simple fractions to decimal.
      if (String(field.input?.type || '').toLowerCase() === 'number') {
        const frac = text.match(/^\(?([+-]?\d+(?:\.\d+)?)\)?\s*\/\s*\(?([+-]?\d+(?:\.\d+)?)\)?$/);
        if (frac) {
          const den = Number(frac[2]);
          if (den && Number.isFinite(Number(frac[1]) / den)) {
            text = String(Number(frac[1]) / den);
          }
        }
      }
      return text;
    }

    if (looksLikeEquation(text)) return spaceEquation(text);
    return text;
  }

  function splitTopLevel(text, delimiterRegex) {
    const out = [];
    let depth = 0;
    let current = '';
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
      if (depth === 0 && delimiterRegex.test(ch)) {
        out.push(current);
        current = '';
      } else {
        current += ch;
      }
    }
    out.push(current);
    return out.map(clean).filter(Boolean);
  }

  function stripLinePrefix(line) {
    return String(line || '')
      .trim()
      .replace(/^\*\*|\*\*$/g, '')
      .replace(/^question\s*\d*\s*:\s*/i, '')
      .replace(/^blank\s*\d+\s*:\s*/i, '')
      .replace(/^\*\*answer\s*:\*\*\s*/i, '')
      .replace(/^(?:the\s+)?(?:final\s+)?answer\s*(?:is|:)\s*/i, '')
      .trim();
  }

  function parseTextReply(reply, fields) {
    const raw = String(reply || '').replace(/\r/g, '').trim();
    if (!raw || !Array.isArray(fields) || !fields.length) return null;

    if (fields.length === 1) {
      const field = fields[0];
      const lines = raw.split('\n');
      let extracted = '';

      // Prefer the final "Question N:" line if present.
      let qIndex = -1;
      for (let i = lines.length - 1; i >= 0; i--) {
        if (/^\s*(?:\*\*|["'`])?question\s*\d*\s*(?:\*\*)?\s*:/i.test(lines[i])) {
          qIndex = i;
          break;
        }
      }
      if (qIndex >= 0) {
        const firstPart = lines[qIndex].replace(/^\s*(?:\*\*|["'`])?question\s*\d*\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, '');
        if (field.kind === 'essay') {
          extracted = [firstPart, ...lines.slice(qIndex + 1)].join('\n').trim();
        } else {
          extracted = clean(firstPart) || clean(lines.slice(qIndex + 1).find(line => clean(line)) || '');
        }
      }

      // Check for "Blank 1:" format.
      if (!extracted) {
        const blankLine = lines.find(line => /^\s*(?:\*\*)?blank\s*1\s*(?:\*\*)?\s*:/i.test(line));
        if (blankLine) extracted = blankLine.replace(/^\s*(?:\*\*)?blank\s*1\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, '').trim();
      }

      // Check for "**Answer:**" format (from ASK_INSTRUCTIONS), ignoring "- " step bullets.
      if (!extracted) {
        const ansIdx = lines.findIndex(line => /^\s*(?:\*\*)?(?:final\s+)?answer\s*(?:\*\*)?\s*:/i.test(line));
        if (ansIdx >= 0) {
          const sameLine = lines[ansIdx].replace(/^\s*(?:\*\*)?(?:final\s+)?answer\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, '');
          if (field.kind === 'essay') {
            const rest = [];
            for (let i = ansIdx + 1; i < lines.length; i++) {
              if (/^\s*[-•*]\s+/.test(lines[i])) break;
              rest.push(lines[i]);
            }
            extracted = [sameLine, ...rest].join('\n').trim();
          } else {
            extracted = clean(sameLine) || clean(lines.slice(ansIdx + 1).find(l => clean(l) && !/^\s*[-•*]\s+/.test(l)) || '');
          }
        }
      }

      if (!extracted) {
        if (field.kind === 'essay') {
          extracted = raw;
        } else {
          const nonEmpty = lines.map(l => l.trim()).filter(Boolean);
          const nonStep = nonEmpty.find(l => !/^[-•*]\s+/.test(l) && !/^steps?:/i.test(l));
          extracted = stripLinePrefix(nonStep || nonEmpty[0] || '');
        }
      }

      const formatted = formatTextForField(extracted, field);
      if (!formatted) return null;
      return {values: [formatted]};
    }

    // Multiple blanks: first prefer explicit "Blank k: ..." lines.
    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    const byNumber = new Map();
    for (const line of lines) {
      const m = line.match(/^(?:\*\*)?blank\s*(\d+)\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/i);
      if (!m) continue;
      const num = Number(m[1]);
      if (num >= 1 && num <= fields.length) byNumber.set(num, m[2].trim());
    }
    if (byNumber.size === fields.length) {
      const values = fields.map((field, idx) => formatTextForField(byNumber.get(idx + 1), field));
      if (values.every(Boolean)) return {values};
    }

    // Fallback: collect non-step lines in order (stripping Question/Answer/numbered prefixes).
    let scanLines = lines;
    const ansIdx = lines.findIndex(line => /^(?:\*\*)?(?:final\s+)?answers?\s*(?:\*\*)?\s*:/i.test(line));
    if (ansIdx >= 0) {
      const after = [];
      const same = lines[ansIdx].replace(/^(?:\*\*)?(?:final\s+)?answers?\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, '').trim();
      if (same) after.push(same);
      for (let i = ansIdx + 1; i < lines.length; i++) {
        if (/^[-•*]\s+/.test(lines[i])) break;
        after.push(lines[i]);
      }
      if (after.length) scanLines = after;
    }

    const candidates = scanLines
      .filter(line => !/^steps?:/i.test(line) && !/^[-•*]\s+/.test(line))
      .map(line => stripLinePrefix(line).replace(/^\d+[).:\s-]+\s*/, '').trim())
      .filter(Boolean);

    if (candidates.length >= fields.length) {
      const values = fields.map((field, idx) => formatTextForField(candidates[idx], field));
      if (values.every(Boolean)) return {values};
    }

    if (candidates.length === 1) {
      for (const sep of [/[;|]/, /,/]) {
        const parts = splitTopLevel(candidates[0], sep);
        if (parts.length === fields.length) {
          const values = fields.map((field, idx) => formatTextForField(parts[idx], field));
          if (values.every(Boolean)) return {values};
        }
      }
    }

    return null;
  }

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function setNativeValue(el, value) {
    const proto = Object.getPrototypeOf(el);
    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  }

  function writeTextField(field, value) {
    const el = field.input;
    if (!el) return;
    const str = String(value ?? '');
    el.focus?.({preventScroll: true});
    if (field.isContentEditable) {
      const paragraphs = str.split(/\n+/).map(line => `<p>${escapeHtml(line)}</p>`).join('');
      if ('innerHTML' in el) el.innerHTML = paragraphs || `<p>${escapeHtml(str)}</p>`;
      else el.textContent = str;
      el.dispatchEvent?.(new Event('input', {bubbles: true}));
      el.dispatchEvent?.(new Event('change', {bubbles: true}));
      if (field.textarea) {
        setNativeValue(field.textarea, str);
        field.textarea.dispatchEvent?.(new Event('input', {bubbles: true}));
        field.textarea.dispatchEvent?.(new Event('change', {bubbles: true}));
      }
    } else {
      setNativeValue(el, str);
      el.dispatchEvent?.(new Event('input', {bubbles: true}));
      el.dispatchEvent?.(new Event('change', {bubbles: true}));
    }
    el.blur?.();
  }

  function readTextField(field) {
    const el = field?.input;
    if (!el) return '';
    if (field.isContentEditable) return clean(el.textContent || '');
    return String(el.value ?? '');
  }

  function textMatches(actual, expected, field) {
    const a = clean(actual);
    const e = clean(expected);
    if (a === e) return true;
    if (field?.kind === 'numeric' || String(field?.input?.type || '').toLowerCase() === 'number') {
      const na = Number(a);
      const ne = Number(e);
      if (a !== '' && e !== '' && Number.isFinite(na) && Number.isFinite(ne)) return na === ne;
    }
    return false;
  }

  function verifyTextFields(fields, values) {
    if (!Array.isArray(fields) || !fields.length || !Array.isArray(values) || values.length !== fields.length) return false;
    return fields.every((field, idx) => textMatches(readTextField(field), values[idx], field));
  }

  async function fillAndVerifyTextFields(fields, values) {
    if (!Array.isArray(fields) || !fields.length || !Array.isArray(values) || values.length !== fields.length) {
      return {ok: false, values: []};
    }
    fields.forEach((field, idx) => writeTextField(field, values[idx]));
    let verified = verifyTextFields(fields, values);
    if (!verified) {
      fields.forEach((field, idx) => {
        if (!textMatches(readTextField(field), values[idx], field)) writeTextField(field, values[idx]);
      });
      verified = verifyTextFields(fields, values);
    }
    // Wait one tick to confirm Canvas/React did not reset any input box.
    await new Promise(resolve => setTimeout(resolve, 40));
    if (!verifyTextFields(fields, values)) {
      fields.forEach((field, idx) => {
        if (!textMatches(readTextField(field), values[idx], field)) writeTextField(field, values[idx]);
      });
      verified = verifyTextFields(fields, values);
    }
    fields.forEach(field => field.input?.blur?.());
    return {ok: verified, values};
  }

  function stripMarkdownInline(text) {
    return String(text ?? '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\*+\s*|\s*\*+$/g, '');
  }

  function normalizeDropdownText(text) {
    return unwrapOuterQuotes(
      clean(
        stripLatexToPlain(stripMarkdownInline(text))
          .replace(/[−–—]/g, '-')
          .replace(/≤/g, '<=')
          .replace(/≥/g, '>=')
          .replace(/≠/g, '!='),
      ),
    ).toLowerCase();
  }

  function compactDropdownText(text) {
    return normalizeDropdownText(text).replace(/\s+/g, '');
  }

  function matchDropdownOption(options, candidate) {
    const raw = unwrapOuterQuotes(clean(stripMarkdownInline(candidate)));
    if (!raw || !Array.isArray(options) || !options.length) return -1;

    // 1. Exact case-insensitive match.
    const exactLower = raw.toLowerCase();
    const exact = options.findIndex(opt => clean(opt.label).toLowerCase() === exactLower);
    if (exact >= 0) return exact;

    // 2. Normalized math/symbol match (e.g. "x ≥ 4" <-> "x >= 4", LaTeX unwrapped).
    const norm = normalizeDropdownText(raw);
    const normIdx = options.findIndex(opt => normalizeDropdownText(opt.label) === norm);
    if (normIdx >= 0) return normIdx;

    // 3. Space-insensitive math match (e.g. "x>-6" <-> "x > -6").
    const compact = compactDropdownText(raw);
    const compactIdx = options.findIndex(opt => compactDropdownText(opt.label) === compact);
    if (compactIdx >= 0) return compactIdx;

    // 4. Strip trailing punctuation / parenthetical commentary (e.g. "Makes proteins (synthesizes proteins).")
    const noTrail = raw.replace(/\s*\([^)]*\)\s*\.?$/, '').replace(/[.!]+$/, '').trim();
    if (noTrail && noTrail !== raw) {
      const ntNorm = normalizeDropdownText(noTrail);
      const ntIdx = options.findIndex(opt => normalizeDropdownText(opt.label) === ntNorm || compactDropdownText(opt.label) === compactDropdownText(noTrail));
      if (ntIdx >= 0) return ntIdx;
    }

    // 5. Strip leading "A) " / "1) " prefix if model echoed a numbered/lettered option.
    const stripped = raw.replace(/^(?:[A-Z]|\d+)[).:\s]+\s*/i, '').trim();
    if (stripped && stripped !== raw) {
      const strippedNorm = normalizeDropdownText(stripped);
      const sIdx = options.findIndex(opt => normalizeDropdownText(opt.label) === strippedNorm || compactDropdownText(opt.label) === compactDropdownText(stripped));
      if (sIdx >= 0) return sIdx;
    }

    // 6. Prefix match when model appended inline commentary after an exact option (longest label first).
    // Never match across list separators (",", ";", "|", "and") so multi-select values aren't truncated.
    const byLen = options
      .map((opt, idx) => ({idx, norm: normalizeDropdownText(opt.label)}))
      .filter(entry => entry.norm.length >= 2)
      .sort((a, b) => b.norm.length - a.norm.length);
    for (const entry of byLen) {
      if (norm.startsWith(entry.norm)) {
        const rest = norm.slice(entry.norm.length);
        if (!rest || /^\s*(?:\([^)]*\)\.?|\.?$|[-–—]\s+)/.test(rest)) return entry.idx;
      }
    }

    // 7. Bare letter fallback only if all option labels are longer than 1 character.
    if (/^[A-Z]+$/i.test(raw) && options.every(opt => clean(opt.label).length > 1)) {
      const letterIdx = indexForLetter(raw);
      if (letterIdx >= 0 && letterIdx < options.length) return letterIdx;
    }

    return -1;
  }

  function escapeRegExp(text) {
    return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function cleanReplyLinePrefix(line) {
    return clean(stripMarkdownInline(line))
      .replace(/^[\s>*•-]+/, '')
      .replace(/^(?:final\s+)?answers?\s*:\s*/i, '')
      .replace(/^question\s*\d*\s*:\s*/i, '')
      .replace(/^[\s>*•-]+/, '')
      .replace(/^\d+[).]\s*/, '')
      .trim();
  }

  function extractAnswerAfterLabel(line, label) {
    const cleanLine = cleanReplyLinePrefix(line);
    const cleanLabel = clean(stripMarkdownInline(label));
    if (!cleanLine || !cleanLabel) return null;

    // Match exact label prefix followed by ":", "->", "→", "=>", "—", "–", " - ", or " = ".
    const exactRe = new RegExp(`^${escapeRegExp(cleanLabel)}\\s*(?::|->|→|=>|—|–|\\s+-\\s+|\\s+=\\s+)\\s*(.+)$`, 'i');
    const exactMatch = cleanLine.match(exactRe);
    if (exactMatch) return exactMatch[1].trim();

    // Normalized label comparison on the prefix before a separator.
    const sepMatch = cleanLine.match(/^(.+?)\s*(?::|->|→|=>|—|–|\s+-\s+|\s+=\s+)\s*(.+)$/);
    if (sepMatch) {
      const leftNorm = normalizeDropdownText(sepMatch[1]);
      if (leftNorm && leftNorm === normalizeDropdownText(cleanLabel)) {
        return sepMatch[2].trim();
      }
    }
    return null;
  }

  function expandReplyLines(raw, dropdowns) {
    const baseLines = String(raw || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean);
    const out = [];
    const optionsHaveSemicolon = dropdowns.some(d => d.options?.some(o => String(o.label || '').includes(';')));
    const optionsHavePipe = dropdowns.some(d => d.options?.some(o => String(o.label || '').includes('|')));
    for (const line of baseLines) {
      out.push(line);
      const stripped = cleanReplyLinePrefix(line);
      if (!optionsHaveSemicolon && stripped.includes(';')) {
        const parts = stripped.split(/\s*;\s*/).map(clean).filter(Boolean);
        if (parts.length > 1) out.push(...parts);
      }
      if (!optionsHavePipe && /\s+\|\s+/.test(stripped)) {
        const parts = stripped.split(/\s+\|\s+/).map(clean).filter(Boolean);
        if (parts.length > 1) out.push(...parts);
      }
    }
    return out;
  }

  function parseDropdownReply(reply, dropdowns) {
    const raw = String(reply || '').replace(/\r/g, '').trim();
    if (!raw || !Array.isArray(dropdowns) || !dropdowns.length) return null;

    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    const scanPool = expandReplyLines(raw, dropdowns);
    const matched = new Map();

    // Pass 1: Match each line to its dropdown by exact/normalized part label ("Ribosome: Makes proteins")
    // or explicit "Row/Part k: ...".
    for (const line of scanPool) {
      let foundByLabel = false;
      for (const item of dropdowns) {
        if (matched.has(item.index)) continue;
        const rhs = extractAnswerAfterLabel(line, item.label);
        if (rhs == null) continue;
        const optIdx = matchDropdownOption(item.options, rhs);
        if (optIdx >= 0) {
          matched.set(item.index, item.options[optIdx]);
          foundByLabel = true;
          break;
        }
      }
      if (foundByLabel) continue;

      const partMatch = cleanReplyLinePrefix(line).match(/^(?:part|dropdown|blank|row|item)\s*(\d+)\s*(?::|->|→|=>|—|–|\s+-\s+)\s*(.+)$/i);
      if (partMatch) {
        const idx = Number(partMatch[1]) - 1;
        if (idx >= 0 && idx < dropdowns.length && !matched.has(idx)) {
          const optIdx = matchDropdownOption(dropdowns[idx].options, partMatch[2]);
          if (optIdx >= 0) matched.set(idx, dropdowns[idx].options[optIdx]);
        }
      }
    }

    if (matched.size === dropdowns.length) {
      return {
        picks: dropdowns.map(item => {
          const opt = matched.get(item.index);
          return {index: opt.index, value: opt.value, label: opt.label};
        }),
      };
    }

    // Pass 2: Positional fallback (e.g. one answer per line in order).
    let scanLines = lines;
    const ansIdx = lines.findIndex(line => /^(?:\*\*)?(?:final\s+)?answers?\s*(?:\*\*)?\s*:/i.test(line));
    if (ansIdx >= 0) {
      const after = [];
      const same = lines[ansIdx].replace(/^(?:\*\*)?(?:final\s+)?answers?\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, '').trim();
      if (same) after.push(same);
      for (let i = ansIdx + 1; i < lines.length; i++) {
        if (/^[-•*]\s+/.test(lines[i]) && !/(?::|->|→|=>|—|–)/.test(lines[i])) break;
        after.push(lines[i]);
      }
      if (after.length) scanLines = after;
    }

    const candidates = scanLines
      .filter(line => {
        const stripped = clean(stripMarkdownInline(line));
        return stripped && !/^question\s*\d*\s*:?\s*$/i.test(stripped) && !/^(?:final\s+)?answers?\s*:?\s*$/i.test(stripped) && !/^steps?:/i.test(stripped);
      })
      .map(line => {
        const cleaned = cleanReplyLinePrefix(line);
        const sep = cleaned.match(/^.+?\s*(?::|->|→|=>|—|–|\s+-\s+)\s*(.+)$/);
        return sep ? sep[1].trim() : cleaned;
      })
      .filter(Boolean);

    if (candidates.length >= dropdowns.length) {
      const slice = candidates.slice(0, dropdowns.length);
      const temp = new Map(matched);
      let ok = true;
      for (let i = 0; i < dropdowns.length; i++) {
        if (temp.has(i)) continue;
        const optIdx = matchDropdownOption(dropdowns[i].options, slice[i]);
        if (optIdx < 0) { ok = false; break; }
        temp.set(i, dropdowns[i].options[optIdx]);
      }
      if (ok && temp.size === dropdowns.length) {
        for (const [k, v] of temp) matched.set(k, v);
      }
    }

    if (matched.size !== dropdowns.length) return null;
    return {
      picks: dropdowns.map(item => {
        const opt = matched.get(item.index);
        return {index: opt.index, value: opt.value, label: opt.label};
      }),
    };
  }

  function setSelectOption(dropdown, pick) {
    const select = dropdown?.select;
    const optEntry = dropdown?.options?.[pick.index];
    if (!select || !optEntry) return;
    if (optEntry.option) optEntry.option.selected = true;
    setNativeValue(select, String(pick.value));
    select.dispatchEvent?.(new Event('input', {bubbles: true}));
    select.dispatchEvent?.(new Event('change', {bubbles: true}));
    select.blur?.();
  }

  function verifyDropdowns(dropdowns, picks) {
    if (!Array.isArray(dropdowns) || !dropdowns.length || !Array.isArray(picks) || picks.length !== dropdowns.length) {
      return false;
    }
    return dropdowns.every((item, idx) => String(item.select?.value ?? '') === String(picks[idx].value));
  }

  async function selectAndVerifyDropdowns(dropdowns, picks) {
    if (!Array.isArray(dropdowns) || !dropdowns.length || !Array.isArray(picks) || picks.length !== dropdowns.length) {
      return {ok: false, picks: []};
    }
    dropdowns.forEach((item, idx) => setSelectOption(item, picks[idx]));
    let verified = verifyDropdowns(dropdowns, picks);
    if (!verified) {
      dropdowns.forEach((item, idx) => {
        if (String(item.select?.value ?? '') !== String(picks[idx].value)) setSelectOption(item, picks[idx]);
      });
      verified = verifyDropdowns(dropdowns, picks);
    }
    // Wait one tick to confirm Canvas/React did not reset any dropdown.
    await new Promise(resolve => setTimeout(resolve, 40));
    if (!verifyDropdowns(dropdowns, picks)) {
      dropdowns.forEach((item, idx) => {
        if (String(item.select?.value ?? '') !== String(picks[idx].value)) setSelectOption(item, picks[idx]);
      });
      verified = verifyDropdowns(dropdowns, picks);
    }
    dropdowns.forEach(item => item.select?.blur?.());
    return {ok: verified, picks};
  }

  globalThis.__auraCanvasMC = {
    letterForIndex,
    indexForLetter,
    decodeEquationSrc,
    extractMathML,
    extractNodeContent,
    findQuestionContainer,
    extractCanvasMC,
    buildPrompt,
    parseChoiceReply,
    parseCheckboxReply,
    parseTextReply,
    parseDropdownReply,
    matchDropdownOption,
    formatTextForField,
    stripLatexToPlain,
    spaceEquation,
    isChoiceSelected,
    verifySelection,
    verifyCheckboxSelection,
    verifyTextFields,
    verifyDropdowns,
    selectAndVerifyChoice,
    selectAndVerifyCheckboxes,
    fillAndVerifyTextFields,
    selectAndVerifyDropdowns,
  };
})();
