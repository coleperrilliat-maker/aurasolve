import {account,signOut} from '../background/api.js';
import {sendExtension} from '../shared/messaging.js';
import {accessState} from '../shared/access.js';
export function createAccessGate({onChange=()=>{}}={}) {
  const $=id=>document.getElementById(id),content=$('access-content');
  let state=null,revision=0,pending=null,loginPending=false;
  function paint(kind,message='') {
    const locked=kind==='signin'||kind==='plan'||kind==='error';
    document.body.classList.toggle('access-locked',locked);content.inert=locked;
    if(locked)content.setAttribute('aria-hidden','true');else content.removeAttribute('aria-hidden');
    $('gate').hidden=!locked;
    $('gate-title').textContent=({signin:'Sign in to use AuraSolve',plan:'Choose a plan to continue',error:'Unable to connect'})[kind] || '';
    $('gate-copy').textContent=kind==='signin'?'Sign in before using the switch, screenshots, or chat.':kind==='plan'?`Signed in as ${state?.email || 'your account'}. Choose a plan to unlock your tools.`:'Your tools stay locked until your account can be checked.';
    $('gate-login').hidden=!['signin','plan'].includes(kind);$('gate-login').disabled=loginPending;
    $('gate-login').textContent=kind==='plan'?'Choose a plan':loginPending?'Continue in your browser':'Sign in';
    $('gate-retry').hidden=!(kind==='error' || kind==='plan' || loginPending);
    $('gate-retry').textContent=loginPending?'Open sign-in again':kind==='plan'?'Refresh access':'Try again';
    $('gate-signout').hidden=kind!=='plan';
    $('gate-note').textContent=message;
    onChange(kind==='ready' || kind==='plan' || kind==='signin'?state:null);
  }
  async function refresh({changed=false}={}) {
    if(pending && !changed)return pending;
    const run=++revision;
    if(changed){state=null;loginPending=false;}
    const work=(async()=>{
      try {const next=await account();if(run!==revision)return;state=next;loginPending=false;paint(accessState(state));}
      catch(error){if(run===revision)paint('error',error.message);}
      finally{if(run===revision)pending=null;}
    })();pending=work;return work;
  }
  async function login() {
    if(loginPending)return;
    if(accessState(state)==='plan'){try{await chrome.tabs.create({url:'https://aurasolve.io/pay'});}catch(error){paint('plan',error.message);}return;}
    loginPending=true;paint('signin');
    try{await sendExtension({type:'startWebLogin'});}
    catch(error){loginPending=false;paint('signin',error.message);}
  }
  $('gate-login').onclick=login;
  $('gate-retry').onclick=()=>{if(loginPending){loginPending=false;login();}else refresh();};
  $('gate-signout').onclick=async()=>{try{await signOut();await refresh({changed:true});}catch(error){$('gate-note').textContent=error.message;}};
  chrome.storage.onChanged?.addListener((changes,area)=>{if(area==='local' && changes.auraSession)refresh({changed:true});});
  window.addEventListener('focus',()=>refresh());
  window.addEventListener('aura-access-required',()=>refresh({changed:true}));
  content.inert=false;content.removeAttribute('aria-hidden');$('gate').hidden=true;
  document.body.classList.toggle('access-locked',false);
  refresh();
  return {refresh,login};
}
