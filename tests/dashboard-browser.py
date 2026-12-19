"""Reproduce the monitor UI checks in a fresh headless browser with real clicks
on desktop and real taps on mobile. The measurement archive is copied, default
locations point at empty sentinels, and every task root must stay byte-identical.
Arguments: scripts, archive (or -), screenshot directory, [read-only task roots]."""
import hashlib,json,os,pathlib,shutil,subprocess,sys,tempfile
from playwright.sync_api import sync_playwright
scripts,archive,output,*roots=sys.argv[1:]
out=pathlib.Path(output)
out.mkdir(parents=True,exist_ok=True)
roots=list(dict.fromkeys(str(pathlib.Path(r).resolve()) for r in roots))
# The default retention area, named by the scripts under test: telemetry/v4 under notify.cjs home().
formal=(pathlib.Path(subprocess.run(['node','-e','process.stdout.write(require(process.argv[1]).home())',str(pathlib.Path(scripts).resolve()/'notify.cjs')],
        check=True,capture_output=True,text=True).stdout)/'telemetry'/'v4').resolve()
steps,shots=[],[]
def write(p,obj):
    p.write_text(json.dumps(obj,ensure_ascii=False))
def manifest(d):
    d=pathlib.Path(d)
    return {str(f.relative_to(d)):hashlib.sha256(f.read_bytes()).hexdigest() for f in sorted(d.rglob('*')) if f.is_file()}
def initial(root):
    # Late-arrival fixture, deliberately reusing an actual package identifier.
    data={'criteria':[{'id':'A','requirement':'A','verify':'A'}]}
    write(root/'contract.json',data)
    write(root/'binding.json',{'contractSha256':hashlib.sha256((root/'contract.json').read_bytes()).hexdigest(),
          'workflowRevision':4,'platform':'claude-code','projectRoot':'/第三案','createdAt':'2026-12-17T00:00:00Z'})
    write(root/'dispatch.json',{'packages':{'inFlight':[{'id':'WP-WEB-68','acceptanceIds':['A'],'startedAt':'2026-12-17T00:00:00Z'}]}})
    (root/'dispatch-history.jsonl').write_text('{"at":"2026-12-17T00:00:00Z","inFlight":[{"id":"WP-WEB-68"}]}\n')
def inspect(browser,url,width,expected):
    name='手機' if width<700 else '桌機'
    c=browser.new_context(viewport={'width':width,'height':844 if width<700 else 960},is_mobile=width<700,has_touch=width<700,
                          reduced_motion='reduce' if width<700 else 'no-preference',permissions=['clipboard-read','clipboard-write'])
    assert not c.pages
    p=c.new_page()
    p.set_default_timeout(10000)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('console',lambda msg:errors.append(msg.text) if msg.type=='error' else None)
    p.goto(url)
    def one(selector):
        return p.locator(selector).first
    def click(target,label=None):
        obj=one(target) if isinstance(target,str) else target
        obj.tap() if width<700 else obj.click()
        steps.append([name,'觸控' if width<700 else '點擊',label or (target if isinstance(target,str) else '指定元件')])
    def close():
        click('#close','關閉明細')
        p.locator('#panel').wait_for(state='hidden')
    def snap(label,full=False,toast=False,element=None,ready=None):
        if not toast:
            # Keep transient notices out of unrelated evidence shots.
            p.wait_for_function("()=>document.getElementById('toast').textContent===''",timeout=6000)
        # A shot of something moving waits for the movement to finish instead of a fixed pause.
        p.wait_for_function(ready,timeout=3000) if ready else p.wait_for_timeout(500)
        assert not errors,errors
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'),label
        text=p.locator('body').inner_text()
        assert not any(x in text for x in ('undefined','NaN','[object Object]','null%','Infinity','待核實 位','待核實 分鐘','待核實待核實')),label
        # Every headline number stays on one line, including unknown values.
        assert p.evaluate("[...document.querySelectorAll('.stat .num')].every(e=>e.getBoundingClientRect().height<parseFloat(getComputedStyle(e).lineHeight)*1.6)"),label
        file=out/(name+label+'.png')
        if element is None:p.screenshot(path=str(file),full_page=full)
        else:element.screenshot(path=str(file))
        shots.append(file.name)
    def issue(title):
        # Open one specific problem by its title, never just the first row.
        row=p.locator('.issue').filter(has=p.locator('h3',has_text=title)).first
        assert row.count(),title
        click(row.locator('[data-detail]'),'看歷程：'+title)
        p.locator('#panel').wait_for(state='visible')
        return p.locator('#detail').inner_text()
    def tones(label):
        # A status colour says the same as its word: a paused lane that still has registered packages reads as paused,
        # and a task whose criteria all passed formally reads as complete in the same green as registered work. A problem
        # card that shows one of these words shows it in the same colour as the project card.
        bad=p.evaluate("""()=>[...document.querySelectorAll('article>.between>.pill,.lane>.pill,.issue .mark>.pill')].filter(e=>{
            const s=e.textContent,want=s==='監看異常'?'danger':s==='有在途登記'||s==='已完成'||s==='已結案'?'ok':'wait';
            return (!e.closest('.issue')||['監看異常','有在途登記','已完成','已結案'].includes(s))&&!e.classList.contains(want)}).map(e=>e.className+' '+e.textContent)""")
        assert not bad,(label,bad)
    p.wait_for_selector('article',timeout=40000)
    p.wait_for_function('n=>document.querySelectorAll("article").length===n',arg=expected,timeout=40000)
    tones('總覽');snap('總覽');snap('總覽全頁',True)
    # An hour is named once on a chart's time axis, also when the chart covers only one or two hours.
    for labels in p.evaluate("()=>[...document.querySelectorAll('.axis')].map(a=>[...a.children].map(s=>s.textContent).filter(Boolean))"):
        assert labels and len(labels)==len(set(labels)),labels
    click('#how','資料說明');assert '本機唯讀監控' in p.locator('#detail').inner_text();close()
    click('[data-method]','查看計分方式')
    method=p.locator('#detail').inner_text()
    assert '每條只計一次' in method and '純證據條文未見成果計 0' in method
    # The 未計入 terms explain the overall delivery figure only. The formal pass rate in the same row can be 待核實 on
    # its own while every criterion has a known stage, and then the method lists no uncounted criteria.
    if '待核實' in one('.allmeter .meter.primary').inner_text():
        assert '條（未計入）' in method and '待核實（未計入）' in method
    snap('計分');close()
    click('.bar','點選柱狀圖');assert '包' in one('.hint').inner_text()
    click('[data-play]','開始回放')
    assert p.locator('.current').count()==1 and '停止' in one('.playing [data-play]').inner_text()
    # Each hour lights its bar over 0.17 s and the next hour follows 0.62 s later. The shot waits for the bar to finish
    # lighting up, so the hint and the lit bar in the picture name the same hour.
    snap('回放',ready="()=>{const c=document.querySelector('.playing');return !!c&&c.getAnimations({subtree:true}).every(a=>a.playState!=='running')}")
    assert one('.playing .hint').inner_text()==one('.playing .bar.current').get_attribute('data-val')
    assert p.locator('.current').count()==1
    click('.playing [data-play]','停止回放');assert p.locator('.playing').count()==0
    click('.issue [data-copy]','複製排查提示詞');p.locator('#toast').filter(has_text='已複製').wait_for()
    snap('複製',toast=True)
    clip=p.evaluate('navigator.clipboard.readText()')
    assert '先唯讀查證' in clip and '證據' in clip
    versions=next(x for x in clip.split('\n') if x.startswith('版本：'))[3:].split('、')
    assert len(versions)==len(set(versions)),versions
    detail=issue('退回紀錄')
    assert '累計' in detail and '處理歷程' in detail and ('涉及' in detail or '退回' in detail)
    rework=p.locator('#prompt').input_value()
    click('#detail [data-copy]','歷程內複製');p.locator('#feedback').filter(has_text='已複製').wait_for()
    assert p.evaluate('navigator.clipboard.readText()')==rework
    snap('重工歷程');close()
    detail=issue('工作包等待接續')
    assert '等待' in detail and '解除後可推進' in detail
    snap('等待歷程');close()
    click('[data-tab="1"]','執行線');tones('執行線');click('summary','受阻工作包明細')
    assert '已等' in p.locator('details[open]').first.inner_text() or '等待起點待核實' in p.locator('details[open]').first.inner_text()
    snap('執行線等待');snap('執行線全頁',True)
    sections=p.locator('#view section').count()
    second=p.locator('[data-scope]').nth(2)
    picked=second.inner_text()
    click(second,'切換專案：'+picked)
    assert p.locator('#view section').count()==1 and picked in p.locator('#view section h2').first.inner_text()
    snap('切案')
    click('[data-scope="全部"]','切回全部專案');assert p.locator('#view section').count()==sections
    click('[data-go="2"]','條文追蹤');snap('條文');snap('條文全頁',True)
    click('[data-score]','看依據');snap('依據');close()
    # Missing values stay visible as unknown, never as zero or a partial average.
    click('[data-tab="2"]','條文追蹤（全部）')
    unknown=p.locator('tr').filter(has=p.locator('.weight',has_text='待核實'))
    if unknown.count():
        click(unknown.first.locator('[data-score]'),'看待核實條文依據')
        assert '待核實' in p.locator('#detail').inner_text()
        snap('缺值依據');close()
        click('[data-method]','查看計分方式（缺值）')
        last=p.locator('#distribution .strip').last
        assert '待核實（未計入）' in last.inner_text()
        p.mouse.move(width*0.8,400);p.mouse.wheel(0,2400);p.wait_for_timeout(300)
        steps.append([name,'捲動','計分說明捲到各階段條文數底部'])
        if not p.evaluate("e=>e.getBoundingClientRect().bottom<=innerHeight",last.element_handle()):
            last.scroll_into_view_if_needed()
        snap('缺值計分');close()
    third=p.locator('article').filter(has=p.locator('h2',has_text='第三案'))
    click('[data-tab="0"]','全案總覽（缺值卡片）')
    assert '已核 0 / 1 條' in third.inner_text()
    snap('缺值卡片',element=third)
    click('[data-tab="3"]','工作包');click('[data-kind="all"]','全部工作包');click('[data-step="1"]','下一頁');click('[data-step="-1"]','上一頁')
    one('#query').fill('WP-WEB-68');steps.append([name,'輸入','搜尋 WP-WEB-68'])
    assert p.locator('[data-job]').count()==2
    click('[data-scope]:has-text("第三案")','切換專案：第三案')
    assert p.locator('[data-job]').count()==1
    click('[data-job]','工作包明細（缺實耗）');assert '未能核對' in p.locator('#detail').inner_text()
    snap('缺值用量');close()
    click('[data-scope="全部"]','切回全部專案');one('#query').fill('')
    for group in ['inFlight','future','ready','completed','open','all']:
        click('[data-kind="'+group+'"]','篩選 '+group)
    one('#laneSel').select_option(index=1);one('#laneSel').select_option(index=0)
    for sort in ['agents','recent','default','usage']:one('#sort').select_option(sort)
    steps.append([name,'選單','執行線篩選與四種排序'])
    snap('工作包');snap('工作包全頁',True)
    click('[data-job]','工作包明細（用量）');snap('用量')
    assert '其中快取輸入' in p.locator('#detail').inner_text()
    close();click('[data-tab="0"]','全案總覽');click('[data-go="3"][data-kind="future"]','接下來的工作')
    assert one('[data-kind="future"]').get_attribute('aria-pressed')=='true'
    click('[data-tab="0"]','全案總覽');click('article [data-go="3"]','逐包用量')
    assert not errors,errors
    print(name,'real interactions OK',flush=True)
    c.close()
def run():
    with tempfile.TemporaryDirectory() as d,sync_playwright() as pw:
        base=pathlib.Path(d).resolve()
        root,copy,home,user=base/'run',base/'archive',base/'home',base/'user'
        for x in (root,home,user):x.mkdir()
        initial(root)
        if archive!='-':
            src=pathlib.Path(archive).resolve()
            assert src!=formal and formal not in src.parents,'測試不得使用預設正式留存區'
            shutil.copytree(src,copy)
        else:copy.mkdir()
        before={r:manifest(r) for r in roots},manifest(copy)
        env=dict(os.environ,LONG_TASK_TELEMETRY_DIR=str(copy),LONG_TASK_HOME=str(home),HOME=str(user))
        env.pop('NODE_TEST_CONTEXT',None)
        server=subprocess.Popen(['node',scripts+'/dashboard.cjs','serve',*roots,str(root)],env=env,stdout=subprocess.PIPE,text=True)
        try:
            url=server.stdout.readline().strip()
            b=pw.chromium.launch()
            assert not b.contexts
            try:
                for width in [1440,390]:inspect(b,url,width,len(roots)+1)
            finally:b.close()
        finally:server.terminate();server.wait(timeout=10)
        after={r:manifest(r) for r in roots},manifest(copy)
        assert before==after,'任務目錄或量測留存有變動'
        assert not any(home.rglob('*')) and not any(user.rglob('*')),'預設位置替身目錄被寫入'
        write(out/'互動紀錄.json',{'scripts':str(pathlib.Path(scripts).resolve()),'roots':roots,'archive':archive,'steps':steps,'screenshots':shots,
              'unchanged':{'roots':True,'archive':True,'sentinels':True}})
        print('roots and archive unchanged; sentinels empty',flush=True)
if __name__=='__main__':run()
