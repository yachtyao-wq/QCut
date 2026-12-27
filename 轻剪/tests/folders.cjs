// Exercise real FileSystemHandles in Chrome's private test filesystem.
// Only the OS picker and RTMP transport are replaced.
const assert = require('node:assert/strict')
const {chromium} = require('playwright')
const path = require('node:path')
const root = path.resolve(__dirname,'..')
async function check() {
  const b = await chromium.launch({channel:'chrome'})
  try {
    const p = await b.newPage({viewport:{width:1400,height:850}})
    p.setDefaultTimeout(10000)
    const errors = []
    p.on('pageerror',e=>{errors.push(e.message);console.error(e)})
    p.on('console',e=>{if (e.type()==='warning') console.log(e.text())})
    await p.addInitScript(()=>{
      window.showDirectoryPicker = async opts=>{
        const root = await navigator.storage.getDirectory()
        window.picks = (window.picks||0)+1
        return opts.id==='qcut-open' ? root.getDirectoryHandle('测试工程') : root
      }
      window.showOpenFilePicker = async ()=>{
        const root = await navigator.storage.getDirectory()
        const folder = await root.getDirectoryHandle('测试工程')
        return [await folder.getFileHandle('测试工程.qjian')]
      }
    })
    let stopped = false
    await p.route('http://localhost:19372/**',async r=>{
      const route = new URL(r.request().url()).pathname
      if (route==='/') return r.fulfill({path:path.join(root,'央视频轻剪.html'),contentType:'text/html'})
      if (route!=='/api/live') return r.abort()
      const {action,index} = r.request().postDataJSON()
      if (action==='segment') return r.fulfill({path:path.join(root,'assets/cliff.mp4'),
        headers:{'X-QJ-Name':'20261226-000000-abcdef-00000'+index+'.mp4','X-QJ-Time':'1000000'}})
      if (action==='stop') stopped = true
      return r.fulfill({json:{available:true,elapsed:10,count:stopped?2:1,closed:stopped,folder:'test'}})
    })
    await p.goto('http://localhost:19372/')
    const ready = ()=>p.waitForFunction(()=>!!project && !busy)
    const create = async ()=>{
      await p.click('#newProject')
      await p.fill('dialog input[type="text"]','测试工程')
      await p.click('dialog .primary')
      await ready()
      assert.equal(await p.evaluate(()=>$('#saved').classList.contains('failed')),false)
    }
    await create()
    assert.equal(await p.evaluate(()=>disk.folder.name),'测试工程')
    await p.setInputFiles('#files',['waves.mp4','cliff.jpg','cliff.jpg'].map(n=>path.join(root,'assets',n)))
    await p.waitForFunction(()=>!importing && project.assetIds.length===3)
    await p.click('#assetAll')
    await p.click('#addAssets')
    // One second of silent mono PCM, imported through the real file input.
    const wav = Buffer.alloc(16044)
    wav.write('RIFF')
    wav.writeUInt32LE(16036,4)
    wav.write('WAVEfmt ',8)
    wav.writeUInt32LE(16,16)
    wav.writeUInt16LE(1,20)
    wav.writeUInt16LE(1,22)
    wav.writeUInt32LE(8000,24)
    wav.writeUInt32LE(16000,28)
    wav.writeUInt16LE(2,32)
    wav.writeUInt16LE(16,34)
    wav.write('data',36)
    wav.writeUInt32LE(16000,40)
    await p.setInputFiles('#files',{name:'测试声音.wav',mimeType:'audio/wav',buffer:wav})
    await p.waitForFunction(()=>!importing && project.assetIds.length===4)
    await p.click('#assetAll')
    await p.click('#addAssets')
    await p.click('#liveOpen')
    await p.fill('#streamURL','rtmp://example.invalid/live/check')
    await p.click('dialog .primary')
    await p.waitForFunction(()=>project.assetIds.length===5)
    await p.click('#liveStop')
    await p.waitForFunction(()=>!liveCapture.active)
    assert.equal(await p.evaluate(()=>project.assetIds.length),6)
    const saved = await p.evaluate(async()=>{
      project.clips[0].scale=121
      Object.assign(laneClips(3)[0],{volume:58,fadeIn:.25,fadeOut:.15})
      project.clips.push({...clip(null,2,0,2,'测试字幕'),size:61,color:'#abcdef'})
      project.tracks[1].lock=true
      setFormat('9:16',30,[720,1280])
      render()
      seek(1.2)
      $('#snap').click()
      $('#rippleDelete').click()
      $('#more').click()
      await persist()
      const d = await recordingDirectory(disk.folder)
      const names = []
      for await(const [k,h] of d.entries()) {
        if ((await h.getFile()).size<500) throw Error(k)
        names.push(k)
      }
      const data = JSON.parse(await (await disk.handle.getFile()).text())
      return [names.sort(),data.assets.map(a=>a.local),data.project.zoom]
    })
    assert.equal(saved[0].length,2)
    assert.equal(new Set(saved[1].slice(0,4)).size,4)
    assert.deepEqual(saved[1].slice(4),['recording','recording'])
    assert.equal(saved[2],10)
    await p.click('#export')
    await p.selectOption('#bitrateMode','high')
    await p.click('dialog .secondary')
    await p.click('#backHome')
    await create()
    assert.equal(await p.evaluate(()=>disk.folder.name),'测试工程 (2)')
    assert.equal(await p.evaluate(()=>window.picks),1)
    await p.click('#backHome')
    async function discard(includeRoot) {
      await p.evaluate(async clear=>{
        const tx = db.transaction(['projects','media','settings'],'readwrite')
        for(const k of ['projects','media','settings']) tx.objectStore(k).clear()
        if (!clear) tx.objectStore('settings').put(projectRoot,rootKey)
        await transactionDone(tx)
      },includeRoot)
      await p.reload()
      await p.waitForFunction(()=>!$('#newProject').disabled)
    }
    async function verify() {
      await ready()
      assert.deepEqual(await p.evaluate(()=>[project.assetIds.length,project.clips.length,
        project.ratio,project.size,project.fps,project.clips[0].scale,project.tracks[1].lock,
        project.clips.at(-1).text,project.clips.at(-1).size,project.clips.at(-1).color,
        project.rippleDelete,snapping,+zoom.value,now,disk.folder.name,
        project.assetIds.map(id=>media.get(id).name)]),
        [6,7,'9:16',[720,1280],30,121,true,'测试字幕',61,'#abcdef',true,false,10,1.2,'测试工程',
          ['测试声音.wav','cliff.jpg','cliff.jpg','waves.mp4',...saved[0]]])
      assert.deepEqual(await p.evaluate(()=>laneClips(3).map(c=>[c.volume,c.fadeIn,c.fadeOut])),[[58,.25,.15]])
      await p.click('#export')
      assert.equal(await p.inputValue('#bitrateMode'),'high')
      await p.click('dialog .secondary')
    }
    await discard(false)
    await p.click('#openFile')
    await verify()
    await p.click('#backHome')
    await p.evaluate(async()=>{await request(store('media','readwrite').clear())})
    await p.click('#recent .resume')
    await verify()
    await p.click('#backHome')
    await discard(true)
    await p.click('#openFolder')
    await verify()
    await p.click('#backHome')
    await discard(true)
    await p.click('#openFile')
    await p.click('dialog .primary')
    await verify()
    // Simulate an old, file-only project losing its disk file between segments.
    await p.evaluate(async()=>{
      await persist()
      const folder = disk.folder
      await folder.removeEntry(disk.handle.name)
      delete disk.folder
      for (const id of project.assetIds) {
        const m = media.get(id)
        if (m.local==='recording') delete m.local
      }
      await persist()
    })
    assert.match(await p.textContent('#toast'),/找不到原工程/)
    assert.match(await p.textContent('#saved'),/草稿已存.*另存/)
    await p.evaluate(async()=>{
      toast('正常剪辑')
      await persist()
    })
    assert.equal(await p.textContent('#toast'),'正常剪辑')
    await p.click('#backHome')
    await p.click('#recent .resume')
    await ready()
    assert.equal(await p.textContent('#saveFile span'),'另存工程')
    await p.click('#saveFile')
    await p.waitForFunction(()=>!busy && disk?.folder?.name==='测试工程 (3)' && !$('#saved').classList.contains('failed'))
    const repaired = await p.evaluate(async()=>{
      const saved = JSON.parse(await (await disk.handle.getFile()).text())
      const files = await Promise.all(saved.assets.map(a=>projectAsset(disk.folder,a)))
      return [saved.project.clips.length,files.every(Boolean),saved.assets.slice(-2).map(a=>a.local)]
    })
    assert.deepEqual(repaired,[7,true,['recording','recording']])
    assert.equal(await p.textContent('#saveFile span'),'保存工程')
    assert.deepEqual(errors,[])
    console.log('通过同名工程隔离、素材归档、录制尾段、同名素材、清除缓存后重开、失效路径另存及设置恢复测试')
  } finally { await b.close() }
}
check().catch(e=>{console.error(e);process.exitCode=1})
