'use strict'
// Keep the original database name/version so existing drafts stay visible.
const home = $('#home')
// A phone can expose desktop pickers even when its file provider cannot write folders.
const mobileProjects = navigator.userAgentData?.mobile ||
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1 && (navigator.platform === 'MacIntel' ||
    matchMedia('(max-width: 760px), (max-height: 540px)').matches))
let recent = [], disk = null, writes = Promise.resolve(), revision = 0, busy = false
const fileOptions = { types: [{ description: '央视频轻剪工程', accept: { 'application/json': ['.qjian'] } }] }
const diskKey = id => 'file:' + id
const displayTime = t => new Date(t).toLocaleString('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})
function save() {
  if (!project) return
  revision++
  clearTimeout(saving)
  $('#saved').textContent = '正在保存'
  saving = setTimeout(persist, 180)
}
function transactionDone(t) {
  return new Promise((resolve, reject) => {
    t.oncomplete = resolve
    t.onabort = () => reject(t.error || Error('保存失败'))
  })
}
function describeAssets(p) {
  return p.assetIds.map(id => {
    const m = media.get(id)
    if (!m) throw Error('素材丢失，请检查素材库')
    return m.sample ? { id, sample: true } :
      { id, name: m.name, size: m.file.size, modified: m.file.lastModified, kind: m.kind, local:m.local }
  })
}
function manifest(p) {
  return JSON.stringify({ format: 'qingjian', version: 1, project: p, assets:describeAssets(p) })
}
// A granted handle can still point at a moved or deleted file. Never recreate
// the old path silently, or overwrite a file that later appears there.
const missingLinks = new WeakSet()
const missingNotice = new WeakSet()
function fileFailure(link, error) {
  if (error?.name === 'NotFoundError') missingLinks.add(link)
  if (missingLinks.has(link)) return Error('找不到原工程文件或目录。'+
    (liveCapture.active ? '录制结束后请点「另存工程」。' : '请点「另存工程」选择新位置。'))
  if (error?.name === 'NotAllowedError') return Error('工程文件未授权，请点击「保存工程」重新授权')
  return error
}
async function writeDisk(link, data, id) {
  if (await link.handle.queryPermission({ mode: 'readwrite' }) !== 'granted')
    throw Error('请点击「保存工程」重新授权')
  const old = await link.handle.getFile()
  if (old.lastModified !== link.modified || old.size !== link.size)
    throw Error('工程文件已在外部更改，请另存为新文件')
  const out = await link.handle.createWritable()
  try {
    await out.write(data)
    await out.close()
  } catch (err) {
    await out.abort().catch(() => {})
    throw err
  }
  const f = await link.handle.getFile()
  link.modified = f.lastModified
  link.size = f.size
  if (db) await request(store('settings','readwrite').put(link, diskKey(id)))
}
function persist(writeFile = true) {
  clearTimeout(saving)
  saving = null
  if (!project) return writes
  const p = project, link = disk, seq = ++revision
  p.pos = now
  p.zoom = +zoom.value
  p.snapping = snapping
  p.updated = Date.now()
  $('#saved').textContent = '正在保存'
  let local = Promise.resolve(false)
  if (db) {
    const tx = db.transaction(['projects','settings'], 'readwrite')
    tx.objectStore('projects').put({...p,mediaIndex:describeAssets(p)})
    tx.objectStore('settings').put(p.id, 'last')
    local = transactionDone(tx).then(() => true, () => false)
  }
  let payload, failure
  if (link && writeFile && !missingLinks.has(link)) {
    try { payload = manifest(p) } catch (e) { failure = e }
  }
  writes = writes.then(async () => {
    const ok = await local
    if (missingLinks.has(link)) {
      failure = fileFailure(link)
    } else if (payload) {
      try { await writeDisk(link, payload, p.id) } catch (e) { failure = fileFailure(link,e) }
    }
    if (seq === revision && project === p) {
      const status = $('#saved')
      const missing = missingLinks.has(link)
      const button = $('#saveFile')
      button.querySelector('span').textContent = missing ? '另存工程' : '保存工程'
      button.title = missing ? '原文件不可用，另存工程 (⌘/Ctrl S)' : '保存工程文件 (⌘/Ctrl S)'
      status.textContent = missing ? (ok ? '草稿已存 · 请另存工程' : '未保存 · 请另存工程') :
        failure ? (ok ? '草稿已存 · 文件未同步' : '保存失败') :
        !ok ? (payload ? '工程已写入 · 无本地草稿' : '本机草稿未保存') :
        link ? '已自动保存 · 工程文件' : '已自动保存 · 本机'
      status.title = failure?.message || projectLocation(link) || '历史项目保存在当前浏览器'
      if (mobileProjects && !ok && !payload && !status.classList.contains('failed'))
        toast('本机草稿未保存，请从项目菜单下载工程副本并保留原始素材')
      status.classList.toggle('failed', !!failure || !ok)
      if (failure && (!missing || !missingNotice.has(link))) {
        if (missing) missingNotice.add(link)
        toast(failure.message)
      }
    }
    return ok || (!!payload && !failure)
  })
  return writes
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && saving) persist()
})
window.addEventListener('pagehide', () => {
  if (project) persist(!!saving)
})
window.addEventListener('beforeunload', e => {
  if (project && (saving || $('#saved').textContent === '正在保存' || $('#saved').classList.contains('failed'))) {
    if (saving) persist()
    e.preventDefault()
    e.returnValue = true
  }
})
function releaseProject() {
  studio.clear()
  sound.clear()
  transitions.clear()
  waveforms.clear()
  framePreviews.clear()
  clipSelection.single(null)
  assetSelection.clear()
  pause()
  $('#toast').hidden = true
  for (const el of players.values()) {
    disconnectPreview(el)
    el.onloadedmetadata = el.onloadeddata = el.onseeked = el.onload = el.onerror = null
    el.removeAttribute('src')
    el.load?.()
  }
  for (const m of media.values()) if (m.file) URL.revokeObjectURL(m.url)
  players.clear()
  previewAudio?.close().catch(()=>{})
  previewAudio = null
  media.clear()
  project = disk = selected = null
  historyBack.length = historyNext.length = 0
  now = 0
}
function readCaptionPosition(position, clips) {
  const valid = n => Number.isFinite(n) && Math.abs(n) <= 150
  // Older projects have no edit order. Use an adjusted position only if unambiguous.
  if (position === undefined) {
    for (const c of clips) {
      if (c.mid !== null || (c.x === defaultCaptionPosition.x && c.y === defaultCaptionPosition.y)) continue
      if (position && (position.x !== c.x || position.y !== c.y)) return { ...defaultCaptionPosition }
      position = c
    }
  }
  return valid(position?.x) && valid(position?.y)
    ? { x: position.x, y: position.y } : { ...defaultCaptionPosition }
}
async function openProject(p, link = null, supplied = new Map()) {
  const items = []
  const index = new Map(p.mediaIndex?.map(a=>[a.id,a]))
  for (const id of p.assetIds) {
    if (p.demo && sample.some(s => s[0] === id)) continue
    const m = supplied.get(id) || await cachedAsset(id,index.get(id),link?.folder)
    if (!m) throw Object.assign(Error('本机素材缺失，请从启动页打开工程文件夹以恢复素材。'),{name:'MissingAssetError'})
    items.push(m)
  }
  delete p.mediaIndex
  releaseProject()
  if (p.demo) initSample()
  for (const m of items) media.set(m.id, { ...m, url: URL.createObjectURL(m.file) })
  while (p.tracks.length < 5) p.tracks.push({})
  for (const c of p.clips) {
    fitFades(c)
    if (c.mid === null) c.font = captionFonts.normalize(c.font)
  }
  normalizeFormat(p)
  p.captionPosition = readCaptionPosition(p.captionPosition, p.clips)
  project = p
  disk = link
  selected = p.clips[0]?.id
  now = clamp(p.pos, 0, duration())
  tab = propTab = 0
  phoneEditor.reset()
  snapping = p.snapping!==false
  $('#snap').classList.toggle('active',snapping)
  $('#zoom').value = 0
  home.hidden = true
  document.body.classList.remove('atHome')
  viewport.scrollLeft = 0
  fitScale()
  render()
  if (p.zoom) { zoom.value = p.zoom; timeline() }
  follow()
  const granted = link && await link.handle.queryPermission({mode:'readwrite'}).catch(()=>'denied') === 'granted'
  if (granted) {
    try { await link.handle.getFile() }
    catch (error) { if (error.name==='NotFoundError') missingLinks.add(link) }
  }
  await persist(false)
  if (link && !granted) {
    $('#saved').textContent = '仅本机 · 点击保存工程授权'
    toast('点击「保存工程」授权后可同步到原文件')
  }
}
async function navigate(fn, savingCopy = false) {
  if (liveCapture.active) return toast('正在录制，请先停止并等待末段导入后切换项目。')
  if (busy || importing || exporting) return toast('请等待当前操作完成')
  busy = true
  pop.hidden = true
  document.body.classList.add('switching')
  try {
    if (project) {
      pause()
      if (!await persist(!!saving || $('#saved').classList.contains('failed')) && !savingCopy)
        throw Error('未能保存，请先将工程另存到本机')
    }
    await fn()
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.name==='NotFoundError' ? '找不到文件或目录，请重新选择工程位置或检查原始素材。' :
      e.message || '打开失败，请检查文件和本机空间')
  } finally {
    busy = false
    document.body.classList.remove('switching')
  }
}
async function showHome() {
  recent = db ? await request(store('projects').getAll()) : []
  recent.sort((a,b) => b.updated - a.updated)
  releaseProject()
  home.hidden = false
  document.body.classList.add('atHome')
  document.title = '央视频轻剪 · 项目首页'
  $('#search').value = ''
  $('#localState').textContent = db ? '本机存储已连接' : '本机存储不可用'
  for (const b of $$('#home button')) b.disabled = false
  drawHistory()
}
function drawHistory() {
  const list = $('#recent'), q = $('#search').value.trim().toLowerCase()
  const items = recent.filter(p => p.name.toLowerCase().includes(q))
  $('#count').textContent = items.length
  list.replaceChildren()
  if (!items.length) {
    list.innerHTML = '<div class="noHistory">' + icon('clapperboard') +
      (q ? '<b>没有匹配的项目</b>试试其他名称' : '<b>还没有历史项目</b>新建项目后，草稿会自动出现在这里') + '</div>'
    return
  }
  for (const p of items) {
    const row = document.createElement('div')
    row.className = 'historyRow'
    const len = Math.max(0,...p.clips.map(end))
    row.innerHTML = '<button class="resume"><span class="cover">' + icon('film') +
      '</span><span class="summary"><strong>' + esc(p.name) + '</strong><small>' + timecode(len) +
      '　·　' + p.ratio + '　·　' + p.assetIds.length + ' 个素材</small></span><time>' + displayTime(p.updated) +
      '</time>' + icon('chevron-right') + '</button><button class="danger" title="删除本机草稿">' + icon('trash-2') + '</button>'
    list.append(row)
    const id = p.clips.find(c => trackKind(c.track,p)==='video' && !c.audioOnly)?.mid || p.assetIds[0]
    const cover = row.querySelector('.cover')
    if (p.demo && sample.some(s=>s[0]===id)) cover.style.backgroundImage = 'url("' + assetURL(id+'.jpg') + '")'
    else if (id) request(store('media').get(id)).then(m => {
      if (m?.thumb) cover.style.backgroundImage = 'url("' + m.thumb + '")'
    }).catch(() => {})
    row.firstChild.onclick = () => navigate(async () => {
      const draft = await request(store('projects').get(p.id))
      if (!draft) { await showHome(); return }
      await openProject(draft, await request(store('settings').get(diskKey(p.id))))
    })
    row.lastChild.onclick = () => modal('删除本机草稿', '<p>删除「' + esc(p.name) +
      '」和它在浏览器中的素材？磁盘上的原片及工程文件会保留。</p>', '删除', () => navigate(async () => {
      const t = db.transaction(['projects','settings','media'], 'readwrite')
      t.objectStore('projects').delete(p.id)
      t.objectStore('settings').delete(diskKey(p.id))
      for (const id of p.assetIds) {
        t.objectStore('media').delete(id)
        waveforms.remove(id, t.objectStore('settings'))
      }
      await transactionDone(t)
      await showHome()
    }))
  }
}
// Keep directory capabilities in IndexedDB only. A project JSON file can
// never specify a write destination on this computer.
const recordingSubdir = '录制素材'
const rootKey = 'projectRoot'
let projectRoot = null
function safeProjectName(name) {
  const value = name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[ .]+$/g,'') || '未命名项目'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(value) ? '_'+value : value
}
async function chooseRoot(change) {
  if (!change && projectRoot) {
    if (await projectRoot.requestPermission({mode:'readwrite'})==='granted') return projectRoot
    throw Error('保存位置未授权，请重新新建并勾选「更换位置」')
  }
  return window.showDirectoryPicker({id:'qcut-projects',mode:'readwrite'})
}
async function createFolderLink(parent,name) {
  async function create() {
    const base = safeProjectName(name)
    for (let i=1;i<=10000;i++) {
      const label = i===1 ? base : base+' ('+i+')'
      try {
        await parent.getDirectoryHandle(label)
        continue
      } catch (e) {
        if (e.name==='TypeMismatchError') continue
        if (e.name!=='NotFoundError') throw e
      }
      const folder = await parent.getDirectoryHandle(label,{create:true})
      await folder.getDirectoryHandle(recordingSubdir,{create:true})
      await folder.getDirectoryHandle(importSubdir,{create:true})
      const handle = await folder.getFileHandle(label+'.qjian',{create:true})
      const link = await linkFor(handle)
      if (link.size) continue
      projectRoot = parent
      if (db) await request(store('settings','readwrite').put(parent,rootKey)).catch(()=>{})
      return {...link,folder}
    }
    throw Error('同名工程过多，请更换名称')
  }
  return navigator.locks ? navigator.locks.request('qcut-create-project',create) : create()
}
function projectLocation(link) {
  return link?.folder ? link.folder.name+'/'+link.handle.name : link?.handle.name
}
async function recordingDirectory(folder) {
  if (!folder) return null
  if (await folder.queryPermission({mode:'readwrite'})!=='granted')
    throw Error('请先点击「保存工程」重新授权工程文件夹，再开始录制。')
  return folder.getDirectoryHandle(recordingSubdir,{create:true})
}
async function archiveSegment(directory,file,resuming=false) {
  if (!directory) return
  if (!/^[a-z0-9_-]+\.mp4$/i.test(file.name)) throw Error('录制分段名称无效')
  if(resuming){
    try{
      const handle=await directory.getFileHandle(file.name),prior=await handle.getFile()
      if(prior.size===file.size){
        for(let i=0;i<file.size;i+=1048576){
          const [a,b]=await Promise.all([prior,file].map(async f=>new Uint8Array(await f.slice(i,i+1048576).arrayBuffer())))
          if(a.some((x,j)=>x!==b[j]))throw Error('同名分段内容不符，已保留原件')
        }
        return handle
      }
    }catch(e){if(e.name!=='NotFoundError')throw e}
  }
  return copyFileOnce(directory,file)
}
async function copyFileOnce(directory,file) {
  try {
    await directory.getFileHandle(file.name)
    throw Error('目录中已有同名文件，已保留原文件。')
  } catch (e) {
    if (e.name!=='NotFoundError') throw e
  }
  const handle = await directory.getFileHandle(file.name,{create:true})
  if ((await handle.getFile()).size) throw Error('文件名冲突')
  const stream = await handle.createWritable()
  try {
    await stream.write(file)
    await stream.close()
    return handle
  } catch (e) {
    await stream.abort().catch(()=>{})
    throw e
  }
}

const importSubdir = '导入素材'
async function copyImported(folder,m) {
  const directory = await folder.getDirectoryHandle(importSubdir,{create:true})
  const key = uid()
  const bucket = await directory.getDirectoryHandle(key,{create:true})
  const handle = await copyFileOnce(bucket,m.file)
  return {key,handle}
}
async function projectAsset(folder,a) {
  if (!folder || !a || a.sample || !a.name || /[/\\\x00]/.test(a.name)) return null
  try {
    let directory
    if (a.local==='recording' || (!a.local && a.kind==='video')) {
      if (!/^[a-z0-9_-]+\.mp4$/i.test(a.name)) return null
      directory = await folder.getDirectoryHandle(recordingSubdir)
    } else if (typeof a.local==='string' && /^[a-z0-9]{1,16}$/.test(a.local)) {
      const imports = await folder.getDirectoryHandle(importSubdir)
      directory = await imports.getDirectoryHandle(a.local)
    } else return null
    const handle = await directory.getFileHandle(a.name)
    const f = await handle.getFile()
    if (f.size===a.size && f.type.startsWith(a.kind+'/')) return f
  } catch { /* Missing or inaccessible project copy. Try cached media next. */ }
  return null
}
async function knownProjectFolder(handle) {
  if (!handle || !projectRoot) return
  try {
    const parts = await projectRoot.resolve(handle)
    if (parts?.length===2) return await projectRoot.getDirectoryHandle(parts[0])
  } catch { /* A file picker grant may only cover the file. */ }
}
async function cachedAsset(id,descriptor,folder) {
  const m = db && await request(store('media').get(id))
  if (m && (!descriptor || (m.name===descriptor.name && m.kind===descriptor.kind &&
      m.file.size===descriptor.size && m.file.lastModified===descriptor.modified))) {
    try {
      await m.file.slice(0,1).arrayBuffer()
      return descriptor?.local ? {...m,local:descriptor.local} : m
    } catch { /* A previously imported file may have moved. */ }
  }
  const file = await projectAsset(folder,descriptor)
  if (!file) return null
  const restored = await loadFile(file,false)
  URL.revokeObjectURL(restored.url)
  delete restored.url
  restored.id = id
  restored.local = descriptor.local
  return restored
}

function nameDialog(create) {
  const folders = !!window.showDirectoryPicker
  const label = folders ? '新建工程文件夹，自动保存导入和录制素材' :
    (window.showSaveFilePicker ? '创建 .qjian 工程文件并自动同步' : '下载 .qjian 初始工程副本')
  const place = folders ? (projectRoot ?
    '<div class="row"><span class="hint">保存到「'+esc(projectRoot.name || '已授权目录')+'」</span><label><input type="checkbox" id="changeRoot"> 更换位置</label></div>' :
    '<p>点击创建后，请选择存放工程的上级文件夹。以后会沿用这个位置。</p>') :
    '<p>此浏览器无法创建本机工程文件夹，请使用桌面版 Chrome 或 Edge。</p>'
  const storageOptions = mobileProjects
    ? '<p class="draftNotice">' + (db
      ? '自动保存到此浏览器的「历史项目」。需要备份时，可从项目菜单下载工程副本。'
      : '当前浏览器无法自动保存。请在关闭页面前从项目菜单下载工程副本，并保留原始素材。') + '</p>'
    : '<label class="row"><input type="checkbox" id="alsoFile" checked>'+label+'</label>' +
      '<div id="projectLocation">'+place+'</div><p id="draftOnly" hidden>仅保留浏览器草稿，录制原件保存在本机录制服务目录。</p>'
  modal(create ? '新建项目' : '重命名项目',
    '<input type="text" aria-label="项目名称" maxlength="50" value="' + (create ? '未命名项目' : esc(project.name)) +
    '">' + (create ? '<label class="row"><input type="checkbox" id="matchFirst" checked>跟随首个视频的画幅、分辨率和帧率</label>' +
      storageOptions : ''),
    create ? '创建' : '确定', () => {
      const name = $('dialog input').value.trim()
      if (!name) return false
      if (!create) {
        project.name = name
        render()
        save()
        return
      }
      if (busy || importing || exporting || liveCapture.active) return toast('请先完成当前操作并停止录制')
      const also = !!$('#alsoFile')?.checked, autoMatch = $('#matchFirst').checked
      // Invoke the picker before awaiting draft writes, while the click is active.
      const picker = also && (folders ? chooseRoot($('#changeRoot')?.checked) :
        window.showSaveFilePicker ? chooseDestination(name) : null)
      const result = picker && picker.catch(error=>({error}))
      navigate(async () => {
        let destination = await result
        if (destination?.error) {
          if (destination.error.name==='AbortError') return toast('已取消创建项目')
          throw Error('无法使用该保存位置，请重新选择可写的文件夹')
        }
        if (destination && folders) {
          try { destination = await createFolderLink(destination,name) }
          catch { throw Error('无法创建工程文件夹，请检查磁盘空间和权限，或更换保存位置') }
        }
        await openProject({ ...blank(name), autoMatch },destination || null)
        if (destination) {
          await persist()
          if (!$('#saved').classList.contains('failed')) toast('工程已创建 · '+projectLocation(destination))
        } else if (also) await saveToDisk(true, true)
      })
    })
  if (create && !mobileProjects) $('#alsoFile').onchange = e=>{
    $('#projectLocation').hidden = !e.target.checked
    $('#draftOnly').hidden = e.target.checked
  }
  $('dialog input').enterKeyHint = 'done'
  $('dialog input').select()
  $('dialog input').onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) {
      // Closing the dialog restores focus to the launcher. Don't activate it again.
      e.preventDefault()
      $('dialog .primary').click()
    }
  }
}
$('#homeBrand').innerHTML = $('#backHome').innerHTML
$('.hero').style.backgroundImage = 'linear-gradient(90deg,#101b22fa 0%,#101b22c9 30%,#11162419 80%),url("' + assetURL('cliff.jpg') + '")'
$('#search').oninput = drawHistory
$('#newProject').onclick = () => nameDialog(true)
$('#demo').onclick = () => navigate(() => openProject(blank('海岸漫游', true)))
$('#backHome').onclick = () => navigate(showHome)
$('#project').onclick = () => menu($('#project'), [
  ['layout-grid', '返回启动页', $('#backHome').onclick],
  ['file-plus-2', '新建空白项目', () => nameDialog(true)],
  ['folder-open', '打开工程文件', () => openDisk()],
  ['ratio', '工程设置', () => projectSettings()],
  ...(phoneEditor.enabled ? [['ratio','画幅 · '+project.ratio,()=>aspectMenu($('#project'))]] : []),
  ...(missingLinks.has(disk) ? [] : [['save', '保存工程', () => saveToDisk()]]),
  ['save', window.showDirectoryPicker ? '另存到新工程文件夹…' : '工程另存为…', () => saveToDisk(true)],
  ['download', '下载工程副本', () => saveToDisk(false,true)],
  ['pencil-line', '重命名', () => nameDialog(false)],
  ['film', '新建示例项目', $('#demo').onclick],
])
$('#saveFile').onclick = () => saveToDisk()
$('#openFile').onclick = () => openDisk()
$('#openFolder').hidden = !window.showDirectoryPicker
$('#openFolder').onclick = () => openDisk(true)

// Disk files contain edit decisions, not copies of the potentially multi-GB media.
async function linkFor(handle) {
  const file = await handle.getFile()
  return { handle, modified: file.lastModified, size: file.size }
}
function projectFilename(name) {
  return name.replace(/[\\/:*?"<>|]/g, '_') + '.qjian'
}
async function chooseDestination(name) {
  const handle = await window.showSaveFilePicker({...fileOptions, suggestedName:projectFilename(name)})
  if (!handle.name.toLowerCase().endsWith('.qjian')) throw Error('请使用 .qjian 扩展名')
  return linkFor(handle)
}
async function saveToDisk(asNew = false, downloadOnly = false) {
  if (!project || importing || exporting) return toast('请等待当前操作完成')
  if (missingLinks.has(disk)) asNew = true
  const p = project
  const name = projectFilename(p.name)
  try {
    if (!downloadOnly && window.showDirectoryPicker && (asNew || !disk)) {
      if (liveCapture.active || busy) return toast('请先停止录制并等待当前操作完成')
      const picker = chooseRoot(true).catch(error=>({error}))
      return navigate(async ()=>{
        const parent = await picker
        if (parent.error) throw parent.error
        const link = await createFolderLink(parent,p.name)
        const copies = new Map()
        for (const id of p.assetIds) {
          const m = media.get(id)
          if (m.sample) continue
          toast('正在保存素材 · '+m.name)
          if (m.local==='recording' || (!m.local && recordings.isSegment(m.file))) {
            await archiveSegment(await recordingDirectory(link.folder),m.file)
            copies.set(m,'recording')
          } else copies.set(m,(await copyImported(link.folder,m)).key)
        }
        for (const [m,key] of copies) m.local = key
        disk = link
        await persist()
        if (!$('#saved').classList.contains('failed')) toast('已保存到 '+projectLocation(link))
      }, true)
    }
    if (downloadOnly || !window.showSaveFilePicker) {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([manifest(p)], {type:'application/json'}))
      a.download = name
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 30000)
      toast('已下载工程副本，请同时保留原始素材')
      return
    }
    let link = disk
    if (!asNew && link) {
      if (await (link.folder || link.handle).requestPermission({mode:'readwrite'}) !== 'granted')
        return toast('文件未授权，仍保留本机草稿')
    } else {
      link = await chooseDestination(p.name)
    }
    await writes
    if (project !== p) return
    disk = link
    await persist()
    if (!$('#saved').classList.contains('failed')) toast('已保存，后续编辑将自动写入 ' + link.handle.name)
  } catch (e) {
    if (e.name==='NotFoundError' && disk && !asNew) {
      missingLinks.add(disk)
      await persist()
    } else if (e.name === 'SecurityError') {
      toast('此页面无法直接写入，请从本机服务打开或下载工程副本')
    } else if (e.name !== 'AbortError') toast('工程文件保存失败，请检查文件权限或另存为')
  }
}
function decodeProject(data) {
  const { format, version, project: p, assets } = data
  const invalid = () => { throw Error('工程文件格式无效或版本不兼容') }
  if (format !== 'qingjian' || version !== 1 || !p || typeof p.name !== 'string' ||
      !validRatio(p.ratio) || !Array.isArray(p.tracks) ||
      p.tracks.length < 5 || p.tracks.length > 128 || !Array.isArray(assets) || !Array.isArray(p.clips) ||
      p.clips.length > 50000 || !Number.isFinite(p.pos)) invalid()
  const ids = new Map()
  for (const a of assets) {
    if (!a || typeof a.id !== 'string' || !/^[a-z0-9]+$/.test(a.id) || ids.has(a.id)) invalid()
    if (a.sample) {
      if (!p.demo || !sample.some(s=>s[0]===a.id)) invalid()
    } else if (typeof a.name !== 'string' || !Number.isSafeInteger(a.size) || a.size < 1 ||
        !['audio','video','image'].includes(a.kind)) invalid()
    ids.set(a.id,a)
  }
  const draft = blank(p.name.slice(0,50), !!p.demo)
  draft.pos = p.pos
  draft.rippleDelete = p.rippleDelete === true
  if (validSegmentSeconds(p.segmentSeconds)) draft.segmentSeconds = p.segmentSeconds
  draft.snapping = p.snapping!==false
  draft.zoom = Number.isFinite(p.zoom) ? clamp(p.zoom,-30,300) : 0
  if (p.output && typeof p.output==='object') {
    draft.output = Object.fromEntries(outputFields.filter(k=>typeof p.output[k]==='string' &&
      p.output[k].length<=32).map(k=>[k,p.output[k]]))
  }
  if (p.fps != null && !rates.includes(p.fps)) invalid()
  if (p.size != null && !validSize(p.size, p.ratio)) invalid()
  Object.assign(draft, { ratio: p.ratio, fps: p.fps, size: p.size, autoMatch: p.autoMatch })
  normalizeFormat(draft)
  draft.tracks = p.tracks.map((t,i)=>{
    if (!t || (i>=5 && !['text','video','audio'].includes(t.kind))) invalid()
    return {hidden:!!t.hidden, mute:!!t.mute, lock:!!t.lock,kind:trackKind(i,p),pinned:!!t.pinned}
  })
  draft.marks = Array.isArray(p.marks) ? p.marks.filter(m=>m && Number.isFinite(m.time) && m.time>=0 &&
    typeof m.name==='string').map(m=>({time:m.time,name:m.name.slice(0,80)})) : []
  draft.range = {}
  for (const k of ['in','out']) if (Number.isFinite(p.range?.[k]) && p.range[k]>=0) draft.range[k]=p.range[k]
  if (['auto','full','half','quarter'].includes(p.preview)) draft.preview=p.preview
  draft.clips = p.clips.map(c => {
    if (!Number.isInteger(c.track) || c.track < 0 || c.track >= draft.tracks.length) invalid()
    const kind = ids.get(c.mid)?.sample ? 'video' : ids.get(c.mid)?.kind
    if (isText(c.track,draft) ? c.mid !== null || typeof c.text !== 'string' : !kind) invalid()
    if (isAudio(c.track,draft) && !c.audioOnly && kind !== 'audio') invalid()
    if ((c.audioOnly || c.detached) && (kind !== 'video' || c.audioOnly && c.detached)) invalid()
    const copy = clip(c.mid,c.track,0,0,'')
    for (const key of Object.keys(copy)) {
      if ((key === 'fadeIn' || key === 'fadeOut') && c[key] === undefined) continue
      if (typeof copy[key] === 'number') {
        if (!Number.isFinite(c[key]) || Math.abs(c[key]) > 1e7) invalid()
        copy[key] = c[key]
      } else if (typeof copy[key] === 'boolean') copy[key] = !!c[key]
    }
    if (copy.start < 0 || copy.len <= 0 || copy.offset < 0 || copy.speed < .25 || copy.speed > 4 ||
        copy.volume < 0 || copy.volume > 100 || !Number.isInteger(copy.filter) || !filters[copy.filter]) invalid()
    if (['contain','cover','blur'].includes(c.fit)) copy.fit = c.fit
    if (['source-over','screen','multiply','overlay','lighten'].includes(c.blend)) copy.blend = c.blend
    if (Number.isFinite(c.gainDb) && Math.abs(c.gainDb)<=120) copy.gainDb=c.gainDb
    if (c.mid === null) {
      copy.reviewed=!!c.reviewed
      copy.text = c.text.slice(0,500)
      copy.font = captionFonts.normalize(c.font)
      if (typeof c.color === 'string' && /^#[0-9a-f]{6}$/i.test(c.color)) copy.color = c.color
    }
    if (typeof c.group==='string' && /^[a-z0-9]{1,32}$/.test(c.group)) copy.group=c.group
    if (Array.isArray(c.crop) && c.crop.length===4 && c.crop.every(n=>Number.isFinite(n) && n>=0 && n<=1)
      && c.crop[2]>=.01 && c.crop[3]>=.01 && c.crop[0]+c.crop[2]<=1.000001 && c.crop[1]+c.crop[3]<=1.000001)
      copy.crop=c.crop.slice()
    fitFades(copy)
    if (typeof c.take==='string' && /^[a-z0-9]{1,32}$/.test(c.take)) copy.take=c.take
    const tc=c.manualTC
    if (tc && Number.isInteger(tc.frames) && Math.abs(tc.frames)<2**32 && Number.isFinite(tc.fps) &&
        tc.fps>=1 && tc.fps<=120 && (!tc.drop || [30,60].some(n=>Math.abs(tc.fps-n*1000/1001)<.001)))
      copy.manualTC={frames:tc.frames,fps:tc.fps,drop:!!tc.drop}
    if (c.audioOnly) copy.audioOnly = true
    if (c.detached) copy.detached = true
    return copy
  })
  transitions.restore(p.clips,draft.clips)
  draft.captionPosition = readCaptionPosition(p.captionPosition, draft.clips)
  if(typeof p.lastTake==='string' && /^[a-z0-9]{1,32}$/.test(p.lastTake))draft.lastTake=p.lastTake
  draft.captureLog={}
  for(const [key,r] of Object.entries(p.captureLog||{})){
    if(!/^[a-z0-9]{1,32}$/.test(key)||!r||![r.next,r.archived,r.finish].every(n=>Number.isSafeInteger(n)&&n>=0)||typeof r.batch!=='string')continue
    draft.captureLog[key]={next:r.next,archived:r.archived,finish:r.finish,batch:r.batch.slice(0,80)}
  }
  catalog.restore(draft,p.assetMeta,assets.map(a=>[a.id,a.id]))
  return {draft, assets}
}
function chooseFiles(el) {
  return new Promise(resolve => {
    el.value = ''
    el.onchange = () => resolve([...el.files])
    el.oncancel = () => resolve([])
    el.click()
  })
}
function relinkFiles(missing) {
  return new Promise(resolve => {
    modal('关联原始素材','<p>工程文件保存了剪辑信息。请一次选中以下原文件，文件名和大小需匹配。</p><div class="missing">' +
      missing.map(a=>'<p>'+esc(a.name)+'</p>').join('')+'</div>', '选择素材', () => {
        dialog.onclose = cleanup
        chooseFiles($('#relink')).then(resolve)
      })
    const cleanup = dialog.onclose
    dialog.onclose = () => { dialog.onclose = cleanup; cleanup(); resolve([]) }
  })
}
async function grantProjectFolder(handle) {
  const folder = await new Promise(resolve=>{
    modal('授权读取工程素材','<p>浏览器目前只能读取工程文件。请选择「'+esc(handle.name)+
      '」所在的文件夹，即可自动加载其中的导入和录制素材。</p>', '选择工程文件夹', ()=>{
      dialog.onclose = cleanup
      resolve(window.showDirectoryPicker({id:'qcut-open',mode:'readwrite',startIn:handle}))
    })
    const cleanup = dialog.onclose
    dialog.onclose = ()=>{ dialog.onclose = cleanup; cleanup(); resolve(null) }
  })
  if (!folder) return null
  const path = await folder.resolve(handle)
  if (path?.length!==1) throw Error('请选择所打开的 .qjian 文件所在的工程文件夹')
  return folder
}
async function openDisk(byFolder = false) {
  if (importing || exporting || busy) return
  try {
    let file, handle, folder
    if (byFolder) {
      folder = await window.showDirectoryPicker({id:'qcut-open',mode:'readwrite'})
      const entries = []
      for await (const item of folder.values())
        if (item.kind==='file' && item.name.toLowerCase().endsWith('.qjian')) entries.push(item)
      handle = entries.find(f=>f.name===folder.name+'.qjian') || (entries.length===1 && entries[0])
      if (!handle) return toast('请选取包含一个 .qjian 文件的工程文件夹')
      file = await handle.getFile()
    } else if (window.showOpenFilePicker) {
      try {
        ;[handle] = await window.showOpenFilePicker(fileOptions)
        file = await handle.getFile()
      } catch (e) { if (e.name !== 'SecurityError') throw e }
    }
    if (!file) {
      ;[file] = await chooseFiles($('#projectFile'))
      if (!file) return
    }
    if (!file.name.toLowerCase().endsWith('.qjian')) throw Error('请选择 .qjian 工程文件')
    if (file.size > 32 * 1024 * 1024) throw Error('请打开 .qjian 工程文件')
    const contents=JSON.parse(await file.text())
    const {draft, assets} = decodeProject(contents)
    const chosenFile = handle
    if (handle && await handle.requestPermission({mode:'readwrite'}).catch(()=>'denied') !== 'granted') handle = null
    if (!folder) folder = await knownProjectFolder(handle)
    const link = handle ? { handle, folder, modified:file.lastModified, size:file.size } : null
    await navigate(async () => {
      // Reopening the same linked file should neither duplicate GBs of media
      // nor replace a local draft that may have edits awaiting permission.
      if (link && db) {
        for (const saved of await request(store('projects').getAll())) {
          const prior = await request(store('settings').get(diskKey(saved.id)))
          if (!prior || !await prior.handle.isSameEntry(handle)) continue
          if (!folder && prior.folder && (await prior.folder.resolve(handle).catch(()=>null))?.length===1) link.folder = folder = prior.folder
          const latest = await handle.getFile()
          if (prior.modified === latest.lastModified && prior.size === latest.size) {
            if (prior.folder || folder) {
              prior.folder = folder
              await request(store('settings','readwrite').put(prior,diskKey(saved.id)))
            }
            try {
              await openProject(saved, prior)
              return
            } catch (e) {
              if (e.name!=='MissingAssetError') throw e
            }
          }
          // External edits: import a new copy. The older draft retains conflict protection.
        }
      }
      const items = new Map(), missing = [], mapping = new Map()
      for (const a of assets) {
        if (a.sample) { mapping.set(a.id,a.id); continue }
        const m = await cachedAsset(a.id,a,folder)
        if (m) items.set(a.id,m)
        else missing.push(a)
      }
      if (chosenFile && window.showDirectoryPicker && missing.some(a=>a.local) &&
          (!folder || await folder.queryPermission()!=='granted')) {
        folder = await grantProjectFolder(chosenFile)
        if (!folder) return
        if (link) link.folder = folder
        for (const a of missing.slice()) {
          const m = await cachedAsset(a.id,a,folder)
          if (m) {
            items.set(a.id,m)
            missing.splice(missing.indexOf(a),1)
          }
        }
      }
      const files = missing.length ? await relinkFiles(missing) : []
      if (missing.length && !files.length) return
      const matches = missing.map(a => {
        const candidates = files.filter(f=>f.name===a.name && f.size===a.size)
        const f = candidates.find(f=>f.lastModified===a.modified) || (candidates.length===1 && candidates[0])
        if (!f || !f.type.startsWith(a.kind+'/')) throw Error('素材缺失或不匹配：'+a.name)
        return [a,f]
      })
      for (const [a,f] of matches) {
        const m = await loadFile(f, false)
        URL.revokeObjectURL(m.url)
        delete m.url
        if (folder) m.local = (await copyImported(folder,m)).key
        items.set(a.id,m)
      }
      // A disk import owns its draft and media IDs, independent of other local drafts.
      const supplied = new Map()
      for (const [old,m] of items) {
        const id = uid()
        mapping.set(old,id)
        supplied.set(id,{...m,id})
      }
      draft.assetIds = assets.map(a=>mapping.get(a.id))
      catalog.restore(draft,contents.project.assetMeta,mapping)
      for (const c of draft.clips) if (c.mid) c.mid = mapping.get(c.mid)
      if (db && supplied.size) {
        const tx = db.transaction('media','readwrite')
        for (const m of supplied.values()) tx.objectStore('media').put(m)
        await transactionDone(tx)
      }
      await openProject(draft, link, supplied)
      if (link && folder && matches.length) await persist()
      if (link && db) await request(store('settings','readwrite').put(link,diskKey(draft.id)))
      else toast('已打开副本，编辑将自动保存到本机历史项目')
    })
  } catch (e) {
    if (e.name !== 'AbortError') toast('无法打开工程，请检查文件格式和权限')
  }
}
async function init() {
  try {
    const req = indexedDB.open('qingjian-v1',1)
    req.onupgradeneeded = () => {
      for (const n of ['projects','media']) req.result.createObjectStore(n,{ keyPath:'id' })
      req.result.createObjectStore('settings')
    }
    db = await request(req)
    projectRoot = await request(store('settings').get(rootKey)).catch(()=>null)
    await showHome()
  } catch (e) {
    console.warn(e)
    db = null
    await showHome()
  }
}
init()
