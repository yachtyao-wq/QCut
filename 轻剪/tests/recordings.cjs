// Offline regression with B-frames and a continuous 48 kHz test tone.
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync,readdirSync,unlinkSync,rmdirSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {pathToFileURL} = require('node:url')
const path = require('node:path')
const {chromium} = require('playwright')
const root = path.resolve(__dirname,'..')

async function check() {
  const dir = mkdtempSync(path.join(tmpdir(),'qj-segments-'))
  let browser
  try {
    const ffmpeg = process.env.QJ_FFMPEG || execFileSync('python3',
      ['-B','-c','import recorder; print(recorder.ffmpeg_path() or "ffmpeg")'],{cwd:root}).toString().trim()
    execFileSync(ffmpeg,['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=25:d=6',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=6',
      '-c:v','libx264','-preset','veryfast','-g','50','-sc_threshold','0','-c:a','aac',
      '-f','segment','-segment_time','2','-reset_timestamps','1',
      path.join(dir,'20261226-000000-abcdef-%06d.mp4')])
    browser = await chromium.launch({channel:'chrome'})
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror',err=>errors.push(err.message))
    await page.goto(pathToFileURL(path.join(root,'央视频轻剪.html')).href)
    await page.click('#newProject')
    await page.uncheck('#alsoFile')
    await page.click('dialog .primary')
    await page.waitForFunction(()=>!!project && !busy)
    await page.setInputFiles('#relink',readdirSync(dir).sort().map(f=>path.join(dir,f)))
    const playback = await page.evaluate(async()=>{
      const files = []
      for (const f of $('#relink').files) {
        const m = await loadFile(f,false)
        media.set(m.id,m)
        project.assetIds.push(m.id)
        files.push(m)
      }
      const append = m=>{
        const c = clip(m.id,0,appendTime(0),m.len)
        project.clips.push(c)
        recordings.appended(c)
      }
      append(files[0])
      append(files[1])
      matchSource(files[0])
      render()
      seek(1.5)
      toggle()
      const first = clock.el
      const before = performance.now()
      let same = true, added = false
      const drift = []
      let last = now
      while (playing && now<4.4 && performance.now()-before<8000) {
        await new Promise(requestAnimationFrame)
        if (clock?.el!==first) same = false
        if (now>2.15 && !added) {
          added = true
          append(files[2])
        }
        if (Math.floor(last/2)!==Math.floor(now/2)) drift.push(Math.round(performance.now()-before-1000*(now-1.5)))
        last = now
      }
      pause()
      const [a,b,c] = project.clips
      return {same,added,drift,time:now,cleanup:!players.has('recording-'+a.id),
        edits:[recordings.groups([a,{...b,speed:2}]).length,
          recordings.groups([a,{...b,offset:.1}]).length,
          recordings.groups([a,{...c,start:2}]).length,
          recordings.groups([a,{...b,start:2.1}]).length]}
    })
    assert(playback.same && playback.added && playback.cleanup && playback.time>=4.4)
    assert.equal(playback.drift.length,2)
    assert.deepEqual(playback.edits,[2,2,2,2])
    const result = await page.evaluate(async()=>{
      const check = ()=>{}
      const mix = await mixAudio(check)
      const {blob,hasAudio} = await renderVideo({format:'mp4',codec:'avc',bitrate:1000000,
        size:project.size,fps:project.fps},check,check)
      const input = new ClipReader.Input({source:new ClipReader.BlobSource(blob),formats:[ClipReader.MP4]})
      const frames = (await (await input.getPrimaryVideoTrack()).computePacketStats()).packetCount
      input.dispose()
      const reader = await audioReader({kind:'video',file:blob},new OfflineAudioContext(2,1,48000))
      const out = await audioSection(reader,{offset:0,len:duration(),speed:1},check)
      reader.input.dispose()
      const quietest = buffer=>{
        const pcm = buffer.getChannelData(0)
        let min = Infinity
        for (const second of [2,4]) {
          for (let i=second*48000-4800;i<second*48000+4800;i+=240) {
            let energy = 0
            for (let j=i;j<i+240;j++) energy+=pcm[j]**2
            min = Math.min(min,Math.sqrt(energy/240))
          }
        }
        return min
      }
      return {frames,hasAudio,min:[quietest(mix),quietest(out)]}
    })
    assert.equal(result.frames,150)
    assert(result.hasAudio && result.min.every(v=>v>.025))
    assert.deepEqual(errors,[])
    console.log('通过录制分段连续预览、动态追加、剪辑边界和导出音画回读测试',result)
  } finally {
    await browser?.close()
    for (const name of readdirSync(dir)) unlinkSync(path.join(dir,name))
    rmdirSync(dir)
  }
}
check().catch(e=>{console.error(e);process.exitCode=1})
