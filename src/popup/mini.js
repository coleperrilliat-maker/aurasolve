import {BUILD_VERSION} from '../shared/version.js';
import {sendExtension} from '../shared/messaging.js';
import {answerLines} from '../shared/render.js';
import {normalizeOverlay, readOverlay, writeOverlay} from '../shared/overlay.js';
import {isSolveShortcut} from '../shared/shortcut.js';
import {account as loadAccount, signOut, portalUrl} from '../background/api.js';

const $ = id => document.getElementById(id);
$('version').textContent = `v${BUILD_VERSION}`;
const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
let keys = mac ? '⌘⇧X' : 'Ctrl+Shift+X';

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

/* ---------- AutoPilot ---------- */
function savedPilot() {
  try { return JSON.parse(localStorage.getItem('pilotSettings') || '{}'); } catch { return {}; }
}
function savePilot(patch) {
  localStorage.setItem('pilotSettings', JSON.stringify({...savedPilot(), ...patch}));
}
for (const id of ['time-min', 'time-max']) {
  for (let seconds = 10; seconds <= 120; seconds += 10) $(id).add(new Option(`${seconds}s`, String(seconds)));
}
const savedPace = savedPilot();
const PACES = ['fast', 'normal', 'human'];
let pace = PACES.includes(savedPace.pace) ? savedPace.pace
  : savedPace['speed-run'] ? 'fast' : savedPace['random-timing'] === false ? 'normal' : 'human';
$('time-min').value = String(savedPace['time-min'] ?? 20);
$('time-max').value = String(savedPace['time-max'] ?? 40);
$('question-limit').value = String(savedPace['question-limit'] ?? 0);
$('solve-budget').value = String(savedPace['solve-budget'] ?? 200);
function drawTiming() {
  if (Number($('time-max').value) < Number($('time-min').value)) $('time-max').value = $('time-min').value;
  const min = $('time-min').value, max = $('time-max').value;
  for (const button of document.querySelectorAll('[data-pace]')) button.setAttribute('aria-checked', String(button.dataset.pace === pace));
  $('pace-text').textContent = pace === 'fast' ? 'No wait between questions'
    : pace === 'normal' ? `Waits ${min}s between questions`
    : `Waits a random ${min}–${max}s, like a person`;
  $('min-label').hidden = pace === 'fast';
  $('max-label').hidden = pace !== 'human';
  $('min-title').textContent = pace === 'normal' ? 'Wait time' : 'Wait at least';
}
drawTiming();
function pilotSettings() {
  const min = Number($('time-min').value), max = Number($('time-max').value);
  return {
    speed: pace === 'fast',
    random: pace === 'human',
    min, max: Math.max(min, max),
    limit: Number($('question-limit').value),
    budget: Number($('solve-budget').value),
  };
}
for (const button of document.querySelectorAll('[data-pace]')) {
  button.onclick = () => {
    pace = button.dataset.pace;
    savePilot({pace, 'speed-run': pace === 'fast', 'random-timing': pace === 'human'});
    drawTiming();
  };
}
for (const id of ['time-min', 'time-max', 'question-limit', 'solve-budget']) {
  $(id).onchange = () => { drawTiming(); savePilot({[id]: $(id).value}); };
}
let pilotRunning = false;
function drawPilot(status) {
  pilotRunning = Boolean(status?.running);
  $('pilot').classList.toggle('running', pilotRunning);
  $('pilot-title').textContent = pilotRunning ? 'Stop AutoPilot' : 'Start AutoPilot';
  $('pilot-text').textContent = status?.text || (pilotRunning ? 'Working…' : 'Ready on this tab');
  document.querySelector('[data-go="autopilot"]')?.classList.toggle('running', pilotRunning);
}
drawPilot((await chrome.storage.session.get('pilotStatus')).pilotStatus);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.pilotStatus) drawPilot(changes.pilotStatus.newValue);
});
$('pilot').onclick = async () => {
  try {
    if (pilotRunning) await sendExtension({type: 'pilotStop'});
    else await sendExtension({type: 'pilotStart', tabId: tab?.id, settings: pilotSettings()});
  } catch (error) { $('pilot-text').textContent = error.message; }
};

/* ---------- Solve / screenshot stay on the home page ---------- */
$('solve').onclick = async () => {
  $('solve').disabled = true;
  try {
    say('note', 'Reading the question…');
    await sendExtension({type: 'prepareField', pilotTabId: tab?.id}).catch(() => {});
    say('note', 'Solving…');
    const result = await sendExtension({type: 'solve', mode: 'field', pilotTabId: tab?.id});
    const answer = answerLines(result.solution, result.question).join('\n');
    if (!result.solution?.supported || !result.solution.actions?.length || !result.planId) {
      say('note', result.solution?.limitation || answer || 'Nothing to fill on this question.');
      return;
    }
    say('note', 'Filling…');
    await sendExtension({type: 'apply', planId: result.planId, fillOnly: true, confirmIncorrect: true, pilotTabId: tab?.id});
    say('note', answer ? `Filled: ${answer}` : 'Filled in.');
  } catch (error) { say('note', error.message, true); }
  finally { $('solve').disabled = false; }
};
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
  $('highlight-state').textContent = highlightOn ? 'On · highlight a question to fill it' : 'Off · highlight does nothing';
  $('home-highlight-state').textContent = highlightOn ? `On · ${keys} to turn off` : `Off · ${keys}`;
}
function drawOverlay() {
  const buttons = overlay.showFill || overlay.showShot;
  $('buttons-switch').setAttribute('aria-checked', String(buttons));
  $('buttons-state').textContent = buttons ? 'Fill and Screenshot on the question' : 'Hidden on the page';
  $('ghost').setAttribute('aria-checked', String(overlay.invisible));
  $('ghost').disabled = !buttons;
  $('ghost-state').textContent = overlay.invisible ? 'On · invisible, still clickable' : 'Invisible, but still clickable';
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
$('buttons-switch').onclick = async () => {
  const show = !(overlay.showFill || overlay.showShot);
  overlay = await writeOverlay({...overlay, showFill: show, showShot: show});
  drawOverlay();
};
$('ghost').onclick = async () => {
  overlay = await writeOverlay({...overlay, invisible: !overlay.invisible});
  drawOverlay();
};
async function toggleHighlight() {
  if (!tab?.id) return;
  highlightOn = Boolean((await sendExtension({type: 'setHighlight', tabId: tab.id, on: !highlightOn})).on);
  drawHighlight();
}
$('highlight-switch').onclick = toggleHighlight;
$('home-highlight').onclick = toggleHighlight;
// Popup focus swallows the extension command, so mirror ⌘⇧X here too.
document.addEventListener('keydown', event => {
  if (!isSolveShortcut(event)) return;
  event.preventDefault();
  event.stopPropagation();
  toggleHighlight();
}, true);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.overlaySettings) {
    overlay = normalizeOverlay(changes.overlaySettings.newValue);
    drawOverlay();
  }
  if (area === 'local' && changes.auraSession) refreshAccount();
  const key = tab?.id ? `highlight:${tab.id}` : '';
  if (area === 'session' && key && changes[key]) {
    highlightOn = Boolean(changes[key].newValue);
    drawHighlight();
  }
});

/* ---------- Profile ---------- */
let challenge = null, accountState = null;
const SITE_PAY_URL = 'https://aurasolve.io/login?pay=1';
function profileError(message) { say('profile-error', message || '', true); }
let accountKnown = false;
function drawHomeAccount() {
  const state = accountState || {};
  const locked = accountKnown && !state.signedIn;
  document.body.classList.toggle('locked', locked);
  $('gate').hidden = !locked;
  const needsPlan = accountKnown && Boolean(state.signedIn && state.paywall && !state.paid);
  $('home-account').hidden = !needsPlan;
  $('home-account-title').textContent = 'Try AuraSolve: 3 days for $1';
  $('home-account-text').textContent = 'Pay on aurasolve.io, then come back';
}
$('home-account').onclick = () => chrome.tabs.create({url: SITE_PAY_URL});
$('gate-login').onclick = async () => {
  say('gate-note', '');
  try { await sendExtension({type: 'startWebLogin'}); }
  catch (error) { say('gate-note', error.message, true); }
};
function drawAccount() {
  drawHomeAccount();
  const state = accountState || {};
  const signedIn = Boolean(state.signedIn);
  $('signed-out').hidden = signedIn;
  $('signed-in').hidden = !signedIn;
  if (!signedIn) return;
  $('who-title').textContent = state.email || 'Signed in';
  if (state.paywall === false) $('who-detail').textContent = 'Everything is unlocked';
  else if (state.paid) $('who-detail').textContent = state.plan ? `${state.plan} plan · active` : 'Plan active';
  else $('who-detail').textContent = 'Not unlocked yet';
  const needsPlan = Boolean(state.paywall && !state.paid);
  $('plans').hidden = true;
  $('subscribe').hidden = !needsPlan;
  $('manage').hidden = !state.paid;
}
async function refreshAccount() {
  profileError('');
  try { accountState = await loadAccount(); accountKnown = true; }
  catch (error) { profileError(error.message); accountKnown = false; }
  drawAccount();
}
refreshAccount();
$('log-in').onclick = async () => {
  profileError('');
  try { await sendExtension({type: 'startWebLogin'}); }
  catch (error) { profileError(error.message); }
};
$('sign-out').onclick = async () => { await signOut(); accountState = null; challenge = null; refreshAccount(); };
$('subscribe').onclick = () => {
  profileError('');
  chrome.tabs.create({url: SITE_PAY_URL});
};
$('manage').onclick = async () => {
  profileError('');
  try { chrome.tabs.create({url: await portalUrl()}); }
  catch (error) { profileError(error.message); }
};
window.addEventListener('focus', () => refreshAccount());

/* ---------- Site access ---------- */
const SITE_ORIGINS = (chrome.runtime.getManifest().content_scripts?.[0]?.matches || []).filter(match => match.startsWith('https://'));
$('site-access').hidden = await chrome.permissions.contains({origins: SITE_ORIGINS}).catch(() => true);
$('allow-sites').onclick = async () => {
  if (await chrome.permissions.request({origins: SITE_ORIGINS}).catch(() => false)) $('site-access').hidden = true;
};
