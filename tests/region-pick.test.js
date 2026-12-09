import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function createDomEnv() {
  const sentMessages = [];
  const clipboardWrites = [];

  class FakeElement {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.id = '';
      this.className = '';
      this.hidden = false;
      this.title = '';
      this.attributes = new Map();
      this.style = { cssText: '' };
      this.children = [];
      this.parent = null;
      this.listeners = new Map();
      this._text = '';
      this._html = '';
      this.onclick = null;
      this._rect = { left: 120, top: 80, width: 320, height: 200, right: 440, bottom: 280 };
      this.captured = new Set();
      this.classList = {
        add: (c) => {
          const parts = new Set(this.className.split(/\s+/).filter(Boolean));
          parts.add(c);
          this.className = [...parts].join(' ');
        },
        remove: (c) => {
          const parts = new Set(this.className.split(/\s+/).filter(Boolean));
          parts.delete(c);
          this.className = [...parts].join(' ');
        },
        contains: (c) => this.className.split(/\s+/).includes(c),
      };
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') {
          this._text += n;
        } else if (n) {
          n.parent = this;
          this.children.push(n);
        }
      }
    }
    remove() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
    get textContent() {
      return this._text + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this._text = String(v);
      this.children = [];
    }
    get innerHTML() { return this._html; }
    set innerHTML(v) {
      this._html = String(v);
      this.children = [];
      this._text = '';
      if (this.id === 'aurasolve-region-result' && this._html.includes('copy-btn')) {
        const head = new FakeElement('div'); head.className = 'head';
        const actions = new FakeElement('div'); actions.className = 'actions';
        const copyBtn = new FakeElement('button'); copyBtn.className = 'icon-btn copy-btn'; copyBtn._html = '<svg>copy</svg>';
        const reloadBtn = new FakeElement('button'); reloadBtn.className = 'icon-btn reload-btn';
        const closeBtn = new FakeElement('button'); closeBtn.className = 'icon-btn x';
        actions.append(copyBtn, reloadBtn, closeBtn);
        head.append(actions);
        const fills = new FakeElement('p'); fills.className = 'fills';
        const steps = new FakeElement('div'); steps.className = 'steps'; steps.hidden = true;
        const ol = new FakeElement('ol');
        steps.append(ol);
        this.append(head, fills, steps);
      }
    }
    matches(sel) {
      if (sel === 'button') return this.tagName === 'BUTTON';
      if (sel.startsWith('#')) return this.id === sel.slice(1);
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parent;
      }
      return null;
    }
    querySelector(sel) {
      for (const child of this.children) {
        if (child.matches(sel)) return child;
        const found = child.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatch(type, event = {}) {
      for (const fn of this.listeners.get(type) || []) fn(event);
    }
    setPointerCapture(id) { this.captured.add(id); }
    hasPointerCapture(id) { return this.captured.has(id); }
    releasePointerCapture(id) { this.captured.delete(id); }
    getBoundingClientRect() {
      const left = Number.parseFloat(this.style.left);
      const top = Number.parseFloat(this.style.top);
      const l = Number.isFinite(left) ? left : this._rect.left;
      const t = Number.isFinite(top) ? top : this._rect.top;
      return { left: l, top: t, width: this._rect.width, height: this._rect.height, right: l + this._rect.width, bottom: t + this._rect.height };
    }
  }

  const rootDoc = new FakeElement('html');
  const document = {
    documentElement: rootDoc,
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => rootDoc.querySelector('#' + id),
  };

  let sendReply = { ok: true };
  const windowObj = {
    innerWidth: 1000,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const ctx = vm.createContext({
    window: windowObj,
    document,
    navigator: {
      clipboard: {
        writeText: async (text) => { clipboardWrites.push(text); },
      },
    },
    chrome: {
      runtime: {
        sendMessage: async (msg) => {
          sentMessages.push(msg);
          return typeof sendReply === 'function' ? sendReply(msg) : sendReply;
        },
      },
    },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    setTimeout,
    clearTimeout,
  });
  ctx.globalThis = ctx;

  const code = fs.readFileSync(new URL('../src/content/region-pick.js', import.meta.url), 'utf8');
  vm.runInContext(code, ctx);

  return {
    api: ctx.__auraRegionPick,
    document,
    sentMessages,
    clipboardWrites,
    setSendReply: (r) => { sendReply = r; },
  };
}

test('screenshot card copy button copies the answer text and marks copied', async () => {
  const env = createDomEnv();
  env.api.showResult('Fill:\n50\n\nSteps:\n1. Add the sides.', { x: 100, y: 100 });
  const card = env.document.getElementById('aurasolve-region-result');
  assert.ok(card);
  const copyBtn = card.querySelector('.copy-btn');
  assert.equal(copyBtn.hidden, false);
  await copyBtn.onclick();
  assert.deepEqual(env.clipboardWrites, ['50']);
  assert.equal(copyBtn.classList.contains('copied'), true);
  assert.equal(copyBtn.title, 'Copied!');
});

test('screenshot card reload button clears the card and triggers regionSolve', async () => {
  const env = createDomEnv();
  env.api.showResult('Fill:\n42\n\nSteps:\n1. Multiply.', { x: 100, y: 100 });
  const card = env.document.getElementById('aurasolve-region-result');
  const reloadBtn = card.querySelector('.reload-btn');
  reloadBtn.onclick();
  assert.equal(env.document.getElementById('aurasolve-region-result'), null);
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(env.sentMessages.map((m) => ({ ...m })), [{ type: 'regionSolve' }]);
});

test('screenshot card is draggable by its header and clamps inside viewport', () => {
  const env = createDomEnv();
  env.api.showResult('Fill:\n50', { x: 100, y: 100 });
  const card = env.document.getElementById('aurasolve-region-result');
  const head = card.querySelector('.head');
  const copyBtn = card.querySelector('.copy-btn');

  // Clicking a button inside the header must not start dragging
  head.dispatch('pointerdown', { button: 0, pointerId: 1, clientX: 110, clientY: 110, target: copyBtn, preventDefault: () => {} });
  assert.equal(head.classList.contains('dragging'), false);

  // Dragging from the header moves the card and clamps to viewport bounds
  head.dispatch('pointerdown', { button: 0, pointerId: 2, clientX: 120, clientY: 120, target: head, preventDefault: () => {} });
  assert.equal(head.classList.contains('dragging'), true);
  head.dispatch('pointermove', { pointerId: 2, clientX: 320, clientY: 270 });
  assert.equal(card.style.left, '300px');
  assert.equal(card.style.top, '250px');

  // Clamps to top-left and bottom-right bounds
  head.dispatch('pointermove', { pointerId: 2, clientX: -500, clientY: -500 });
  assert.equal(card.style.left, '8px');
  assert.equal(card.style.top, '8px');

  head.dispatch('pointermove', { pointerId: 2, clientX: 5000, clientY: 5000 });
  assert.equal(card.style.left, '672px'); // 1000 - 320 - 8
  assert.equal(card.style.top, '592px');  // 800 - 200 - 8

  head.dispatch('pointerup', { pointerId: 2 });
  assert.equal(head.classList.contains('dragging'), false);
});
