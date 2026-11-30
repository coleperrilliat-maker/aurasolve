import {readSession,post,signOut} from './session.js';
const $=id=>document.getElementById(id);
const checkout=new URLSearchParams(location.search).get('checkout')==='complete';
let revision=0;
function error(message){$('account-error').textContent=message;$('account-error').hidden=!message;}
async function refresh() {
  const run=++revision;error('');$('account-retry').hidden=true;
  try {
    let state=await readSession({fresh:true});if(run!==revision)return;
    if(!state.signedIn){location.replace('/login?next=/account');return;}
    for(let i=0;checkout && state.paywall && !state.paid && i<4;i++) {
      $('account-loading').querySelector('p').textContent='Confirming your subscription…';
      await new Promise(resolve=>setTimeout(resolve,1500));if(run!==revision)return;
      state=await readSession({fresh:true});if(run!==revision)return;
      if(!state.signedIn){location.replace('/login?next=/account');return;}
    }
    const paid=!state.paywall || state.paid;
    $('account-email').textContent=state.email;
    $('account-status').textContent=paid?'Active':checkout?'Payment processing':'Choose a plan';
    $('account-title').textContent=paid?"You're ready to solve":checkout?'Confirming your payment':'Unlock AuraSolve';
    $('account-detail').textContent=paid?'Your account is ready. Use the same account in the extension.':checkout?'Your payment is still processing. Check again in a moment.':'Choose a plan to start using Fill, screenshots, chat, and AutoPilot.';
    $('account-primary').textContent=paid?'Add to Chrome':'Choose a plan';$('account-primary').href=paid?'/install':'/pay';$('account-primary').hidden=checkout && !paid;
    $('manage-billing').hidden=!state.paid;$('extension-hint').hidden=!paid;
    $('account-loading').hidden=true;$('account-content').hidden=false;$('account-retry').hidden=!(checkout && !paid);
  }catch(e){error(e.message);$('account-loading').hidden=true;$('account-retry').hidden=false;}
}
$('account-retry').onclick=refresh;
$('account-signout').onclick=async()=>{const button=$('account-signout');button.disabled=true;try{await signOut();location.replace('/');}catch(e){error(e.message);button.disabled=false;}};
$('manage-billing').onclick=async()=>{const button=$('manage-billing');button.disabled=true;try{const {url}=await post('/api/v1/auth/web/portal');location.assign(url);}catch(e){error(e.message);button.disabled=false;}};
window.addEventListener('pageshow',event=>{if(event.persisted)refresh();});
window.addEventListener('focus',refresh);
window.addEventListener('storage',event=>{if(event.key==='aura-session-change')refresh();});
refresh();
