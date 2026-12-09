import {readSession,startDestination} from './session.js';
const bar=document.querySelector('.topbar');
if(bar && !matchMedia('(prefers-reduced-motion: reduce)').matches){
  const onScroll=()=>bar.classList.toggle('is-scrolled', window.scrollY>12);
  onScroll();
  window.addEventListener('scroll', onScroll, {passive:true});
}
const account=document.getElementById('nav-account');
const starts=[...document.querySelectorAll('[data-start]')];
if(account){account.hidden=true;account.onclick=()=>location.assign(account.dataset.href || '/login?next=/account');}
let revision=0;
async function refresh(fresh=false) {
  const run=++revision;
  try{
    const state=await readSession({fresh});if(run!==revision)return;
    document.documentElement.dataset.auraPaid=state.paid?'1':'';
    if(account){account.textContent=state.signedIn?'Account':'Sign in';account.dataset.href=state.signedIn?'/account':'/login?next=/account';account.hidden=false;}
    for(const link of starts) {
      link.href=startDestination(state);
      const needsUpgrade=state.paywall && !state.paid && !(state.freeLeft>0);
      const label=link.querySelector('[data-start-label]') || link;
      label.textContent=state.signedIn?(needsUpgrade?'Upgrade':'Go to account'):'Get started';
      if(link.closest('.topbar-actions'))link.hidden=state.signedIn && (!state.paywall || state.paid || state.freeLeft>0);
    }
  }catch{
    // /start resolves the real cookie session on the server, including when
    // this page's session request failed. Do not label the user signed out.
    for(const link of starts)link.href='/start';
  }
}
refresh();
window.addEventListener('pageshow',event=>{if(event.persisted)refresh(true);});
window.addEventListener('focus',()=>refresh(true));
window.addEventListener('storage',event=>{if(event.key==='aura-session-change')refresh(true);});
