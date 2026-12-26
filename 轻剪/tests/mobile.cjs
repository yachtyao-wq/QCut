const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium,webkit,devices} = require('playwright')
const root = path.resolve(__dirname,'..')
const url = process.env.QJ_MOBILE_URL || 'http://localhost:19372/'

async function checkLayout(p) {
  const panel = name=>p.tap('#phoneNav [data-panel="'+name+'"]')
  const category = value=>p.tap('#phoneNav [data-tab="'+value+'"]')
  const dimensions = async (width,height)=>{
    await p.setViewportSize({width,height})
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    const [preview,timeline,dock] = await Promise.all(['#stage canvas','#timeline','#phoneNav'].map(s=>p.locator(s).boundingBox()))
    assert(Math.abs(preview.width/preview.height-9/16)<.01)
    assert(preview.height>=height*(width>height ? .58 : .35))
    assert(dock.y+dock.height<=height+1 && dock.x+dock.width<=width+1)
    assert(width>height ? preview.x+preview.width<=timeline.x+1 : preview.y+preview.height<timeline.y)
    assert(await p.evaluate(()=>['#headers','#timeline','.toolbar','#phoneNav'].every(s=>$(s).scrollWidth<=$(s).clientWidth+1)))
  }
  await p.evaluate(()=>{setFormat('9:16',30,[1080,1920]);render()})
  await dimensions(346,704)
  await dimensions(320,558)
  await dimensions(844,390)
  await dimensions(346,704)
  await p.tap('#ruler',{position:{x:110,y:11}})
  await p.tap('#split')
  assert.equal(await p.evaluate(()=>project.clips.length),2)
  await p.tap('#undo')
  await p.tap('#more')
  await p.tap('#more')
  if (p.context().browser()?.browserType().name()==='chromium') {
    const client = await p.context().newCDPSession(p)
    const swipe = async (selector,dx,dy)=>{
      const r = await p.locator(selector).boundingBox()
      const x = r.x+r.width/2, y = r.y+r.height/2
      for (const [type,touchPoints] of [['touchStart',[{x,y}]],['touchMove',[{x:x+dx,y:y+dy}]],['touchEnd',[]]])
        await client.send('Input.dispatchTouchEvent',{type,touchPoints})
      await p.waitForFunction(()=>!timelineDragging)
    }
    const left = await p.evaluate(()=>viewport.scrollLeft)
    await swipe('.lane[data-track="3"]',-48,0)
    assert(await p.evaluate(()=>viewport.scrollLeft)>left)
    const height = await p.evaluate(()=>canvas.clientHeight)
    await swipe('#resize',0,32)
    assert(await p.evaluate(()=>canvas.clientHeight)>height+25)
    await client.detach()
  }
  await p.tap('#editMenu')
  await p.getByText('适应时间线',{exact:true}).tap()
  assert.equal(await p.inputValue('#zoom'),'0')
  await p.locator('.trackMenu').filter({hasText:'V1'}).tap()
  await p.getByText('V1 · 静音',{exact:true}).tap()
  assert(await p.evaluate(()=>project.tracks[0].mute))
  await p.tap('.lane[data-track="0"] .clip')
  await panel('inspector')
  assert(await p.isVisible('#inspector [data-key="scale"]'))
  assert(!await p.isVisible('#timeline'))
  await category(3)
  assert(await p.isVisible('.preset'))
  await category(1)
  assert.match(await p.textContent('#lib .import'),/音频/)
  await category(2)
  await p.tap('#lib .import')
  await p.fill('#inspector textarea','手机字幕')
  assert.equal(await p.evaluate(()=>current().text),'手机字幕')
  await panel('timeline')
  assert(await p.isVisible('.lane[data-track="2"] .clip'))
  await category(0)
  await p.tap('.asset .plus')
  assert(await p.isVisible('#timeline'))
  await p.evaluate(()=>Object.defineProperty(document,'fullscreenEnabled',{value:false,configurable:true}))
  await p.tap('#full')
  assert(await p.evaluate(()=>$('#player').clientHeight>=innerHeight-1))
  await p.tap('#full')
  await p.waitForFunction(()=>!saving)
}


async function check(browser,device,mode) {
  // WebKit's ephemeral contexts cannot persist File objects in IndexedDB.
  const options = {...devices[device],deviceScaleFactor:1}
  const context = browser ? await browser.newContext(options) : await webkit.launchPersistentContext('',options)
  const p = context.pages()[0] || await context.newPage()
  const errors = [], downloads = []
  p.setDefaultTimeout(12000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('download',d=>downloads.push(d.suggestedFilename()))
  if (!process.env.QJ_MOBILE_URL) await p.route(url+'**',route=>{
    const filename = new URL(route.request().url()).pathname.slice(1) || 'index.html'
    return route.fulfill({path:path.join(root,filename)})
  })
  await p.addInitScript(mode=>{
    window.pickerCalls = 0
    const cancel = async()=>{
      window.pickerCalls++
      throw new DOMException('cancel','AbortError')
    }
    window.showDirectoryPicker = mode==='directory' ? cancel : undefined
    window.showSaveFilePicker = mode==='save' || mode==='directory' ? cancel : undefined
    if (mode==='blocked') Object.defineProperty(window,'indexedDB',{value:undefined})
  },mode)
  const ready = ()=>p.waitForFunction(()=>!!project && !busy && !dialog.open && home.hidden)
  try {
    await p.goto(url)
    await p.tap('#newProject')
    assert.equal(await p.locator('#alsoFile').count(),0)
    await p.fill('dialog input[type=text]','手机剪辑测试工程')
    if (mode==='blocked') assert.match(await p.textContent('.draftNotice'),/无法自动保存/)
    if (mode==='save') await p.keyboard.press('Enter')
    else await p.tap('dialog .primary')
    await ready()
    assert.equal(await p.textContent('#name'),'手机剪辑测试工程')
    assert.equal(await p.evaluate(()=>window.pickerCalls),0)
    assert.equal(await p.evaluate(()=>document.body.scrollWidth <= document.documentElement.clientWidth),true)
    assert.deepEqual(downloads,[])
    if (mode==='blocked') {
      assert.match(await p.textContent('#toast'),/未保存/)
    } else {
      await p.setInputFiles('#files',path.join(root,'assets/cliff.jpg'))
      await p.tap('.asset .plus')
      await p.waitForFunction(()=>project.clips.length===1 && !saving && !$('#saved').classList.contains('failed') && $('#saved').textContent.includes('已自动保存'))
      await p.reload()
      await p.tap('#recent .resume')
      await ready()
      assert.deepEqual(await p.evaluate(()=>[project.name,project.clips.length,source(project.clips[0]).name]),
        ['手机剪辑测试工程',1,'cliff.jpg'])
      assert.equal(await p.evaluate(()=>window.pickerCalls),0)
      assert.deepEqual(downloads,[])
    }
    if (mode==='directory') await checkLayout(p)
    await p.tap('#project')
    const download = p.waitForEvent('download')
    await p.locator('#popup button').filter({hasText:'下载工程副本'}).tap()
    assert.equal((await download).suggestedFilename(),'手机剪辑测试工程.qjian')
    assert.equal(downloads.length,1)
    assert.deepEqual(errors,[])
    console.log('通过',device,mode)
  } finally {await context.close()}
}
async function run() {
  const safari = process.env.QJ_WEBKIT==='1'
  const browser = safari ? null : await chromium.launch({channel:'chrome'})
  try {
    for (const [device,mode] of [['iPhone 13','none'],['Pixel 7','directory'],
      ['iPhone SE','save'],['iPhone 13','blocked']]) await check(browser,device,mode)
  } finally {await browser?.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
