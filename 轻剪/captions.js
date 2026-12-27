'use strict'
const captions = (() => {
  const presets = [
    ['默认字幕', {}],
    ['醒目黄字', {color:'#ffdf65',size:48}],
    ['黑底白字', {bg:true,shadow:false}],
    ['简约斜体', {italic:true,bold:false,shadow:false}],
  ]
  const base = {size:42,color:'#ffffff',bold:true,italic:false,shadow:true,bg:false,opacity:100}
  const targets = () => isText(current()?.track) ? clipSelection.targets() : []
  const all = () => clipSelection.all(captionTrack())
  function rememberPosition({x,y}) {
    project.captionPosition = {x,y}
  }
  function apply(index) {
    const group = targets()
    if (!group.length) return addText(index)
    if (group.some(locked)) return toast('请先解锁字幕轨道')
    edit(()=>{
      for (const c of group) Object.assign(c,base,presets[index][1])
    })
  }
  function panel(container,library) {
    const num = isText(current()?.track) ? clipSelection.count : 0
    const total = project.clips.filter(c=>isText(c.track)).length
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
    if (cancel) cancel.onclick = clipSelection.clear
    for (const b of box.querySelectorAll('[data-look]')) b.onclick = () => apply(+b.dataset.look)
  }
  return {
    style: index=>({...base,...presets[index][1]}),
    targets,all,panel,rememberPosition,
  }
})()

// The hit area follows the actual canvas text layout, including font choice,
// wrapping and the active project aspect. It never enters the export canvas.
const captionDrag = (() => {
  const layer = $('#captionLayer'), handle = $('#captionHandle')
  let box, gesture
  new ResizeObserver(([entry])=>{
    layer.style.width = entry.contentRect.width+'px'
    layer.style.height = entry.contentRect.height+'px'
  }).observe(canvas)
  function show(next) {
    if (!next) {
      if (box) handle.hidden = true
      box = null
      return
    }
    const {x,y,width,height} = next
    if (box?.c===next.c && box.x===x && box.y===y && box.width===width && box.height===height &&
        box.w===next.w && box.h===next.h) return
    box = next
    handle.hidden = false
    handle.style.left = x/canvas.width*100+'%'
    handle.style.top = y/canvas.height*100+'%'
    handle.style.width = width/canvas.width*100+'%'
    handle.style.height = height/canvas.height*100+'%'
  }
  function cancel() {
    if (!gesture) return
    gesture.cancelled = true
    if (handle.hasPointerCapture(gesture.pointer)) handle.releasePointerCapture(gesture.pointer)
  }
  handle.onpointercancel = cancel
  handle.onpointerdown = e=>{
    if (e.button!==0 || !e.isPrimary || !box || !project || busy || exporting || timelineDragging) return
    const {c,w,h,width,height} = box
    if (locked(c) || !active(now).includes(c)) return
    e.preventDefault()
    document.activeElement?.blur()
    clipSelection.selectVisible(c)
    sync()
    const group = captions.targets()
    const rect = canvas.getBoundingClientRect()
    const dx = 100*canvas.width/(rect.width*w), dy = 100*canvas.height/(rect.height*h)
    const limitX = Math.max(0,50*(1-width/w)), limitY = Math.max(0,50*(1-height/h))
    const xField = $('#inspector [data-key="x"]'), yField = $('#inspector [data-key="y"]')
    const state = gesture = {c,x:c.x,y:c.y,pointer:e.pointerId}
    const tenth = value=>Math.round(value*10)/10
    handle.classList.add('moving')
    drag(e,point=>{
      if (state.cancelled) return
      const x = point.clientX-e.clientX, y = point.clientY-e.clientY
      if (!state.moved && Math.hypot(x,y)<2) return
      state.moved = true
      state.x = tenth(clamp(c.x+x*dx,-limitX,limitX))
      state.y = tenth(clamp(c.y+y*dy,-limitY,limitY))
      xField.value = state.x
      yField.value = state.y
      paint()
    },()=>{
      gesture = null
      handle.classList.remove('moving')
      const x = state.x-c.x, y = state.y-c.y
      if (state.cancelled || (!x && !y)) {
        xField.value = c.x
        yField.value = c.y
        paint()
        return
      }
      // Only commit on release. Autosave and undo never see intermediate positions.
      edit(()=>{
        for (const item of group) {
          item.x = tenth(clamp(item.x+x,-150,150))
          item.y = tenth(clamp(item.y+y,-150,150))
        }
        captions.rememberPosition(c)
      })
    })
  }
  return {show,cancel,get active(){return !!gesture},position:c=>gesture?.c===c ? gesture : c}
})()
