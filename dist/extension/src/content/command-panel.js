(()=>{if(globalThis.__auraCommandMount){globalThis.__auraCommandMount(!0);return}const i=async e=>{let r;try{r=await chrome.runtime.sendMessage(e)}catch(o){throw new Error(o?.message||"AuraSolve could not do that.")}if(!r?.ok)throw r?.code==="paywall"&&globalThis.__auraShowPaywall?.(r.error),Object.assign(new Error(r?.error||"AuraSolve could not do that."),{code:r?.code});return r.data||{}},b="aurasolve-command";let t=null,u=!1,s=!1;const g=(e,r)=>{if(u=e,!t)return;const o=t.shadowRoot;o.querySelectorAll("button, input").forEach(a=>{a.dataset.keep||(a.disabled=e)});const n=o.querySelector(".status");r!=null&&(n.textContent=r,n.classList.toggle("error",!1))},f=(e,r=!1)=>{if(!t)return;const o=t.shadowRoot.querySelector(".status");o.textContent=e||"",o.classList.toggle("error",!!(r&&e))},l=e=>{t&&(t.style.visibility=e?"hidden":"visible")};function p(){t?.remove(),t=null,u=!1,s=!1}function y(){if(t?.isConnected)return t;p(),t=document.createElement("div"),t.id=b,t.style.cssText="all:initial;position:fixed;z-index:2147483646;right:20px;bottom:20px;width:312px;";const e=t.attachShadow({mode:"open"});e.innerHTML=`<style>
      *{box-sizing:border-box}
      .card{width:312px;background:#fff;color:#142033;border-radius:22px;padding:8px 16px 16px;font:400 14px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;box-shadow:0 18px 50px rgba(20,32,51,.16),0 0 0 1px rgba(20,32,51,.05)}
      header{position:relative;display:flex;align-items:center;justify-content:flex-end;height:28px;cursor:grab;touch-action:none}
      header.dragging{cursor:grabbing}
      .grip{position:absolute;left:50%;top:7px;transform:translateX(-50%);display:grid;grid-template-columns:repeat(3,4px);gap:3px;pointer-events:none}
      .grip i{width:4px;height:4px;border-radius:50%;background:#c5cad3}
      .icon{width:22px;height:22px;border:0;border-radius:6px;background:transparent;color:#98a2b3;font-size:16px;line-height:1;cursor:pointer}
      .icon:hover{background:#f2f4f7;color:#344054}
      .body{display:flex;flex-direction:column}
      .card.min .body{display:none}
      .actions{display:grid;gap:10px;margin-top:6px}
      .action{height:48px;border:0;border-radius:12px;background:#0b6efd;color:#fff;font:600 16px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;display:flex;align-items:center;justify-content:center;gap:10px;cursor:pointer}
      .action:hover{background:#0558d6}
      .action svg{width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
      .rule{height:1px;margin:14px 0 12px;background:#eceff3}
      form{display:flex;align-items:center;gap:8px;height:48px;padding:4px 4px 4px 14px;border:1px solid #e4e7ec;border-radius:14px}
      input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:#142033;font:15px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif}
      input::placeholder{color:#98a2b3}
      .send{width:40px;height:40px;flex:none;border:0;border-radius:12px;background:#0b6efd;color:#fff;display:grid;place-items:center;cursor:pointer}
      .send:hover{background:#0558d6}
      .send svg{width:18px;height:18px;fill:none;stroke:#fff;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
      button:disabled,input:disabled{opacity:.55;cursor:default}
      .status{margin:10px 2px 0;max-height:88px;overflow:auto;color:#667085;font-size:12.5px;line-height:1.4;white-space:pre-wrap}
      .status:empty{display:none}
      .status.error{color:#c41e3a}
    </style>
    <div class="card" role="region" aria-label="AuraSolve page panel">
      <header>
        <span class="grip" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i></span>
        <button class="icon min" type="button" data-keep aria-label="Minimize">\u2013</button>
        <button class="icon close" type="button" data-keep aria-label="Close">\xD7</button>
      </header>
      <div class="body">
        <div class="actions">
          <button class="action fill" type="button">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.5h5.2L18 9.2V19a1.5 1.5 0 0 1-1.5 1.5h-8A1.5 1.5 0 0 1 7 19V6A1.5 1.5 0 0 1 8.5 4.5z"/><path d="M13 4.8V9h4.2M9 13h6M9 16.5h4"/></svg>
            Fill Full Page
          </button>
          <button class="action shot" type="button">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5H6.2A2.2 2.2 0 0 0 4 7.2V9M16 5h1.8A2.2 2.2 0 0 1 20 7.2V9M20 15v1.8a2.2 2.2 0 0 1-2.2 2.2H16M8 19H6.2A2.2 2.2 0 0 1 4 16.8V15"/></svg>
            Screenshot
          </button>
        </div>
        <div class="rule"></div>
        <form>
          <input type="text" placeholder="Ask anything..." aria-label="Tell AuraSolve what to do" autocomplete="off">
          <button class="send" type="submit" aria-label="Do this">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.2 20 4.5 13.2 20.2 11 13.2z"/></svg>
          </button>
        </form>
        <p class="status" role="status" aria-live="polite"></p>
      </div>
    </div>`;const r=e.querySelector(".card"),o=e.querySelector("header");return e.querySelector(".min").onclick=()=>{s=!s,r.classList.toggle("min",s),e.querySelector(".min").setAttribute("aria-label",s?"Expand":"Minimize")},e.querySelector(".close").onclick=()=>{i({type:"stop"}).catch(()=>{}),i({type:"setCommand",on:!1}).catch(()=>{}),p()},e.querySelector(".fill").onclick=()=>h(async()=>(l(!0),i({type:"fillPage"})),"Filling this page\u2026"),e.querySelector(".shot").onclick=()=>h(async()=>(l(!0),(await i({type:"regionSolve"}))?.cancelled?{note:""}:{note:"Solved the area you selected."}),"Drag over the question."),e.querySelector("form").onsubmit=n=>{n.preventDefault();const a=e.querySelector("input"),d=a.value.trim();d&&(a.value="",h(async()=>(l(!0),i({type:"runCommand",text:d})),"Doing that\u2026"))},o.addEventListener("pointerdown",n=>{if(n.button!==0||n.target.closest("button"))return;const a=t.getBoundingClientRect(),d=n.clientX-a.left,v=n.clientY-a.top;t.style.right="auto",t.style.bottom="auto",t.style.left=`${a.left}px`,t.style.top=`${a.top}px`,o.classList.add("dragging");const m=x=>{const w=Math.max(0,window.innerWidth-t.offsetWidth),k=Math.max(0,window.innerHeight-t.offsetHeight);t.style.left=`${Math.min(w,Math.max(0,x.clientX-d))}px`,t.style.top=`${Math.min(k,Math.max(0,x.clientY-v))}px`},c=()=>{o.classList.remove("dragging"),o.removeEventListener("pointermove",m),o.removeEventListener("pointerup",c),o.removeEventListener("pointercancel",c)};o.addEventListener("pointermove",m),o.addEventListener("pointerup",c),o.addEventListener("pointercancel",c)}),(document.documentElement||document.body).append(t),t}async function h(e,r){if(!u){g(!0,r);try{const o=await e();f(o?.note||"")}catch(o){f(o?.message||"AuraSolve could not do that.",!0)}finally{l(!1),g(!1)}}}globalThis.__auraCommandMount=e=>{e?y():p()};try{chrome.runtime.onMessage.addListener(e=>{e?.type==="commandChanged"&&globalThis.__auraCommandMount(!!e.on)})}catch{}globalThis.__auraCommandMount(!0)})();
