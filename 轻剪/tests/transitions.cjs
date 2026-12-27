// Exercise the editor and decode a real export. No external media or user projects.
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const path = require('node:path')
const {pathToFileURL} = require('node:url')
async function check() {
  const b = await chromium.launch({channel:'chrome'})
  try {
    const p = await b.newPage({viewport:{width:1320,height:830}})
    const errors = []
    p.on('pageerror',e=>{errors.push(e.message); console.error(e)})
    p.setDefaultTimeout(8000)
    await p.goto(pathToFileURL(path.resolve(__dirname,'../央视频轻剪.html')).href)
    await p.click('#demo')
    await p.waitForFunction(()=>project && !busy)
    const focused = async i=>{
      assert.equal(await p.getAttribute('.trackHead.trackFocused','data-lane'),String(i))
      assert.equal(await p.getAttribute('.lane.trackFocused','data-track'),String(i))
    }
    await p.click('.trackHead[data-lane="1"] span')
    await focused(1)
    await p.click('.lane[data-track="3"]')
    await focused(3)
    await p.locator('.lane[data-track="2"] .clip').first().click()
    await focused(2)
    await p.click('#more')
    await focused(2)
    await p.click('#libNav button:last-child')
    assert.equal(await p.locator('[data-effect]').count(),9)
    await p.locator('.cutMarker').first().click()
    await focused(0)
    await p.click('[data-effect=mix]')
    await p.click('#undo')
    assert.equal(await p.locator('.cutMarker.applied').count(),0)
    await p.click('#redo')
    assert.equal(await p.locator('.cutMarker.applied').count(),1)
    assert.equal(await p.evaluate(()=>duration()),24)
    assert.equal(await p.evaluate(()=>{
      const saved=decodeProject(JSON.parse(manifest(project))).draft
      return saved.clips[1].transition.from===saved.clips[0].id
    }),true)
    await p.click('#cutRemove')
    await p.evaluate(()=>{
      project.clips=[clip('waves',0,0,.8),clip('waves',0,.8,.8)]
      project.clips[1].offset=4
      selected=project.clips[1].id
      now=.8
      render()
    })
    await p.click('[data-effect=left]')
    await p.waitForFunction(()=>transitions.ready(active(now),now))
    await p.click('#cutPreview')
    await p.waitForFunction(()=>!playing && now>1.4)
    await p.evaluate(()=>seek(.4))
    await p.click('#split')
    assert.equal(await p.evaluate(()=>laneClips(0)[2].transition.from===laneClips(0)[1].id),true)
    assert.equal(await p.locator('.cutMarker.applied').count(),1)
    await p.click('#undo')
    await p.evaluate(()=>{
      project.clips[1].start=1
      render()
    })
    assert.equal(await p.locator('.cutMarker').count(),0)
    assert.ok(await p.isDisabled('[data-effect=mix]'))
    await p.evaluate(async()=>{
      for(const [id,color] of [['red','#ff0000'],['blue','#0000ff']]) {
        const img=document.createElement('canvas')
        img.width=320;img.height=180
        const ctx=img.getContext('2d')
        ctx.fillStyle=color;ctx.fillRect(0,0,320,180)
        const file=new File([await new Promise(r=>img.toBlob(r))],id+'.png',{type:'image/png'})
        const m=await loadFile(file,false)
        m.id=id;media.set(id,m)
      }
      project.assetIds.push('red','blue')
      project.clips=[clip('red',1,0,.8),clip('blue',1,.8,.8)]
      selected=project.clips[0].id
      now=.8
      render()
    })
    for(const type of ['black','white','mix','left','right','up','wipe','open','circle']) {
      await p.click('[data-effect='+type+']')
      await focused(1)
      await p.waitForFunction(()=>transitions.ready(active(now),now)&&players.get(previewKey(current()))?.naturalWidth)
      const [l,m,r,bottom] = await p.evaluate(()=>{
        paint()
        return [[.03,.47],[.47,.47],[.97,.47],[.47,.8]].map(([x,y])=>Array.from(canvas.getContext('2d')
          .getImageData(x*canvas.width,canvas.height*y,1,1).data).slice(0,3))
      })
      if(type==='black') assert.deepEqual(m,[0,0,0])
      else if(type==='white') assert.deepEqual(m,[255,255,255])
      else if(type==='mix') assert.ok(Math.abs(m[0]-128)<=1&&Math.abs(m[2]-128)<=1)
      else if(type==='up') assert.ok(m[0]===255 && bottom[2]===255)
      else if(type==='open'||type==='circle') assert.ok(m[2]===255 && l[0]===255 && r[0]===255,type)
      else if(type==='left') assert.ok(l[0]===255&&r[2]===255)
      else assert.ok(l[2]===255&&r[0]===255)
    }
    await p.click('[data-effect=mix]')
    await p.evaluate(()=>{
      const slider=$('#cutSeconds')
      slider.value=.4
      slider.dispatchEvent(new Event('change'))
    })
    assert.equal(await p.evaluate(()=>current().transition.seconds),.4)
    const result = await p.evaluate(async()=>{
      const {blob}=await renderVideo({format:'mp4',codec:'avc',bitrate:1000000,size:[320,180],fps:25},()=>{},()=>{})
      const video=document.createElement('video')
      video.src=URL.createObjectURL(blob)
      await ready(video,'loadeddata')
      const result=[video.duration]
      const surface=document.createElement('canvas')
      surface.width=320;surface.height=180
      const ctx=surface.getContext('2d')
      for (const t of [.32,.72,.8,.88,1.2]) {
        video.currentTime=t+.004
        await ready(video,'seeked')
        ctx.drawImage(video,0,0)
        result.push([...ctx.getImageData(160,90,1,1).data].slice(0,3))
      }
      URL.revokeObjectURL(video.src)
      return result
    })
    console.log('MP4',result)
    assert.ok(Math.abs(result[0]-1.6)<.02)
    assert.ok(result[1][0]>240 && result[5][2]>240)
    assert.ok(Math.abs(result[3][0]-128)<12 && Math.abs(result[3][2]-128)<12)
    assert.ok(result.slice(2).every((v,i)=>v[2]>result[i+1][2]))
    await p.click('.trackHead[data-lane="1"] [data-tr=lock]')
    assert.equal(await p.isDisabled('[data-effect=white]'),true)
    assert.deepEqual(errors,[])
    console.log('通过转场、接缝、锁轨、撤销、重开、轨道焦点和导出帧测试')
  } finally { await b.close() }
}
check().catch(e=>{console.error(e);process.exitCode=1})
