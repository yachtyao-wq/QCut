// Exercise the new timeline, canvas and export controls without user projects.
const assert=require('node:assert/strict')
const {chromium}=require('playwright')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {execFileSync}=require('node:child_process')
const {mkdtempSync,rmSync}=require('node:fs')
const {tmpdir}=require('node:os')
const root=path.resolve(__dirname,'..')
async function test(){
  const dir=mkdtempSync(path.join(tmpdir(),'qcut-edit-'))
  const browser=await chromium.launch({channel:'chrome'})
  try{
    const p=await browser.newPage({viewport:{width:1440,height:895}})
    const errors=[]
    p.on('pageerror',e=>{errors.push(e.message);console.error(e)})
    p.setDefaultTimeout(8000)
    await p.goto(pathToFileURL(path.join(root,'央视频轻剪.html')).href)
    await p.click('#demo')
    await p.waitForFunction(()=>project && !busy && !$('#pictureBox').hidden)
    const cmd=process.platform==='darwin'?'Meta':'Control'
    const choose=async(id,text)=>{
      await p.click('#'+id)
      await p.locator('#popup button').filter({hasText:text}).first().click()
    }
    const move=async(selector,x,y)=>{
      const box=await p.locator(selector).boundingBox()
      const a=box.x+box.width/2,b=box.y+box.height/2
      await p.mouse.move(a,b)
      await p.mouse.down()
      await p.mouse.move(a+x,b+y,{steps:6})
      await p.mouse.up()
      await p.waitForFunction(()=>!timelineDragging)
    }
    await choose('previewQuality','1/4')
    assert.deepEqual(await p.evaluate(()=>[canvas.width,canvas.height]),[480,270])
    await move('#pictureBox',38,-24)
    assert(await p.evaluate(()=>current().x>2 && current().y<0))
    await p.click('#undo')
    await move('#pictureBox i:nth-child(4)',-45,-30)
    assert(await p.evaluate(()=>current().scale<100))
    await move('#pictureBox b',24,12)
    assert(await p.evaluate(()=>current().rotation!==0))
    await p.click('#cropPicture')
    await move('#cropBox i:nth-child(1)',65,35)
    await p.click('dialog .primary')
    assert(await p.evaluate(()=>current().crop[0]>.05 && current().crop[2]<1))
    const download=p.waitForEvent('download')
    await choose('frameTools','PNG')
    const file=await download
    assert.match(file.suggestedFilename(),/png$/)
    const data=require('node:fs').readFileSync(await file.path())
    assert.deepEqual([data.readUInt32BE(16),data.readUInt32BE(20)],[1920,1080])
    await p.click('#freezePicture')
    await p.waitForFunction(()=>!busy && source(current())?.kind==='image')
    assert.deepEqual(await p.evaluate(()=>[current().len,duration(),laneClips(0).length]),[2,26,5])
    await p.click('#undo')
    assert.equal(await p.evaluate(()=>duration()),24)
    console.log('通过缩放、旋转、移动、自由裁剪、原尺寸截图、定格及撤销')
    await p.keyboard.press('i')
    await p.keyboard.press('m')
    await p.evaluate(()=>seek(5.2))
    await p.keyboard.press('o')
    assert.deepEqual(await p.evaluate(()=>studio.range()),[3.2,5.2])
    await choose('markTools','标记列表')
    await p.fill('#markList input','新闻切点')
    await p.keyboard.press('Enter')
    await p.click('#markList button:first-child')
    assert.equal(await p.evaluate(()=>now),3.2)
    await p.evaluate(()=>{project.range={in:3.2,out:3.6};studio.annotations()})
    await choose('rangeTools','循环播放选区')
    await p.waitForFunction(()=>playing && now>3.4)
    await p.waitForFunction(()=>playing && now<3.35)
    await p.click('#play')
    await p.evaluate(()=>{project.range={in:3.2,out:5.2};seek(3.2);studio.annotations()})
    await p.click('#export')
    assert.equal(await p.inputValue('#outputRange'),'range')
    await p.click('dialog .close')
    await p.keyboard.press(cmd+'+c')
    await choose('trackTools','添加视频轨')
    await p.keyboard.press(cmd+'+v')
    assert.deepEqual(await p.evaluate(()=>[current().track,current().start,current().crop[2]<1]),[5,3.2,true])
    await p.keyboard.press(cmd+'+x')
    assert.equal(await p.evaluate(()=>laneClips(5).length),0)
    await p.keyboard.press(cmd+'+v')
    await choose('trackTools','添加音频轨')
    await choose('trackTools','添加音频轨')
    await choose('trackTools','添加字幕轨')
    await p.click('#addText')
    await p.fill('#inspector textarea','字幕 2')
    await p.keyboard.press('Escape')
    assert.deepEqual(await p.evaluate(()=>[current().track,trackName(6),trackName(7)]),[7,'A3','T2'])
    await p.click('[data-all-track="0"]')
    await p.keyboard.press(cmd+'+g')
    assert(await p.evaluate(()=>studio.grouped()))
    const saved=await p.evaluate(()=>{
      const draft=decodeProject(JSON.parse(manifest(project))).draft
      return [draft.tracks.length,draft.marks[0].name,draft.range.in,draft.range.out,
        draft.clips.filter(c=>c.group).length,draft.clips.find(c=>c.track===7).text,draft.preview]
    })
    assert.deepEqual(saved,[8,'新闻切点',3.2,5.2,3,'字幕 2','quarter'])
    await p.keyboard.press('Escape')
    await p.locator('.lane[data-track="0"] .clip').first().click()
    assert.equal(await p.evaluate(()=>clipSelection.count),3)
    await p.keyboard.press(cmd+'+Shift+g')
    assert.equal(await p.evaluate(()=>studio.grouped()),false)
    await choose('recentTools','截取最近 10 秒')
    assert.deepEqual(await p.evaluate(()=>studio.range()),[14,24])
    console.log('通过标记、区间、动态轨道、分组、粘贴和工程回读')
    const video=path.join(dir,'range.mp4')
    execFileSync(process.env.QJ_FFMPEG || 'ffmpeg',['-v','error','-f','lavfi','-i',
      'color=c=red:s=320x180:r=25:d=3,drawbox=color=blue:t=fill:enable=gte(t\\,1)',
      '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v','libx264','-c:a','aac',video])
    await p.setInputFiles('#relink',video)
    const result=await p.evaluate(async()=>{
      const m=await loadFile($('#relink').files[0],false)
      media.set(m.id,m)
      project.assetIds.push(m.id)
      const a=clip(m.id,5,4320,3)
      a.fadeIn=2
      a.take='test'
      project.clips=[a]
      selected=a.id
      now=4321.2
      render()
      studio.recent(30,true)
      const recent=studio.range()
      const noop=()=>{}
      const mix=await mixAudio(noop,4321.2,4322.2)
      const pcm=mix.getChannelData(0)
      const peak=at=>Math.max(...pcm.subarray(at,at+2048))
      const {blob,hasAudio}=await renderVideo({range:[4321.2,4322.2],format:'mp4',codec:'avc',
        fps:25,size:[320,180],bitrate:1000000},noop,noop)
      const input=new ClipReader.Input({source:new ClipReader.BlobSource(blob),formats:[ClipReader.MP4]})
      const frames=(await (await input.getPrimaryVideoTrack()).computePacketStats()).packetCount
      const reader=await audioReader({kind:'video',file:blob},new OfflineAudioContext(2,1,48000))
      const audio=await audioSection(reader,{offset:0,len:1,speed:1},noop)
      const level=Math.max(...audio.getChannelData(0).subarray(4096,8192))
      reader.input.dispose()
      input.dispose()
      const el=document.createElement('video')
      el.src=URL.createObjectURL(blob)
      await ready(el,'loadeddata')
      el.currentTime=.16
      await ready(el,'seeked')
      const image=document.createElement('canvas')
      image.width=320;image.height=180
      const ctx=image.getContext('2d')
      ctx.drawImage(el,0,0)
      const rgb=[...ctx.getImageData(120,90,1,1).data]
      URL.revokeObjectURL(el.src)
      return {recent,frames,hasAudio,level,seconds:el.duration,rgb,start:peak(500),finish:peak(44000),length:pcm.length}
    })
    console.log(result)
    assert.deepEqual(result.recent,[4320,4323])
    assert(result.frames===25 && result.hasAudio && result.level>.02 && Math.abs(result.seconds-1)<.05)
    assert(result.rgb[2]>230 && result.start>.04 && result.finish>result.start*1.3 && result.length===48000)
    const metrics=await p.evaluate(async()=>{
      project.clips=Array.from({length:720},(_,i)=>clip('waves',0,10*i,10))
      now=5362
      selected=null
      fitScale()
      render()
      zoomAt(90,null,true)
      await new Promise(requestAnimationFrame)
      return [duration(),$$('.clip').length,!!$('.clip[data-id="'+project.clips[536].id+'"]')]
    })
    console.log('2 小时时间线',metrics)
    assert(metrics[0]===7200 && metrics[1]<40 && metrics[2])
    assert.deepEqual(errors,[])
  } finally {
    await browser.close()
    rmSync(dir,{recursive:true,force:true})
  }
}
test().catch(err=>{console.error(err);process.exitCode=1})
