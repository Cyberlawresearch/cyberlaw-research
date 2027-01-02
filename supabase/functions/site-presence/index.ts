// Presence-only API. The independently issued access key authenticates the
// administrator; ordinary browser-reported account labels are unverified, write-only telemetry.
const SITE_ORIGIN = "https://cyberlawresearch.github.io";
const CORS = {
  "Access-Control-Allow-Origin": SITE_ORIGIN,
  "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "600",
  "Cache-Control": "no-store",
  "Vary": "Origin",
  "Content-Type": "application/json; charset=utf-8",
};
const reply=(data: unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:CORS});
const allowed = new Set(["verify","heartbeat","online","issue","history","report","login_record","login_history"]);
Deno.serve(async(req: Request)=>{
  if(req.headers.get("origin") && req.headers.get("origin")!==SITE_ORIGIN) return reply({ok:false,error:"origin"},403);
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:CORS});
  if(req.method!=="POST")return reply({ok:false,error:"method"},405);
  try {
    if(Number(req.headers.get("content-length")||0)>1024)return reply({ok:false,error:"invalid_request"},413);
    const raw=await req.text();
    if(raw.length>1024)return reply({ok:false,error:"invalid_request"},413);
    let body;
    try{body=JSON.parse(raw)}catch{return reply({ok:false,error:"invalid_request"},400)}
    if(!body||typeof body!=="object"||!allowed.has(body.action))return reply({ok:false,error:"invalid_request"},400);
    const isLoginRecord=body.action==="login_record";
    const isLoginHistory=body.action==="login_history";
    const ordinaryLogin=isLoginRecord&&body.source==="browser_reported";
    const isReport=body.action==="report";
    if(isLoginRecord&&(!["browser_reported","verified_key"].includes(body.source) ||
      typeof body.event_id!=="string" || !(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i).test(body.event_id)))
      return reply({ok:false,error:"invalid_request"},400);
    if(isReport||ordinaryLogin){if(req.headers.get("origin")!==SITE_ORIGIN)return reply({ok:false,error:"origin"},403);}
    else if(typeof body.key!=="string"||!(/^[0-9a-f]{64}$/).test(body.key))return reply({ok:false,error:"unauthorized"},401);
    const account=typeof body.account==="string"?body.account:"";
    if((isReport||isLoginRecord||account) && !(/^researcher(0[1-9]|[1-3][0-9]|40)$/).test(account))return reply({ok:false,error:"invalid_account"},400);
    const url=Deno.env.get("SUPABASE_URL");
    const legacy=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    let secret="";
    try{secret=JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}").default||""}catch{}
    const service=secret||legacy;
    if(!url||!service)return reply({ok:false,error:"unavailable"},503);
    const headers:Record<string,string>={"Content-Type":"application/json","apikey":service};
    if(!secret)headers.Authorization="Bearer "+service;
    const isHistory=body.action==="history";
    if(isLoginHistory&&(![1,7,30,90].includes(body.days)||!Number.isInteger(body.page)||body.page<1||body.page>100000))return reply({ok:false,error:"invalid_request"},400);
    if(isHistory&&(![7,30,90,366,400].includes(body.days)||!Number.isInteger(body.page)||body.page<1||body.page>320))return reply({ok:false,error:"invalid_request"},400);
    const rpcName=isLoginRecord?"site_login_event_record":isLoginHistory?"site_login_events_history":isReport?"site_presence_report":isHistory?"site_presence_history_v2":body.action==="online"?"site_presence_online_v2":"site_presence_action";
    const rpcBody=isLoginRecord?{p_event_id:body.event_id,p_account:account,p_source:body.source,p_key:ordinaryLogin?"":body.key}:isLoginHistory?{p_key:body.key,p_days:body.days,p_account:account,p_page:body.page}:isReport?{p_account:account}:isHistory?{p_key:body.key,p_days:body.days,p_account:account,p_page:body.page}:body.action==="online"?{p_key:body.key}:{p_action:body.action,p_key:body.key,p_account:account};
    const rpc=await fetch(url+"/rest/v1/rpc/"+rpcName,{
      method:"POST",headers,body:JSON.stringify(rpcBody)
    });
    if(!rpc.ok)return reply({ok:false,error:"unavailable"},503);
    const result=await rpc.json();
    if(!result||typeof result.ok!=="boolean")return reply({ok:false,error:"unavailable"},503);
    return reply(result,result.ok?200:result.error==="forbidden"?403:result.error==="unauthorized"?401:result.error==="rate_limited"?429:400);
  } catch {return reply({ok:false,error:"unavailable"},503)}
});