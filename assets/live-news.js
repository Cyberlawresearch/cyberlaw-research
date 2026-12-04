(() => {
  "use strict";
  const panel=document.getElementById("live-news");
  if(!panel)return;
  const url="https://raw.githubusercontent.com/Cyberlawresearch/cyberlaw-research/live-news-data/live-news.json";
  const viewport=document.getElementById("live-news-viewport");
  const slide=document.getElementById("live-news-slide");
  const status=document.getElementById("live-news-status");
  const list=document.getElementById("live-news-list");
  const position=document.getElementById("live-news-position");
  const prev=document.getElementById("live-news-prev");
  const next=document.getElementById("live-news-next");
  const pause=document.getElementById("live-news-pause");
  const details=document.getElementById("live-news-all");
  const motion=window.matchMedia("(prefers-reduced-motion: reduce)");
  const fmt=new Intl.DateTimeFormat("zh-CN",{timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
  const REFRESH=5*60*1000,MAX_AGE=24*60*60*1000,PER_SCREEN=3,ROTATE=20000;
  let items=[],active=0,paused=false,touching=false,busy=false,checked=null,lastTry=0,mode="loading",failed=false,frame=null,cleanup=null,expiryTimer=null;
  const stamp=value=>{const d=new Date(value);return Number.isFinite(d.valueOf())?fmt.format(d):"";};
  const safeLink=(value,local=false)=>{
    try{const u=new URL(value,location.href);if(u.username||u.password)return null;if(local)return u.origin===location.origin&&u.pathname.includes("/articles/")?u.href:null;return u.protocol==="https:"?u.href:null;}catch{return null;}
  };
  // A date-only item is retained only if even the beginning of the source's
  // publication date is within 24 hours. Unknown source zones use UTC+14
  // as a conservative earliest possible instant, not an invented publish time.
  function publicationInstant(date,sourceId){
    if(/^\d{4}-\d{2}-\d{2}$/.test(date)){
      const zone=/^(cns-|36kr$)/.test(sourceId||"")?"+08:00":"+14:00";
      return Date.parse(date+"T00:00:00"+zone);
    }
    // Require an explicit timezone for a timestamp (no browser-local guesses).
    return /(?:Z|[+-]\d{2}:\d{2})$/i.test(date)?Date.parse(date):NaN;
  }
  function isFresh(x,now=Date.now()){
    return Number.isFinite(x.time)&&x.time<=now&&now-x.time<MAX_AGE;
  }
  function clean(x){
    if(!x||typeof x.title!=="string"||typeof x.source!=="string"||typeof x.category!=="string"||typeof x.id!=="string")return null;
    const href=safeLink(x.url),date=typeof x.published_at==="string"?x.published_at:"",time=publicationInstant(date,x.source_id),original=x.title.trim().slice(0,350);
    if(!href||!isFresh({time})||!original)return null;
    const translated=x.translation_model==="assistant-zh-v1"&&typeof x.title_zh==="string"&&/[\u3400-\u9fff]/.test(x.title_zh)?x.title_zh.trim().slice(0,350):"";
    const english=!/[\u3400-\u9fff]/.test(original)&&/[A-Za-z]/.test(original);
    return {id:x.id.slice(0,100),title:translated||original,original,translated:Boolean(translated&&translated!==original),pending:english&&!translated,source:x.source.slice(0,70),category:x.category.slice(0,30),url:href,published_at:date,time,date_kind:x.date_kind==="updated"?"updated":"published",local:false};
  }
  function updateStatus(){
    panel.dataset.state=mode;
    if(mode==="loading")status.textContent="正在加载快讯";
    else if(mode==="empty")status.textContent=(failed?"更新暂缓 · ":checked?"最近检索 "+stamp(checked)+" · ":"")+"暂无24小时内快讯";
    else{
      const old=failed||!checked||Date.now()-Date.parse(checked)>75*60000;
      panel.dataset.state=old?"stale":"live";
      status.textContent=(old?"更新暂缓 · ":"最近检索 ")+(checked?stamp(checked):"");
    }
  }
  function meta(x){
    const date=x.published_at||"",when=/^\d{4}-\d{2}-\d{2}$/.test(date)?date.slice(5).replace("-","."):stamp(date);
    return [when+(x.date_kind==="updated"?" 更新":""),x.category,x.source,x.translated?"译文":x.pending?"待译":""].filter(Boolean).join(" · ");
  }
  function content(x,className){
    const a=document.createElement("a");a.className=className;a.href=x.url;a.textContent=x.title;
    a.title=x.translated?x.title+"\n原题："+x.original:x.title;
    if(!x.local){a.target="_blank";a.rel="noopener noreferrer";}
    return a;
  }
  function row(x,expanded=false){
    const el=document.createElement(expanded?"li":"article");
    if(!expanded)el.className="live-news-row";
    const m=document.createElement("p");m.className="live-news-meta";m.textContent=meta(x);
    if(expanded){
      el.append(m,content(x,"live-news-list-link"));
      if(x.translated){const o=document.createElement("p");o.className="live-news-original";o.textContent=x.original;el.append(o);}
    }else{
      const p=document.createElement("p");p.className="live-news-headline";p.append(content(x,"live-news-current-link"));el.append(m,p);
    }
    return el;
  }
  function controls(){
    const numbers=Array.from({length:Math.min(PER_SCREEN,items.length)},(_,i)=>String((active+i)%items.length+1).padStart(2,"0"));
    position.textContent=numbers.length?numbers.join(" · ")+" / "+String(items.length).padStart(2,"0"):"";
    prev.disabled=next.disabled=pause.disabled=items.length<=PER_SCREEN;
    pause.textContent=paused?"▶":"Ⅱ";pause.setAttribute("aria-pressed",String(paused));
    pause.setAttribute("aria-label",paused?"开始自动滚动":"暂停自动滚动");pause.title=paused?"开始自动滚动":"暂停自动滚动";
  }
  function render(animate=false){
    if(cleanup){clearTimeout(cleanup);cleanup=null;}
    const incoming=document.createElement("div");incoming.className="live-news-frame";
    const count=Math.min(PER_SCREEN,items.length);
    viewport.style.setProperty("--live-news-visible",String(Math.max(1,count)));
    if(!count){const p=document.createElement("p");p.className="live-news-headline";p.textContent=mode==="loading"?"正在加载快讯":"暂无24小时内的快讯";incoming.append(p);}
    else for(let i=0;i<count;i++)incoming.append(row(items[(active+i)%items.length]));
    const outgoing=frame;frame=incoming;
    if(animate&&outgoing&&!motion.matches){
      outgoing.className="live-news-frame live-news-exit";outgoing.setAttribute("aria-hidden","true");outgoing.inert=true;
      incoming.classList.add("live-news-enter");slide.replaceChildren(outgoing,incoming);
      cleanup=setTimeout(()=>{if(outgoing.parentNode===slide)outgoing.remove();incoming.classList.remove("live-news-enter");cleanup=null;},1250);
    }else slide.replaceChildren(incoming);
    controls();
  }
  function setItems(data,newMode){
    const id=items[active]?.id;
    items=data.filter(x=>isFresh(x));active=Math.max(0,items.findIndex(x=>x.id===id));mode=items.length?newMode:newMode==="loading"?"loading":"empty";
    list.replaceChildren();for(const x of items)list.append(row(x,true));
    details.hidden=!items.length;
    if(!items.length)details.open=false;
    updateStatus();render();scheduleExpiry();
  }
  function scheduleExpiry(){
    if(expiryTimer!==null){clearTimeout(expiryTimer);expiryTimer=null;}
    if(!items.length)return;
    const due=Math.min(...items.map(x=>x.time+MAX_AGE));
    expiryTimer=setTimeout(pruneExpired,Math.max(1,due-Date.now()));
  }
  function pruneExpired(){
    const fresh=items.filter(x=>isFresh(x));
    if(fresh.length!==items.length)setItems(fresh,fresh.length?mode:"empty");
    else scheduleExpiry();
  }
  function step(direction){
    pruneExpired();
    if(items.length<=PER_SCREEN)return;
    active=(active+direction*PER_SCREEN+items.length)%items.length;render(true);
  }
  prev.addEventListener("click",()=>step(-1));next.addEventListener("click",()=>step(1));
  pause.addEventListener("click",()=>{paused=!paused;controls();});
  let startY=0;
  viewport.addEventListener("touchstart",e=>{touching=true;startY=e.changedTouches[0].clientY},{passive:true});
  viewport.addEventListener("touchend",e=>{touching=false;const d=e.changedTouches[0].clientY-startY;if(Math.abs(d)>40)step(d<0?1:-1)},{passive:true});
  viewport.addEventListener("touchcancel",()=>{touching=false},{passive:true});
  async function refresh(){
    if(busy)return;busy=true;lastTry=Date.now();
    const ctl=new AbortController(),timeout=setTimeout(()=>ctl.abort(),12000);
    try{
      const r=await fetch(url+"?slot="+Math.floor(Date.now()/REFRESH),{cache:"no-store",credentials:"omit",referrerPolicy:"no-referrer",signal:ctl.signal});
      if(!r.ok)throw Error("feed unavailable");
      const v=await r.json();
      if(v.schema!==1||!Array.isArray(v.items)||!Number.isFinite(Date.parse(v.checked_at))||Date.parse(v.checked_at)>Date.now()+300000||!(v.sources_ok>0))throw Error("invalid feed");
      checked=v.checked_at;failed=false;
      const seen=new Set(),fresh=v.items.map(clean).filter(x=>x&&!seen.has(x.id)&&seen.add(x.id)).slice(0,30);
      setItems(fresh,fresh.length?"live":"empty");
    }catch{
      failed=true;
      if(mode==="loading")setItems([],"empty");
      else pruneExpired();
      updateStatus();
    }finally{clearTimeout(timeout);busy=false;}
  }
  setItems([],"loading");
  // Start immediately without a click. Only explicit pause, active link
  // interaction, expanded archive, touch gesture, or a hidden tab stops it.
  setInterval(()=>{
    if(!paused&&!touching&&!details.open&&!document.hidden&&!viewport.contains(document.activeElement)&&!viewport.querySelector("a:hover"))step(1);
  },ROTATE);
  setInterval(refresh,REFRESH);
  setInterval(()=>{pruneExpired();updateStatus();},60000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden){pruneExpired();if(Date.now()-lastTry>=REFRESH)refresh();}});
  window.addEventListener("pageshow",()=>pruneExpired());
  refresh();
})();
