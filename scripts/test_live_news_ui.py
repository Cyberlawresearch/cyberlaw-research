"""Isolated frontend acceptance; no production site, account or activity traffic."""
import json
from datetime import datetime, timezone
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
def test():
    now=datetime.now(timezone.utc).isoformat()
    sample={"schema":1,"sources_ok":1,"checked_at":now,"items":[{"id":str(i),"title":"AI law headline "+str(i),"title_zh":"人工智能法规快讯"+str(i),"translation_model":"assistant-zh-v1","url":"https://example.org/"+str(i),"source":"测试来源","category":"人工智能治理","published_at":now} for i in range(1,8)]}
    with sync_playwright() as p:
        browser=p.chromium.launch()
        for width in (1440,390):
            page=browser.new_page(viewport={"width":width,"height":900})
            errors=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            page.route("**/*",lambda route: route.fulfill(status=200,content_type="application/json",body=json.dumps(sample),headers={"Access-Control-Allow-Origin":"*"}) if "raw.githubusercontent.com" in route.request.url else route.abort() if route.request.url.startswith(("http://","https://")) else route.continue_())
            page.goto((ROOT/"index.html").as_uri())
            frame=page.locator("#live-news-slide .live-news-frame:not([aria-hidden='true'])")
            expect(frame.locator(".live-news-row")).to_have_count(3)
            expect(frame.locator("a").first).to_have_text("人工智能法规快讯1")
            expect(frame.locator("a").first).to_have_attribute("title","人工智能法规快讯1\n原题：AI law headline 1")
            # No clicks or user actions before the first automatic transition.
            expect(frame.locator("a").first).to_have_text("人工智能法规快讯4",timeout=24500)
            expect(frame.locator(".live-news-row")).to_have_count(3)
            page.locator("#live-news-pause").click()
            held=frame.locator("a").first.inner_text()
            page.wait_for_timeout(20500)
            expect(frame.locator("a").first).to_have_text(held)
            page.locator("#live-news-next").click()
            expect(frame.locator("a").first).to_have_text("人工智能法规快讯7")
            expect(frame.locator(".live-news-row")).to_have_count(3)
            assert page.locator("#live-news-viewport").evaluate("(e)=>e.scrollWidth<=e.clientWidth+1")
            assert not errors,errors
            page.close()
            print(f"{width}px: 3 translated headlines, autoplay without clicks, pause, cyclic next and width checks passed",flush=True)
        browser.close()
if __name__=="__main__":test()
