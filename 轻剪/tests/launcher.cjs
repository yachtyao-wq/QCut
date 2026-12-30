// Exercise the real pairing page, with the OS handoff and recorder responses simulated.
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const path = require('node:path')
const {pathToFileURL} = require('node:url')
async function run() {
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const p = await browser.newPage()
    const base = 'http://127.0.0.1:19372'
    const errors = [], requests = []
    let running=false, available=false, closed=false
    p.setDefaultTimeout(14000)
    p.on('pageerror',e=>errors.push(e.message))
    await p.addInitScript(()=>{
      Object.defineProperty(navigator,'userAgentData',{value:{platform:'Windows'}})
      const original = window.open
      window.launches = []
      window.open = (url,...args)=>{
        if (!url.startsWith('qcut-recorder:')) return original.call(window,url,...args)
        window.launches.push(url)
        return original.call(window,'about:blank',...args)
      }
    })
    await p.context().route(base+'/pair.html',route=>{
      if (!running) return route.abort('connectionrefused')
      if (route.request().method()==='HEAD') return route.fulfill({status:200,body:''})
      return route.fulfill({path:path.resolve(__dirname,'../pair.html')})
    })
    await p.context().route(base+'/api/pair',route=>route.fulfill({json:{key:'test-only'}}))
    await p.route(base+'/api/live',route=>{
      const data = route.request().postDataJSON()
      assert.equal(route.request().headers()['x-qj-key'],'test-only')
      if (data.action==='start') requests.push(data)
      if (data.action==='stop') closed=true
      return route.fulfill({headers:{'Access-Control-Allow-Origin':'*'},
        json:{available,maxSegmentSeconds:3600,folder:'test',elapsed:1,count:0,closed}})
    })
    await p.goto(pathToFileURL(path.resolve(__dirname,'../央视频轻剪.html')).href)
    const installers = process.env.QJ_LOCAL_INSTALLERS === '1'
      ? ['downloads/qcut-windows-x64.exe','downloads/qcut-macos.pkg']
      : ['https://github.com/yachtyao-wq/QCut/releases/download/v2.2.3/qcut-windows-x64.exe', 'https://github.com/yachtyao-wq/QCut/releases/download/v2.2.3/qcut-macos.pkg']
    const links = selector=>p.locator(selector).evaluateAll(nodes=>nodes.map(a=>a.getAttribute('href')))
    assert.deepEqual(await links('.runtimeLinks a[download]'),installers)
    await p.click('#demo')
    await p.waitForFunction(()=>project&&!busy)
    await p.evaluate(()=>transcription.open())
    assert.deepEqual(await links('#asr a[download]'),[])
    assert.equal(await p.locator('#asrSetup [aria-pressed=true]').count(),0)
    assert(await p.isHidden('#asrRange'))
    assert(await p.isHidden('#asrRun'))
    assert(await p.isHidden('#asrCheck'))
    let modelReady=true
    await p.context().route(base+'/api/offline-status',route=>route.fulfill({
      headers:{'Access-Control-Allow-Origin':'*'},json:{offline:modelReady}
    }))
    await p.context().route(base+'/speech.html',route=>route.fulfill({path:path.resolve(__dirname,'../speech.html')}))
    await p.context().route(base+'/api/profile',route=>{
      assert.equal(route.request().postDataJSON().offline,true)
      return route.fulfill({json:{token:'test-only',offline:true,host:'本地离线',model:'Whisper Small'}})
    })
    // A missing protocol handler must not replace the editor or its form.
    const first=p.waitForEvent('popup')
    await p.click('#asrOffline')
    const unavailable=await first
    await p.waitForSelector('#asrInstall[open]')
    assert(unavailable.isClosed())
    assert.match(await p.innerText('#asrInstallReason'),/请下载并安装/)
    assert.equal(await p.locator('#asrInstallReason').evaluate(el=>getComputedStyle(el).color),'rgb(255, 131, 131)')
    assert.deepEqual(await links('#asrDownloads a[download]'),installers)
    // Retry after installation reuses the startup popup for authorization.
    const second=p.waitForEvent('popup')
    await p.click('#asrInstall .primary')
    const speech=await second
    running=true
    await speech.click('button:enabled')
    await p.waitForSelector('#asrCheck:enabled')
    assert.match(await p.innerText('#asrService'),/Whisper Small/)
    assert.equal(await p.locator('#asrSetup [aria-pressed=true]').getAttribute('id'),'asrOffline')
    assert(await p.isVisible('#asrRange'))
    assert(await p.isHidden('#asrPrompt'))
    await p.click('#asrMore summary')
    await p.fill('#asrPrompt','保持输入')
    let testOk=true
    await p.route(base+'/api/speech',route=>route.fulfill({
      status:testOk?200:400,headers:{'Access-Control-Allow-Origin':'*'},
      json:testOk?{segments:[],text:''}:{error:'本地模型正在识别，请稍后重试'}
    }))
    for(testOk of [true,false]){
      await p.click('#asrCheck')
      await p.waitForSelector('#asrTestResult[open]')
      assert.match(await p.innerText('#asrTestTitle'),testOk?/测试成功/:/测试失败/)
      assert.match(await p.innerText('#asrTestMessage'),testOk?/本机模型运行正常/:/稍后重试/)
      await p.click('#asrTestResult button')
      assert.equal(await p.inputValue('#asrPrompt'),'保持输入')
    }
    modelReady=false
    await p.click('#asrOffline')
    await p.waitForSelector('#asrInstall[open]')
    assert.match(await p.innerText('#asrInstallReason'),/模型或识别程序不可用/)
    await p.click('#asrInstall .secondary')
    assert.equal(await p.inputValue('#asrPrompt'),'保持输入')
    assert.deepEqual(await p.evaluate(()=>window.launches),Array(2).fill('qcut-recorder://start'))
    await p.evaluate(()=>{window.launches=[]})
    running=false
    await p.click('dialog .close')
    const click = ()=>p.click('dialog .primary')
    const url = 'rtmp://example.invalid/live/private-value'
    const open = async()=>{
      await p.click('#liveOpen')
      await p.fill('#streamURL',url)
      await p.selectOption('#segmentSeconds','60')
    }
    const launch = async()=>{
      const popup=p.waitForEvent('popup')
      await click()
      return popup
    }
    await open()
    await p.fill('#streamURL','invalid')
    await click()
    assert.deepEqual(await p.evaluate(()=>window.launches),[])
    await p.fill('#streamURL',url)
    const cancelled=await launch()
    await p.click('dialog .secondary')
    await p.waitForTimeout(550)
    assert(cancelled.isClosed())
    assert.equal(requests.length,0)
    await open()
    const missing=await launch()
    await p.waitForFunction(()=>!$('#runtimeHelp').hidden && !$('dialog .primary').disabled)
    assert(missing.isClosed())
    assert.deepEqual(await links('#runtimeHelp a[download]'),installers)
    assert.equal(await p.inputValue('#streamURL'),url)
    assert.equal(await p.inputValue('#segmentSeconds'),'60')
    assert.equal(requests.length,0)
    const cold=await launch()
    running=true
    await cold.click('#allow')
    await p.waitForFunction(()=>$('#liveFeedback').textContent.includes('FFmpeg'))
    assert.equal(await p.isVisible('#runtimeHelp'),true)
    assert.equal(requests.length,0)
    available=true
    await click()
    await p.waitForFunction(()=>liveCapture.active)
    assert.deepEqual(requests.map(r=>[r.seconds,r.url]),[[60,url]])
    assert.deepEqual(await p.evaluate(()=>window.launches),Array(3).fill('qcut-recorder://start'))
    await p.click('#liveStop')
    await p.waitForFunction(()=>!liveCapture.active)
    assert.deepEqual(errors,[])
    console.log('通过离线字幕唤起、红字安装提示、模型检查、重试授权、拉流启动和服务复用测试')
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
