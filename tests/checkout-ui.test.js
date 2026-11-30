import test from 'node:test';
import assert from 'node:assert/strict';
test('checkout lets Stripe collect required billing data, forwards wallet events and prevents duplicate confirmation',async()=>{
 const ids=['pay-error','pay-retry','pay-logout','pay-status','pay-content','pay-account','pay','due','line-price','express-checkout','pay-or'];
 const nodes=Object.fromEntries(ids.map(id=>[id,{hidden:true,disabled:true,textContent:id==='pay'?'Start my $1 trial':''}]));
 globalThis.document={getElementById:id=>nodes[id]};
 globalThis.location={origin:'https://example.test',assign:()=>assert.fail('Unexpected redirect'),replace:()=>assert.fail('Unexpected redirect'),reload:()=>{}};
 let paymentOptions,expressHandlers={},confirmCalls=0,lastConfirm,change,reads=0;
 const total={get amount(){reads++;return '$1.00';}};
 const session={canConfirm:true,total:{total}};
 let finish;
 const actions={getSession:()=>session,confirm:async options=>{confirmCalls++;lastConfirm=options;await new Promise(resolve=>finish=resolve);return {type:'error',error:{message:'Test card declined'}};}};
 const checkout={on:(type,fn)=>{change=fn;},loadActions:async()=>({type:'success',actions}),createPaymentElement:options=>{
   paymentOptions=options;
   // Stripe requires every hidden field to be supplied at confirm time.
   for(const [name,value] of Object.entries(options.fields.billingDetails))assert.notEqual(value,'never',`unsupplied ${name}`);
   return {mount:()=>{}};
 },createExpressCheckoutElement:()=>({on:(type,fn)=>{expressHandlers[type]=fn;},mount:()=>{}})};
 globalThis.window={Stripe:()=>({initCheckoutElementsSdk:()=>checkout})};
 globalThis.fetch=async url=>({ok:true,json:async()=>String(url).endsWith('/session')?{signedIn:true,paywall:true,paid:false,email:'test@example.com',introEligible:true}:{clientSecret:'fake-test-session',publishableKey:'fake-test-key'}});
 await import('../docs/pay.js');
 assert.equal(paymentOptions.fields.billingDetails.address,'if_required');
 assert.equal(nodes.pay.disabled,false);assert.equal(nodes.due.textContent,'$1.00');
 const first=nodes.pay.onclick();await new Promise(resolve=>setImmediate(resolve));
 await nodes.pay.onclick();assert.equal(confirmCalls,1);
 change(session);assert.equal(nodes.pay.disabled,true,'a session update must not enable a pending payment');
 finish();await first;assert.equal(nodes['pay-error'].textContent,'Test card declined');assert.equal(nodes.pay.disabled,false);
 assert.ok(reads>0,'Stripe total is read and displayed before confirming');
 const event={type:'wallet-confirm'};const wallet=expressHandlers.confirm(event);await new Promise(resolve=>setImmediate(resolve));
 assert.equal(lastConfirm.expressCheckoutConfirmEvent,event);finish();await wallet;
 assert.equal(confirmCalls,2);
});
