import test from 'node:test';
import assert from 'node:assert/strict';

// The real account controller with local DOM/HTTP doubles; no Stripe requests.
test('account refresh clears a completed checkout and recovers billing and cached-page controls',async()=>{
  class Element {
    hidden=false;disabled=false;textContent='';attrs={};className='';children=[];
    setAttribute(key,value){this.attrs[key]=value;}
    removeAttribute(key){delete this[key];delete this.attrs[key];}
    querySelector(){return this;}
    replaceChildren(){this.children=[];this.textContent='';}
    append(...nodes){for(const node of nodes){if(typeof node==='string')this.textContent+=node;else this.children.push(node);}}
  }
  const ids=['account-loading','account-content','account-error','account-card','account-status','account-email','account-title','account-detail','account-primary','account-retry','account-signout','manage-billing','extension-hint'];
  const nodes=Object.fromEntries(ids.map(id=>[id,new Element()])),events={};
  globalThis.document={getElementById:id=>nodes[id],createElement:()=>new Element()};
  globalThis.window={addEventListener:(type,fn)=>{events[type]=fn;}};
  let replaced,assigned,reads=0,portalCalls=0,waitPortal;
  globalThis.location={href:'https://example.test/account?checkout=complete&session_id=test',search:'?checkout=complete&session_id=test',replace:url=>{replaced=url;},assign:url=>{assigned=url;}};
  globalThis.history={replaceState:(_,__,url)=>{assert.equal(url,'/account');}};
  let state={signedIn:true,paywall:true,paid:true,email:'test@example.com'},defer=null,offline=false;
  globalThis.fetch=async url=>{
    if(url.endsWith('/portal')){portalCalls++;await new Promise(resolve=>waitPortal=resolve);return {ok:true,json:async()=>({url:'https://billing.example.test/account'})};}
    reads++;if(offline)throw new Error('Offline');
    const data=defer?await defer:state;
    return {ok:true,json:async()=>data};
  };
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  await import('../docs/account.js');await flush();
  assert.equal(nodes['account-status'].textContent,'Active');
  assert.equal(nodes['account-primary'].target,'_blank');assert.equal(nodes['manage-billing'].disabled,false);
  const billing=nodes['manage-billing'].onclick();await flush();
  await nodes['manage-billing'].onclick();assert.equal(portalCalls,1);
  waitPortal();await billing;assert.equal(assigned,'https://billing.example.test/account');assert.equal(nodes['manage-billing'].disabled,false);
  // A later unpaid state is no longer treated as an old payment still processing.
  state={...state,paid:false,freeLeft:0};events.pageshow({persisted:true});await flush();
  assert.equal(nodes['account-status'].textContent,'Daily limit reached');assert.equal(nodes['account-primary'].href,'/pay');assert.equal(nodes['account-primary'].hidden,false);
  offline=true;events.focus();await flush();assert.equal(nodes['account-retry'].hidden,false);assert.equal(nodes['manage-billing'].disabled,true);
  offline=false;await nodes['account-retry'].onclick();assert.equal(nodes['account-error'].hidden,true);
  // Rapid focus events share one request. A cross-tab sign-out supersedes it.
  let release;defer=new Promise(resolve=>release=resolve);const before=reads;
  events.focus();events.focus();events.focus();await flush();assert.equal(reads,before+1);
  defer=null;state={signedIn:false};events.storage({key:'aura-session-change'});await flush();
  assert.equal(replaced,'/login?next=/account');assert.equal(nodes['account-content'].hidden,true);
  release({signedIn:true,paywall:true,paid:true,email:'old@example.com'});await flush();
  assert.equal(nodes['account-content'].hidden,true,'late account results must not restore signed-out content');
});
