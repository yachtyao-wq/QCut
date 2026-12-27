// Continuous recorder cuts near 01:12:00. Use generated H.264/AAC and a private browser profile.
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync,readdirSync,rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {pathToFileURL} = require('node:url')
const path = require('node:path')
const {chromium} = require('playwright')
const root = path.resolve(__dirname,'..')

async function check() {
  const dir = mkdtempSync(path.join(tmpdir(),'qcut-cuts-'))
  let browser
  try {
    const ffmpeg = process.env.QJ_FFMPEG || execFileSync('python3',
      ['-B','-c','import recorder; print(recorder.ffmpeg_path() or "ffmpeg")'],{cwd:root}).toString().trim()
    execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=s=640x360:r=25:d=30',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=30',
      '-c:v','libx264','-preset','veryfast','-g','250','-sc_threshold','0','-c:a','aac',
      '-f','segment','-segment_time','10','-reset_timestamps','1',
      path.join(dir,'20261227-192925-580221-%06d.mp4')])
    browser = await chromium.launch({channel:'chrome'})
    const p = await browser.newPage({viewport:{width:1460,height:860}})
    const errors = []
    p.on('pageerror',e=>errors.push(e.message))
    await p.goto(pathToFileURL(path.join(root,'央视频轻剪.html')).href)
    await p.click('#newProject')
    await p.uncheck('#alsoFile')
    await p.click('dialog .primary')
    await p.waitForFunction(()=>!!project && !busy)
    await p.setInputFiles('#relink',readdirSync(dir).sort().map(f=>path.join(dir,f)))
    await p.evaluate(async()=>{
      for (const file of $('#relink').files) {
        const m = await loadFile(file,false)
        media.set(m.id,m)
        project.assetIds.push(m.id)
      }
      const first = project.assetIds[0]
      project.clips = Array.from({length:432},(_,i)=>clip(first,0,.44+i*10,10))
      for (const id of project.assetIds) project.clips.push(clip(id,0,appendTime(0),media.get(id).len))
      const [a,b,c] = project.clips.slice(-3)
      b.transition = {from:a.id,type:'left',seconds:.6}
      c.transition = {from:b.id,type:'mix',seconds:.6}
      selected = a.id
      now = a.start+8
      tab = 4
      fitScale()
      render()
      zoomAt(70,null,true)
    })
    assert.match(await p.locator('#cutSelect option:checked').textContent(),/01:12:10:11/)
    assert(await p.isEnabled('#cutPreview'))
    await p.evaluate(()=>seek(4339))
    assert.match(await p.locator('#cutSelect option:checked').textContent(),/01:12:20:11/)
    assert.equal(await p.locator('.cutMarker[aria-current]').count(),1)
    for (const delayed of [false,true]) {
      const result = await p.evaluate(async delayed=>{
        const cut = project.clips.at(delayed?-1:-2)
        seek(cut.start-.45)
        if (delayed) zoomAt(zoom.max,null,true)
        transitions.clear()
        const original = mediaElement, composite = transitions.composite
        let late = false, discarded = false, maxError = 0, offscreen = 0, seeks = 0
        // Simulate one slow boundary decoder, without delaying the MSE audio clock.
        mediaElement = m=>{
          const el = original(m)
          if (m.name) el.addEventListener('seeking',()=>seeks++)
          if (delayed && !late && m===media.get(cut.mid)) {
            el.removeAttribute('src')
            setTimeout(()=>el.src=m.url,900)
            late = true
          }
          return el
        }
        const frames = []
        transitions.composite = (ctx,w,h,fx,draw)=>{
          if (ctx.canvas===canvas && playing) {
            if (delayed && !discarded && fx.progress>.25) {
              discarded = true
              throw new DOMException('Simulated discarded frame','InvalidStateError')
            }
            frames.push(fx.progress)
          }
          return composite(ctx,w,h,fx,draw)
        }
        const start = performance.now()
        viewport.scrollLeft = 0
        toggle(cut.start+.55)
        const first = clock.el, left = viewport.scrollLeft
        while (playing && performance.now()-start<6000) {
          await new Promise(requestAnimationFrame)
          const x = $('#head').getBoundingClientRect().left-viewport.getBoundingClientRect().left
          maxError = Math.max(maxError,Math.abs(x-(xAt(now)-viewport.scrollLeft)))
          if (x<0 || x>viewport.clientWidth) offscreen++
        }
        const finished = !playing && Math.abs(now-cut.start-.55)<.001
        pause()
        mediaElement = original
        transitions.composite = composite
        return {finished,late,discarded,frames:frames.length,first:frames[0],last:frames.at(-1),
          maxError,offscreen,scrolled:viewport.scrollLeft>left,seeks,closed:!first.src}
      },delayed)
      console.log(result)
      assert(result.finished && result.first<.3 && result.last>.7)
      assert(result.maxError<2 && !result.offscreen && result.seeks<10)
      if (delayed) assert(result.late && result.discarded && result.scrolled)
    }
    assert.deepEqual(errors,[])
    console.log('通过长时间线接缝定位、慢解码、丢帧恢复和指针跟随测试')
  } finally {
    await browser?.close()
    rmSync(dir,{recursive:true,force:true})
  }
}
check().catch(e=>{console.error(e);process.exitCode=1})
