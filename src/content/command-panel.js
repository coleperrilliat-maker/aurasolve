// Floating page panel. Injected into the top frame while the Page panel switch is on.
(() => {
  if (globalThis.__auraCommandMount) {
    globalThis.__auraCommandMount(true);
    return;
  }
  const send = async message => {
    let response;
    try { response = await chrome.runtime.sendMessage(message); }
    catch (error) { throw new Error(error?.message || 'AuraSolve could not do that.'); }
    if (!response?.ok) {
      if (response?.code === 'paywall') globalThis.__auraShowPaywall?.(response.error);
      throw Object.assign(new Error(response?.error || 'AuraSolve could not do that.'), {code: response?.code});
    }
    return response.data || {};
  };

  const hostId = 'aurasolve-command';
  let host = null;
  let busy = false;
  let minimized = false;

  const setBusy = (on, label) => {
    busy = on;
    if (!host) return;
    const root = host.shadowRoot;
    root.querySelectorAll('button, input').forEach(node => {
      if (node.dataset.keep) return;
      node.disabled = on;
    });
    const status = root.querySelector('.status');
    if (label != null) {
      status.textContent = label;
      status.classList.toggle('error', false);
    }
  };

  const showNote = (text, error = false) => {
    if (!host) return;
    const status = host.shadowRoot.querySelector('.status');
    status.textContent = text || '';
    status.classList.toggle('error', Boolean(error && text));
  };

  const hideForCapture = hidden => {
    if (host) host.style.visibility = hidden ? 'hidden' : 'visible';
  };

  function unmount() {
    host?.remove();
    host = null;
    busy = false;
    minimized = false;
  }

  function mount() {
    if (host?.isConnected) return host;
    unmount();
    host = document.createElement('div');
    host.id = hostId;
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483646;right:20px;bottom:20px;width:312px;';
    const shadow = host.attachShadow({mode: 'open'});
    shadow.innerHTML = `<style>
      *{box-sizing:border-box}
      .card{width:312px;background:#fff;color:#142033;border-radius:22px;padding:8px 16px 16px;font:400 14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;box-shadow:0 18px 50px rgba(20,32,51,.16),0 0 0 1px rgba(20,32,51,.05)}
      header{position:relative;display:flex;align-items:center;justify-content:flex-end;height:28px;cursor:grab;touch-action:none}
      header.dragging{cursor:grabbing}
      .grip{position:absolute;left:50%;top:7px;transform:translateX(-50%);display:grid;grid-template-columns:repeat(3,4px);gap:3px;pointer-events:none}
      .grip i{width:4px;height:4px;border-radius:50%;background:#c5cad3}
      .icon{width:22px;height:22px;border:0;border-radius:6px;background:transparent;color:#98a2b3;font-size:16px;line-height:1;cursor:pointer}
      .icon:hover{background:#f2f4f7;color:#344054}
      .body{display:flex;flex-direction:column}
      .card.min .body{display:none}
      .actions{display:grid;gap:10px;margin-top:6px}
      .action{height:48px;border:0;border-radius:12px;background:#0b6efd;color:#fff;font:600 16px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;display:flex;align-items:center;justify-content:center;gap:10px;cursor:pointer}
      .action:hover{background:#0558d6}
      .action svg{width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
      .rule{height:1px;margin:14px 0 12px;background:#eceff3}
      form{display:flex;align-items:center;gap:8px;height:48px;padding:4px 4px 4px 14px;border:1px solid #e4e7ec;border-radius:14px}
      input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:#142033;font:15px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}
      input::placeholder{color:#98a2b3}
      .send{width:40px;height:40px;flex:none;border:0;border-radius:12px;background:#0b6efd;color:#fff;display:grid;place-items:center;cursor:pointer}
      .send:hover{background:#0558d6}
      .send svg{width:18px;height:18px;fill:none;stroke:#fff;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
      button:disabled,input:disabled{opacity:.55;cursor:default}
      .status{margin:10px 2px 0;max-height:88px;overflow:auto;color:#667085;font-size:12.5px;line-height:1.4;white-space:pre-wrap}
      .status:empty{display:none}
      .status.error{color:#c41e3a}
    </style>
    <div class="card" role="region" aria-label="AuraSolve page panel">
      <header>
        <span class="grip" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
        <button class="icon min" type="button" data-keep aria-label="Minimize">–</button>
        <button class="icon close" type="button" data-keep aria-label="Close">×</button>
      </header>
      <div class="body">
        <div class="actions">
          <button class="action fill" type="button">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.5h5.2L18 9.2V19a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 7 19V6A1.5 1.5 0 0 1 8.5 4.5z"/><path d="M13 4.8V9h4.2M9 13h6M9 16.5h4"/></svg>
            Fill Full Page
          </button>
          <button class="action shot" type="button">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5H6.2A2.2 2.2 0 0 0 4 7.2V9M16 5h1.8A2.2 2.2 0 0 1 20 7.2V9M20 15v1.8a2.2 2.2 0 0 1-2.2 2.2H16M8 19H6.2A2.2 2.2 0 0 1 4 16.8V15"/></svg>
            Screenshot
          </button>
        </div>
        <div class="rule"></div>
        <form>
          <input type="text" placeholder="Ask anything..." aria-label="Tell AuraSolve what to do" autocomplete="off">
          <button class="send" type="submit" aria-label="Do this">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.2 20 4.5 13.2 20.2 11 13.2z"/></svg>
          </button>
        </form>
        <p class="status" role="status" aria-live="polite"></p>
      </div>
    </div>`;
    const card = shadow.querySelector('.card');
    const header = shadow.querySelector('header');
    shadow.querySelector('.min').onclick = () => {
      minimized = !minimized;
      card.classList.toggle('min', minimized);
      shadow.querySelector('.min').setAttribute('aria-label', minimized ? 'Expand' : 'Minimize');
    };
    shadow.querySelector('.close').onclick = () => {
      send({type: 'stop'}).catch(() => {});
      send({type: 'setCommand', on: false}).catch(() => {});
      unmount();
    };
    shadow.querySelector('.fill').onclick = () => run(async () => {
      hideForCapture(true);
      return send({type: 'fillPage'});
    }, 'Filling this page…');
    shadow.querySelector('.shot').onclick = () => run(async () => {
      hideForCapture(true);
      const result = await send({type: 'regionSolve'});
      return result?.cancelled ? {note: ''} : {note: 'Solved the area you selected.'};
    }, 'Drag over the question.');
    shadow.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const input = shadow.querySelector('input');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      run(async () => {
        hideForCapture(true);
        return send({type: 'runCommand', text});
      }, 'Doing that…');
    };
    header.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('button')) return;
      const rect = host.getBoundingClientRect();
      const dx = event.clientX - rect.left;
      const dy = event.clientY - rect.top;
      host.style.right = 'auto';
      host.style.bottom = 'auto';
      host.style.left = `${rect.left}px`;
      host.style.top = `${rect.top}px`;
      header.classList.add('dragging');
      const move = ev => {
        const maxX = Math.max(0, window.innerWidth - host.offsetWidth);
        const maxY = Math.max(0, window.innerHeight - host.offsetHeight);
        host.style.left = `${Math.min(maxX, Math.max(0, ev.clientX - dx))}px`;
        host.style.top = `${Math.min(maxY, Math.max(0, ev.clientY - dy))}px`;
      };
      const up = () => {
        header.classList.remove('dragging');
        header.removeEventListener('pointermove', move);
        header.removeEventListener('pointerup', up);
        header.removeEventListener('pointercancel', up);
      };
      header.addEventListener('pointermove', move);
      header.addEventListener('pointerup', up);
      header.addEventListener('pointercancel', up);
    });
    (document.documentElement || document.body).append(host);
    return host;
  }

  async function run(task, label) {
    if (busy) return;
    setBusy(true, label);
    try {
      const result = await task();
      showNote(result?.note || '');
    } catch (error) {
      showNote(error?.message || 'AuraSolve could not do that.', true);
    } finally {
      hideForCapture(false);
      setBusy(false);
    }
  }

  globalThis.__auraCommandMount = on => { if (on) mount(); else unmount(); };
  try {
    chrome.runtime.onMessage.addListener(message => {
      if (message?.type === 'commandChanged') globalThis.__auraCommandMount(Boolean(message.on));
    });
  } catch {}
  globalThis.__auraCommandMount(true);
})();
