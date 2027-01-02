/* Mock-only Edge Function route tests; no network. Node 24 strips TS types. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
let handler;const calls=[];
globalThis.Deno={env:{get:name=>name==='SUPABASE_URL'?'https://mock.invalid':name==='SUPABASE_SERVICE_ROLE_KEY'?'fake-local-service-key':undefined},serve:fn=>handler=fn};
globalThis.fetch=async(url,opts)=>{
 calls.push({url,body:JSON.parse(opts.body)});
 return new Response(JSON.stringify({ok:true}),{status:200});
};
await import('../supabase/functions/site-presence/index.ts');
const site='https://cyberlawresearch.github.io';
async function call(data,origin=site){
 const r=await handler(new Request('https://test.invalid',{method:'POST',headers:origin?{Origin:origin}:{},body:JSON.stringify(data)}));
 return {status:r.status,data:await r.json()};
}
const id=randomUUID(),key='a'.repeat(64),ordinary={action:'login_record',account:'researcher20',source:'browser_reported',event_id:id};
assert.equal((await call(ordinary)).status,200);
assert.deepEqual(calls.at(-1).body,{p_event_id:id,p_account:'researcher20',p_source:'browser_reported',p_key:''});
assert.equal(calls.at(-1).url,'https://mock.invalid/rest/v1/rpc/site_login_event_record');
const n=calls.length;
for(const [d,origin,status] of [[ordinary,'https://bogus.invalid',403],[ordinary,'',403],[{...ordinary,event_id:'bad'},site,400],[{...ordinary,source:'verified_key'},site,401],[{...ordinary,account:'fake'},site,400],[{...ordinary,source:'bogus'},site,400]])assert.equal((await call(d,origin)).status,status);
assert.equal(calls.length,n);
assert.equal((await call({...ordinary,source:'verified_key',key})).status,200);
assert.deepEqual(calls.at(-1).body,{p_event_id:id,p_account:'researcher20',p_source:'verified_key',p_key:key});
assert.equal((await call({action:'login_history',key,account:'',days:7,page:1})).status,200);
assert.equal(calls.at(-1).url,'https://mock.invalid/rest/v1/rpc/site_login_events_history');
assert.equal((await call({action:'login_history',account:'',days:7,page:1})).status,401);
assert.equal((await call({action:'login_history',key,account:'',days:400,page:1})).status,400);
assert.equal((await call({action:'verify',account:'researcher02',key})).status,200);
assert.equal(calls.at(-1).url,'https://mock.invalid/rest/v1/rpc/site_presence_action');
assert.equal((await call({action:'report',account:'researcher02'})).status,200);
assert.equal(calls.at(-1).url,'https://mock.invalid/rest/v1/rpc/site_presence_report');
assert.equal((await call({action:'history',account:'',key,days:400,page:1})).status,200);
assert.equal(calls.at(-1).url,'https://mock.invalid/rest/v1/rpc/site_presence_history_v2');
console.log('PASS Edge isolated: accepted ordinary and verified routes, rejects invalid source/ID/account/key/origin/date, independent legacy verify/report/history unchanged.');
