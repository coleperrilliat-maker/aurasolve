// Injected into the top frame for region screenshot → solve.
(function () {
  if (globalThis.__auraRegionPick) return;

  function clear() {
    document.getElementById('aurasolve-region-root')?.remove();
    document.getElementById('aurasolve-region-result')?.remove();
  }

  const plainMath = text => String(text || '')
    .replace(/\\[()[\]]/g, '')
    .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, '($1)/($2)')
    .replace(/\\sqrt\{([^{}]*)\}/g, '√($1)')
    .replace(/\\(times|cdot|div|pm|leq?|geq?|neq?|approx|infty|pi|theta|degree|circ)\b/g, (_, name) => ({times:'×', cdot:'·', div:'÷', pm:'±', le:'≤', leq:'≤', ge:'≥', geq:'≥', ne:'≠', neq:'≠', approx:'≈', infty:'∞', pi:'π', theta:'θ', degree:'°', circ:'°'})[name])
    .replace(/\^\{\\?circ\}/g, '°')
    .replace(/\^\\circ/g, '°')
    .replace(/\^\{([^{}]*)\}/g, '^$1')
    .replace(/\\(left|right)\b/g, '')
    .replace(/[ \t]{2,}/g, ' ');

  const cleanLine = line => plainMath(line).replace(/\*\*/g, '').replace(/^\s*(?:[-•*]|\d+[.)])\s+/, '').trim();

  function parseReply(reply) {
    if (reply && typeof reply === 'object') {
      return {
        fills: (reply.fills || []).map(cleanLine).filter(Boolean).slice(0, 8),
        steps: (reply.steps || []).map(cleanLine).filter(Boolean).slice(0, 6),
      };
    }
    const text = plainMath(reply).replace(/\*\*/g, '').trim();
    const fillBlock = text.match(/(?:^|\n)\s*Fill:\s*([\s\S]*?)(?=\n\s*Steps:|$)/i);
    const stepBlock = text.match(/(?:^|\n)\s*Steps:\s*([\s\S]*)$/i);
    if (fillBlock) {
      return {
        fills: fillBlock[1].split(/\n+/).map(cleanLine).filter(Boolean).slice(0, 8),
        steps: (stepBlock?.[1] || '').split(/\n+/).map(cleanLine).filter(Boolean).slice(0, 6),
      };
    }
    return {fills: [], steps: text ? [text] : []};
  }

  function placeCard(card, point) {
    const left = Math.min(window.innerWidth - 320, Math.max(12, (point?.x || window.innerWidth - 340)));
    const top = Math.min(window.innerHeight - 80, Math.max(12, (point?.y || 72)));
    card.style.left = left + 'px';
    card.style.top = top + 'px';
    document.documentElement.append(card);
    const rect = card.getBoundingClientRect();
    if (rect.bottom > window.innerHeight - 12) card.style.top = Math.max(12, window.innerHeight - 12 - rect.height) + 'px';
    if (rect.right > window.innerWidth - 12) card.style.left = Math.max(12, window.innerWidth - 12 - rect.width) + 'px';
  }

  async function copyText(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.documentElement.append(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function makeDraggable(card, handle) {
    let drag = null;
    const stop = (event) => {
      if (!drag) return;
      if (event && handle.hasPointerCapture?.(event.pointerId)) {
        try { handle.releasePointerCapture(event.pointerId); } catch {}
      }
      drag = null;
      handle.classList.remove('dragging');
    };
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target?.closest?.('button')) return;
      const rect = card.getBoundingClientRect();
      drag = {
        id: event.pointerId,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        width: rect.width,
        height: rect.height,
      };
      handle.classList.add('dragging');
      try { handle.setPointerCapture?.(event.pointerId); } catch {}
      event.preventDefault();
    });
    handle.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id) return;
      const maxLeft = Math.max(8, window.innerWidth - drag.width - 8);
      const maxTop = Math.max(8, window.innerHeight - drag.height - 8);
      const left = Math.min(maxLeft, Math.max(8, event.clientX - drag.offsetX));
      const top = Math.min(maxTop, Math.max(8, event.clientY - drag.offsetY));
      card.style.left = left + 'px';
      card.style.top = top + 'px';
    });
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  }

  function showResult(reply, point) {
    clear();
    const {fills, steps} = parseReply(reply);
    const copyValue = fills.length ? fills.join('\n') : steps.join('\n');
    const card = document.createElement('div');
    card.id = 'aurasolve-region-result';
    card.innerHTML = `
      <style>
        #aurasolve-region-result{all:initial;position:fixed;z-index:2147483647;width:min(320px,calc(100vw - 24px));max-height:min(70vh,520px);overflow:auto;display:flex;flex-direction:column;gap:12px;padding:14px 14px 16px;border-radius:18px;background:#fff;color:#111;font:15px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 16px 40px rgba(20,24,40,.18)}
        #aurasolve-region-result *{box-sizing:border-box}
        #aurasolve-region-result .head{display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:grab;user-select:none;touch-action:none}
        #aurasolve-region-result .head.dragging{cursor:grabbing}
        #aurasolve-region-result .title{display:inline-flex;align-items:center;gap:6px;min-width:0}
        #aurasolve-region-result .grip{color:#c0c5d2;display:inline-flex;align-items:center;flex:none}
        #aurasolve-region-result .head strong{font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#8b909e}
        #aurasolve-region-result .actions{display:inline-flex;align-items:center;gap:6px;flex:none}
        #aurasolve-region-result .icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;margin:0;border:0;border-radius:8px;background:#f3f4f6;color:#333;font:inherit;line-height:1;cursor:pointer;transition:background .15s ease,color .15s ease}
        #aurasolve-region-result .icon-btn:hover{background:#e5e7eb;color:#111}
        #aurasolve-region-result .icon-btn:active{transform:scale(.96)}
        #aurasolve-region-result .icon-btn[hidden]{display:none}
        #aurasolve-region-result .icon-btn.copied{background:#ecfdf5;color:#16a34a}
        #aurasolve-region-result .icon-btn svg{display:block;pointer-events:none}
        #aurasolve-region-result .fills{margin:0;font-size:16px;font-weight:650}
        #aurasolve-region-result .mark{display:inline;padding:1px 6px;border-radius:6px;background:#ffe56a;color:#1a1a1a;font-weight:750}
        #aurasolve-region-result ol{margin:0;padding-left:18px;color:#2a2e38;font-size:14px;font-weight:450}
        #aurasolve-region-result li{margin:0 0 6px}
        #aurasolve-region-result .steps strong{display:block;margin-bottom:6px;font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#8b909e}
      </style>
      <div class="head" title="Drag to move">
        <span class="title">
          <span class="grip" aria-hidden="true"><svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><circle cx="2.5" cy="3" r="1.2"/><circle cx="7.5" cy="3" r="1.2"/><circle cx="2.5" cy="7" r="1.2"/><circle cx="7.5" cy="7" r="1.2"/><circle cx="2.5" cy="11" r="1.2"/><circle cx="7.5" cy="11" r="1.2"/></svg></span>
          <strong>Answer</strong>
        </span>
        <div class="actions">
          <button class="icon-btn copy-btn" type="button" aria-label="Copy answer" title="Copy answer"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>
          <button class="icon-btn reload-btn" type="button" aria-label="New screenshot" title="New screenshot"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg></button>
          <button class="icon-btn x" type="button" aria-label="Close" title="Close"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg></button>
        </div>
      </div>
      <p class="fills"></p>
      <div class="steps" hidden><strong>Steps</strong><ol></ol></div>`;
    const fillsNode = card.querySelector('.fills');
    fills.forEach((value, index) => {
      if (index) fillsNode.append(' ');
      const mark = document.createElement('span');
      mark.className = 'mark';
      mark.textContent = value;
      fillsNode.append(mark);
    });
    if (!fills.length) fillsNode.textContent = 'Could not read an answer.';
    const stepsNode = card.querySelector('.steps');
    if (steps.length) {
      stepsNode.hidden = false;
      const list = stepsNode.querySelector('ol');
      for (const step of steps) {
        const item = document.createElement('li');
        item.textContent = step;
        list.append(item);
      }
    }
    const copyBtn = card.querySelector('.copy-btn');
    if (!copyValue) {
      copyBtn.hidden = true;
    } else {
      const copyIcon = copyBtn.innerHTML;
      const checkIcon = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
      let copyTimer = null;
      copyBtn.onclick = async () => {
        const ok = await copyText(copyValue);
        if (!ok) return;
        copyBtn.classList.add('copied');
        copyBtn.innerHTML = checkIcon;
        copyBtn.title = 'Copied!';
        copyBtn.setAttribute('aria-label', 'Copied');
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => {
          copyBtn.classList.remove('copied');
          copyBtn.innerHTML = copyIcon;
          copyBtn.title = 'Copy answer';
          copyBtn.setAttribute('aria-label', 'Copy answer');
        }, 1500);
      };
    }
    const reloadBtn = card.querySelector('.reload-btn');
    reloadBtn.onclick = () => {
      const rect = card.getBoundingClientRect();
      const lastPoint = {x: rect.left, y: rect.top};
      clear();
      const nextFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
      nextFrame(() => nextFrame(async () => {
        try {
          const response = await chrome.runtime.sendMessage({type: 'regionSolve'});
          if (response && response.ok === false && response.error) {
            showResult(response.error, lastPoint);
          }
        } catch (error) {
          showResult(error?.message || 'Could not start a new screenshot.', lastPoint);
        }
      }));
    };
    card.querySelector('.x').onclick = () => card.remove();
    makeDraggable(card, card.querySelector('.head'));
    placeCard(card, point);
  }

  function showWaiting(point) {
    clear();
    const card = document.createElement('div');
    card.id = 'aurasolve-region-result';
    card.innerHTML = `
      <style>
        #aurasolve-region-result{all:initial;position:fixed;z-index:2147483647;padding:10px 12px;border-radius:12px;background:#11141c;color:#fff;font:600 13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 10px 28px rgba(0,0,0,.28)}
        #aurasolve-region-result .wait{display:flex;align-items:center;gap:10px}
        #aurasolve-region-result .spin{width:12px;height:12px;border:2px solid rgba(255,255,255,.25);border-top-color:#fff;border-radius:50%;animation:aura-spin .8s linear infinite}
        @keyframes aura-spin{to{transform:rotate(360deg)}}
      </style>
      <div class="wait"><span class="spin"></span><span>Solving…</span></div>`;
    placeCard(card, point);
  }

  async function crop(imageUrl, box) {
    const image = await createImageBitmap(await (await fetch(imageUrl)).blob());
    const scaleX = image.width / window.innerWidth;
    const scaleY = image.height / window.innerHeight;
    const sx = Math.max(0, Math.round(box.x * scaleX));
    const sy = Math.max(0, Math.round(box.y * scaleY));
    const sw = Math.max(1, Math.min(image.width - sx, Math.round(box.w * scaleX)));
    const sh = Math.max(1, Math.min(image.height - sy, Math.round(box.h * scaleY)));
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    canvas.getContext('2d').drawImage(image, sx, sy, sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL('image/jpeg', 0.92);
  }

  function start(imageUrl) {
    clear();
    const root = document.createElement('div');
    root.id = 'aurasolve-region-root';
    root.innerHTML = `
      <style>
        #aurasolve-region-root{all:initial;position:fixed;inset:0;z-index:2147483646;cursor:crosshair;user-select:none;overflow:hidden}
        #aurasolve-region-root .layer{position:absolute;inset:0;width:100%;height:100%;object-fit:fill;pointer-events:none}
        #aurasolve-region-root .veil{position:absolute;inset:0;background:rgba(8,12,24,.55);pointer-events:none}
        #aurasolve-region-root .select{position:absolute;box-shadow:0 0 0 9999px rgba(8,12,24,.55);border:2px solid #3b6cff;overflow:hidden;pointer-events:none}
        #aurasolve-region-root .select .cut{position:absolute;max-width:none;pointer-events:none}
        #aurasolve-region-root .hint{position:fixed;left:50%;top:18px;transform:translateX(-50%);padding:8px 14px;border-radius:999px;background:rgba(15,18,34,.88);color:#fff;font:600 13px/1.2 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;pointer-events:none;white-space:nowrap;z-index:1}
      </style>
      <img class="layer" alt="">
      <div class="veil"></div>
      <div class="hint">Drag to select · Esc to cancel</div>`;
    const layer = root.querySelector('.layer');
    const veil = root.querySelector('.veil');
    layer.src = imageUrl;
    const select = document.createElement('div');
    select.className = 'select';
    select.hidden = true;
    const cut = document.createElement('img');
    cut.className = 'cut';
    cut.alt = '';
    cut.src = imageUrl;
    select.append(cut);
    root.append(select);
    document.documentElement.append(root);

    let origin = null;
    let box = null;

    const sizeCut = () => {
      cut.style.width = window.innerWidth + 'px';
      cut.style.height = window.innerHeight + 'px';
    };
    sizeCut();

    const paint = (next) => {
      box = next;
      if (!box || box.w < 2 || box.h < 2) {
        select.hidden = true;
        veil.hidden = false;
        return;
      }
      veil.hidden = true;
      select.hidden = false;
      select.style.left = box.x + 'px';
      select.style.top = box.y + 'px';
      select.style.width = box.w + 'px';
      select.style.height = box.h + 'px';
      cut.style.left = -box.x + 'px';
      cut.style.top = -box.y + 'px';
    };

    const finish = async (cancelled) => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', sizeCut);
      root.remove();
      if (cancelled || !box || box.w < 12 || box.h < 12) {
        chrome.runtime.sendMessage({type: 'regionCancelled'}).catch(() => {});
        return;
      }
      const point = {x: box.x + box.w / 2, y: box.y + box.h};
      showWaiting(point);
      try {
        const image = await crop(imageUrl, box);
        chrome.runtime.sendMessage({type: 'regionPicked', image, point}).catch(() => {});
      } catch (error) {
        showResult(error.message || 'Could not capture that area.', point);
        chrome.runtime.sendMessage({type: 'regionCancelled'}).catch(() => {});
      }
    };

    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish(true);
      }
    };

    root.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      origin = {x: event.clientX, y: event.clientY};
      paint({x: origin.x, y: origin.y, w: 0, h: 0});
    });
    root.addEventListener('pointermove', (event) => {
      if (!origin) return;
      const x = Math.min(origin.x, event.clientX);
      const y = Math.min(origin.y, event.clientY);
      paint({x, y, w: Math.abs(event.clientX - origin.x), h: Math.abs(event.clientY - origin.y)});
    });
    root.addEventListener('pointerup', () => {
      if (!origin) return;
      origin = null;
      finish(false);
    });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', sizeCut);
  }

  globalThis.__auraRegionPick = {
    start,
    showResult,
    clear,
  };
})();
