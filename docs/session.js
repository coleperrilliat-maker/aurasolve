// A single, non-persistent session read per page. Never infer a signed-out or
// unpaid account from a failed request, and never trust a browser-cached plan.
let pending=null;
export async function readSession({fresh=false}={}) {
  if(!pending || fresh) {
    const request=fetch('/api/v1/auth/session',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(12000)}).then(async response=>{
      const data=await response.json();
      if(!response.ok || typeof data.signedIn!=='boolean')throw new Error(data.error || 'Unable to check your account. Please try again.');
      return data;
    });
    pending=request;
    request.catch(()=>{if(pending===request)pending=null;});
  }
  return pending;
}
export async function post(path,body={}) {
  const response=await fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'),{status:response.status,...data});
  return data;
}
export function safeNext(value) {
  if(typeof value!=='string' || !value.startsWith('/') || value.startsWith('//'))return '';
  try{const url=new URL(value,location.origin);return url.origin===location.origin && ['/start','/account','/pay','/install','/metrics'].includes(url.pathname)?url.pathname+url.search:'';}catch{return '';}
}
export const startDestination=session=>!session?.signedIn?'/login?next=/start':session.paywall && !session.paid && !(session.freeLeft>0)?'/pay':'/account';
export async function signOut() {await post('/api/v1/auth/web/logout');pending=null;try{localStorage.setItem('aura-session-change',String(Date.now()));}catch{}}
