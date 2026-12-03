"""Collect headline-only technology-law leads from public RSS/Atom feeds.
No generated news, API keys, copied full articles or changes to the daily edition.
"""
import argparse
import concurrent.futures
import datetime as dt
import email.utils
import hashlib
import html
import json
import re
import sys
import unittest
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCES = json.loads((ROOT / "data/live-news-sources.json").read_text(encoding="utf-8"))
UTC = dt.timezone.utc
SH = dt.timezone(dt.timedelta(hours=8))
WINDOW = dt.timedelta(hours=72)
MAX_BYTES = 3_000_000
TOPICS = [
    ("芯片与算力", r"芯片|半导体|算力|数据中心|先进计算|出口管制|\b(?:semiconductor|chip[s]?|GPU[s]?|compute|data cent(?:er|re)s?|export controls?|advanced computing)\b"),
    ("个人信息与数据", r"个人信息|个人数据|数据保护|数据安全|数据出境|数据跨境|公共数据|数据要素|数据流通|隐私|数据泄露|\b(?:privacy|personal data|data protection|data breach|data transfer|data governance|data security|GDPR|data leak)\b"),
    ("网络安全", r"网络安全|网络攻击|勒索软件|漏洞|黑客|恶意软件|关键信息基础设施|\b(?:cybersecurity|cyber security|cyberattack|cyber attack|ransomware|malware|vulnerabilit(?:y|ies)|hacking|hackers|CISA|critical infrastructure)\b"),
    ("人工智能治理", r"人工智能|生成式|大模型|智能体|具身智能|算法|\b(?:AI|artificial intelligence|agentic|AI agents?|large language models?|LLMs?|algorithm(?:ic)?|foundation models?|chatbots?|deepfakes?|generative AI|machine learning|ChatGPT|OpenAI|Anthropic)\b"),
    ("平台与数字竞争", r"平台经济|数字平台|互联网平台|网络交易|电商平台|平台算法|反垄断|数字市场|网络暴力|未成年人网络保护|\b(?:digital markets?|online platforms?|app stores?|social media|online safety|digital competition|Big Tech|antitrust|platform regulation|marketplace|DMA|DSA)\b"),
]
GOV = re.compile(r"法律|法规|条例|规定|监管|治理|政策|指引|指南|标准|合规|征求意见|裁判|判决|法院|诉讼|调查|处罚|执法|备案|安全|泄露|风险|数据跨境|出口|限制|许可|制裁|采购|产业|投资|试点|规则|通知|办法|管理|竞争|权益|保护|委员会|政府|\b(?:law|laws|legal|regulat\w*|policy|policies|rule[s]?|guidance|standard[s]?|compliance|court|judg\w*|litigation|lawsuit|enforcement|investigat\w*|fine[s]?|penalt\w*|security|breach|risk[s]?|export|restriction[s]?|licen[cs]\w*|sanction[s]?|investment|procurement|government|authority|commission|minister|safety|antitrust|competition|copyright|rights|ban[s]?|legislation|bill|act)\b", re.I)
TOPICS = [(name, re.compile(p, re.I)) for name,p in TOPICS]
SECURITY = re.compile(r"网络攻击|数据泄露|个人信息泄露|勒索软件|漏洞|黑客|恶意软件|\b(?:cyberattack|cyber attack|ransomware|malware|vulnerabilit(?:y|ies)|hacking|hackers|breach|CISA)\b", re.I)

def plain(value):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", html.unescape(value or ""))).strip()

def localname(tag):
    return tag.rsplit("}",1)[-1].lower()

def child(node, names):
    names = tuple(n.lower() for n in names)
    for name in names:
        for e in node:
            if localname(e.tag) == name:
                v = "".join(e.itertext()).strip()
                if v:
                    return v
    return ""

def date_value(raw, source):
    raw = (raw or "").strip()
    if not raw:
        return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
        try:
            d = dt.date.fromisoformat(raw)
            tz = SH if source["id"].startswith(("cns-","36kr")) else UTC
            return raw, dt.datetime.combine(d,dt.time.min,tz)
        except ValueError:
            return None
    try:
        value = email.utils.parsedate_to_datetime(raw)
    except (ValueError,TypeError,OverflowError):
        try:
            value = dt.datetime.fromisoformat(raw.replace("Z","+00:00"))
        except ValueError:
            return None
    if value.tzinfo is None:
        # Without a time zone, keep only the date actually provided.
        tz = SH if source["id"].startswith(("cns-","36kr")) else UTC
        return value.date().isoformat(), dt.datetime.combine(value.date(),dt.time.min,tz)
    return value.isoformat(),value

def safe_url(value, source):
    try:
        u = urllib.parse.urlsplit(urllib.parse.urljoin(source["url"],value))
        host = (u.hostname or "").lower()
        if u.scheme not in ("http","https") or u.username or u.password or u.port not in (None,80,443):
            return None
        if not any(host == d or host.endswith("."+d) for d in source["hosts"]):
            return None
        if not u.path or u.path == "/":
            return None
        query = urllib.parse.urlencode([(k,v) for k,v in urllib.parse.parse_qsl(u.query,keep_blank_values=True) if not k.lower().startswith("utm_") and k.lower() not in ("fbclid","gclid")])
        return urllib.parse.urlunsplit(("https",host,u.path,query,""))
    except (ValueError,TypeError):
        return None

def classify(title, summary):
    # The title must carry a technology-law signal; a generic article with a
    # stray keyword in its body is not sufficient.
    matches = [(n,p) for n,p in TOPICS if p.search(title)]
    if not matches:
        return None
    if not (GOV.search(title) or GOV.search(summary[:900]) or SECURITY.search(title)):
        return None
    return matches[0][0]

def parse_feed(data, source, now):
    if re.search(br"<!\s*(?:DOCTYPE|ENTITY)",data,re.I):
        raise ValueError("DTD/entity declaration not accepted")
    root=ET.fromstring(data)
    if localname(root.tag) not in ("rss","feed","rdf"):
        raise ValueError("not RSS or Atom")
    result=[]
    for node in root.iter():
        if localname(node.tag) not in ("item","entry"):
            continue
        title=plain(child(node,("title",)))
        summary=plain(child(node,("description","summary","content")))
        category=classify(title,summary)
        if not title or not category:
            continue
        link=child(node,("link",))
        for e in node:
            if localname(e.tag)=="link" and e.get("href") and e.get("rel","alternate")=="alternate":
                link=e.get("href")
                break
        url=safe_url(link,source)
        pub=child(node,("pubDate","published","date","issued","created"))
        raw=pub or child(node,("updated","modified"))
        parsed=date_value(raw,source)
        if not url or not parsed:
            continue
        stamp, instant=parsed
        if instant>now+dt.timedelta(minutes=5) or now-instant>WINDOW:
            continue
        result.append({"id":hashlib.sha256(url.encode()).hexdigest()[:20],"title":title[:350],"url":url,"source":source["name"],"source_id":source["id"],"category":category,"published_at":stamp,"date_kind":"published" if pub else "updated"})
    return result

def fetch_source(source, now):
    request=urllib.request.Request(source["url"],headers={"User-Agent":"CyberlawResearch RSS reader/1.0","Accept":"application/rss+xml, application/atom+xml, application/xml, text/xml, */*"})
    try:
        with urllib.request.urlopen(request,timeout=12) as r:
            data=r.read(MAX_BYTES+1)
        if len(data)>MAX_BYTES:
            raise ValueError("feed exceeds size limit")
        items=parse_feed(data,source,now)
        return source["id"],items,None
    except Exception as exc:
        return source["id"],[],type(exc).__name__+": "+str(exc)[:150]

def rank(items,now):
    source_map={s["id"]:s for s in SOURCES}
    valid=[]
    for x in items:
        if not isinstance(x,dict):
            continue
        s=source_map.get(x.get("source_id"))
        if not s or not isinstance(x.get("title"),str) or not x["title"].strip() or not isinstance(x.get("category"),str):
            continue
        u=safe_url(x.get("url",""),s)
        parsed=date_value(x.get("published_at",""),s)
        if not u or not parsed or not (now-WINDOW<=parsed[1]<=now+dt.timedelta(minutes=5)):
            continue
        # Retain only source-provided date/title and safe, canonical direct link.
        item={"id":hashlib.sha256(u.encode()).hexdigest()[:20],"title":plain(x["title"])[:350],"url":u,"source":s["name"],"source_id":s["id"],"category":x["category"][:30],"published_at":parsed[0],"date_kind":"updated" if x.get("date_kind")=="updated" else "published"}
        valid.append((parsed[1],item))
    valid.sort(key=lambda pair:pair[0],reverse=True)
    out=[]; urls=set(); titles=set(); counts={}
    for _,x in valid:
        title=re.sub(r"[\W_]+","",x["title"].casefold())
        source=x["source"]
        if x["url"] in urls or title in titles or counts.get(source,0)>=8:
            continue
        urls.add(x["url"]);titles.add(title);counts[source]=counts.get(source,0)+1
        out.append(x)
        if len(out)>=30:
            break
    return out

def collect(previous,output):
    now=dt.datetime.now(UTC)
    old={}
    if previous and Path(previous).is_file():
        try: old=json.loads(Path(previous).read_text(encoding="utf-8"))
        except (ValueError,OSError): old={}
    new=[]; ok=0; errors={}
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        for sid,items,error in pool.map(lambda s:fetch_source(s,now),SOURCES):
            if error:
                errors[sid]=error
            else:
                ok+=1;new.extend(items)
            print(sid, "FAILED "+error if error else "OK "+str(len(items)),flush=True)
    if not ok:
        # Never replace the last successful snapshot with a failed scan.
        raise RuntimeError("All configured feeds unavailable; retain previous snapshot")
    combined=rank(new+old.get("items",[]),now)
    record={"schema":1,"checked_at":dt.datetime.now(UTC).isoformat(),"sources_ok":ok,"sources_total":len(SOURCES),"sources_failed":len(errors),"items":combined}
    Path(output).write_text(json.dumps(record,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
    print(f"Snapshot: {len(combined)} items, {ok}/{len(SOURCES)} sources responding")
    return record

class FeedTests(unittest.TestCase):
    def setUp(self):
        self.source=SOURCES[0]
        self.now=dt.datetime(2026,12,3,8,tzinfo=UTC)
    def test_rss_fresh_dedup_and_filter(self):
        raw="""<rss><channel>
        <item><title>人工智能监管新规</title><link>https://www.chinanews.com.cn/a.html?utm_source=x</link><pubDate>Thu, 03 Dec 2026 14:30:00 +0800</pubDate></item>
        <item><title>人工智能监管新规</title><link>https://www.chinanews.com.cn/a.html</link><pubDate>Thu, 03 Dec 2026 14:30:00 +0800</pubDate></item>
        <item><title>旅游新闻</title><link>https://www.chinanews.com.cn/b.html</link><pubDate>Thu, 03 Dec 2026 14:30:00 +0800</pubDate></item>
        <item><title>数据安全旧闻</title><link>https://www.chinanews.com.cn/c.html</link><pubDate>Thu, 26 Nov 2026 14:30:00 +0800</pubDate></item>
        <item><title>数据安全无日期</title><link>https://www.chinanews.com.cn/d.html</link></item>
        <item><title>人工智能监管</title><link>https://untrusted.invalid/</link><pubDate>Thu, 03 Dec 2026 14:30:00 +0800</pubDate></item>
        </channel></rss>""".encode()
        items=rank(parse_feed(raw,self.source,self.now),self.now)
        self.assertEqual(len(items),1);self.assertEqual(items[0]["url"],"https://www.chinanews.com.cn/a.html")
    def test_atom_and_update_label(self):
        raw=b'<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>AI regulation update</title><link href="https://www.chinanews.com.cn/e.html"/><updated>2026-12-03T07:00:00Z</updated></entry></feed>'
        items=parse_feed(raw,self.source,self.now)
        self.assertEqual(len(items),1);self.assertEqual(items[0]["date_kind"],"updated")
    def test_date_only_and_unsafe_xml(self):
        self.assertEqual(date_value("2026-12-03",self.source)[0],"2026-12-03")
        self.assertIsNone(safe_url("javascript:alert(1)",self.source))
        self.assertIsNone(safe_url("https://www.chinanews.com.cn.attacker.invalid/a",self.source))
        with self.assertRaises(ValueError): parse_feed(b"<!DOCTYPE rss><rss/>",self.source,self.now)

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--previous")
    parser.add_argument("--output")
    parser.add_argument("--self-test",action="store_true")
    args=parser.parse_args()
    if args.self_test:
        unittest.main(argv=[sys.argv[0]])
    else:
        if not args.output: parser.error("--output required")
        collect(args.previous,args.output)
