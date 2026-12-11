import test from 'node:test';
import assert from 'node:assert/strict';
import {accessState} from '../src/shared/access.js';
import {createAccessGate} from '../src/popup/access-gate.js';

class Node {
  hidden=false;disabled=false;inert=false;textContent='';attrs={};
  classList={toggle:()=>{}};
  setAttribute(k,v){this.attrs[k]=v;}
  removeAttribute(k){delete this.attrs[k];}
}
const ids=['access-content','gate','gate-title','gate-copy','gate-login','gate-retry','gate-signout','gate-note'];
const nodes=Object.fromEntries(ids.map(id=>[id,new Node()]));
const events={},local={},listeners=[],sentMessages=[];
let reply={signedIn:true,paywall:true,paid:true,email:'test@example.com'},fail=false,defer=null,loginCalls=0;
globalThis.document={body:new Node(),getElementById:id=>nodes[id]};
globalThis.window={addEventListener:(type,fn)=>{events[type]=fn;}};
globalThis.chrome={storage:{local:{get:async key=>({[key]:local[key]}),remove:async key=>{delete local[key];}},onChanged:{addListener:fn=>listeners.push(fn)}},runtime:{sendMessage:async msg=>{sentMessages.push(msg);if(msg.type==='startWebLogin')loginCalls++;return {ok:true,data:{opened:true}};}}};
globalThis.fetch=async url=>{
  if(url.endsWith('/install'))return {ok:true,json:async()=>({token:'test-install'})};
  if(url.endsWith('/checkout'))return {ok:true,json:async()=>({url:'https://checkout.stripe.com/c/pay/cs_ext_1'})};
  if(fail)throw new Error('Connection failed');
  const data=defer?await defer:reply;
  return {ok:true,json:async()=>data};
};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('access states distinguish sign-in, subscription, free access and verified paid access',()=>{
  assert.equal(accessState(null),'checking');assert.equal(accessState({signedIn:false}),'signin');
  assert.equal(accessState({signedIn:true,paywall:true,paid:false}),'plan');
  assert.equal(accessState({signedIn:true,paywall:true,freeLeft:1}),'ready');
  assert.equal(accessState({signedIn:true,paywall:false}),'ready');
});
test('gate stays out of the way until sign-in or a plan is required, and ignores stale account replies',async()=>{
  const gate=createAccessGate();
  assert.equal(nodes['access-content'].inert,false);assert.equal(nodes.gate.hidden,true);
  await gate.refresh();assert.match(nodes['gate-title'].textContent,/Sign in/);
  await Promise.all([gate.login(),gate.login()]);assert.equal(loginCalls,1);
  local.auraSession='paid';await gate.refresh({changed:true});
  assert.equal(nodes['access-content'].inert,false);assert.equal(nodes.gate.hidden,true);
  fail=true;await gate.refresh();assert.equal(nodes['access-content'].inert,true);
  assert.match(nodes['gate-title'].textContent,/Unable/);assert.equal(nodes['gate-retry'].hidden,false);
  fail=false;reply={signedIn:true,paywall:true,paid:false,freeLeft:0,freeTotal:10,email:'test@example.com'};
  await gate.refresh();assert.equal(nodes['access-content'].inert,true);assert.equal(nodes['gate-title'].textContent,'Upgrade to Pro');assert.equal(nodes['gate-login'].textContent,'Get Pro · $0.99');
  await gate.login();assert.deepEqual(sentMessages.at(-1),{type:'startCheckout',plan:'weekly'});
  // Returning from checkout unlocks automatically via auraAccountUpdated storage notification.
  reply={signedIn:true,paywall:true,paid:true,email:'test@example.com'};
  listeners[0]({auraAccountUpdated:{newValue:Date.now()}},'local');await flush();
  assert.equal(nodes['access-content'].inert,false);assert.equal(nodes.gate.hidden,true);
  let resolve;defer=new Promise(r=>resolve=r);
  const stale=gate.refresh();await flush();
  delete local.auraSession;listeners[0]({auraSession:{oldValue:'paid'}},'local');await flush();
  resolve({signedIn:true,paywall:true,paid:true});await stale;await flush();defer=null;
  assert.equal(nodes['access-content'].inert,true);assert.match(nodes['gate-title'].textContent,/Sign in/);
});
