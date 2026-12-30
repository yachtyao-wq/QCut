'use strict'
// Preserve the five legacy lane IDs. Additional lanes carry their own type.
const legacyKinds = ['video','video','text','audio','audio']
function trackKind(i,p=project) { return legacyKinds[i] || p?.tracks[i]?.kind }
const isAudio = (i,p)=>trackKind(i,p)==='audio'
const isText = (i,p)=>trackKind(i,p)==='text'
const isVideo = (i,p)=>trackKind(i,p)==='video'
const trackIds = kind=>project.tracks.map((_,i)=>i).filter(i=>trackKind(i)===kind)
const trackName = i=>{
  const kind = trackKind(i), n = trackIds(kind).indexOf(i)+1
  return i===2 ? '字幕' : ({video:'V',audio:'A',text:'T'})[kind]+n
}
const layerOrder = (a,b)=>Number(isText(a.track))-Number(isText(b.track)) || a.track-b.track
const captionTrack = ()=>isText(trackFocus.index) ? trackFocus.index : 2
const showA2 = ()=>project.tracks[4].pinned || project.clips.some(c=>c.track===4)

const studio = (()=>{
  let clipboard, loop, layoutKey
  const clear = ()=>{
    clipboard = loop = layoutKey = null
    mountedClips.clear()
    viewport.scrollTop=0
    strip.style.removeProperty('--vertical')
  }
  function layout() {
    const order = [...trackIds('text').reverse(),...trackIds('video').reverse(),
      ...trackIds('audio').filter(i=>i!==4 || showA2())]
    const key = order.map(i=>i+trackKind(i)).join()
    if (layoutKey!==key) {
      layoutKey = key
      const existing = new Map($$('.lane').map(l=>[+l.dataset.track,l]))
      for (const [i,lane] of existing) if (i>=project.tracks.length) lane.remove()
      for (const i of order) {
        const lane = existing.get(i) || document.createElement('div')
        lane.className='lane'
        lane.dataset.track=i
        lane.dataset.kind=trackKind(i)
        lane.ondragover=lane.ondragleave=lane.ondrop=null
        bindLane(lane)
        strip.insertBefore(lane,$('#annotations'))
      }
      const expanded = project.tracks.length>5
      $('#tracks').classList.toggle('manyTracks',expanded)
      const rows = expanded ? 'var(--ruler) '+order.map(i=>isText(i)?'34px':isAudio(i)?'50px':'62px').join(' ') : ''
      for (const el of [strip,$('#headers')]) el.style.gridTemplateRows=rows
    }
    return order
  }
  function addTrack(kind) {
    if (project.tracks.length>=128) return toast('已达到 128 条轨道')
    const id = kind==='audio' && !showA2() ? 4 : project.tracks.length
    edit(()=>{
      if (id===4) project.tracks[4].pinned=true
      else project.tracks.push({kind})
      selected=null
      clipSelection.single(null)
      trackFocus.set(id)
    })
    const lane = $('.lane[data-track="'+id+'"]')
    viewport.scrollTop = Math.max(0,lane.offsetTop-viewport.clientHeight/2)
    toast('已添加 '+trackName(id))
  }
  function removeTrack(i) {
    if (i<4 || !project.tracks[i] || project.tracks[i].lock || laneClips(i).length)
      return toast('只能移除未锁定的空扩展轨道')
    edit(()=>{
      if (i===4) project.tracks[4].pinned=false
      else {
        project.tracks.splice(i,1)
        for (const c of project.clips) if (c.track>i) c.track--
      }
      trackFocus.set(null)
      clipboard=null
    })
  }
  function trackMenu(anchor,i=trackFocus.index) {
    const items = [['video','添加视频轨',()=>addTrack('video')],['audio-lines','添加音频轨',()=>addTrack('audio')],
      ['captions','添加字幕轨',()=>addTrack('text')],
      ['between-vertical-start','视频轨道时码对齐',()=>timecodeAlignment.open()]]
    if (i>=4 && project.tracks[i]) items.push(['trash-2','移除空轨道 '+trackName(i),()=>removeTrack(i)])
    menu(anchor,items)
  }
  function select(clips,primary=clips[0]) {
    selected=primary?.id || null
    clipSelection.restore({ids:clips.map(c=>c.id),anchor:selected})
    propTab=0
  }
  function pickGroup(c) {
    const members=project.clips.filter(v=>v.group===c.group)
    if (members.some(locked)) { toast('组合中包含锁定片段'); return false }
    select(members,c)
    for (const el of $$('.clip')) el.classList.toggle('selected',clipSelection.has(el.dataset.id))
    buttons()
    inspector()
    return true
  }
  function grouped() {
    const clips=clipSelection.targets()
    return !!clips[0]?.group && clips.every(c=>c.group===clips[0].group)
  }
  function group(remove=false) {
    const clips=clipSelection.targets()
    if (!remove && clips.length<2) return toast('请先选择至少两个片段')
    const old=new Set(clips.map(c=>c.group).filter(Boolean))
    const members=project.clips.filter(c=>old.has(c.group) || clipSelection.has(c.id))
    if (members.some(locked)) return toast('请先解锁组合中的轨道')
    if (remove && !old.size) return toast('请先选择一个组合')
    edit(()=>{
      const id=uid()
      for (const c of members) {
        if (remove) delete c.group
        else c.group=id
      }
      if (!remove) select(members,current())
    })
    toast(remove?'已取消组合':'已组合，按住 Alt 可单独选择')
  }
  function copy(cut=false) {
    const clips=clipSelection.targets()
    if (!clips.length || (cut && clips.some(locked))) return toast('请先选择可编辑的片段')
    clipboard={owner:project,clips:structuredClone(clips),kinds:clips.map(c=>trackKind(c.track))}
    if (cut) clipSelection.remove()
    toast((cut?'已剪切 ':'已复制 ')+clips.length+' 个片段')
  }
  function paste() {
    if (!clipboard || clipboard.owner!==project) return toast('请先在当前工程复制或剪切片段')
    const {clips,kinds}=clipboard
    const first=Math.min(...clips.map(c=>c.start)), dest=trackFocus.index
    const redirect=dest!=null && clips.every(c=>c.track===clips[0].track) && trackKind(dest)===kinds[0]
    const ids=new Map(clips.map(c=>[c.id,uid()])), groups=new Map()
    const copies=structuredClone(clips)
    const counts=new Map()
    for (const c of copies) if (c.group) counts.set(c.group,(counts.get(c.group)||0)+1)
    for (const [i,c] of copies.entries()) {
      if (redirect) c.track=dest
      if (trackKind(c.track)!==kinds[i] || locked(c) || (c.mid && !media.has(c.mid)))
        return toast('请检查目标轨道、锁定状态和素材')
      c.id=ids.get(c.id)
      c.start=round(now+c.start-first)
      if (counts.get(c.group)===1) delete c.group
      if (c.group) {
        if (!groups.has(c.group)) groups.set(c.group,uid())
        c.group=groups.get(c.group)
      }
      if (ids.has(c.transition?.from)) c.transition.from=ids.get(c.transition.from)
      else delete c.transition
    }
    // Move the entire pasted block to the first common gap. Never overwrite existing edits.
    const lanes=new Map([...new Set(copies.map(c=>c.track))].map(i=>[i,laneClips(i)]))
    let shift=0, prior
    do {
      prior=shift
      for (const c of copies) {
        for (const o of lanes.get(c.track)) {
          if (o.start>=round(end(c)+shift)) break
          if (end(o)>round(c.start+shift)) shift=round(end(o)-c.start)
        }
      }
    } while (shift>prior)
    edit(()=>{
      for (const c of copies) c.start=round(c.start+shift)
      project.clips.push(...copies)
      select(copies)
      now=round(now+shift)
    })
    follow()
    if (shift) toast('播放头处已占用，已粘贴到后方空位')
  }
  function clipItems() {
    return [['files','复制选中片段',()=>copy()],['scissors','剪切选中片段',()=>copy(true)],
      ['copy-plus','粘贴到播放头',paste],['layout-grid',grouped()?'取消组合':'组合片段',()=>group(grouped())]]
  }
  function range() {
    const {in:a,out:b}=project.range || {}
    if (a>=0 && b>a && b<=duration()+1e-7) return [a,b]
  }
  function setPoint(key,t=now) {
    const time=clamp(round(nearestFrame(t)),0,duration())
    if ((key==='in' && time>=duration()) || (key==='out' && time<=0)) return toast('请将入点设在片尾之前，出点设在片头之后')
    checkpoint()
    const r=project.range ||= {}
    r[key]=time
    if (r.in>=r.out) delete r[key==='in'?'out':'in']
    annotations()
    buttons()
    save()
  }
  function clearRange() { edit(()=>project.range={}) }
  function playRange(repeat=false) {
    const r=range()
    if (!r) return toast('请先设置入点和出点')
    seek(r[0])
    loop=repeat?r:null
    toggle(r[1])
  }
  function repeatAt(t) {
    if (!loop || loop[1]!==t) return false
    const r=loop
    seek(r[0])
    loop=r
    toggle(r[1])
    return true
  }
  function ranges(anchor) {
    const r=range()
    const items=[['step-forward','设置入点  I',()=>setPoint('in')],['step-back','设置出点  O',()=>setPoint('out')]]
    if (r) items.push(['play','预览选区 · '+timecode(r[1]-r[0],true),()=>playRange()],
      ['rotate-cw','循环播放选区',()=>playRange(true)],['upload','导出选区',()=>exportDialog()])
    items.push(['x','清除区间',clearRange])
    menu(anchor,items)
  }
  function mark(time=now) {
    if (!duration()) return
    checkpoint()
    const marks=project.marks ||= []
    marks.push({time:round(time),name:'标记 '+(marks.length+1)})
    marks.sort((a,b)=>a.time-b.time)
    annotations()
    buttons()
    save()
    toast('已标记 '+timecode(time,true))
  }
  function marks() {
    const list=project.marks || []
    modal('时间标记','<div id="markList"></div><p>点击时间码定位，修改名称后按回车保存。</p>')
    const box=$('#markList')
    if (!list.length) box.textContent='按 M 在播放头位置添加标记'
    for (const m of list) {
      const row=document.createElement('div')
      row.className='row'
      row.innerHTML='<button>'+timecode(m.time,true)+'</button><input maxlength="80" aria-label="标记名称"><button title="删除标记">'+icon('trash-2')+'</button>'
      const input=row.querySelector('input')
      input.value=m.name
      input.onchange=()=>edit(()=>m.name=input.value.trim() || '标记')
      input.onkeydown=e=>{if(e.key==='Enter') input.blur()}
      row.firstChild.onclick=()=>{dialog.close();seek(m.time);follow()}
      row.lastChild.onclick=()=>{edit(()=>list.splice(list.indexOf(m),1));row.remove()}
      box.append(row)
    }
  }
  function annotations() {
    const layer=$('#annotations'), r=range(), points=project.range || {}
    layer.replaceChildren()
    if (r) {
      const shade=document.createElement('div')
      shade.className='rangeShade'
      shade.style.left=xAt(r[0])+'px'
      shade.style.width=(r[1]-r[0])*pixels+'px'
      layer.append(shade)
    }
    for (const [key,label] of [['in','I'],['out','O']]) {
      if (points[key]==null || points[key]>duration()) continue
      const el=document.createElement('button')
      el.className='rangePin '+key
      el.textContent=label
      el.title=(key==='in'?'入点 ':'出点 ')+timecode(points[key],true)
      el.style.left=xAt(points[key])+'px'
      el.onpointerdown=e=>{
        e.stopPropagation()
        pause()
        let t=points[key]
        drag(e,p=>{
          const edge=key==='in'?0:(points.in??0)+frameDuration
          const max=key==='in'?(points.out??duration())-frameDuration:duration()
          t=clamp(nearestFrame(tAt(p.clientX)),edge,max)
          el.style.left=xAt(t)+'px'
        },()=>{if (t!==points[key]) setPoint(key,t)})
      }
      layer.append(el)
    }
    const span=duration()
    for (const m of project.marks || []) {
      if (m.time>span) continue
      const el=document.createElement('button')
      el.className='timeMark'
      el.title=m.name+' · '+timecode(m.time,true)
      el.style.left=xAt(m.time)+'px'
      el.onpointerdown=e=>e.stopPropagation()
      el.onclick=()=>{seek(m.time);follow()}
      layer.append(el)
    }
    $('#rangeTools').classList.toggle('active',!!r)
    $('#export').title=r?'默认导出选中区间 · '+timecode(r[1]-r[0],true):'导出完整时间线'
    $('#rangeTools').textContent=r?'区间 '+timecode(r[1]-r[0],true).replace(/^00:/,''):'区间'
    $('#rangeTools').title=r?'区间 '+timecode(r[0],true)+' – '+timecode(r[1],true):'设置入点 I、出点 O'
  }
  function recent(seconds,cut=false) {
    const id=liveCapture.track
    const recorded=project.clips.filter(c=>isVideo(c.track) && (id==null || id===c.track) &&
      (liveCapture.active ? c.take===liveCapture.take : c.take || recordings.isSegment(media.get(c.mid) || {})))
    if (liveCapture.active && (!recorded.length || id==null)) return toast('请等待完整分段进入时间线，素材库模式请先添加片段')
    const tail=recorded.length ? Math.max(...recorded.map(end)) : duration()
    if (!tail) return toast('请先添加素材')
    const last=recorded.find(c=>end(c)===tail)
    let earliest=0
    if (last?.take) {
      earliest=last.start
      for (const c of laneClips(last.track).reverse()) {
        if (c.take===last.take && end(c)===earliest) earliest=c.start
      }
    }
    const start=Math.max(earliest,round(tail-seconds))
    if (cut) edit(()=>project.range={in:start,out:tail})
    seek(start)
    follow()
    if (!cut && seconds) toggle(tail)
    if (cut) toast('已选最近 '+timecode(tail-start,true)+'，可预览或导出区间')
  }
  function replay(anchor) {
    menu(anchor,[['step-forward','回到最新可剪辑位置',()=>recent(0)],
      ...[10,30,60].map(n=>['play','回看 '+n+' 秒',()=>recent(n)]),
      ...[10,30,60].map(n=>['scissors','截取最近 '+n+' 秒',()=>recent(n,true)])])
  }
  function keyboard(e) {
    if (e.target.closest('input:not([type=range]),textarea,select,[contenteditable]') || timelineDragging) return false
    const k=e.key.toLowerCase(), cmd=e.metaKey || e.ctrlKey
    const fn=cmd ? {c:()=>copy(),x:()=>copy(true),v:paste,g:()=>group(e.shiftKey)}[k] :
      e.altKey ? (e.code==='KeyX'?clearRange:null) : {i:()=>setPoint('in'),o:()=>setPoint('out'),m:()=>mark(),
        arrowup:()=>jump(-1),arrowdown:()=>jump(1)}[k]
    if (!fn) return false
    e.preventDefault()
    if (!e.repeat) fn()
    return true
  }
  function jump(dir) {
    const lane=trackFocus.index
    const list=lane==null?project.clips:laneClips(lane)
    const times=list.flatMap(c=>[c.start,end(c)]).filter(t=>(t-now)*dir>1e-6)
    seek(dir<0?Math.max(0,...times):Math.min(duration(),...times))
    follow()
  }
  const actions=[
    ['plus','轨道管理',trackMenu],['between-vertical-start','选区与导出',ranges],
    ['list','时间标记',a=>menu(a,[['plus','添加标记  M',()=>mark()],['list','标记列表',marks]])],
    ['rotate-ccw','回看与截取',replay],['files','剪切、复制与组合',a=>menu(a,clipItems())],
  ]
  ;['trackTools','rangeTools','markTools','recentTools','clipTools'].forEach((id,i)=>{
    const el=$('#'+id)
    el.onclick=()=>actions[i][2](el)
  })
  const mobileItems=()=>actions.map(([n,t,f])=>[n,t,()=>f($('#editMenu'))])
  return {clear,layout,addTrack,trackMenu,grouped,group,pickGroup,clipItems,range,annotations,recent,
    keyboard,mobileItems,repeatAt,stopLoop(){loop=null}}
})()
