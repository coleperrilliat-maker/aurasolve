// Local-only preview. Uses fake accounts and payment services; never calls Stripe or sends email.
import {createServer as httpServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {createServer,setBillingDeps} from '../server/index.js';
import {issueSession} from '../server/billing.js';
process.env.INSTALL_SECRET='local-preview-only-not-production';
process.env.STRIPE_SECRET_KEY='local-preview-no-stripe';
setBillingDeps({stripe:{account:async email=>{
  if(email==='offline@example.com')throw new Error('Preview connection failure');
  return {email,paid:email==='paid@example.com',plan:'weekly',freeLeft:0};
},checkout:async()=>{throw new Error('Checkout disabled in local preview');}},mailer:async()=>{throw new Error('Email disabled in local preview');}});
const root=resolve(import.meta.dirname,'..');
const [api]=createServer().listeners('request');
httpServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/preview') {
    res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<!doctype html><html><head><title>AuraSolve login preview</title></head><body style="font:16px system-ui;padding:30px"><h1>Local login preview</h1><p>Test accounts only. No purchases or emails.</p><p><a href="/preview/session?state=paid">Paid website account</a> · <a href="/preview/session?state=unpaid">Unpaid website account</a> · <a href="/preview/session?state=offline">Plan lookup unavailable</a> · <a href="/preview/session?state=out">Signed out</a></p><p><a href="/">Home</a> · <a href="/login">Sign in route</a></p><p><a href="/preview/popup?state=out">Signed-out extension</a> · <a href="/preview/popup?state=paid">Paid extension</a> · <a href="/preview/popup?state=unpaid">Unpaid extension</a> · <a href="/preview/popup?state=offline">Offline extension</a></p></body></html>`);return;
  }
  if(url.pathname==='/preview/session') {
    const state=url.searchParams.get('state');
    const email=state==='paid'?'paid@example.com':state==='offline'?'offline@example.com':'new@example.com';
    res.writeHead(302,{'Set-Cookie':`aura_session=${state==='out'?'':issueSession(email)}; Path=/; HttpOnly; SameSite=Lax`,'Location':'/','Cache-Control':'no-store'});res.end();return;
  }
  if(url.pathname==='/preview/popup') {
    const html=await readFile(resolve(root,'src/popup/mini.html'),'utf8');
    res.setHeader('Content-Type','text/html; charset=utf-8');res.end(html.replace('<head>','<head><base href="/src/popup/">').replace('<script type="module" src="mini.js">','<script src="/tests/auth-preview-fixture.js"></script><script type="module" src="mini.js">'));return;
  }
  if(['/src/','/icons/','/tests/'].some(prefix=>url.pathname.startsWith(prefix))) {
    const path=resolve(root,'.'+url.pathname);
    if(!path.startsWith(root+'/')){res.writeHead(404).end();return;}
    try{const bytes=await readFile(path);res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.png':'image/png'})[extname(path)] || 'text/plain');res.end(bytes);}catch{res.writeHead(404).end();}return;
  }
  if(url.pathname==='/analytics.js'){res.setHeader('Content-Type','text/javascript');res.end('');return;}
  api(req,res);
}).listen(4325,'127.0.0.1',()=>console.log('Auth preview: http://127.0.0.1:4325/preview'));
