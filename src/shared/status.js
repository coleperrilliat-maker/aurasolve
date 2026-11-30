// A fixed pill so a highlight is visible even when the question hides extra nodes.
export function showStatus(text) {
  const id = 'aurasolve-status';
  const existing = document.getElementById(id);
  if (!text) { existing?.remove(); return; }
  const pill = existing || document.createElement('div');
  if (!existing) {
    pill.id = id;
    pill.setAttribute('role', 'status');
    pill.style.cssText = 'position:fixed;z-index:2147483647;bottom:16px;left:50%;transform:translateX(-50%);color:#fff;font:600 13px/1.3 Inter,sans-serif;padding:8px 14px;border-radius:999px;box-shadow:0 8px 24px rgba(0,0,0,.28);pointer-events:none';
    (document.body || document.documentElement).append(pill);
  }
  pill.style.background = /^Reading/.test(text) ? '#111' : '#9f1239';
  pill.textContent = text;
}
