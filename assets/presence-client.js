/* Browser-reported activity is not proof of identity. Admin reads require independent authentication. */
(()=>{
  'use strict';
  const endpoint='https://btgmuyuhmjzgxmpkglah.supabase.co/functions/v1/site-presence';
  const publishable='sb_publishable_7t_PVlGt7Kbv4HH7S__TZQ_otacb3-H';
  const storageKey='technologyLawPresenceSessionV1',pingKey='technologyLawPresenceLastAttemptV1';
  const loginQueueKey='technologyLawLoginQueueV1',loginWindowMs=120000;
  const validAccount=a=>/^researcher(0[1-9]|[1-3][0-9]|40)$/.test(a||'');
  const validKey=k=>/^[0-9a-f]{64}$/.test(k||'');
  const $=id=>document.getElementById(id);
  const current=()=>{try{const s=JSON.parse(sessionStorage.getItem(storageKey)||'null');return s&&validAccount(s.account)&&validKey(s.key)?s:null}catch{return null}};
  const pingFor=account=>pingKey+'::'+account;
  function forget(){try{const s=current();sessionStorage.removeItem(storageKey);sessionStorage.removeItem(pingKey);if(s)sessionStorage.removeItem(pingFor(s.account))}catch{}}
  function setSession(account,key){sessionStorage.setItem(storageKey,JSON.stringify({account,key}));sessionStorage.setItem(pingFor(account),String(Date.now()))}
  async function call(action,key,account='',params={}){
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),8000);
    try{
      const r=await fetch(endpoint,{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',keepalive:action==='login_record',signal:abort.signal,headers:{'Content-Type':'application/json','apikey':publishable},body:JSON.stringify(action==='report'?{action,account}:action==='login_record'&&params.source==='browser_reported'?{action,account,...params}:{action,key,account,...params})});
      const data=await r.json();
      if(!r.ok||!data?.ok)throw new Error(data?.error==='unauthorized'?'unauthorized':data?.error==='forbidden'?'forbidden':'unavailable');
      return data;
    }finally{clearTimeout(timer)}
  }
  async function verify(account,key){
    if(!validAccount(account)||!validKey(key))throw new Error('unauthorized');
    const data=await call('verify',key,account);
    if(data.account!==account||data.admin!==(account==='researcher02'))throw new Error('unauthorized');
    setSession(account,key);
    return data;
  }
  // Only called from a successful submit on the login page. Pending records contain
  // no access key or password. Retried for 2 minutes in this tab, with the same ID.
  let loginBusy=false,volatileQueue=[];
  const validEventId=id=>/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id||'');
  function readLoginQueue(){
    let saved=[];try{saved=JSON.parse(sessionStorage.getItem(loginQueueKey)||'[]')}catch{}
    const all=[...volatileQueue,...(Array.isArray(saved)?saved:[])];
    const now=Date.now(),seen=new Set();
    return all.filter(e=>e&&validEventId(e.id)&&validAccount(e.account)&&['browser_reported','verified_key'].includes(e.source)&&Number.isFinite(e.createdAt)&&now-e.createdAt>=0&&now-e.createdAt<=loginWindowMs&&!seen.has(e.id)&&seen.add(e.id)).slice(-8);
  }
  function saveLoginQueue(q){
    volatileQueue=q;
    try{if(q.length)sessionStorage.setItem(loginQueueKey,JSON.stringify(q));else sessionStorage.removeItem(loginQueueKey)}catch{}
  }
  async function flushLoginQueue(account){
    if(!validAccount(account)||loginBusy)return;
    let q=readLoginQueue();saveLoginQueue(q);
    if(!q.some(e=>e.account===account))return;
    loginBusy=true;
    try{
      for(const e of q.filter(e=>e.account===account)){
        const session=current();
        if(e.source==='verified_key'&&session?.account!==account)continue;
        try{
          await call('login_record',e.source==='verified_key'?session.key:'',account,{event_id:e.id,source:e.source});
          saveLoginQueue(readLoginQueue().filter(row=>row.id!==e.id));
        }catch(_e){/* Login never depends on event collection. Retry same ID. */}
      }
    }finally{loginBusy=false}
  }
  function recordLogin(account,source){
    try{
      if(!validAccount(account)||!['browser_reported','verified_key'].includes(source))return;
      const id=crypto.randomUUID();
      saveLoginQueue([...readLoginQueue(),{id,account,source,createdAt:Date.now()}].slice(-8));
      void flushLoginQueue(account);
    }catch(_e){}
  }
  window.CyberlawPresence={verify,forget,recordLogin};
  document.addEventListener('click',e=>{if(e.target.closest('.account-logout,#account-signout'))forget()},true);

  let activeAt=Date.now(),heartbeatBusy=false,lastSuccess=0,lastAccount='';
  async function heartbeat(){
    const u=window.CyberlawAuth?.user,s=current();
    if(!validAccount(u)||document.visibilityState!=='visible'||Date.now()-activeAt>240000||heartbeatBusy)return;
    let last=lastAccount===u?lastSuccess:0;
    try{last=Math.max(last,Number(sessionStorage.getItem(pingFor(u))||0))}catch{}
    if(Date.now()-last<60000)return;
    heartbeatBusy=true;
    try{
      if(s?.account===u)await call('heartbeat',s.key,u);
      else await call('report','',u);
      lastSuccess=Date.now();lastAccount=u;
      try{sessionStorage.setItem(pingFor(u),String(lastSuccess))}catch{}
    }catch(e){
      if(s?.account===u&&e?.message==='unauthorized'){forget();document.dispatchEvent(new Event('presence-revoked'))}
    }finally{heartbeatBusy=false}
  }
  function markActive(){if(document.visibilityState==='visible'){activeAt=Date.now();void heartbeat()}}
  function reportedLabel(target,reported){
    if(!reported)return;
    const source=document.createElement('small');source.className='presence-record-source';source.textContent='普通上报';target.append(source);
  }
  function adminPanel(){
    const panel=$('presence-admin'),auth=window.CyberlawAuth;
    if(!panel||auth?.user!=='researcher02')return;
    panel.hidden=false;
    const form=$('presence-verify-form'),status=$('presence-status'),dashboard=$('presence-dashboard'),list=$('presence-online-list'),count=$('presence-count'),refreshButton=$('presence-refresh'),issueForm=$('presence-issue-form'),select=$('presence-issue-account'),issued=$('presence-issued'),issueStatus=$('presence-issue-status'),issuedKey=$('presence-issued-key');
    let refreshing=false,verified=false,issuing=false,historyBusy=false,historyPage=1,historyTotal=0,historyEpoch=0,loginHistoryBusy=false,loginHistoryPage=1,loginHistoryEpoch=0;
    const historyDays=$('presence-history-days'),historyAccount=$('presence-history-account'),historyRows=$('presence-history-rows'),historyStatus=$('presence-history-status'),historyPager=$('presence-history-pager');
    const historyRefresh=$('presence-history-refresh'),historyPrev=$('presence-history-prev'),historyNext=$('presence-history-next');
    const loginDays=$('login-history-days'),loginAccount=$('login-history-account'),loginRows=$('login-history-rows'),loginStatus=$('login-history-status'),loginPager=$('login-history-pager');
    const loginRefresh=$('login-history-refresh'),loginPrev=$('login-history-prev'),loginNext=$('login-history-next');
    const hasLoginPanel=!!(loginDays&&loginAccount&&loginRows&&loginStatus&&loginPager&&loginRefresh&&loginPrev&&loginNext);
    function clearLoginHistory(message='尚未查询。'){
      if(!hasLoginPanel)return;loginHistoryEpoch++;loginHistoryBusy=false;loginHistoryPage=1;
      loginRows.replaceChildren();loginPager.hidden=true;loginStatus.textContent=message;
      loginDays.disabled=false;loginAccount.disabled=false;loginRefresh.disabled=false;
    }
    function renderLoginHistory(data){
      loginRows.replaceChildren();
      const rows=Array.isArray(data.rows)?data.rows.filter(r=>validAccount(r.account)&&Number.isFinite(Date.parse(r.received_at))&&['browser_reported','verified_key'].includes(r.source)):[];
      const total=Number.isInteger(data.total)&&data.total>=0?data.total:0;
      loginHistoryPage=Number.isInteger(data.page)&&data.page>=1?data.page:1;
      const pages=Math.max(1,Math.ceil(total/50));
      const fmt=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
      rows.forEach(r=>{
        const tr=document.createElement('tr');
        [fmt.format(new Date(r.received_at)),r.account,r.source==='verified_key'?'密钥验证':'普通登录（浏览器上报）'].forEach(value=>{const td=document.createElement('td');td.textContent=value;tr.append(td)});
        loginRows.append(tr);
      });
      if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=3;td.textContent='所选范围暂无登录事件。';tr.append(td);loginRows.append(tr)}
      loginStatus.textContent='共 '+total+' 条登录事件'+(total?' · 第 '+loginHistoryPage+' / '+pages+' 页':'')+'（北京时间）';
      loginPager.hidden=pages<=1;$('login-history-page').textContent=loginHistoryPage+' / '+pages;
      loginPrev.disabled=loginHistoryPage<=1;loginNext.disabled=loginHistoryPage>=pages;
    }
    async function refreshLoginHistory(page=1){
      const s=current();if(!hasLoginPanel||!verified||!s||s.account!=='researcher02'||loginHistoryBusy)return;
      const epoch=++loginHistoryEpoch;loginHistoryBusy=true;
      loginDays.disabled=true;loginAccount.disabled=true;loginRefresh.disabled=true;loginPrev.disabled=true;loginNext.disabled=true;
      loginStatus.textContent='正在查询…';
      try{
        const result=await call('login_history',s.key,loginAccount.value,{days:Number(loginDays.value),page});
        if(epoch!==loginHistoryEpoch||!verified||current()?.key!==s.key)return;
        renderLoginHistory(result);
      }catch(e){
        if(epoch!==loginHistoryEpoch)return;
        if(e?.message==='unauthorized'||e?.message==='forbidden'){forget();reset('后台身份已失效，请重新验证。')}
        else clearLoginHistory('登录事件暂时无法获取，请重试。');
      }finally{
        if(epoch===loginHistoryEpoch){loginHistoryBusy=false;loginDays.disabled=false;loginAccount.disabled=false;loginRefresh.disabled=false}
      }
    }
    if(hasLoginPanel){for(let i=1;i<=40;i++){const option=document.createElement('option');option.value=option.textContent='researcher'+String(i).padStart(2,'0');loginAccount.append(option)}
    loginRefresh.addEventListener('click',()=>refreshLoginHistory(1));
    loginDays.addEventListener('change',()=>refreshLoginHistory(1));
    loginAccount.addEventListener('change',()=>refreshLoginHistory(1));
    loginPrev.addEventListener('click',()=>refreshLoginHistory(loginHistoryPage-1));
    loginNext.addEventListener('click',()=>refreshLoginHistory(loginHistoryPage+1));}
    const clearList=()=>{list.replaceChildren();count.textContent='—'};
    function reset(msg='尚未验证后台身份。'){verified=false;historyEpoch++;historyBusy=false;dashboard.hidden=true;form.hidden=false;clearList();clearHistory();clearLoginHistory();issued.hidden=true;issuedKey.value='';issueStatus.textContent='';status.textContent=msg}
    function render(rows){
      list.replaceChildren();
      const users=Array.isArray(rows)?rows.filter(r=>validAccount(r.account)&&Number.isFinite(Date.parse(r.last_seen))):[];
      count.textContent=String(users.length);
      if(!users.length){const p=document.createElement('p');p.className='presence-empty';p.textContent='最近5分钟没有收到账号活动上报。';list.append(p);return}
      users.forEach(r=>{
        const row=document.createElement('div');row.className='presence-row';
        const name=document.createElement('span');name.className='presence-account';name.textContent=r.account;reportedLabel(name,r.browser_reported);
        const time=document.createElement('time');time.dateTime=r.last_seen;
        time.textContent=new Date(r.last_seen).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
        time.title=new Date(r.last_seen).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})+'（北京时间）';row.append(name,time);list.append(row);
      });
    }

    function clearHistory(message='尚未查询。'){
      historyRows.replaceChildren();historyPage=1;historyTotal=0;historyPager.hidden=true;historyStatus.textContent=message;
      historyRefresh.disabled=false;historyDays.disabled=false;historyAccount.disabled=false;
    }
    function renderHistory(data){
      historyRows.replaceChildren();
      const rows=Array.isArray(data.rows)?data.rows.filter(r=>validAccount(r.account)&&/^\d{4}-\d{2}-\d{2}$/.test(r.active_date)&&Number.isFinite(Date.parse(r.first_seen))&&Number.isFinite(Date.parse(r.last_seen))):[];
      historyTotal=Number.isInteger(data.total)&&data.total>=0?data.total:0;
      historyPage=Number.isInteger(data.page)&&data.page>=1?data.page:1;
      const pages=Math.max(1,Math.ceil(historyTotal/50));
      const fmt=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
      rows.forEach(r=>{
        const tr=document.createElement('tr');
        [r.active_date,r.account,fmt.format(new Date(r.first_seen)),fmt.format(new Date(r.last_seen))].forEach((value,i)=>{const td=document.createElement('td');td.textContent=value;if(i===1)reportedLabel(td,r.browser_reported);tr.append(td)});
        historyRows.append(tr);
      });
      if(!rows.length){const tr=document.createElement('tr'),td=document.createElement('td');td.colSpan=4;td.textContent='所选范围暂无记录。';tr.append(td);historyRows.append(tr)}
      historyStatus.textContent='共 '+historyTotal+' 条每日账号活跃记录'+(historyTotal?' · 第 '+historyPage+' / '+pages+' 页':'')+'（北京时间）';
      historyPager.hidden=pages<=1;$('presence-history-page').textContent=historyPage+' / '+pages;
      historyPrev.disabled=historyPage<=1;historyNext.disabled=historyPage>=pages;
    }
    async function refreshHistory(page=1){
      const s=current();if(!verified||!s||s.account!=='researcher02'||historyBusy)return;
      const epoch=++historyEpoch;
      historyBusy=true;historyRefresh.disabled=true;historyDays.disabled=true;historyAccount.disabled=true;historyPrev.disabled=true;historyNext.disabled=true;
      historyStatus.textContent='正在查询…';
      try{
        const result=await call('history',s.key,historyAccount.value,{days:Number(historyDays.value),page});
        if(epoch!==historyEpoch||!verified||current()?.key!==s.key)return;
        renderHistory(result);
      }catch(e){
        if(epoch!==historyEpoch)return;
        if(e?.message==='unauthorized'||e?.message==='forbidden'){forget();reset('后台身份已失效，请重新验证。')}
        else clearHistory('历史活跃记录暂时无法获取，请重试。');
      }finally{
        if(epoch===historyEpoch){historyBusy=false;historyRefresh.disabled=false;historyDays.disabled=false;historyAccount.disabled=false}
      }
    }
    for(let i=1;i<=40;i++){const option=document.createElement('option');option.value=option.textContent='researcher'+String(i).padStart(2,'0');historyAccount.append(option)}
    historyRefresh.addEventListener('click',()=>refreshHistory(1));
    historyDays.addEventListener('change',()=>refreshHistory(1));
    historyAccount.addEventListener('change',()=>refreshHistory(1));
    historyPrev.addEventListener('click',()=>refreshHistory(historyPage-1));
    historyNext.addEventListener('click',()=>refreshHistory(historyPage+1));
    async function refresh(){
      const s=current();if(!s||s.account!=='researcher02'||refreshing)return;
      refreshing=true;refreshButton.disabled=true;
      try{
        const data=await call('online',s.key);
        const live=current();if(!live||live.key!==s.key)return;
        const first=!verified;verified=true;form.hidden=true;dashboard.hidden=false;render(data.online);void refreshHistory(first?1:historyPage);if(first)void refreshLoginHistory(1);
        status.textContent='已验证管理员身份 · 最近成功上报时间（北京时间）';
      }catch(e){
        if(e?.message==='unauthorized'||e?.message==='forbidden'){forget();reset('后台身份已失效，请重新验证。')}
        else{clearList();status.textContent='在线名单暂时无法获取，请重试。';if(!verified)reset('在线服务暂时不可用，请重新验证。')}
      }finally{refreshing=false;refreshButton.disabled=false}
    }
    for(let i=1;i<=40;i++){if(i===2)continue;const option=document.createElement('option');option.value=option.textContent='researcher'+String(i).padStart(2,'0');select.append(option)}
    form.addEventListener('submit',async e=>{
      e.preventDefault();const key=$('presence-verify-key').value.trim(),button=form.querySelector('button');button.disabled=true;status.textContent='正在验证后台身份…';
      try{await verify('researcher02',key);$('presence-verify-key').value='';await refresh()}
      catch(e){forget();reset(e?.message==='unauthorized'?'管理员在线访问密钥不正确。':'后台验证暂时不可用，请重试。')}
      finally{button.disabled=false}
    });
    refreshButton.addEventListener('click',refresh);
    issueForm.addEventListener('submit',async e=>{
      e.preventDefault();const s=current(),account=select.value;
      if(!verified||!s||s.account!=='researcher02'||issuing||!validAccount(account)||account==='researcher02')return;
      if(!confirm('为 '+account+' 生成新的在线密钥？已有在线密钥将失效，原密码及资料不受影响。'))return;
      issuing=true;const button=issueForm.querySelector('button');button.disabled=true;issued.hidden=true;issuedKey.value='';issueStatus.textContent='正在生成密钥…';
      try{const result=await call('issue',s.key,account);if(!validKey(result.access_key)||result.account!==account)throw new Error('unavailable');if(current()?.key!==s.key)return;issuedKey.value=result.access_key;issued.hidden=false;issueStatus.textContent='已为 '+account+' 生成新密钥。';void refresh()}
      catch(e){issueStatus.textContent='未能生成密钥，请重试。';if(e?.message==='unauthorized'||e?.message==='forbidden'){forget();reset('后台身份已失效，请重新验证。')}}
      finally{issuing=false;button.disabled=false}
    });
    $('presence-copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(issuedKey.value);issueStatus.textContent='密钥已复制，请私下发送。'}catch{issuedKey.select();issueStatus.textContent='请手动复制所选密钥。'}});
    $('presence-disconnect').addEventListener('click',()=>{forget();reset('已退出在线管理。')});
    document.addEventListener('presence-revoked',()=>reset('后台身份已失效，请重新验证。'));
    if(current()?.account==='researcher02')void refresh();
    setInterval(()=>{if(verified&&document.visibilityState==='visible')void refresh()},30000);
  }
  function init(){
    if(document.body.classList.contains('login-page')){forget();return}
    const u=window.CyberlawAuth?.user,s=current();
    if(s&&s.account!==u)forget();
    if(!validAccount(u))return;
    for(const event of ['pointerdown','keydown','scroll','touchstart'])window.addEventListener(event,markActive,{passive:true});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')markActive()});
    window.addEventListener('focus',markActive);
    void heartbeat();setInterval(heartbeat,15000);void flushLoginQueue(u);setInterval(()=>void flushLoginQueue(u),10000);adminPanel();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
