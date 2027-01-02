"""Offline, isolated homepage acceptance. No external/account activity writes.

Use --base with a localhost server serving a built Pages copy (auth injection
included). Without --base this tests the checked-in HTML through file://.
Optional --snapshot uses a genuinely fetched live-news JSON for screenshots;
the actual interaction tests use clearly synthetic, locally routed fixtures.
"""
import argparse
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]

def sample():
    now = datetime.now(timezone.utc)
    entries = [
        {"id":str(i), "title":"Synthetic law headline "+str(i),
         "title_zh":"较长的测试新闻标题：人工智能治理、监管责任及个人信息保护制度的相关技术方法与规则说明"+str(i),
         "translation_model":"assistant-zh-v1", "url":"https://example.org/test/"+str(i),
         "source":"模拟来源", "category":"人工智能治理",
         "published_at":(now-timedelta(minutes=i)).isoformat(), "date_kind":"published"}
        for i in range(1,8)]
    entries[0]["title_zh"] = "超长测试标题 — " + "依法开展人工智能和平台监管的测试文字"*8
    entries = [
        dict(entries[1],id="past",title_zh="已过期的测试快讯",published_at=(now-timedelta(hours=25)).isoformat()),
        dict(entries[1],id="future",title_zh="未来测试快讯",published_at=(now+timedelta(minutes=10)).isoformat()),
        *entries]
    return {"schema":1,"sources_ok":1,"checked_at":now.isoformat(),"items":entries}

def route_all(route, base, fixture, requests):
    url = route.request.url
    if "raw.githubusercontent.com/Cyberlawresearch/cyberlaw-research/live-news-data/live-news.json" in url:
        route.fulfill(status=200,content_type="application/json",body=json.dumps(fixture),headers={"Access-Control-Allow-Origin":"*"})
    elif urlsplit(base).netloc and urlsplit(url).netloc == urlsplit(base).netloc:
        route.continue_()
    elif url.startswith(("http://","https://")):
        requests.append(url)
        route.abort()
    else:
        route.continue_()

def test(args):
    fixture=sample()
    base=(args.base.rstrip("/")+"/" if args.base else ROOT.as_uri()+"/")
    if args.base and urlsplit(base).hostname not in ("127.0.0.1","localhost","::1"):
        raise ValueError("Only isolated localhost tests are supported.")
    out=args.output
    if out:out.mkdir(parents=True,exist_ok=True)
    expected=json.loads((ROOT/"data/current-edition.json").read_text())
    requests=[]
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path=str(args.executable) if args.executable else None,args=["--no-sandbox"])
        snapshot=json.loads(args.snapshot.read_text()) if args.snapshot else fixture
        for width in (1440,1024,768,390,320):
            ctx=browser.new_context(viewport={"width":width,"height":1000},reduced_motion="reduce")
            if args.base:
                ctx.add_cookies([{"name":"cyberlaw_user","value":"researcher20","url":base,"sameSite":"Lax"}])
            ctx.route("**/*",lambda r:route_all(r,base,snapshot,requests))
            page=ctx.new_page()
            errors=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            page.goto(base+"index.html")
            page.evaluate("document.fonts.ready")
            page.wait_for_function("document.querySelector('#live-news').dataset.state!=='loading'")
            if args.base:
                expect(page.locator(".account-logout")).to_be_visible()
                assert page.locator(".site-tools a[href='account.html']").count()==1
            cards=page.locator(".portal-card[data-daily-column]")
            assert cards.count()==4
            assert cards.evaluate_all("(cards)=>cards.map(c=>c.dataset.dailyColumn)")==list(expected["pages"])
            assert cards.evaluate_all("(cards)=>cards.map(c=>c.dataset.page||c.getAttribute('href'))")==list(expected["pages"].values())
            assert page.locator(".brief-home-link").count()==4
            assert page.locator(".brief-home-lead h3 a").get_attribute("href") not in page.locator(".brief-home-link").evaluate_all("(links)=>links.map(a=>a.getAttribute('href'))")
            assert page.locator(".portal-tech img, .portal-tech picture").count()==0
            assert page.locator("a[href='archive.html']").count()==1
            assert page.locator(".brief-feature-visual figcaption, .classic-credit").count()==0
            expect(page.locator(".footer-links a[href='image-credits.html']")).to_be_visible()
            assert page.locator("#live-news-viewport").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
            assert page.evaluate("[...document.images].filter(i=>i.getBoundingClientRect().width>0).every(i=>i.complete&&i.naturalWidth>0)")
            if width>980:
                assert page.locator(".portal-brief").bounding_box()["x"] < page.locator("#live-news").bounding_box()["x"]
                assert abs(page.locator(".portal-brief").bounding_box()["y"]-page.locator("#live-news").bounding_box()["y"])<2
            if width<=760:
                page.locator(".menu-trigger").click()
                expect(page.locator(".navlinks a[href='tech-basics.html']")).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
                page.locator(".menu-trigger").click()
            assert not errors,errors
            if out:page.screenshot(path=str(out/f"homepage-{width}.png"),full_page=True)
            # Simulate changed pointers: old topic-specific pictures and quote
            # must immediately yield to the neutral illustration/summary.
            page.evaluate("""()=>{
                const brief=document.querySelector('.portal-brief');
                brief.dataset.page='articles/synthetic-new-brief.html';
                brief.querySelector('.brief-home-lead h3 a').href='articles/synthetic-new-brief.html#research-item-1';
                document.querySelector('.portal-classic').setAttribute('href','articles/synthetic-new-book.html');
                document.querySelector('.portal-media').setAttribute('href','articles/synthetic-new-media.html');
            }""")
            expect(page.locator(".brief-topic-photo")).to_be_hidden()
            expect(page.locator(".brief-photo-credit")).to_be_hidden()
            expect(page.locator(".brief-feature-vector")).to_be_visible()
            expect(page.locator(".classic-known-image")).to_be_hidden()
            expect(page.locator(".classic-generic-image")).to_be_visible()
            expect(page.locator(".media-selected")).to_be_hidden()
            ctx.close()
            print(f"{width}px: no overflow, all four current entry points and four distinct headlines, asset load, dynamic imagery, compact navigation/auth passed.",flush=True)
        # Actual JavaScript's 20-second carousel, with synthetic fixture and
        # Playwright virtual clock; no change to production timing.
        ctx=browser.new_context(viewport={"width":390,"height":850},reduced_motion="reduce")
        if args.base:ctx.add_cookies([{"name":"cyberlaw_user","value":"researcher20","url":base,"sameSite":"Lax"}])
        ctx.route("**/*",lambda r:route_all(r,base,fixture,requests))
        page=ctx.new_page();page.clock.install()
        page.goto(base+"index.html")
        frame=page.locator(".live-news-frame:not([aria-hidden='true'])")
        expect(frame.locator(".live-news-row")).to_have_count(3)
        expect(page.locator("#live-news-list li")).to_have_count(7)
        expect(frame.locator("a").first).to_have_text(fixture["items"][2]["title_zh"])
        expect(page.locator("#live-news-list")).not_to_contain_text("已过期的测试快讯")
        expect(page.locator("#live-news-list")).not_to_contain_text("未来测试快讯")
        assert frame.locator(".live-news-row").evaluate_all("(rows)=>rows.every(r=>r.scrollWidth<=r.clientWidth+1)")
        page.locator("#live-news-all summary").click()
        expect(page.locator("#live-news-list li").first).to_contain_text(fixture["items"][2]["title_zh"])
        expect(page.locator("#live-news-list li a").first).to_have_attribute("href",fixture["items"][2]["url"])
        page.locator("#live-news-all summary").click()
        page.mouse.move(0,0)
        page.clock.run_for(21000)
        expect(frame.locator("a").first).to_have_attribute("href",fixture["items"][5]["url"])
        page.locator("#live-news-pause").click()
        held=frame.locator("a").first.get_attribute("href")
        page.clock.run_for(21000)
        expect(frame.locator("a").first).to_have_attribute("href",held)
        page.locator("#live-news-next").click()
        expect(frame.locator("a").first).to_have_attribute("href",fixture["items"][8]["url"])
        expect(frame.locator(".live-news-row")).to_have_count(3)
        page.locator("#live-news-prev").click()
        expect(frame.locator("a").first).to_have_attribute("href",held)
        ctx.close()
        print("20-second real feed JS autoplay, pause, previous/next, cyclic 3, expanded long headline, stale/future exclusion passed.",flush=True)
        now=datetime.now(timezone.utc)
        expiring={"schema":1,"sources_ok":1,"checked_at":(now-timedelta(hours=2)).isoformat(),"items":[dict(fixture["items"][2],published_at=(now-timedelta(hours=24)+timedelta(seconds=8)).isoformat())]}
        ctx=browser.new_context(viewport={"width":320,"height":800},reduced_motion="reduce")
        if args.base:ctx.add_cookies([{"name":"cyberlaw_user","value":"researcher20","url":base,"sameSite":"Lax"}])
        ctx.route("**/*",lambda r:route_all(r,base,expiring,requests))
        page=ctx.new_page();page.clock.install();page.goto(base+"index.html")
        expect(page.locator("#live-news")).to_have_attribute("data-state","stale")
        expect(page.locator("#live-news-list li")).to_have_count(1)
        page.clock.run_for(10000)
        expect(page.locator("#live-news")).to_have_attribute("data-state","empty")
        expect(page.locator("#live-news-list li")).to_have_count(0)
        expect(page.locator("#live-news-slide")).to_contain_text("暂无24小时内")
        ctx.close()
        if args.base:
            ctx=browser.new_context()
            ctx.route("**/*",lambda r:route_all(r,base,fixture,requests))
            page=ctx.new_page();page.goto(base+"index.html")
            page.wait_for_url("**/login.html?**")
            ctx.close()
        browser.close()
    print("Real-time expiry from stale data and empty state; auth login redirect (built test only); external requests all intercepted. Blocked external requests:",len(requests),flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base",help="isolated localhost URL of generated Pages copy")
    parser.add_argument("--executable",type=Path,help="local Chromium executable")
    parser.add_argument("--snapshot",type=Path,help="existing verified snapshot for design screenshots")
    parser.add_argument("--output",type=Path,help="optional screenshot directory")
    test(parser.parse_args())
