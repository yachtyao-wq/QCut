const assert=require('node:assert/strict')
const {chromium}=require('playwright')
const {execFileSync}=require('node:child_process')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const root=path.resolve(__dirname,'..')

async function run(){
  const dir=mkdtempSync(path.join(tmpdir(),'qcut-tc-'))
  const browser=await chromium.launch({channel:'chrome'})
  try{
    const files=['01:02:03:04','01:02:05:10','00:01:00;02'].map((tc,i)=>{
      const file=path.join(dir,i===1?'second.mov':i+'.mp4')
      execFileSync(process.env.QJ_FFMPEG||'ffmpeg',['-v','error','-f','lavfi','-i',
        'color=s=320x180:r='+(i===2?'30000/1001':'25')+':d=2','-timecode',tc,'-c:v','libx264',file])
      return file
    })
    const p=await browser.newPage({viewport:{width:1440,height:890}})
    p.setDefaultTimeout(8000)
    const errors=[]
    p.on('pageerror',e=>errors.push(e.message))
    await p.goto(pathToFileURL(path.join(root,'央视频轻剪.html')).href)
    assert.equal(await p.innerText('#homeVersion'),'v2.3.0')
    await p.click('#newProject')
    await p.uncheck('#alsoFile')
    await p.click('dialog .primary')
    await p.waitForFunction(()=>!!project&&!busy)
    await p.setInputFiles('#relink',files)
    await p.evaluate(async()=>{
      project.tracks.push({kind:'video'})
      for(const f of $('#relink').files){
        const m=await loadFile(f,false)
        const i=project.assetIds.length
        media.set(m.id,m)
        project.assetIds.push(m.id)
        project.clips.push(clip(m.id,[0,1,5][i],[0,5,7][i],1))
      }
      project.clips[1].offset=.4
      project.clips.push(clip(project.assetIds[1],1,9,1))
      render()
    })
    const open=async()=>{
      await p.click('#trackTools')
      await p.locator('#popup button').filter({hasText:'时码对齐'}).click()
      await p.waitForFunction(()=>$('#tcTracks')&&!$('#tcTracks').innerText.includes('读取中'))
    }
    const input=p.locator('#tcTracks input[type=text]'),toggle=p.locator('#tcTracks input[type=checkbox]')
    const positions=()=>p.evaluate(()=>project.clips.map(c=>c.start))
    await open()
    assert.deepEqual(await input.evaluateAll(nodes=>nodes.map(n=>n.value)),['01:02:03:04','01:02:05:20','00:01:00;02'])
    await input.nth(2).fill('00:01:00;01')
    assert(await p.isDisabled('dialog .primary'))
    await toggle.nth(2).uncheck()
    await p.click('dialog .primary')
    assert.deepEqual(await positions(),[0,2.64,7,6.64])
    await p.click('#undo')
    assert.deepEqual(await positions(),[0,5,7,9])
    await p.evaluate(()=>{project.tracks[5].lock=true})
    await open()
    assert(await toggle.nth(2).isDisabled())
    await input.nth(0).fill('23:59:59:24')
    await input.nth(1).fill('00:00:00:25')
    assert(await p.isDisabled('dialog .primary'))
    await input.nth(1).fill('00:00:00:01')
    await p.click('dialog .primary')
    assert.deepEqual(await positions(),[0,.08,7,4.08])
    await open()
    assert.equal(await input.nth(1).inputValue(),'00:00:00:01')
    await p.click('dialog .secondary')
    await p.evaluate(()=>{project.clips[0].group=project.clips[1].group='pair'})
    await open()
    await input.nth(1).fill('00:00:01:01')
    assert(await p.isDisabled('dialog .primary'))
    assert.match(await p.innerText('#tcStatus'),/组合/)
    assert.deepEqual(errors,[])
    console.log('MP4/MOV 内嵌时码、入点、跳帧、跨午夜、整轨间距、撤销、锁定和组合保护通过')
  }finally{
    await browser.close()
    rmSync(dir,{recursive:true,force:true})
  }
}
run().catch(e=>{console.error(e);process.exitCode=1})
