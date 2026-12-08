import {readSession,post,safeNext} from './session.js';
const API_HOSTS = new Set([
  "https://aurasolve.io",
  "https://www.aurasolve.io",
  "https://aurasolve-production.up.railway.app",
]);
if (!API_HOSTS.has(location.origin) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(location.origin)) {
  location.replace(`https://aurasolve.io/login${location.search}`);
}

const params = new URLSearchParams(location.search);
const extState = params.get("state") || "";
const pkce = params.get("challenge") || "";
const extId = /^[a-p]{32}$/.test(params.get("ext") || "") ? params.get("ext") : "";
const fromExtension = /^[A-Za-z0-9_-]{16,128}$/.test(extState) && /^[A-Za-z0-9_-]{43}$/.test(pkce);
const resetToken = params.get("reset") || "";
const next = safeNext(params.get('next')) || '/start';
const error = document.getElementById("error");
const ERRORS = {
  google_denied: "Google sign-in was cancelled.",
  google_unverified: "That Google account doesn't have a verified email.",
  google_linked: "That email already has a password. Sign in with it, or reset the password.",
  google_used: "That Google account is already used by another sign-in.",
  google: "Google sign-in didn't work. Try again.",
};

function showError(message) {
  error.hidden = !message;
  error.textContent = message || "";
}

async function handoff() {
  const data = await post("/api/v1/auth/handoff", {challenge: pkce});
  const extPart = extId ? `&ext=${encodeURIComponent(extId)}` : '';
  location.replace(`/auth/done?state=${encodeURIComponent(extState)}&handoff=${encodeURIComponent(data.handoff)}${extPart}`);
}

function showPanel(name) {
  for (const id of ["checking", "ask", "forgot-panel", "reset", "signup-code", "signup-password"]) {
    document.getElementById(id).hidden = id !== name;
  }
}

function passwordChecks(value) {
  const text = String(value || "");
  return {
    len: text.length >= 8 && text.length <= 200,
    lower: /[a-z]/.test(text),
    upper: /[A-Z]/.test(text),
    digit: /[0-9]/.test(text),
  };
}

function paintRules(listId, value) {
  const checks = passwordChecks(value);
  document.querySelectorAll(`#${listId} li`).forEach(item => item.classList.toggle("met", Boolean(checks[item.dataset.rule])));
  return Object.values(checks).every(Boolean);
}

async function welcome(email, method = 'session') {
  showError('');
  showPanel('checking');
  document.getElementById('checking-text').textContent=fromExtension?'Connecting your extension…':'Opening your account…';
  try { window.auraPosthogSignedIn?.(email, method);localStorage.setItem('aura-session-change',String(Date.now())); } catch {}
  if(fromExtension) {
    try{await handoff();}catch(error){showError(error.message);document.getElementById('session-retry').hidden=false;}
    return;
  }
  location.replace(next);
}

const google = document.getElementById("google");
google.href="/api/v1/auth/google?"+new URLSearchParams({next});
if (fromExtension) {
  const googleParams = new URLSearchParams({state: extState, challenge: pkce, next});
  google.href = `/api/v1/auth/google?${googleParams}`;
  document.getElementById("title").textContent = "Sign in";
  document.getElementById("lead").textContent = "Sign in and you'll come right back to the extension.";
}

let creating = false;
let signupChallenge = "";
let signupProof = "";
let signupEmail = "";

function setCreateMode(on) {
  creating = on;
  showError("");
  document.getElementById("title").textContent = creating ? "Create account" : "Sign in";
  document.getElementById("lead").textContent = creating ? "Enter your email and we'll send a verification code." : (fromExtension ? "Sign in and you'll come right back to the extension." : "Sign in with Google, or your email and password.");
  document.getElementById("submit").textContent = creating ? "Continue" : "Sign in";
  document.getElementById("mode").textContent = creating ? "Already have an account? Sign in" : "Create an account";
  document.getElementById("password").hidden = creating;
  document.getElementById("password").required = !creating;
  google.hidden = creating;
  document.getElementById("or").hidden = creating;
  document.getElementById("forgot").hidden = creating;
}

document.getElementById("mode").onclick = () => { setCreateMode(!creating); };

document.getElementById("password-form").onsubmit = async event => {
  event.preventDefault();
  showError("");
  const button = document.getElementById("submit");
  button.disabled = true;
  const email = document.getElementById("email").value.trim();
  try {
    if (creating) {
      const data = await post("/api/v1/auth/web/register/start", {email});
      signupEmail = email;
      signupChallenge = data.challenge;
      signupProof = "";
      document.getElementById("signup-code-lead").textContent = `We sent a 6-digit code to ${email}. It expires in 10 minutes.`;
      document.getElementById("signup-code-input").value = "";
      showPanel("signup-code");
      document.getElementById("signup-code-input").focus();
    } else {
      const data = await post("/api/v1/auth/web/login", {email, password: document.getElementById("password").value});
      await welcome(data.email, "password", true);
    }
  } catch (err) { showError(err.message); }
  finally { button.disabled = false; }
};

document.getElementById("signup-code-back").onclick = () => {
  showError("");
  showPanel("ask");
  setCreateMode(true);
};

document.getElementById("signup-code-form").onsubmit = async event => {
  event.preventDefault();
  showError("");
  const button = event.target.querySelector("button");
  button.disabled = true;
  try {
    const data = await post("/api/v1/auth/web/register/code", {
      challenge: signupChallenge,
      code: document.getElementById("signup-code-input").value.trim(),
    });
    signupProof = data.signup;
    signupEmail = data.email || signupEmail;
    document.getElementById("signup-password-lead").textContent = `Choose a password for ${signupEmail}.`;
    document.getElementById("signup-password-input").value = "";
    paintRules("signup-rules", "");
    document.getElementById("signup-password-submit").disabled = true;
    showPanel("signup-password");
    document.getElementById("signup-password-input").focus();
  } catch (err) { showError(err.message); }
  finally { button.disabled = false; }
};

document.getElementById("signup-password-input").addEventListener("input", event => {
  document.getElementById("signup-password-submit").disabled = !paintRules("signup-rules", event.target.value);
});

document.getElementById("signup-password-form").onsubmit = async event => {
  event.preventDefault();
  showError("");
  const button = document.getElementById("signup-password-submit");
  if (!paintRules("signup-rules", document.getElementById("signup-password-input").value)) return;
  button.disabled = true;
  try {
    const data = await post("/api/v1/auth/web/register", {
      signup: signupProof,
      password: document.getElementById("signup-password-input").value,
    });
    await welcome(data.email, "register", true);
  } catch (err) { showError(err.message); button.disabled = false; }
};

document.getElementById("reset-password").addEventListener("input", event => {
  document.getElementById("reset-submit").disabled = !paintRules("reset-rules", event.target.value);
});

document.getElementById("forgot").onclick = () => {
  showError("");
  document.getElementById("forgot-email").value = document.getElementById("email").value;
  document.getElementById("ask").hidden = true;
  document.getElementById("forgot-panel").hidden = false;
  document.getElementById("forgot-note").hidden = true;
};

document.getElementById("forgot-back").onclick = () => {
  showError("");
  document.getElementById("forgot-panel").hidden = true;
  document.getElementById("ask").hidden = false;
};

document.getElementById("forgot-form").onsubmit = async event => {
  event.preventDefault();
  showError("");
  const button = event.target.querySelector("button");
  button.disabled = true;
  try {
    await post("/api/v1/auth/web/forgot", {email: document.getElementById("forgot-email").value.trim()});
    document.getElementById("forgot-note").hidden = false;
  } catch (err) { showError(err.message); }
  finally { button.disabled = false; }
};

document.getElementById("reset-form").onsubmit = async event => {
  event.preventDefault();
  showError("");
  const button = event.target.querySelector("button");
  button.disabled = true;
  try {
    const data = await post("/api/v1/auth/web/reset", {
      token: resetToken,
      password: document.getElementById("reset-password").value,
    });
    await welcome(data.email, "password_reset", true);
  } catch (err) { showError(err.message); }
  finally { button.disabled = !paintRules("reset-rules", document.getElementById("reset-password").value); }
};

async function initialize() {
  showError('');showPanel('checking');document.getElementById('session-retry').hidden=true;
  if(resetToken){showPanel('reset');return;}
  try {
    const session=await readSession({fresh:true});
    if(session.signedIn)await welcome(session.email,params.get('signed_in')==='google'?'google':'session');
    else {
      showPanel('ask');
      if(params.get('error'))showError(ERRORS[params.get('error')] || "Sign-in didn't work. Please try again.");
    }
  } catch(error) {
    showError(error.message || 'Unable to check your account. Please try again.');
    document.getElementById('checking-text').textContent='Your account could not be checked.';
    document.getElementById('session-retry').hidden=false;
  }
}
document.getElementById('session-retry').onclick=initialize;
window.addEventListener('pageshow',event=>{if(event.persisted)initialize();});
initialize();
