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
const verification=ok=>({match:u=>u===siteverify,response:()=>json({success:ok,hostname:'www.isccredit.com'})});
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

// Extra isolated tests for the lead endpoint. No actual provider requests.
const contact={...lead,phone:'5550100000','inquiry-type':'Pricing',message:'Synthetic inquiry'};
const lender={'company-name':'Fixture Lender','contact-name':'Synthetic Contact',email:'fixture@example.invalid',phone:'5550100000','lender-type':'Direct lender','monthly-volume':'Under 50 orders/month','los-platform':'Encompass','products-needed':'Credit report','start-date':'Next month',notes:'Synthetic notes','cf-turnstile-response':'fixture-token'};
function leadRequest(host,fields,ref,encoded=false){
 const f=encoded?new URLSearchParams():new FormData();
 for(const [k,v] of Object.entries(fields)) f.append(k,v);
 const headers=ref===undefined?{}:{Referer:ref};
 return new Request('https://'+host+'/api/submit',{method:'POST',body:f,headers});
}
function verifyHost(host){return {match:u=>u===siteverify,response:()=>json({success:true,hostname:host})}}
async function succeeds(request,expected,verified='www.isccredit.com'){
 await mock([verifyHost(verified),email(true)],async calls=>{
  const r=await submit({request,env});assert.equal(r.status,303);
  assert.equal(r.headers.get('location'),expected);
  assert.equal(calls.length,2);
  assert.equal(calls[1].u,resend);
  const payload=JSON.parse(calls[1].body);assert.equal(payload.to,'sales@isccredit.com');
  assert.equal(payload.from,'ISC Website Forms <noreply@isccredit.com>');
  assert.ok(!payload.text.includes('fixture-token'));
 });
}
test('lead: home multipart success',()=>succeeds(leadRequest('www.isccredit.com',lead,base+'/'),base+'/?success=true'));
test('lead: contact multipart success and attribution preserved',()=>succeeds(leadRequest('www.isccredit.com',contact,base+'/contact/?utm_source=fixture'),base+'/contact/?utm_source=fixture&success=true'));
test('lead: lender multipart success',()=>succeeds(leadRequest('www.isccredit.com',lender,base+'/lender-solutions/'),base+'/lender-solutions/?success=true'));
test('lead: no JavaScript urlencoded success',()=>succeeds(leadRequest('www.isccredit.com',contact,base+'/contact/',true),base+'/contact/?success=true'));
test('lead: missing referrer returns normal same-site success',()=>succeeds(leadRequest('www.isccredit.com',contact),base+'/contact/?success=true'));
test('lead: missing referrer selects lender destination',()=>succeeds(leadRequest('www.isccredit.com',lender),base+'/lender-solutions/?success=true'));
test('lead: invalid referrer returns normal same-site success',()=>succeeds(leadRequest('www.isccredit.com',contact,'not a URL'),base+'/contact/?success=true'));
test('lead: external referrer cannot change redirect origin',()=>succeeds(leadRequest('www.isccredit.com',contact,'https://example.invalid/'),base+'/contact/?success=true'));
test('lead: unrelated same-site path returns to a lead form',()=>succeeds(leadRequest('www.isccredit.com',contact,base+'/products/'),base+'/contact/?success=true'));
test('lead: apex host with matching verified hostname',()=>succeeds(leadRequest('isccredit.com',contact,'https://isccredit.com/contact/'),'https://isccredit.com/contact/?success=true','isccredit.com'));
test('lead: Pages preview with matching verified hostname',()=>{
 const host='fixture-branch.isc-website-cloudflare.pages.dev';
 return succeeds(leadRequest(host,contact,'https://'+host+'/contact/'),'https://'+host+'/contact/?success=true',host);
});
test('lead: verified hostname mismatch rejects request',async()=>{await mock([verifyHost('different.example.invalid')],async()=>{const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,400)})});
test('lead: missing verification hostname rejects request',async()=>{await mock([{match:u=>u===siteverify,response:()=>json({success:true})}],async()=>{const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,400)})});
for(const [name,values] of [
 ['unknown field',{...lead,unexpected:'fixture'}],
 ['missing required name',{...lead,name:''}],
 ['missing required email',{...lead,email:''}],
 ['invalid email',{...lead,email:'fixture'}],
 ['oversized email',{...lead,email:'a'.repeat(255)+'@example.invalid'}],
 ['single-line field newline',{...lead,name:'Synthetic\nContact'}],
 ['missing lender company',{...lender,'company-name':''}],
 ['missing lender phone',{...lender,phone:''}],
 ['invalid token length',{...lead,'cf-turnstile-response':'x'.repeat(2049)}]
]){
 test('lead: rejects '+name+' without external calls',async()=>{await mock([],async()=>{const r=await submit({request:req('/api/submit',values),env});assert.equal(r.status,400)})});
}
test('lead: repeated field fails closed',async()=>{await mock([],async()=>{
 const f=new FormData();for(const [k,v] of Object.entries(lead))f.append(k,v);f.append('name','Synthetic Duplicate');
 const request=new Request(base+'/api/submit',{method:'POST',body:f});
 assert.equal((await submit({request,env})).status,400);
})});
test('lead: file attachment fails closed',async()=>{await mock([],async()=>{
 const f=new FormData();for(const [k,v] of Object.entries(lead))f.append(k,v);f.append('message',new Blob(['fixture']),'fixture.txt');
 const request=new Request(base+'/api/submit',{method:'POST',body:f});
 assert.equal((await submit({request,env})).status,400);
})});
test('lead: oversized body rejected even without length header',async()=>{await mock([],async()=>{
 const request=new Request(base+'/api/submit',{method:'POST',body:new URLSearchParams({message:'x'.repeat(65537)})});
 assert.equal((await submit({request,env})).status,413);
})});
test('lead: invalid content type fails closed',async()=>{await mock([],async()=>{
 const request=new Request(base+'/api/submit',{method:'POST',body:JSON.stringify(lead),headers:{'Content-Type':'application/json'}});
 assert.equal((await submit({request,env})).status,415);
})});
test('lead: malformed multipart fails closed',async()=>{await mock([],async()=>{
 const request=new Request(base+'/api/submit',{method:'POST',body:'fixture',headers:{'Content-Type':'multipart/form-data'}});
 assert.equal((await submit({request,env})).status,400);
})});
test('lead: unrecognized site host fails closed',async()=>{await mock([],async()=>{
 const request=leadRequest('example.invalid',contact);assert.equal((await submit({request,env})).status,400);
})});
test('lead: missing config fails without service calls',async()=>{await mock([],async()=>{
 const request=req('/api/submit',lead);assert.equal((await submit({request,env:{}})).status,503);
})});
test('lead: unavailable verification service fails without dispatch',async()=>{await mock([{match:u=>u===siteverify,response:()=>json({error:'fixture'},503)}],async()=>{
 const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,503);assert.equal(r.headers.get('location'),null);
})});
test('lead: verification transport failure fails without dispatch',async()=>{await mock([{match:u=>u===siteverify,response:()=>{throw Error('fixture network error')}}],async()=>{
 const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,503);assert.equal(r.headers.get('location'),null);
})});
test('lead: provider error details withheld',async()=>{await mock([verification(true),{match:u=>u===resend,response:()=>json({message:'fixture internal error'},500)}],async()=>{
 const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,500);assert.ok(!(await r.text()).includes('fixture internal error'));
})});
test('lead: failed transport dispatch has no automatic retry or success redirect',async()=>{await mock([verification(true),{match:u=>u===resend,response:()=>{throw Error('fixture network error')}}],async calls=>{
 const r=await submit({request:req('/api/submit',lead),env});assert.equal(r.status,503);assert.equal(r.headers.get('location'),null);assert.equal(calls.length,2);
})});

// The receipt is advisory and independent from the current email body/redirect.
const intakeEnv={...env,ISC_INTAKE_METADATA_ENABLED:'true'};
const receiptPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
async function checkIntake(request,form,expectedEnv='production',verified='www.isccredit.com'){
 let result;
 await mock([verifyHost(verified),email(true)],async calls=>{
  const response=await submit({request,env:intakeEnv});
  assert.equal(response.status,303);assert.equal(calls.length,2);
  const payload=JSON.parse(calls[1].body);
  const h=payload.headers;
  assert.deepEqual(Object.keys(h).sort(),['X-ISC-Intake-Environment','X-ISC-Intake-Form-Hint','X-ISC-Intake-Receipt','X-ISC-Intake-Version']);
  assert.equal(h['X-ISC-Intake-Version'],'1');
  assert.match(h['X-ISC-Intake-Receipt'],receiptPattern);
  assert.equal(h['X-ISC-Intake-Form-Hint'],form);
  assert.equal(h['X-ISC-Intake-Environment'],expectedEnv);
  assert.ok(!JSON.stringify(h).includes('fixture'));
  assert.equal(payload.to,'sales@isccredit.com');
  assert.equal(payload.from,'ISC Website Forms <noreply@isccredit.com>');
  assert.ok(!payload.text.includes('fixture-token'));
  result=payload;
 });
 return result;
}
test('intake: homepage hint and no email-body changes',async()=>{
 const r=await checkIntake(leadRequest('www.isccredit.com',lead,base+'/'),'home');
 assert.equal(r.subject,'New Lead Notification - Synthetic Test');
 assert.equal(r.text,'You have received a new website form submission.\n\nNAME: Synthetic Test\nEMAIL: fixture@example.invalid\nCOMPANY: Synthetic Company\n');
});
test('intake: contact hint omits referrer query',()=>checkIntake(leadRequest('www.isccredit.com',contact,base+'/contact/?private=fixture'),'contact'));
test('intake: lender hint omits raw notes',()=>checkIntake(leadRequest('www.isccredit.com',lender,base+'/lender-solutions/'),'lender'));
test('intake: no referrer is unknown even with lender fields',()=>checkIntake(leadRequest('www.isccredit.com',lender),'unknown'));
test('intake: invalid referrer is unknown',()=>checkIntake(leadRequest('www.isccredit.com',contact,'not a URL'),'unknown'));
test('intake: external referrer is unknown',()=>checkIntake(leadRequest('www.isccredit.com',lead,'https://example.invalid/contact/'),'unknown'));
test('intake: unrelated path is unknown',()=>checkIntake(leadRequest('www.isccredit.com',lead,base+'/products/'),'unknown'));
test('intake: mixed lender and contact fields are unknown',()=>checkIntake(leadRequest('www.isccredit.com',{...lender,message:'Synthetic'},base+'/lender-solutions/'),'unknown'));
test('intake: contact fields on home path are unknown',()=>checkIntake(leadRequest('www.isccredit.com',contact,base+'/'),'unknown'));
test('intake: homepage referral on contact path is unknown',()=>checkIntake(leadRequest('www.isccredit.com',{...lead,'referral-source':'Google search'},base+'/contact/'),'unknown'));
test('intake: preview is marked separately',()=>{
 const host='fixture-branch.isc-website-cloudflare.pages.dev';
 return checkIntake(leadRequest(host,contact,'https://'+host+'/contact/'),'contact','preview',host);
});
test('intake: apex production host stays production',()=>checkIntake(leadRequest('isccredit.com',contact,'https://isccredit.com/contact/'),'contact','production','isccredit.com'));
test('intake: fresh submissions get different opaque references',async()=>{
 const one=await checkIntake(leadRequest('www.isccredit.com',lead,base+'/'),'home');
 const two=await checkIntake(leadRequest('www.isccredit.com',lead,base+'/'),'home');
 assert.notEqual(one.headers['X-ISC-Intake-Receipt'],two.headers['X-ISC-Intake-Receipt']);
});
test('intake: visitor cannot supply a receipt via a form field',async()=>{
 await mock([],async()=>{
  const r=await submit({request:leadRequest('www.isccredit.com',{...lead,'X-ISC-Intake-Receipt':'fixture'},base+'/'),env});
  assert.equal(r.status,400);
 });
});
test('intake: UUID generation failure does not interrupt email',async()=>{
 const original=crypto.randomUUID;
 try {
  Object.defineProperty(crypto,'randomUUID',{value:()=>{throw new Error('fixture unavailable')},configurable:true});
  await mock([verification(true),email(true)],async calls=>{
   const r=await submit({request:leadRequest('www.isccredit.com',lead,base+'/'),env:intakeEnv});
   assert.equal(r.status,303);assert.equal(JSON.parse(calls[1].body).headers,undefined);
  });
 } finally {Object.defineProperty(crypto,'randomUUID',{value:original,configurable:true});}
});

for(const setting of [undefined,'false']){
 test('intake: default-off metadata preserves original email ('+String(setting)+')',async()=>{
  const disabled={...env};
  if(setting!==undefined) disabled.ISC_INTAKE_METADATA_ENABLED=setting;
  await mock([verification(true),email(true)],async calls=>{
   const r=await submit({request:leadRequest('www.isccredit.com',lead,base+'/'),env:disabled});
   assert.equal(r.status,303);
   assert.deepEqual(JSON.parse(calls[1].body),{
    from:'ISC Website Forms <noreply@isccredit.com>',
    to:'sales@isccredit.com',
    subject:'New Lead Notification - Synthetic Test',
    text:'You have received a new website form submission.\n\nNAME: Synthetic Test\nEMAIL: fixture@example.invalid\nCOMPANY: Synthetic Company\n'
   });
  });
 });
}
