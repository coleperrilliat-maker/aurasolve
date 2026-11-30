// Fake Chrome transport for the local login preview. Does not connect to the real extension/API.
const state=new URLSearchParams(location.search).get('state') || 'out';
const local={auraSession:state==='out'?undefined:'test-session'},session={},listeners=[];
const storage=(data,area)=>({get:async key=>({[key]:data[key]}),set:async values=>{Object.assign(data,values);},remove:async key=>{const oldValue=data[key];delete data[key];listeners.forEach(fn=>fn({[key]:{oldValue}},area));}});
window.chrome={storage:{local:storage(local,'local'),session:storage(session,'session'),onChanged:{addListener:fn=>listeners.push(fn)}},runtime:{getManifest:()=>({content_scripts:[]}),sendMessage:async message=>{
  if(message.type==='startWebLogin'){document.getElementById('gate-note').textContent='Preview: sign-in tab opened once.';}
  return {ok:true,data:{on:false,configured:true}};
}},tabs:{query:async()=>[{id:1}],create:async()=>({id:2})},permissions:{contains:async()=>true},commands:{getAll:async()=>[]}};
window.fetch=async url=>{
  if(String(url).includes('/install'))return {ok:true,json:async()=>({token:'fixture'})};
  if(state==='offline')throw new Error('Connection unavailable. Please try again.');
  return {ok:true,json:async()=>({signedIn:true,email:'preview@example.com',paywall:true,paid:state==='paid',plan:'weekly'})};
};
