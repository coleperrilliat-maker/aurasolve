import {readSession,post,signOut} from './session.js';
const $=id=>document.getElementById(id);
const STORE_EXTENSION_ID='fmmkeamfcjpnmjcbgmmofejajeeogncm';
const STORE_URL=`https://chromewebstore.google.com/detail/aurasolve/${STORE_EXTENSION_ID}`;
let awaitingCheckout=new URLSearchParams(location.search).get('checkout')==='complete';
let revision=0,pending=null,current=null,signingOut=false,billingPending=false;
function error(message){$('account-error').textContent=message;$('account-error').hidden=!message;}
function notifyExtensionCheckout() {
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage(STORE_EXTENSION_ID, {type: 'checkoutComplete'}, () => { void chrome.runtime?.lastError; });
    } catch {}
  }
}
function paint(state) {
  current=state;
  const left=Math.max(0, Number(state.freeLeft) || 0);
  const onFree=Boolean(state.paywall && !state.paid && left>0);
  const intro=state.introEligible !== false;
  const ready=!state.paywall || state.paid || onFree;
  $('account-email').textContent=state.email;
  $('account-status').textContent=ready?(state.paid?'Active':onFree?'Free':'Ready'):awaitingCheckout?'Payment processing':'Choose Pro';
  const title=$('account-title');
  title.replaceChildren();
  if(ready){
    title.append("You're ready ");
    const tail=document.createElement('span');
    tail.className='ready-tail';
    tail.append('to solve');
    const mark=document.createElement('span');
    mark.className='ready-mark';
    mark.setAttribute('aria-hidden','true');
    tail.append(mark);
    title.append(tail);
  }else title.textContent=awaitingCheckout?'Confirming your payment':'Upgrade to Pro';
  title.setAttribute('data-ready',String(ready));
  $('account-detail').textContent=onFree
    ? 'Your account is ready. Use the same account in the extension. Pro is $0.99 your first week, then $8.99/week.'
    : ready
      ? 'Your account is ready. Use the same account in the extension.'
      : awaitingCheckout
        ? 'Your payment is still processing. Check again in a moment.'
        : intro
          ? 'Pro is $0.99 your first week, then $8.99/week for unlimited questions.'
          : 'Pro is $8.99/week for unlimited questions. Cancel anytime.';
  const primary=$('account-primary');
  primary.textContent=ready?'Add to Chrome':intro?'Get Pro · $0.99':'Upgrade to Pro · $8.99/week';primary.href=ready?STORE_URL:'/pay';primary.hidden=awaitingCheckout && !ready;
  if(ready){primary.target='_blank';primary.rel='noopener';}else{primary.removeAttribute('target');primary.removeAttribute('rel');}
  $('manage-billing').hidden=!state.paid || Boolean(state.comped);$('manage-billing').disabled=billingPending;
  $('extension-hint').hidden=!ready;
  $('account-loading').hidden=true;$('account-content').hidden=false;
  $('account-retry').hidden=!(awaitingCheckout && !ready);
  $('account-retry').textContent=awaitingCheckout && !ready?'Check payment status':'Try again';
}
function clearCheckoutReturn() {
  awaitingCheckout=false;
  const url=new URL(location.href);url.searchParams.delete('checkout');url.searchParams.delete('session_id');
  history.replaceState(null,'',url.pathname+url.search+url.hash);
}
function refresh({reset=false}={}) {
  if(signingOut)return Promise.resolve();
  if(pending && !reset)return pending;
  const run=++revision;
  if(reset){current=null;$('account-content').hidden=true;$('account-loading').hidden=false;}
  error('');$('account-retry').hidden=true;$('manage-billing').disabled=true;
  $('account-signout').disabled=false;$('account-card').setAttribute('aria-busy','true');
  const work=(async()=>{
    try {
      let state=await readSession({fresh:true});if(run!==revision)return;
      if(!state.signedIn){$('account-content').hidden=true;location.replace('/login?next=/account');return;}
      for(let i=0;awaitingCheckout && state.paywall && !state.paid && i<4;i++) {
        $('account-loading').querySelector('p').textContent='Confirming your subscription…';
        await new Promise(resolve=>setTimeout(resolve,1500));if(run!==revision)return;
        state=await readSession({fresh:true});if(run!==revision)return;
        if(!state.signedIn){$('account-content').hidden=true;location.replace('/login?next=/account');return;}
      }
      if(awaitingCheckout && (!state.paywall || state.paid)){notifyExtensionCheckout();clearCheckoutReturn();}
      paint(state);
    } catch(e) {
      if(run!==revision)return;
      error(e.message || 'Unable to check your account. Please try again.');
      $('account-loading').hidden=true;$('account-retry').hidden=false;$('account-retry').textContent='Try again';
      if(current)$('account-status').textContent='Unable to refresh';
    } finally {
      if(run===revision){pending=null;$('account-card').setAttribute('aria-busy','false');}
    }
  })();pending=work;return work;
}
$('account-retry').onclick=()=>refresh();
$('account-signout').onclick=async()=>{
  if(signingOut)return;
  signingOut=true;++revision;pending=null;
  const button=$('account-signout');button.disabled=true;
  try{await signOut();location.replace('/');}
  catch(e){signingOut=false;error(e.message);button.disabled=false;$('account-card').setAttribute('aria-busy','false');}
};
$('manage-billing').onclick=async()=>{
  if(billingPending || !current?.paid)return;
  billingPending=true;const button=$('manage-billing');button.disabled=true;button.textContent='Opening billing…';error('');
  try{const {url}=await post('/api/v1/auth/web/portal');if(!url)throw new Error('Billing could not open. Please try again.');location.assign(url);}
  catch(e){error(e.message);}
  finally{billingPending=false;button.disabled=false;button.textContent='Manage subscription';}
};
window.addEventListener('pageshow',event=>{if(event.persisted){signingOut=false;billingPending=false;refresh({reset:true});}});
window.addEventListener('focus',()=>refresh());
window.addEventListener('storage',event=>{if(event.key==='aura-session-change')refresh({reset:true});});
refresh();
