import {createAccessGate} from './access-gate.js';
import {BUILD_VERSION} from '../shared/version.js';
import {sendExtension} from '../shared/messaging.js';
import {normalizeOverlay, readOverlay, writeOverlay} from '../shared/overlay.js';
import {isSolveShortcut} from '../shared/shortcut.js';
import {signOut, portalUrl} from '../background/api.js';

const $ = id => document.getElementById(id);
$('version').textContent = `v${BUILD_VERSION}`;
const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
let keys = mac ? '⌘⇧X' : 'Ctrl+Shift+X';

let accountState=null;
const gate=createAccessGate({onChange:state=>{accountState=state;drawAccount();}});
const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
const say = (id, text, error = false) => {
  const node = $(id);
  node.textContent = text || '';
  node.classList.toggle('error', error);
  node.hidden = id === 'profile-error' ? !text : false;
};

function show(view) {
  document.querySelectorAll('[data-page]').forEach(page => { page.hidden = page.dataset.page !== view; });
  window.scrollTo(0, 0);
  if (view === 'profile') refreshAccount();
}
document.querySelectorAll('[data-go]').forEach(button => { button.onclick = () => show(button.dataset.go); });
document.querySelectorAll('[data-back]').forEach(button => { button.onclick = () => show('home'); });

$('shot').onclick = () => {
  say('note', 'Drag over the question on the page.');
  let failed = false;
  sendExtension({type: 'regionSolve'}).catch(error => { failed = true; say('note', error.message, true); });
  setTimeout(() => { if (!failed) window.close(); }, 700);
};

/* ---------- Chat ---------- */
const thread = $('thread');
const chat = [];
let attached = null, chatBusy = false;
function bubble(role, text, image) {
  $('chat-empty').hidden = true;
  $('chat-new').hidden = false;
  thread.classList.add('live');
  const node = document.createElement('div');
  node.className = `bubble ${role}`;
  if (image) {
    const img = document.createElement('img');
    img.src = image;
    img.alt = '';
    node.append(img);
  }
  if (text) node.append(document.createTextNode(role === 'bot' ? text.replace(/\*\*/g, '') : text));
  thread.append(node);
  thread.scrollTop = thread.scrollHeight;
  return node;
}
function typing() {
  const node = bubble('bot typing', '');
  node.innerHTML = '<span></span><span></span><span></span>';
  node.setAttribute('aria-label', 'Thinking');
  return node;
}
async function pageShot() {
  say('chat-note', 'Taking a screenshot of the page…');
  try {
    const {image} = await sendExtension({type: 'captureScreen'});
    say('chat-note', '');
    return image;
  } catch (error) {
    say('chat-note', error.message, true);
    return null;
  }
}
$('chat-new').onclick = () => {
  chat.length = 0;
  thread.querySelectorAll('.bubble').forEach(node => node.remove());
  thread.classList.remove('live');
  $('chat-empty').hidden = false;
  $('chat-new').hidden = true;
  showPreview(null);
  say('chat-note', '');
  $('prompt').focus();
};
$('screen-btn').onclick = async () => {
  const image = await pageShot();
  if (image) showPreview(image);
  $('prompt').focus();
};
for (const chip of document.querySelectorAll('[data-ask]')) {
  chip.onclick = async () => {
    if (chatBusy) return;
    const image = await pageShot();
    if (!image) return;
    showPreview(image);
    $('prompt').value = chip.dataset.ask;
    $('composer').requestSubmit();
  };
}
function showPreview(image) {
  attached = image;
  $('preview').hidden = !image;
  if (image) $('preview-img').src = image;
}
function fileToImage(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that image.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not read that image.'));
      img.onload = () => {
        const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}
$('upload-btn').onclick = () => $('upload').click();
$('upload').onchange = async () => {
  const file = $('upload').files?.[0];
  $('upload').value = '';
  if (!file) return;
  try { showPreview(await fileToImage(file)); }
  catch (error) { say('chat-note', error.message, true); }
};
$('preview-clear').onclick = () => showPreview(null);
$('composer').onsubmit = async event => {
  event.preventDefault();
  const text = $('prompt').value.trim();
  if (chatBusy || (!text && !attached)) return;
  const image = attached;
  showPreview(null);
  $('prompt').value = '';
  bubble('user', text, image);
  say('chat-note', '');
  chatBusy = true;
  const dots = typing();
  try {
    const reply = (await sendExtension({type: 'ask', messages: [...chat.slice(-8), {role: 'user', content: text || 'What is in this image?'}], image})).reply;
    chat.push({role: 'user', content: image ? `${text || 'What is in this image?'} (image attached)` : text}, {role: 'assistant', content: reply});
    dots.remove();
    bubble('bot', reply);
  } catch (error) {
    dots.remove();
    say('chat-note', error.message, true);
  } finally {
    chatBusy = false;
    $('prompt').focus();
  }
};

/* ---------- Settings ---------- */
let overlay = await readOverlay();
function drawHighlight() {
  for (const id of ['highlight-switch', 'home-highlight']) {
    $(id)?.setAttribute('aria-checked', String(highlightOn));
  }
  $('highlight-state').textContent = highlightOn ? 'On' : 'Off';
  $('home-highlight-state').textContent = highlightOn ? 'On · highlight a word to fill it' : `Off · ${keys}`;
}
function drawOverlay() {
  const buttons = overlay.showFill || overlay.showShot;
  $('buttons-switch')?.setAttribute('aria-checked', String(buttons));
  if ($('buttons-state')) $('buttons-state').textContent = buttons ? 'Fill and Screenshot on the question' : 'Hidden on the page';
  $('ghost')?.setAttribute('aria-checked', String(overlay.invisible));
  if ($('ghost')) $('ghost').disabled = !buttons;
  if ($('ghost-state')) $('ghost-state').textContent = overlay.invisible ? 'On · invisible, still clickable' : 'Invisible, but still clickable';
  drawHighlight();
}
chrome.commands?.getAll?.().then(commands => {
  const shortcut = commands.find(command => command.name === 'activate-aurasolve')?.shortcut;
  $('shortcut-text').textContent = shortcut ? `${shortcut} · tap to change` : 'Not set · tap to set one';
  keys = shortcut || 'no shortcut set';
  drawHighlight();
}).catch(() => {});
$('shortcut').onclick = () => chrome.tabs.create({url: 'chrome://extensions/shortcuts'});
let highlightOn = false;
drawOverlay();
if (tab?.id) highlightOn = Boolean((await sendExtension({type: 'highlightStatus', tabId: tab.id}).catch(() => ({on: false}))).on);
drawOverlay();
if ($('buttons-switch')) $('buttons-switch').onclick = async () => {
  const show = !(overlay.showFill || overlay.showShot);
  overlay = await writeOverlay({...overlay, showFill: show, showShot: show});
  drawOverlay();
};
if ($('ghost')) $('ghost').onclick = async () => {
  overlay = await writeOverlay({...overlay, invisible: !overlay.invisible});
  drawOverlay();
};
async function setHighlightOn(on) {
  if (!tab?.id || document.body.classList.contains('access-locked')) return;
  highlightOn = Boolean((await sendExtension({type: 'setHighlight', tabId: tab.id, on})).on);
  drawHighlight();
  say('note', highlightOn ? 'Solve mode is on. Highlight a word in a question to fill it.' : '');
}
async function toggleHighlightShortcut() {
  if (!tab?.id || document.body.classList.contains('access-locked')) return;
  highlightOn = Boolean((await sendExtension({type: 'toggleHighlight', tabId: tab.id})).on);
  drawHighlight();
  say('note', highlightOn ? 'Solve mode is on. Highlight a word in a question to fill it.' : '');
}
$('highlight-switch').onclick = () => setHighlightOn(!highlightOn).catch(error => say('note', error.message, true));
$('home-highlight').onclick = () => setHighlightOn(!highlightOn).catch(error => say('note', error.message, true));
// Popup focus can swallow the extension command, so mirror ⌘⇧X through the same deduped worker toggle.
document.addEventListener('keydown', event => {
  if (!isSolveShortcut(event)) return;
  event.preventDefault();
  event.stopPropagation();
  toggleHighlightShortcut().catch(error => say('note', error.message, true));
}, true);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.overlaySettings) {
    overlay = normalizeOverlay(changes.overlaySettings.newValue);
    drawOverlay();
  }
  const key = tab?.id ? `highlight:${tab.id}` : '';
  if (area === 'session' && key && changes[key]) {
    highlightOn = Boolean(changes[key].newValue);
    drawHighlight();
  }
});

/* ---------- Profile ---------- */
let checkoutBusy = false;
function profileError(message){say('profile-error',message || '',true);}
async function startUpgrade(button) {
  if (checkoutBusy) return;
  checkoutBusy = true;
  profileError('');
  const label = button?.querySelector('span')?.textContent;
  if (button) button.disabled = true;
  if (button?.querySelector('span')) button.querySelector('span').textContent = 'Opening checkout…';
  try {
    const res = await sendExtension({type: 'startCheckout', plan: 'weekly'});
    if (res?.paid) await gate.refresh({changed: true});
  } catch (error) {
    profileError(error.message);
  } finally {
    checkoutBusy = false;
    if (button) button.disabled = false;
    if (button?.querySelector('span') && label) button.querySelector('span').textContent = label;
  }
}
function drawHomeAccount() {
  const state = accountState || {};
  const showBanner = Boolean(state.signedIn && state.paywall && !state.paid);
  $('home-account').hidden = !showBanner;
  if (!showBanner) return;
  const total = state.freeTotal || 10;
  const left = Math.max(0, Number(state.freeLeft) || 0);
  $('home-account-title').textContent = left > 0 ? `${left} of ${total} free left today` : 'Daily limit reached';
  $('home-account-text').textContent = 'Upgrade to Pro · $8.99/week for unlimited';
}
$('home-account').onclick = () => startUpgrade($('home-account'));
function drawAccount() {
  drawHomeAccount();
  const state = accountState || {};
  const signedIn = Boolean(state.signedIn);
  $('signed-out').hidden = signedIn;
  $('signed-in').hidden = !signedIn;
  if (!signedIn) return;
  const total = state.freeTotal || 10;
  const left = Math.max(0, Number(state.freeLeft) || 0);
  $('who-title').textContent = state.email || 'Signed in';
  if (state.paywall === false) $('who-detail').textContent = 'Everything is unlocked';
  else if (state.paid) $('who-detail').textContent = state.comped ? 'Pro · active' : state.plan === 'weekly' ? 'Pro · $8.99/week' : state.plan ? `${state.plan} plan · active` : 'Pro · active';
  else if (left > 0) $('who-detail').textContent = `Free · ${left} of ${total} left today`;
  else $('who-detail').textContent = 'Daily limit reached · resets tomorrow';
  const canUpgrade = Boolean(state.paywall && !state.paid);
  $('plans').hidden = true;
  $('subscribe').hidden = !canUpgrade;
  $('manage').hidden = !state.paid || Boolean(state.comped);
}
function refreshAccount(){return gate.refresh();}
$('log-in').onclick=()=>gate.login();
$('sign-out').onclick=async()=>{await signOut();await gate.refresh({changed:true});};
$('subscribe').onclick = () => startUpgrade($('subscribe'));
$('manage').onclick = async () => {
  profileError('');
  try { chrome.tabs.create({url: await portalUrl()}); }
  catch (error) { profileError(error.message); }
};


/* ---------- Site access ---------- */
const SITE_ORIGINS = (chrome.runtime.getManifest().content_scripts?.[0]?.matches || []).filter(match => match.startsWith('https://'));
$('site-access').hidden = !SITE_ORIGINS.length || !chrome.permissions?.contains
  ? true
  : await chrome.permissions.contains({origins: SITE_ORIGINS}).catch(() => true);
$('allow-sites').onclick = async () => {
  if (!SITE_ORIGINS.length || !chrome.permissions?.request) return;
  if (await chrome.permissions.request({origins: SITE_ORIGINS}).catch(() => false)) $('site-access').hidden = true;
};
