import test from 'node:test';
import assert from 'node:assert/strict';
let captureFails=false, captured=0, solveCalls=0, lastSnapshot;
let tabUpdated;
let listener, applied=0, nextButton=true, split=false, clickedDocument=null, clickedKind=null, verdict='unknown', staleAfterFill=false, enableOnFill=false;
let prepared=0,fillFails=false,clickFails=false;const executed=[];
const local={auraSession:'unit-session',settings:{model:'test-model'}},session={};
const storage=data=>({setAccessLevel:async()=>{},get:async key=>({[key]:data[key]}),set:async values=>Object.assign(data,values),remove:async key=>delete data[key]});
const state={url:'https://example.com/practice',context:'Ungraded practice',question:'3x+7=22',fields:[{id:'a1',kind:'text'}],dropTargets:[],selected:'a1',hash:'q1',limitations:[],controls:{submit:1,next:1}};
globalThis.chrome={storage:{local:storage(local),session:storage(session)},runtime:{id:'unit-test',onMessage:{addListener:fn=>listener=fn},getURL:path=>path},action:{setPopup:async()=>{},openPopup:async()=>{},setBadgeText:async()=>{},setBadgeBackgroundColor:async()=>{},onClicked:{addListener:()=>{}}},commands:{onCommand:{addListener:()=>{}}},windows:{getCurrent:async()=>({left:0,top:0,width:1200}),create:async()=>({})},tabs:{onUpdated:{addListener:fn=>tabUpdated=fn},get:async()=>({windowId:1,active:true}),captureVisibleTab:async()=>{if(captureFails)throw new Error('capture failed');captured++;return 'data:image/png;base64,fixture';},onRemoved:{addListener:()=>{}},query:async()=>[{id:1}],sendMessage:async()=>({})},scripting:{executeScript:async input=>{
  if(typeof input.args?.[0]==='boolean')return [];
  if(input.world==='MAIN')return [{result:true}];
  const wrapped=data=>[{result:{ok:true,data}}];
  if(input.args?.[0]==='prepareField'){prepared++;return wrapped({ready:true});}
  if(input.args?.[0]==='dismissFeedback'){verdict='unknown';return wrapped({clicked:true});}
  if(input.args?.[0]==='show')return [{frameId:0,result:{clicked:false,shown:true,count:1,bottom:700,right:900,red:90,kind:'check'}}];
  if(input.args?.[0]==='footer-next' || input.args?.[0]==='locate' || input.args?.[0]==='press'){if(input.args[0]==='press'){clickedKind='next';if(clickFails)throw new Error('Lost click reply');return [{frameId:0,result:{clicked:true,count:1,bottom:700,right:900,red:90}}];}return [{frameId:0,result:{clicked:false,count:1,bottom:700,right:900,red:90}}];}
  if(input.args?.[0]==='clickControl'){clickedDocument=input.target.documentIds[0];clickedKind=input.args[1];if(clickFails)throw new Error('Lost click reply');return wrapped({clicked:true});}
  if(!input.args)return split ? [{frameId:0,documentId:'doc1',result:{...state,question:'',fields:[],selected:null,controls:{submit:1,next:1}}},{frameId:2,documentId:'question-frame',result:{...state,controls:{submit:0,next:0}}}] : [{frameId:0,documentId:'doc1',result:{...state}}];
  if(input.args[0]==='execute'){executed.push(input.args[1]);if(fillFails)return [{result:{ok:false,error:'The page did not retain the requested value.'}}];applied++;if(enableOnFill)state.controls.submit=1;if(staleAfterFill)state.hash='changed-after-fill';return wrapped({filled:1,submitted:input.args[1].submit && !input.args[1].deferSubmit});}
  if(input.args[0]==='feedback')return wrapped({state:input.target.documentIds[0]==='doc1'?verdict:'unknown',text:''});
  if(input.args[0]==='nextProblem')return wrapped({clicked:nextButton});
  throw new Error('Unexpected frame call');
}}};
const solution={answer:'5',explanation:'Subtract 7, divide by 3.',confidence:.99,supported:true,limitation:'',actions:[{kind:'text',target:'a1',value:'5',destination:'',x:null,y:null}]};
globalThis.createImageBitmap=async()=>({width:1800,height:1000});
globalThis.OffscreenCanvas=class {constructor(w,h){this.width=w;this.height=h;}getContext(){return {drawImage(){}};}async convertToBlob(){return new Blob(['fixture']);}};
globalThis.fetch=async (url,options)=>{
  if(String(url).startsWith('data:'))return {blob:async()=>new Blob(['fixture'])};

  if(String(url).includes('/api/v1/install'))return{ok:true,json:async()=>({token:'v1.test.sig'})};
  if(String(url).includes('/health'))return{ok:true,json:async()=>({ok:true,keyConfigured:true,model:'test-model'})};
  if(String(url).includes('/api/v1/account'))return{ok:true,json:async()=>({signedIn:true,paywall:false,email:'test@example.com'})};
  solveCalls++;lastSnapshot=JSON.parse(options.body).snapshot;
  return{ok:true,json:async()=>({solution})};
};
globalThis.__AURA_INSTANT__ = true;
await import('../src/background/worker.js');
const request=message=>new Promise(resolve=>listener(message,{id:'unit-test',tab:{id:1},frameId:0},resolve));
test('worker applies once and invalidates on stop',async()=>{
  assert.equal((await request({type:'inspect'})).data.signed,true);
  let result=await request({type:'solve',mode:'autopilot'});assert.equal(result.ok,true);
  const planId=result.data.planId;
  assert.equal((await request({type:'apply',planId})).ok,true);assert.equal(applied,1);
  assert.equal((await request({type:'apply',planId})).ok,false);assert.equal(applied,1);
  const next=await request({type:'solve',mode:'field'});assert.equal(next.ok,true);
  await request({type:'stop'});
  assert.equal((await request({type:'apply',planId:next.data.planId})).ok,false);assert.equal(applied,1);
  assert.equal(session['grant:1'],undefined);
});
test('page wording no longer blocks a signed AutoPilot run',async()=>{
  state.context='Homework quiz graded';
  await request({type:'consent',statement:'This is not a graded homework assignment',signature:'Student'});
  const result=await request({type:'solve',mode:'autopilot'});assert.equal(result.ok,true);
  assert.equal((await request({type:'apply',planId:result.data.planId})).ok,true);assert.equal(applied,2);
  state.context='Ungraded practice';
});
test('worker rejects changed question snapshots',async()=>{
  const result=await request({type:'solve',mode:'field'});assert.equal(result.ok,true);state.hash='q2';
  const answer=await request({type:'apply',planId:result.data.planId});assert.equal(answer.ok,false);assert.match(answer.error,/question changed/);assert.equal(applied,2);state.hash='q1';
});
test('next problem clicks the page Next button without a signature and reports the old question',async()=>{
  await request({type:'stop'});
  let result=await request({type:'nextProblem'});assert.equal(result.ok,true);assert.deepEqual(result.data,{clicked:true,hash:'q1'});
  nextButton=false;
  result=await request({type:'nextProblem'});assert.equal(result.ok,true);assert.equal(result.data.clicked,false);
  nextButton=true;
});
test('a reviewed field answer can be explicitly submitted once',async()=>{
  await request({type:'consent',statement:'This is not a graded homework assignment',signature:'Student'});
  const before=applied;
  const result=await request({type:'solve',mode:'field'});assert.equal(result.ok,true);
  assert.equal((await request({type:'apply',planId:result.data.planId})).data.submitted,false);
  assert.equal((await request({type:'submitField',planId:result.data.planId})).data.submitted,true);
  assert.equal(applied,before+2);
  assert.equal((await request({type:'submitField',planId:result.data.planId})).ok,false);
});
test('AutoPilot fills a child frame and submits and reads feedback in the parent',async()=>{
  split=true;clickedDocument=null;
  try {
    const result=await request({type:'solve',mode:'autopilot'});assert.equal(result.ok,true);
    assert.equal((await request({type:'apply',planId:result.data.planId})).data.submitted,true);
    assert.equal(clickedDocument,'doc1');
    verdict='correct';
    assert.equal((await request({type:'feedback',planId:result.data.planId})).data.state,'correct');
    assert.equal((await request({type:'next',planId:result.data.planId})).ok,true);
  } finally {split=false;verdict='unknown';}
});
test('changed question after filling prevents submit',async()=>{
  clickedDocument=null;staleAfterFill=true;
  try {
    const result=await request({type:'solve',mode:'autopilot'});
    const appliedResult=await request({type:'apply',planId:result.data.planId});
    assert.equal(appliedResult.ok,false);assert.match(appliedResult.error,/changed/);assert.equal(clickedDocument,null);
    assert.equal(appliedResult.submission,'not_sent');
  } finally {staleAfterFill=false;state.hash='q1';}
});
test('an unsolicited editor mutation is rejected',async()=>{
  const result=await request({type:'writeEditor',planId:'made-up',target:'a1'});
  assert.equal(result.ok,false);assert.match(result.error,/no longer active/);
});
test('missing answer controls still return tutoring instead of a click-first error',async()=>{
  const fields=state.fields, selected=state.selected;
  state.fields=[];state.selected=null;
  try {
    const result=await request({type:'solve',mode:'field'});
    assert.equal(result.ok,true);
    assert.ok(result.data.solution.explanation);
    assert.equal(result.data.solution.supported,false);
    assert.deepEqual(result.data.solution.actions,[]);
    assert.match(result.data.solution.limitation,/could not detect/);
  } finally {state.fields=fields;state.selected=selected;}
});


test('Fill solves and applies without any signature',async()=>{
  await request({type:'stop'});
  assert.equal(session['grant:1'],undefined);
  const result=await request({type:'solve',mode:'field'});
  assert.equal(result.ok,true);
  clickedKind=null;
  const filled=await request({type:'apply',planId:result.data.planId});
  assert.equal(filled.ok,true);
  assert.equal(filled.data.submitted,false);
  assert.equal(filled.data.advanced,'next');
  assert.equal(clickedKind,'next');
  assert.equal(session['grant:1'],undefined);
});
test('a visual question never silently falls back to text when capture fails',async()=>{
  state.visual=true;captureFails=true;
  try {
    const result=await request({type:'solve',mode:'field'});
    assert.equal(result.ok,false);
    assert.match(result.error,/Could not capture the question image/);
  } finally {state.visual=false;captureFails=false;}
});

test('a proof made only of dropdowns still sends its diagram',async()=>{
  const fields=state.fields, visual=state.visual, question=state.question, limitations=state.limitations;
  state.fields=[
    {id:'FL1',kind:'select',options:[{value:'FL1-0',label:'Given'}]},
    {id:'FL2',kind:'select',options:[{value:'FL2-0',label:'Definition of midpoint'}]}
  ];
  state.visual=true;
  state.question='Complete the proof. [figure 1]';
  state.limitations=['A diagram needs a screenshot to read.'];
  const before=solveCalls, shots=captured;
  try {
    const result=await request({type:'solve',mode:'field'});
    assert.equal(result.ok,true);
    assert.equal(captured,shots+1);
    assert.equal(solveCalls,before+1);
    assert.equal(lastSnapshot.visual,true);
    assert.match(lastSnapshot.image,/^data:image\/jpeg;base64,/);
    assert.deepEqual(lastSnapshot.limitations,[]);
  } finally {
    state.fields=fields;state.visual=visual;state.question=question;state.limitations=limitations;
  }
});
test('text questions also send a page screenshot, and a failed capture does not block them',async()=>{
  state.visual=false;
  const before=solveCalls, shots=captured;
  const result=await request({type:'solve',mode:'field'});
  assert.equal(result.ok,true);
  assert.equal(solveCalls,before+1);assert.equal(captured,shots+1);
  assert.match(lastSnapshot.image,/^data:image\/jpeg;base64,/);
  captureFails=true;
  try {
    const blind=await request({type:'solve',mode:'field'});
    assert.equal(blind.ok,true);
    assert.equal(lastSnapshot.image,undefined);
  } finally {captureFails=false;}
});
test('drawing the next figure is explained from a screenshot and is not filled',async()=>{
  const calls=solveCalls,shots=captured;
  state.question='Study the list of figures below. Use the pattern to draw the next figure in the list.';
  state.fields=[];state.visual=false;
  try {
    await request({type:'consent',statement:'This is not a graded homework assignment',signature:'Student'});
    const result=await request({type:'solve',mode:'autopilot'});
    assert.equal(result.ok,true);
    assert.equal(result.data.solution.supported,false);
    assert.match(result.data.solution.limitation,/draw the next figure/);
    assert.match(result.data.solution.limitation,/Nothing was filled/);
    assert.equal(solveCalls,calls+1);assert.equal(captured,shots+1);
  } finally {
    state.question='3x+7=22';state.fields=[{id:'a1',kind:'text'}];state.visual=false;
  }
});
test('an image-based question sends one screenshot of the question and its choices',async()=>{
  let drawn;
  const Original=globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas=class {constructor(w,h){this.width=w;this.height=h;}getContext(){return {drawImage(...args){drawn=args;}};}async convertToBlob(){return new Blob(['fixture']);}};
  const fields=state.fields, question=state.question;
  state.imageBased=true;state.visual=false;
  state.rect={x:100,y:40,width:500,height:360};state.devicePixelRatio=2;
  state.fields=[{id:'a',kind:'radio',label:'A.'},{id:'b',kind:'radio',label:'B.'}];
  state.question='Study the list of figures below. Use the pattern to draw the next figure in the list.';
  const shots=captured;
  try {
    const result=await request({type:'solve',mode:'field'});
    assert.equal(result.ok,true);
    assert.equal(result.data.solution.supported,true);
    assert.equal(lastSnapshot.imageBased,true);
    assert.match(lastSnapshot.image,/^data:image\/jpeg;base64,/);
    assert.equal(captured,shots+1);
    assert.deepEqual(drawn.slice(1,5),[168,48,1064,784]);
  } finally {
    globalThis.OffscreenCanvas=Original;
    state.imageBased=false;state.visual=false;state.rect=undefined;state.devicePixelRatio=undefined;
    state.fields=fields;state.question=question;
  }
});
test('visual questions include a screenshot in the same single solve call',async()=>{
  state.visual=true;
  const before=solveCalls,shots=captured;
  try {
    const result=await request({type:'solve',mode:'field'});
    assert.equal(result.ok,true);
    assert.equal(solveCalls,before+1);assert.equal(captured,shots+1);
    assert.match(lastSnapshot.image,/^data:image\/jpeg;base64,/);
  }finally{state.visual=false;}
});

test('AutoPilot fills before resolving a submit button disabled until input',async()=>{
 await request({type:'consent',statement:'This is not a graded homework assignment',signature:'Student'});
 state.controls.submit=0;enableOnFill=true;clickedDocument=null;
 try{
  const result=await request({type:'solve',mode:'autopilot'});
  const response=await request({type:'apply',planId:result.data.planId});
  assert.equal(response.ok,true);assert.equal(response.data.submitted,true);
  assert.equal(clickedDocument,'doc1');
  assert.equal(executed.at(-1).submit,false);assert.equal(executed.at(-1).requireComplete,true);
 }finally{enableOnFill=false;state.controls.submit=1;}
});

test('a pre-test with Next and no Check answer advances with Next',async()=>{
 await request({type:'consent',statement:'This is not a graded homework assignment',signature:'Student'});
 const controls=state.controls;
 state.controls={submit:0,submitPresent:0,next:1};clickedKind=null;
 try{
  const result=await request({type:'solve',mode:'autopilot'});
  const response=await request({type:'apply',planId:result.data.planId});
  assert.equal(response.ok,true);assert.equal(response.data.submitted,true);
  assert.equal(clickedKind,'next');
 }finally{state.controls=controls;}
});
test('Fill and AutoPilot prepare and fill through the same non-submitting executor',async()=>{
 const before=prepared;
 for(const mode of ['field','autopilot']){
  const result=await request({type:'solve',mode});assert.equal(result.ok,true);
  assert.equal((await request({type:'apply',planId:result.data.planId})).ok,true);
  assert.equal(executed.at(-1).submit,false);
  assert.equal(executed.at(-1).requireComplete,mode==='autopilot');
 }
 assert.equal(prepared,before+2);
});
test('failed fill reports no submission and never clicks Check answer',async()=>{
 const result=await request({type:'solve',mode:'autopilot'});fillFails=true;clickedDocument=null;
 try{
  const response=await request({type:'apply',planId:result.data.planId});
  assert.equal(response.ok,false);assert.equal(response.submission,'not_sent');
  assert.match(response.error,/retain/);assert.equal(clickedDocument,null);
 }finally{fillFails=false;}
});
test('lost submit reply stays unknown and prevents replaying a reviewed field',async()=>{
 const result=await request({type:'solve',mode:'field'}),planId=result.data.planId;
 await request({type:'apply',planId});clickFails=true;
 try{
  const response=await request({type:'submitField',planId});
  assert.equal(response.ok,false);assert.equal(response.submission,'unknown');
 }finally{clickFails=false;}
 clickedDocument=null;
 assert.equal((await request({type:'submitField',planId})).ok,false);
 assert.equal(clickedDocument,null);
});

test('correct popup acknowledgement preserves permission to advance',async()=>{
 await request({type:'consent',statement:'This is not a graded homework assignment',signature:'Student'});
 const result=await request({type:'solve',mode:'autopilot'}),planId=result.data.planId;
 await request({type:'apply',planId});verdict='correct';
 assert.equal((await request({type:'acknowledge',planId})).ok,true);
 assert.equal(verdict,'unknown');
 assert.equal((await request({type:'next',planId})).ok,true);
});
test('incorrect feedback permits similar question but not Next',async()=>{
 const result=await request({type:'solve',mode:'autopilot'}),planId=result.data.planId;
 await request({type:'apply',planId});verdict='incorrect';
 assert.equal((await request({type:'acknowledge',planId})).ok,true);
 assert.equal((await request({type:'next',planId})).ok,false);
 state.controls.similar=1;
 try{assert.equal((await request({type:'similar',planId})).ok,true);}
 finally{delete state.controls.similar;verdict='unknown';}
});
test('feedback in an intermediate frame is found and its OK is clicked',async()=>{
 const original=chrome.scripting.executeScript;
 let middleVerdict='unknown',dismissed=false;
 chrome.scripting.executeScript=async input=>{
  if(!input.args){
   const frames=await original(input);
   return [...frames,{frameId:1,documentId:'middle',result:{...state,question:'',fields:[],selected:null,controls:{}}}];
  }
  if(input.args[0]==='feedback' && input.target.documentIds[0]==='middle')
   return [{result:{ok:true,data:{state:middleVerdict,text:'Fantastic!'}}}];
  if(input.args[0]==='dismissFeedback'){
   if(input.target.documentIds[0]==='middle'){dismissed=true;middleVerdict='unknown';return [{result:{ok:true,data:{clicked:true}}}];}
   return [{result:{ok:true,data:{clicked:false}}}];
  }
  return original(input);
 };
 try {
  await request({type:'consent',statement:'This is not a graded homework assignment',signature:'Student'});
  const answer=await request({type:'solve',mode:'autopilot'}),planId=answer.data.planId;
  assert.equal((await request({type:'apply',planId})).ok,true);
  middleVerdict='correct';
  assert.equal((await request({type:'feedback',planId})).data.state,'correct');
  assert.equal((await request({type:'acknowledge',planId})).ok,true);
  assert.equal(dismissed,true);
  assert.equal((await request({type:'continuation',planId})).data.controls.submit,1);
 }finally{chrome.scripting.executeScript=original;}
});

const panelRequest=message=>new Promise(resolve=>listener(message,{id:'unit-test'},resolve));
test('Cmd+Shift+X toggles solve mode once when the key is delivered twice',async()=>{
  const first=await request({type:'toggleHighlight'});
  assert.equal(first.ok,true);
  assert.equal(first.data.on,true);
  const second=await request({type:'toggleHighlight'});
  assert.equal(second.ok,true);
  assert.equal(second.data.on,true);
});
test('AutoPilot pins its tab, rejects stale navigation, and rejects replaced runs',async()=>{
 const originalGet=chrome.tabs.get;
 chrome.tabs.get=async id=>({id,windowId:1,active:true});
 state.player={progress:{current:21,part:3,totalParts:3,status:'partial',questions:[{number:21,status:'partial'}]},controls:{submit:1,submitPresent:1,next:1},incompleteWarning:false};
 try{
  await request({type:'consent',statement:'This is not a graded homework assignment',signature:'Student'});
  const opened=await panelRequest({type:'pilotOpen'});assert.equal(opened.ok,true);
  const run=opened.data,base={pilotTabId:1,pilotRunId:run.runId};
  assert.equal(run.view.progress.current,21);assert.equal(run.view.controls.submitPresent,1);
  const {expectedPage}=await import('../src/shared/pilot-engine.js');
  const wrong=await panelRequest({...base,type:'pilotAction',expected:expectedPage(run.view),action:{kind:'next'}});
  assert.equal(wrong.ok,false);assert.match(wrong.error,/no longer ready/);
  const stale=await panelRequest({...base,type:'solve',mode:'autopilot',expected:{...expectedPage(run.view),hash:'stale'}});
  assert.equal(stale.ok,false);assert.match(stale.error,/question changed/);
  chrome.tabs.get=async id=>({id,windowId:1,active:false});
  assert.match((await panelRequest({...base,type:'pilotRead'})).error,/Return to/);
  chrome.tabs.get=async id=>({id,windowId:1,active:true});
  await panelRequest({type:'pilotOpen',pilotTabId:1});
  assert.match((await panelRequest({...base,type:'pilotRead'})).error,/replaced or stopped/);
 }finally{chrome.tabs.get=originalGet;delete state.player;}
});

test('signed-out actions are rejected before capture, solving, or page mutation',async()=>{
  const before={captured,solveCalls,applied};
  delete local.auraSession;
  try {
    for(const type of ['solve','apply','captureScreen','ask','pilotStart','quizPrefetch','formSolve','shotSolve','quickSolve','pressPoint']) {
      const result=await request({type,mode:'field'});
      assert.equal(result.ok,false,type);assert.equal(result.code,'signin',type);
    }
    assert.deepEqual({captured,solveCalls,applied},before);
    assert.equal((await request({type:'stop'})).ok,true);
  } finally {local.auraSession='unit-session';}
});

test('repeated sign-in requests share one PKCE tab and can restart after it closes',async()=>{
  const old={get:chrome.tabs.get,create:chrome.tabs.create,update:chrome.tabs.update};
  const tabs=new Map();let opened=0,focused=0;
  chrome.tabs.create=async input=>{const tab={id:++opened,url:input.url,windowId:1};tabs.set(tab.id,tab);return tab;};
  chrome.tabs.get=async id=>{if(!tabs.has(id))throw new Error('closed');return tabs.get(id);};
  chrome.tabs.update=async()=>{focused++;};chrome.windows.update=async()=>{};
  const login=()=>new Promise(resolve=>listener({type:'startWebLogin'},{id:'unit-test'},resolve));
  try {
    const results=await Promise.all([login(),login(),login()]);assert.ok(results.every(r=>r.ok));assert.equal(opened,1);
    const original=session.loginPending;
    await login();assert.equal(opened,1);assert.equal(focused,1);assert.equal(session.loginPending.state,original.state);
    tabs.delete(1);await login();assert.equal(opened,2);assert.notEqual(session.loginPending.state,original.state);
    assert.match(tabs.get(2).url,/challenge=[A-Za-z0-9_-]{43}/);
  } finally {Object.assign(chrome.tabs,old);delete session.loginPending;}
});
test('a failed extension handoff shows recovery instead of a false success page',async()=>{
  const originalFetch=globalThis.fetch,originalUpdate=chrome.tabs.update;let recovery;
  globalThis.fetch=async url=>String(url).endsWith('/auth/redeem')?{ok:false,status:503,json:async()=>({error:'Temporary connection failure'})}:originalFetch(url);
  chrome.tabs.update=async(id,info)=>{recovery={id,...info};};
  session.loginPending={state:'teststate',verifier:'testverifier',at:Date.now()};
  try {
    tabUpdated(77,{url:'https://aurasolve.io/auth/done?state=teststate&handoff=failure-test'},{});
    for(let i=0;i<10 && !recovery;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(recovery.id,77);assert.equal(new URL(recovery.url).searchParams.get('error'),'connection');assert.equal(session.loginPending,undefined);
  } finally {globalThis.fetch=originalFetch;chrome.tabs.update=originalUpdate;}
});
