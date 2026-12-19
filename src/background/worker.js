import {PROTECTED_ACTIONS} from '../shared/access.js';
import {assignmentKey,decidePlayer} from '../shared/player-state.js';
import {expectedPage} from '../shared/pilot-engine.js';
import {fieldValue} from '../shared/solution.js';
import {statementMatches, HONOR_STATEMENT} from "../shared/policy.js";
import {account, checkBackend, checkoutUrl, clearAccessCache, solve, ask, formAnswer, quizAnswer, redeemLogin, requireAccess} from "./api.js";
import {editorBridge} from './editors.js';
import {awaitSelection, placeClick, trustedClick, trustedDrag, withDebugger} from './trusted-click.js';
import {frameCall} from './frame-call.js';
import {cropBox} from '../shared/capture.js';
import {API_BASE, DEFAULT_MODEL} from '../shared/config.js';
import {OVERLAY_KEY, readOverlay, writeOverlay} from '../shared/overlay.js';
import {commandPrompt, localSteps, parseModelSteps, stepLabel} from '../shared/command.js';
const plans = new Map(), jobs = new Map(), revisions = new Map(), regionWaits = new Map(), regionImages = new Map();
const REGION_PROMPT = `Solve the question in this screenshot. Reply in exactly this shape and nothing else:
Fill:
A
x = 5 - 7
Steps:
- one short step
- one short step
Fill lists only what to enter. If the correct choice is "A) x = 5 - 7", the first Fill line is just A and the next line is x = 5 - 7. Use one Fill line per box. Steps are 2 to 5 short sentences.`;
const storageReady = (chrome.storage.local.setAccessLevel?.({accessLevel:"TRUSTED_CONTEXTS"}) || Promise.resolve()).then(async()=>{
  const {settings={}}=await chrome.storage.local.get("settings");
  if(!settings.modelUpgrade5){
    const legacy=!settings.model || /^gpt-4(\.1|o)(-mini)?$/.test(settings.model);
    await chrome.storage.local.set({settings:{...settings,model:legacy?DEFAULT_MODEL:settings.model,effort:settings.effort || 'medium',modelUpgrade5:true}});
  }
}).catch(()=>{});
const rev = id => revisions.get(id) || 0;
const QUESTION_BUDGET = 500;
const QUESTION_KEY = 'aura-q';
const BUSY = 'AuraSolve is busy. Try again later.';
let budgetChain = Promise.resolve();
function reserveQuestions(count) {
  const amount = Math.max(1, Math.floor(Number(count) || 1));
  const run = budgetChain.then(async () => {
    const today = new Date().toISOString().slice(0, 10);
    const stored = await chrome.storage.local.get(QUESTION_KEY);
    const current = stored[QUESTION_KEY]?.day === today ? Number(stored[QUESTION_KEY].count) || 0 : 0;
    if (current + amount > QUESTION_BUDGET) throw new Error(BUSY);
    await chrome.storage.local.set({[QUESTION_KEY]: {day: today, count: current + amount}});
  });
  budgetChain = run.then(() => {}, () => {});
  return run;
}
const HIGHLIGHT_FILES = ['src/content/canvas-mc.js', 'src/content/gforms-solver.js', 'src/content/bootstrap.js'];
async function collect(tabId, preferred = null) {
  const gather = async () => {
    await chrome.scripting.executeScript({target:{tabId,allFrames:true},world:'MAIN',func:editorBridge,args:[{op:'discover'}]}).catch(()=>{});
    const results = await chrome.scripting.executeScript({target:{tabId,allFrames:true},func:async()=>{
      try { await globalThis.__auraReady; return globalThis.__aura?.snapshot() || null; } catch { return null; }
    }});
    return (results || []).filter(r=>r.result).map(r=>({...r.result,frameId:r.frameId,documentId:r.documentId}));
  };
  let frames = await gather();
  if (!frames.length) {
    await chrome.scripting.executeScript({target:{tabId,allFrames:true},files:HIGHLIGHT_FILES}).catch(()=>{});
    frames = await gather();
  }
  if (!frames.length) throw new Error("Reload this page and open AuraSolve again.");
  let top = frames.find(f=>f.frameId===0);
  if (!top) {
    const tab = await chrome.tabs.get(tabId).catch(()=>null);
    top = {frameId:0, documentId:null, url:tab?.url || frames[0].url || '', context:tab?.title || '', controls:{}};
  }
  const found = frames.filter(f=>f.question);
  const known = found.filter(f=>!f.fallback);
  const candidates = known.length ? known : found;
  const matchPreferred = list => preferred && list.find(f =>
    (preferred.documentId && f.documentId === preferred.documentId) ||
    (preferred.frameId != null && f.frameId === preferred.frameId));
  const picked = matchPreferred(candidates) || matchPreferred(found);
  const focused = candidates.filter(f=>f.selected && f.selectionSource!=='automatic');
  let options = picked ? [picked] : (focused.length === 1 ? focused : candidates);
  // Several guessed containers (e.g. a sidebar form and the question frame): use the one with the most answer controls.
  if (options.length > 1 && !known.length) options = [options.reduce((a,b)=>(b.fields.length-a.fields.length || b.question.length-a.question.length)>0?b:a)];
  if (options.length !== 1) throw new Error(options.length ? "Several questions were found. Click an answer field in the question you want." : "No supported question container was found. This page needs a site adapter; try the included practice lab.");
  return {top,question:options[0],frames,contexts:frames.map(f=>f.context)};
}
const veil = (tabId, hidden) => chrome.scripting.executeScript({target:{tabId,allFrames:true},func:hidden=>globalThis.__auraVeil?.(hidden),args:[hidden]}).catch(()=>{});
async function screenshot(tabId, question) {
  const {windowId,active} = await chrome.tabs.get(tabId);
  if(!active)throw new Error("Keep the question tab active so AuraSolve can read its image.");
  await veil(tabId,true);
  let shot;
  try { await new Promise(resolve=>setTimeout(resolve,80)); shot = await chrome.tabs.captureVisibleTab(windowId,{format:"png"}); }
  finally { await veil(tabId,false); }
  const [activeTab] = await chrome.tabs.query({active:true,windowId});
  if (activeTab?.id !== tabId) throw new Error("The active tab changed during capture. Return to the question and retry.");
  const bitmap = await createImageBitmap(await (await fetch(shot)).blob());
  let sx = 0, sy = 0, sw = bitmap.width, sh = bitmap.height;
  // Image questions are cropped only in the top frame; iframe-local rects do not match viewport coordinates.
  // Text questions keep the full tab; an input box is not a safe crop.
  const canCrop = question.imageBased && (question.frameId == null || question.frameId === 0);
  const box = canCrop ? cropBox(bitmap, question.rect, question.devicePixelRatio) : null;
  if (box) ({sx, sy, sw, sh} = box);
  const fit = Math.min(1, 2048 / sw, 2048 / sh);
  const canvas = new OffscreenCanvas(Math.round(sw * fit), Math.round(sh * fit));
  canvas.getContext("2d").drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({type:"image/jpeg",quality:.92})).arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(binary)}`;
}
async function consent() {}
function cancel(tabId) {
  revisions.set(tabId,rev(tabId)+1);
  jobs.get(tabId)?.abort(); jobs.delete(tabId);
  for (const [id,p] of plans) if (p.tabId===tabId) plans.delete(id);
}
function controlDocument(state, kind) {
  const frames = state.frames || [state.question,state.top];
  let available = frames.filter(frame=>(frame.controls?.[kind] || 0)>0);
  const label=kind==='submit'?'Check answer':kind==='next'?'Next':kind;
  if (kind==='next' && available.length>1) {
    const top=available.find(frame=>frame.frameId===0);
    available=[top || available[0]];
  }
  if (!available.length || (kind!=='submit' && kind!=='next' && (available.length!==1 || available[0].controls[kind]!==1)) || ((kind==='submit' || kind==='next') && available.length!==1))
    throw new Error(`Could not identify exactly one ${label} button. Your answer and explanation are still available.`);
  return available[0].documentId;
}
async function pageFeedback(tabId,state) {
  const outcomes = [];
  for (const documentId of new Set((state.frames || [state.question,state.top]).map(frame=>frame?.documentId).filter(Boolean))) outcomes.push(await frameCall(tabId,documentId,'feedback'));
  const dialogs=outcomes.filter(o=>o.modal);
  const candidates=dialogs.length?dialogs:outcomes;
  return candidates.find(o=>o.state==='incorrect') || candidates.find(o=>o.state==='correct') || {state:'unknown',text:''};
}
async function fillPlan(tabId, plan, requireComplete = false) {
  const actions = plan.solution?.actions || [];
  const fields = plan.fields || [];
  const needsTrusted = actions.some(a =>
    a.kind === 'drag' ||
    (a.kind === 'select' && fields.some(f => f.id === a.target && f.adapter === 'dojo-select')),
  );
  const run = () => frameCall(tabId, plan.documentId, 'execute', {...plan, submit: false, requireComplete});
  if (!needsTrusted || !chrome.debugger?.attach) return run();
  plan.frameReportsCache = await frameReports(tabId).catch(() => null);
  try {
    return await withDebugger(tabId, run);
  } finally {
    delete plan.frameReportsCache;
  }
}
function footerNext(op, only='') {
  try {
    const clean = value => String(value || '').replace(/\s+/g,' ').trim();
    const buttonText = value => clean(String(value || '').replace(/[\u200B-\u200D\uFEFF\uE000-\uF8FF]/g,'').replace(/\s*[›>»→]+\s*$/,''));
    const blocked = text => /\b(?:submit|finish|turn in)\s+(?:assignment|homework|test|quiz|exam)\b/i.test(text) || /^save best score$/i.test(text);
    const classify = label => {
      const text = buttonText(label);
      if (!text || blocked(text)) return '';
      if (text.length<=80 && /\bfinal\s+check\b/i.test(text) && !/\b(?:assignment|homework|test|quiz|exam)\b/i.test(text)) return 'final';
      // MyLab's red footer control uses all of these labels across players.
      if (/^(?:check(?:\s+my)?\s+answer|check|submit(?:\s+answer)?)$/i.test(text)) return 'check';
      if (/^next(?:\s+(?:question|problem))?$/i.test(text)) return 'next';
      return '';
    };
    const kindOf = el => {
      const bits = [el.innerText, el.value, el.getAttribute?.('aria-label'), el.getAttribute?.('title')];
      for (const child of el.querySelectorAll?.(':scope > span, :scope > div') || []) bits.push(child.innerText);
      const labels = bits.map(buttonText).filter(Boolean);
      if (labels.some(blocked)) return '';
      let kind = '';
      for (const text of labels) {
        const next = classify(text);
        if (next === 'final') return 'final';
        if (next && !kind) kind = next;
      }
      return kind;
    };
    const redOf = color => {
      const match = String(color || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
      if (!match) return 0;
      const r = Number(match[1]), g = Number(match[2]), b = Number(match[3]);
      // MyLab's primary footer button is vividly red; grey/blue/white score near 0.
      return r - Math.max(g, b) + Math.max(0, r - 140) / 4;
    };
    const nodes = [];
    const visit = root => {
      if (!root?.querySelectorAll) return;
      nodes.push(...root.querySelectorAll('button,a,input,[role="button"],div,span'));
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
    };
    if (op==='nudge') {
      const active = document.activeElement;
      if (active && active!==document.body) {
        active.dispatchEvent(new FocusEvent('focusout', {bubbles:true}));
        active.blur?.();
      }
      return {count:0, clicked:false, nudged:true};
    }
    visit(document);
    const candidates = [];
    const seen = new Set();
    let disabledCheck = false;
    for (const el of nodes) {
      let target = el;
      if (!el.matches?.('button,a,input,[role="button"]')) {
        const host = el.closest?.('button,a,input,[role="button"]');
        if (!host) continue;
        target = host;
      }
      if (seen.has(target)) continue;
      seen.add(target);
      if (target.closest('[hidden],[aria-hidden="true"]')) continue;
      let kind = kindOf(target) || kindOf(el);
      const rect = target.getBoundingClientRect();
      if (rect.width<40 || rect.height<22 || rect.width>360 || rect.height>96) continue;
      // On tests the only "Submit" sits in the top bar and hands in the whole
      // test. The per-question control is always in the lower part of the page.
      if (kind==='check' && rect.top < (globalThis.innerHeight || 800) * 0.3) continue;
      const style = getComputedStyle(target);
      if (style.display==='none' || style.visibility==='hidden' || style.pointerEvents==='none' || Number(style.opacity)===0) continue;
      const red = Math.max(redOf(style.backgroundColor), redOf(style.backgroundImage?.includes?.('rgb') ? '' : style.backgroundColor));
      const dialog = Boolean(target.closest?.('[role="dialog"],[role="alertdialog"],.dijitDialog,.feedbackDialog,.xlDialogButtonContainer'));
      // Unknown short labels on a clearly red footer button still count. MyLab
      // renames that control often; color is the reliable signal.
      if (!kind && red>35 && rect.bottom > (globalThis.innerHeight || 800) * 0.55) {
        const bits = [target.innerText, target.value, target.getAttribute?.('aria-label'), target.getAttribute?.('title')].map(buttonText).filter(Boolean);
        if (bits.some(blocked)) continue;
        if (bits.some(text => /^(cancel|clear|help|hint|ok|okay|yes|no|close|back)$/i.test(text))) continue;
        if (bits.length && bits.every(text => text.length <= 40)) kind = 'check';
      }
      if (!kind) continue;
      if (target.disabled || target.getAttribute('aria-disabled')==='true' || target.classList?.contains('disabled')) {
        if ((kind==='check' || kind==='final') && target.getClientRects().length) disabledCheck = true;
        continue;
      }
      if (only && kind!==only) continue;
      candidates.push({el:target, kind, dialog, area:rect.width*rect.height, bottom:rect.bottom, right:rect.right, red});
    }
    const page = candidates.filter(item=>!item.dialog);
    const visible = page.length ? page : candidates;
    // Always prefer the red button. Label only breaks ties and filters junk.
    const checks = visible.filter(item=>item.kind==='final' || item.kind==='check');
    const base = checks.length ? checks : visible;
    const vivid = base.filter(item=>item.red>25);
    const pool = vivid.length ? vivid : base;
    const ranked = pool.slice().sort((a,b)=>b.red-a.red || ((b.kind==='final')-(a.kind==='final')) || b.bottom-a.bottom || b.right-a.right || a.area-b.area);
    const best = ranked[0];
    const hasFinal = visible.some(item=>item.kind==='final');
    const hasNext = visible.some(item=>item.kind==='next');
    if (!best) return {count:0, clicked:false, red:0, bottom:0, kind:'', hasFinal, hasNext, disabledCheck};
    const found = {count:ranked.length, clicked:false, red:best.red, bottom:best.bottom, right:best.right, kind:best.kind, hasFinal, hasNext, disabledCheck};
    if (op!=='press') return found;
    best.el.click();
    return {...found, clicked:true};
  } catch { return {count:0, clicked:false, red:0, bottom:0, kind:'', hasFinal:false, hasNext:false}; }
}
// Last line of defence: Pearson asks before handing in an assignment. If that
// question is on screen, press Cancel (never Submit) and report it.
function cancelHandIn() {
  try {
    const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
    const dialogs = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],.dijitDialog,.modal,dialog,[class*="dialog" i],[class*="modal" i]')]
      .filter(el => el.getClientRects().length && /submit your (?:assignment|test|quiz|homework)|not completed your (?:assignment|test)|unanswered questions/i.test(clean(el.innerText)));
    for (const dialog of dialogs) {
      const buttons = [...dialog.querySelectorAll('button,[role="button"],input[type="button"],a')];
      const cancel = buttons.find(el => /^(cancel|no|close|go back|return)$/i.test(clean(el.innerText || el.value || el.getAttribute('aria-label'))))
        || buttons.find(el => /close/i.test(el.getAttribute('aria-label') || el.title || ''));
      if (cancel) { cancel.click(); return {found: true, cancelled: true}; }
      return {found: true, cancelled: false};
    }
    return {found: false};
  } catch { return {found: false}; }
}
async function guardHandIn(tabId) {
  const pause = ms => new Promise(resolve=>setTimeout(resolve, globalThis.__AURA_INSTANT__ ? 0 : ms));
  for (let attempt=0; attempt<(globalThis.__AURA_INSTANT__ ? 1 : 4); attempt++) {
    const frames = await chrome.scripting.executeScript({target:{tabId, allFrames:true}, func:cancelHandIn}).catch(()=>[]);
    const hit = frames.find(frame=>frame.result?.found);
    if (hit) {
      throw Object.assign(new Error(hit.result.cancelled
        ? 'AutoPilot stopped: that button would have handed in your whole assignment, so it pressed Cancel. Nothing was submitted.'
        : 'AutoPilot stopped: Pearson is asking to hand in your whole assignment. Press Cancel on that box. Nothing else was clicked.'), {submission:'not_sent'});
    }
    await pause(150);
  }
}
// Pearson enables Check answer a moment after the answer registers. While a
// greyed-out Check answer is on the page, wait for it rather than pressing Next,
// which would skip the check.
async function clickFooterNext(tabId, generation, only='') {
  let best = null, waitingForCheck = false;
  const weight = kind => kind==='final' ? 2 : kind==='check' ? 1 : 0;
  const pause = ms => new Promise(resolve=>setTimeout(resolve, globalThis.__AURA_INSTANT__ ? 0 : ms));
  for (let attempt=0; attempt<30; attempt++) {
    if (generation != null && rev(tabId) !== generation) throw new Error('Stopped.');
    let listed = [];
    try { listed = await chrome.scripting.executeScript({target:{tabId, allFrames:true}, func:footerNext, args:['locate', only]}); }
    catch { listed = []; }
    waitingForCheck = !only && listed.some(frame=>frame.result?.disabledCheck);
    // Red wins. Final Check / Check / Submit beat Next only when redness ties.
    const ranked = listed.filter(frame=>frame.result?.count>0).sort((a,b)=>(b.result.red-a.result.red) || (weight(b.result.kind)-weight(a.result.kind)) || (b.result.bottom-a.result.bottom));
    best = ranked[0] || null;
    if (best && (best.result.kind!=='next' || !waitingForCheck)) break;
    best = null;
    if (!waitingForCheck && attempt>=7) break;
    if (waitingForCheck && attempt===10) {
      await chrome.scripting.executeScript({target:{tabId, allFrames:true}, func:footerNext, args:['nudge']}).catch(()=>{});
    }
    await pause(200);
  }
  if (!best) return {clicked:false, disabledCheck:waitingForCheck};
  if (generation != null && rev(tabId) !== generation) throw new Error('Stopped.');
  try {
    const pressed = await chrome.scripting.executeScript({target:{tabId, frameIds:[best.frameId]}, func:footerNext, args:['press', only]});
    if (!pressed[0]?.result?.clicked) return {clicked:false};
    await guardHandIn(tabId);
    return {clicked:true, kind:pressed[0].result.kind || best.result.kind || 'next'};
  } catch (error) {
    if (!error.submission) error.submission = 'unknown';
    throw error;
  }
}
async function clickNextAfterFinalCheck(tabId, generation) {
  for (let attempt=0; attempt<10; attempt++) {
    if (generation != null && rev(tabId) !== generation) throw new Error('Stopped.');
    let listed = [];
    try { listed = await chrome.scripting.executeScript({target:{tabId, allFrames:true}, func:footerNext, args:['locate']}); }
    catch { listed = []; }
    const results = listed.map(frame=>frame.result).filter(Boolean);
    const finalUp = results.some(result=>result.hasFinal);
    const nextUp = results.some(result=>result.hasNext);
    if ((!finalUp || attempt===9) && nextUp) return clickFooterNext(tabId, generation, 'next');
    if (!finalUp && !nextUp) return {clicked:false};
    if (attempt<9) await new Promise(resolve=>setTimeout(resolve, globalThis.__AURA_INSTANT__ ? 0 : 200));
  }
  return {clicked:false};
}
async function offerIncorrectRetry(tabId, plan) {
  const pauses = globalThis.__AURA_INSTANT__ ? 1 : 12;
  let open = false;
  for (let attempt = 0; attempt < pauses; attempt++) {
    if (plan.generation !== rev(tabId)) throw new Error('Stopped.');
    const state = await collect(tabId);
    if (state.question?.hash && state.question.hash !== plan.hash) return {asked:false};
    let sawIncorrect = false, sawCorrect = false;
    try {
      const outcome = await pageFeedback(tabId, state);
      if (outcome.state === 'incorrect' && (outcome.modal || outcome.dismissible)) sawIncorrect = true;
      if (outcome.state === 'correct') sawCorrect = true;
    } catch {}
    for (const documentId of new Set((state.frames || [state.question, state.top]).map(frame => frame.documentId).filter(Boolean))) {
      try {
        if ((await frameCall(tabId, documentId, 'incorrectNotice'))?.open) sawIncorrect = true;
      } catch {}
    }
    if (sawIncorrect) { open = true; break; }
    if (sawCorrect) return {asked:false};
    if (attempt < pauses - 1) await new Promise(resolve => setTimeout(resolve, globalThis.__AURA_INSTANT__ ? 0 : 250));
  }
  if (!open) return {asked:false};
  const state = await collect(tabId);
  let answer;
  try { answer = await frameCall(tabId, state.top.documentId, 'askRetry'); }
  catch (error) { return {asked:false, error:error.message}; }
  if (!answer?.yes) return {asked:true, retried:false};
  let clicked = false;
  for (const documentId of new Set((state.frames || [state.question, state.top]).map(frame => frame.documentId).filter(Boolean))) {
    try {
      if ((await frameCall(tabId, documentId, 'dismissFeedback'))?.clicked) { clicked = true; break; }
    } catch {}
  }
  if (!clicked) throw Object.assign(new Error('You chose to try again, but the OK button was not clicked.'), {submission:'unknown'});
  return {asked:true, retried:true, clicked:true};
}
// Pearson ignores a script click on some answer menus, so their choices are
// never created. Open each one once with a real click, read it, and close it.
async function revealLazyMenus(tabId, documentId) {
  if (!chrome.debugger?.attach) return;
  const call=(op, extra={})=>chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},world:'MAIN',func:editorBridge,args:[{op,...extra}]});
  const listed=await call('lazyMenus').catch(()=>null);
  const menus=listed?.[0]?.result || [];
  if(!Array.isArray(menus) || !menus.length)return;
  const frameId=listed[0].frameId;
  const pause=()=>new Promise(resolve=>setTimeout(resolve, globalThis.__AURA_INSTANT__ ? 0 : 20));
  await withDebugger(tabId, async ()=>{
    const reports=await frameReports(tabId);
    for(const menu of menus.slice(0,8)){
      const point=placeClick(reports, frameId, {x:menu.x,y:menu.y}, menu.href);
      if(!point)continue;
      await trustedClick(tabId, point.x, point.y);
      let read=null;
      for(let attempt=0;attempt<35;attempt++){
        read=(await call('readMenu',{key:menu.key}))?.[0]?.result;
        if(read?.count)break;
        await pause();
      }
      if(read?.open)await trustedClick(tabId, point.x, point.y);
    }
  }).catch(()=>{});
}
async function prepareAnswers(tabId,state,activate=true,preferred=null) {
  if(activate)await frameCall(tabId,state.question.documentId,'prepareField');
  await chrome.scripting.executeScript({target:{tabId,documentIds:[state.question.documentId]},world:'MAIN',func:editorBridge,args:[{op:'prepare'}]});
  if(activate)await revealLazyMenus(tabId,state.question.documentId);
  return collect(tabId,preferred);
}
async function submitPlan(tabId,plan,state) {
  let submission='not_sent';
  try {
    // Fill first, exactly as the Fill button does. Pearson enables Check answer
    // in response to input/change events, so resolve that button afterwards.
    if ((await pageFeedback(tabId,state)).modal) throw new Error('This question already has feedback. Move to a fresh question.');
    const result = await fillPlan(tabId,plan,true);
    if (plan.generation!==rev(tabId)) throw new Error('Stopped.');
    let fresh,documentId,advance;
    for(let attempt=0;attempt<20;attempt++){
      if(plan.generation!==rev(tabId))throw new Error('Stopped.');
      fresh=await collect(tabId);
      const sameQuestion=fresh.question.hash===plan.hash || (plan.promptHash && fresh.question.promptHash===plan.promptHash);
      if(fresh.top.url!==plan.topUrl || fresh.question.documentId!==plan.documentId || !sameQuestion)throw new Error('The question changed. Review the filled answer manually.');
      const frames=fresh.frames || [fresh.question,fresh.top];
      const submit=frames.reduce((sum,frame)=>sum+(frame.controls?.submit || 0),0);
      const submitPresent=frames.reduce((sum,frame)=>sum+(frame.controls?.submitPresent || 0),0);
      const next=frames.reduce((sum,frame)=>sum+(frame.controls?.next || 0),0);
      // Practice players enable Check answer after the fill. A pre-test has no
      // Check answer; its lower-right Next advances the question. The top Submit
      // button is the assignment hand-in and is never used here.
      if(submit>0){advance='submit';documentId=controlDocument(fresh,'submit');break;}
      if(submitPresent===0 && next>0){advance='next';documentId=controlDocument(fresh,'next');break;}
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    if(!documentId)throw new Error('Answers were filled, but neither Check answer nor Next became available. The assignment Submit button was not clicked.');
    await consent(tabId,fresh);
    if (plan.generation!==rev(tabId)) throw new Error('Stopped.');
    // Once dispatched, a lost reply cannot prove that the click did not happen.
    submission='unknown';
    const clicked=await frameCall(tabId,documentId,'clickControl',advance);
    if(!clicked?.clicked)throw new Error(advance==='next'?'Next did not confirm its click. Resume from the current question.':'Check answer did not confirm its click. Resume to check page feedback.');
    return {...result,submitted:true};
  } catch(error) {
    error.submission=submission;
    throw error;
  }
}
async function resolveTab(message, sender) {
  if (sender.tab?.id != null) {
    if (sender.frameId !== 0 && !["prepareField","solve","apply"].includes(message.type)) throw new Error("Open AuraSolve on a web page first.");
    if (sender.frameId !== 0 && message.type === "solve" && message.mode !== "field") throw new Error("Open this mode from the extension panel.");
    return sender.tab.id;
  }
  const tab=Number.isInteger(message.pilotTabId)?await chrome.tabs.get(message.pilotTabId):(await chrome.tabs.query({active:true,currentWindow:true}))[0];
  if (!tab?.id) throw new Error("Open a practice page first.");
  await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},files:["src/content/bootstrap.js"]});
  return tab.id;
}
async function activePilotTab(tabId){
  if(!(await chrome.tabs.get(tabId)).active)throw new Error('Return to the AutoPilot question tab and resume.');
}
async function playerView(tabId,state){
  const players=state.frames.filter(f=>f.player);
  const progressFrame=players.find(f=>f.player.progress.current && f.player.progress.questions.length) || players.find(f=>f.player.progress.current) || state.question;
  const controls={submit:0,submitPresent:0,continue:0,next:0,similar:0};
  for(const frame of players)for(const kind of Object.keys(controls))controls[kind]+=frame.player.controls[kind] || 0;
  const feedback=await pageFeedback(tabId,state);
  return {tabId,assignment:assignmentKey(state.top.url),documentId:state.question.documentId,url:state.question.url,
    hash:state.question.hash,promptHash:state.question.promptHash,fields:state.question.fields,
    progress:progressFrame.player?.progress || {current:null,part:null,status:'unknown',questions:[]},controls,feedback,
    incompleteWarning:players.some(f=>f.player.incompleteWarning)};
}
function requireExpected(view,expected){
  if(!expected || JSON.stringify(expectedPage(view))!==JSON.stringify(expected))throw new Error('The question changed. Resume from the current page.');
}
async function pilotAction(tabId,state,view,message){
  const generation=rev(tabId);
  const perform=async(documentId,method,payload)=>{
    const saved=await chrome.storage.session.get(`pilotRun:${tabId}`);
    if(rev(tabId)!==generation || saved[`pilotRun:${tabId}`]?.id!==message.pilotRunId)throw new Error('Stopped.');
    return frameCall(tabId,documentId,method,payload);
  };
  requireExpected(view,message.expected);
  const allowed=decidePlayer(view), action=message.action;
  if(allowed.kind!==action?.kind || allowed.number!==action.number)throw new Error('The page is no longer ready for that step. Resume AutoPilot.');
  await consent(tabId,state);await activePilotTab(tabId);
  if(['stay','dismiss'].includes(action.kind)){
    for(const frame of state.frames){
      const result=await perform(frame.documentId,action.kind==='stay'?'stayOnIncompleteQuestion':'dismissFeedback');
      if(result.stayed || result.clicked)return result;
    }
    throw new Error('The feedback dialog could not be closed. Review it and resume.');
  }
  if(action.kind==='question'){
    const frame=state.frames.find(f=>f.player?.progress.current===view.progress.current && f.player.progress.questions.some(q=>q.number===action.number));
    if(!frame)throw new Error('The question list changed. Resume from the current page.');
    return perform(frame.documentId,'navigateQuestion',action.number);
  }
  if(['continue','similar','next'].includes(action.kind))return perform(controlDocument(state,action.kind),'clickControl',action.kind);
  throw new Error('This step does not need a page action.');
}
async function frameReports(tabId) {
  const results=await chrome.scripting.executeScript({target:{tabId,allFrames:true},func:()=>{
    try {
      return {href:location.href,iframes:[...document.querySelectorAll('iframe')].map(frame=>{
        const rect=frame.getBoundingClientRect();
        let childHref='';
        try { childHref=frame.contentWindow?.location?.href || ''; } catch {}
        return {id:frame.id || '',name:frame.name || '',src:frame.src || '',childHref,left:rect.left+frame.clientLeft,top:rect.top+frame.clientTop};
      })};
    } catch { return {href:'',iframes:[]}; }
  }});
  return results.filter(item=>item.result).map(item=>({frameId:item.frameId,href:item.result.href,iframes:item.result.iframes}));
}
async function fillReason(tabId, plan, field, value) {
  if (!chrome.debugger?.attach) return null;
  const call=(op, extra={})=>chrome.scripting.executeScript({target:{tabId,documentIds:[plan.documentId]},world:'MAIN',func:editorBridge,args:[{op,key:field.editorKey,adapter:field.adapter,value,...extra}]});
  const outcome=result=>{
    if (result?.[0]?.error) throw new Error(result[0].error);
    return result?.[0]?.result;
  };
  const probe=outcome(await call('aim', {trust:true}));
  if (!probe?.aimed) return null;
  if (probe.selected && outcome(await call('shown'))?.filled) return {filled:true};
  const name=field.label && field.label!=='Reason' ? `${field.label} (${probe.widgetId || 'dropdown'})` : (probe.widgetId || field.label || 'This dropdown');
  const pause=()=>new Promise(resolve=>setTimeout(resolve, globalThis.__AURA_INSTANT__ ? 0 : 20));
  const place=async aimedResult=>{
    const aimed=outcome(aimedResult);
    const reports=plan.frameReportsCache || await frameReports(tabId);
    const located=placeClick(reports, aimedResult?.[0]?.frameId, {x:aimed.x,y:aimed.y}, aimed.href);
    if (!located) throw new Error(`${name} was found, but the click could not be placed on it.`);
    await trustedClick(tabId, located.x, located.y);
    return aimed;
  };
  return withDebugger(tabId, async ()=>{
    let last=null;
    for (let attempt=0; attempt<2; attempt++) {
      let aimedResult=await call('aim', {trust:true, reopen: attempt>0});
      let aimed=outcome(aimedResult);
      if (aimed?.selected && outcome(await call('shown'))?.filled) return {filled:true};
      if (aimed?.needsOpen) {
        await place(aimedResult);
        let opened=false;
        for (let watch=0; watch<35 && !opened; watch++) {
          await pause();
          aimedResult=await call('aim', {trust:true});
          aimed=outcome(aimedResult);
          if (aimed?.selected && outcome(await call('shown'))?.filled) return {filled:true};
          opened=aimed?.aimed && !aimed.needsOpen && !aimed.pending && Number.isFinite(aimed.x);
        }
        if (!opened) throw new Error(`${name} did not open.`);
      }
      if (!Number.isFinite(aimed?.x) || !Number.isFinite(aimed?.y)) throw new Error(`${name} opened, but that reason was not on it.`);
      await place(aimedResult);
      const confirmed=await awaitSelection(async ()=>outcome(await call('shown')), pause);
      if (confirmed?.filled) return {filled:true};
      last=confirmed;
    }
    throw new Error(last?.error || `${name} did not keep the reason. The box still shows "nothing".`);
  });
}
// The selected area doubles as the question picture. When the page has answer
// boxes, solve them with it and fill them in (Check answer is left to the user).
async function fillFromSelection(tabId, image) {
  const state = await collect(tabId).catch(() => null);
  if (!state?.question?.fields?.length) return null;
  const self = {id: chrome.runtime.id, tab: {id: tabId}, frameId: 0};
  const result = await handle({type: 'solve', mode: 'field', image}, self);
  const {solution} = result;
  if (!solution?.supported || solution.confidence < .85 || !solution.actions?.length) return null;
  let note = '';
  try { await handle({type: 'apply', planId: result.planId, fillOnly: true}, self); }
  catch (error) { note = `Could not fill: ${error.message}`; }
  const card = cardFromSolution(solution, state.question);
  if (note) card.steps = [note, ...card.steps];
  return {reply: card.fills.join('\n'), card};
}
function cardFromSolution(solution, question) {
  const fields = question?.fields || [];
  const actions = solution?.actions || [];
  const fills = [];
  const typed = actions.filter(action => action.kind === 'text' || action.kind === 'select').map(action => String(action.value || '').trim()).filter(Boolean);
  for (const action of actions.filter(item => item.kind === 'radio' || item.kind === 'checkbox')) {
    const label = String(fields.find(field => field.id === action.target)?.label || action.value || '').trim();
    const split = label.match(/^\(?([A-Za-z])\)?[).:\s]+([\s\S]+)$/);
    fills.push(split ? split[1].toUpperCase() : label);
    if (!typed.length && split?.[2]) fills.push(split[2].trim());
  }
  fills.push(...typed);
  if (!fills.length) {
    const answer = String(solution?.answer || '').trim();
    const split = answer.match(/^\(?([A-Za-z])\)?[).:\s]+([\s\S]+)$/);
    if (split) fills.push(split[1].toUpperCase(), split[2].trim());
    else if (answer) fills.push(answer);
  }
  const steps = String(solution?.explanation || '').split(/\n+/).map(line => line.replace(/^\s*(?:[-•*]|\d+[.)])\s+/, '').replace(/\*\*/g, '').trim()).filter(Boolean).slice(0, 6);
  return {fills: [...new Set(fills.filter(Boolean))].slice(0, 8), steps};
}
function pressLabeled(kind) {
  try {
    const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
    const buttonText = value => clean(String(value || '').replace(/[\u200B-\u200D\uFEFF\uE000-\uF8FF]/g, '').replace(/\s*[›>»→]+\s*$/, ''));
    const blocked = text => /\b(?:submit|finish|turn in)\s+(?:assignment|homework|test|quiz|exam)\b/i.test(text) || /^save best score$/i.test(text);
    const patterns = {
      continue: /^(?:continue|next part|continue to next part)$/i,
      dismiss: /^(?:ok|okay)$/i,
      similar: /^(?:similar question|similar exercise|try again)$/i,
    };
    const pattern = patterns[kind];
    if (!pattern) return {clicked: false, count: 0};
    const hits = [];
    for (const el of document.querySelectorAll('button,[role="button"],input[type="button"],a')) {
      if (el.closest('#aurasolve-command,#aurasolve-root,[data-aura-retry]')) continue;
      const labels = [el.innerText, el.value, el.getAttribute('aria-label'), el.getAttribute('title')].map(buttonText).filter(Boolean);
      if (!labels.length || labels.some(blocked) || !labels.some(text => pattern.test(text))) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 24 || rect.height < 16) continue;
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      hits.push(el);
    }
    if (hits.length !== 1) return {clicked: false, count: hits.length};
    hits[0].click();
    return {clicked: true, count: 1};
  } catch { return {clicked: false, count: 0}; }
}
async function pressCommand(tabId, kind) {
  if (kind === 'continue' || kind === 'dismiss' || kind === 'similar') {
    const frames = await chrome.scripting.executeScript({target: {tabId, allFrames: true}, func: pressLabeled, args: [kind]}).catch(() => []);
    const hit = frames.find(frame => frame.result?.clicked);
    if (!hit) return {clicked: false};
    await guardHandIn(tabId);
    return {clicked: true, kind};
  }
  if (kind === 'check') {
    const listed = await chrome.scripting.executeScript({target: {tabId, allFrames: true}, func: footerNext, args: ['locate', '']}).catch(() => []);
    const frames = listed.filter(frame => frame.result?.count > 0 && (frame.result.kind === 'check' || frame.result.kind === 'final'));
    const best = frames.sort((a, b) => (b.result.red - a.result.red) || (b.result.bottom - a.result.bottom))[0];
    if (best?.result?.kind) return clickFooterNext(tabId, rev(tabId), best.result.kind);
    return clickFooterNext(tabId, rev(tabId), 'check');
  }
  return clickFooterNext(tabId, rev(tabId), 'next');
}
async function fillCurrentPage(tabId, sender) {
  await chrome.scripting.executeScript({target: {tabId, allFrames: true}, files: HIGHLIGHT_FILES}).catch(() =>
    chrome.scripting.executeScript({target: {tabId, frameIds: [0]}, files: HIGHLIGHT_FILES}).catch(() => {}));
  let reports = [];
  try {
    reports = await chrome.scripting.executeScript({
      target: {tabId, allFrames: true},
      func: async () => {
        try {
          if (typeof globalThis.__auraFillPage !== 'function') return null;
          return await globalThis.__auraFillPage();
        } catch (error) {
          return {error: error?.message || 'Could not fill this page.'};
        }
      },
    });
  } catch { reports = []; }
  const page = (reports || []).map(frame => frame.result).find(result => result && Number.isFinite(result.filled) && result.total > 0);
  if (page?.filled) {
    const note = page.error ? `Filled ${page.filled} of ${page.total}. ${page.error}` : `Filled ${page.filled} of ${page.total}.`;
    return {filled: page.filled, total: page.total, note};
  }
  if (page && page.filled === 0 && page.error) throw new Error(page.error);
  const solved = await handle({type: 'solve', mode: 'field'}, sender);
  if (!solved?.solution?.supported || !solved.solution.actions?.length || !solved.planId) {
    throw new Error(solved?.solution?.limitation || 'Could not fill this page.');
  }
  const applied = await handle({type: 'apply', planId: solved.planId, fillOnly: true}, sender);
  const filled = applied?.filled || solved.solution.actions.length;
  return {filled, total: 1, note: `Filled ${filled} ${filled === 1 ? 'answer' : 'answers'} on this page.`};
}
async function handle(message,sender) {
  if (sender.id !== chrome.runtime.id) throw new Error("Invalid extension sender.");
  if (message.type === 'startCheckout' || message.type === 'openUpgrade') {
    const sourceTab = sender.tab || (await chrome.tabs.query({active: true, currentWindow: true}).catch(() => []))[0] || null;
    return startCheckout(message.plan || 'weekly', sourceTab);
  }
  if (PROTECTED_ACTIONS.has(message.type)) await requireAccess();
  if (message.type==='writeEditor') {
    const tabId=sender.tab?.id, plan=plans.get(message.planId);
    if (!plan || plan.tabId!==tabId || plan.documentId!==sender.documentId || !['applying','submitting'].includes(plan.state) || plan.generation!==rev(tabId) || Date.now()-plan.created>10*60*1000) throw new Error('The editor request is no longer active.');
    let field = plan.mode === 'field' ? (plan.fields || []).find(f => f.id === message.target) : null;
    if (!field) {
      const state=await collect(tabId);if(plan.mode!=="field")await consent(tabId,state);
      const samePrompt=Boolean(plan.promptHash) && state.question.promptHash===plan.promptHash;
      if (state.top.url!==plan.topUrl || state.question.documentId!==plan.documentId || (state.question.hash!==plan.hash && !samePrompt)) throw new Error('The question changed.');
      field=state.question.fields.find(f=>f.id===message.target);
    }
    const action=plan.solution.actions.find(a=>a.target===message.target);
    if (!field?.editorKey || !action || action.kind!==field.kind || !['mathquill','dojo','dojo-select','dom-select'].includes(field.adapter)) throw new Error('Unsupported editor action.');
    if (plan.generation!==rev(tabId)) throw new Error('Stopped.');
    const value=fieldValue(action.value,field);
    if (field.adapter==='dojo-select') {
      const trusted=await fillReason(tabId, plan, field, value);
      if (trusted) return trusted;
    }
    const result=await chrome.scripting.executeScript({target:{tabId,documentIds:[plan.documentId]},world:'MAIN',func:editorBridge,args:[{op:'write',key:field.editorKey,adapter:field.adapter,value}]});
    const outcome=result?.[0];
    if (outcome?.error) throw new Error(outcome.error);
    if (!outcome?.result?.filled) throw new Error(outcome?.result?.error || 'The editor did not confirm the answer.');
    return result[0].result;
  }
  if (message.type==='trustedDrag') {
    const tabId=sender.tab?.id, plan=plans.get(message.planId);
    if (!plan || plan.tabId!==tabId || plan.documentId!==sender.documentId || !['applying','submitting'].includes(plan.state) || plan.generation!==rev(tabId) || Date.now()-plan.created>10*60*1000) throw new Error('That matching answer expired. Generate a new answer.');
    if (!chrome.debugger?.attach) return {dragged:false, fallback:true};
    const reports=plan.frameReportsCache || await frameReports(tabId);
    const from=placeClick(reports, sender.frameId, message.from, sender.url);
    const to=placeClick(reports, sender.frameId, message.to, sender.url);
    if (!from || !to) throw new Error('The matching tile was found, but the drag could not be placed on it.');
    await withDebugger(tabId, ()=>trustedDrag(tabId, from, to));
    return {dragged:true};
  }
  if (message.type === "settingsStatus") {
    const {settings={}} = await chrome.storage.local.get("settings");
    try {
      const health = await checkBackend(AbortSignal.timeout(8000));
      return {configured:health.keyConfigured !== false,model:settings.model || health.model || DEFAULT_MODEL,service:"AuraSolve Cloud"};
    } catch {
      return {configured:false,model:settings.model || DEFAULT_MODEL,service:"AuraSolve Cloud"};
    }
  }
  if (message.type === "getOverlay") return {settings: await readOverlay()};
  if (message.type === "setOverlay") return {settings: await writeOverlay(message.settings)};
  if (message.type === "highlightStatus") {
    if (sender.tab) throw new Error("Open AuraSolve from its popup.");
    const key = highlightKey(message.tabId);
    return {on: Boolean((await chrome.storage.session.get(key))[key])};
  }
  if (message.type === "setHighlight") {
    if (sender.tab) throw new Error("Turn highlight on from the AuraSolve popup.");
    const tabId = message.tabId;
    const inflight = toggleInFlight.get(tabId);
    if (inflight) await inflight.catch(() => {});
    recentToggles.delete(tabId);
    const on = await setHighlight(tabId, Boolean(message.on));
    return {on};
  }
  if (message.type === "commandStatus") {
    if (sender.tab) throw new Error("Open AuraSolve from its popup.");
    const key = commandKey(message.tabId);
    return {on: Boolean((await chrome.storage.session.get(key))[key])};
  }
  if (message.type === "setCommand") {
    const tabId = sender.tab?.id ?? message.tabId;
    if (tabId == null) throw new Error("Open a page first.");
    if (sender.tab && message.on) throw new Error("Turn the page panel on from the AuraSolve popup.");
    return {on: await setCommand(tabId, Boolean(message.on))};
  }
  if (message.type === "toggleHighlight") {
    const tabId = sender.tab?.id ?? (Number.isInteger(message.tabId) ? message.tabId : null);
    if (tabId == null) throw new Error("Open a page first.");
    try {
      return {on: await toggleHighlight(tabId)};
    } catch (error) {
      if (error?.code === 'paywall' || error?.code === 'signin') {
        promptUpgradeFromCommand(tabId, error).catch(() => {});
      } else {
        flashBadgeError(tabId);
      }
      throw error;
    }
  }
  if (message.type === "startWebLogin") {
    if (sender.tab) throw new Error("Log in from the AuraSolve popup.");
    await startWebLogin();
    return {ok: true};
  }
  // Screenshot and chat work on any page, so they skip the practice-page setup.
  if (message.type === "captureScreen") {
    if (sender.tab) throw new Error("Use the AuraSolve panel to take a screenshot.");
    const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
    if (!tab?.id) throw new Error("Open the page you want solved first.");
    if (/^(chrome|edge|about|chrome-extension):/i.test(tab.url || "")) throw new Error("Chrome doesn't allow screenshots of this page. Open the question's tab and try again.");
    try { return {image:await screenshot(tab.id,{})}; }
    catch (error) { throw new Error(`Could not take a screenshot: ${error.message}`); }
  }
  if (message.type === "highlightHere") {
    const tab = sender.tab;
    if (!tab?.id) return {on: false};
    const stored = (await chrome.storage.session.get(highlightKey(tab.id)))[highlightKey(tab.id)];
    const strip = value => String(value || "").split("#")[0];
    return {on: Boolean(stored) && (stored === true || strip(stored) === strip(tab.url))};
  }
  if (message.type === "commandHere") {
    const tab = sender.tab;
    if (!tab?.id) return {on: false};
    const stored = (await chrome.storage.session.get(commandKey(tab.id)))[commandKey(tab.id)];
    if (!stored) return {on: false};
    if (stored === true) return {on: true};
    try { return {on: new URL(stored).origin === new URL(tab.url || stored).origin}; }
    catch { return {on: false}; }
  }
  if (message.type === "quizPrefetch") {
    if (!sender.tab) throw new Error("Open the quiz first.");
    const questions = Array.isArray(message.questions) ? message.questions.slice(0, 40) : [];
    if (!questions.length) return {answers: []};
    const ready = await Promise.all(questions.map(async question => {
      const sources = Array.isArray(question.images) ? question.images.slice(0, 4) : [];
      const images = (await Promise.all(sources.map(async item => {
        const data = typeof item?.image === "string" && item.image.startsWith("data:image/") ? item.image : await formImage(item?.src, true).catch(() => null);
        return data ? {label: String(item?.label || "Equation"), image: data} : null;
      }))).filter(Boolean);
      return {...question, images};
    }));
    await reserveQuestions(ready.length);
    return {answers: await quizAnswer(ready, AbortSignal.timeout(120000), {strong: Boolean(message.strong)})};
  }
  if (message.type === "formsSolveAll") {
    if (sender.tab) throw new Error("Start AutoPilot from the AuraSolve popup.");
    const tab = Number.isInteger(message.tabId || message.pilotTabId)
      ? await chrome.tabs.get(message.tabId || message.pilotTabId).catch(() => null)
      : null;
    if (!tab?.id || !/^https?:/.test(tab.url || "")) throw new Error("Open the Google Form first.");
    await chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, files: ["src/content/bootstrap.js"]}).catch(() => {});
    await setHighlight(tab.id, true);
    const reports = await chrome.scripting.executeScript({
      target: {tabId: tab.id, allFrames: true},
      func: async () => {
        try {
          await globalThis.__auraReady;
          return await globalThis.__auraForms?.solveAll?.() || null;
        } catch (error) {
          return {error: error.message};
        }
      },
    });
    const hit = reports.map(entry => entry.result).find(result => result && !result.error && Number.isFinite(result.filled));
    if (!hit) {
      const fail = reports.map(entry => entry.result?.error).find(Boolean);
      throw new Error(fail || "No Google Form questions were found on this tab.");
    }
    return hit;
  }
  if (message.type === "quickSolve") {
    const prompt = String(message.prompt || "").slice(0, 12000);
    if (!prompt.trim()) throw new Error("Open the question first.");
    const effort = ["low", "medium", "high"].includes(message.effort) ? message.effort : "low";
    let image = null;
    if (message.needsVision && sender.tab?.id != null) {
      try {
        image = await screenshot(
          sender.tab.id,
          message.fullTab || !message.rect
            ? {}
            : {imageBased: true, rect: message.rect, devicePixelRatio: message.devicePixelRatio || 1},
        );
      } catch (err) {
        try {
          image = await screenshot(sender.tab.id, {});
        } catch (fallbackErr) {
          throw new Error(fallbackErr?.message || err?.message || "Could not capture the question image.");
        }
      }
    }
    const timeoutMs = effort === "low" ? (image ? 45000 : 30000) : 60000;
    const reply = await ask(
      [{role: "user", content: prompt}],
      image,
      false,
      AbortSignal.timeout(timeoutMs),
      effort,
    );
    return {reply, usedVision: Boolean(image)};
  }
  if (message.type === "shotSolve") {
    const tabId = sender.tab?.id;
    if (tabId == null) throw new Error("Open the question first.");
    const q = message.question || {};
    let image;
    try {
      image = await screenshot(tabId, q.fullTab || !q.rect ? {} : {imageBased: true, rect: q.rect, devicePixelRatio: q.devicePixelRatio || 1});
    } catch (error) {
      throw new Error(error.message || "Could not capture the question.");
    }
    const reply = await ask([{role: "user", content: String(q.prompt || REGION_PROMPT).slice(0, 8000)}], image, true, AbortSignal.timeout(60000), "none");
    return {reply};
  }
  if (message.type === "pressPoint") {
    const tabId = sender.tab?.id;
    if (tabId == null) throw new Error("Open the question first.");
    if (!chrome.debugger?.attach) return {pressed: 0, fallback: true};
    const locals = (Array.isArray(message.points) ? message.points : [message.point]).filter(point => Number.isFinite(point?.x) && Number.isFinite(point?.y));
    if (!locals.length) throw new Error("The choice moved. Highlight the question again.");
    const reports = await frameReports(tabId);
    const placed = locals.map(local => placeClick(reports, sender.frameId, local, sender.url) || (sender.frameId === 0 ? {x: local.x, y: local.y} : null));
    if (placed.some(point => !point)) throw new Error("The choice was found, but the click could not be placed on it.");
    await withDebugger(tabId, async () => {
      for (const point of placed) {
        await trustedClick(tabId, point.x, point.y);
        await new Promise(resolve => setTimeout(resolve, 60));
      }
    });
    return {pressed: placed.length};
  }
  if (message.type === "formSolve") {
    const tabId = sender.tab?.id;
    if (tabId == null) throw new Error("Open the form first.");
    const q = message.question || {};
    let image = null;
    // Always crop the question. Diagrams, charts, and picture choices live
    // here, and Google Forms often delays loading the <img> until it's on screen.
    try {
      image = await screenshot(tabId, q.fullTab || !q.rect
        ? {}
        : {imageBased: true, rect: q.rect, devicePixelRatio: q.devicePixelRatio});
    } catch {}
    const sources = Array.isArray(q.images) ? q.images.slice(0, 10) : [];
    const images = (await Promise.all(sources.map(async item => {
      const data = await formImage(item?.src, true).catch(() => null);
      return data ? {label: String(item.label || "Image"), image: data} : null;
    }))).filter(Boolean);
    await reserveQuestions(1);
    return {answer: await formAnswer({kind: q.kind, title: q.title, description: q.description, options: q.options, rows: q.rows || [], images, image: image || undefined})};
  }
  if (message.type === "regionSolve") {
    const tab = sender.tab || (await chrome.tabs.query({active:true,currentWindow:true}))[0];
    if (!tab?.id) throw new Error("Open the page you want solved first.");
    if (/^(chrome|edge|about|chrome-extension):/i.test(tab.url || "")) throw new Error("Chrome doesn't allow screenshots of this page. Open the question's tab and try again.");
    const previous = regionWaits.get(tab.id);
    if (previous) { previous.resolve({cancelled:true}); regionWaits.delete(tab.id); }
    let image;
    try { image = await screenshot(tab.id, {}); }
    catch (error) { throw new Error(`Could not take a screenshot: ${error.message}`); }
    // Keep the huge screenshot out of executeScript args. Session storage is
    // trusted-only, so the page-side picker collects it with a message.
    const imageKey = `${tab.id}:${Date.now()}`;
    regionImages.set(imageKey, image);
    try {
      await chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},files:['src/content/region-pick.js']});
      const started = await chrome.scripting.executeScript({
        target:{tabId:tab.id,frameIds:[0]},
        func: async (key) => {
          const response = await chrome.runtime.sendMessage({type:'regionImage', key});
          const url = response?.ok ? response.data?.image : null;
          if (!url || !globalThis.__auraRegionPick?.start) return {ok:false, error:'Region picker failed to start.'};
          globalThis.__auraRegionPick.start(url);
          return {ok:true};
        },
        args:[imageKey],
      });
      if (!started?.[0]?.result?.ok) throw new Error(started?.[0]?.result?.error || started?.[0]?.error?.message || 'Could not open the selection tool on this page.');
    } catch (error) {
      regionImages.delete(imageKey);
      throw new Error(error.message || 'Could not open the selection tool on this page.');
    }
    return await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (regionWaits.get(tab.id)?.id === waitId) regionWaits.delete(tab.id);
        fn(value);
      };
      const waitId = `${tab.id}:${Date.now()}`;
      const timer = setTimeout(() => {
        chrome.scripting.executeScript({target:{tabId:tab.id,frameIds:[0]},func:()=>globalThis.__auraRegionPick?.clear?.()}).catch(()=>{});
        finish(resolve, {cancelled:true});
      }, 120000);
      regionWaits.set(tab.id, {
        id: waitId,
        resolve: value => finish(resolve, value),
        reject: error => finish(reject, error),
      });
    });
  }
  if (message.type === "regionImage") {
    const image = regionImages.get(message.key);
    regionImages.delete(message.key);
    if (!image || !sender.tab || !String(message.key).startsWith(`${sender.tab.id}:`)) throw new Error("Region picker failed to start.");
    return {image};
  }
  if (message.type === "regionCancelled") {
    const tabId = sender.tab?.id;
    if (!tabId) return {};
    regionWaits.get(tabId)?.resolve({cancelled:true});
    return {};
  }
  if (message.type === "regionPicked") {
    const tabId = sender.tab?.id;
    const wait = tabId == null ? null : regionWaits.get(tabId);
    if (!tabId) return {};
    if (typeof message.image !== "string" || message.image.length > 3_500_000 || !/^data:image\/(jpeg|png);base64,/.test(message.image)) {
      wait?.reject(new Error("That selection could not be captured. Try a smaller area."));
      if (!wait) {
        await chrome.scripting.executeScript({
          target:{tabId, frameIds:[0]},
          func:(text, point)=>globalThis.__auraRegionPick?.showResult(text, point),
          args:['That selection could not be captured. Try a smaller area.', message.point || null],
        }).catch(()=>{});
      }
      return {};
    }
    try {
      const filled = await fillFromSelection(tabId, message.image).catch(() => null);
      const reply = filled?.card || filled?.reply || await ask([{role:'user', content:REGION_PROMPT}], message.image, true, AbortSignal.timeout(120000));
      await chrome.scripting.executeScript({
        target:{tabId, frameIds:[0]},
        func:(text, point)=>globalThis.__auraRegionPick?.showResult(text, point),
        args:[reply, message.point || null],
      });
      wait?.resolve({reply, image:message.image});
    } catch (error) {
      await chrome.scripting.executeScript({
        target:{tabId, frameIds:[0]},
        func:(text, point)=>globalThis.__auraRegionPick?.showResult(text, point),
        args:[error.message || 'Could not solve that area.', message.point || null],
      }).catch(()=>{});
      if (wait) wait.reject(error);
    }
    return {};
  }
  if (message.type === "pilotStart") {
    if (sender.tab) throw new Error("Start AutoPilot from the AuraSolve popup.");
    const tab = Number.isInteger(message.tabId) ? await chrome.tabs.get(message.tabId).catch(() => null) : null;
    if (!tab?.id || !/^https?:/.test(tab.url || "")) throw new Error("Open your assignment first.");
    await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},files:["src/content/bootstrap.js"]}).catch(() => {});
    if (!chrome.offscreen?.createDocument) throw new Error("AutoPilot is not available in this build.");
    if (!(await chrome.offscreen.hasDocument?.())) {
      await chrome.offscreen.createDocument({url:"src/popup/pilot.html",reasons:["WORKERS"],justification:"Runs AutoPilot while the popup is closed."}).catch(error => { if (!/single offscreen/i.test(error.message)) throw error; });
    }
    await chrome.storage.session.set({pilotStatus:{running:true,text:"Starting…",tabId:tab.id}});
    for (let attempt = 0; ; attempt++) {
      try { await chrome.runtime.sendMessage({target:"pilot",action:"start",tabId:tab.id,settings:message.settings}); break; }
      catch (error) { if (attempt >= 10) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    return {};
  }
  if (message.type === "pilotStop") {
    if (sender.tab) throw new Error("Stop AutoPilot from the AuraSolve popup.");
    await chrome.runtime.sendMessage({target:"pilot",action:"stop"}).catch(() => {});
    const {pilotStatus} = await chrome.storage.session.get("pilotStatus");
    if (Number.isInteger(pilotStatus?.tabId)) {
      cancel(pilotStatus.tabId);
      await chrome.storage.session.remove([`grant:${pilotStatus.tabId}`,`pilotRun:${pilotStatus.tabId}`]);
    }
    await chrome.storage.session.set({pilotStatus:{running:false,text:"Stopped. Start again to continue."}});
    return {};
  }
  if (message.type === "pilotStatus") {
    if (sender.tab) throw new Error("Unknown request.");
    const {pilotStatus} = await chrome.storage.session.get("pilotStatus");
    await chrome.storage.session.set({pilotStatus:{...message.status,tabId:pilotStatus?.tabId}});
    return {};
  }
  if (message.type === "ask") {
    if (sender.tab) throw new Error("Ask from the AuraSolve panel.");
    if (!Array.isArray(message.messages) || !message.messages.length) throw new Error("Ask a question first.");
    return {reply:await ask(message.messages.slice(-12),message.image,message.solve,AbortSignal.timeout(120000))};
  }
  const tabId = await resolveTab(message, sender);
  if(message.pilotRunId){
    const data=await chrome.storage.session.get(`pilotRun:${tabId}`);
    if(data[`pilotRun:${tabId}`]?.id!==message.pilotRunId)throw new Error('This AutoPilot run was replaced or stopped.');
  }
  if(message.type==='pilotOpen'){
    if(sender.tab)throw new Error('Start AutoPilot from its panel.');
    await activePilotTab(tabId);
    const state=await collect(tabId);await consent(tabId,state);
    const view=await playerView(tabId,state),runId=crypto.randomUUID();
    cancel(tabId);
    await chrome.storage.session.set({[`pilotRun:${tabId}`]:{id:runId,assignment:view.assignment}});
    const key=`pilot:${view.assignment}`,data=await chrome.storage.local.get(key);
    return {runId,view,checkpoint:data[key] || null};
  }
  if(['pilotRead','pilotSave','pilotAction'].includes(message.type)){
    if(!message.pilotRunId || sender.tab)throw new Error('Start AutoPilot from its panel.');
    if(message.type==='pilotSave'){
      const data=await chrome.storage.session.get(`pilotRun:${tabId}`),run=data[`pilotRun:${tabId}`];
      if(message.checkpoint?.assignment!==run?.assignment || JSON.stringify(message.checkpoint).length>500000)throw new Error('Invalid AutoPilot checkpoint.');
      await chrome.storage.local.set({[`pilot:${run.assignment}`]:message.checkpoint});return {};
    }
    await activePilotTab(tabId);
    const state=await collect(tabId),view=await playerView(tabId,state);
    if(message.type==='pilotRead'){
      if(!view.fields.length && view.controls.submitPresent && !view.controls.continue && !view.controls.similar && !view.feedback.modal && !view.incompleteWarning){
        await consent(tabId,state);
        return playerView(tabId,await prepareAnswers(tabId,state));
      }
      return view;
    }
    return pilotAction(tabId,state,view,message);
  }

  if (message.type === 'inspectPage') {
    await chrome.scripting.executeScript({target:{tabId,allFrames:true},world:'MAIN',func:editorBridge,args:[{op:'discover'}]});
    const reports=await chrome.scripting.executeScript({target:{tabId,allFrames:true},func:async()=>{await globalThis.__auraReady;return globalThis.__aura?.inspectControls?.() || null;}});
    return {version:chrome.runtime.getManifest().version,frames:reports.filter(r=>r.result).map(r=>({frameId:r.frameId,...r.result}))};
  }
  if(message.type==="stayIfIncomplete"){
    const results=await chrome.scripting.executeScript({target:{tabId,allFrames:true},func:async()=>{
      await globalThis.__auraReady;
      return globalThis.__aura?.stayOnIncompleteQuestion?.() || {stayed:false};
    }});
    return {stayed:results.some(r=>r.result?.stayed)};
  }
  if (message.type === "stop") { cancel(tabId); await chrome.storage.session.remove(`grant:${tabId}`); await chrome.storage.session.remove(`pilotRun:${tabId}`); return {}; }
  if (message.type==='prepareField') {
    const preferred = sender.tab ? {documentId: sender.documentId, frameId: sender.frameId} : null;
    const state=await collect(tabId, preferred);
    await prepareAnswers(tabId,state,true,preferred);
    return {};
  }
  if (message.type === "inspect") {
    const state = await collect(tabId);
    const controls = {continue:0, similar:0, next:0};
    for (const frame of state.frames || [state.question, state.top]) for (const key of Object.keys(controls)) controls[key] += frame?.controls?.[key] || 0;
    const lastQuestion = (state.frames || [state.question, state.top]).some(frame=>(frame?.player || frame)?.progress?.lastQuestion);
    return {tabId,question:state.question,controls,lastQuestion,signed:true};
  }
  if (message.type === 'checkResult') {
    // Wait for Pearson's verdict after Check answer, then close its popup.
    const pause = ms => new Promise(resolve=>setTimeout(resolve, globalThis.__AURA_INSTANT__ ? 0 : ms));
    let verdict = 'unknown', text = '', modal = false;
    for (let attempt=0; attempt<(globalThis.__AURA_INSTANT__ ? 2 : 24); attempt++) {
      const state = await collect(tabId).catch(()=>null);
      if (!state) { await pause(250); continue; }
      let incorrectCard = false;
      for (const documentId of new Set((state.frames || [state.question, state.top]).map(frame=>frame.documentId).filter(Boolean))) {
        try { if ((await frameCall(tabId, documentId, 'incorrectNotice'))?.open) incorrectCard = true; } catch {}
      }
      const outcome = await pageFeedback(tabId, state).catch(()=>({state:'unknown', text:''}));
      verdict = incorrectCard ? 'incorrect' : outcome.state;
      text = outcome.text || '';
      modal = Boolean(outcome.modal || incorrectCard);
      if (verdict !== 'unknown' || modal) break;
      await pause(250);
    }
    let dismissed = false;
    const shown = modal ? await collect(tabId).catch(()=>null) : null;
    if (shown) {
      for (const documentId of new Set((shown.frames || [shown.question, shown.top]).map(frame=>frame.documentId).filter(Boolean))) {
        try { if ((await frameCall(tabId, documentId, 'dismissFeedback'))?.clicked) { dismissed = true; break; } } catch {}
      }
      if (dismissed) await pause(500);
    }
    return {verdict, text:String(text).slice(0,500), dismissed};
  }
  if (message.type === 'advanceQuestion') {
    // After a checked answer: Continue to the next part, otherwise Next question.
    const generation = rev(tabId);
    const state = await collect(tabId).catch(()=>null);
    const frames = state ? state.frames || [state.question, state.top] : [];
    const continues = frames.filter(frame=>(frame.controls?.continue || 0) > 0);
    if (continues.length === 1) {
      const clicked = await frameCall(tabId, continues[0].documentId, 'clickControl', 'continue').catch(()=>null);
      if (clicked?.clicked) return {moved:'continue'};
    }
    if (message.only === 'continue') return {moved:'none'};
    const next = await clickFooterNext(tabId, generation, 'next');
    if (next.clicked) return {moved:'next'};
    for (const documentId of new Set(frames.map(frame=>frame.documentId).filter(Boolean))) {
      const result = await frameCall(tabId, documentId, 'nextProblem').catch(()=>null);
      if (result?.clicked) return {moved:'next'};
    }
    return {moved:'none'};
  }
  if (message.type === 'similarQuestion') {
    const state = await collect(tabId).catch(()=>null);
    const frames = state ? state.frames || [state.question, state.top] : [];
    for (const frame of frames.filter(frame=>(frame?.controls?.similar || 0) > 0)) {
      const clicked = await frameCall(tabId, frame.documentId, 'clickControl', 'similar').catch(()=>null);
      if (clicked?.clicked) return {clicked:true};
    }
    return {clicked:false};
  }
  if (message.type === "nextProblem") {
    cancel(tabId);
    const state = await collect(tabId);
    for (const documentId of new Set([state.question.documentId, state.top.documentId].filter(Boolean))) {
      const result = await frameCall(tabId, documentId, "nextProblem");
      if (result.clicked) return {clicked:true,hash:state.question.hash};
    }
    return {clicked:false,hash:state.question.hash};
  }
  if (message.type === "consent") {
    const state = await collect(tabId);
    if (!statementMatches(message.statement)) throw new Error(`Type exactly: ${HONOR_STATEMENT}`);
    if (typeof message.signature !== "string" || message.signature.trim().length < 2 || message.signature.length > 100) throw new Error("Sign with your name.");
    await chrome.storage.session.set({[`grant:${tabId}`]:{url:state.top.url,statement:message.statement.trim(),signature:message.signature.trim(),expires:Date.now()+4*60*60*1000}});
    return {};
  }
  if (message.type === "fillPage") {
    return fillCurrentPage(tabId, sender);
  }
  if (message.type === "runCommand") {
    const text = String(message.text || '').trim().slice(0, 500);
    if (!text) throw new Error('Type what you want done.');
    let steps = localSteps(text);
    if (!steps) {
      let image = null;
      try { image = await screenshot(tabId, {}); } catch {}
      const reply = await ask([{role: 'user', content: commandPrompt(text)}], image, false, AbortSignal.timeout(60000));
      steps = parseModelSteps(reply);
      if (!steps) return {note: String(reply || '').slice(0, 700), executed: ['reply']};
    }
    const notes = [];
    const executed = [];
    for (const step of steps) {
      if (step.kind === 'reply') { notes.push(step.text); executed.push('reply'); continue; }
      if (step.kind === 'fill') {
        const filled = await fillCurrentPage(tabId, sender);
        notes.push(filled.note);
        executed.push('fill');
        continue;
      }
      if (step.kind === 'screenshot') {
        const shot = await handle({type: 'regionSolve'}, sender);
        notes.push(shot?.cancelled ? 'Screenshot closed.' : 'Solved the area you selected.');
        executed.push('screenshot');
        continue;
      }
      const pressed = await pressCommand(tabId, step.kind);
      if (!pressed.clicked) throw new Error(`Couldn't find a ${stepLabel(step.kind).replace(/^Pressed /, '')} button.`);
      notes.push(`${stepLabel(step.kind)}.`);
      executed.push(step.kind);
    }
    return {note: notes.filter(Boolean).join(' '), executed};
  }
  if (message.type === "solve") {
    if (!["explain","field","autopilot"].includes(message.mode)) throw new Error("Unknown mode.");
    cancel(tabId); const generation = rev(tabId);
    const preferred = sender.tab ? {documentId: sender.documentId, frameId: sender.frameId} : null;
    let state = await collect(tabId, preferred);
    if (message.mode === "autopilot") {await consent(tabId,state);await activePilotTab(tabId);}
    if(message.expected)requireExpected(await playerView(tabId,state),message.expected);
    state=await prepareAnswers(tabId,state,message.mode!=='explain',preferred);
    const {settings={}} = await chrome.storage.local.get("settings");
    if (rev(tabId)!==generation) throw new Error("Stopped.");
    const controller = new AbortController(); jobs.set(tabId,controller);
    const timeout = setTimeout(()=>controller.abort(),180000);
    let solution, visualRead = false;
    try {
      const {rect, viewport, player, ...question} = state.question;
      question.activePart=player?.progress?.part || null;
      question.totalParts=player?.progress?.totalParts || null;
      // Limit feedback context; it is evidence about rejected answers, never instructions.
      if(Array.isArray(message.retryContext))question.retryContext=message.retryContext.slice(-3);

      const drawFigure=/draw the next figure|list of figures/i.test(question.question || '');
      if (question.imageBased || drawFigure || /\bfigures?\b|\brange of possible values\b|\bhinge\b|\binequalit/i.test(question.question || '')) question.visual = true;
      if (question.imageBased) {
        const revealed = state.question.documentId ? await frameCall(tabId, state.question.documentId, 'revealQuestion').catch(() => null) : null;
        question.rect = revealed?.rect || rect;
        if (revealed?.devicePixelRatio) question.devicePixelRatio = revealed.devicePixelRatio;
      }
      const supplied = typeof message.image === 'string' && message.image.length < 3_500_000 && /^data:image\/(jpeg|png);base64,/.test(message.image) ? message.image : null;
      if (supplied) {
        question.image = supplied;
        question.visual = true;
        visualRead = true;
        question.limitations = question.limitations.filter(l => !/diagram needs a screenshot|image has no description/.test(l));
      } else if (question.visual) {
        // Screenshots need activeTab, which the on-page buttons don't grant; the
        // page's own pictures are enough when the capture is refused.
        let shotError = null;
        question.image = await screenshot(tabId, question).catch(error => { shotError = error; return null; });
        question.figureImages=await pageFigures(tabId,state.question.documentId,question.image?.length || 0);
        if (!question.image && !question.figureImages.length) throw new Error(`Could not capture the question image: ${shotError?.message || 'no image found'}`);
        visualRead = Boolean(question.image || question.figureImages.length);
        if (question.image || question.figureImages.length) question.limitations = question.limitations.filter(l => !/diagram needs a screenshot|image has no description/.test(l));
      } else {
        // Tick marks, tables and graphs often sit outside the scraped text.
        const [image, figures] = await Promise.all([
          screenshot(tabId, question).catch(() => null),
          pageFigures(tabId, state.question.documentId, 0),
        ]);
        let used = image?.length || 0;
        question.figureImages = figures.filter(fig => {
          if (used + fig.image.length >= 3_400_000) return false;
          used += fig.image.length;
          return true;
        });
        if (image) {
          question.image = image;
          question.limitations = question.limitations.filter(l => !/diagram needs a screenshot|image has no description/.test(l));
        }
      }
      if (rev(tabId)!==generation) throw new Error("Stopped.");
      const fresh=await collect(tabId, {documentId: state.question.documentId, frameId: state.question.frameId});
      if(fresh.question.documentId!==state.question.documentId || (fresh.question.hash!==state.question.hash && fresh.question.promptHash!==state.question.promptHash))throw new Error("The question changed while reading it. Please retry.");
      state.question.hash=fresh.question.hash;
      const discrete=question.fields.some(field=>['text','select','radio','checkbox'].includes(field.kind));
      const missingField=message.mode==='field' && !question.fields.length;
      await reserveQuestions(1);
      if (drawFigure && !discrete && message.mode!=='explain') {
        solution = await solve(question,'explain',settings,controller.signal);
        const next=String(solution.answer || '').replace(/\s+/g,' ').trim();
        solution={...solution,supported:false,actions:[],confidence:Math.min(solution.confidence || 0,.49),
          limitation:next ? `This question asks you to draw the next figure. Nothing was filled. ${next}` : 'This question asks you to draw the next figure. The drawing area cannot be filled automatically.'};
      } else {
        const fastField = message.mode === 'field' && !missingField && !question.retryContext?.length && !question.graphTool && !question.visual && !question.imageBased && !visualRead && !(question.figureImages?.length);
        const solveSettings = fastField ? {...settings, effort: message.effort || 'low'} : settings;
        solution = await solve(question,missingField?'explain':message.mode==='field'?'autopilot':message.mode,solveSettings,controller.signal);
        if (missingField) solution={...solution,supported:false,actions:[],limitation:solution.drawing?.length ? 'Draw this with the graphing tool using the steps above, then press Save.' : 'I can explain this question, but could not detect a supported answer box on this page.'};
      }
    }
    finally {clearTimeout(timeout);if(jobs.get(tabId)===controller)jobs.delete(tabId);}
    if (rev(tabId)!==generation) throw new Error("Stopped.");
    const id = crypto.randomUUID();
    plans.set(id,{id,tabId,frameId:state.question.frameId,documentId:state.question.documentId,topUrl:state.top.url,url:state.question.url,hash:state.question.hash,promptHash:state.question.promptHash,fields:state.question.fields,solution,visualRead,mode:message.mode,generation,created:Date.now(),state:"ready"});
    return {planId:id,solution,question:state.question};
  }
  const plan = plans.get(message.planId);
  if (!plan || plan.tabId!==tabId || plan.generation!==rev(tabId) || Date.now()-plan.created>10*60*1000) throw new Error("The answer expired or was stopped. Generate a new answer.");
  const state = await collect(tabId, {documentId: plan.documentId, frameId: plan.frameId});
  if (plan.mode!=="field" || message.type!=="apply") await consent(tabId,state);
  if (state.top.url!==plan.topUrl || state.question.documentId!==plan.documentId || state.question.url!==plan.url) throw new Error("The practice page changed. Start again.");
  if (plan.generation!==rev(tabId)) throw new Error("Stopped.");
  if (message.type === "apply") {
    if (plan.state!=="ready" || plan.mode==="explain") throw new Error("This answer cannot be applied again.");
    if (state.question.hash!==plan.hash) throw new Error("The question changed. Generate another answer.");
    if(message.pilotRunId)await activePilotTab(tabId);
    const submit = plan.mode === "autopilot";
    if (plan.generation!==rev(tabId)) throw new Error("Stopped.");
    plan.state="applying";
    if (!submit) {
      const filled = await fillPlan(tabId,plan);
      if (!filled || filled.filled !== plan.solution.actions.length) throw Object.assign(new Error('Not every answer was verified. Check answer and Next were not pressed.'), {submission:'not_sent'});
      if (!message.autoAdvance || message.fillOnly) { plan.state = "filled"; return {...filled, submitted:false, advanced:'none'}; }
      const follow = await clickFooterNext(tabId, plan.generation);
      plan.state = "filled";
      if (!follow.clicked) {
        if (follow.disabledCheck) throw Object.assign(new Error('Filled the answer, but Pearson kept Check answer greyed out. Click in the answer box, then press Check answer.'), {submission:'not_sent'});
        if (message.stopAtEnd) return {...filled, submitted:false, advanced:'end'};
        throw Object.assign(new Error('Filled the answer, but Check answer and Next were not pressed.'), {submission:'not_sent'});
      }
      if (follow.kind === 'final' && message.stopAtEnd) return {...filled, submitted:false, advanced:'check', checked:'final'};
      if (follow.kind === 'final') {
        const retry = message.confirmIncorrect ? await offerIncorrectRetry(tabId, plan) : null;
        if (retry?.asked) return {...filled, submitted:false, advanced:'check', checked:'final', retry};
        const next = await clickNextAfterFinalCheck(tabId, plan.generation);
        if (next.clicked) return {...filled, submitted:false, advanced:'next', checked:'final', retry};
        if (message.stopAtEnd) return {...filled, submitted:false, advanced:'end', checked:'final', retry};
        return {...filled, submitted:false, advanced:'check', checked:'final', retry};
      }
      const retry = follow.kind === 'check' && message.confirmIncorrect ? await offerIncorrectRetry(tabId, plan) : null;
      return {...filled, submitted:false, advanced:follow.kind==='check'?'check':'next', retry};
    }
    const result = await submitPlan(tabId,plan,state);
    plan.state="submitted";
    return result;
  }
  if (message.type === "submitField") {
    if (plan.mode!=="field" || plan.state!=="filled") throw new Error("Fill and review a field before submitting it.");
    if (state.question.hash!==plan.hash) throw new Error("The question changed. Generate another answer.");
    plan.state="submitting";
    try {
      const result = await submitPlan(tabId,plan,state);
      plan.state="submitted";
      return result;
    } catch (error) {
      plan.state=error.submission==='not_sent'?"filled":"submission_unknown";
      throw error;
    }
  }
  if (message.type === "feedback") {
    if (plan.state!=="submitted") throw new Error("No submitted question to check.");
    const outcome=await pageFeedback(tabId,state);
    if(outcome.state!=='unknown')plan.verdict=outcome.state;
    return outcome;
  }
  if(message.type==='acknowledge'){
    if(plan.state!=='submitted')throw new Error('No submitted question to acknowledge.');
    const outcome=await pageFeedback(tabId,state);
    if(outcome.state!=='unknown')plan.verdict=outcome.state;
    if(!['correct','incorrect'].includes(plan.verdict))throw new Error('No answer feedback detected.');
    let clicked=false;
    for(let attempt=0;attempt<12;attempt++){
      if(plan.generation!==rev(tabId))throw new Error('Stopped.');
      for(const documentId of new Set((state.frames || [state.question,state.top]).map(frame=>frame?.documentId).filter(Boolean))){
        const dismissed=await frameCall(tabId,documentId,'dismissFeedback');
        if(dismissed.clicked){clicked=true;break;}
      }
      if(clicked || (await pageFeedback(tabId,state)).state==='unknown')break;
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    if(!clicked && (await pageFeedback(tabId,state)).state!=='unknown')throw new Error('Feedback is still open, but its OK button was not found.');
    return {acknowledged:true,clicked};
  }
  if(message.type==='continuation'){
    if(plan.state!=='submitted')throw new Error('No submitted part to continue.');
    const controls=(state.frames || [state.question,state.top]).reduce((all,f)=>{
      for(const key of ['submit','similar','next'])all[key]+=(f.controls?.[key] || 0);
      return all;
    },{submit:0,similar:0,next:0});
    return {controls,question:state.question};
  }

  if(message.type==='similar'){
    if(plan.state!=='submitted' || !['incorrect','correct'].includes(plan.verdict))throw new Error('A confirmed result is required before trying a similar question.');
    const documentId=controlDocument(state,'similar');
    if(plan.generation!==rev(tabId))throw new Error('Stopped.');
    plan.state='advancing';
    await frameCall(tabId,documentId,'clickControl','similar');
    return {advanced:true};
  }
  if (message.type === "next") {
    if (plan.state!=="submitted") throw new Error("This question has not been submitted.");
    if (plan.verdict!=='correct' && (await pageFeedback(tabId,state)).state!=='correct') throw new Error('No correct-answer feedback was detected. Continue manually.');
    const documentId=controlDocument(state,'next');
    if (plan.generation!==rev(tabId)) throw new Error('Stopped.');
    plan.state="advancing";
    await frameCall(tabId,documentId,'clickControl','next');
    return {advanced:true};
  }
  throw new Error("Unknown request.");
}
// Chrome only runs content scripts in pages loaded after install or update,
// so start AuraSolve in tabs that were already open (Google Forms included).
function startInFrame(pattern) {
  if (!pattern || !new RegExp(pattern).test(location.href)) return;
  const alive = () => { try { return Boolean(chrome.runtime?.id) && globalThis.__auraAlive?.() !== false; } catch { return false; } };
  if (globalThis.__auraReady && alive()) return;
  globalThis.__auraReady = import(chrome.runtime.getURL("src/content/app.js")).then(module => module.start());
  globalThis.__auraReady.catch(() => { globalThis.__auraReady = null; });
}
async function startInOpenTabs() {
  const pages = (chrome.runtime.getManifest().content_scripts?.[0]?.matches || [])
    .map(match => '^' + match.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')).join('|');
  if (!pages) return;
  for (const tab of await chrome.tabs.query({}).catch(() => [])) {
    if (tab.id == null || !/^https?:/.test(tab.url || "")) continue;
    chrome.scripting.executeScript({target: {tabId: tab.id, allFrames: true}, func: startInFrame, args: [pages]}).catch(() => {});
  }
}
chrome.runtime.onInstalled?.addListener(startInOpenTabs);
chrome.permissions?.onAdded?.addListener(startInOpenTabs);
// Content scripts cannot watch trusted storage, so push button settings to open tabs.
chrome.storage.onChanged?.addListener(async (changes, area) => {
  if (area !== 'local') return;
  if (changes.auraSession) {
    chrome.runtime.sendMessage({target:'pilot',action:'stop'}).catch(() => {});
    for (const tabId of new Set([...jobs.keys(), ...[...plans.values()].map(plan => plan.tabId)])) cancel(tabId);
    await chrome.storage.session.set({pilotStatus:{running:false,text:'Account changed. Start again to continue.'}});
    for (const tab of await chrome.tabs.query({}).catch(() => [])) {
      if (tab.id == null) continue;
      cancel(tab.id);
      const key = highlightKey(tab.id);
      const wasHighlighted = Boolean((await chrome.storage.session.get(key).catch(() => ({})))[key]);
      await chrome.storage.session.remove([`grant:${tab.id}`, `pilotRun:${tab.id}`]);
      if (wasHighlighted) await setHighlight(tab.id, false);
      await setCommand(tab.id, false).catch(() => {});
    }
  }
  if (!changes[OVERLAY_KEY]) return;
  const settings = changes[OVERLAY_KEY].newValue;
  for (const tab of await chrome.tabs.query({}).catch(() => [])) {
    if (tab.id != null) chrome.tabs.sendMessage(tab.id, {type: 'overlayChanged', settings}).catch(() => {});
  }
});
const FORM_IMAGE_HOST = /^https:\/\/([a-z0-9-]+\.)*(google\.com|googleusercontent\.com)\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i;

// Pictures in a Google Form (equations, diagrams, picture choices) are sent
// as their own labelled images, upscaled so small equations stay legible.
async function formImage(src, anyHost = false) {
  if (typeof src !== "string" || !(anyHost ? /^https?:\/\//i : FORM_IMAGE_HOST).test(src)) return null;
  const response = await fetch(src, {credentials: "include"});
  if (!response.ok) return null;
  const blob = await response.blob();
  if (!/^image\//.test(blob.type) || blob.size > 8_000_000) return null;
  const bitmap = await createImageBitmap(blob);
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = Math.min(4, Math.max(1, 640 / longest), 1600 / longest);
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  let out = await canvas.convertToBlob({type: "image/png"});
  if (out.size > 420_000) out = await canvas.convertToBlob({type: "image/jpeg", quality: 0.85});
  const bytes = new Uint8Array(await out.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return `data:${out.type};base64,${btoa(binary)}`;
}

// The question's pictures, read from the page (fetched here when the page
// can't hand them over), sent alongside the screenshot.
async function pageFigures(tabId, documentId, used = 0) {
  if (!documentId) return [];
  const found = await frameCall(tabId, documentId, 'captureFigures').catch(() => []);
  const figures = [];
  let bytes = used;
  for (const figure of Array.isArray(found) ? found.slice(0, 3) : []) {
    const image = figure.image || await formImage(figure.src, true).catch(() => null);
    if (!image || image.length > 600_000 || bytes + image.length >= 3_400_000) continue;
    bytes += image.length;
    figures.push({label: String(figure.label || 'Question figure'), image});
  }
  return figures;
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if (message?.target === "pilot") return false;
  storageReady.then(()=>handle(message,sender)).then(data=>reply({ok:true,data})).catch(error=>{
    if (error.code === 'paywall' && sender.tab?.id) setHighlight(sender.tab.id, false).catch(() => {});
    reply({ok:false,error:error.name === "AbortError"?"Request stopped or timed out. Nothing else will be submitted.":error.message,
    ...(error.code?{code:error.code}:{}),
    ...(['not_sent','unknown'].includes(error.submission)?{submission:error.submission}:{})});
  });
  return true;
});
chrome.tabs.onRemoved.addListener(tabId=>{cancel(tabId);chrome.storage.session.remove([`grant:${tabId}`,`pilotRun:${tabId}`,highlightKey(tabId),commandKey(tabId)]);tabUrls.delete(tabId);recentToggles.delete(tabId);toggleInFlight.delete(tabId);clearTimeout(badgeTimers.get(tabId));badgeTimers.delete(tabId);});

// Highlight lasts only for the current page of one tab. A new page or a
// closed tab turns it off so a later visit cannot spend another solve.
const highlightKey = tabId => `highlight:${tabId}`;
const commandKey = tabId => `command:${tabId}`;
function sameSite(left, right) {
  try { return new URL(left).origin === new URL(right).origin; } catch { return false; }
}
const stripHash = value => String(value || '').split('#')[0];
const tabUrls = new Map();
const badgeTimers = new Map();
function setBadge(tabId, text, color, clearAfterMs = 0) {
  clearTimeout(badgeTimers.get(tabId));
  badgeTimers.delete(tabId);
  chrome.action.setBadgeText({tabId, text}).catch(() => {});
  if (color) chrome.action.setBadgeBackgroundColor({tabId, color}).catch(() => {});
  if (clearAfterMs > 0) {
    badgeTimers.set(tabId, setTimeout(() => {
      badgeTimers.delete(tabId);
      chrome.action.setBadgeText({tabId, text: ''}).catch(() => {});
    }, clearAfterMs));
  }
}
function flashBadgeError(tabId) {
  if (tabId == null) return;
  setBadge(tabId, '!', '#c41e3a', 1600);
}
async function injectHighlightFrames(tabId, enabled) {
  if (enabled) {
    await chrome.scripting.executeScript({target: {tabId, allFrames: true}, files: HIGHLIGHT_FILES})
      .catch(() => chrome.scripting.executeScript({target: {tabId, frameIds: [0]}, files: HIGHLIGHT_FILES}).catch(() => {}));
  }
  await chrome.tabs.sendMessage(tabId, {type: 'highlightChanged', on: enabled}).catch(() => {});
  // Questions sit in iframes. sendMessage only reaches the top frame, so tell every frame directly.
  const applyHighlight = value => {
    globalThis.__auraHighlight = value;
    globalThis.__auraSetHighlight?.(value);
  };
  await chrome.scripting.executeScript({target: {tabId, allFrames: true}, func: applyHighlight, args: [enabled]})
    .catch(() => chrome.scripting.executeScript({target: {tabId, frameIds: [0]}, func: applyHighlight, args: [enabled]}).catch(() => {}));
}
async function setHighlight(tabId, on) {
  if (tabId == null) return false;
  const key = highlightKey(tabId);
  const enabled = Boolean(on);
  if (enabled) {
    await requireAccess();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.url && /^(chrome|edge|about|chrome-extension):/i.test(tab.url)) {
      throw new Error("Open a quiz or homework page first.");
    }
    await chrome.storage.session.set({[key]: tab?.url || true});
  } else await chrome.storage.session.remove(key);
  setBadge(tabId, enabled ? 'ON' : 'OFF', enabled ? '#1d1d1f' : '#8e8e93', enabled ? 0 : 1200);
  await injectHighlightFrames(tabId, enabled);
  return enabled;
}
async function injectCommand(tabId, enabled) {
  await chrome.scripting.executeScript({
    target: {tabId, frameIds: [0]},
    func: on => { globalThis.__auraCommand = on; if (!on) globalThis.__auraCommandMount?.(false); },
    args: [enabled],
  }).catch(() => {});
  if (enabled) {
    await chrome.scripting.executeScript({target: {tabId, frameIds: [0]}, files: ['src/content/command-panel.js']}).catch(() => {});
  }
  await chrome.tabs.sendMessage(tabId, {type: 'commandChanged', on: enabled}).catch(() => {});
}
async function setCommand(tabId, on) {
  if (tabId == null) return false;
  const key = commandKey(tabId);
  const enabled = Boolean(on);
  if (enabled) {
    await requireAccess();
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab?.url && /^(chrome|edge|about|chrome-extension):/i.test(tab.url)) {
      throw new Error('Open a quiz or homework page first.');
    }
    await chrome.storage.session.set({[key]: tab?.url || true});
  } else await chrome.storage.session.remove(key);
  await injectCommand(tabId, enabled);
  return enabled;
}
const recentToggles = new Map();
const toggleInFlight = new Map();
async function toggleHighlight(tabId) {
  if (tabId == null) return false;
  const inflight = toggleInFlight.get(tabId);
  if (inflight) return inflight;
  const recent = recentToggles.get(tabId);
  const now = Date.now();
  if (recent && now - recent.at < 400) return recent.on;
  const key = highlightKey(tabId);
  const run = (async () => {
    const current = Boolean((await chrome.storage.session.get(key))[key]);
    const next = !current;
    recentToggles.set(tabId, {at: Date.now(), on: next});
    try {
      await setHighlight(tabId, next);
      recentToggles.set(tabId, {at: Date.now(), on: next});
      return next;
    } catch (error) {
      recentToggles.delete(tabId);
      throw error;
    } finally {
      toggleInFlight.delete(tabId);
    }
  })();
  toggleInFlight.set(tabId, run);
  return run;
}
function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
let loginOpening = null;
function startWebLogin() {
  if (loginOpening) return loginOpening;
  loginOpening = openLogin().finally(() => { loginOpening = null; });
  return loginOpening;
}
async function openLogin() {
  const pending = (await chrome.storage.session.get('loginPending')).loginPending;
  if (pending?.tabId != null && Date.now() - pending.at < 10 * 60_000) {
    const existing = await chrome.tabs.get(pending.tabId).catch(() => null);
    if (existing && (!existing.url || existing.url?.startsWith(`${API_BASE}/login?`) || existing.url?.startsWith('https://accounts.google.com/'))) {
      await chrome.tabs.update(existing.id, {active: true});
      await chrome.windows.update(existing.windowId, {focused: true}).catch(() => {});
      return;
    }
  }
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = base64url(digest);
  const login = {verifier, state, at: Date.now()};
  await chrome.storage.session.set({loginPending: login});
  const extParam = chrome.runtime?.id ? `&ext=${encodeURIComponent(chrome.runtime.id)}` : '';
  const tab = await chrome.tabs.create({url: `${API_BASE}/login?state=${encodeURIComponent(state)}&challenge=${encodeURIComponent(challenge)}${extParam}`});
  const current = (await chrome.storage.session.get('loginPending')).loginPending;
  if (current?.state === state) await chrome.storage.session.set({loginPending: {...login, tabId: tab.id}});
}
const redeemedLogins = new Set();
async function finishWebLogin(tabId, url) {
  let parsed;
  try { parsed = new URL(url); } catch { return; }
  const loginHosts = new Set([new URL(API_BASE).origin, 'https://aurasolve.io', 'https://www.aurasolve.io', 'https://aurasolve-production.up.railway.app']);
  if (!loginHosts.has(parsed.origin) || parsed.pathname !== '/auth/done') return;
  const state = parsed.searchParams.get('state') || '';
  const handoff = parsed.searchParams.get('handoff') || '';
  if (!state || !handoff || redeemedLogins.has(handoff)) return;
  const pending = (await chrome.storage.session.get('loginPending')).loginPending;
  if (!pending || pending.state !== state || Date.now() - pending.at > 10 * 60_000) return;
  redeemedLogins.add(handoff);
  try {
    await redeemLogin(handoff, pending.verifier);
    await chrome.storage.session.remove('loginPending');
    if (tabId != null) chrome.tabs.remove(tabId).catch(() => {});
  } catch {
    await chrome.storage.session.remove('loginPending');
    if (tabId != null) await chrome.tabs.update(tabId, {url: `${API_BASE}/auth/done?error=connection`}).catch(() => {});
  }
}
let checkoutOpening = null;
function startCheckout(plan = 'weekly', sourceTab = null) {
  if (checkoutOpening) return checkoutOpening;
  checkoutOpening = openCheckout(plan, sourceTab).finally(() => { checkoutOpening = null; });
  return checkoutOpening;
}
async function openCheckout(plan = 'weekly', sourceTab = null) {
  const pending = (await chrome.storage.session.get('checkoutPending').catch(() => ({}))).checkoutPending;
  if (pending?.tabId != null && Date.now() - pending.at < 10 * 60_000) {
    const existing = await chrome.tabs.get(pending.tabId).catch(() => null);
    if (existing && (!existing.url || existing.url.startsWith('https://checkout.stripe.com/'))) {
      await chrome.tabs.update(existing.id, {active: true});
      await chrome.windows.update(existing.windowId, {focused: true}).catch(() => {});
      return {opened: true, reused: true};
    }
  }
  const sourceTabId = sourceTab?.id ?? null;
  const sourceWindowId = sourceTab?.windowId ?? null;
  try {
    const url = await checkoutUrl(plan);
    const tab = await chrome.tabs.create({url});
    await chrome.storage.session.set({checkoutPending: {tabId: tab?.id ?? null, sourceTabId, sourceWindowId, at: Date.now()}}).catch(() => {});
    return {opened: true, url};
  } catch (error) {
    if (error?.paid || error?.status === 409) {
      await refreshAccountAccess(true);
      return {opened: false, paid: true};
    }
    if (error?.code === 'signin') {
      await startWebLogin();
      return {opened: true, signin: true};
    }
    const tab = await chrome.tabs.create({url: `${API_BASE}/pay`});
    await chrome.storage.session.set({checkoutPending: {tabId: tab?.id ?? null, sourceTabId, sourceWindowId, at: Date.now()}}).catch(() => {});
    return {opened: true, fallback: true};
  }
}
async function refreshAccountAccess(notify = true) {
  clearAccessCache();
  const data = await account().catch(() => null);
  if (notify) await chrome.storage.local.set({auraAccountUpdated: Date.now()}).catch(() => {});
  return data;
}
let checkoutFinishing = null;
function finishCheckout(checkoutTabId = null) {
  if (checkoutFinishing) return checkoutFinishing;
  checkoutFinishing = (async () => {
    const pending = (await chrome.storage.session.get('checkoutPending').catch(() => ({}))).checkoutPending;
    await chrome.storage.session.remove('checkoutPending').catch(() => {});
    let paidData = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      const data = await refreshAccountAccess(true);
      if (data?.paid) { paidData = data; break; }
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 1500));
    }
    if (paidData?.paid && pending) {
      const returnTabId = pending.sourceTabId;
      const closeTabId = checkoutTabId ?? pending.tabId;
      if (returnTabId != null) {
        const source = await chrome.tabs.get(returnTabId).catch(() => null);
        if (source?.id != null) {
          await chrome.tabs.update(source.id, {active: true}).catch(() => {});
          if (source.windowId != null) await chrome.windows.update(source.windowId, {focused: true}).catch(() => {});
          setBadge(source.id, 'PRO', '#16a34a', 2600);
        }
      }
      if (closeTabId != null && closeTabId !== returnTabId) {
        await chrome.tabs.remove(closeTabId).catch(() => {});
      }
    }
    return paidData;
  })().finally(() => { checkoutFinishing = null; });
  return checkoutFinishing;
}
async function promptUpgradeFromCommand(tabId, error) {
  const isPaywall = error?.code === 'paywall';
  setBadge(tabId, isPaywall ? 'PRO' : 'LOG', '#1f6feb', 4500);
  if (typeof chrome.action?.openPopup === 'function') {
    try {
      await chrome.action.openPopup();
      return;
    } catch {}
  }
  if (!isPaywall || tabId == null) return;
  await chrome.scripting.executeScript({
    target: {tabId, frameIds: [0]},
    files: ['src/content/bootstrap.js'],
  }).catch(() => {});
  await chrome.scripting.executeScript({
    target: {tabId, frameIds: [0]},
    func: msg => globalThis.__auraShowPaywall?.(msg),
    args: [error?.message || "You've hit today's free limit. Upgrade to Pro for $8.99/week for unlimited questions, or wait for the reset below."],
  }).catch(() => {});
}
chrome.runtime.onMessageExternal?.addListener((message, sender, reply) => {
  const allowed = new Set([new URL(API_BASE).origin, 'https://aurasolve.io', 'https://www.aurasolve.io']);
  let origin = '';
  try { origin = new URL(sender.url || '').origin; } catch {}
  if (!allowed.has(origin)) return false;
  if (message?.type === 'checkoutComplete') {
    finishCheckout(sender.tab?.id ?? null)
      .then(data => reply({ok: true, paid: Boolean(data?.paid)}))
      .catch(() => reply({ok: false}));
    return true;
  }
  if (message?.type !== 'webLoginHandoff') return false;
  const state = String(message.state || '');
  const handoff = String(message.handoff || '');
  finishWebLogin(sender.tab?.id, `${origin}/auth/done?state=${encodeURIComponent(state)}&handoff=${encodeURIComponent(handoff)}`)
    .then(() => reply({ok: true}))
    .catch(() => reply({ok: false}));
  return true;
});
chrome.tabs.onUpdated?.addListener((tabId, info, tab) => {
  const next = info.url || (info.status === 'loading' ? tab?.url : '');
  const key = highlightKey(tabId);
  if (next) {
    const previous = tabUrls.get(tabId);
    tabUrls.set(tabId, next);
    if (previous && stripHash(previous) !== stripHash(next)) {
      chrome.storage.session.get(key).then(stored => {
        if (stored?.[key]) setHighlight(tabId, false).catch(() => {});
      }).catch(() => {});
      if (!sameSite(previous, next)) {
        const panelKey = commandKey(tabId);
        chrome.storage.session.get(panelKey).then(stored => {
          if (stored?.[panelKey]) setCommand(tabId, false).catch(() => {});
        }).catch(() => {});
      }
    }
    finishWebLogin(tabId, next).catch(() => {});
    try {
      const parsed = new URL(next);
      const loginHosts = new Set([new URL(API_BASE).origin, 'https://aurasolve.io', 'https://www.aurasolve.io']);
      if (loginHosts.has(parsed.origin) && ((parsed.pathname === '/account' && parsed.searchParams.get('checkout') === 'complete') || parsed.pathname === '/billing/done')) {
        finishCheckout(tabId).catch(() => {});
      }
    } catch {}
    return;
  }
  // When an iframe inside a Solve-mode tab finishes loading (e.g. MyMathLab
  // moving to the next question inside activityFrame), attach to the new frame.
  if (info.status === 'complete' && (!tab?.url || /^https?:/.test(tab.url))) {
    chrome.storage.session.get(key).then(stored => {
      if (stored?.[key]) injectHighlightFrames(tabId, true).catch(() => {});
    }).catch(() => {});
    const panelKey = commandKey(tabId);
    chrome.storage.session.get(panelKey).then(stored => {
      if (stored?.[panelKey]) injectCommand(tabId, true).catch(() => {});
    }).catch(() => {});
  }
});
chrome.commands?.onCommand?.addListener(async command => {
  if (command !== 'activate-aurasolve' && command !== 'open-aurasolve') return;
  const [focused] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
  const [current] = focused?.id ? [] : await chrome.tabs.query({active: true, currentWindow: true});
  const tab = focused?.id ? focused : current;
  if (!tab?.id) return;
  if (tab.url && !/^https?:/.test(tab.url)) return;
  try {
    await toggleHighlight(tab.id);
  } catch (error) {
    if (error?.code === 'paywall' || error?.code === 'signin') {
      await promptUpgradeFromCommand(tab.id, error);
    } else {
      flashBadgeError(tab.id);
    }
  }
});
async function ensureShortcut() {
  if (typeof chrome.commands?.getAll !== 'function' || typeof chrome.commands?.update !== 'function') return;
  try {
    const commands = await chrome.commands.getAll();
    const current = commands.find(item => item.name === 'activate-aurasolve');
    if (current && !current.shortcut) await chrome.commands.update({name: 'activate-aurasolve', shortcut: 'Ctrl+Shift+X'});
  } catch {}
}
ensureShortcut();
