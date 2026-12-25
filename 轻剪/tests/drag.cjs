const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const {pathToFileURL} = require('node:url')
const path = require('node:path')

async function check(){
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const p = await browser.newPage({viewport:{width:1380,height:860}})
    const errors = []
    p.on('pageerror',e=>errors.push(e.message))
    p.setDefaultTimeout(7000)
    await p.goto(pathToFileURL(path.resolve(__dirname,'../央视频轻剪.html')).href)
    await p.click('#demo')
    await p.waitForFunction(()=>!!project && !busy)
    const cmd = process.platform==='darwin' ? 'Meta' : 'Control'
    const lane = i=>p.locator('.lane[data-track="'+i+'"]')
    const clip = (i,j=0)=>lane(i).locator('.clip').nth(j)
    const times = ()=>p.evaluate(()=>project.clips.map(c=>c.start))
    const count = ()=>p.locator('.clip.selected').count()
    async function move(target,seconds,dest) {
      const b = await target.boundingBox()
      const x = b.x+b.width/2, y=b.y+b.height/2
      const to = dest==null ? b : await lane(dest).boundingBox()
      const delta = Math.round(await p.evaluate(()=>pixels)*seconds)
      await p.mouse.move(x,y)
      await p.mouse.down()
      await p.mouse.move(x+delta,to.y+to.height/2,{steps:8})
      await p.mouse.up()
      await p.waitForFunction(()=>!timelineDragging)
    }
    await p.evaluate(()=>{
      project.clips = [clip('shore',0,2,2),clip('waves',0,7,2),
        {...clip('waves',3,1,2),audioOnly:true},{...clip('waves',3,6,2),audioOnly:true},
        {...clip('waves',3,10,1),audioOnly:true}]
      selected = null
      render()
    })
    await clip(0).click()
    for(const c of [clip(0,1),clip(3),clip(3,1)]) await c.click({modifiers:[cmd]})
    assert.equal(await count(),4)
    await move(clip(0),2.6)
    assert.deepEqual(await times(),[4,9,3,8,10])
    assert.equal(await count(),4)
    await p.click('#undo')
    assert.deepEqual(await times(),[2,7,1,6,10])
    assert.equal(await count(),4)
    await p.click('#redo')
    await move(clip(3,1),-5)
    assert.deepEqual(await times(),[1,6,0,5,10])
    await p.click('[data-all-track="0"]')
    await move(clip(0),1,1)
    assert.equal(await lane(1).locator('.clip').count(),2)
    assert.equal(await count(),2)
    const t = await times()
    assert(Math.abs(t[1]-t[0]-5)<1e-7)
    await p.click('#undo')
    await p.click('#allMedia')
    await move(clip(3),1.5)
    const after = await times()
    assert(after[2]>1.3)
    assert.deepEqual(after.map(v=>Math.round(v-after[2])),[1,6,0,5,10])
    await clip(0).click()
    assert.equal(await count(),1)
    assert.deepEqual(errors,[])
    console.log('通过整组拖动、跨轨同步、碰撞避让、起点限制、换轨和撤销重做测试')
  } finally {await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1})
