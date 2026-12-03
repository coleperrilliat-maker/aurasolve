const STORE_EXTENSION_ID = 'fmmkeamfcjpnmjcbgmmofejajeeogncm';
const params = new URLSearchParams(location.search);
const state = params.get('state') || '';
const handoff = params.get('handoff') || '';
const paramExt = params.get('ext') || '';

// The website account is already signed in. Tell the extension if it is
// installed, then continue. A person without the extension must not wait here.
if (!params.has('error') && state && handoff && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
  const ids = [...new Set([
    /^[a-p]{32}$/.test(paramExt) ? paramExt : '',
    STORE_EXTENSION_ID,
  ].filter(Boolean))];
  for (const id of ids) {
    try {
      chrome.runtime.sendMessage(id, {type: 'webLoginHandoff', state, handoff}, () => { void chrome.runtime?.lastError; });
    } catch {}
  }
}

setTimeout(() => location.replace('/account'), 1200);
