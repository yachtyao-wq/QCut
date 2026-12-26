// Ten-second GOPs make removing up to 10.01 s discard all video until 20 s.
// Exercise real MSE ranges, with no external stream or personal project.
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync,readdirSync,rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {pathToFileURL} = require('node:url')
const path = require('node:path')
const {chromium} = require('playwright')
const root = path.resolve(__dirname,'..')

async function check() {
  const dir = mkdtempSync(path.join(tmpdir(),'qcut-continuity-'))
  let browser
  try {
    const ffmpeg = process.env.QJ_FFMPEG || execFileSync('python3',
      ['-B','-c','import recorder; print(recorder.ffmpeg_path() or "ffmpeg")'],{cwd:root}).toString().trim()
    execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=25:d=34',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=34',
      '-c:v','libx264','-preset','veryfast','-g','250','-sc_threshold','0','-c:a','aac',
      '-f','segment','-segment_time','10','-reset_timestamps','1',
      path.join(dir,'20261226-000000-abcdef-%06d.mp4')])
    browser = await chromium.launch({channel:'chrome'})
    const p = await browser.newPage()
    const errors = []
    p.on('pageerror',e=>errors.push(e.message))
    await p.goto(pathToFileURL(path.join(root,'央视频轻剪.html')).href)
    await p.click('#newProject')
    await p.uncheck('#alsoFile')
    await p.click('dialog .primary')
    await p.waitForFunction(()=>!!project && !busy)
    await p.setInputFiles('#relink',readdirSync(dir).sort().map(f=>path.join(dir,f)))
    const result = await p.evaluate(async()=>{
      for (const file of $('#relink').files) {
        const m = await loadFile(file,false)
        media.set(m.id,m)
        project.assetIds.push(m.id)
        project.clips.push(clip(m.id,0,appendTime(0),m.len))
      }
      render()
      seek(0)
      toggle()
      const begin = performance.now(), first = clock.el
      const waits = [], trims = [], gaps = []
      const run = recordings.run(project.clips[0])
      first.addEventListener('waiting',()=>{if (now>1) waits.push(now)})
      let previous = 0, analyzer, silentSince
      const pcm = new Float32Array(512)
      while (playing && now<32 && performance.now()-begin<42000) {
        await new Promise(requestAnimationFrame)
        if (clock?.el!==first) break
        const ranges = first.buffered
        if (now>1 && !run.buffer?.updating && ranges.length && ranges.start(0)>previous) {
          previous = ranges.start(0)
          trims.push({at:now,retained:now-previous})
        }
        const gain = previewState.get(first).gain
        if (gain && !analyzer) {
          analyzer = previewAudio.createAnalyser()
          analyzer.fftSize = pcm.length
          gain.connect(analyzer)
        }
        if (analyzer && now>1) {
          analyzer.getFloatTimeDomainData(pcm)
          if (pcm.every(x=>Math.abs(x)<.000001)) {
            silentSince ??= now
            if (now-silentSince>.04) gaps.push(now)
          } else silentSince = undefined
        }
      }
      const same = first===clock?.el
      pause()
      return {same,time:now,trims,waits,gaps,checkedAudio:!!analyzer}
    })
    console.log(result)
    assert(result.same && result.time>=32 && result.checkedAudio)
    assert(result.trims.length>=2 && result.trims.every(t=>t.retained>7.9))
    assert.deepEqual(result.waits,[])
    assert.deepEqual(result.gaps,[])
    assert.deepEqual(errors,[])
    console.log('通过 10 秒长关键帧间隔录制的连续预览、缓存回收及接缝音频测试')
  } finally {
    await browser?.close()
    rmSync(dir,{recursive:true,force:true})
  }
}
check().catch(e=>{console.error(e);process.exitCode=1})
