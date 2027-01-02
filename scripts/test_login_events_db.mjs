/* Isolated PGlite/Postgres tests; never connects to production. Install @electric-sql/pglite@0.6.4 in a test directory. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
const base=process.env.PGLITE_DIST||'/tmp/login-test-deps/node_modules/@electric-sql/pglite/dist';
const {PGlite}=await import(base+'/index.js');
const {pgcrypto}=await import(base+'/contrib/pgcrypto.js');
const db=new PGlite({extensions:{pgcrypto}});
await db.exec(`
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA extensions; CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO service_role;
CREATE TABLE public.site_presence_keys(account_name text PRIMARY KEY,key_hash bytea);
GRANT SELECT ON public.site_presence_keys TO service_role;
INSERT INTO public.site_presence_keys VALUES
 ('researcher02',extensions.digest(repeat('a',64),'sha256')),
 ('researcher20',extensions.digest(repeat('b',64),'sha256'));
CREATE SCHEMA cron;
CREATE TABLE cron.mock_jobs(jobname text,schedule text,command text);
CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO cron.mock_jobs VALUES ($1,$2,$3) RETURNING 1::bigint $$;
CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS $$ DELETE FROM cron.mock_jobs WHERE jobname=$1 RETURNING true $$;
`);
await db.exec(fs.readFileSync(new URL('../supabase/login_events_review.sql',import.meta.url),'utf8'));
const key='a'.repeat(64),other='b'.repeat(64);
const record=async(id,account,source,k='')=>(await db.query('select public.site_login_event_record($1,$2,$3,$4) as v',[id,account,source,k])).rows[0].v;
const history=async(k,days=7,account='',page=1)=>(await db.query('select public.site_login_events_history($1,$2,$3,$4) as v',[k,days,account,page])).rows[0].v;
await db.exec('SET ROLE service_role');
const id=randomUUID(),id2=randomUUID(),id3=randomUUID();
assert.equal((await history(key)).total,0);
assert.deepEqual(await record(id,'researcher20','browser_reported'),{ok:true});
assert.deepEqual(await record(id,'researcher20','browser_reported'),{ok:true});
assert.deepEqual(await record(id,'researcher02','browser_reported'),{ok:true}); // no cross-account overwrite
assert.equal((await history(key)).total,1);
assert.equal((await history(key)).rows[0].account,'researcher20');
assert.equal((await history(key)).rows[0].source,'browser_reported');
assert.deepEqual(await record(id2,'researcher20','verified_key',other),{ok:true});
assert.deepEqual(await record(id3,'researcher20','verified_key',key),{ok:false,error:'unauthorized'});
assert.deepEqual(await record(randomUUID(),'fake','browser_reported'),{ok:false,error:'invalid_request'});
assert.deepEqual(await record(randomUUID(),'researcher20','browser_reported',other),{ok:false,error:'invalid_request'});
assert.deepEqual(await history(other),{ok:false,error:'forbidden'});
assert.deepEqual(await history('bad'),{ok:false,error:'unauthorized'});
assert.deepEqual(await history(key,400),{ok:false,error:'invalid_request'});
assert.equal((await history(key,1,'researcher02')).total,0);
assert.equal((await history(key,1,'researcher20')).total,2);
assert.equal((await history(key,7,'researcher20',999)).page,1);
for(let i=0;i<50;i++) assert.deepEqual(await record(randomUUID(),'researcher20','verified_key',other),{ok:true});
assert.equal((await history(key,7,'researcher20',1)).rows.length,50);
assert.equal((await history(key,7,'researcher20',2)).rows.length,2);
await db.exec('RESET ROLE');
for(const role of ['anon','authenticated']){
 await db.exec('SET ROLE '+role);
 await assert.rejects(()=>db.query('select * from public.site_login_events'),/permission denied/i);
 await assert.rejects(()=>history(key),/permission denied/i);
 await assert.rejects(()=>record(randomUUID(),'researcher20','browser_reported'),/permission denied/i);
 await db.exec('RESET ROLE');
}
await db.exec("INSERT INTO public.site_login_events(event_id,account_name,source,received_at) VALUES(gen_random_uuid(),'researcher02','browser_reported',clock_timestamp()-interval '91 days')");
assert.equal((await history(key,90)).total,52);
const job=(await db.query("SELECT * FROM cron.mock_jobs WHERE jobname='site-login-events-retain-90d'")).rows[0];
assert.equal(job.schedule,'30 18 * * *');
await db.exec(job.command);
assert.equal((await db.query('select count(*) as n from public.site_login_events')).rows[0].n,52);
await db.exec('SET ROLE service_role');
for(let i=0;i<119;i++) assert.deepEqual(await record(randomUUID(),'researcher20','browser_reported'),{ok:true});
assert.deepEqual(await record(randomUUID(),'researcher20','browser_reported'),{ok:false,error:'rate_limited'});
assert.deepEqual(await record(id,'researcher20','browser_reported'),{ok:true});
await db.exec('RESET ROLE');
await db.exec(fs.readFileSync(new URL('../supabase/login_events_rollback_review.sql',import.meta.url),'utf8'));
assert.equal((await db.query("SELECT to_regclass('public.site_login_events') AS tab")).rows[0].tab,null);
console.log('PASS PostgreSQL isolated: empty launch, role restrictions, server-key verification, source, UUID idempotence, wrong-account non-overwrite, filters, 50-row paging, 90d query+cleanup command, rate limiting, rollback. Cron scheduler itself stubbed.');
await db.close();
