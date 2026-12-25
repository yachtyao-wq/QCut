// Optional development check. Run from the editor directory with Playwright and desktop Chrome.
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const path = require('node:path')
const { chromium } = require('playwright')

async function check() {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport:{ width:1440, height:900 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(pathToFileURL(path.resolve(__dirname, '..', '央视频轻剪.html')).href)
    await page.click('#demo')
    await page.waitForFunction(() => !!project && !busy)
    await page.click('#settings')
    await page.selectOption('#ratioChoice','4:5')
    await page.selectOption('#projectSize','1440')
    await page.selectOption('#projectFPS','59.94')
    await page.click('dialog .primary')
    const disk = await page.evaluate(() => {
      const data = JSON.parse(manifest(project))
      const saved = decodeProject(data).draft
      const old = data.project
      old.ratio = '16:9'
      delete old.fps
      delete old.size
      delete old.autoMatch
      const legacy = decodeProject(data).draft
      return [saved.ratio,saved.size,saved.fps,legacy.size,legacy.fps,legacy.autoMatch]
    })
    assert.deepEqual(disk,['4:5',[1440,1800],59.94,[1920,1080],25,false])
    const steps = await page.evaluate(() => rates.map(fps => {
      const c = clip('waves',0,0,4)
      project.clips = [c]
      selected = c.id
      now = 0
      setFormat('16:9',fps,[1280,720])
      render()
      stepFrames(1)
      document.querySelector('#split').click()
      const right = active(1/exactFPS(fps))[0]
      const index = Math.floor(3600*frameRate)
      const time = frameTime(index)
      return project.clips.length === 2 && right === current() &&
        frameIndex(shiftFrame(time,1)) === index+1 && frameIndex(shiftFrame(time,-1)) === index-1
    }))
    assert.equal(steps.length,9)
    assert(steps.every(Boolean))
    const outputs = await page.evaluate(async () => {
      project.clips = [clip('waves',0,0,1.001)]
      selected = project.clips[0].id
      setFormat('9:16',29.97,[360,640])
      render()
      const result = []
      for (const [format, codecs] of Object.entries(videoFormats)) {
        for (const [codec] of codecs) {
          const opts = {format,codec,size:project.size,fps:project.fps,bitrate:1000000}
          if (!await canEncode(videoConfig(opts))) continue
          const {blob} = await renderVideo(opts,()=>{},()=>{})
          const file = new File([blob], 'check.'+format, {type:blob.type})
          const m = await loadFile(file,false)
          URL.revokeObjectURL(m.url)
          result.push([m.codec,m.width,m.height,m.fps])
        }
      }
      return result
    })
    assert(outputs.length)
    for (const [,w,h,fps] of outputs) assert.deepEqual([w,h,fps],[360,640,29.97])
    assert.deepEqual(errors,[])
    console.log('通过工程读写、九档帧率及本机编码回读测试', outputs)
  } finally {
    await browser.close()
  }
}
check().catch(e => { console.error(e); process.exitCode=1 })
