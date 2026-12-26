const assert = require('node:assert/strict')
const path = require('node:path')
const {chromium,webkit,devices} = require('playwright')
const root = path.resolve(__dirname,'..')
const url = process.env.QJ_MOBILE_URL || 'http://localhost:19372/'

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
