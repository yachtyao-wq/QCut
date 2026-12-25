'use strict'
const captions = (() => {
  const presets = [
    ['默认字幕', {}],
    ['醒目黄字', {color:'#ffdf65',size:48}],
    ['黑底白字', {bg:true,shadow:false}],
    ['简约斜体', {italic:true,bold:false,shadow:false}],
  ]
  const base = {size:42,color:'#ffffff',bold:true,italic:false,shadow:true,bg:false,opacity:100}
  const targets = () => current()?.track===2 ? clipSelection.targets() : []
  const all = () => clipSelection.all(2)
  function apply(index) {
    const group = targets()
    if (!group.length) return addText(index)
    if (project.tracks[2].lock) return toast('请先解锁字幕轨道')
    edit(()=>{
      for (const c of group) Object.assign(c,base,presets[index][1])
    })
  }
  function panel(container,library) {
    const num = current()?.track===2 ? clipSelection.count : 0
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
    if (cancel) cancel.onclick = clipSelection.clear
    for (const b of box.querySelectorAll('[data-look]')) b.onclick = () => apply(+b.dataset.look)
  }
  return {
    style: index=>({...base,...presets[index][1]}),
    targets,all,panel,
  }
})()
