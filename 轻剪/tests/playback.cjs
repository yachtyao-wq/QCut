// Preview regression. A long GOP makes an unexpected seek at a cut easy to spot.
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const {execFileSync} = require('node:child_process')
const {mkdtempSync,rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const path = require('node:path')
const {pathToFileURL} = require('node:url')
const root = path.resolve(__dirname,'..')

async function test() {
  const dir = mkdtempSync(path.join(tmpdir(),'qcut-playback-'))
  let browser
  try {
    const ffmpeg = process.env.QJ_FFMPEG || execFileSync('python3',
      ['-B','-c','import recorder; print(recorder.ffmpeg_path() or "ffmpeg")'],{cwd:root}).toString().trim()
    const file = path.join(dir,'cuts.mp4')
    execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=size=640x360:rate=30:duration=9',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=9',
      '-c:v','libx264','-preset','veryfast','-sc_threshold','0','-g','180','-c:a','aac',file])
    browser = await chromium.launch({channel:'chrome'})
    const p = await browser.newPage({viewport:{width:1380,height:860}})
    const errors = []
    p.on('pageerror',e=>errors.push(e.message))
    await p.goto(pathToFileURL(path.join(root,'央视频轻剪.html')).href)
    await p.click('#newProject')
    await p.uncheck('#alsoFile')
    await p.click('dialog .primary')
    await p.waitForFunction(()=>!!project&&!busy)
    await p.setInputFiles('#relink',file)
    const result = await p.evaluate(async()=>{
      const m = await loadFile($('#relink').files[0],false)
      media.set(m.id,m)
      project.assetIds.push(m.id)
      project.clips = [0,5.2,2,3,6.9].map((offset,i)=>({...clip(m.id,0,i,1),offset}))
      project.clips[2].volume = 50
      project.clips[3].volume = 0
      project.clips[4].detached = true
      project.clips.push({...clip(m.id,3,4,1),offset:6.9,audioOnly:true,volume:75})
      selected = project.clips[0].id
      setFormat('16:9',30,[1920,1080])
      fitScale()
      render()
      zoomAt(40)
      toggle()
      const start = performance.now(), meters = new Map(), levels = [0,0,0,0,0]
      const ids = [], warm = [], stalls = []
      let last = start, frame = -1, added = false, activeSeeks = 0
      while (now<4.85 && playing && performance.now()-start<10000) {
        await new Promise(requestAnimationFrame)
        if (!clock) break
        const i = Math.floor(now), el = clock.el
        const state = previewState.get(el)
        if (state.gain && !meters.has(el)) {
          const meter = previewAudio.createAnalyser()
          state.gain.connect(meter)
          meters.set(el,meter)
          el.onseeking = ()=>{if (clock?.el===el) activeSeeks++}
        }
        if (now>1.4 && !added) {
          project.clips.push(clip(null,2,6,1,'追加'))
          added = true
        }
        if (now-i>.35 && now-i<.8 && meters.has(el)) {
          const meter = meters.get(el), pcm = new Float32Array(meter.fftSize)
          meter.getFloatTimeDomainData(pcm)
          levels[i] = Math.max(levels[i],...pcm)
          ids[i] = [...meters.keys()].indexOf(el)
          if (i===0 || i===1) {
            const c = project.clips[i+1], next = players.get(previewKey(c))
            if (next && next!==el && next.paused && !next.seeking && next.readyState>=2 &&
                Math.abs(next.currentTime-c.offset)<.01) warm[i] = true
          }
        }
        if (paintedFrame!==frame) {
          const stamp = performance.now()
          if (now>.3 && stamp-last>85) stalls.push(Math.round(stamp-last))
          last = stamp
          frame = paintedFrame
        }
      }
      const t = now, scroll = viewport.scrollLeft
      for (const el of meters.keys()) el.onseeking = null
      pause()
      seek(1.2)
      toggle()
      await new Promise(r=>setTimeout(r,400))
      const resumed = now>1.3 && previewAudio.state==='running'
      pause()
      return {t,levels,warm,ids,activeSeeks,stalls,scroll,resumed}
    })
    console.log(result)
    assert(result.t>=4.85 && result.resumed && result.scroll>0)
    assert.deepEqual(result.warm,[true,true])
    assert.equal(result.activeSeeks,0)
    assert.deepEqual(result.ids,[0,1,0,0,1])
    const [a,b,c,d,e] = result.levels
    assert(a>.05 && b>.05 && c>.025 && c<a*.7 && d===0 && e>.05 && e<a*.92)
    const native = await p.evaluate(async()=>{
      await showHome()
      const original = window.AudioContext
      try {
        window.AudioContext = undefined
        await openProject(blank('原生播放',true))
        toggle()
        await new Promise(r=>setTimeout(r,550))
        const ok = playing && now>3.3 && !previewState.get(clock.el).input
        pause()
        return ok
      } finally { window.AudioContext = original }
    })
    assert(native)
    assert.deepEqual(errors,[])
    console.log('通过切点预解码、连续分割、独立原声、音量、静音、滚动跟随和暂停恢复测试')
  } finally {
    await browser?.close()
    rmSync(dir,{recursive:true,force:true})
  }
}
test().catch(e=>{console.error(e);process.exitCode=1})
