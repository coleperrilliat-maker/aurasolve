import {account,signOut} from '../background/api.js';
import {sendExtension} from '../shared/messaging.js';
import {accessState,upgradeMessage} from '../shared/access.js';
import {startResetCountdown} from '../shared/reset-timer.js';
export function createAccessGate({onChange=()=>{}}={}) {
  const $=id=>document.getElementById(id),content=$('access-content');
  let state=null,revision=0,pending=null,loginPending=false,checkoutPending=false,stopTimer=null;
  function paint(kind,message='',info=false) {
    const locked=kind==='signin'||kind==='plan'||kind==='error';
    document.body.classList.toggle('access-locked',locked);content.inert=locked;
    if(locked)content.setAttribute('aria-hidden','true');else content.removeAttribute('aria-hidden');
    $('gate').hidden=!locked;
    $('gate-title').textContent=({signin:'Sign in to use AuraSolve',plan:'Upgrade to Pro',error:'Unable to connect'})[kind] || '';
    $('gate-copy').textContent=kind==='signin'?'Sign in to start solving homework in Chrome.':kind==='plan'?upgradeMessage(state):'Your tools stay locked until your account can be checked.';
    $('gate-login').hidden=!['signin','plan'].includes(kind);$('gate-login').disabled=loginPending || checkoutPending;
    $('gate-login').textContent=kind==='plan'?(checkoutPending?'Opening checkout…':'Get Pro · $0.99'):loginPending?'Continue in your browser':'Sign in';
    $('gate-retry').hidden=!(kind==='error' || kind==='plan' || loginPending);
    $('gate-retry').textContent=loginPending?'Open sign-in again':kind==='plan'?'Already upgraded? Refresh':'Try again';
    $('gate-signout').hidden=kind!=='plan';
    $('gate-note').classList?.toggle?.('info',Boolean(info));
    $('gate-note').textContent=message;
    stopTimer?.();
    stopTimer=null;
    const timer=$('gate-timer');
    if(timer){
      if(kind==='plan' && Number(state?.freeTotal)>0) stopTimer=startResetCountdown(timer,state,{prefix:'Free resets in'});
      else{timer.hidden=true;timer.textContent='';}
    }
    onChange(kind==='ready' || kind==='plan' || kind==='signin'?state:null);
  }
  async function refresh({changed=false}={}) {
    if(pending && !changed)return pending;
    const run=++revision;
    if(changed){state=null;loginPending=false;checkoutPending=false;}
    const work=(async()=>{
      try {const next=await account();if(run!==revision)return;state=next;loginPending=false;checkoutPending=false;paint(accessState(state));}
      catch(error){if(run===revision)paint('error',error.message);}
      finally{if(run===revision)pending=null;}
    })();pending=work;return work;
  }
  async function login() {
    if(loginPending || checkoutPending)return;
    if(accessState(state)==='plan') {
      checkoutPending=true;paint('plan');
      try {
        const res=await sendExtension({type:'startCheckout',plan:'weekly'});
        checkoutPending=false;
        if(res?.paid){await refresh({changed:true});return;}
        paint('plan','Finish checkout in the new tab. AuraSolve unlocks automatically.',true);
      } catch(error) {
        checkoutPending=false;
        paint('plan',error.message);
      }
      return;
    }
    loginPending=true;paint('signin');
    try{await sendExtension({type:'startWebLogin'});}
    catch(error){loginPending=false;paint('signin',error.message);}
  }
  $('gate-login').onclick=login;
  $('gate-retry').onclick=()=>{if(loginPending){loginPending=false;login();}else refresh({changed:true});};
  $('gate-signout').onclick=async()=>{try{await signOut();await refresh({changed:true});}catch(error){$('gate-note').textContent=error.message;}};
  chrome.storage.onChanged?.addListener((changes,area)=>{if(area==='local' && (changes.auraSession || changes.auraAccountUpdated))refresh({changed:true});});
  window.addEventListener('focus',()=>refresh());
  window.addEventListener('aura-access-required',()=>refresh({changed:true}));
  content.inert=false;content.removeAttribute('aria-hidden');$('gate').hidden=true;
  document.body.classList.toggle('access-locked',false);
  refresh();
  return {refresh,login};
}
