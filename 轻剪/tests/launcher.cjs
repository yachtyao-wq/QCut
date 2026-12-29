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
    const installers = ['https://github.com/yachtyao-wq/QCut/releases/download/v2.2.0/qcut-windows-x64.exe', 'https://github.com/yachtyao-wq/QCut/releases/download/v2.2.0/qcut-macos.pkg']
    const links = selector=>p.locator(selector).evaluateAll(nodes=>nodes.map(a=>a.getAttribute('href')))
    assert.deepEqual(await links('.runtimeLinks a[download]'),installers)
    await p.click('#demo')
    await p.waitForFunction(()=>project&&!busy)
    await p.evaluate(()=>transcription.open())
    assert.deepEqual(await links('#asrDownloads a[download]'),installers)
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
    console.log('通过自动唤起、关闭取消、安装提示、冷启动授权、FFmpeg 缺失、原参数重试与服务复用测试')
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
