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


test('Fill solves and applies without any signature and without auto-advancing or submitting',async()=>{
  await request({type:'stop'});
  assert.equal(session['grant:1'],undefined);
  const result=await request({type:'solve',mode:'field'});
  assert.equal(result.ok,true);
  clickedKind=null;
  const filled=await request({type:'apply',planId:result.data.planId});
  assert.equal(filled.ok,true);
  assert.equal(filled.data.submitted,false);
  assert.equal(filled.data.advanced,'none');
  assert.equal(clickedKind,null);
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
  const [first, second]=await Promise.all([
    request({type:'toggleHighlight'}),
    panelRequest({type:'toggleHighlight', tabId:1}),
  ]);
  assert.equal(first.ok,true);
  assert.equal(first.data.on,true);
  assert.equal(second.ok,true);
  assert.equal(second.data.on,true);
  const third=await request({type:'toggleHighlight'});
  assert.equal(third.ok,true);
  assert.equal(third.data.on,true);
  // Explicit popup switch turns it off immediately without waiting for debounce.
  const off=await panelRequest({type:'setHighlight', tabId:1, on:false});
  assert.equal(off.ok,true);
  assert.equal(off.data.on,false);
  // Solve mode follows the tab through one site and stops at another site.
  const onAgain=await panelRequest({type:'setHighlight', tabId:1, on:true});
  assert.equal(onAgain.data.on,true);
  tabUpdated(1,{url:'http://127.0.0.1:3000/courses/1/quizzes/15/take#q1'},{url:'http://127.0.0.1:3000/courses/1/quizzes/15/take#q1'});
  tabUpdated(1,{url:'http://127.0.0.1:3000/courses/1/quizzes/15/take#q2'},{url:'http://127.0.0.1:3000/courses/1/quizzes/15/take#q2'});
  assert.equal((await panelRequest({type:'highlightStatus', tabId:1})).data.on,true);
  const next='http://127.0.0.1:3000/courses/1/quizzes/15/take/questions/2';
  tabUpdated(1,{status:'loading',url:next},{url:next});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await panelRequest({type:'highlightStatus', tabId:1})).data.on,true);
  assert.equal((await new Promise(resolve=>listener({type:'highlightHere'},{id:'unit-test',tab:{id:1,url:next},frameId:0},resolve))).data.on,true);
  tabUpdated(1,{url:'https://news.example.org/'},{url:'https://news.example.org/'});
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await panelRequest({type:'highlightStatus', tabId:1})).data.on,false);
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

test('quickSolve sends text-only by default and attaches a cropped screenshot when needsVision is true',async()=>{
  const originalFetch=globalThis.fetch;
  const bodies=[];
  const beforeCaptured=captured;
  globalThis.fetch=async(url,options)=>{
    if(String(url).includes('/api/v1/ask')){
      bodies.push(JSON.parse(options.body));
      return {ok:true,json:async()=>({reply:'Question 1: B'})};
    }
    return originalFetch(url,options);
  };
  try {
    const textOnly=await request({type:'quickSolve',prompt:'Question 1: 5 + 5?\nA. 7\nB. 10',needsVision:false});
    assert.equal(textOnly.ok,true);
    assert.equal(textOnly.data.reply,'Question 1: B');
    assert.equal(textOnly.data.usedVision,false);
    assert.equal(captured,beforeCaptured);
    assert.equal(bodies[0].image,undefined);
    assert.equal(bodies[0].effort,'low');

    const withVision=await request({type:'quickSolve',prompt:'Question 2: [image]\nA. 1\nB. 2',needsVision:true,rect:{x:10,y:20,width:400,height:200},devicePixelRatio:1,fullTab:false});
    assert.equal(withVision.ok,true);
    assert.equal(withVision.data.usedVision,true);
    assert.equal(captured,beforeCaptured+1);
    assert.match(bodies[1].image,/^data:image\/jpeg;base64,/);
    assert.equal(bodies[1].effort,'low');

    const matching=await request({type:'quickSolve',prompt:'Question 17: Match each...',effort:'medium',needsVision:false});
    assert.equal(matching.ok,true);
    assert.equal(bodies[2].effort,'medium');
  } finally {globalThis.fetch=originalFetch;}
});

test('non-visual MML field solve uses low effort for speed while visual questions keep default effort',async()=>{
  const originalFetch=globalThis.fetch;
  const bodies=[];
  globalThis.fetch=async(url,options)=>{
    if(String(url).includes('/api/v1/solve')){
      bodies.push(JSON.parse(options.body));
      return {ok:true,json:async()=>({solution:{supported:true,confidence:.97,answer:'4',explanation:'Solve.',actions:[{kind:'text',target:'f1',value:'4'}],warnings:[]}})};
    }
    return originalFetch(url,options);
  };
  try {
    const fast=await request({type:'solve',mode:'field'});
    assert.equal(fast.ok,true);
    assert.equal(bodies[0].effort,'low');

    const withImg=await request({type:'solve',mode:'field',image:'data:image/png;base64,iVBORw0KGgo='});
    assert.equal(withImg.ok,true);
    assert.equal(bodies[1].effort,'medium');
  } finally {globalThis.fetch=originalFetch;}
});

test('MyMathLab child-frame highlight solves even when top frame has no app.js (e.g. embedded in Canvas)',async()=>{
  const originalExecute=chrome.scripting.executeScript;
  const originalTabsGet=chrome.tabs.get;
  chrome.tabs.get=async()=>({id:1,windowId:1,active:true,url:'https://canvas.university.edu/courses/10/assignments/55',title:'Homework'});
  chrome.scripting.executeScript=async input=>{
    if(input.world==='MAIN')return [{result:true}];
    if(!input.args && !input.files){
      // Frame 0 (Canvas) returns null because skipApp=true; child frame 4 (MyMathLab) returns the question.
      return [
        {frameId:0,documentId:'canvas-top',result:null},
        {frameId:4,documentId:'mml-frame',result:{...state,url:'https://xlitemprod.pearsoncmg.com/Player/Player.aspx',question:'Solve 3x + 7 = 22',controls:{submit:0,next:0}}}
      ];
    }
    return originalExecute(input);
  };
  try {
    const res=await new Promise(resolve=>listener({type:'solve',mode:'field'},{id:'unit-test',tab:{id:1},frameId:4,documentId:'mml-frame'},resolve));
    assert.equal(res.ok,true);
    assert.equal(res.data.question.frameId,4);
    assert.equal(res.data.question.documentId,'mml-frame');
  } finally {
    chrome.scripting.executeScript=originalExecute;
    chrome.tabs.get=originalTabsGet;
  }
});

test('Solve mode re-attaches highlight scripts when a MyMathLab iframe finishes loading',async()=>{
  const originalExecute=chrome.scripting.executeScript;
  const injectedFiles=[];
  chrome.scripting.executeScript=async input=>{
    if(Array.isArray(input.files))injectedFiles.push(input.files);
    if(typeof input.args?.[0]==='boolean')return [];
    return originalExecute(input);
  };
  try {
    session['highlight:1']='https://mylab.pearson.com/Student/PlayerHomework.aspx';
    tabUpdated(1,{status:'complete'},{id:1,url:'https://mylab.pearson.com/Student/PlayerHomework.aspx'});
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.ok(injectedFiles.some(files=>files.includes('src/content/bootstrap.js')));
  } finally {
    delete session['highlight:1'];
    chrome.scripting.executeScript=originalExecute;
  }
});

test('Cmd+Shift+X at the paywall sets PRO badge and opens the upgrade popup, and checkout return sends you back to your tab',async()=>{
  const originalFetch=globalThis.fetch;
  const originalOpenPopup=chrome.action.openPopup;
  const originalSetBadgeText=chrome.action.setBadgeText;
  const originalTabsCreate=chrome.tabs.create;
  const originalTabsUpdate=chrome.tabs.update;
  const originalTabsRemove=chrome.tabs.remove;
  const originalTabsGet=chrome.tabs.get;
  const originalWindowsUpdate=chrome.windows.update;
  let popupOpened=0;
  const badges=[];
  const focusedTabs=[];
  const closedTabs=[];
  let paidNow=false;
  chrome.action.openPopup=async()=>{popupOpened++;};
  chrome.action.setBadgeText=async arg=>{badges.push(arg);};
  chrome.tabs.create=async ({url})=>({id:99,windowId:1,url});
  chrome.tabs.get=async id=>({id,windowId:1,active:true,url:id===99?'https://checkout.stripe.com/c/pay/cs_test':'https://mylab.pearson.com/Student/PlayerHomework.aspx'});
  chrome.tabs.update=async (id,opts)=>{focusedTabs.push({id,opts});return {id};};
  chrome.tabs.remove=async id=>{closedTabs.push(id);};
  chrome.windows.update=async ()=>{};
  globalThis.fetch=async(url,options)=>{
    if(String(url).includes('/api/v1/account'))return {ok:true,json:async()=>({signedIn:true,paywall:true,paid:paidNow,freeLeft:0,freeTotal:10,email:'student@example.com'})};
    if(String(url).includes('/api/v1/checkout'))return {ok:true,json:async()=>({url:'https://checkout.stripe.com/c/pay/cs_test'})};
    return originalFetch(url,options);
  };
  try {
    // Force fresh account lookup with paywall active (freeLeft: 0, paid: false).
    local.auraSession='paywall-session';
    const toggled=await request({type:'toggleHighlight'});
    assert.equal(toggled.ok,false);
    assert.equal(toggled.code,'paywall');
    await new Promise(resolve=>setTimeout(resolve,15));
    assert.ok(badges.some(b=>b.tabId===1 && b.text==='PRO'));
    assert.equal(popupOpened,1);

    // Click Upgrade -> opens Stripe checkout and remembers source tab 1.
    const started=await request({type:'startCheckout',plan:'weekly'});
    assert.equal(started.ok,true);
    assert.equal(started.data.url,'https://checkout.stripe.com/c/pay/cs_test');

    // User finishes paying on Stripe -> redirects to /account?checkout=complete -> switches back to tab 1 and closes tab 99.
    paidNow=true;
    tabUpdated(99,{url:'https://aurasolve.io/account?checkout=complete&session_id=cs_test_123'},{id:99,url:'https://aurasolve.io/account?checkout=complete&session_id=cs_test_123'});
    await new Promise(resolve=>setTimeout(resolve,40));
    assert.ok(focusedTabs.some(t=>t.id===1 && t.opts?.active===true));
    assert.ok(closedTabs.includes(99));
    assert.ok(badges.some(b=>b.tabId===1 && b.text==='PRO'));
  } finally {
    local.auraSession='unit-session';
    globalThis.fetch=originalFetch;
    chrome.action.openPopup=originalOpenPopup;
    chrome.action.setBadgeText=originalSetBadgeText;
    chrome.tabs.create=originalTabsCreate;
    chrome.tabs.update=originalTabsUpdate;
    chrome.tabs.remove=originalTabsRemove;
    chrome.tabs.get=originalTabsGet;
    chrome.windows.update=originalWindowsUpdate;
  }
});
test('Solve mode turns off when the tab leaves for a site Chrome no longer lets it read',async()=>{
  const originalExecute=chrome.scripting.executeScript;
  session['highlight:1']='https://quiz.example.com/q/1';
  chrome.scripting.executeScript=async()=>{throw new Error('Cannot access contents of the page.');};
  try {
    tabUpdated(1,{status:'complete'},{id:1});
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(session['highlight:1'],undefined);
  } finally {delete session['highlight:1'];chrome.scripting.executeScript=originalExecute;}
});
test('the site check looks up saved layouts only when the page has no readable choices',async()=>{
  const originalExecute=chrome.scripting.executeScript, originalFetch=globalThis.fetch;
  const lookups=[];let single=2;
  const recipe={v:1,list:'div.grid',choice:'div.cell'};
  globalThis.fetch=async(url,options)=>{
    if(!String(url).includes('/api/v1/sites/'))return originalFetch(url,options);
    lookups.push(JSON.parse(options.body));
    return {ok:true,json:async()=>({recipes:[recipe,{v:1,list:null,choice:'button'}]})};
  };
  chrome.scripting.executeScript=async input=>{
    if(input.files)return [];
    const recipes=input.args[0]?.['quiz.example.com'];
    return [{frameId:0,result:{host:'quiz.example.com',origin:'https://quiz.example.com',single:recipes?.length===1?1:single,multiple:0,fields:0,learned:Boolean(recipes),frames:[]}}];
  };
  try {
    const found=await panelRequest({type:'siteCheck',tabId:1});
    assert.equal(found.data.state,'ok');assert.match(found.data.detail,/2 multiple-choice questions/);assert.equal(lookups.length,0);
    single=0;
    const learned=await panelRequest({type:'siteCheck',tabId:1});
    assert.equal(learned.data.state,'ok');assert.ok(learned.data.pills.includes('Learned site'));
    assert.deepEqual(lookups,[{host:'quiz.example.com'}]);
    await panelRequest({type:'siteCheck',tabId:1});
    assert.equal(lookups.length,1,'a second check uses the saved copy');
  } finally {chrome.scripting.executeScript=originalExecute;globalThis.fetch=originalFetch;delete local.siteRecipes;}
});
test('a layout that worked is saved for the account and reported once',async()=>{
  const originalFetch=globalThis.fetch;const sent=[];
  globalThis.fetch=async(url,options)=>{
    if(!String(url).includes('/api/v1/sites/'))return originalFetch(url,options);
    sent.push(JSON.parse(options.body));return {ok:true,json:async()=>({saved:true})};
  };
  const recipe={v:1,list:null,choice:'button.choice'};
  const from=(url,message)=>new Promise(resolve=>listener(message,{id:'unit-test',url,tab:{id:1,url},frameId:0},resolve));
  try {
    await from('https://quiz.example.com/q/1',{type:'siteResult',recipe,ok:true});
    await from('https://quiz.example.com/q/2',{type:'siteResult',recipe,ok:true});
    assert.deepEqual(sent,[{host:'quiz.example.com',recipe,ok:true}]);
    assert.deepEqual(local.siteRecipes['quiz.example.com'].recipes,[recipe]);
    await from('http://192.168.1.5/q',{type:'siteResult',recipe,ok:true});
    await from('https://school.instructure.com/q',{type:'siteResult',recipe,ok:true});
    await from('https://quiz.example.com/q',{type:'siteResult',recipe:{...recipe,choice:'button.a, body'},ok:true});
    assert.equal(sent.length,1);
    await from('https://quiz.example.com/q/3',{type:'siteResult',recipe,ok:false});
    assert.deepEqual(local.siteRecipes['quiz.example.com'].recipes,[]);assert.equal(sent.length,2);
  } finally {globalThis.fetch=originalFetch;delete local.siteRecipes;}
});
