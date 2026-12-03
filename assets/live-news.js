(() => {
  "use strict";
  const panel = document.getElementById("live-news");
  if (!panel) return;
  const url = "https://raw.githubusercontent.com/Cyberlawresearch/cyberlaw-research/live-news-data/live-news.json";
  const slide = document.getElementById("live-news-slide");
  const status = document.getElementById("live-news-status");
  const list = document.getElementById("live-news-list");
  const position = document.getElementById("live-news-position");
  const prev = document.getElementById("live-news-prev");
  const next = document.getElementById("live-news-next");
  const pause = document.getElementById("live-news-pause");
  const details = document.getElementById("live-news-all");
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const fmt = new Intl.DateTimeFormat("zh-CN", {timeZone:"Asia/Shanghai",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false});
  const REFRESH = 30 * 60 * 1000;
  const MAX_AGE = 72 * 60 * 60 * 1000;
  let items = [], active = 0, paused = motion.matches, hovering = false, touching = false, busy = false, checked = null, lastTry = 0, mode = "fallback", failed = false;
  const stamp = value => { const d = new Date(value); return Number.isFinite(d.valueOf()) ? fmt.format(d) : ""; };
  const safeLink = (value, local=false) => {
    try {
      const u = new URL(value, location.href);
      if (u.username || u.password) return null;
      if (local) return u.origin === location.origin && u.pathname.includes("/articles/") ? u.href : null;
      return u.protocol === "https:" ? u.href : null;
    } catch { return null; }
  };
  function clean(x) {
    if (!x || typeof x.title !== "string" || typeof x.source !== "string" || typeof x.category !== "string" || typeof x.id !== "string") return null;
    const href = safeLink(x.url);
    const date = typeof x.published_at === "string" ? x.published_at : "";
    const time = Date.parse(date);
    if (!href || !Number.isFinite(time) || time > Date.now()+300000 || Date.now()-time > MAX_AGE || !x.title.trim()) return null;
    return {id:x.id.slice(0,100),title:x.title.trim().slice(0,350),source:x.source.slice(0,70),category:x.category.slice(0,30),url:href,published_at:date,date_kind:x.date_kind==="updated"?"updated":"published",local:false};
  }
  function fallback() {
    const card = document.querySelector(".portal-brief");
    if (!card) return [];
    return Array.from(card.querySelectorAll(".brief-home-link")).map((a,i) => {
      const h = a.querySelector("h4"), t=a.querySelector("time"), href=safeLink(a.getAttribute("href"),true);
      return h && t && href ? {id:"brief-"+i,title:h.textContent.trim(),source:"全球科技法简报",category:"往期简报",url:href,published_at:t.getAttribute("datetime"),date_kind:"published",local:true} : null;
    }).filter(Boolean).slice(0,8);
  }
  function updateStatus(){
    panel.dataset.state = mode;
    if (mode==="fallback") status.textContent="快讯暂未就绪 · 显示最近简报";
    else if (mode==="empty") status.textContent=(checked?"最近检索 "+stamp(checked)+" · ":"")+"暂无新快讯";
    else {
      const old=failed || !checked || Date.now()-Date.parse(checked)>75*60000;
      panel.dataset.state=old?"stale":"live";
      status.textContent=(old?"更新暂缓 · ":"最近检索 ")+(checked?stamp(checked):"");
    }
  }
  function meta(x){
    const date=x.published_at||"";
    const when=/^\d{4}-\d{2}-\d{2}$/.test(date)?date.slice(5).replace("-","."):stamp(date);
    return [when+(x.date_kind==="updated"?" 更新":""),x.category,x.source].filter(Boolean).join(" · ");
  }
  function content(x, className) {
    const a=document.createElement("a"); a.className=className; a.href=x.url; a.textContent=x.title;
    if (!x.local) { a.target="_blank"; a.rel="noopener noreferrer"; }
    return a;
  }
  function render(animate=false) {
    slide.replaceChildren();
    const x=items[active];
    if (!x) { const p=document.createElement("p");p.className="live-news-headline";p.textContent="暂无符合主题的近期快讯";slide.append(p); }
    else {
      const m=document.createElement("p");m.className="live-news-meta";m.textContent=meta(x);
      const p=document.createElement("p");p.className="live-news-headline";p.append(content(x,"live-news-current-link"));slide.append(m,p);
    }
    if(animate&&!motion.matches){slide.classList.remove("live-news-slide-in");void slide.offsetWidth;slide.classList.add("live-news-slide-in");}
    position.textContent=items.length?String(active+1).padStart(2,"0")+" / "+String(items.length).padStart(2,"0"):"";
    prev.disabled=next.disabled=pause.disabled=items.length<2;
    pause.textContent=paused?"▶":"Ⅱ";pause.setAttribute("aria-pressed",String(paused));
    pause.setAttribute("aria-label",paused?"开始自动轮播":"暂停自动轮播");pause.title=paused?"开始自动轮播":"暂停自动轮播";
  }
  function setItems(data, newMode) {
    const id=items[active]?.id;
    items=data;active=Math.max(0,items.findIndex(x=>x.id===id));mode=newMode;
    list.replaceChildren();
    for(const x of items){const li=document.createElement("li"),m=document.createElement("p");m.className="live-news-meta";m.textContent=meta(x);li.append(m,content(x,"live-news-list-link"));list.append(li);}
    details.hidden=!items.length;
    updateStatus();render();
  }
  function step(n){ if(items.length<2)return;active=(active+n+items.length)%items.length;render(true); }
  prev.addEventListener("click",()=>step(-1));next.addEventListener("click",()=>step(1));
  pause.addEventListener("click",()=>{paused=!paused;render()});
  panel.addEventListener("mouseenter",()=>{hovering=true});panel.addEventListener("mouseleave",()=>{hovering=false});
  let startY=0;
  slide.addEventListener("touchstart",e=>{touching=true;startY=e.changedTouches[0].clientY},{passive:true});
  slide.addEventListener("touchend",e=>{touching=false;const d=e.changedTouches[0].clientY-startY;if(Math.abs(d)>40)step(d<0?1:-1)},{passive:true});
  slide.addEventListener("touchcancel",()=>{touching=false},{passive:true});
  async function refresh(){
    if(busy)return;busy=true;lastTry=Date.now();
    const ctl=new AbortController(),timeout=setTimeout(()=>ctl.abort(),12000);
    try {
      const r=await fetch(url+"?slot="+Math.floor(Date.now()/REFRESH),{cache:"no-store",credentials:"omit",referrerPolicy:"no-referrer",signal:ctl.signal});
      if(!r.ok)throw Error("feed unavailable");
      const v=await r.json();
      if(v.schema!==1||!Array.isArray(v.items)||!Number.isFinite(Date.parse(v.checked_at))||Date.parse(v.checked_at)>Date.now()+300000||!(v.sources_ok>0))throw Error("invalid feed");
      checked=v.checked_at;failed=false;
      const seen=new Set(),fresh=v.items.map(clean).filter(x=>x&&!seen.has(x.id)&&seen.add(x.id)).slice(0,30);
      setItems(fresh,fresh.length?"live":"empty");
    }catch{
      failed=true;
      if(mode==="fallback"||mode==="empty"){setItems(fallback(),"fallback");}
      else {const fresh=items.filter(x=>Date.now()-Date.parse(x.published_at)<=MAX_AGE);if(fresh.length!==items.length)setItems(fresh,fresh.length?"live":"empty");}
      updateStatus();
    }finally{clearTimeout(timeout);busy=false;}
  }
  setItems(fallback(),"fallback");
  setInterval(()=>{if(!paused&&!hovering&&!touching&&!details.open&&!document.hidden&&!panel.contains(document.activeElement))step(1);},6500);
  setInterval(refresh,REFRESH);
  setInterval(updateStatus,60000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden&&Date.now()-lastTry>=REFRESH)refresh();});
  refresh();
})();
