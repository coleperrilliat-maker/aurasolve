// VHL Central (vhlcentral.com) question extractor, prompt builder, reply parser,
// and answer applier. Supports:
// - Click-to-place word banks (Quick Check, interactive video pop-ups, matching)
// - Interactive video pop-up questions (with server-side web search context)
// - Multiple choice (radios, ARIA radios, Cierto/Falso & option buttons)
// - Checkboxes
// - Dropdowns & select-based matching
// - Fill-in-the-blank text inputs & contenteditable (preserving Spanish accents)
// Loaded as a classic content script before bootstrap.js.
(() => {
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const foldAccents = value => clean(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const letterOf = index => String.fromCharCode(65 + index);
  const BLANK_OPTION = /^(?:select|choose|selecciona|elige|no option selected|select an option|\[\s*(?:select|choose)\s*\]|--\s*(?:select|choose)\s*--|-+)$/i;
  const CHROME_BUTTON = /^(?:next activity|previous activity|submit|save|save draft|check|check answers?|reset|try again|video|info|assignment list|return to dashboard|return to homepage|tech support chat|textbook|skip to main content|close|cancel|ok|continue|play|pause|mute|unmute|fullscreen|captions?|subtitles?|transcript|audio|help|settings|account|chat)$/i;
  const CONTEXT_ACTIVITY_HINT = /\b(lectura|leer|reading|art[ií]culo|texto|pasaje|passage|adelante|fotonovela|flash cultura|panorama|en pantalla|videoblog|cortometraje|escucha|escuchar|listen|listening|audio|di[aá]logo|cultura|comprensi[oó]n|historia|episodio)\b/i;
  const GRAMMAR_DRILL_HINT = /\b(grammar tutorial|present tense|preterite|imperfect|future tense|conditional|subjunctive|ser and estar|tener and venir|saber and conocer|por and para|pronouns?|adjectives?|articles?|conjugat|forms? of the verbs?|correct form of the verb)\b/i;

  function isVisible(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function usableInput(el) {
    if (!isVisible(el) || el.disabled || el.readOnly) return false;
    const type = String(el.type || '').toLowerCase();
    return !['hidden', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes(type);
  }

  function choiceControlTarget(input) {
    if (!input) return null;
    const labelFor = input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
    if (labelFor && isVisible(labelFor)) return labelFor;
    const closestLabel = input.closest?.('label');
    if (closestLabel && isVisible(closestLabel)) return closestLabel;
    return input;
  }

  function isChoiceControlUsable(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected || el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (el.closest?.('nav, header, footer, [aria-label="Account navigation"]')) return false;
    if (isVisible(el)) return true;
    const target = choiceControlTarget(el);
    return Boolean(target && target !== el && isVisible(target));
  }

  function accessibleName(el) {
    if (!el) return '';
    const aria = clean(el.getAttribute('aria-label') || '');
    if (aria) return aria;
    const ids = String(el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    if (ids.length) {
      const labelled = ids.map(id => document.getElementById(id)?.textContent).filter(Boolean).join(' ');
      if (clean(labelled)) return clean(labelled);
    }
    const title = clean(el.getAttribute('title') || '');
    if (title) return title;
    return clean(el.textContent || '');
  }

  function isBlankButton(el) {
    if (!isVisible(el)) return false;
    const tag = el.tagName;
    const role = String(el.getAttribute('role') || '').toLowerCase();
    const name = accessibleName(el);
    const cls = String(el.className || '');
    const testId = String(el.getAttribute('data-testid') || '');
    if (/^blank\b|\bblank\s*\d*$/i.test(name)) return true;
    if (el.hasAttribute('data-blank') || el.hasAttribute('data-dropzone') || el.hasAttribute('data-droppable')) return true;
    if (/\bblank\b|\bdropzone\b|\bdroppable\b/i.test(testId)) return true;
    if (/\b(dropzone|drop-target|drop_target|droppable|ui-droppable|blank-box|word-blank|cloze-blank|fill-blank)\b/i.test(cls)) {
      return true;
    }
    // Empty inline button with a dashed/dotted border (common VHL drag-and-drop blank box).
    if (tag === 'BUTTON' || role === 'button') {
      const visibleText = clean(el.innerText || '');
      if (!visibleText || /^_+$|^blank\s*\d*$/i.test(visibleText)) {
        const style = getComputedStyle(el);
        const borderStyle = `${style.borderStyle || ''} ${style.borderTopStyle || ''} ${style.borderBottomStyle || ''}`;
        if (/dashed|dotted/i.test(borderStyle)) return true;
      }
    }
    return false;
  }

  function findBlanks(root) {
    if (!root?.querySelectorAll) return [];
    const candidates = [
      ...root.querySelectorAll('button, [role="button"], [aria-label*="blank" i], [title*="blank" i], [data-blank], [data-dropzone], [data-droppable], [data-testid*="blank" i], .dropzone, .drop-target, .droppable, .ui-droppable, .blank-box, .blank'),
    ].filter(isBlankButton);
    // Deduplicate nested elements: keep the innermost blank button/target.
    return candidates.filter(el => !candidates.some(other => other !== el && el.contains(other)));
  }

  function isWordBankTile(el, blanks) {
    if (!isVisible(el)) return false;
    if (blanks.some(b => b === el || b.contains(el) || el.contains(b))) return false;
    const text = clean(el.innerText || el.textContent || '');
    if (!text || text.length > 140) return false;
    if (CHROME_BUTTON.test(text)) return false;
    if (/^(?:question\s+\d+\s+of\s+\d+|quick\s+check|due\b|viewed\s+on\b|drag\s+and\s+drop\b)/i.test(text)) return false;
    if (el.closest('nav, header, footer, [aria-label="Account navigation"]')) return false;
    return true;
  }

  function isInteractiveCursor(cursor) {
    return /^(?:pointer|grab|-webkit-grab|grabbing|-webkit-grabbing|move|all-scroll)$/i.test(String(cursor || '').trim());
  }

  function findWordBankTiles(root, blanks) {
    if (!root?.querySelectorAll || !blanks.length) return [];
    const found = [];
    const seen = new Set();
    const add = el => {
      if (!el || seen.has(el) || !isWordBankTile(el, blanks)) return;
      seen.add(el);
      found.push(el);
    };

    // 1. Explicit draggable / role=button / button / tabindex tiles.
    const explicit = [
      ...root.querySelectorAll('[draggable="true"], .draggable, .ui-draggable, [data-draggable], [data-word], [data-option], [role="button"], [role="option"], button, [tabindex="0"]'),
    ].filter(el => isWordBankTile(el, blanks) && !el.querySelector('input, select, textarea'));
    if (explicit.length >= 2) {
      for (const el of explicit) add(el);
    }

    // 2. VHL Quick Check / Verifica word bank tiles are often plain <div>s with
    //    cursor:pointer / cursor:grab / cursor:move or React onClick handlers.
    if (found.length < 2) {
      const divs = [...root.querySelectorAll('div, li, span, a')].filter(el => {
        if (!isWordBankTile(el, blanks)) return false;
        if (el.querySelector('button, input, select, textarea, ul, ol, table')) return false;
        const style = getComputedStyle(el);
        const cls = String(el.className || '');
        const clickable = isInteractiveCursor(style.cursor) ||
          el.getAttribute('draggable') === 'true' ||
          el.tabIndex >= 0 ||
          typeof el.onclick === 'function' ||
          /\b(draggable|word-bank|wordbank|tile|chip|option|choice|token)\b/i.test(cls);
        if (!clickable) return false;
        // Prefer leaf-ish tile cards (at most 4 nested elements).
        const children = [...el.querySelectorAll('*')];
        if (children.length > 4) return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 24 && rect.width <= 460 && rect.height >= 20 && rect.height <= 120;
      });
      // Keep outermost clickable tile wrapper (not inner text span).
      const topTiles = divs.filter(el => !divs.some(other => other !== el && other.contains(el)));
      if (topTiles.length >= 2) {
        for (const el of topTiles) add(el);
      }
    }

    // 3. Fallback: look for a sibling group of 2+ short text chips in the same container
    //    (handles VHL containers with empty spacer divs between word bank tiles).
    if (found.length < 2) {
      const groups = [...root.querySelectorAll('div, ul, ol')].filter(g => {
        if (!isVisible(g) || blanks.some(b => g.contains(b))) return false;
        const kids = [...g.children].filter(k => isWordBankTile(k, blanks) && !k.querySelector('input, select, textarea'));
        return kids.length >= 2 && kids.length <= 24 && kids.every(k => clean(k.innerText || k.textContent).length <= 60);
      });
      if (groups.length) {
        // Prefer the tightest group (fewest total descendants per tile) that isn't a full page wrapper.
        const best = groups.sort((a, b) => {
          const aKids = [...a.children].filter(k => isWordBankTile(k, blanks)).length;
          const bKids = [...b.children].filter(k => isWordBankTile(k, blanks)).length;
          return bKids - aKids;
        })[0];
        for (const kid of [...best.children]) add(kid);
      }
    }

    // Deduplicate nested elements: keep the outermost tile if nested.
    return found.filter(el => !found.some(other => other !== el && other.contains(el)));
  }

  function detectBookName() {
    const readerLink = document.querySelector('a[href*="reader.vhlcentral.com"]');
    const href = String(readerLink?.getAttribute('href') || '');
    const m = href.match(/reader\.vhlcentral\.com\/([a-z0-9_-]+)/i);
    if (!m) return '';
    return m[1].replace(/v(\d+)$/i, ' $1').replace(/[-_]+/g, ' ').trim();
  }

  const CHROME_LINE = /^(?:return to dashboard|return to homepage|assignment list|info|grammar tutorial|textbook|tech support chat|skip to main content|chat|questions|next activity|previous activity|submit|save|save draft|reset|\d+\s+attempts?\s+left|due\b.*|viewed on\b.*|\d+\s*-\s*\d+)$/i;

  function findComboMenus(scope) {
    if (!scope?.querySelectorAll) return [];
    return [...scope.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"]')].filter(el => {
      if (!isVisible(el) || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
      if (el.closest('nav, header, footer, [aria-label="Account navigation"]')) return false;
      return true;
    });
  }

  function findListboxForCombo(combo) {
    const id = combo?.getAttribute?.('aria-controls') || combo?.getAttribute?.('aria-owns') || '';
    if (id) {
      const linked = document.getElementById(id);
      if (linked && isVisible(linked)) return linked;
    }
    const visibleBoxes = [...document.querySelectorAll('[role="listbox"]')].filter(isVisible);
    return visibleBoxes[visibleBoxes.length - 1] || null;
  }

  function readListboxOptions(listbox) {
    if (!listbox) return [];
    const optEls = [...listbox.querySelectorAll('[role="option"]')].filter(isVisible);
    const items = [];
    for (const el of optEls) {
      const label = clean(el.innerText || el.textContent || el.getAttribute('aria-label') || '');
      if (!label || BLANK_OPTION.test(label)) continue;
      items.push({el, label});
    }
    return items;
  }

  async function peekComboOptions(combo) {
    if (Array.isArray(combo?.__auraOptions) && combo.__auraOptions.length) {
      return combo.__auraOptions;
    }
    // Check if linked listbox is already present in DOM (even if hidden).
    const linkedId = combo?.getAttribute?.('aria-controls') || combo?.getAttribute?.('aria-owns') || '';
    if (linkedId) {
      const linked = document.getElementById(linkedId);
      if (linked) {
        const labels = [...linked.querySelectorAll('[role="option"]')]
          .map(el => clean(el.textContent || el.getAttribute('aria-label') || ''))
          .filter(t => t && !BLANK_OPTION.test(t));
        if (labels.length) {
          combo.__auraOptions = labels;
          return labels;
        }
      }
    }
    // Open briefly to read lazy-rendered React listbox options, then close.
    clickElement(combo);
    await sleep(25);
    const box = findListboxForCombo(combo);
    const opts = readListboxOptions(box).map(o => o.label);
    if (box) {
      try { combo.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', bubbles: true})); } catch {}
      await sleep(10);
      if (isVisible(box)) clickElement(combo);
    }
    if (opts.length) combo.__auraOptions = opts;
    return opts;
  }

  function firstInteractiveControl(scope) {
    if (!scope?.querySelectorAll) return null;
    const blanks = findBlanks(scope);
    const combos = findComboMenus(scope);
    const controls = [
      ...blanks,
      ...combos,
      ...[...scope.querySelectorAll('input, textarea, select, [contenteditable="true"], [role="radio"], [role="checkbox"]')].filter(el => {
        if (el.closest('nav, header, footer, [aria-label="Account navigation"]')) return false;
        const type = String(el.type || '').toLowerCase();
        const role = String(el.getAttribute('role') || '').toLowerCase();
        if (type === 'radio' || type === 'checkbox' || role === 'radio' || role === 'checkbox') {
          return isChoiceControlUsable(el);
        }
        if (!isVisible(el)) return false;
        if (el.tagName === 'SELECT') return [...el.options].some(o => !BLANK_OPTION.test(clean(o.text || o.value)));
        if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return usableInput(el);
        return true;
      }),
    ];
    if (!controls.length) return null;
    controls.sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
    return controls[0];
  }

  function extractSharedDirectionsAndBank(root) {
    // Capture visible directions, shared word bank / answer box, and any Modelo/passage
    // that appear in the activity area ABOVE the first interactive control.
    const h1 = document.querySelector('h1, .activity-title, [data-testid*="activity-title"]');
    const activityRoot =
      h1?.closest?.('.activity-content, .activity, main, [role="main"]') ||
      document.querySelector('.activity-content, .activity, main, [role="main"]') ||
      document.body;
    if (!activityRoot) return '';

    const stopControl = firstInteractiveControl(activityRoot);
    // If stopControl is inside a small single-item row (e.g. "1. ayudo [input]"), stop at that row
    // so we don't include Question 1's prompt inside the shared header.
    let stopNode = stopControl;
    if (stopControl) {
      const row = stopControl.closest?.('li, tr, .question-item, .question, .activity-item, [data-question-id], [data-item-id]');
      if (row && activityRoot.contains(row) && row !== activityRoot && clean(row.innerText || '').length < 240) {
        stopNode = row;
      }
    }

    const lines = [];
    const seen = new Set();
    const pushLine = text => {
      const t = clean(text);
      if (!t || t.length > 1500) return;
      if (CHROME_LINE.test(t) || CHROME_BUTTON.test(t)) return;
      if (seen.has(t)) return;
      seen.add(t);
      lines.push(t);
    };

    // Walk DOM inside activityRoot in document order, stopping as soon as we reach stopNode.
    let stopped = false;
    const walk = node => {
      if (stopped || !node) return;
      if (node.nodeType === 1) {
        if (stopNode && node === stopNode) { stopped = true; return; }
        const tag = node.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'NAV' || tag === 'HEADER' || tag === 'FOOTER') return;
        if (node.closest?.('nav, header, footer, [aria-label="Account navigation"]')) return;
        if (isElementHiddenForText(node)) return;
        if (h1 && (node === h1 || h1.contains(node))) return;

        // If this node contains stopNode, descend into its children so siblings BEFORE stopNode are captured!
        if (stopNode && node.contains(stopNode)) {
          for (const child of node.childNodes) {
            if (stopped) break;
            walk(child);
          }
          return;
        }

        // If this node is a table/list/word-bank grid of short phrases, join its cells cleanly with " | ".
        if (tag === 'TABLE' || tag === 'UL' || tag === 'OL') {
          const cells = [...node.querySelectorAll('td, th, li')]
            .filter(el => !isElementHiddenForText(el))
            .map(el => clean(el.innerText || el.textContent || ''))
            .filter(t => t && !CHROME_LINE.test(t) && !CHROME_BUTTON.test(t));
          if (cells.length >= 2) {
            pushLine(cells.join(' | '));
            return;
          }
        }

        // Leaf block/text element
        const hasBlockChild = [...node.children].some(c =>
          ['DIV', 'P', 'UL', 'OL', 'TABLE', 'SECTION', 'ARTICLE', 'H1', 'H2', 'H3', 'H4', 'LI', 'TR'].includes(c.tagName)
        );
        if (!hasBlockChild) {
          pushLine(node.innerText || node.textContent || '');
          return;
        }
        for (const child of node.childNodes) {
          if (stopped) break;
          walk(child);
        }
      } else if (node.nodeType === 3) {
        pushLine(node.textContent || '');
      }
    };
    walk(activityRoot);

    // Also check explicit word-bank / directions containers if anything was missed.
    for (const sel of ['.word-bank', '.wordbank', '.c-word-bank', '.word-list', '.wordlist', '.answer-bank', '.directions', '.instructions', '.activity-directions', '.modelo', '.model']) {
      for (const el of activityRoot.querySelectorAll(sel)) {
        if (isElementHiddenForText(el) || (stopNode && stopNode.contains(el))) continue;
        pushLine(el.innerText || el.textContent || '');
      }
    }

    return lines.join('\n').slice(0, 2200);
  }

  function pageContext(root) {
    const h1 = clean(document.querySelector('h1, .activity-title, [data-testid*="activity-title"]')?.innerText || '');
    const h2 = clean(root?.closest?.('section, main, [role="dialog"], .activity, .quick-check')?.querySelector('h2, h3')?.innerText || '');
    const docTitle = clean(document.title || '').replace(/^VHL Central\s*\|\s*Activities\s*-\s*/i, '');
    const activityTitle = h1 || docTitle;
    const book = detectBookName();
    const sharedContext = extractSharedDirectionsAndBank(root);
    const hasOnPageWordBank =
      /\b(using the list|from the list|word bank|banco de palabras|de la lista|fill in the blanks with translations)\b/i.test(sharedContext) ||
      (sharedContext.split(' | ').length >= 4);
    const hasMediaEl = Boolean(
      document.querySelector('video, audio, iframe[src*="vimeo" i], iframe[src*="brightcove" i], iframe[src*="kaltura" i], iframe[src*="jwplayer" i], .video-js, .vjs-tech')
    );
    const fullHeader = `${activityTitle} ${h2} ${sharedContext} ${clean(root?.innerText || '').slice(0, 300)}`;
    const isGrammarDrill = GRAMMAR_DRILL_HINT.test(fullHeader) && !CONTEXT_ACTIVITY_HINT.test(fullHeader);
    // If an on-page word bank / translation list already supplies the exact answers,
    // don't pollute the prompt with unrelated web search snippets.
    const isVideoContext = !isGrammarDrill && !hasOnPageWordBank && (CONTEXT_ACTIVITY_HINT.test(fullHeader) || hasMediaEl);
    return {activityTitle, subHeading: h2, book, sharedContext, hasOnPageWordBank, isVideoContext};
  }

  function isElementHiddenForText(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return true;
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return true;
    if (style.display === 'contents') return false;
    const rect = el.getBoundingClientRect();
    return rect.width === 0 && rect.height === 0;
  }

  function extractPromptText(root, excludeEls = []) {
    const excluded = new Set(excludeEls);
    const parts = [];
    const walk = node => {
      if (!node) return;
      if (node.nodeType === 3) { parts.push(node.textContent || ''); return; }
      if (node.nodeType !== 1) return;
      if (excluded.has(node)) return;
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'SELECT') return;
      if (isElementHiddenForText(node)) return;
      if (isBlankButton(node)) { parts.push(' [BLANK] '); return; }
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (usableInput(node) && !['radio', 'checkbox'].includes(String(node.type || '').toLowerCase())) {
          parts.push(' [BLANK] ');
        }
        return;
      }
      if (tag === 'BR') { parts.push('\n'); return; }
      const block = ['P', 'DIV', 'LI', 'TR', 'H1', 'H2', 'H3', 'H4', 'SECTION'].includes(tag);
      if (block) parts.push('\n');
      for (const child of node.childNodes) walk(child);
      if (block) parts.push('\n');
    };
    walk(root);
    return parts.join('').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, 4000);
  }

  function choiceLabel(input) {
    const ids = String(input.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
    const labelled = ids.map(id => document.getElementById(id)?.innerText).filter(Boolean).join(' ');
    if (clean(labelled)) return clean(labelled);
    const labelFor = input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
    if (clean(labelFor?.innerText)) return clean(labelFor.innerText);
    const direct = clean(input.closest('label')?.innerText || input.getAttribute('aria-label') || input.innerText || '');
    if (direct) return direct;
    const sibling = clean(input.nextElementSibling?.innerText || '');
    if (sibling) return sibling;
    const row = clean(input.closest?.('li, [role="listitem"], .option, .choice, .radio')?.innerText || '');
    if (row) return row;
    return clean(input.parentElement?.innerText || '');
  }

  function hasInteractiveControls(el) {
    if (!el?.querySelectorAll) return false;
    if (findBlanks(el).length > 0) return true;
    if (findComboMenus(el).length > 0) return true;
    const choiceControls = [...el.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]')].filter(isChoiceControlUsable);
    if (choiceControls.length >= 2) return true;
    if ([...el.querySelectorAll('select')].some(s => isVisible(s) && [...s.options].some(o => !BLANK_OPTION.test(clean(o.text || o.value))))) return true;
    if ([...el.querySelectorAll('input, textarea, [contenteditable="true"]')].some(el2 => {
      if (el2.isContentEditable) return isVisible(el2);
      const t = String(el2.type || '').toLowerCase();
      return !['radio', 'checkbox'].includes(t) && usableInput(el2);
    })) return true;
    return false;
  }

  const readingCache = new Map();

  async function fetchReadingContext() {
    try {
      const links = [...document.querySelectorAll('a[href*="/popup"], a[href*="reading" i], a[href*="lectura" i]')];
      const readingLink = links.find(a => {
        const text = clean(`${a.innerText || ''} ${a.getAttribute('aria-label') || ''}`);
        return /\b(reading|lectura|fotonovela|pasaje|passage|art[ií]culo|texto)\b/i.test(text);
      });
      if (!readingLink?.href) return '';
      const url = readingLink.href;
      if (readingCache.has(url)) return readingCache.get(url);
      if (new URL(url, location.href).origin !== location.origin) return '';

      const res = await fetch(url, {credentials: 'include', signal: AbortSignal.timeout(800)});
      if (!res.ok) { readingCache.set(url, ''); return ''; }
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, 'text/html');
      doc.querySelectorAll('script, style, noscript, nav, header, footer, button, .sr-only').forEach(el => el.remove());
      const main = doc.querySelector('main, [role="main"], .activity-content, .reading, .lectura, article, body') || doc.body;
      const text = clean(main?.innerText || main?.textContent || '').slice(0, 5000);
      readingCache.set(url, text);
      return text;
    } catch {
      return '';
    }
  }

  function findVhlQuestionContainer(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el) return null;

    // 1. Prefer known VHL question / modal / item wrappers if they contain controls.
    const explicit = el.closest?.('[aria-label^="question " i], [role="dialog"], .modal, .quick-check, .question-container, .question, .activity-item, .c-activity-question, [data-question-id], [data-item-id]');
    if (explicit && hasInteractiveControls(explicit)) {
      // If inside a list or table of multiple questions, narrow down to the specific question item containing `el`.
      const item = el.closest?.('[aria-label^="question " i], li, tr, .question-item, .question, .item, [data-question-id], [data-item-id]');
      if (item && explicit.contains(item) && hasInteractiveControls(item)) return item;
      return explicit;
    }

    // 2. Walk up from the highlighted element to the smallest ancestor that has interactive controls
    //    AND (if it has blanks) also contains the word bank tiles!
    let cur = el;
    let firstWithControls = null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (hasInteractiveControls(cur)) {
        if (!firstWithControls) firstWithControls = cur;
        const blanks = findBlanks(cur);
        if (!blanks.length || findWordBankTiles(cur, blanks).length >= 2) {
          return cur;
        }
      }
      cur = cur.parentElement;
    }
    if (firstWithControls) return firstWithControls;

    // 3. If user highlighted the heading/directions right above an active question (e.g. "Quick Check"
    //    or activity title), check the main question region on the page.
    const main = el.closest('main, [role="main"], .activity-content, #content') || document.body;
    if (main && hasInteractiveControls(main)) {
      const blanks = findBlanks(main);
      if (blanks.length) {
        let holder = blanks[0].parentElement;
        while (holder && holder !== main) {
          if (findWordBankTiles(holder, blanks).length >= 2) return holder;
          holder = holder.parentElement;
        }
      }
      return main;
    }
    return null;
  }

  function buildContextHeader(ctx, {includeSharedContext = true} = {}) {
    const bits = [];
    if (ctx.book) bits.push(`Textbook: ${ctx.book}`);
    if (ctx.activityTitle) bits.push(`Activity: ${ctx.activityTitle}`);
    if (ctx.subHeading && ctx.subHeading !== ctx.activityTitle) bits.push(`Section: ${ctx.subHeading}`);
    if (includeSharedContext && ctx.sharedContext) {
      bits.push(`Directions & Word Bank / Answer List (if a list or word bank is shown here, choose the EXACT matching answer from it):\n${ctx.sharedContext}`);
    }
    if (ctx.isVideoContext) {
      bits.push('Note: This is a VHL Central Lectura/reading/video activity. You MUST use the online web search answer references and/or the Reading Passage provided below to find the exact VHL Central answers for every item.');
    }
    return bits.join('\n\n');
  }

  function buildSearchQuery(ctx, questionText, options = []) {
    const qSnippet = clean(questionText).replace(/\[BLANK\]/g, ' ').replace(/\s+/g, ' ').slice(0, 90);
    const optSnippet = options.slice(0, 3).join(' ').slice(0, 80);
    return clean(`VHL Central ${ctx.book} ${ctx.activityTitle} ${qSnippet} ${optSnippet}`).slice(0, 220);
  }

  function extractVhlQuestion(root, options = {}) {
    if (!root) return null;
    const ctx = options.ctx || pageContext(root);
    const header = buildContextHeader(ctx, {includeSharedContext: options.includeSharedContext !== false});

    // 1. Word bank / click-to-place blanks (Quick Check, interactive video popups, click-matching).
    const blanks = findBlanks(root);
    if (blanks.length) {
      let bankRoot = root;
      let tiles = findWordBankTiles(bankRoot, blanks);
      // If blanks are in a row and the shared word bank is in a parent container, climb up once or twice.
      let climb = root.parentElement;
      while (tiles.length < 2 && climb && climb !== document.body) {
        const candidate = findWordBankTiles(climb, blanks);
        if (candidate.length >= 2) { bankRoot = climb; tiles = candidate; break; }
        climb = climb.parentElement;
      }
      if (tiles.length >= 2) {
        const labels = tiles.map(t => clean(t.innerText || t.textContent || ''));
        const promptText = extractPromptText(root, tiles);
        const lines = labels.map(label => `- ${label}`);
        const instruction = blanks.length === 1
          ? 'Reply with ONLY the exact word/phrase from the word bank that completes [BLANK] in the Spanish sentence (check subject-verb agreement, person, number, and gender carefully). No explanation, no letter prefix, no quotes.'
          : `Reply with ONLY the exact word/phrase from the word bank for each [BLANK], one per line in order (${blanks.length} lines total). Check subject-verb agreement, person, number, and gender carefully. No numbering, no letter prefixes, no explanation.`;
        const prompt = `${instruction}\n\n${header ? `${header}\n\n` : ''}Question:\n${promptText}\n\nWord bank:\n${lines.join('\n')}`;
        return {
          kind: 'wordbank',
          fingerprint: `vhl:wb:${promptText}\n${labels.join('|')}`,
          prompt,
          blanks,
          tiles,
          labels,
          webSearch: ctx.isVideoContext,
          searchQuery: buildSearchQuery(ctx, promptText, labels),
          effort: 'none',
        };
      }
    }

    // 2. Radio / Checkbox inputs (including custom CSS-hidden inputs with visible labels & ARIA roles).
    const radios = [...root.querySelectorAll('input[type="radio"], [role="radio"]')].filter(isChoiceControlUsable);
    const checks = radios.length ? [] : [...root.querySelectorAll('input[type="checkbox"], [role="checkbox"]')].filter(isChoiceControlUsable);
    const choices = radios.length ? radios : checks;
    if (choices.length >= 2) {
      const kind = radios.length ? 'radio' : 'checkbox';
      const labels = choices.map(choiceLabel);
      const lines = labels.map((label, i) => `${letterOf(i)}) ${label}`);
      const excludeChoices = choices.flatMap(c => {
        const target = choiceControlTarget(c);
        const wrap = c.closest('li, label');
        return [c, target, wrap].filter(Boolean);
      });
      const promptText = extractPromptText(root, excludeChoices);
      const instruction = kind === 'radio'
        ? 'Reply with ONLY the letter of the correct choice (e.g. A). Nothing else.'
        : 'Reply with ONLY the letters of every correct choice, one per line. Nothing else.';
      const prompt = `${instruction}\n\n${header ? `${header}\n\n` : ''}Question:\n${promptText}\n\nChoices:\n${lines.join('\n')}`;
      return {
        kind,
        fingerprint: `vhl:${kind}:${promptText}\n${lines.join('\n')}`,
        prompt,
        promptText,
        inputs: choices,
        labels,
        webSearch: ctx.isVideoContext,
        searchQuery: buildSearchQuery(ctx, promptText, labels),
        effort: 'none',
      };
    }

    // 3. Dropdowns / select-based matching.
    const menus = [...root.querySelectorAll('select')].filter(s => isVisible(s) && [...s.options].some(o => !BLANK_OPTION.test(clean(o.text || o.value))));
    if (menus.length) {
      const promptText = extractPromptText(root);
      const parts = menus.map((menu, i) => {
        const row = menu.closest('tr, li, .matching-row, .question-row, .item, div');
        const rowText = clean(row ? extractPromptText(row, [menu]) : '') || `Blank ${i + 1}`;
        const opts = [...menu.options].map(o => clean(o.text || o.value)).filter(t => t && !BLANK_OPTION.test(t));
        return `${i + 1}. ${rowText} -> ${opts.map((o, j) => `${letterOf(j)}) ${o}`).join('  ')}`;
      });
      const instruction = menus.length === 1
        ? 'Reply with ONLY the letter of the correct option (e.g. A). Nothing else.'
        : `Reply with ONLY one letter per line, in order for items 1 to ${menus.length}. Nothing else.`;
      const prompt = `${instruction}\n\n${header ? `${header}\n\n` : ''}Question:\n${promptText}\n\nDropdowns:\n${parts.join('\n')}`;
      return {
        kind: 'dropdown',
        fingerprint: `vhl:dd:${promptText}\n${parts.join('\n')}`,
        prompt,
        promptText,
        menus,
        webSearch: ctx.isVideoContext,
        searchQuery: buildSearchQuery(ctx, promptText),
        effort: 'none',
      };
    }

    // 3b. Custom ARIA combobox dropdowns (VHL React dropdown / matching / cierto-falso activities).
    const combos = findComboMenus(root);
    if (combos.length) {
      const promptText = extractPromptText(root, combos);
      const optionLists = combos.map(c => (Array.isArray(c.__auraOptions) ? c.__auraOptions : []));
      const parts = combos.map((combo, i) => {
        const opts = optionLists[i];
        const row = combo.closest('[aria-label^="question " i], tr, li, .matching-row, .question-row, .item') || root;
        const rowText = clean(extractPromptText(row, combos)) || `Dropdown ${i + 1}`;
        const optText = opts.length
          ? opts.map((o, j) => `${letterOf(j)}) ${o}`).join('  ')
          : '(select the best matching option)';
        return `${i + 1}. ${rowText} -> ${optText}`;
      });
      const instruction = combos.length === 1
        ? 'Reply with ONLY the exact option text or letter of the correct choice (e.g. A or cierto). Nothing else.'
        : `Reply with ONLY one option text or letter per line, in order for items 1 to ${combos.length}. Nothing else.`;
      const prompt = `${instruction}\n\n${header ? `${header}\n\n` : ''}Question:\n${promptText}\n\nDropdowns:\n${parts.join('\n')}`;
      return {
        kind: 'combobox',
        fingerprint: `vhl:cb:${promptText}\n${parts.join('\n')}`,
        prompt,
        promptText,
        combos,
        optionLists,
        labels: optionLists[0] || [],
        webSearch: ctx.isVideoContext,
        searchQuery: buildSearchQuery(ctx, promptText),
        effort: 'none',
      };
    }

    // 4. Text / fill-in-the-blank answer fields (preserving Spanish accents).
    const fields = [...root.querySelectorAll('input, textarea, [contenteditable="true"]')].filter(el => {
      if (el.isContentEditable) return isVisible(el);
      if (!usableInput(el)) return false;
      const type = String(el.type || '').toLowerCase();
      return !['radio', 'checkbox'].includes(type);
    });
    if (fields.length) {
      const promptText = extractPromptText(root);
      const bankNote = ctx.sharedContext ? ' If a Word Bank / Answer List is provided above, you MUST choose the EXACT matching word/phrase from that list.' : '';
      const instruction = fields.length === 1
        ? `Reply with ONLY the exact Spanish/English text to type into [BLANK] (include proper Spanish accents like á, é, í, ó, ú, ñ, ü when required).${bankNote} No quotes, no explanation.`
        : `Reply with ONLY the exact text to type into each [BLANK], one per line in order (${fields.length} lines total). Include proper Spanish accents (á, é, í, ó, ú, ñ, ü).${bankNote} No numbering, no quotes, no explanation.`;
      const prompt = `${instruction}\n\n${header ? `${header}\n\n` : ''}Question:\n${promptText}\n\nBlanks: ${fields.length}`;
      return {
        kind: 'text',
        fingerprint: `vhl:txt:${promptText}\n${fields.length}`,
        prompt,
        promptText,
        fields,
        webSearch: ctx.isVideoContext,
        searchQuery: buildSearchQuery(ctx, promptText),
        effort: 'none',
      };
    }

    // 5. Clickable choice buttons without radios or blanks (e.g. Cierto / Falso or button MC in video popups).
    const buttons = [...root.querySelectorAll('button, [role="button"]')].filter(el => {
      if (!isVisible(el) || el.disabled) return false;
      const text = clean(el.innerText || el.textContent || '');
      return Boolean(text) && text.length <= 140 && !CHROME_BUTTON.test(text);
    });
    if (buttons.length >= 2 && buttons.length <= 8) {
      const labels = buttons.map(b => clean(b.innerText || b.textContent || ''));
      const lines = labels.map((label, i) => `${letterOf(i)}) ${label}`);
      const promptText = extractPromptText(root, buttons);
      const prompt = `Reply with ONLY the letter of the correct choice (e.g. A). Nothing else.\n\n${header ? `${header}\n\n` : ''}Question:\n${promptText}\n\nChoices:\n${lines.join('\n')}`;
      return {
        kind: 'buttons',
        fingerprint: `vhl:btn:${promptText}\n${lines.join('\n')}`,
        prompt,
        buttons,
        labels,
        webSearch: ctx.isVideoContext,
        searchQuery: buildSearchQuery(ctx, promptText, labels),
        effort: 'none',
      };
    }

    return null;
  }

  function matchLabelIndex(labels, rawAnswer) {
    const raw = clean(rawAnswer).replace(/^["'`]+|["'`]+$/g, '').replace(/^\d+[.)]\s*/, '');
    if (!raw) return -1;
    const lower = raw.toLowerCase();
    const folded = foldAccents(raw);

    // 1. Exact case-insensitive match
    let idx = labels.findIndex(l => clean(l).toLowerCase() === lower);
    if (idx >= 0) return idx;

    // 2. Exact accent-folded match
    idx = labels.findIndex(l => foldAccents(l) === folded);
    if (idx >= 0) return idx;

    // 3. Letter prefix ("B", "B)", "B. tienen")
    const letter = raw.match(/^(?:the\s+)?(?:answer\s*(?:is|:)\s*)?([A-Z])(?:[).:\s]|$)/i);
    if (letter) {
      const li = letter[1].toUpperCase().charCodeAt(0) - 65;
      if (li >= 0 && li < labels.length) return li;
    }

    // 4. Strip leading "A) " / "Answer: " and re-match
    const stripped = raw.replace(/^(?:the\s+)?(?:answer\s*(?:is|:)\s*)/i, '').replace(/^[A-Z][).:\s]\s*/i, '').trim();
    if (stripped) {
      const sf = foldAccents(stripped);
      idx = labels.findIndex(l => foldAccents(l) === sf);
      if (idx >= 0) return idx;
    }

    // 5. Substring match if unique
    const partial = labels.map((l, i) => ({i, f: foldAccents(l)})).filter(x => x.f && (folded.includes(x.f) || x.f.includes(folded)));
    if (partial.length === 1) return partial[0].i;
    return -1;
  }

  function parseReplyLines(reply) {
    return String(reply || '')
      .replace(/\r/g, '')
      .split('\n')
      .map(line => line.replace(/^[\s>*-]+/, '').replace(/^(?:answer|fill)\s*:\s*/i, '').trim())
      .filter(line => line && !/^steps?:/i.test(line));
  }

  function clickElement(el) {
    if (!el) return;
    const rect = el.getBoundingClientRect?.() || {left: 0, top: 0, width: 0, height: 0};
    const clientX = rect.left + rect.width / 2;
    const clientY = rect.top + rect.height / 2;
    const opts = {bubbles: true, cancelable: true, view: window, clientX, clientY, button: 0};
    try { el.dispatchEvent(new PointerEvent('pointerdown', {...opts, isPrimary: true})); } catch {}
    try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch {}
    try { el.focus?.({preventScroll: true}); } catch {}
    try { el.dispatchEvent(new PointerEvent('pointerup', {...opts, isPrimary: true})); } catch {}
    try { el.dispatchEvent(new MouseEvent('mouseup', opts)); } catch {}
    try { el.click(); } catch {}
  }

  function dragDropFallback(source, target) {
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', clean(source.innerText || source.textContent || ''));
      source.dispatchEvent(new DragEvent('dragstart', {bubbles: true, cancelable: true, dataTransfer: dt}));
      target.dispatchEvent(new DragEvent('dragenter', {bubbles: true, cancelable: true, dataTransfer: dt}));
      target.dispatchEvent(new DragEvent('dragover', {bubbles: true, cancelable: true, dataTransfer: dt}));
      target.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true, dataTransfer: dt}));
      source.dispatchEvent(new DragEvent('dragend', {bubbles: true, cancelable: true, dataTransfer: dt}));
    } catch {}
  }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function typeTextField(field, value) {
    const written = clean(value).replace(/^["'`]+|["'`]+$/g, '');
    if (field.isContentEditable) {
      field.focus?.({preventScroll: true});
      field.textContent = written;
      field.dispatchEvent(new Event('input', {bubbles: true}));
      field.dispatchEvent(new Event('change', {bubbles: true}));
      field.blur?.();
      return;
    }
    field.focus?.({preventScroll: true});
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
    if (setter) setter.call(field, written);
    else field.value = written;
    field.dispatchEvent(new Event('input', {bubbles: true}));
    field.dispatchEvent(new Event('change', {bubbles: true}));
    field.dispatchEvent(new KeyboardEvent('keyup', {bubbles: true, key: written.slice(-1) || 'a'}));
    field.blur?.();
  }

  async function applyVhlReply(extracted, reply) {
    const lines = parseReplyLines(reply);
    if (!lines.length) return false;

    if (extracted.kind === 'wordbank') {
      let placed = 0;
      const usedTiles = new Set();
      for (let i = 0; i < extracted.blanks.length; i++) {
        const answer = lines[i] ?? (extracted.blanks.length === 1 ? lines[0] : '');
        if (!answer) continue;
        // Prefer an unused tile first, then any matching tile.
        let tileIdx = -1;
        const availableLabels = extracted.labels.map((l, idx) => usedTiles.has(idx) ? '' : l);
        tileIdx = matchLabelIndex(availableLabels, answer);
        if (tileIdx < 0) tileIdx = matchLabelIndex(extracted.labels, answer);
        if (tileIdx < 0) continue;

        const tile = extracted.tiles[tileIdx];
        const blank = extracted.blanks[i];
        const beforeText = clean(blank.innerText || blank.textContent || '');
        // Click the option tile, then click the target blank box!
        clickElement(tile);
        await sleep(120);
        clickElement(blank);
        await sleep(120);
        const afterText = clean(blank.innerText || blank.textContent || '');
        const wantedFolded = foldAccents(extracted.labels[tileIdx]);
        const placedByClick = afterText !== beforeText || (wantedFolded && foldAccents(afterText).includes(wantedFolded.slice(0, Math.min(4, wantedFolded.length))));
        if (!placedByClick) {
          dragDropFallback(tile, blank);
          await sleep(60);
        }
        usedTiles.add(tileIdx);
        placed++;
      }
      return placed > 0;
    }

    if (extracted.kind === 'radio') {
      const idx = lines.map(line => matchLabelIndex(extracted.labels, line)).find(i => i >= 0);
      if (idx == null || idx < 0) return false;
      const input = extracted.inputs[idx];
      const target = choiceControlTarget(input) || input;
      clickElement(target);
      if (typeof input.checked === 'boolean' && !input.checked && target !== input) {
        clickElement(input);
      }
      if (typeof input.checked === 'boolean' && !input.checked) {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
        if (setter) setter.call(input, true);
        else input.checked = true;
        input.dispatchEvent(new Event('input', {bubbles: true}));
        input.dispatchEvent(new Event('change', {bubbles: true}));
      }
      return true;
    }

    if (extracted.kind === 'checkbox') {
      const pieces = lines.flatMap(l => l.split(/\s*(?:,|;|\||\/|\band\b)\s*/i)).map(clean).filter(Boolean);
      const wanted = new Set(pieces.map(p => matchLabelIndex(extracted.labels, p)).filter(i => i >= 0));
      if (!wanted.size) return false;
      extracted.inputs.forEach((input, idx) => {
        const isChecked = input.checked === true || input.getAttribute('aria-checked') === 'true';
        if (isChecked !== wanted.has(idx)) clickElement(choiceControlTarget(input) || input);
      });
      return true;
    }

    if (extracted.kind === 'dropdown') {
      let ok = 0;
      let answers = lines;
      if (answers.length === 1 && extracted.menus.length > 1) {
        const parts = answers[0].split(/\s*(?:,|;|\||\/)\s*/).filter(Boolean);
        if (parts.length === extracted.menus.length) answers = parts;
      }
      extracted.menus.forEach((menu, i) => {
        const opts = [...menu.options].filter(o => !BLANK_OPTION.test(clean(o.text || o.value)));
        const labels = opts.map(o => clean(o.text || o.value));
        const idx = matchLabelIndex(labels, answers[i] || '');
        if (idx < 0) return;
        opts[idx].selected = true;
        menu.value = opts[idx].value;
        menu.dispatchEvent(new Event('input', {bubbles: true}));
        menu.dispatchEvent(new Event('change', {bubbles: true}));
        ok++;
      });
      return ok > 0;
    }

    if (extracted.kind === 'combobox') {
      let ok = 0;
      let answers = lines;
      if (answers.length === 1 && extracted.combos.length > 1) {
        const parts = answers[0].split(/\s*(?:,|;|\||\/)\s*/).filter(Boolean);
        if (parts.length === extracted.combos.length) answers = parts;
      }
      for (let i = 0; i < extracted.combos.length; i++) {
        const combo = extracted.combos[i];
        const rawAns = answers[i] || '';
        if (!rawAns) continue;
        clickElement(combo);
        await sleep(30);
        const box = findListboxForCombo(combo);
        const opts = readListboxOptions(box);
        if (!opts.length) {
          try { combo.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', bubbles: true})); } catch {}
          continue;
        }
        const labels = opts.map(o => o.label);
        const idx = matchLabelIndex(labels, rawAns);
        if (idx >= 0) {
          clickElement(opts[idx].el);
          await sleep(20);
          ok++;
        } else {
          try { combo.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', code: 'Escape', bubbles: true})); } catch {}
          await sleep(10);
        }
      }
      return ok > 0;
    }

    if (extracted.kind === 'text') {
      let wrote = 0;
      extracted.fields.forEach((field, i) => {
        const line = lines[i];
        if (!line) return;
        typeTextField(field, line.replace(/^(?:the\s+)?answer\s*(?:is|:)\s*/i, ''));
        wrote++;
      });
      return wrote > 0;
    }

    if (extracted.kind === 'buttons') {
      const idx = lines.map(line => matchLabelIndex(extracted.labels, line)).find(i => i >= 0);
      if (idx == null || idx < 0) return false;
      clickElement(extracted.buttons[idx]);
      return true;
    }

    return false;
  }

  function findAllVhlQuestionContainers() {
    const scope =
      document.querySelector('[aria-label="Questions" i], .questions, .activity-questions, .c-activity-questions, .activity-content, main, [role="main"]') ||
      document.body;
    if (!scope || !hasInteractiveControls(scope)) return [];

    // 0. Exact VHL question wrappers (`aria-label="question 1 of 6"`, etc.) keep the prompt
    //    stem ("Párrafo 1") together with its inner radiogroup/fieldset!
    const ariaQuestions = [...scope.querySelectorAll('[aria-label^="question " i]')]
      .filter(el => isVisible(el) && !el.closest('nav, header, footer, [aria-label="Account navigation"]') && hasInteractiveControls(el));
    if (ariaQuestions.length >= 2) {
      return ariaQuestions.filter(el => !ariaQuestions.some(other => other !== el && el.contains(other)));
    }

    // 1. Explicit list/table/question item elements inside the activity area.
    const raw = [
      ...scope.querySelectorAll('li, tr, fieldset, [role="radiogroup"], .question-item, .question, .activity-item, .c-activity-question, [data-question-id], [data-item-id]'),
    ].filter(el => isVisible(el) && !el.closest('nav, header, footer, [aria-label="Account navigation"]') && hasInteractiveControls(el));

    // Keep innermost containers that have controls (so a parent list wrapper isn't duplicated with its items).
    const items = raw.filter(el => !raw.some(other => other !== el && el.contains(other)));
    if (items.length >= 2) return items;

    // 2. Multiple-choice radio groups in plain <div>s: group usable radios by `name`
    //    and find each group's tightest question container (including its prompt text).
    const allRadios = [...scope.querySelectorAll('input[type="radio"]')].filter(isChoiceControlUsable);
    if (allRadios.length >= 4) {
      const byName = new Map();
      for (const r of allRadios) {
        const key = r.name || '';
        if (!key) continue;
        if (!byName.has(key)) byName.set(key, []);
        byName.get(key).push(r);
      }
      if (byName.size >= 2) {
        const mcRows = [];
        for (const groupRadios of byName.values()) {
          if (groupRadios.length < 2) continue;
          const otherRadios = allRadios.filter(r => !groupRadios.includes(r));
          let cur = groupRadios[0].parentElement;
          let best = null;
          while (cur && cur !== scope && cur !== document.body) {
            if (otherRadios.some(r => cur.contains(r))) break;
            if (groupRadios.every(r => cur.contains(r))) best = cur;
            cur = cur.parentElement;
          }
          if (best && !mcRows.includes(best)) mcRows.push(best);
        }
        if (mcRows.length >= 2) {
          mcRows.sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
          return mcRows;
        }
      }
    }

    // 2. Plain <div> numbered question rows (e.g. "1. ayudo [input]", "2. aficionada [input]"):
    //    if scope has 2+ text inputs or dropdowns, group each control into its tightest row container.
    const fields = [...scope.querySelectorAll('input, textarea, select')].filter(el => {
      if (!isVisible(el) || el.closest('nav, header, footer, [aria-label="Account navigation"]')) return false;
      if (el.tagName === 'SELECT') return [...el.options].some(o => !BLANK_OPTION.test(clean(o.text || o.value)));
      const type = String(el.type || '').toLowerCase();
      return !['radio', 'checkbox'].includes(type) && usableInput(el);
    });
    if (fields.length >= 2) {
      const rows = [];
      for (const field of fields) {
        let cur = field.parentElement;
        let best = null;
        while (cur && cur !== scope && cur !== document.body) {
          const others = fields.filter(f => f !== field && cur.contains(f));
          if (others.length > 0) {
            // Multi-blank question row (e.g. "6. Claudia tiene [__] porque debe [__] pronto a casa."):
            // if this container holds 2+ inline blanks from one sentence (not the whole page), keep it!
            if (!best && others.length < fields.length - 1 && clean(cur.innerText || '').length > 0) {
              best = cur;
            }
            break;
          }
          if (clean(cur.innerText || '').length > 0) best = cur;
          cur = cur.parentElement;
        }
        if (best && !rows.includes(best)) rows.push(best);
      }
      // Deduplicate nested rows just in case.
      const deduped = rows.filter(r => !rows.some(other => other !== r && other.contains(r)));
      if (deduped.length >= 2) return deduped;
    }

    if (items.length === 1) return items;

    // Fallback: single whole-activity question container (e.g. paragraph cloze or single Quick Check).
    return [scope];
  }

  function summarizeItemForPage(extracted, index) {
    const num = index + 1;
    // Strip the single-item instruction line so the page prompt stays compact and clean.
    const body = String(extracted.prompt || '').replace(/^[^\n]+\n\n/, '').trim();
    if (extracted.kind === 'wordbank') {
      return `Item ${num} (wordbank, ${extracted.blanks.length} blank${extracted.blanks.length === 1 ? '' : 's'}):\n${body}`;
    }
    if (extracted.kind === 'radio') return `Item ${num} (single-choice radio):\n${body}`;
    if (extracted.kind === 'checkbox') return `Item ${num} (multi-select checkbox):\n${body}`;
    if (extracted.kind === 'dropdown') return `Item ${num} (dropdown, ${extracted.menus.length} menu${extracted.menus.length === 1 ? '' : 's'}):\n${body}`;
    if (extracted.kind === 'combobox') return `Item ${num} (dropdown, ${extracted.combos.length} menu${extracted.combos.length === 1 ? '' : 's'}):\n${body}`;
    if (extracted.kind === 'text') return `Item ${num} (fill-in text, ${extracted.fields.length} blank${extracted.fields.length === 1 ? '' : 's'}):\n${body}`;
    if (extracted.kind === 'buttons') return `Item ${num} (choice buttons):\n${body}`;
    return `Item ${num}:\n${body}`;
  }

  const MAX_PAGE_ITEMS = 15;

  function isItemFilled(extracted) {
    if (!extracted) return false;
    if (extracted.kind === 'text') {
      return extracted.fields.length > 0 && extracted.fields.every(f => {
        const val = f.isContentEditable ? clean(f.textContent || '') : clean(f.value || '');
        return Boolean(val);
      });
    }
    if (extracted.kind === 'dropdown') {
      return extracted.menus.length > 0 && extracted.menus.every(menu => {
        const opt = menu.options?.[menu.selectedIndex];
        const label = clean(opt?.text || opt?.value || '');
        return Boolean(label) && !BLANK_OPTION.test(label);
      });
    }
    if (extracted.kind === 'combobox') {
      return extracted.combos.length > 0 && extracted.combos.every(combo => {
        const label = clean(combo.innerText || combo.textContent || combo.getAttribute('value') || '');
        return Boolean(label) && !BLANK_OPTION.test(label);
      });
    }
    if (extracted.kind === 'radio' || extracted.kind === 'checkbox') {
      return extracted.inputs.some(inp => inp.checked === true || inp.getAttribute('aria-checked') === 'true');
    }
    if (extracted.kind === 'wordbank') {
      return extracted.blanks.length > 0 && extracted.blanks.every(b => {
        const txt = clean(b.innerText || '');
        return Boolean(txt) && !/^blank\s*\d*$/i.test(txt);
      });
    }
    return false;
  }

  function extractVhlPage() {
    const containers = findAllVhlQuestionContainers();
    if (!containers.length) return null;

    const ctx = pageContext(containers[0]);
    const header = buildContextHeader(ctx, {includeSharedContext: true});

    const allItems = [];
    for (const root of containers) {
      const extracted = extractVhlQuestion(root, {ctx, includeSharedContext: false});
      if (extracted) allItems.push(extracted);
    }
    if (!allItems.length) return null;

    // Prefer unfilled items; if everything is already filled, re-solve up to MAX_PAGE_ITEMS.
    const unfilled = allItems.filter(it => !isItemFilled(it));
    const items = (unfilled.length ? unfilled : allItems).slice(0, MAX_PAGE_ITEMS);

    if (items.length === 1) {
      const single = extractVhlQuestion(containers[allItems.indexOf(items[0])], {ctx, includeSharedContext: true}) || items[0];
      return {
        items: [single],
        fingerprint: `vhl:page:${single.fingerprint}`,
        prompt: single.prompt,
        webSearch: single.webSearch || ctx.isVideoContext,
        searchQuery: single.searchQuery,
        effort: 'none',
      };
    }

    const sections = items.map((item, i) => summarizeItemForPage(item, i)).join('\n\n');
    const instruction = [
      `You are solving a VHL Central Spanish activity (${items.length} items) in ONE response.`,
      `Reply with ONLY ${items.length} lines in the exact format \`1: <answer>\`, \`2: <answer>\`, ..., \`${items.length}: <answer>\`.`,
      '- If a Directions / Word Bank / Answer List is shown below, you MUST choose the EXACT matching word/phrase from that list (do not invent other words).',
      '- For single-choice radio / dropdown / choice-button items: give ONLY the letter (e.g. A) or exact choice text.',
      '- For checkbox items: give the letters separated by commas (e.g. A, C).',
      '- For word-bank or fill-in-the-blank items: give the exact Spanish/English word or phrase with proper accents (á, é, í, ó, ú, ñ, ü).',
      '- If a single item has multiple blanks or dropdowns, separate its answers on that same line with ` | ` in order.',
      '- Check Spanish subject-verb agreement, person, number, gender, and context carefully. No explanations, no quotes, no extra text.',
    ].join('\n');

    const prompt = `${instruction}\n\n${header ? `${header}\n\n` : ''}${sections}`;
    const sampleStems = items.slice(0, 4).map(it => clean(it.promptText || '')).filter(t => t.length >= 12);
    const sampleChoices = items.slice(0, 3).flatMap(it => (it.labels || []).slice(0, 1)).filter(t => t.length >= 10);
    const dirSnippet = clean(ctx.sharedContext || '').split('\n')[0]?.slice(0, 80) || '';
    const pageSearchQuery = sampleStems.length >= 2
      ? clean(sampleStems.slice(0, 3).join(' ')).slice(0, 220)
      : clean(`${ctx.activityTitle} ${dirSnippet} ${sampleChoices.join(' ')}`).slice(0, 220) || items[0]?.searchQuery || buildSearchQuery(ctx, sections.slice(0, 120));
    return {
      items,
      fingerprint: `vhl:page:${items.map(it => it.fingerprint).join('||')}`,
      prompt,
      webSearch: ctx.isVideoContext || items.some(it => it.webSearch),
      searchQuery: pageSearchQuery,
      effort: 'none',
    };
  }

  function parsePageReply(reply, count) {
    const rawLines = String(reply || '')
      .replace(/\r/g, '')
      .split('\n')
      .map(l => l.replace(/^[\s>*-]+/, '').trim())
      .filter(Boolean);
    const byIndex = new Array(count).fill('');

    // 1. Prefer explicit numbered lines: "1: answer", "2) answer", "3. answer"
    let matchedNumbered = 0;
    for (const line of rawLines) {
      const m = line.match(/^(?:item\s*)?(\d{1,3})\s*[:.)\-]\s*(.+)$/i);
      if (!m) continue;
      const idx = Number(m[1]) - 1;
      if (idx >= 0 && idx < count && !byIndex[idx]) {
        byIndex[idx] = m[2].trim();
        matchedNumbered++;
      }
    }
    if (matchedNumbered > 0) return byIndex;

    // 2. Fallback: positional lines in order
    for (let i = 0; i < Math.min(count, rawLines.length); i++) {
      byIndex[i] = rawLines[i];
    }
    return byIndex;
  }

  async function applyVhlPageReply(extractedPage, reply) {
    if (!extractedPage?.items?.length) return false;
    if (extractedPage.items.length === 1) {
      return applyVhlReply(extractedPage.items[0], reply);
    }
    const perItem = parsePageReply(reply, extractedPage.items.length);
    let appliedCount = 0;
    for (let i = 0; i < extractedPage.items.length; i++) {
      const item = extractedPage.items[i];
      const rawAns = perItem[i];
      if (!rawAns) continue;
      // Multi-blank / multi-dropdown items use ` | ` on their line -> expand to one answer per line.
      const multiCount =
        item.kind === 'wordbank' ? item.blanks.length
          : item.kind === 'dropdown' ? item.menus.length
            : item.kind === 'combobox' ? item.combos.length
              : item.kind === 'text' ? item.fields.length
                : 1;
      let itemReply = rawAns;
      if (multiCount > 1) {
        if (rawAns.includes('|')) {
          itemReply = rawAns.split(/\s*\|\s*/).map(clean).filter(Boolean).join('\n');
        } else {
          const alt = rawAns.split(/\s*(?:,|;|\/)\s*/).map(clean).filter(Boolean);
          if (alt.length === multiCount) itemReply = alt.join('\n');
        }
      }
      const ok = await applyVhlReply(item, itemReply);
      if (ok) {
        appliedCount++;
        await sleep(15);
      }
    }
    return appliedCount > 0;
  }

  async function prepareVhlComboboxes(scope) {
    const roots = Array.isArray(scope) ? scope : [scope || document.body];
    const combos = roots.flatMap(r => findComboMenus(r));
    const unique = [...new Set(combos)].slice(0, MAX_PAGE_ITEMS * 2);
    let sharedOptions = null;
    for (let i = 0; i < unique.length; i++) {
      const combo = unique[i];
      if (Array.isArray(combo.__auraOptions) && combo.__auraOptions.length) continue;
      if (sharedOptions) {
        combo.__auraOptions = sharedOptions;
        continue;
      }
      const opts = await peekComboOptions(combo);
      // If the first 2 dropdowns share identical options (e.g. cierto/falso or a shared
      // matching word bank), reuse them for the rest instead of opening every dropdown!
      if (i === 1 && opts.length && unique[0]?.__auraOptions?.length && opts.join('|') === unique[0].__auraOptions.join('|')) {
        sharedOptions = opts;
      }
    }
  }

  globalThis.__auraVhl = {
    findVhlQuestionContainer,
    findAllVhlQuestionContainers,
    prepareVhlComboboxes,
    extractVhlQuestion,
    extractVhlPage,
    applyVhlReply,
    applyVhlPageReply,
    fetchReadingContext,
    matchLabelIndex,
    parseReplyLines,
    parsePageReply,
  };
})();
