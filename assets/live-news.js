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
  const REFRESH=5*60*1000,MAX_AGE=72*60*60*1000,PER_SCREEN=3,ROTATE=20000;
  let items=[],active=0,paused=false,touching=false,busy=false,checked=null,lastTry=0,mode="fallback",failed=false,frame=null,cleanup=null;
  const stamp=value=>{const d=new Date(value);return Number.isFinite(d.valueOf())?fmt.format(d):"";};
  const safeLink=(value,local=false)=>{
    try{const u=new URL(value,location.href);if(u.username||u.password)return null;if(local)return u.origin===location.origin&&u.pathname.includes("/articles/")?u.href:null;return u.protocol==="https:"?u.href:null;}catch{return null;}
  };
  function clean(x){
    if(!x||typeof x.title!=="string"||typeof x.source!=="string"||typeof x.category!=="string"||typeof x.id!=="string")return null;
    const href=safeLink(x.url),date=typeof x.published_at==="string"?x.published_at:"",time=Date.parse(date),original=x.title.trim().slice(0,350);
    if(!href||!Number.isFinite(time)||time>Date.now()+300000||Date.now()-time>MAX_AGE||!original)return null;
    const translated=x.translation_model==="assistant-zh-v1"&&typeof x.title_zh==="string"&&/[\u3400-\u9fff]/.test(x.title_zh)?x.title_zh.trim().slice(0,350):"";
    const english=!/[\u3400-\u9fff]/.test(original)&&/[A-Za-z]/.test(original);
    return {id:x.id.slice(0,100),title:translated||original,original,translated:Boolean(translated&&translated!==original),pending:english&&!translated,source:x.source.slice(0,70),category:x.category.slice(0,30),url:href,published_at:date,date_kind:x.date_kind==="updated"?"updated":"published",local:false};
  }
  function fallback(){
    const card=document.querySelector(".portal-brief");
    if(!card)return [];
    return Array.from(card.querySelectorAll(".brief-home-link")).map((a,i)=>{
      const h=a.querySelector("h4"),t=a.querySelector("time"),href=safeLink(a.getAttribute("href"),true);
      return h&&t&&href?{id:"brief-"+i,title:h.textContent.trim(),source:"全球科技法简报",category:"往期简报",url:href,published_at:t.getAttribute("datetime"),date_kind:"published",local:true}:null;
    }).filter(Boolean).slice(0,8);
  }
  function updateStatus(){
    panel.dataset.state=mode;
    if(mode==="fallback")status.textContent="快讯暂未就绪 · 显示最近简报";
    else if(mode==="empty")status.textContent=(checked?"最近检索 "+stamp(checked)+" · ":"")+"暂无新快讯";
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
    if(!count){const p=document.createElement("p");p.className="live-news-headline";p.textContent="暂无符合主题的近期快讯";incoming.append(p);}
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
    items=data;active=Math.max(0,items.findIndex(x=>x.id===id));mode=newMode;
    list.replaceChildren();for(const x of items)list.append(row(x,true));
    details.hidden=!items.length;updateStatus();render();
  }
  function step(direction){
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
      if(mode==="fallback"||mode==="empty")setItems(fallback(),"fallback");
      else{const fresh=items.filter(x=>Date.now()-Date.parse(x.published_at)<=MAX_AGE);if(fresh.length!==items.length)setItems(fresh,fresh.length?"live":"empty");}
      updateStatus();
    }finally{clearTimeout(timeout);busy=false;}
  }
  setItems(fallback(),"fallback");
  // Start immediately without a click. Only explicit pause, active link
  // interaction, expanded archive, touch gesture, or a hidden tab stops it.
  setInterval(()=>{
    if(!paused&&!touching&&!details.open&&!document.hidden&&!viewport.contains(document.activeElement)&&!viewport.querySelector("a:hover"))step(1);
  },ROTATE);
  setInterval(refresh,REFRESH);setInterval(updateStatus,60000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden&&Date.now()-lastTry>=REFRESH)refresh();});
  refresh();
})();
