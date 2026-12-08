export const RECONNECT_MESSAGE='AuraSolve was reloaded or disconnected. Refresh this lab page to reconnect, then try Fill again.';
export function disconnected() {
  return Object.assign(new Error(RECONNECT_MESSAGE),{code:'AURA_DISCONNECTED'});
}
export function showUpgradeCard(message) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (typeof location !== 'undefined' && location.protocol === 'chrome-extension:') return;
  document.getElementById('aurasolve-upgrade-card')?.remove();
  const host = document.createElement('div');
  host.id = 'aurasolve-upgrade-card';
  host.style.cssText = 'position:fixed;top:16px;right:16px;z-index:2147483647;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;';
  const shadow = host.attachShadow ? host.attachShadow({mode: 'open'}) : host;
  shadow.innerHTML = `<style>
    .card{box-sizing:border-box;width:min(330px,calc(100vw - 32px));padding:18px 18px 14px;border-radius:20px;background:rgba(255,255,255,.97);backdrop-filter:blur(10px);color:#142033;box-shadow:0 18px 48px rgba(20,32,51,.22),0 0 0 1px rgba(20,32,51,.08);font:400 13.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;text-align:center}
    .head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;text-align:left}
    .head strong{font-size:17px;font-weight:650;letter-spacing:-.02em}
    .x{width:26px;height:26px;border:0;border-radius:8px;background:#f2f4f8;color:#475467;font-size:17px;line-height:1;cursor:pointer}
    p{margin:0 0 14px;color:#5d6b82;font-size:13px;text-align:left}
    .go{width:100%;min-height:48px;padding:12px 16px;border:0;border-radius:14px;background:#1f6feb;color:#fff;font:600 15.5px/1.2 inherit;box-shadow:0 8px 20px rgba(31,111,235,.28);cursor:pointer}
    .go:hover{background:#1554c0}
    .go:disabled{opacity:.65;cursor:wait}
    .sub{margin:8px 0 0;color:#667085;font-size:11.5px;text-align:center}
  </style><div class="card" role="dialog" aria-label="Upgrade to AuraSolve Pro">
    <div class="head"><strong>Upgrade to Pro</strong><button class="x" type="button" aria-label="Close">×</button></div>
    <p class="msg"></p>
    <button class="go" type="button">Upgrade</button>
    <div class="sub">$8.99/week · Unlimited questions · Cancel anytime</div>
  </div>`;
  shadow.querySelector('.msg').textContent = message || "You've used your 10 free questions for today. Upgrade to Pro for $8.99/week for unlimited questions, or come back tomorrow.";
  const close = () => host.remove();
  shadow.querySelector('.x').onclick = close;
  const go = shadow.querySelector('.go');
  go.onclick = async () => {
    go.disabled = true;
    go.textContent = 'Opening checkout…';
    try {
      await globalThis.chrome?.runtime?.sendMessage?.({type: 'startCheckout', plan: 'weekly'});
      close();
    } catch {
      go.disabled = false;
      go.textContent = 'Upgrade';
    }
  };
  document.documentElement.append(host);
}
export async function sendExtension(message) {
  let response;
  try {
    const runtime=globalThis.chrome?.runtime;
    if (typeof runtime?.sendMessage!=='function') throw disconnected();
    response=await runtime.sendMessage(message);
  } catch(error) {
    if (error?.code==='AURA_DISCONNECTED' || /extension context invalidated|receiving end does not exist|could not establish connection|message port closed|message channel closed/i.test(error?.message || '')) throw disconnected();
    throw error;
  }
  if (!response || typeof response.ok!=='boolean') throw disconnected();
  if (!response.ok) {
    const error=Object.assign(new Error(response.error || 'AuraSolve could not complete this action.'),{code:response.code});
    if (['signin','paywall'].includes(error.code) && typeof window!=='undefined') {
      window.dispatchEvent(new Event('aura-access-required'));
      if (error.code==='paywall') showUpgradeCard(error.message);
    }
    if (['not_sent','unknown'].includes(response.submission)) error.submission=response.submission;
    if (/AuraSolve was reloaded or disconnected/.test(error.message))error.code='AURA_DISCONNECTED';
    throw error;
  }
  return response.data;
}
