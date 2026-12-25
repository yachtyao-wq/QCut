// Exercise the chooser without granting access to the developer's font list.
const assert = require('node:assert/strict')
const {pathToFileURL} = require('node:url')
const path = require('node:path')
const {chromium} = require('playwright')

async function check() {
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const p = await browser.newPage()
    p.setDefaultTimeout(8000)
    const errors = []
    p.on('pageerror',err=>errors.push(err.message))
    await p.addInitScript(()=>{
      window.reads = 0
      window.queryLocalFonts = async ()=> {
        if (++window.reads === 1) throw new Error('denied')
        return [{family:'Kaiti SC',fullName:'楷体 简'}, {family:'Kaiti SC',fullName:'楷体 粗'},
                {family:'Times New Roman'}, {family:'Bad"font'}]
      }
    })
    await p.goto(pathToFileURL(path.resolve(__dirname,'..','央视频轻剪.html')).href)
    await p.click('#demo')
    await p.waitForFunction(()=>!!project && !busy)
    const all = () => p.evaluate(()=>laneClips(2).map(c=>c.font))
    await p.click('.lane[data-track="2"] .clip')
    await p.click('#captionFont')
    assert.equal(await p.evaluate(()=>window.reads),0)
    await p.click('#readFonts')
    assert.match(await p.textContent('#fontStatus'),/无法读取/)
    await p.fill('#fontSearch','Arial')
    await p.click('#fontList button')
    await p.click('dialog .primary')
    assert.deepEqual(await all(),['Arial','sans-serif','sans-serif'])
    await p.click('#allCaptions')
    assert.equal(await p.textContent('#captionFont span'),'多种字体')
    await p.click('#captionFont')
    assert(await p.isDisabled('dialog .primary'))
    await p.click('#readFonts')
    assert.equal(await p.locator('#fontList button').count(),3)
    await p.fill('#fontSearch','楷体')
    await p.click('#fontList button')
    assert.match(await p.getAttribute('#fontSample','style'),/Kaiti SC/)
    await p.click('dialog .primary')
    assert.deepEqual(await all(),Array(3).fill('Kaiti SC'))
    await p.click('#undo')
    assert.deepEqual(await all(),['Arial','sans-serif','sans-serif'])
    await p.click('#redo')
    await p.click('#inspector [data-look="1"]')
    await p.click('#captionFont')
    await p.click('#fontList button[value="sans-serif"]')
    await p.click('dialog .actions .secondary')
    assert.deepEqual(await all(),Array(3).fill('Kaiti SC'))
    assert.deepEqual(await p.evaluate(()=>{
      const data = JSON.parse(manifest(project))
      const read = ()=>decodeProject(data).draft.clips.filter(c=>c.track===2).map(c=>c.font)
      const saved = read()
      const texts = data.project.clips.filter(c=>c.track===2)
      delete texts[0].font
      texts[1].font = '"bad"'
      return [saved,read()]
    }),[Array(3).fill('Kaiti SC'),['sans-serif','sans-serif','Kaiti SC']])
    await p.evaluate(()=>{window.queryLocalFonts = undefined})
    await p.click('#captionFont')
    assert(await p.isDisabled('#readFonts'))
    await p.click('#fontList button[value="sans-serif"]')
    await p.click('dialog .primary')
    assert.deepEqual(await all(),Array(3).fill('sans-serif'))
    assert.deepEqual(errors,[])
    console.log('通过本机字体授权、搜索、预览、单选、多选、撤销及工程读写测试')
  } finally { await browser.close() }
}
check().catch(e=>{console.error(e);process.exitCode=1})
