'use strict'
// The bin has its own selection and keyboard focus, independent of the timeline.
const assetSelection = (() => {
  const ids = new Set()
  let anchor, owner, category, choosing = false, focused = false, timer
  const visible = () => project.assetIds.map(id=>media.get(id)).filter(m=>m && (m.kind==='audio')===(tab===1))
  const targets = () => visible().filter(m=>ids.has(m.id))
  function clear() {
    clearTimeout(timer)
    ids.clear()
    choosing = false
    anchor = null
    update()
  }
  function update() {
    const controls = $('#assetBatch')
    if (!controls) return
    controls.hidden = !choosing
    $('#pickAssets').textContent = choosing ? '完成' : '多选'
    $('#pickAssets').setAttribute('aria-pressed',String(choosing))
    $('#assetAll').textContent = ids.size && ids.size===$$('#lib .asset').length ? '取消全选' : '全选'
    $('#assetNumber').textContent = '已选 '+ids.size+' 项'
    $('#addAssets').disabled = $('#removeAssets').disabled = !ids.size
    lib.classList.toggle('choosing',choosing)
    for (const card of $$('#lib .asset')) {
      const picked = ids.has(card.dataset.asset)
      card.classList.toggle('picked',picked)
      card.querySelector('.pickAsset').setAttribute('aria-pressed',String(picked))
    }
  }
  function all(toggle=false) {
    const items = visible()
    if (!items.length) return toast('当前分类还没有素材')
    clearTimeout(timer)
    choosing = focused = true
    const deselect = toggle && ids.size===items.length
    ids.clear()
    if (!deselect) for (const m of items) ids.add(m.id)
    anchor = deselect ? null : items[0].id
    update()
  }
  function pick(m,e) {
    clearTimeout(timer)
    choosing = focused = true
    const list = visible().map(item=>item.id)
    const a = list.indexOf(anchor), b = list.indexOf(m.id)
    if (e.shiftKey && a>=0 && b>=0) {
      if (!e.ctrlKey && !e.metaKey) ids.clear()
      for (const id of list.slice(Math.min(a,b),Math.max(a,b)+1)) ids.add(id)
    } else {
      if (ids.has(m.id)) ids.delete(m.id)
      else ids.add(m.id)
      anchor = m.id
    }
    update()
  }
  function add(track=tab===1 ? 3 : 0,at=appendTime(track)) {
    const items = targets()
    if (!items.length) return
    if (project.tracks[track].lock) return toast('请先解锁目标轨道')
    if (isText(track) || (isAudio(track) && items.some(m=>m.kind!=='audio'))) return toast('请选择合适的音视频轨道')
    const total = items.reduce((n,m)=>n+m.len,0)
    const start = freeStart(track,at,total)
    let t = start
    const clips = items.map(m=>{
      const c = clip(m.id,track,t,m.len)
      t = end(c)
      return c
    })
    clear()
    focused = false
    edit(()=>{
      for (const c of clips) project.clips.push(c)
      selected = clips[0].id
      propTab = 0
      now = start
      if (+zoom.value===0 && duration()>fitDuration) fitScale()
    })
    phoneEditor.show('timeline')
    follow()
    toast('已按素材库顺序添加 '+clips.length+' 个片段')
  }
  function remove(items=targets()) {
    if (!items.length) return
    const used = new Set(project.clips.map(c=>c.mid))
    const unused = items.filter(m=>!used.has(m.id))
    if (!unused.length) return toast('所选素材均在时间线上使用，已保留')
    const kept = items.length-unused.length
    modal('移除素材','<p>从素材库移除 '+unused.length+' 项？'+(kept ? '另有 '+kept+' 项正在使用，将自动保留。' : '')+
      '</p><p>此操作会清空本工程的撤销历史。电脑上的原始文件不受影响。</p>', '移除',()=>{
      const dropping = new Set(unused.map(m=>m.id))
      project.assetIds = project.assetIds.filter(id=>!dropping.has(id))
      historyBack.length = historyNext.length = 0
      const tx = db && db.transaction(['media','settings'],'readwrite')
      for (const m of unused) {
        media.delete(m.id)
        if (m.file) URL.revokeObjectURL(m.url)
        if (tx && !m.sample) {
          tx.objectStore('media').delete(m.id)
          waveforms.remove(m.id,tx.objectStore('settings'))
        }
      }
      clear()
      render()
      persist()
    })
  }
  function mount() {
    if (owner!==project.id || category!==tab) {
      owner = project.id
      category = tab
      clear()
    }
    const title = $('#lib .libTitle')
    if (!title) return
    title.querySelector('.spacer').insertAdjacentHTML('afterend',
      '<button id="pickAssets">多选</button><button id="assetAll" title="全选当前分类 (⌘ / Ctrl + A)">全选</button>')
    title.insertAdjacentHTML('afterend',`<div id="assetBatch" hidden>
      <div class="row"><strong id="assetNumber"></strong><div class="spacer"></div><button id="removeAssets" class="danger">移除</button></div>
      <div class="row"><select aria-label="目标轨道" id="assetTrack">${tab===1 ?
        '<option value="3">A1 音轨</option><option value="4">A2 音轨</option>' :
        '<option value="0">V1 主轨</option><option value="1">V2 叠加轨</option>'}${trackIds(tab===1?'audio':'video').filter(i=>i>=5).map(i=>'<option value="'+i+'">'+trackName(i)+'</option>').join('')}</select>
        <button class="primary" id="addAssets">添加到时间线</button></div>
    </div>`)
    $('#pickAssets').onclick = () => {
      if (choosing) return clear()
      choosing = focused = true
      clearTimeout(timer)
      update()
    }
    $('#assetAll').onclick = () => all(true)
    $('#removeAssets').onclick = () => remove()
    $('#addAssets').onclick = () => add(+$('#assetTrack').value)
    update()
  }
  function bind(card,m) {
    card.dataset.asset = m.id
    card.querySelector('.thumb').insertAdjacentHTML('beforeend',
      '<button class="pickAsset" title="选择素材" aria-label="选择 '+esc(m.name)+'" aria-pressed="false">'+icon('check')+'</button>')
    card.onclick = e=>{
      clearTimeout(timer)
      if (e.target.closest('.plus,.options')) return
      if (e.metaKey || e.ctrlKey || e.shiftKey || choosing || e.target.closest('.pickAsset')) return pick(m,e)
      if (e.detail===2) insert(m)
      else timer = setTimeout(()=>{if (card.isConnected && !dialog.open && !choosing) previewAsset(m)},270)
    }
    card.ondragstart = e=>{
      clearTimeout(timer)
      e.dataTransfer.setData('application/x-clip',m.id)
      e.dataTransfer.effectAllowed = 'copy'
    }
  }
  document.addEventListener('pointerdown',e=>{
    if (dialog.open) return
    focused = !!e.target.closest('#lib,#libNav')
    clearTimeout(timer)
  },true)
  function contextMenu(card) {
    menu(card,[
      ['plus','批量添加到时间线',()=>add(+$('#assetTrack').value)],
      ['trash-2','移除所选素材',()=>remove(),'danger'],
    ])
  }
  function keyboard(e) {
    if (!focused || tab>1 || e.target.closest('input,textarea')) return false
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase()==='a') all()
    else if (choosing && e.key==='Escape') clear()
    else if (e.key==='Backspace' || e.key==='Delete') {
      if (choosing) remove()
    } else return false
    e.preventDefault()
    return true
  }
  return {mount,bind,clear,update,remove,add,keyboard,contextMenu,contains:id=>ids.has(id)}
})()
