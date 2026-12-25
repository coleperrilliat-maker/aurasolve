const panel = document.getElementById('panel');
const state = document.getElementById('state');
const note = document.getElementById('note');
let on = false;

function draw() {
  panel.setAttribute('aria-checked', String(on));
  state.textContent = on ? 'On' : 'Off';
}

function say(text, error = false) {
  note.textContent = text || '';
  note.classList.toggle('error', Boolean(error && text));
  note.hidden = !text;
}

async function send(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) {
    const error = new Error(response?.error || 'AuraSolve Homework could not do that.');
    error.code = response?.code;
    throw error;
  }
  return response.data || {};
}

const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
if (tab?.id) {
  try {
    on = Boolean((await send({type: 'commandStatus', tabId: tab.id})).on);
  } catch {
    on = false;
  }
}
draw();

panel.onclick = async () => {
  if (!tab?.id) {
    say('Open a homework page first.', true);
    return;
  }
  say('');
  try {
    on = Boolean((await send({type: 'setCommand', tabId: tab.id, on: !on})).on);
    draw();
  } catch (error) {
    if (error.code === 'signin') {
      say('Sign in in the tab that opened, then turn this on.', true);
      send({type: 'startWebLogin'}).catch(() => {});
      return;
    }
    say(error.message || 'AuraSolve Homework could not do that.', true);
  }
};

chrome.storage.onChanged.addListener((changes, area) => {
  const key = tab?.id ? `command:${tab.id}` : '';
  if (area !== 'session' || !key || !changes[key]) return;
  on = Boolean(changes[key].newValue);
  draw();
});
