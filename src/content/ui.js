import {sendExtension} from '../shared/messaging.js';
import {questionRoot,snapshot,visible} from './detection.js';
import {BUILD_VERSION} from '../shared/version.js';
import {DEFAULT_OVERLAY, OVERLAY_KEY, normalizeOverlay, fetchOverlay, pushOverlay} from '../shared/overlay.js';
import {bindHighlight, isShortcutKey} from '../shared/shortcut.js';

export function promptBox(root) {
  const named=root.querySelector('#top, [id$="_top"], [data-testid="question-text"], .question-text');
  if(named && visible(named))return named;
  // Split Pearson layouts may give their prompt panel a generated ID. Find
  // the smallest visible prose block, excluding the diagram and answer inputs.
  const blocks=[...root.querySelectorAll('p,div')].filter(el=>visible(el) &&
    !el.closest('#aurasolve-root') && !el.querySelector('input,select,textarea,svg,canvas,img,iframe') &&
    (el.textContent || '').trim().length>=35);
  const leaves=blocks.filter(el=>!blocks.some(child=>child!==el && el.contains(child)));
  return leaves[0] || root;
}

function placeHost(host, settings, root) {
  const fixed = settings.zone.startsWith('fixed-') || settings.zone === 'custom';
  host.style.cssText = fixed
    ? 'display:block;position:fixed;z-index:2147483646;margin:0;padding:4px;background:transparent;box-sizing:border-box;max-width:min(320px,calc(100vw - 24px))'
    : `display:block;float:${settings.zone === 'prompt-left' ? 'left' : 'right'};position:relative;z-index:2147483646;margin:6px 10px 8px 12px;padding:4px;background:transparent;box-sizing:border-box;max-width:calc(100% - 32px)`;
  if (settings.zone === 'fixed-tr') { host.style.top = '16px'; host.style.right = '16px'; host.style.left = 'auto'; host.style.bottom = 'auto'; }
  else if (settings.zone === 'fixed-tl') { host.style.top = '16px'; host.style.left = '16px'; host.style.right = 'auto'; host.style.bottom = 'auto'; }
  else if (settings.zone === 'fixed-br') { host.style.bottom = '16px'; host.style.right = '16px'; host.style.left = 'auto'; host.style.top = 'auto'; }
  else if (settings.zone === 'fixed-bl') { host.style.bottom = '16px'; host.style.left = '16px'; host.style.right = 'auto'; host.style.top = 'auto'; }
  else if (settings.zone === 'custom') {
    host.style.left = settings.x + '%';
    host.style.top = settings.y + '%';
    host.style.right = 'auto';
    host.style.bottom = 'auto';
  }
  if (fixed) {
    (document.body || document.documentElement).append(host);
    return;
  }
  if (root && root !== document.body && root !== document.documentElement) {
    promptBox(root).prepend(host);
  } else if (window === window.top) (document.querySelector('main,[role="main"]') || document.body)?.prepend(host);
}

function shownOnPage(host) {
  const rect = host.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return false;
  for (let el = host.parentElement; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    if (/hidden|clip/.test(style.overflow + style.overflowX + style.overflowY)) {
      const box = el.getBoundingClientRect();
      if (rect.right > box.right + 1 || rect.bottom > box.bottom + 1 || rect.left < box.left - 1 || rect.top < box.top - 1) return false;
    }
  }
  return true;
}

const SHOT_ICON = `<svg class="shot-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V6.5A2.5 2.5 0 0 1 6.5 4H9M15 4h2.5A2.5 2.5 0 0 1 20 6.5V9M20 15v2.5a2.5 2.5 0 0 1-2.5 2.5H15M9 20H6.5A2.5 2.5 0 0 1 4 17.5V15"/><circle cx="12" cy="12.5" r="3"/></svg>`;

export function createUI() {
  const host = document.createElement('div');
  host.id = 'aurasolve-root';
  host.dataset.auraVersion = BUILD_VERSION;
  const shadow = host.attachShadow({mode: 'closed'});
  const icon = chrome.runtime.getURL('icons/icon-128.png');
  const face = (text, settings) => settings.invisible
    ? `<span class="hit" aria-hidden="true"></span>`
    : `<img class="mark" src="${icon}" alt=""><span>${text}</span>`;
  shadow.innerHTML = `<style>
    :host{font:14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
    *{box-sizing:border-box}[hidden]{display:none!important}
    .wrap{position:relative;display:inline-flex;flex-direction:column;align-items:flex-end;gap:4px}
    .row{display:inline-flex;align-items:stretch;gap:8px}
    .fill{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-width:148px;height:42px;padding:0 18px 0 12px;border:0;border-radius:12px;background:#fff;color:var(--aura-color,#0666f5);font:600 15px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 4px 12px rgba(0,0,0,.14);cursor:pointer;outline:none;user-select:none;touch-action:none}
    .fill:hover,.fill:focus,.fill:focus-visible,.fill:disabled{background:#fff;color:var(--aura-color,#0666f5);box-shadow:0 4px 12px rgba(0,0,0,.14);outline:none}
    .fill:disabled,.shot:disabled{cursor:wait}
    .fill.ghost{min-width:72px;width:72px;height:42px;padding:0;background:transparent;box-shadow:none;border:1px dashed transparent;color:transparent}
    .fill.ghost:hover,.fill.ghost:focus,.fill.ghost:focus-visible{background:transparent;box-shadow:none}
    .shot{display:inline-flex;align-items:center;justify-content:center;width:42px;height:42px;padding:0;border:0;border-radius:12px;background:#fff;color:var(--aura-color,#0666f5);box-shadow:0 4px 12px rgba(0,0,0,.14);cursor:pointer;outline:none;flex:none}
    .shot:hover,.shot:focus,.shot:focus-visible,.shot:disabled{background:#fff;color:var(--aura-color,#0666f5);box-shadow:0 4px 12px rgba(0,0,0,.14);outline:none}
    .shot.ghost{background:transparent;box-shadow:none;border:1px dashed transparent;color:transparent}
    .shot.ghost:hover,.shot.ghost:focus,.shot.ghost:focus-visible{background:transparent;box-shadow:none}
    .shot-ic{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
    .shot.ghost .shot-ic{opacity:0}
    .hit{display:block;width:100%;height:100%}
    .mark{width:22px;height:22px;flex:none;display:block;object-fit:contain}
    .spinner{width:16px;height:16px;border:2px solid color-mix(in srgb,var(--aura-color,#0666f5) 20%,transparent);border-top-color:var(--aura-color,#0666f5);border-radius:50%;animation:spin .8s linear infinite;flex:none}
    @keyframes spin{to{transform:rotate(360deg)}}
    .drag{display:none;align-self:stretch;height:10px;border-radius:999px;background:color-mix(in srgb,var(--aura-color,#0666f5) 28%,#fff);cursor:grab;touch-action:none}
    .wrap.movable .drag{display:block}
    .wrap.dragging .drag{cursor:grabbing}
    p{margin:0;color:#475569;font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-weight:500;max-width:280px;text-align:right}
    p.ghost-note{opacity:0;pointer-events:none;height:0;margin:0;overflow:hidden}
  </style>
  <div class="wrap">
    <div class="drag" title="Drag to move" aria-hidden="true"></div>
    <div class="row">
      <button class="fill" type="button" title="AuraSolve ${BUILD_VERSION}" aria-busy="false"></button>
      <button class="shot" type="button" title="Select area to solve" aria-label="Select area to solve">${SHOT_ICON}</button>
    </div>
    <p role="status" aria-live="polite" hidden></p>
  </div>`;
  const wrap = shadow.querySelector('.wrap');
  const button = shadow.querySelector('.fill');
  const shot = shadow.querySelector('.shot');
  const notice = shadow.querySelector('p');
  const drag = shadow.querySelector('.drag');
  let running = false;
  let settings = {...DEFAULT_OVERLAY};
  let veiled = false;

  function paint() {
    wrap.style.setProperty('--aura-color', settings.color);
    button.classList.toggle('ghost', settings.invisible);
    shot.classList.toggle('ghost', settings.invisible);
    button.hidden = !settings.showFill;
    shot.hidden = !settings.showShot;
    notice.classList.toggle('ghost-note', settings.invisible);
    wrap.classList.toggle('movable', settings.zone === 'custom' && !settings.invisible);
    button.title = settings.invisible
      ? `AuraSolve ${BUILD_VERSION} · invisible Fill zone`
      : `AuraSolve ${BUILD_VERSION}`;
    shot.title = settings.invisible
      ? `AuraSolve · invisible select-area zone`
      : 'Select area to solve';
    if (!running) button.innerHTML = face(settings.label, settings);
    if (!running) shot.innerHTML = settings.invisible ? `<span class="hit" aria-hidden="true"></span>` : SHOT_ICON;
    if (settings.invisible) {
      button.setAttribute('aria-label', settings.label);
      shot.setAttribute('aria-label', 'Select area to solve');
    } else {
      button.removeAttribute('aria-label');
    }
  }

  // Moving the host or rewriting its buttons between mousedown and mouseup
  // cancels the click, so only re-place and repaint when something changed.
  let placedKey = null, paintedKey = null, pinned = false;
  function answerable() {
    const root = questionRoot(), current = snapshot();
    const sara = current.fields.some(field => field.adapter === 'sara-choice');
    const lazy = Boolean(root) && [...root.querySelectorAll('span.eqEditor.inputField, span.eqEditor[widgetid], .acctable .inputcell[role="listbox"], .dijitSelect, .xlFillin, [role="listbox"][aria-haspopup], [role="combobox"], [aria-haspopup="listbox"], .mq-editable-field')].some(visible);
    return {root, current, lazy, answering: Boolean(root && current.question && (sara || (!current.fallback && (current.fields.length || lazy))))};
  }

  function mount() {
    const {root, current, lazy, answering} = answerable();
    if (!answering || (!settings.showFill && !settings.showShot)) { if (host.isConnected) host.remove(); return; }
    const frame = [...document.querySelectorAll('iframe')].find(el => el.getBoundingClientRect().width > 400 && el.getBoundingClientRect().height > 250);
    // The question may live in a child frame. Do not put a second toolbar
    // above that iframe in its parent document.
    if (frame && !current.fields.length && !lazy) return;
    const key = JSON.stringify(settings);
    if (!running && paintedKey !== key) { paint(); paintedKey = key; }
    const fixed = settings.zone.startsWith('fixed-') || settings.zone === 'custom';
    const pinnedHere = pinned && host.parentNode === (document.body || document.documentElement);
    const inPlace = host.isConnected && (fixed || pinnedHere ? host.parentNode === (document.body || document.documentElement) : root.contains(host));
    if (inPlace && placedKey === key) return;
    placeHost(host, settings, root);
    pinned = false;
    // A prompt box that clips or collapses would swallow the buttons; pin
    // them to the corner of the question frame instead.
    if (!fixed && !shownOnPage(host)) { placeHost(host, {...settings, zone: 'fixed-tr'}, root); pinned = true; }
    host.style.visibility = veiled ? 'hidden' : '';
    placedKey = key;
  }

  async function refresh(next) {
    const fresh = normalizeOverlay(next || await fetchOverlay());
    if (JSON.stringify(fresh) === JSON.stringify(settings) && host.isConnected) return;
    settings = fresh;
    mount();
  }

  function setBusy(value) {
    running = value;
    button.disabled = value;
    shot.disabled = value;
    button.setAttribute('aria-busy', String(value));
    shot.setAttribute('aria-busy', String(value));
  }

  async function fill() {
    if (running) return;
    setBusy(true);
    button.innerHTML = settings.invisible
      ? `<span class="spinner" aria-hidden="true"></span>`
      : `<span class="spinner" aria-hidden="true"></span><span>Filling…</span>`;
    notice.hidden = true;
    try {
      await sendExtension({type: 'prepareField'});
      const result = await sendExtension({type: 'solve', mode: 'field'});
      if (!result.solution.supported || result.solution.confidence < .85 || !result.solution.actions.length) throw new Error(result.solution.limitation || 'Could not fill this answer. Open AuraSolve and choose Explain now.');
      await sendExtension({type: 'apply', planId: result.planId, fillOnly: true, confirmIncorrect: true});
      notice.hidden = true;
    } catch (error) {
      if (!settings.invisible) { notice.textContent = error.message; notice.hidden = false; }
      else console.warn('AuraSolve Fill failed:', error.message);
    } finally {
      setBusy(false);
      button.innerHTML = face(settings.label, settings);
      shot.innerHTML = settings.invisible ? `<span class="hit" aria-hidden="true"></span>` : SHOT_ICON;
    }
  }
  button.onclick = () => { if (!button.hidden) fill(); };

  // ⌘⇧X toggles this. Selecting question text only solves while it is on.
  // Button visibility is a separate setting and is left alone.
  let armed = false, lastPick = '', pickTimer = null;
  bindHighlight(on => { armed = on; });
  function onPick() {
    if (!armed) return;
    clearTimeout(pickTimer);
    pickTimer = setTimeout(() => {
      const selection = getSelection();
      if (!selection || selection.isCollapsed || !selection.rangeCount || running) return;
      const node = selection.getRangeAt(0).commonAncestorContainer;
      const el = node.nodeType === 1 ? node : node.parentElement;
      if (!el || el.closest('input, textarea, select, [contenteditable="true"], .mq-editable-field, #aurasolve-root, [data-aura-editor]')) return;
      const {root, answering} = answerable();
      if (!answering || !root.contains(el)) return;
      const key = `${selection.toString()}\0${(root.textContent || '').slice(0, 300)}`;
      if (key === lastPick) return;
      lastPick = key;
      selection.removeAllRanges();
      fill().finally(() => { lastPick = ''; });
    }, 250);
  }
  let href = location.href;
  const dropHighlight = () => { if (location.href === href) return; href = location.href; armed = false; };
  window.addEventListener('hashchange', dropHighlight);
  window.addEventListener('popstate', dropHighlight);
  document.addEventListener('mouseup', onPick, true);
  document.addEventListener('keyup', event => { if (isShortcutKey(event)) return; if (event.key === 'Shift' || event.shiftKey) onPick(); }, true);

  shot.onclick = async () => {
    if (running || shot.hidden) return;
    setBusy(true);
    shot.innerHTML = `<span class="spinner" aria-hidden="true"></span>`;
    notice.hidden = true;
    try {
      const result = await sendExtension({type: 'regionSolve'});
      if (result?.cancelled) notice.hidden = true;
    } catch (error) {
      if (!settings.invisible) { notice.textContent = error.message; notice.hidden = false; }
      else console.warn('AuraSolve select-area failed:', error.message);
    } finally {
      setBusy(false);
      button.innerHTML = face(settings.label, settings);
      shot.innerHTML = settings.invisible ? `<span class="hit" aria-hidden="true"></span>` : SHOT_ICON;
    }
  };

  // Drag only in custom zone. Saves viewport percent so it survives resize.
  let dragState = null;
  const onMove = event => {
    if (!dragState) return;
    const x = Math.min(95, Math.max(0, ((event.clientX - dragState.ox) / window.innerWidth) * 100));
    const y = Math.min(95, Math.max(0, ((event.clientY - dragState.oy) / window.innerHeight) * 100));
    settings = {...settings, zone: 'custom', x, y};
    placeHost(host, settings, questionRoot());
  };
  const onUp = async () => {
    if (!dragState) return;
    dragState = null;
    wrap.classList.remove('dragging');
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    try { settings = await pushOverlay(settings); } catch {}
  };
  drag.addEventListener('pointerdown', event => {
    if (settings.zone !== 'custom' || settings.invisible) return;
    event.preventDefault();
    const rect = host.getBoundingClientRect();
    dragState = {ox: event.clientX - rect.left, oy: event.clientY - rect.top};
    wrap.classList.add('dragging');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });

  refresh();
  // Panel writes settings through the worker; it also mirrors into local storage
  // for extension pages. Listen when available, and poll lightly as a fallback.
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[OVERLAY_KEY]) refresh(changes[OVERLAY_KEY].newValue);
    });
  } catch {}
  try {
    chrome.runtime.onMessage.addListener(message => {
      if (message?.type === 'overlayChanged') refresh(message.settings);
      if (message?.type === 'highlightChanged') armed = Boolean(message.on);
    });
  } catch {}
  setInterval(() => { if (!running && !document.hidden) refresh(); }, 5000);
  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; mount(); });
  });
  observer.observe(document.documentElement, {childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'style', 'aria-hidden', 'disabled']});
  return {
    open: () => button.focus(),
    veil: hidden => { veiled = hidden; host.style.visibility = hidden ? 'hidden' : ''; },
    refresh,
  };
}
