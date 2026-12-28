'use strict'
// Selection is transient. The primary clip remains available to single-clip tools.
const clipSelection = (() => {
  let ids = new Set(), anchor = null
  function single(c) {
    anchor = c?.id || null
    ids = new Set(anchor ? [anchor] : [])
  }
  function syncSelection() {
    const c = current()
    if (!c || !ids.has(c.id)) return single(c)
    if (ids.size<2) return
    ids = new Set(project.clips.filter(item=>ids.has(item.id) && !locked(item)).map(item=>item.id))
    if (!ids.has(selected)) selected = [...ids].at(-1) || null
    if (!ids.has(anchor)) anchor = selected
  }
  function targets() {
    return project.clips.filter(c=>ids.has(c.id))
  }
  function refresh() {
    pause()
    propTab = 0
    inspector()
    buttons()
    if (tab>=2) renderLibrary()
    for (const el of $$('.clip')) el.classList.toggle('selected',ids.has(el.dataset.id))
  }
  function pick(c,e) {
    const primary = current()
    if (primary && (isText(primary.track)!==isText(c.track) || locked(primary))) single(null)
    const list = laneClips(c.track)
    const from = list.findIndex(item=>item.id===anchor)
    const additive = e.metaKey || e.ctrlKey
    if (e.shiftKey && from>=0) {
      const to = list.indexOf(c)
      if (!additive) ids.clear()
      for (const item of list.slice(Math.min(from,to),Math.max(from,to)+1)) ids.add(item.id)
    } else if (additive && ids.has(c.id)) {
      ids.delete(c.id)
      if (c.id===anchor) anchor = [...ids].at(-1) || null
    } else {
      if (!additive) ids.clear()
      ids.add(c.id)
      anchor = c.id
    }
    selected = ids.has(c.id) ? c.id : [...ids].at(-1) || null
    refresh()
    if (selected===c.id) seek(clamp(tAt(e.clientX),c.start,end(c)-.001))
  }
  function selectVisible(c) {
    if (selected===c.id && ids.has(c.id)) return pause()
    if (!ids.has(c.id)) single(c)
    selected = c.id
    refresh()
  }
  function all(track) {
    if (track!=null && project.tracks[track].lock) return toast('请先解锁轨道')
    const list = track==null ? project.clips.filter(c=>!isText(c.track) && !locked(c)) : laneClips(track)
    if (!list.length) return toast('没有可选的片段')
    ids = new Set(list.map(c=>c.id))
    if (!ids.has(selected)) selected = (list.find(c=>c.start<=now && now<end(c)) || list[0]).id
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

  // Drag as one rigid selection. Resolve overlaps for the whole set before
  // updating any clip, so an obstacle on one lane cannot desync other lanes.
  function moveGroup(e,primary) {
    const clips = targets()
    if (clips.some(locked)) return
    const before = snapshot()
    const elements = new Map($$('.lane .clip').map(el=>[el.dataset.id,el]))
    const members = clips.map(c=>({c,start:c.start,stop:end(c),track:c.track,el:elements.get(c.id)}))
    const lanes = project.tracks.map((_,i)=>laneClips(i).filter(c=>!ids.has(c.id)))
    const first = Math.min(...members.map(m=>m.start))
    const origin = primary.start, track = primary.track
    const sameLane = members.every(m=>m.track===track)
    const sorted = members.slice().sort((a,b)=>a.start-b.start)
    let moved = false, lastShift = 0, lastTrack = track

    // If the pointer lands in a blocked range, find its nearest free edge.
    function resolve(delta,to,dir) {
      const order = dir>0 ? sorted : reversed
      while (delta>=-first) {
        const prev = delta
        for (const m of order) {
          const obstacles = lanes[sameLane ? to : m.track]
          let lo = 0, hi = obstacles.length
          while (lo<hi) {
            const mid = (lo+hi)>>1
            if (end(obstacles[mid])<=round(m.start+delta)) lo=mid+1
            else hi=mid
          }
          const other = obstacles[lo]
          if (other && other.start<round(m.stop+delta))
            delta = round(dir>0 ? end(other)-m.start : other.start-m.stop)
        }
        if (delta===prev) return delta
      }
      return -Infinity
    }
    const reversed = sorted.slice().reverse()
    drag(e,v=>{
      const dx = v.clientX-e.clientX
      if (!moved && Math.hypot(dx,v.clientY-e.clientY)<3) return
      moved = true
      let to = track
      if (sameLane) {
        const lane = $$('.lane').find(el=>{
          const r = el.getBoundingClientRect()
          return !el.hidden && v.clientY>=r.top && v.clientY<=r.bottom
        })
        const index = lane ? +lane.dataset.track : track
        if (!project.tracks[index].lock && trackKind(index)===trackKind(track)) to=index
      }
      const desired = Math.max(-first,round(snap(origin+dx/pixels,ids,primary.len)-origin))
      const right = resolve(desired,to,1)
      const left = right===desired ? right : resolve(desired,to,-1)
      const shift = desired-left<=right-desired ? left : right
      if (shift===lastShift && to===lastTrack) return
      lastShift = shift
      lastTrack = to
      trackFocus.set(to)
      for (const m of members) {
        m.c.start = round(m.start+shift)
        m.c.track = sameLane ? to : m.track
        if (m.el) positionClip(m.el,m.c)
      }
      filmstrips()
      waveforms.refresh()
      sync()
    },()=>{
      if (!moved) {
        if (!primary.group) single(primary)
        selected = primary.id
        refresh()
        seek(clamp(tAt(e.clientX),primary.start,end(primary)-.001))
      } else if (lastShift || lastTrack!==track) {
        checkpoint(before)
        now = Math.min(now,duration())
        timeline()
        if (tab===4 || tab===2) renderLibrary()
        inspector()
        buttons()
        sync()
        save()
      }
    })
  }

  function remove(forceRipple=false) {
    const clips = targets()
    if (!clips.length || clips.some(locked)) return
    const tracks = new Set(clips.map(c=>c.track))
    edit(()=>{
      for (const track of tracks) {
        if (!forceRipple && (isText(track) || !project.rippleDelete)) continue
        // Close each deleted run against the previous survivor. Unrelated gaps
        // farther downstream retain their original duration.
        let tail = 0, shift = 0, gap = false
        for (const c of laneClips(track)) {
          if (ids.has(c.id)) {
            if (isText(track)) shift += c.len
            else gap = true
            continue
          }
          if (gap) {
            shift = c.start-tail
            gap = false
          }
          c.start = round(c.start-shift)
          tail = end(c)
        }
      }
      if (forceRipple) now = Math.min(...clips.map(c=>c.start))
      project.clips = project.clips.filter(c=>!ids.has(c.id))
      selected = null
      single(null)
    })
    follow()
  }
  return {
    get count() { return ids.size },
    has:id=>ids.has(id),
    snapshot:()=>({ids:[...ids],anchor}),
    restore(value) {
      ids = new Set(value?.ids)
      anchor = value?.anchor || null
    },
    single,syncSelection,targets,pick,selectVisible,all,clear,remove,moveGroup,
  }
})()
