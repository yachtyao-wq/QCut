// Uses bundled, silent sample media. No live stream or local recorder required.
const assert = require('node:assert/strict')
const {pathToFileURL} = require('node:url')
const path = require('node:path')
const {chromium} = require('playwright')

async function check() {
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const p = await browser.newPage({viewport:{width:1280,height:800}})
    const errors = []
    p.on('pageerror',error=>errors.push(error.message))
    p.setDefaultTimeout(10000)
    await p.goto(pathToFileURL(path.resolve(__dirname,'..','央视频轻剪.html')).href)
    await p.click('#demo')
    await p.waitForFunction(()=>!!project && !busy)
    await p.waitForFunction(()=>{
      const cells = [...document.querySelectorAll('.film.sampled div')]
      return new Set(cells.map(cell=>cell.style.backgroundImage).filter(Boolean)).size > 5
    })
    const subtitles = p.locator('.lane[data-track="2"] .clip')
    const count = () => p.locator('.lane[data-track="2"] .clip.selected').count()
    const text = () => p.evaluate(()=>laneClips(2).map(c=>[c.text,c.start,c.len,c.x,c.y]))
    const before = await text()
    const toggle = process.platform === 'darwin' ? 'Meta' : 'Control'
    await subtitles.nth(0).click()
    await subtitles.nth(2).click({modifiers:[toggle]})
    assert.equal(await count(),2)
    await p.click('#inspector [data-look="1"]')
    assert.deepEqual(await p.evaluate(()=>laneClips(2).map(c=>c.color)),['#ffdf65','#ffffff','#ffdf65'])
    await p.click('#undo')
    assert.deepEqual(await p.evaluate(()=>laneClips(2).map(c=>c.color)),Array(3).fill('#ffffff'))
    await subtitles.nth(0).click()
    await subtitles.nth(2).click({modifiers:['Shift']})
    assert.equal(await count(),3)
    await p.click('#libNav button:nth-child(3)')
    await p.click('#lib [data-look="2"]')
    await p.fill('#inspector input[type=number][data-key=size]','55')
    await p.click('#lib [data-clear]')
    assert.equal(await count(),0)
    await p.click('#allCaptions')
    assert.equal(await count(),3)
    assert.deepEqual(await text(),before)
    assert(await p.evaluate(()=>decodeProject(JSON.parse(manifest(project))).draft.clips
      .filter(c=>c.track===2).every(c=>c.bg && c.size===55)))
    await subtitles.nth(1).click()
    await p.focus('textarea')
    await p.keyboard.press(toggle+'+a')
    assert.equal(await count(),1)
    await p.keyboard.press('Escape')
    await p.keyboard.press(toggle+'+a')
    assert.equal(await count(),3)
    await p.click('#backHome')
    await p.click('#newProject')
    await p.uncheck('#alsoFile')
    await p.click('dialog .primary')
    await p.waitForFunction(()=>!!project && !busy)
    let countReady = 1, closed = false
    await p.context().route('http://127.0.0.1:19372/pair.html',route=>
      route.fulfill({path:path.resolve(__dirname,'../pair.html')}))
    await p.context().route('http://127.0.0.1:19372/api/pair',route=>{
      assert.equal(route.request().postDataJSON().origin,'null')
      return route.fulfill({json:{key:'test'}})
    })
    await p.route('http://127.0.0.1:19372/api/live',async route=>{
      assert.equal(route.request().headers()['x-qj-key'],'test')
      const {action,index} = route.request().postDataJSON()
      const headers = {'Access-Control-Allow-Origin':'*','Access-Control-Expose-Headers':'X-QJ-Name, X-QJ-Time'}
      if (action === 'segment') {
        headers['X-QJ-Name'] = 'sample-'+index+'.mp4'
        headers['X-QJ-Time'] = '1000000'
        return route.fulfill({headers,path:path.resolve(__dirname,'../assets/cliff.mp4')})
      }
      if (action === 'stop') closed = true
      return route.fulfill({headers,json:{available:true,count:countReady,closed,elapsed:6,folder:'test'}})
    })
    await p.click('#liveOpen')
    await p.fill('#streamURL','rtmp://example.invalid/live/check')
    assert.equal(await p.inputValue('#liveTarget'),'v1')
    assert.equal(await p.locator('#liveKey').count(),0)
    const cancel = p.waitForEvent('popup')
    await p.click('dialog .primary')
    await (await cancel).click('#deny')
    await p.waitForFunction(()=>document.querySelector('#liveFeedback')?.textContent.includes('取消'))
    assert.equal(await p.evaluate(()=>liveCapture.active),false)
    const confirm = p.waitForEvent('popup')
    await p.click('dialog .primary')
    await (await confirm).click('#allow')
    await p.waitForFunction(()=>project.clips.length===1)
    await p.evaluate(()=>seek(.48))
    await p.keyboard.press('s')
    const selection = await p.evaluate(()=>selected)
    countReady = 2
    await p.waitForFunction(()=>project.assetIds.length===2)
    assert.deepEqual(await p.evaluate(()=>[selected,now,project.clips.length]),[selection,.48,3])
    await p.click('#undo')
    assert.equal(await p.evaluate(()=>project.clips.length),2)
    await p.click('#redo')
    countReady = 3
    await p.click('#liveStop')
    await p.waitForFunction(()=>!liveCapture.active)
    assert.deepEqual(await p.evaluate(()=>[project.assetIds.length,project.clips.length]),[3,4])
    const main = await p.evaluate(()=>laneClips(0))
    assert.equal(main.length,4)
    const start = async target=>{
      closed = false
      countReady = 1
      await p.click('#liveOpen')
      await p.fill('#streamURL','rtmp://example.invalid/live/check')
      await p.selectOption('#liveTarget',target)
      await p.click('dialog .primary')
      await p.waitForFunction(()=>liveCapture.active)
    }
    const stop = async ()=>{
      await p.click('#liveStop')
      await p.waitForFunction(()=>!liveCapture.active)
    }
    const received = n=>p.waitForFunction(n=>project.assetIds.length===n,n)
    const v2 = ()=>p.evaluate(()=>laneClips(1).map(c=>c.start))
    const len = await p.evaluate(()=>media.get(project.assetIds[0]).len)
    await p.evaluate(()=>insert(media.get(project.assetIds[0]),1,2))
    await start('v2')
    await received(4)
    await p.click('#recentTools')
    await p.getByText('截取最近 30 秒',{exact:true}).click()
    assert.deepEqual(await p.evaluate(()=>studio.range()),[2+len,2+2*len])
    await p.click('#undo')
    await p.click('#recentTools')
    await p.getByText('回看 10 秒',{exact:true}).click()
    await p.waitForFunction(()=>playing && now>laneClips(1)[1].start+.05)
    assert(await p.evaluate(()=>liveCapture.active))
    await p.click('#play')
    await p.click('#liveOpen')
    assert.match(await p.textContent('dialog'),/追加到 V2 末尾/)
    await p.click('dialog .secondary')
    assert.deepEqual(await v2(),[2,2+len])
    await p.click('#undo')
    assert.deepEqual(await v2(),[0])
    countReady = 2
    await received(5)
    assert.deepEqual(await v2(),[0,len])
    await p.click('#redo')
    assert.deepEqual(await v2(),[2,2+len,2+len*2])
    await p.evaluate(()=>edit(()=>{project.tracks[1].lock=true}))
    countReady = 3
    await received(6)
    assert.equal((await v2()).length,3)
    await p.evaluate(()=>edit(()=>{project.tracks[1].lock=false}))
    countReady = 4
    await stop()
    assert.deepEqual(await v2(),[2,2+len,2+len*2,2+len*3])
    await start('bin')
    await received(8)
    await stop()
    assert.equal((await v2()).length,4)
    assert.deepEqual(await p.evaluate(()=>laneClips(0)),main)
    assert.deepEqual(errors,[])
    console.log('通过轨道抽帧、字幕批量样式、录制到 V1、V2 或素材库、锁轨、尾段和撤销重做测试')
  } finally { await browser.close() }
}
check().catch(e=>{console.error(e);process.exitCode=1})
