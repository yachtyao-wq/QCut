const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const {pathToFileURL} = require('node:url')
const path = require('node:path')

async function check() {
  const browser = await chromium.launch({channel:'chrome'})
  try {
    const p = await browser.newPage({viewport:{width:1440,height:900}})
    const errors = []
    p.on('pageerror',e=>errors.push(e.message))
    p.setDefaultTimeout(7000)
    await p.goto(pathToFileURL(path.resolve(__dirname,'../央视频轻剪.html')).href)
    await p.click('#demo')
    await p.waitForFunction(()=>!!project && !busy && !$('#captionHandle').hidden)
    const coords = ()=>p.evaluate(()=>laneClips(2).map(c=>[c.x,c.y]))
    const field = key=>p.locator('#inspector input[data-key="'+key+'"]')
    const handle = p.locator('#captionHandle')
    const source = p.locator('#stage canvas')
    async function move(dx,dy,escape=false) {
      const rect = await source.boundingBox()
      const b = await handle.boundingBox()
      const x = b.x+b.width/2, y = b.y+b.height/2
      await p.mouse.move(x,y)
      await p.mouse.down()
      await p.mouse.move(x+dx*rect.width/100,y+dy*rect.height/100,{steps:6})
      await p.evaluate(()=>new Promise(requestAnimationFrame))
      const inputs = [Number(await field('x').inputValue()),Number(await field('y').inputValue())]
      if (escape) await p.keyboard.press('Escape')
      await p.mouse.up()
      await p.waitForFunction(()=>!captionDrag.active)
      assert.equal(await p.evaluate(()=>playing),false)
      return inputs
    }
    const initial = await coords()
    const [canvas,box] = await Promise.all([source.boundingBox(),handle.boundingBox()])
    assert(Math.abs(box.x+box.width/2-canvas.x-canvas.width*.5)<1)
    assert(Math.abs(box.y+box.height/2-canvas.y-canvas.height*.84)<1)
    const inputs = await move(-15,-24)
    assert.deepEqual(inputs,[-15,10])
    assert.deepEqual((await coords())[0],inputs)
    assert.equal(await p.evaluate(()=>historyBack.length),1)
    assert.equal(await p.locator('.lane[data-track="2"] .selected').count(),1)
    await p.click('#undo')
    assert.deepEqual(await coords(),initial)
    await p.click('#redo')
    await move(10,-4,true)
    assert.deepEqual((await coords())[0],inputs)
    await p.click('#allCaptions')
    await move(5,-8)
    assert.deepEqual(await coords(),[[-10,2],[5,26],[5,26]])
    assert.equal(await p.evaluate(()=>clipSelection.count),3)
    await p.click('#undo')
    assert.deepEqual((await coords())[0],inputs)
    await p.evaluate(()=>{
      const c = laneClips(2)[0]
      c.text='第一行\n第二行'
      c.bg=true
      selected=c.id
      clipSelection.single(c)
      setFormat('9:16',30,[720,1280])
      render()
    })
    await p.setViewportSize({width:1200,height:780})
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    await move(21,-20)
    assert.deepEqual((await coords())[0],[6,-10])
    await move(-90,105)
    const bounds = await handle.boundingBox(), frame = await source.boundingBox()
    assert(bounds.x>=frame.x-1 && bounds.y+bounds.height<=frame.y+frame.height+1)
    const restored = await p.evaluate(()=>{
      const c = decodeProject(JSON.parse(manifest(project))).draft.clips.find(c=>c.track===2)
      return [c.x,c.y]
    })
    assert.deepEqual(restored,(await coords())[0])
    await p.evaluate(()=>{project.tracks[2].lock=true;render()})
    assert.equal(await handle.isVisible(),false)
    await p.evaluate(()=>{project.tracks[2].lock=false;project.tracks[2].hidden=true;render()})
    assert.equal(await handle.isVisible(),false)
    await p.evaluate(()=>{project.tracks[2].hidden=false;render()})
    await source.click({position:{x:8,y:8}})
    await p.waitForFunction(()=>playing)
    await handle.click()
    await p.waitForFunction(()=>!playing&&!captionDrag.active)
    assert.deepEqual((await coords())[0],restored)
    // A white caption on black isolates the actual encoded text bounds.
    await p.evaluate(()=>{
      const c = clip(null,2,0,.4,'测试字幕')
      c.y = 0
      c.shadow = false
      project.clips = [c]
      now = 0
      selected = c.id
      setFormat('16:9',25,[640,360])
      render()
    })
    await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))))
    assert.deepEqual(await move(19,-16),[19,-16])
    const decoded = await p.evaluate(async()=>{
      const {blob} = await renderVideo({format:'mp4',codec:'avc',bitrate:1000000,size:project.size,
        fps:25},()=>{},()=>{})
      const video = document.createElement('video')
      video.src = URL.createObjectURL(blob)
      await ready(video,'loadeddata')
      video.currentTime = .16
      await ready(video,'seeked')
      const surface = document.createElement('canvas')
      surface.width = video.videoWidth
      surface.height = video.videoHeight
      const ctx = surface.getContext('2d')
      ctx.drawImage(video,0,0)
      URL.revokeObjectURL(video.src)
      const pixels = ctx.getImageData(0,0,640,360).data
      let l=640, r=0, t=360, b=0, tinted=0
      for (let i=0; i<pixels.length; i+=4) {
        if (pixels[i+1]-pixels[i]>70) tinted++
        if (pixels[i]<150) continue
        const x = i/4%640, y = Math.floor(i/4/640)
        l=Math.min(x,l); r=Math.max(x,r); t=Math.min(y,t); b=Math.max(y,b)
      }
      return [(l+r)/1280,(t+b)/720,tinted]
    })
    assert(Math.abs(decoded[0]-.69)<.02 && Math.abs(decoded[1]-.34)<.02)
    assert.equal(decoded[2],0)
    assert.deepEqual(errors,[])
    console.log('通过预览拖动字幕、位置同步、撤销重做、取消、批量移动、竖屏、多行、工程回读和导出位置测试')
  } finally {await browser.close()}
}
check().catch(e=>{console.error(e);process.exitCode=1})
