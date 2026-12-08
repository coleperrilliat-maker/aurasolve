// Google Forms question extractor, prompt formatter, reply parser, and
// verified answer applier. Mirrors canvas-mc.js and reuses its math/vision/
// parsing helpers so Google Forms uses the exact same DeepSeek -> action ->
// verify pipeline as Canvas.
(() => {
  if (globalThis.__auraGForms) return;

  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const TEXT_FIELD = 'input[type="text"], input[type="email"], input[type="number"], input[type="url"], input[type="tel"], input:not([type])';
  const BLANK_OPTION = /^(?:choose|select|\[\s*(?:choose|select)\s*\]|--\s*(?:choose|select)\s*--|-+)$/i;
  const MONTHS = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
    may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
    sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };

  const mc = () => globalThis.__auraCanvasMC || {};

  function inFrame() {
    try { return globalThis !== globalThis.top; } catch { return true; }
  }

  function isVisuallyHidden(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute?.('hidden')) return true;
      if (cur.getAttribute?.('aria-hidden') === 'true') return true;
      if (typeof getComputedStyle === 'function') {
        const style = getComputedStyle(cur);
        if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) return true;
      }
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
      cur = cur.parentElement;
    }
    return false;
  }

  // Checkbox choices in Google Forms are nested role="listitem" nodes, so walk
  // up until we hit the question card that contains a [role="heading"].
  function findFormQuestion(node) {
    let el = node?.nodeType === 1 ? node : node?.parentElement;
    while (el) {
      const item = el.closest?.('.Qr7Oae, [role="listitem"]');
      if (!item) break;
      if (item.querySelector?.('[role="heading"]')) return item;
      el = item.parentElement;
    }
    return null;
  }

  function questionNumberFor(root) {
    const doc = root?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc?.querySelectorAll) return 1;
    const items = [];
    for (const item of doc.querySelectorAll('.Qr7Oae, [role="listitem"]')) {
      if (!item.querySelector?.('[role="heading"]')) continue;
      const parent = item.parentElement?.closest?.('.Qr7Oae, [role="listitem"]');
      if (parent?.querySelector?.('[role="heading"]')) continue;
      if (!items.includes(item)) items.push(item);
    }
    const idx = items.indexOf(root);
    return idx >= 0 ? idx + 1 : 1;
  }

  function optionDataValue(el) {
    return clean(
      el?.dataset?.value ??
      el?.dataset?.answerValue ??
      el?.getAttribute?.('data-value') ??
      el?.getAttribute?.('data-answer-value') ??
      '',
    );
  }

  function extractAriaChoiceLabel(el) {
    const dataVal = optionDataValue(el);
    const isOther = dataVal === '__other_option__';
    const wrap = el.closest?.('label') || el.parentElement;
    const helper = mc().extractNodeContent;
    const media = wrap && helper ? helper(wrap) : {text: '', needsVision: false, images: []};

    let label = '';
    if (isOther) {
      label = 'Other';
    } else if (dataVal) {
      label = dataVal;
    } else {
      const aria = clean(el.getAttribute?.('aria-label') || '');
      label = aria || media.text || clean(el.innerText || el.textContent || '');
    }

    return {
      text: label,
      needsVision: Boolean(media.needsVision || !label),
      images: media.images || [],
      isOther,
    };
  }

  function leafGroups(groups) {
    return groups.filter(g => !groups.some(other => other !== g && g.contains?.(other)));
  }

  function extractGridColumnHeaders(root) {
    const headerRow = [...root.querySelectorAll('.ssX1Bd, [role="row"]')]
      .find(row => !isVisuallyHidden(row) && !row.querySelector?.('[role="radio"], [role="checkbox"]'));
    if (!headerRow) return [];
    const cells = [...headerRow.querySelectorAll('.V4d7Ke, [role="columnheader"], th')]
      .filter(el => !isVisuallyHidden(el));
    if (!cells.length) return [];
    const labels = cells.map(el => clean(el.innerText || el.textContent || ''));
    // Google Forms grid header row starts with an empty corner cell above the row labels.
    if (labels.length > 1 && !labels[0]) labels.shift();
    return labels.filter(Boolean);
  }

  function looksLikeGridCell(el) {
    const aria = clean(el?.getAttribute?.('aria-label') || '');
    return /,\s*response\s+for\s+/i.test(aria);
  }

  function gridGroups(root) {
    const rawRadios = [...root.querySelectorAll('[role="radiogroup"]')]
      .filter(g => !isVisuallyHidden(g) && g.querySelector?.('[role="radio"]'));
    const radios = leafGroups(rawRadios);
    if (radios.length > 1) {
      return {multi: false, groups: radios, control: '[role="radio"]', headers: extractGridColumnHeaders(root)};
    }
    if (radios.length === 1) {
      const cells = [...radios[0].querySelectorAll('[role="radio"]')].filter(el => !isVisuallyHidden(el));
      const headers = extractGridColumnHeaders(root);
      if (cells.length >= 2 && (headers.length >= 2 || cells.some(looksLikeGridCell))) {
        return {multi: false, groups: radios, control: '[role="radio"]', headers};
      }
    }

    const rawBoxes = [...root.querySelectorAll('[role="group"]')]
      .filter(g => !isVisuallyHidden(g) && g.querySelector?.('[role="checkbox"]'));
    const boxes = leafGroups(rawBoxes);
    if (boxes.length > 1) {
      return {multi: true, groups: boxes, control: '[role="checkbox"]', headers: extractGridColumnHeaders(root)};
    }
    if (boxes.length === 1) {
      const cells = [...boxes[0].querySelectorAll('[role="checkbox"]')].filter(el => !isVisuallyHidden(el));
      const headers = extractGridColumnHeaders(root);
      if (cells.length >= 2 && (headers.length >= 2 || cells.some(looksLikeGridCell))) {
        return {multi: true, groups: boxes, control: '[role="checkbox"]', headers};
      }
    }

    // Fallback for checkbox grids whose rows use .lLfZXe / [role="list"] instead of [role="group"].
    const fallbackBoxRows = leafGroups(
      [...root.querySelectorAll('.lLfZXe, [role="list"]')]
        .filter(g => {
          if (isVisuallyHidden(g)) return false;
          if (g.querySelector?.('[role="listitem"]')) return false;
          const cells = [...g.querySelectorAll('[role="checkbox"]')].filter(el => !isVisuallyHidden(el));
          return cells.length >= 2;
        }),
    );
    if (fallbackBoxRows.length > 1) {
      return {multi: true, groups: fallbackBoxRows, control: '[role="checkbox"]', headers: extractGridColumnHeaders(root)};
    }
    return null;
  }

  function resolveAriaLabelledBy(el) {
    const rawIds = clean(el?.getAttribute?.('aria-labelledby') || '');
    if (!rawIds) return '';
    const doc = el?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    if (!doc?.getElementById) return '';
    const parts = rawIds
      .split(/\s+/)
      .map(id => clean(doc.getElementById(id)?.innerText || doc.getElementById(id)?.textContent || ''))
      .filter(Boolean);
    return clean(parts.join(' '));
  }

  function parseResponseForPair(aria) {
    const m = clean(aria).match(/^(.+?),\s*response\s+for\s+(.+)$/i);
    if (!m) return null;
    return {left: clean(m[1]), right: clean(m[2])};
  }

  function gridRowLabel(group, index, cells = []) {
    const aria = clean(group.getAttribute?.('aria-label') || '');
    if (aria) return aria;
    const labelledBy = resolveAriaLabelledBy(group);
    if (labelledBy) return labelledBy;

    const helper = mc().extractNodeContent;
    const labelCandidates = [
      ...group.querySelectorAll?.('.V4d7Ke.wzWPxe, .wzWPxe, [role="rowheader"], th') || [],
      ...group.querySelectorAll?.('[role="presentation"], div, span') || [],
    ];
    for (const node of labelCandidates) {
      if (isVisuallyHidden(node)) continue;
      if (node.querySelector?.('[role="radio"], [role="checkbox"]')) continue;
      const text = helper ? helper(node).text : clean(node.innerText || node.textContent || '');
      if (text) return text;
    }

    for (const cell of cells) {
      const pair = parseResponseForPair(cell.getAttribute?.('aria-label') || '');
      if (pair?.right) return pair.right;
    }
    return `Row ${index + 1}`;
  }

  function extractGridCellLabel(cell, colIndex, headerLabels = [], rowLabel = '') {
    const dataVal = optionDataValue(cell);
    if (dataVal && dataVal !== '__other_option__') return dataVal;

    if (headerLabels[colIndex]) return headerLabels[colIndex];

    const aria = clean(cell.getAttribute?.('aria-label') || '');
    const pair = parseResponseForPair(aria);
    if (pair) {
      const rowNorm = clean(rowLabel).toLowerCase();
      if (rowNorm && pair.left.toLowerCase() === rowNorm) return pair.right;
      return pair.left;
    }
    if (aria) return aria;

    const info = extractAriaChoiceLabel(cell);
    return info.text || `Column ${colIndex + 1}`;
  }

  function dateFields(root) {
    const inputs = [...root.querySelectorAll('input')].filter(el => !isVisuallyHidden(el) && !el.disabled);
    const native = inputs.find(el => String(el.type || '').toLowerCase() === 'date') || null;
    const part = re => inputs.find(el => re.test(el.getAttribute?.('aria-label') || ''));
    return {native, month: part(/month/i) || null, day: part(/day/i) || null, year: part(/year/i) || null};
  }

  function timeFields(root) {
    const inputs = [...root.querySelectorAll('input')].filter(el => !isVisuallyHidden(el) && !el.disabled);
    const native = inputs.find(el => String(el.type || '').toLowerCase() === 'time') || null;
    const part = re => inputs.find(el => re.test(el.getAttribute?.('aria-label') || ''));
    const meridiem = [...root.querySelectorAll('[role="listbox"]')].find(el => !isVisuallyHidden(el)) || null;
    return {native, hour: part(/hour/i) || null, minute: part(/minute/i) || null, meridiem};
  }

  function collectQuestionMedia(root) {
    const images = [];
    const seen = new Set();
    let needsVision = false;
    for (const img of root.querySelectorAll('img')) {
      if (isVisuallyHidden(img)) continue;
      if (img.closest?.('[role="option"], [role="listbox"]')) continue;
      // Choice-row images are captured by extractAriaChoiceLabel; stem images here.
      if (img.closest?.('label')?.querySelector?.('[role="radio"], [role="checkbox"]')) continue;
      const src = String(img.currentSrc || img.src || img.getAttribute?.('src') || img.dataset?.src || '');
      const width = img.naturalWidth || img.width || 0;
      const height = img.naturalHeight || img.height || 0;
      if (width > 0 && height > 0 && width < 16 && height < 16) continue;
      const key = src || clean(img.alt || '') || `img-${images.length}`;
      if (!seen.has(key)) {
        seen.add(key);
        images.push(key);
      }
      needsVision = true;
    }
    for (const svg of root.querySelectorAll('svg')) {
      if (isVisuallyHidden(svg)) continue;
      const rect = typeof svg.getBoundingClientRect === 'function' ? svg.getBoundingClientRect() : null;
      if (rect && rect.width > 0 && rect.height > 0 && rect.width < 24 && rect.height < 24) continue;
      const shapes = svg.querySelectorAll?.('path, circle, ellipse, line, rect, polygon, polyline') || [];
      if (shapes.length > 1) {
        needsVision = true;
        images.push(`svg:${shapes.length}`);
      }
    }
    return {needsVision, images};
  }

  function extractHeadingAndDescription(root) {
    const helper = mc().extractNodeContent;
    const headingBox = root.querySelector?.('[role="heading"] .M7eMe, [role="heading"]');
    const titleRes = headingBox && helper
      ? helper(headingBox)
      : {text: clean(headingBox?.innerText || headingBox?.textContent || ''), needsVision: false, images: []};
    const title = titleRes.text.replace(/\s*\*$/, '').trim();

    let descText = '';
    let descNeedsVision = false;
    let descImages = [];
    const heading = root.querySelector?.('[role="heading"]');
    const descEl = heading?.parentElement?.nextElementSibling;
    if (descEl && !isVisuallyHidden(descEl) && !descEl.querySelector?.('[role="radio"], [role="checkbox"], [role="listbox"], input, textarea')) {
      const descRes = helper ? helper(descEl) : {text: clean(descEl.innerText || descEl.textContent || ''), needsVision: false, images: []};
      if (descRes.text && !/^\d+\s*points?$/i.test(descRes.text)) {
        descText = descRes.text;
        descNeedsVision = descRes.needsVision;
        descImages = descRes.images;
      }
    }

    const questionText = [title, descText].filter(Boolean).join('\n');
    const media = collectQuestionMedia(root);
    return {
      title,
      description: descText,
      questionText,
      needsVision: Boolean(titleRes.needsVision || descNeedsVision || media.needsVision),
      images: [...titleRes.images, ...descImages, ...media.images],
    };
  }

  function computeRect(root) {
    const box = typeof root.getBoundingClientRect === 'function' ? root.getBoundingClientRect() : null;
    if (!box) return null;
    const vw = Number(globalThis.innerWidth) || 0;
    const vh = Number(globalThis.innerHeight) || 0;
    const boxRight = typeof box.right === 'number' ? box.right : box.left + box.width;
    const boxBottom = typeof box.bottom === 'number' ? box.bottom : box.top + box.height;
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const right = vw ? Math.min(vw, boxRight) : boxRight;
    const bottom = vh ? Math.min(vh, boxBottom) : boxBottom;
    if (right - left < 40 || bottom - top < 40) return null;
    return {x: left, y: top, width: right - left, height: bottom - top};
  }

  function extractListboxOptions(listbox, root) {
    const raw = [...(listbox.querySelectorAll?.('[role="option"]') || []), ...(root.querySelectorAll?.('[role="option"]') || [])];
    const seen = new Set();
    const out = [];
    for (const opt of raw) {
      if (opt.getAttribute?.('aria-disabled') === 'true') continue;
      const val = optionDataValue(opt);
      const label = val || clean(opt.innerText || opt.textContent || '');
      if (!label || BLANK_OPTION.test(label)) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({index: out.length, value: val || label, label, option: opt});
    }
    return out;
  }

  function buildFormPrompt(extracted) {
    const helper = mc().buildPrompt;
    const n = extracted.questionNumber;
    const visionNote = extracted.needsVision
      ? '\nUse the attached screenshot to carefully read every image, number line, graph, diagram, or picture choice.'
      : '';

    if (extracted.kind === 'date') {
      return [
        `Solve this date question accurately. Double-check the exact date before answering.`,
        `Reply with ONLY the date in YYYY-MM-DD format:`,
        `Question ${n}: YYYY-MM-DD`,
        `No explanation, no extra text.${visionNote}`,
        '',
        `Question ${n}: ${extracted.questionText || '[see image]'}`,
      ].join('\n');
    }

    if (extracted.kind === 'time') {
      return [
        `Solve this time question accurately. Double-check the exact time before answering.`,
        `Reply with ONLY the time in 24-hour HH:MM format:`,
        `Question ${n}: HH:MM`,
        `No explanation, no extra text.${visionNote}`,
        '',
        `Question ${n}: ${extracted.questionText || '[see image]'}`,
      ].join('\n');
    }

    if (extracted.kind === 'checkgrid') {
      const formatLines = extracted.gridRows.map(row => `${row.label}: <EXACT COLUMNS separated by commas>`).join('\n');
      const rowBlocks = extracted.gridRows.map(row =>
        `${row.number}. ${row.label}\n   Columns: ${row.options.map(o => o.label).join(' | ')}`,
      ).join('\n');
      return [
        `Solve this checkbox grid question accurately. For EVERY row, evaluate ALL columns (one or more columns may be checked per row) and double-check every answer.`,
        `Copy each chosen column name EXACTLY as written in that row's Columns list.`,
        `Reply with ONLY one line per row in exact order (plain text, no markdown bold, no bullets, no explanation):`,
        formatLines,
        `No explanation, no extra text.${visionNote}`,
        '',
        `Question ${n}: ${extracted.questionText || '[see image]'}`,
        rowBlocks,
      ].join('\n');
    }

    if (extracted.kind === 'grid') {
      const formatLines = extracted.gridRows.map(row => `${row.label}: <EXACT COLUMN>`).join('\n');
      const rowBlocks = extracted.gridRows.map(row =>
        `${row.number}. ${row.label}\n   Options: ${row.options.map(o => o.label).join(' | ')}`,
      ).join('\n');
      return [
        `Solve this multiple-choice grid / matching question accurately. Carefully match EVERY row to its single best column from the Options list and double-check every answer.`,
        `Copy each chosen column name EXACTLY as written in that row's Options list.`,
        `Reply with ONLY one line per row in exact order (plain text, no markdown bold, no bullets, no explanation):`,
        formatLines,
        `No explanation, no extra text.${visionNote}`,
        '',
        `Question ${n}: ${extracted.questionText || '[see image]'}`,
        rowBlocks,
      ].join('\n');
    }

    if (extracted.kind === 'dropdown') {
      return helper({
        kind: 'dropdown',
        questionNumber: n,
        questionText: extracted.questionText,
        dropdowns: extracted.dropdowns,
        needsVision: extracted.needsVision,
      });
    }

    if (extracted.kind === 'text') {
      return helper({
        kind: 'text',
        questionNumber: n,
        questionText: extracted.questionText,
        fields: extracted.fields,
        needsVision: extracted.needsVision,
      });
    }

    return helper({
      kind: extracted.kind,
      questionNumber: n,
      questionText: extracted.questionText,
      choices: extracted.choices,
      needsVision: extracted.needsVision,
    });
  }

  function extractGoogleFormQuestion(root) {
    if (!root) return null;
    const questionNumber = questionNumberFor(root);
    const stem = extractHeadingAndDescription(root);
    const rect = computeRect(root);
    const base = {
      root,
      questionNumber,
      questionText: stem.questionText,
      rect,
      devicePixelRatio: globalThis.devicePixelRatio || 1,
      fullTab: inFrame(),
      choices: [],
      fields: [],
      dropdowns: [],
      gridRows: [],
    };

    // 1. Multiple-Choice Grid / Checkbox Grid
    const grid = gridGroups(root);
    if (grid) {
      const kind = grid.multi ? 'checkgrid' : 'grid';
      const headers = Array.isArray(grid.headers) ? grid.headers : [];
      const gridRows = grid.groups.map((group, idx) => {
        const cells = [...group.querySelectorAll(grid.control)].filter(el => !isVisuallyHidden(el) && el.getAttribute?.('aria-disabled') !== 'true');
        const label = gridRowLabel(group, idx, cells);
        const options = cells.map((cell, cIdx) => {
          const text = extractGridCellLabel(cell, cIdx, headers, label);
          return {index: cIdx, value: text, label: text, el: cell};
        });
        return {index: idx, number: idx + 1, label, group, options};
      }).filter(row => row.options.length > 0);
      if (gridRows.length) {
        const counts = new Map();
        for (const row of gridRows) counts.set(row.label.toLowerCase(), (counts.get(row.label.toLowerCase()) || 0) + 1);
        for (const row of gridRows) {
          if ((counts.get(row.label.toLowerCase()) || 0) > 1) row.label = `Row ${row.number} (${row.label})`;
        }
        const needsVision = Boolean(stem.needsVision || !stem.questionText);
        const extracted = {
          ...base,
          kind,
          effort: 'medium',
          gridRows,
          needsVision,
          fingerprint: [kind, stem.questionText, ...stem.images, ...gridRows.map(r => `${r.label}:${r.options.map(o => o.label).join('|')}`)].join('\n'),
        };
        extracted.prompt = buildFormPrompt(extracted);
        return extracted;
      }
    }

    // 2. Date
    const date = dateFields(root);
    if (date.native || (date.month && date.day) || (date.year && date.month)) {
      const needsVision = Boolean(stem.needsVision || !stem.questionText);
      const extracted = {
        ...base,
        kind: 'date',
        effort: needsVision ? 'medium' : 'low',
        date,
        needsVision,
        fingerprint: ['date', stem.questionText, ...stem.images].join('\n'),
      };
      extracted.prompt = buildFormPrompt(extracted);
      return extracted;
    }

    // 3. Time
    const time = timeFields(root);
    if (time.native || (time.hour && time.minute)) {
      const needsVision = Boolean(stem.needsVision || !stem.questionText);
      const extracted = {
        ...base,
        kind: 'time',
        effort: needsVision ? 'medium' : 'low',
        time,
        needsVision,
        fingerprint: ['time', stem.questionText, ...stem.images].join('\n'),
      };
      extracted.prompt = buildFormPrompt(extracted);
      return extracted;
    }

    // 4. Radio (Multiple Choice & Linear Scale)
    const radios = [...root.querySelectorAll('[role="radio"]')].filter(el => !isVisuallyHidden(el) && el.getAttribute?.('aria-disabled') !== 'true');
    if (radios.length >= 2) {
      const letterForIndex = mc().letterForIndex || (i => String.fromCharCode(65 + i));
      const choices = radios.map((input, index) => {
        const info = extractAriaChoiceLabel(input);
        return {
          index,
          letter: letterForIndex(index),
          label: info.text,
          needsVision: info.needsVision,
          images: info.images,
          input,
          clickTarget: input,
        };
      });
      const needsVision = Boolean(stem.needsVision || !stem.questionText || choices.some(c => c.needsVision || !c.label));
      const extracted = {
        ...base,
        kind: 'radio',
        effort: needsVision ? 'medium' : 'low',
        choices,
        needsVision,
        fingerprint: ['radio', stem.questionText, ...stem.images, ...choices.map(c => `${c.letter}:${c.label}:${c.images.join(',')}`)].join('\n'),
      };
      extracted.prompt = buildFormPrompt(extracted);
      return extracted;
    }

    // 5. Checkboxes
    const boxes = [...root.querySelectorAll('[role="checkbox"]')].filter(el => !isVisuallyHidden(el) && el.getAttribute?.('aria-disabled') !== 'true');
    if (boxes.length >= 1) {
      const letterForIndex = mc().letterForIndex || (i => String.fromCharCode(65 + i));
      const choices = boxes.map((input, index) => {
        const info = extractAriaChoiceLabel(input);
        return {
          index,
          letter: letterForIndex(index),
          label: info.text,
          needsVision: info.needsVision,
          images: info.images,
          input,
          clickTarget: input,
        };
      });
      const needsVision = Boolean(stem.needsVision || !stem.questionText || choices.some(c => c.needsVision || !c.label));
      const extracted = {
        ...base,
        kind: 'checkbox',
        effort: needsVision ? 'medium' : 'low',
        choices,
        needsVision,
        fingerprint: ['checkbox', stem.questionText, ...stem.images, ...choices.map(c => `${c.letter}:${c.label}:${c.images.join(',')}`)].join('\n'),
      };
      extracted.prompt = buildFormPrompt(extracted);
      return extracted;
    }

    // 6. Dropdown ([role="listbox"])
    const listbox = [...root.querySelectorAll('[role="listbox"]')].find(el => !isVisuallyHidden(el)) || null;
    if (listbox) {
      const options = extractListboxOptions(listbox, root);
      if (options.length) {
        const dropdowns = [{
          index: 0,
          number: 1,
          label: stem.title || 'Answer',
          listbox,
          root,
          options,
        }];
        const needsVision = Boolean(stem.needsVision || !stem.questionText);
        const extracted = {
          ...base,
          kind: 'dropdown',
          effort: 'medium',
          dropdowns,
          needsVision,
          fingerprint: ['dropdown', stem.questionText, ...stem.images, ...options.map(o => o.label)].join('\n'),
        };
        extracted.prompt = buildFormPrompt(extracted);
        return extracted;
      }
    }

    // 7. Short answer & Paragraph (<input> / <textarea>)
    const textEls = [...root.querySelectorAll(`textarea, ${TEXT_FIELD}`)].filter(el => {
      if (isVisuallyHidden(el) || el.disabled || el.readOnly) return false;
      const type = String(el.type || '').toLowerCase();
      if (['hidden', 'radio', 'checkbox', 'button', 'submit', 'file', 'image'].includes(type)) return false;
      return true;
    });
    if (!textEls.length) return null;

    const fields = textEls.map((input, index) => {
      const tag = String(input.tagName || '').toUpperCase();
      const type = String(input.type || '').toLowerCase();
      const kind = tag === 'TEXTAREA' ? 'essay' : (type === 'number' ? 'numeric' : 'text');
      const aria = clean(input.getAttribute?.('aria-label') || '');
      const label = aria && !/^(your answer|answer|short answer|long answer)$/i.test(aria) ? aria : '';
      return {index, number: index + 1, input, textarea: null, isContentEditable: false, kind, label, inline: false};
    });
    const needsVision = Boolean(stem.needsVision || !stem.questionText);
    const extracted = {
      ...base,
      kind: 'text',
      effort: needsVision ? 'medium' : 'low',
      fields,
      needsVision,
      fingerprint: ['text', stem.questionText, ...stem.images, ...fields.map(f => `${f.number}:${f.kind}:${f.label}`)].join('\n'),
    };
    extracted.prompt = buildFormPrompt(extracted);
    return extracted;
  }

  function parseFormDate(reply) {
    const raw = String(reply || '').replace(/\r/g, '').trim();
    if (!raw) return null;
    const stripped = clean(
      raw
        .replace(/^\*\*|\*\*$/g, '')
        .replace(/^question\s*\d*\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, '')
        .replace(/^(?:\*\*)?(?:final\s+)?answer\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, ''),
    );
    let year, month, day;
    const isoMatch = stripped.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
    const usMatch = !isoMatch && stripped.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
    const wordMatch = !isoMatch && !usMatch && stripped.match(/([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i);
    const dmyMatch = !isoMatch && !usMatch && !wordMatch && stripped.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+),?\s+(\d{4})/i);

    if (isoMatch) {
      year = Number(isoMatch[1]); month = Number(isoMatch[2]); day = Number(isoMatch[3]);
    } else if (usMatch) {
      month = Number(usMatch[1]); day = Number(usMatch[2]); year = Number(usMatch[3]);
    } else if (wordMatch) {
      month = MONTHS[wordMatch[1].toLowerCase()]; day = Number(wordMatch[2]); year = Number(wordMatch[3]);
    } else if (dmyMatch) {
      day = Number(dmyMatch[1]); month = MONTHS[dmyMatch[2].toLowerCase()]; year = Number(dmyMatch[3]);
    } else {
      return null;
    }

    if (!Number.isInteger(year) || year < 1000 || year > 9999) return null;
    if (!Number.isInteger(month) || month < 1 || month > 12) return null;
    if (!Number.isInteger(day) || day < 1 || day > 31) return null;
    return {
      year,
      month,
      day,
      iso: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    };
  }

  function parseFormTime(reply) {
    const raw = String(reply || '').replace(/\r/g, '').trim();
    if (!raw) return null;
    const stripped = clean(
      raw
        .replace(/^\*\*|\*\*$/g, '')
        .replace(/^question\s*\d*\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, '')
        .replace(/^(?:\*\*)?(?:final\s+)?answer\s*(?:\*\*)?\s*:\s*(?:\*\*)?\s*/i, ''),
    );
    const m = stripped.match(/(\d{1,2}):(\d{2})(?:\s*(a\.?m\.?|p\.?m\.?))?/i);
    if (!m) return null;
    let hour = Number(m[1]);
    const minute = Number(m[2]);
    const mer = (m[3] || '').replace(/\./g, '').toLowerCase();
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
    if (mer) {
      if (hour < 1 || hour > 12) return null;
      if (mer === 'pm' && hour < 12) hour += 12;
      if (mer === 'am' && hour === 12) hour = 0;
    } else if (hour < 0 || hour > 23) {
      return null;
    }
    const pm = hour >= 12;
    const hour12 = hour % 12 === 0 ? 12 : hour % 12;
    return {
      hour,
      hour12,
      minute,
      pm,
      iso: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    };
  }

  function stripMarkdown(text) {
    return String(text ?? '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\*+\s*|\s*\*+$/g, '');
  }

  function cleanCheckGridLine(line) {
    return clean(stripMarkdown(line))
      .replace(/^[\s>*•-]+/, '')
      .replace(/^(?:final\s+)?answers?\s*:\s*/i, '')
      .replace(/^question\s*\d*\s*:\s*/i, '')
      .replace(/^[\s>*•-]+/, '')
      .replace(/^\d+[).]\s*/, '')
      .trim();
  }

  function parseCheckGridReply(reply, gridRows) {
    const raw = String(reply || '').replace(/\r/g, '').trim();
    if (!raw || !Array.isArray(gridRows) || !gridRows.length) return null;
    const matchOpt = mc().matchDropdownOption;
    if (!matchOpt) return null;

    const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
    const matched = new Map();

    const parseRowCells = (row, rhs) => {
      const cleaned = clean(stripMarkdown(rhs));
      if (!cleaned) return null;
      if (/^(?:none|n\/a|nothing)$/i.test(cleaned)) return [];
      // Exact full-string match first
      const fullIdx = matchOpt(row.options, cleaned);
      if (fullIdx >= 0) return [fullIdx];
      const pieces = cleaned.split(/\s*(?:,|;|\||\band\b|&)\s*/i).map(p => clean(stripMarkdown(p))).filter(Boolean);
      const set = new Set();
      for (const piece of pieces) {
        const idx = matchOpt(row.options, piece);
        if (idx >= 0) set.add(idx);
      }
      return set.size ? [...set].sort((a, b) => a - b) : null;
    };

    const escapeRe = s => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const line of lines) {
      const normLine = cleanCheckGridLine(line);
      if (!normLine) continue;
      let hit = false;
      for (const row of gridRows) {
        if (matched.has(row.index)) continue;
        const re = new RegExp(`^${escapeRe(clean(stripMarkdown(row.label)))}\\s*(?::|->|→|=>|—|–|\\s+-\\s+|\\s+=\\s+)\\s*(.+)$`, 'i');
        const m = normLine.match(re);
        if (!m) continue;
        const indices = parseRowCells(row, m[1]);
        if (indices !== null) {
          matched.set(row.index, indices);
          hit = true;
          break;
        }
      }
      if (hit) continue;
      const rowNum = normLine.match(/^(?:row|part|item)\s*(\d+)\s*(?::|->|→|=>|—|–|\s+-\s+)\s*(.+)$/i);
      if (rowNum) {
        const idx = Number(rowNum[1]) - 1;
        if (idx >= 0 && idx < gridRows.length && !matched.has(idx)) {
          const indices = parseRowCells(gridRows[idx], rowNum[2]);
          if (indices !== null) matched.set(idx, indices);
        }
      }
    }

    if (matched.size !== gridRows.length) {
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
        .filter(l => {
          const s = clean(stripMarkdown(l));
          return s && !/^question\s*\d*\s*:?\s*$/i.test(s) && !/^(?:final\s+)?answers?\s*:?\s*$/i.test(s) && !/^steps?:/i.test(s);
        })
        .map(l => {
          const c = cleanCheckGridLine(l);
          const sep = c.match(/^.+?\s*(?::|->|→|=>|—|–|\s+-\s+)\s*(.+)$/);
          return sep ? sep[1].trim() : c;
        })
        .filter(Boolean);
      if (candidates.length >= gridRows.length) {
        const temp = new Map(matched);
        let ok = true;
        for (let i = 0; i < gridRows.length; i++) {
          if (temp.has(i)) continue;
          const indices = parseRowCells(gridRows[i], candidates[i]);
          if (indices === null) { ok = false; break; }
          temp.set(i, indices);
        }
        if (ok && temp.size === gridRows.length) {
          for (const [k, v] of temp) matched.set(k, v);
        }
      }
    }

    if (matched.size !== gridRows.length) return null;
    return {
      rows: gridRows.map(row => ({index: row.index, cellIndices: matched.get(row.index)})),
    };
  }

  async function pressPoint(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    el.scrollIntoView?.({block: 'center', inline: 'nearest'});
    await pause(30);
    const rect = el.getBoundingClientRect();
    const point = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    if (point.x < 0 || point.y < 0) return;
    try {
      await chrome.runtime.sendMessage({type: 'pressPoint', point});
    } catch {}
  }

  function isAriaChecked(el) {
    return el?.getAttribute?.('aria-checked') === 'true' || el?.checked === true;
  }

  async function waitForAriaState(el, wantedOn, timeoutMs = 240) {
    if (isAriaChecked(el) === wantedOn) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await pause(25);
      if (isAriaChecked(el) === wantedOn) return true;
    }
    return isAriaChecked(el) === wantedOn;
  }

  async function setAriaChoice(el, wantedOn) {
    if (!el) return false;
    if (isAriaChecked(el) !== wantedOn) {
      el.click?.();
      await waitForAriaState(el, wantedOn, 240);
    }
    if (isAriaChecked(el) !== wantedOn) {
      await pressPoint(el);
      await waitForAriaState(el, wantedOn, 240);
    }
    el.blur?.();
    return isAriaChecked(el) === wantedOn;
  }

  async function selectAndVerifyFormRadio(choices, index) {
    const target = choices?.[index];
    if (!target) return {ok: false, letter: ''};
    await setAriaChoice(target.input, true);
    await pause(40);
    if (!isAriaChecked(target.input)) await setAriaChoice(target.input, true);
    const verified = choices.every((choice, i) => isAriaChecked(choice.input) === (i === index));
    target.input?.blur?.();
    return {ok: verified, letter: target.letter};
  }

  async function selectAndVerifyFormCheckboxes(choices, indices) {
    const wanted = new Set(Array.isArray(indices) ? indices : []);
    if (!Array.isArray(choices) || !choices.length || !wanted.size) return {ok: false, letters: []};
    for (let i = 0; i < choices.length; i++) {
      await setAriaChoice(choices[i].input, wanted.has(i));
    }
    await pause(40);
    let verified = choices.every((choice, i) => isAriaChecked(choice.input) === wanted.has(i));
    if (!verified) {
      for (let i = 0; i < choices.length; i++) {
        if (isAriaChecked(choices[i].input) !== wanted.has(i)) await setAriaChoice(choices[i].input, wanted.has(i));
      }
      verified = choices.every((choice, i) => isAriaChecked(choice.input) === wanted.has(i));
    }
    choices.forEach(choice => choice.input?.blur?.());
    const sorted = [...wanted].filter(i => i >= 0 && i < choices.length).sort((a, b) => a - b);
    return {ok: verified, letters: sorted.map(i => choices[i].letter)};
  }

  async function selectAndVerifyFormGrid(gridRows, picks) {
    if (!Array.isArray(gridRows) || !gridRows.length || !Array.isArray(picks) || picks.length !== gridRows.length) {
      return {ok: false};
    }
    for (let r = 0; r < gridRows.length; r++) {
      const cell = gridRows[r].options[picks[r].index]?.el;
      if (!cell) return {ok: false};
      await setAriaChoice(cell, true);
    }
    await pause(40);
    let verified = gridRows.every((row, r) => isAriaChecked(row.options[picks[r].index]?.el));
    if (!verified) {
      for (let r = 0; r < gridRows.length; r++) {
        const cell = gridRows[r].options[picks[r].index]?.el;
        if (cell && !isAriaChecked(cell)) await setAriaChoice(cell, true);
      }
      verified = gridRows.every((row, r) => isAriaChecked(row.options[picks[r].index]?.el));
    }
    return {ok: verified};
  }

  async function selectAndVerifyFormCheckGrid(gridRows, parsedRows) {
    if (!Array.isArray(gridRows) || !gridRows.length || !Array.isArray(parsedRows) || parsedRows.length !== gridRows.length) {
      return {ok: false};
    }
    for (let r = 0; r < gridRows.length; r++) {
      const wanted = new Set(parsedRows[r].cellIndices || []);
      for (let c = 0; c < gridRows[r].options.length; c++) {
        await setAriaChoice(gridRows[r].options[c].el, wanted.has(c));
      }
    }
    await pause(40);
    const verified = gridRows.every((row, r) => {
      const wanted = new Set(parsedRows[r].cellIndices || []);
      return row.options.every((opt, c) => isAriaChecked(opt.el) === wanted.has(c));
    });
    return {ok: verified};
  }

  function findMatchingListboxOption(root, pickLabel) {
    const matchOpt = mc().matchDropdownOption;
    const collect = container => [...(container?.querySelectorAll?.('[role="option"]') || [])]
      .filter(el => !isVisuallyHidden(el))
      .map(el => ({el, label: optionDataValue(el) || clean(el.innerText || el.textContent || '')}))
      .filter(item => item.label && !BLANK_OPTION.test(item.label));

    const local = collect(root);
    const doc = root?.ownerDocument || (typeof document !== 'undefined' ? document : null);
    const pool = local.length ? local : collect(doc);
    // Walk from the end because Google Forms appends the active popup menu copy last.
    for (let i = pool.length - 1; i >= 0; i--) {
      if (matchOpt && matchOpt([{label: pool[i].label}], pickLabel) === 0) return pool[i].el;
      if (clean(pool[i].label).toLowerCase() === clean(pickLabel).toLowerCase()) return pool[i].el;
    }
    return null;
  }

  async function selectAndVerifyFormDropdown(dropdown, pick) {
    const {listbox, root} = dropdown;
    if (!listbox || !pick) return {ok: false};
    listbox.click?.();
    await pause(160);
    let target = findMatchingListboxOption(root, pick.label);
    if (!target) {
      await pressPoint(listbox);
      await pause(280);
      target = findMatchingListboxOption(root, pick.label);
    }
    if (!target) return {ok: false};
    target.click?.();
    await pause(80);
    const hasSelected = () => {
      const displayed = clean(listbox.innerText || listbox.textContent || '').toLowerCase();
      if (displayed.includes(clean(pick.label).toLowerCase())) return true;
      return target.getAttribute?.('aria-selected') === 'true';
    };
    if (!hasSelected()) {
      await pressPoint(target);
      await pause(80);
    }
    listbox.blur?.();
    return {ok: hasSelected()};
  }

  async function fillAndVerifyFormDate(date, parsed) {
    const fill = mc().fillAndVerifyTextFields;
    if (!fill || !parsed) return {ok: false};
    if (date.native) {
      return fill([{input: date.native, isContentEditable: false, kind: 'text'}], [parsed.iso]);
    }
    const fields = [];
    const values = [];
    if (date.month) { fields.push({input: date.month, isContentEditable: false, kind: 'text'}); values.push(String(parsed.month).padStart(2, '0')); }
    if (date.day) { fields.push({input: date.day, isContentEditable: false, kind: 'text'}); values.push(String(parsed.day).padStart(2, '0')); }
    if (date.year) { fields.push({input: date.year, isContentEditable: false, kind: 'text'}); values.push(String(parsed.year)); }
    if (!fields.length) return {ok: false};
    return fill(fields, values);
  }

  async function fillAndVerifyFormTime(time, parsed, root) {
    const fill = mc().fillAndVerifyTextFields;
    if (!fill || !parsed) return {ok: false};
    if (time.native) {
      return fill([{input: time.native, isContentEditable: false, kind: 'text'}], [parsed.iso]);
    }
    const fields = [];
    const values = [];
    if (time.hour) {
      fields.push({input: time.hour, isContentEditable: false, kind: 'text'});
      values.push(String(time.meridiem ? parsed.hour12 : parsed.hour).padStart(2, '0'));
    }
    if (time.minute) {
      fields.push({input: time.minute, isContentEditable: false, kind: 'text'});
      values.push(String(parsed.minute).padStart(2, '0'));
    }
    const res = fields.length ? await fill(fields, values) : {ok: false};
    if (!res.ok) return res;
    if (time.meridiem) {
      const merLabel = parsed.pm ? 'PM' : 'AM';
      await selectAndVerifyFormDropdown({listbox: time.meridiem, root}, {label: merLabel});
    }
    return {ok: true};
  }

  async function applyGoogleFormReply(extracted, reply) {
    const helper = mc();
    if (extracted.kind === 'radio') {
      const parsed = helper.parseChoiceReply(reply, extracted.choices);
      if (!parsed) throw new Error(`AuraSolve could not match reply "${reply}" to a choice.`);
      const res = await selectAndVerifyFormRadio(extracted.choices, parsed.index);
      if (!res.ok) throw new Error(`AuraSolve could not verify selection of choice ${parsed.letter}.`);
      return res;
    }
    if (extracted.kind === 'checkbox') {
      const parsed = helper.parseCheckboxReply(reply, extracted.choices);
      if (!parsed) throw new Error(`AuraSolve could not match reply "${reply}" to choices.`);
      const res = await selectAndVerifyFormCheckboxes(extracted.choices, parsed.indices);
      if (!res.ok) throw new Error(`AuraSolve could not verify selection of choices ${parsed.letters.join(', ')}.`);
      return res;
    }
    if (extracted.kind === 'dropdown') {
      const parsed = helper.parseDropdownReply(reply, extracted.dropdowns);
      if (!parsed) throw new Error(`AuraSolve could not match reply "${reply}" to dropdown options.`);
      const res = await selectAndVerifyFormDropdown(extracted.dropdowns[0], parsed.picks[0]);
      if (!res.ok) throw new Error('AuraSolve could not verify dropdown selection.');
      return res;
    }
    if (extracted.kind === 'grid') {
      const parsed = helper.parseDropdownReply(reply, extracted.gridRows);
      if (!parsed) throw new Error(`AuraSolve could not match reply "${reply}" to grid rows.`);
      const res = await selectAndVerifyFormGrid(extracted.gridRows, parsed.picks);
      if (!res.ok) throw new Error('AuraSolve could not verify grid selections.');
      return res;
    }
    if (extracted.kind === 'checkgrid') {
      const parsed = parseCheckGridReply(reply, extracted.gridRows);
      if (!parsed) throw new Error(`AuraSolve could not match reply "${reply}" to checkbox grid rows.`);
      const res = await selectAndVerifyFormCheckGrid(extracted.gridRows, parsed.rows);
      if (!res.ok) throw new Error('AuraSolve could not verify checkbox grid selections.');
      return res;
    }
    if (extracted.kind === 'date') {
      const parsed = parseFormDate(reply);
      if (!parsed) throw new Error(`AuraSolve could not parse date "${reply}".`);
      const res = await fillAndVerifyFormDate(extracted.date, parsed);
      if (!res.ok) throw new Error('AuraSolve could not verify date input.');
      return res;
    }
    if (extracted.kind === 'time') {
      const parsed = parseFormTime(reply);
      if (!parsed) throw new Error(`AuraSolve could not parse time "${reply}".`);
      const res = await fillAndVerifyFormTime(extracted.time, parsed, extracted.root);
      if (!res.ok) throw new Error('AuraSolve could not verify time input.');
      return res;
    }
    if (extracted.kind === 'text') {
      const parsed = helper.parseTextReply(reply, extracted.fields);
      if (!parsed) throw new Error(`AuraSolve could not parse reply "${reply}" for written fields.`);
      const res = await helper.fillAndVerifyTextFields(extracted.fields, parsed.values);
      if (!res.ok) throw new Error('AuraSolve could not verify written answer in input box.');
      return res;
    }
    throw new Error('Unsupported Google Form field.');
  }

  globalThis.__auraGForms = {
    findFormQuestion,
    extractGoogleFormQuestion,
    parseFormDate,
    parseFormTime,
    parseCheckGridReply,
    selectAndVerifyFormRadio,
    selectAndVerifyFormCheckboxes,
    selectAndVerifyFormDropdown,
    selectAndVerifyFormGrid,
    selectAndVerifyFormCheckGrid,
    fillAndVerifyFormDate,
    fillAndVerifyFormTime,
    applyGoogleFormReply,
  };
})();
