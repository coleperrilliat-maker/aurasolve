import {accessError} from "../shared/access.js";
import {API_BASE} from "../shared/config.js";

// Each install asks the server for its own signed token once and keeps it in
// extension-only storage. No shared key ships inside the extension.
const TOKEN_KEY = "installToken";
let cachedToken = null;
async function storedToken() {
  if (cachedToken) return cachedToken;
  try { cachedToken = (await chrome.storage.local.get(TOKEN_KEY))[TOKEN_KEY] || null; } catch {}
  return cachedToken;
}
async function saveToken(token) {
  cachedToken = token;
  try { if (token) await chrome.storage.local.set({[TOKEN_KEY]: token}); else await chrome.storage.local.remove(TOKEN_KEY); } catch {}
}
async function installToken(signal) {
  const existing = await storedToken();
  if (existing) return existing;
  const response = await fetch(`${API_BASE}/api/v1/install`, {method: "POST", signal, headers: {"Content-Type": "application/json"}, body: "{}"});
  const data = await response.json().catch(() => ({}));
  if (!response.ok || typeof data.token !== "string") throw new Error(data.error || "AuraSolve could not connect to its server. Try again in a minute.");
  await saveToken(data.token);
  return data.token;
}
// The account session (after email sign-in) is separate from the install token.
const SESSION_KEY = "auraSession";
async function storedSession() {
  try { return (await chrome.storage.local.get(SESSION_KEY))[SESSION_KEY] || null; } catch { return null; }
}
async function callApi(path, body, signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await installToken(signal);
    const session = await storedSession();
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      signal,
      headers: {"Content-Type": "application/json", "Authorization": `Bearer ${token}`, ...(session ? {"X-AuraSolve-Session": session} : {})},
      body: JSON.stringify(body),
    });
    if (response.status === 401 && attempt === 0) { await saveToken(null); continue; }
    return response;
  }
}

export async function solve(snapshot, mode, settings, signal) {
  const response = await callApi("/api/v1/solve", {
    mode,
    snapshot,
    model: settings.model || undefined,
    effort: settings.effort || undefined,
  }, signal);

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (data.code === 'paywall') accessCache = null;
    const code = response.status;
    throw Object.assign(new Error(
      data.error ||
        (code === 401
          ? "AuraSolve could not reach the server. Check your extension config."
          : code === 429
            ? "AuraSolve is busy. Wait a moment and try again."
            : `AuraSolve request failed (${code}). Nothing was submitted.`),
    ), {code: data.code});
  }

  if (!data.solution) throw new Error("AuraSolve returned an empty answer.");
  return data.solution;
}

export async function ask(messages, image, solve, signal, effort) {
  const response = await callApi("/api/v1/ask", {messages, image: image || undefined, solve: Boolean(solve), ...(effort ? {effort} : {})}, signal);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { if (data.code === 'paywall') accessCache = null; throw Object.assign(new Error(data.error || (response.status === 429 ? "AuraSolve is busy. Wait a moment and try again." : `AuraSolve request failed (${response.status}).`)), {code: data.code}); }
  if (!data.reply) throw new Error("AuraSolve returned an empty reply.");
  return data.reply;
}

export async function quizAnswer(questions, signal, {strong = false} = {}) {
  const response = await callApi("/api/v1/quiz", {questions, strong: Boolean(strong)}, signal);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { if (data.code === 'paywall') accessCache = null; throw Object.assign(new Error(data.error || (response.status === 429 ? "AuraSolve is busy. Wait a moment and try again." : `AuraSolve request failed (${response.status}).`)), {code: data.code}); }
  return data.answers || [];
}

export async function formAnswer(question, signal) {
  const response = await callApi("/api/v1/form", question, signal);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { if (data.code === 'paywall') accessCache = null; throw Object.assign(new Error(data.error || (response.status === 429 ? "AuraSolve is busy. Wait a moment and try again." : `AuraSolve request failed (${response.status}).`)), {code: data.code}); }
  return data.answer;
}

async function accountCall(path, body = {}) {
  const response = await callApi(path, body, AbortSignal.timeout(12000));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || `AuraSolve request failed (${response.status}).`), {status: response.status, code: data.code, paid: data.paid});
  return data;
}
export async function plans() {
  const response = await fetch(`${API_BASE}/api/v1/plans`);
  if (!response.ok) throw new Error("Plans couldn't load. Try again in a minute.");
  return response.json();
}
let accessCache = null;
export function clearAccessCache() {
  accessCache = null;
}
export async function account() {
  const session = await storedSession();
  if (!session) { accessCache = null; return {signedIn: false}; }
  const data = await accountCall("/api/v1/account");
  if (typeof data.signedIn !== 'boolean' || (data.signedIn && typeof data.paywall !== 'boolean')) throw new Error("Unable to check your account. Try again.");
  // A response for a previous account must never unlock the current one.
  if (session !== await storedSession()) return account();
  if (!data.signedIn) await chrome.storage.local.remove(SESSION_KEY);
  accessCache = {session, data, at: Date.now()};
  return data;
}
export async function requireAccess() {
  const session = await storedSession();
  const data = !session ? {signedIn: false} : accessCache?.session === session && Date.now() - accessCache.at < 30000 ? accessCache.data : await account();
  const error = accessError(data);
  if (error) throw error;
  return data;
}
export const startSignIn = email => accountCall("/api/v1/auth/start", {email});
export async function finishSignIn(challenge, code) {
  const data = await accountCall("/api/v1/auth/verify", {challenge, code});
  await chrome.storage.local.set({[SESSION_KEY]: data.session});
  return data.account;
}
export async function signOut() {
  accessCache = null;
  await chrome.storage.local.remove(SESSION_KEY);
}
export async function redeemLogin(handoff, verifier) {
  const data = await accountCall("/api/v1/auth/redeem", {handoff, verifier});
  await chrome.storage.local.set({[SESSION_KEY]: data.session});
  return data.account;
}
export const checkoutUrl = plan => accountCall("/api/v1/checkout", {plan}).then(data => data.url);
export const siteLookup = host => accountCall("/api/v1/sites/lookup", {host}).then(data => Array.isArray(data.recipes) ? data.recipes : []);
export const siteReport = (host, recipe, ok) => accountCall("/api/v1/sites/learn", {host, recipe, ok});
export const portalUrl = () => accountCall("/api/v1/portal").then(data => data.url);

export async function checkBackend(signal) {
  const response = await fetch(`${API_BASE}/api/v1/health`, {signal});
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error("AuraSolve server is unavailable.");
  return data;
}
