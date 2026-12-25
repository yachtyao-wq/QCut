'use strict'
// Selection belongs to the editor, not the saved project. 'selected' remains the primary clip.
const captions = (() => {
  const presets = [
    ['默认字幕', {}],
    ['醒目黄字', {color:'#ffdf65',size:48}],
    ['黑底白字', {bg:true,shadow:false}],
    ['简约斜体', {italic:true,bold:false,shadow:false}],
  ]
  const base = {size:42,color:'#ffffff',bold:true,italic:false,shadow:true,bg:false,opacity:100}
  let ids = new Set(), anchor = null
  function single(c) {
    anchor = c?.track === 2 ? c.id : null
    ids = new Set(anchor ? [anchor] : [])
  }
  function syncSelection() {
    const c = current()
    if (c?.track !== 2 || !ids.has(c.id)) single(c)
    else if (ids.size > 1) {
      ids = new Set(project.clips.filter(item=>item.track===2 && ids.has(item.id)).map(item=>item.id))
      if (!ids.has(anchor)) anchor = selected
    }
  }
  function targets() {
    return project.clips.filter(c=>c.track === 2 && ids.has(c.id))
  }
  function refresh() {
    pause()
    propTab = 0
    inspector()
    buttons()
    if (tab === 2 || tab === 3) renderLibrary()
    for (const el of $$('.clip')) el.classList.toggle('selected',ids.has(el.dataset.id))
  }
  function pick(c,e) {
    const list = laneClips(2)
    const from = list.findIndex(item=>item.id === anchor)
    if (e.shiftKey && from >= 0) {
      const to = list.indexOf(c)
      if (!e.ctrlKey && !e.metaKey) ids.clear()
      for (const item of list.slice(Math.min(from,to),Math.max(from,to)+1)) ids.add(item.id)
    } else if ((e.ctrlKey || e.metaKey) && ids.has(c.id)) {
      ids.delete(c.id)
      if (c.id === anchor) anchor = [...ids].at(-1) || null
    } else {
      ids.add(c.id)
      anchor = c.id
    }
    selected = ids.has(c.id) ? c.id : [...ids].at(-1) || null
    refresh()
    if (selected === c.id) seek(clamp(tAt(e.clientX),c.start,end(c)-0.001))
  }
  function all() {
    const list = laneClips(2)
    if (project.tracks[2].lock) return toast('请先解锁字幕轨道')
    if (!list.length) return toast('字幕轨道还没有字幕')
    ids = new Set(list.map(c=>c.id))
    if (!ids.has(selected)) selected = (list.find(c=>c.start <= now && now < end(c)) || list[0]).id
    anchor = selected
    refresh()
    if (!list.some(c=>c.start<=now && now<end(c))) {
      seek(current().start)
      follow()
    }
  }
  function clear() {
    single(null)
    selected = null
    refresh()
  }
  function apply(index) {
    const group = targets()
    if (!group.length) return addText(index)
    if (project.tracks[2].lock) return toast('请先解锁字幕轨道')
    edit(()=>{
      for (const c of group) Object.assign(c,base,presets[index][1])
    })
  }
  function panel(container,library) {
    const num = ids.size
    const total = project.clips.filter(c=>c.track===2).length
    const label = num ? '已选 ' + num + ' / ' + total + ' 条字幕' : '字幕样式'
    container.insertAdjacentHTML('beforeend',`<div class="captionPanel">
      <div class="captionSummary"><strong>${label}</strong><div class="spacer"></div>
        <button data-select-all>全选字幕</button>${num ? '<button data-clear>取消选择</button>' : ''}</div>
      <div class="captionLooks">${presets.map(([name],i)=>
        `<button data-look="${i}" title="${num?'应用到选中字幕':'添加字幕'} · ${name}"><span>${name}</span></button>`).join('')}</div>
      ${library ? '<p class="hint">'+(num ? '点击样式替换所选字幕的外观。' : '点击样式添加字幕。')+'用 ⌘ / Ctrl 点选多条，Shift 连续选择。</p>' : ''}
      </div>`)
    const box = container.querySelector('.captionPanel')
    box.querySelector('[data-select-all]').onclick = all
    const cancel = box.querySelector('[data-clear]')
    if (cancel) cancel.onclick = clear
    for (const b of box.querySelectorAll('[data-look]')) b.onclick = () => apply(+b.dataset.look)
  }
  return {
    get count() { return ids.size },
    has: id=>ids.has(id),
    snapshot: ()=>({ids:[...ids],anchor}),
    restore(value) {
      ids = new Set(value?.ids)
      anchor = value?.anchor || null
    },
    style: index=>({...base,...presets[index][1]}),
    single,syncSelection,targets,pick,all,clear,panel,
  }
})()
