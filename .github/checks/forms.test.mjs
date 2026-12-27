// Local, simulated service calls only. The mock rejects every unexpected URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const root=resolve(process.env.ISC_TEST_ROOT || '.');
async function handler(path){
  const raw=await readFile(resolve(root,path),'utf8');
  return (await import('data:text/javascript;base64,'+Buffer.from(raw).toString('base64'))).onRequestPost;
}
const submit=await handler('functions/api/submit.js');
const subscribe=await handler('functions/api/subscribe.js');
const env={TURNSTILE_SECRET_KEY:'fixture-only',RESEND_API_KEY:'fixture-only',MAILCHIMP_API_KEY:'fixture-only',MAILCHIMP_LIST_ID:'fixture-only',MAILCHIMP_DATACENTER:'us00'};
const base='https://www.isccredit.com';
const siteverify='https://challenges.cloudflare.com/turnstile/v0/siteverify';
const resend='https://api.resend.com/emails';
const mockMailchimp='https://us00.api.mailchimp.com';
function req(path,fields,referer=base+'/contact/'){
 const f=new FormData();for(const [k,v] of Object.entries(fields))f.append(k,v);
 return new Request(base+path,{method:'POST',body:f,headers:{Referer:referer}});
}
const lead={'name':'Synthetic Test','email':'fixture@example.invalid','company':'Synthetic Company','cf-turnstile-response':'fixture-token'};
const news={EMAIL:'fixture@example.invalid',FNAME:'Synthetic',form_type:'newsletter',resource_tag:'Newsletter Signup - Insights','cf-turnstile-response':'fixture-token'};
function json(b,status=200){return new Response(JSON.stringify(b),{status,headers:{'Content-Type':'application/json'}})}
async function mock(routes,fn){
 const old=globalThis.fetch;const calls=[];
 globalThis.fetch=async(url,opt={})=>{const u=String(url);calls.push({u,method:opt.method,body:opt.body});const x=routes.shift();assert.ok(x,'unexpected outbound call');assert.ok(x.match(u,opt),'unexpected mocked route');return x.response()};
 try{await fn(calls);assert.equal(routes.length,0,'all expected mocked calls consumed')}finally{globalThis.fetch=old}
}
const verification=ok=>({match:u=>u===siteverify,response:()=>json({success:ok})});
const email=ok=>({match:(u,o)=>u===resend&&o.method==='POST',response:()=>json({id:'fixture'},ok?200:503)});
const member=(method,status,body,tag=false)=>({match:(u,o)=>u.startsWith(mockMailchimp+'/3.0/lists/')&&o.method===method&&u.endsWith('/tags')===tag,response:()=>status===204?new Response(null,{status}):json(body,status)});
test('lead: missing challenge never calls a service',async()=>{await mock([],async()=>{const {['cf-turnstile-response']:_,...data}=lead;const r=await submit({request:req('/api/submit',data),env});assert.equal(r.status,400)})});
test('lead: failed challenge never dispatches mail',async()=>{await mock([verification(false)],async()=>{const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,400)})});
test('lead: successful verified synthetic request redirects to success',async()=>{await mock([verification(true),email(true)],async(calls)=>{const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,303);const u=new URL(r.headers.get('location'));assert.equal(u.origin,base);assert.equal(u.searchParams.get('success'),'true');assert.ok(JSON.parse(calls[1].body).text.includes('Synthetic Test'))})});
test('lead: mail failure is not success',async()=>{await mock([verification(true),email(false)],async()=>{const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,500);assert.equal(r.headers.get('location'),null)})});
test('subscription: missing challenge never calls a service',async()=>{await mock([],async()=>{const {['cf-turnstile-response']:_,...data}=news;const r=await subscribe({request:req('/api/subscribe',data),env});assert.equal(r.status,400)})});
test('subscription: failed challenge never touches audience',async()=>{await mock([verification(false)],async()=>{const r=await subscribe({request:req('/api/subscribe',news),env});assert.equal(r.status,400)})});
test('subscription: invalid email fails after challenge',async()=>{await mock([verification(true)],async()=>{const r=await subscribe({request:req('/api/subscribe',{...news,EMAIL:'invalid'}),env});assert.equal(r.status,400)})});
test('subscription: unapproved tag fails',async()=>{await mock([verification(true)],async()=>{const r=await subscribe({request:req('/api/subscribe',{...news,resource_tag:'Synthetic bad tag'}),env});assert.equal(r.status,400)})});
test('subscription: wrong form tag fails',async()=>{await mock([verification(true)],async()=>{const r=await subscribe({request:req('/api/subscribe',{...news,resource_tag:'Resource Download - SmartSelect Guide'}),env});assert.equal(r.status,400)})});
test('subscription: existing subscriber remains subscribed',async()=>{await mock([verification(true),member('GET',200,{status:'subscribed',merge_fields:{FNAME:'Synthetic'}}),member('POST',204,{},true)],async(calls)=>{const r=await subscribe({request:req('/api/subscribe',news),env});assert.deepEqual(await r.json(),{success:true,status:'already_subscribed'});assert.equal(calls.some(x=>x.method==='PUT'),false)})});
test('subscription: existing unsubscribed newsletter contact is moved to pending confirmation',async()=>{await mock([verification(true),member('GET',200,{status:'unsubscribed',merge_fields:{FNAME:'Synthetic'}}),member('PUT',200,{}),member('POST',204,{},true)],async(calls)=>{const r=await subscribe({request:req('/api/subscribe',news),env});assert.deepEqual(await r.json(),{success:true,status:'pending'});assert.equal(JSON.parse(calls[2].body).status,'pending')})});
test('guide: existing unsubscribed contact is not resubscribed',async()=>{const guide={...news,resource_tag:'Resource Download - SmartSelect Guide',form_type:'guide'};await mock([verification(true),member('GET',200,{status:'unsubscribed'}),member('POST',204,{},true)],async(calls)=>{const r=await subscribe({request:req('/api/subscribe',guide),env});assert.deepEqual(await r.json(),{success:true,status:'unsubscribed'});assert.equal(calls.some(x=>x.method==='PUT'),false)})});
test('subscription: new contact follows existing opt-in behavior',async()=>{await mock([verification(true),member('GET',404,{}),member('PUT',200,{}),member('POST',204,{},true)],async(calls)=>{const r=await subscribe({request:req('/api/subscribe',news),env});assert.deepEqual(await r.json(),{success:true,status:'subscribed'});assert.equal(JSON.parse(calls[2].body).status_if_new,'subscribed')})});
