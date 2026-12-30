// Check actual decoding, trim, 2x playback, pauses, retry and SRT placement.
// Only the local service is simulated. The input has four known audio bursts.
const {chromium}=require('playwright')
const assert=require('node:assert/strict')
const {execFileSync}=require('node:child_process')
const fs=require('node:fs'),path=require('node:path')
const {pathToFileURL}=require('node:url')
async function test(){
  const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'qcut-time-'))
  const browser=await chromium.launch({channel:'chrome'})
  try{
    const file=path.join(tmp,'voice.mp4')
    execFileSync(process.env.QJ_FFMPEG||'ffmpeg',['-v','error','-f','lavfi','-i','color=blue:s=128x72:d=70:r=25',
      '-f','lavfi','-i','sine=frequency=440:duration=70:sample_rate=48000','-af',
      "volume=0:enable='not(between(t,7,9)+between(t,15,17)+between(t,57,59)+between(t,62,64))'",
      '-c:v','libx264','-preset','ultrafast','-c:a','aac',file])
    const p=await browser.newPage()
    p.setDefaultTimeout(12000)
    const base='http://127.0.0.1:19372'
    let attempt=0,count=0
    const headers={'Access-Control-Allow-Origin':'*'}
    await p.context().route(base+'/**',async route=>{
      const req=route.request(),target=new URL(req.url()).pathname
      if(target==='/pair.html')return route.fulfill({body:''})
      if(target==='/api/offline-status')return route.fulfill({headers,json:{offline:true}})
      if(target==='/speech.html')return route.fulfill({path:path.resolve(__dirname,'../speech.html')})
      if(target==='/api/profile')return route.fulfill({json:{token:'test',offline:true,model:'test',host:'local'}})
      if(target==='/api/speech'){
        const wav=req.postDataBuffer()
        let first=44,last=wav.length-2
        while(first<last&&Math.abs(wav.readInt16LE(first))<150)first+=2
        while(last>first&&Math.abs(wav.readInt16LE(last))<150)last-=2
        const start=(first-44)/32000,end=(last-42)/32000
        assert(Math.abs(end-start-1)<.04)
        if(++attempt===2)return route.fulfill({headers,status:400,json:{error:'模拟中断'}})
        return route.fulfill({headers,json:{segments:[{start,end,text:'句'+(++count)}]}})
      }
      return route.abort()
    })
    await p.goto(pathToFileURL(path.resolve(__dirname,'../央视频轻剪.html')).href)
    await p.click('#newProject');await p.uncheck('#alsoFile')
    await p.click('dialog .actions .primary')
    await p.waitForFunction(()=>!!project&&!busy)
    await p.setInputFiles('#files',file)
    await p.hover('.asset');await p.click('.asset .plus')
    await p.waitForFunction(()=>project.clips.length===1)
    await p.evaluate(()=>{
      Object.assign(project.clips[0],{start:10,offset:3,speed:2,len:33.5})
      project.range={in:11,out:43}
      render();transcription.open()
    })
    const auth=p.waitForEvent('popup')
    await p.click('#asrOffline');await (await auth).click('button:enabled')
    await p.click('#asrRun:enabled')
    await p.waitForFunction(()=>document.querySelector('#asrPhase').textContent==='识别中断')
    const value=await p.locator('#asrProgress progress').evaluate(el=>el.value)
    assert(value>0&&value<100)
    assert(await p.isHidden('#asrSetup'))
    assert(await p.isHidden('#asrReview'))
    assert(await p.isVisible('#asrPartial'))
    assert.match(await p.innerText('#asrRun'),/继续识别/)
    await p.click('#asrPartial')
    assert(await p.isVisible('#asrReview'))
    assert.match(await p.inputValue('#asrText'),/句1/)
    await p.fill('#asrText',(await p.inputValue('#asrText')).replace('句1','校对后'))
    await p.click('#asrRun:enabled')
    await p.waitForFunction(()=>document.querySelector('#asrPercent').textContent==='100%')
    assert.match(await p.inputValue('#asrText'),/校对后/)
    await p.click('#asrApply')
    const rows=await p.evaluate(()=>project.clips.filter(c=>!c.mid).map(c=>[c.start,c.len]))
    assert.equal(rows.length,4)
    assert.equal(attempt,5)
    for(const [i,[start,len]] of rows.entries()){
      assert(Math.abs(start-[12,16,37,39.5][i])<.04,JSON.stringify(rows))
      assert(Math.abs(len-1)<.04)
    }
    console.log('通过入出点、裁切、变速、静音、跨段续识、进度与字幕轨定位检查',rows)
    // Old service returns a generic error on a split UTF-8 token. The two
    // smaller requests must preserve the full interval and timeline offset.
    const lengths=[]
    await p.route(base+'/api/speech',route=>{
      const len=(route.request().postDataBuffer().length-44)/32000
      lengths.push(len)
      if(lengths.length===1)return route.fulfill({headers,status:400,json:{error:'本地识别失败，请检查模型安装和可用内存'}})
      return route.fulfill({headers,json:{segments:[{start:0,end:len,text:'重试'}]}})
    })
    await p.evaluate(()=>{
      Object.assign(project.clips.find(c=>c.mid),{start:48,offset:7,speed:.25,len:8})
      project.range={in:48,out:56}
      render();transcription.open()
    })
    await p.click('#asrRun')
    await p.waitForSelector('#asrReview:not([hidden])')
    assert.deepEqual(lengths,[8,4,4])
    assert.deepEqual(await p.evaluate(()=>subtitles.parse($('#asrText').value).rows.map(c=>[c.start,c.len])),[[48,4],[52,4]])
    console.log('通过旧服务自动重试与时间码检查')
  }finally{await browser.close();fs.rmSync(tmp,{recursive:true,force:true})}
}
test().catch(e=>{console.error(e);process.exitCode=1})
