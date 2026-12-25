'use strict'
// Keep the original database name/version so existing drafts stay visible.
const home = $('#home')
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
function manifest(p) {
  const assets = p.assetIds.map(id => {
    const m = media.get(id)
    if (!m) throw Error('素材丢失，请检查素材库')
    return m.sample ? { id, sample: true } :
      { id, name: m.name, size: m.file.size, modified: m.file.lastModified, kind: m.kind }
  })
  return JSON.stringify({ format: 'qingjian', version: 1, project: p, assets })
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
  p.updated = Date.now()
  $('#saved').textContent = '正在保存'
  let local = Promise.resolve(false)
  if (db) {
    const tx = db.transaction(['projects','settings'], 'readwrite')
    tx.objectStore('projects').put(p)
    tx.objectStore('settings').put(p.id, 'last')
    local = transactionDone(tx).then(() => true, () => false)
  }
  let payload, failure
  if (link && writeFile) {
    try { payload = manifest(p) } catch (e) { failure = e }
  }
  writes = writes.then(async () => {
    const ok = await local
    if (payload) {
      try { await writeDisk(link, payload, p.id) } catch (e) { failure = e }
    }
    if (seq === revision && project === p) {
      const status = $('#saved')
      status.textContent = failure ? (ok ? '草稿已存 · 文件未同步' : '保存失败') :
        !ok ? (payload ? '工程已写入 · 无本地草稿' : '本机草稿未保存') :
        link ? '已自动保存 · 工程文件' : '已自动保存 · 本机'
      status.title = failure?.message || link?.handle.name || '历史项目保存在当前浏览器'
      status.classList.toggle('failed', !!failure || !ok)
      if (failure) toast(failure.message)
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
  waveforms.clear()
  framePreviews.clear()
  clipSelection.single(null)
  assetSelection.clear()
  pause()
  $('#toast').hidden = true
  for (const el of players.values()) {
    el.onloadedmetadata = el.onloadeddata = el.onseeked = el.onload = el.onerror = null
    el.removeAttribute('src')
    el.load?.()
  }
  for (const m of media.values()) if (m.file) URL.revokeObjectURL(m.url)
  players.clear()
  media.clear()
  project = disk = selected = null
  historyBack.length = historyNext.length = 0
  now = 0
}
async function openProject(p, link = null, supplied = new Map()) {
  const items = []
  for (const id of p.assetIds) {
    if (p.demo && sample.some(s => s[0] === id)) continue
    const m = supplied.get(id) || (db && await request(store('media').get(id)))
    if (!m) throw Error('本机素材缺失。请打开工程文件并重新关联原片。')
    items.push(m)
  }
  releaseProject()
  if (p.demo) initSample()
  for (const m of items) media.set(m.id, { ...m, url: URL.createObjectURL(m.file) })
  while (p.tracks.length < 5) p.tracks.push({})
  for (const c of p.clips) {
    fitFades(c)
    if (c.track === 2) c.font = captionFonts.normalize(c.font)
  }
  normalizeFormat(p)
  project = p
  disk = link
  selected = p.clips[0]?.id
  now = clamp(p.pos, 0, duration())
  tab = propTab = 0
  $('#zoom').value = 0
  home.hidden = true
  document.body.classList.remove('atHome')
  viewport.scrollLeft = 0
  fitScale()
  render()
  follow()
  await persist(false)
  if (link && await link.handle.queryPermission({mode:'readwrite'}).catch(()=>'denied') !== 'granted') {
    $('#saved').textContent = '仅本机 · 点击保存工程授权'
    toast('点击「保存工程」授权后可同步到原文件')
  }
}
async function navigate(fn) {
  if (liveCapture.active) return toast('正在录制，请先停止并等待末段导入后切换项目。')
  if (busy || importing || exporting) return toast('请等待当前操作完成')
  busy = true
  pop.hidden = true
  document.body.classList.add('switching')
  try {
    if (project) {
      pause()
      if (!await persist(!!saving || $('#saved').classList.contains('failed'))) throw Error('未能保存，请先将工程另存到本机')
    }
    await fn()
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message || '打开失败，请检查文件和本机空间')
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
    const id = p.clips.find(c => c.track < 2 && !c.audioOnly)?.mid || p.assetIds[0]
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
function nameDialog(create) {
  modal(create ? '新建项目' : '重命名项目',
    '<input type="text" aria-label="项目名称" maxlength="50" value="' + (create ? '未命名项目' : esc(project.name)) +
    '">' + (create ? '<p>编辑时自动保存到本机历史项目。</p>' +
      '<label class="row"><input type="checkbox" id="matchFirst" checked>跟随首个视频的画幅、分辨率和帧率</label>' +
      '<label class="row"><input type="checkbox" id="alsoFile" checked>' +
      (window.showSaveFilePicker ? '创建 .qjian 工程文件并自动同步' : '下载 .qjian 初始工程副本') + '</label>' : ''),
    create ? '创建' : '确定', () => {
      const name = $('dialog input').value.trim()
      if (!name) return false
      if (create) {
        const also = $('#alsoFile').checked, autoMatch = $('#matchFirst').checked
        // Ask within the click event. Awaiting a draft write first can lose
        // browser user activation, especially when switching large projects.
        const picker = also && window.showSaveFilePicker
          ? chooseDestination(name).catch(error => ({ error })) : null
        navigate(async () => {
          const destination = await picker
          await openProject({ ...blank(name), autoMatch })
          if (destination?.error) {
            const cancelled = destination.error.name === 'AbortError'
            toast(cancelled ? '已取消选址，暂存为本机草稿。可点击「保存工程」选择位置' :
              '暂存为本机草稿。请点击「保存工程」重试或下载工程副本')
          } else if (destination) {
            disk = destination
            await persist()
            if (!$('#saved').classList.contains('failed')) toast('工程已创建，后续编辑将自动同步')
          } else if (also) await saveToDisk(true, true)
        })
      } else {
        project.name = name
        render()
        save()
      }
    })
  $('dialog input').select()
  $('dialog input').onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) $('dialog .primary').click()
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
  ['save', '保存工程', () => saveToDisk()],
  ['save', '工程另存为…', () => saveToDisk(true)],
  ['download', '下载工程副本', () => saveToDisk(false,true)],
  ['pencil-line', '重命名', () => nameDialog(false)],
  ['film', '新建示例项目', $('#demo').onclick],
])
$('#saveFile').onclick = () => saveToDisk()
$('#openFile').onclick = () => openDisk()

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
  const p = project
  const name = projectFilename(p.name)
  try {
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
      if (await link.handle.requestPermission({mode:'readwrite'}) !== 'granted')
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
    if (e.name === 'SecurityError') {
      toast('此页面无法直接写入，请从本机服务打开或下载工程副本')
    } else if (e.name !== 'AbortError') toast('工程文件保存失败，请检查文件权限或另存为')
  }
}
function decodeProject(data) {
  const { format, version, project: p, assets } = data
  const invalid = () => { throw Error('工程文件格式无效或版本不兼容') }
  if (format !== 'qingjian' || version !== 1 || !p || typeof p.name !== 'string' ||
      !validRatio(p.ratio) || !Array.isArray(p.tracks) ||
      p.tracks.length !== 5 || !Array.isArray(assets) || !Array.isArray(p.clips) ||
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
  if (p.fps != null && !rates.includes(p.fps)) invalid()
  if (p.size != null && !validSize(p.size, p.ratio)) invalid()
  Object.assign(draft, { ratio: p.ratio, fps: p.fps, size: p.size, autoMatch: p.autoMatch })
  normalizeFormat(draft)
  draft.tracks = p.tracks.map(t => ({hidden:!!t.hidden, mute:!!t.mute, lock:!!t.lock}))
  draft.clips = p.clips.map(c => {
    if (!Number.isInteger(c.track) || c.track < 0 || c.track > 4) invalid()
    const kind = ids.get(c.mid)?.sample ? 'video' : ids.get(c.mid)?.kind
    if (c.track === 2 ? c.mid !== null || typeof c.text !== 'string' : !kind) invalid()
    if (c.track >= 3 && !c.audioOnly && kind !== 'audio') invalid()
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
    if (c.track === 2) {
      copy.text = c.text.slice(0,500)
      copy.font = captionFonts.normalize(c.font)
      if (typeof c.color === 'string' && /^#[0-9a-f]{6}$/i.test(c.color)) copy.color = c.color
    }
    fitFades(copy)
    if (c.audioOnly) copy.audioOnly = true
    if (c.detached) copy.detached = true
    return copy
  })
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
async function openDisk() {
  if (importing || exporting || busy) return
  try {
    let file, handle
    if (window.showOpenFilePicker) {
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
    const {draft, assets} = decodeProject(JSON.parse(await file.text()))
    if (handle && await handle.requestPermission({mode:'readwrite'}).catch(()=>'denied') !== 'granted') handle = null
    const link = handle ? { handle, modified:file.lastModified, size:file.size } : null
    await navigate(async () => {
      // Reopening the same linked file should neither duplicate GBs of media
      // nor replace a local draft that may have edits awaiting permission.
      if (link && db) {
        for (const saved of await request(store('projects').getAll())) {
          const prior = await request(store('settings').get(diskKey(saved.id)))
          if (!prior || !await prior.handle.isSameEntry(handle)) continue
          const latest = await handle.getFile()
          if (prior.modified === latest.lastModified && prior.size === latest.size) {
            await openProject(saved, prior)
            return
          }
          // External edits: import a new copy. The older draft retains conflict protection.
        }
      }
      const items = new Map(), missing = [], mapping = new Map()
      for (const a of assets) {
        if (a.sample) { mapping.set(a.id,a.id); continue }
        const m = db && await request(store('media').get(a.id))
        if (m && m.file.name === a.name && m.file.size === a.size) items.set(a.id,m)
        else missing.push(a)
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
      for (const c of draft.clips) if (c.mid) c.mid = mapping.get(c.mid)
      if (db && supplied.size) {
        const tx = db.transaction('media','readwrite')
        for (const m of supplied.values()) tx.objectStore('media').put(m)
        await transactionDone(tx)
      }
      await openProject(draft, link, supplied)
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
    await showHome()
  } catch (e) {
    console.warn(e)
    db = null
    await showHome()
  }
}
init()
