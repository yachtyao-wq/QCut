// Test the dialog and exact RTMP API payload without using an external stream.
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const path = require('node:path')

async function check() {
  const b = await chromium.launch({channel:'chrome'})
  try {
    const p = await b.newPage({viewport:{width:1280,height:800}})
    const errors = [], requests = []
    p.on('pageerror',e=>errors.push(e.message))
    p.setDefaultTimeout(7000)
    let legacy = true, closed = false
    await p.route('http://localhost:19372/**',async r=>{
      if (new URL(r.request().url()).pathname==='/')
        return r.fulfill({path:path.resolve(__dirname,'../央视频轻剪.html'),contentType:'text/html'})
      if (!r.request().url().endsWith('/api/live')) return r.abort()
      const {action,seconds} = r.request().postDataJSON()
      if (action==='start') {
        requests.push(seconds)
        closed = false
      }
      if (action==='stop') closed = true
      return r.fulfill({json:{available:true,maxSegmentSeconds:legacy?undefined:3600,
        elapsed:3,count:0,closed,folder:'test'}})
    })
    await p.goto('http://localhost:19372/')
    await p.click('#demo')
    await p.waitForFunction(()=>!!project && !busy)
    const open = async ()=>{
      await p.click('#liveOpen')
      await p.fill('#streamURL','rtmp://example.invalid/live/test')
    }
    const start = ()=>p.click('dialog .primary')
    await open()
    assert.deepEqual(await p.locator('#segmentSeconds option').allTextContents(),
      ['10 秒','30 秒','1 分钟','5 分钟','自定义'])
    assert.equal(await p.inputValue('#segmentSeconds'),'10')
    assert.equal(await p.isVisible('#customSeconds'),false)
    await p.selectOption('#segmentSeconds','custom')
    for (const value of ['','0','-1','1.5','3601']) {
      await p.fill('#customSeconds',value)
      await start()
      assert.match(await p.textContent('#liveFeedback'),/整数秒/)
    }
    await p.selectOption('#segmentSeconds','300')
    assert.equal(await p.isVisible('#customSeconds'),false)
    await start()
    await p.waitForFunction(()=>$('#liveFeedback').textContent.includes('新版录制环境'))
    assert.equal(requests.length,0)
    legacy = false
    for (const seconds of [10,30,60,300,1,3600,97]) {
      if (requests.length) await open()
      if ([10,30,60,300].includes(seconds)) await p.selectOption('#segmentSeconds',String(seconds))
      else {
        await p.selectOption('#segmentSeconds','custom')
        await p.fill('#customSeconds',String(seconds))
      }
      await start()
      await p.waitForFunction(()=>liveCapture.active)
      assert.equal(requests.at(-1),seconds)
      assert.equal(await p.evaluate(()=>decodeProject(JSON.parse(manifest(project))).draft.segmentSeconds),seconds)
      await p.click('#liveStop')
      await p.waitForFunction(()=>!liveCapture.active)
      await p.click('dialog .close')
    }
    await open()
    assert.equal(await p.inputValue('#segmentSeconds'),'custom')
    assert.equal(await p.inputValue('#customSeconds'),'97')
    assert.deepEqual(errors,[])
    console.log('通过四档预设、自定义时长、边界值、旧服务提示和工程恢复测试')
  } finally {await b.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1})
