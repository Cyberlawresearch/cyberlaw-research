"""Isolated browser test. Every request is intercepted; no production logins/writes."""
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect
import json, os, sys, time
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import apply_site_brand
ORIGIN='https://cyberlawresearch.github.io'
PREFIX='/cyberlaw-research/'
BASE=ORIGIN+PREFIX
# Generated locally, not real passwords/keys.
def fnv(s):
    h=0x811c9dc5
    for ch in s:
        h=((h^ord(ch))*0x01000193)&0xffffffff
    return h
def html(name):
    x=apply_site_brand.transform((ROOT/name).read_text(),Path(name))
    if name!='login.html':
        x=x.replace('</head>','<script src="assets/auth.js?v=5"></script></head>',1)
    return x
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.environ.get('CHROMIUM','/workspace/shared/astra-design/chromium'),args=['--no-sandbox'])
    context=browser.new_context(viewport={'width':1100,'height':900})
    events={}; calls=[]; failed=set(); rejected=set(); blocked=[]
    def intercept(route):
        req=route.request; url=urlparse(req.url)
        if url.hostname=='btgmuyuhmjzgxmpkglah.supabase.co':
            h={'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Headers':'content-type, apikey','Access-Control-Allow-Methods':'POST, OPTIONS'}
            if req.method=='OPTIONS':
                route.fulfill(status=204,headers=h,body='');return
            d=json.loads(req.post_data);action=d['action'];calls.append(d)
            result={'ok':True};status=200
            if action=='login_record':
                eid=d['event_id']
                if d['source']=='browser_reported':
                    assert set(d)=={'action','account','source','event_id'}
                else:
                    assert d['key']=='b'*64
                if d['account']=='researcher20' and not failed:
                    failed.add(eid);status=503;result={'ok':False,'error':'unavailable'}
                elif d['account']=='researcher39':
                    rejected.add(eid);status=503;result={'ok':False,'error':'unavailable'}
                else:
                    events.setdefault(eid,{'event_id':eid,'account':d['account'],'source':d['source'],'received_at':'2027-01-02T11:15:17Z'})
            elif action=='verify':
                if (d['account'],d['key']) not in [('researcher20','b'*64),('researcher02','a'*64)]:
                    status=401;result={'ok':False,'error':'unauthorized'}
                else:result.update(account=d['account'],admin=d['account']=='researcher02')
            elif action=='online':result['online']=[{'account':'researcher02','last_seen':'2027-01-02T11:15:17Z','browser_reported':True}]
            elif action=='history':result.update(rows=[],total=0,page=1)
            elif action=='login_history':
                assert d['key']=='a'*64
                rows=[e for e in events.values() if not d['account'] or e['account']==d['account']]
                result.update(rows=rows,total=len(rows),page=1)
            elif action not in ('report','heartbeat'):raise AssertionError(action)
            route.fulfill(status=status,headers=h,content_type='application/json',body=json.dumps(result));return
        if req.url.startswith(BASE):
            name=url.path[len(PREFIX):] or 'index.html'
            if name in ('login.html','index.html','account.html'):
                route.fulfill(status=200,content_type='text/html',body=html(name));return
            p=(ROOT/name).resolve()
            if name.startswith('assets/') and p.is_file() and ROOT in p.parents:
                route.fulfill(path=str(p));return
        blocked.append(req.url);route.abort()
    context.route('**/*',intercept)
    page=context.new_page()
    def login(account,password):
        page.goto(BASE+'login.html')
        page.wait_for_function("typeof window.CyberlawPresence?.recordLogin==='function'")
        page.locator('#login-user').fill(account)
        page.locator('#login-password').fill(password)
        page.locator('button[type=submit]').click()
    # Override only browser under test. Verify bad credentials produce no event.
    page.goto(BASE+'login.html')
    for a in ('researcher20','researcher39','researcher02'):
        page.evaluate("([a,h])=>{localStorage.setItem('cyberlawPasswordVersion::'+a,'3');localStorage.setItem('cyberlawPasswordOverride::'+a,String(h))}",[a,fnv(a+'|synthetic-test')])
    login('researcher20','incorrect')
    expect(page.locator('#login-error')).to_have_text('账号或密码不正确。')
    assert not events and not any(c['action']=='login_record' for c in calls)
    login('researcher20','synthetic-test')
    page.wait_for_url(BASE+'index.html')
    page.wait_for_timeout(1000)
    assert len(events)==1,(events,calls)
    assert failed==set(events)
    first_id=next(iter(events))
    first_attempts=[c for c in calls if c['action']=='login_record']
    assert len(first_attempts)>=2 and {c['event_id'] for c in first_attempts}=={first_id}
    page.reload();page.wait_for_timeout(300)
    assert len(events)==1
    # Second explicit login = a new event even on same day.
    login('researcher20','b'*64)
    page.wait_for_url(BASE+'index.html');page.wait_for_timeout(500)
    assert len(events)==2 and {e['source'] for e in events.values()}=={'browser_reported','verified_key'}
    login('researcher39','synthetic-test')
    page.wait_for_url(BASE+'index.html');page.wait_for_timeout(300)
    assert rejected and len(events)==2 # telemetry outage never blocks access
    # Administrator uses ordinary login then separate key verification on account page.
    login('researcher02','synthetic-test')
    page.wait_for_url(BASE+'index.html');page.wait_for_timeout(300)
    assert len(events)==3
    page.goto(BASE+'account.html')
    expect(page.locator('#presence-admin')).to_be_visible()
    page.locator('#presence-verify-key').fill('a'*64)
    page.locator('#presence-verify-form button').click()
    expect(page.locator('#presence-count')).to_have_text('1')
    expect(page.locator('#login-history-status')).to_contain_text('3 条登录事件')
    expect(page.locator('#login-history-rows')).to_contain_text('19:15:17')
    expect(page.locator('#login-history-rows')).to_contain_text('密钥验证')
    expect(page.locator('#login-history-rows')).to_contain_text('普通登录（浏览器上报）')
    page.locator('#login-history-account').select_option('researcher20')
    expect(page.locator('#login-history-status')).to_contain_text('2 条登录事件')
    assert len(events)==3 # admin re-verification does not count as website login.
    assert len([c for c in calls if c['action']=='login_record' and c['account']=='researcher02'])>=1
    # Access administrator query only after verified; switching account logs out admin.
    assert page.locator('#login-history-table tbody tr').count()==2
    page.screenshot(path='/tmp/login-events-admin.png',full_page=True)
    page.set_viewport_size({'width':390,'height':850});page.wait_for_timeout(100)
    assert page.locator('#login-history-table').is_visible()
    assert page.evaluate('document.documentElement.scrollWidth<=window.innerWidth+1')
    page.screenshot(path='/tmp/login-events-admin-mobile.png',full_page=True)
    browser.close()
print('PASS isolated browser submit: bad password none, ordinary event retry same UUID, reload none, verified-key event, telemetry failure no blocked login, admin separate verification no event, 3 rows including time/source, filter.')
