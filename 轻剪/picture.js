'use strict'
// Preview resolution is independent of the project and export surfaces.
const picture = (()=>{
  const box=$('#pictureBox'), stage=$('#stage')
  const levels={auto:'自动',full:'原画',half:'1/2',quarter:'1/4'}
  let gesture
  function fit() {
    const k=Math.min(stage.clientWidth/canvas.width,stage.clientHeight/canvas.height)
    if (!k) return
    canvas.style.width=canvas.width*k+'px'
    canvas.style.height=canvas.height*k+'px'
  }
  new ResizeObserver(fit).observe(stage)
  function previewSize() {
    const mode=project.preview || 'auto'
    const factor={full:1,half:.5,quarter:.25}[mode]
    const size=factor ? project.size.map(n=>Math.max(2,even(n*factor))) :
      dimensions(project.ratio,project.clips.length>250 || phoneEditor.enabled ? 360:720,2048)
    $('#previewQuality').textContent=levels[mode]
    $('#previewQuality').title='预览 '+size.join(' × ')+'，不影响导出'
    return size
  }
  function quality(anchor) {
    menu(anchor,Object.entries(levels).map(([id,label])=>[id===(project.preview || 'auto')?'check':'ratio',
      label+' 预览',()=>{ project.preview=id; render(); save() }]))
  }
  function visual(c) {return c && isVideo(c.track) && ['image','video'].includes(source(c)?.kind)}
  function target() {
    const c=current()
    if (!visual(c) || clipSelection.count!==1 || locked(c) || project.tracks[c.track].hidden) {
      toast('请先选择一个可见且未锁定的视频或图片')
      return
    }
    pause()
    if (!active(now).includes(c)) {seek(c.start);follow()}
    else sync()
    return c
  }
  function hide(){box.hidden=true}
  function update(clips) {
    if (playing) return
    const c=current()
    if (!visual(c) || !clips.includes(c) || locked(c) || clipSelection.count!==1 || transitions.at(c,now)) return hide()
    const el=players.get(previewKey(c))
    if (!el) return hide()
    const {width:w,height:h}=canvas
    const mw=(el.videoWidth || el.naturalWidth)*(c.crop?.[2]??1)
    const mh=(el.videoHeight || el.naturalHeight)*(c.crop?.[3]??1)
    if (!mw || !mh) return hide()
    const swap=Math.abs(c.rotation%180)===90
    const k=(c.fit==='cover'?Math.max:Math.min)(w/(swap?mh:mw),h/(swap?mw:mh))*c.scale/100
    box.hidden=false
    Object.assign(box.style,{left:50+c.x+'%',top:50+c.y+'%',width:mw*k/w*100+'%',height:mh*k/h*100+'%',
      transform:'translate(-50%,-50%) rotate('+c.rotation+'deg)'})
  }
  function transform() {
    const c=target()
    if (!c) return
    if (transitions.at(c,now)) seek(c.start+c.len/2)
    toast('拖动画面移动，拖动四角缩放，拖动圆柄旋转')
  }
  box.innerHTML='<i></i><i></i><i></i><i></i><b title="旋转">↻</b>'
  box.ondblclick=()=>crop()
  box.onpointerdown=e=>{
    if (e.button || !e.isPrimary || timelineDragging || playing || busy || exporting) return
    const c=current()
    if (!visual(c) || locked(c)) return
    e.preventDefault()
    document.activeElement?.blur()
    const action=e.target.tagName
    const before=snapshot(), orig={x:c.x,y:c.y,scale:c.scale,rotation:c.rotation}
    const rect=canvas.getBoundingClientRect()
    const cx=rect.left+rect.width*(.5+c.x/100), cy=rect.top+rect.height*(.5+c.y/100)
    const angle=p=>Math.atan2(p.clientY-cy,p.clientX-cx)*180/Math.PI
    const distance=p=>Math.hypot(p.clientY-cy,p.clientX-cx)
    const state=gesture={pointer:e.pointerId}
    const align=x=>Math.abs(x)<.8?0:Math.round(clamp(x,-150,150)*10)/10
    drag(e,p=>{
      if (state.cancelled) return
      const dx=p.clientX-e.clientX, dy=p.clientY-e.clientY
      if (!state.moved && Math.hypot(dx,dy)<3) return
      state.moved=true
      if (action==='B') c.rotation=Math.round((orig.rotation+angle(p)-angle(e))%360)
      else if (action==='I') c.scale=clamp(Math.round(orig.scale*distance(p)/Math.max(1,distance(e))),1,300)
      else {
        c.x=align(orig.x+dx*100/rect.width)
        c.y=align(orig.y+dy*100/rect.height)
        box.parentElement.classList.toggle('guideX',c.x===0)
        box.parentElement.classList.toggle('guideY',c.y===0)
      }
      paint()
    },()=>{
      gesture=null
      box.parentElement.classList.remove('guideX','guideY')
      if (state.cancelled) Object.assign(c,orig)
      else if (state.moved) {checkpoint(before);save();buttons()}
      inspector()
      paint()
    })
  }
  function cancel() {
    if (!gesture) return
    gesture.cancelled=true
    if (box.hasPointerCapture(gesture.pointer)) box.releasePointerCapture(gesture.pointer)
  }
  box.onpointercancel=cancel
  document.addEventListener('keydown',e=>{
    if (gesture && e.key==='Escape') {e.stopImmediatePropagation();cancel()}
  },true)

  // Decode from the source, never from the reduced-resolution preview or its handles.
  async function read(c,time) {
    const m=source(c), el=mediaElement(m)
    try {
      await ready(el,m.kind==='video'?'loadeddata':'load')
      if (m.kind==='video') {
        const t=mediaTime(el,(m.videoStart||0)+clamp(c.offset+(time-c.start)*c.speed,0,m.len-.001))
        if (Math.abs(el.currentTime-t)>.0001) {el.currentTime=t;await ready(el,'seeked')}
      }
      const image=document.createElement('canvas')
      image.width=el.videoWidth || el.naturalWidth
      image.height=el.videoHeight || el.naturalHeight
      image.getContext('2d').drawImage(el,0,0)
      return image
    } finally {el.removeAttribute('src');el.load?.()}
  }
  async function work(fn) {
    if (busy || exporting || importing || timelineDragging) return
    pause()
    busy=true
    try {await fn()} catch (err) {toast(err.message || '读取画面失败，请检查素材')}
    finally {busy=false}
  }
  const encode=(canvas,type='image/png')=>new Promise((resolve,reject)=>
    canvas.toBlob(blob=>blob?resolve(blob):reject(Error('无法生成图片，请检查画面尺寸')),type,.96))
  function snapshotImage(jpg=false) {
    return work(async()=>{
      const t=now, clips=active(t).filter(c=>isText(c.track)||visual(c))
      if (!clips.length) return toast('播放头处没有画面')
      const frames=new Map(), edges=new Map()
      for (const c of clips) if (visual(c)) {
        frames.set(c,await read(c,t))
        const fx=transitions.at(c,t)
        if (fx && !['black','white'].includes(fx.type)) edges.set(fx.other,await read(fx.other,fx.hold))
      }
      const image=document.createElement('canvas')
      ;[image.width,image.height]=project.size
      compose(image,clips,c=>frames.get(c),t,fx=>edges.get(fx.other))
      const link=document.createElement('a')
      link.href=URL.createObjectURL(await encode(image,jpg?'image/jpeg':'image/png'))
      link.download=project.name+'-'+timecode(t,true).replaceAll(':','-')+(jpg?'.jpg':'.png')
      link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),60000)
    })
  }
  function freeze() {
    const c=target()
    if (!c || source(c).kind!=='video') return toast('请选择要定格的视频')
    if (c.group) return toast('请先取消组合再插入定格')
    return work(async()=>{
      const t=clamp(round(nearestFrame(now)),c.start,end(c))
      const at=t-c.start<frameDuration/2?c.start:end(c)-t<frameDuration/2?end(c):t
      const image=await read(c,Math.min(at,end(c)-.001))
      const file=new File([await encode(image)],'定格-'+timecode(t,true).replaceAll(':','-')+'.png',{type:'image/png'})
      const m=await loadFile(file,true,'import')
      if (!project.clips.includes(c) || locked(c)) return URL.revokeObjectURL(m.url)
      media.set(m.id,m)
      project.assetIds.unshift(m.id)
      edit(()=>{
        const hold={...c,id:uid(),mid:m.id,start:at,len:2,offset:0,speed:1,fadeIn:0,fadeOut:0}
        delete hold.detached
        delete hold.take
        delete hold.transition
        const lane=laneClips(c.track)
        const next=lane.find(o=>o.start===end(c))
        let tail=hold
        if (at>c.start && at<end(c)) {
          tail={...c,id:uid(),start:at,len:round(end(c)-at),offset:round(c.offset+(at-c.start)*c.speed),fadeIn:0}
          delete tail.transition
          c.len=round(at-c.start)
          c.fadeOut=0
          fitFades(c)
          fitFades(tail)
          project.clips.push(tail)
          lane.push(tail)
        } else if (at===c.start) {
          if (c.transition) hold.transition=c.transition
          delete c.transition
          tail=c
        }
        if (next?.transition?.from===c.id) next.transition.from=tail.id
        for (const item of lane) if (item.start>=at) item.start=round(item.start+hold.len)
        project.clips.push(hold)
        now=at
        selected=hold.id
        propTab=0
      })
      follow()
      toast('已插入 2 秒定格，仅后移本轨片段')
    })
  }
  function crop() {
    const c=target()
    if (!c) return
    return work(async()=>{
      const image=await read(c,now)
      if (!project.clips.includes(c) || locked(c)) return
      let rect=c.crop?.slice() || [0,0,1,1]
      modal('自由裁剪','<div id="cropStage"><div id="cropBox"><i></i><i></i><i></i><i></i></div></div>'+
        '<div class="row cropTools"><span>拖动四角裁剪，拖动框内移动</span><div class="spacer"></div><button id="resetCrop">重置</button></div>',
        '应用裁剪',()=>edit(()=>{c.crop=rect[2]===1 && rect[3]===1?undefined:rect}))
      const holder=$('#cropStage'), area=$('#cropBox')
      const scale=Math.min(440/image.width,(innerWidth-86)/image.width,innerHeight*.5/image.height)
      holder.style.width=Math.round(image.width*scale)+'px'
      holder.style.height=Math.round(image.height*scale)+'px'
      holder.prepend(image)
      const draw=()=>Object.assign(area.style,{left:rect[0]*100+'%',top:rect[1]*100+'%',width:rect[2]*100+'%',height:rect[3]*100+'%'})
      draw()
      $('#resetCrop').onclick=()=>{rect=[0,0,1,1];draw()}
      area.onpointerdown=e=>{
        if (e.button || !e.isPrimary) return
        e.preventDefault()
        const [x,y,w,h]=rect, n=[...area.children].indexOf(e.target)
        const bounds=holder.getBoundingClientRect()
        drag(e,p=>{
          const dx=(p.clientX-e.clientX)/bounds.width, dy=(p.clientY-e.clientY)/bounds.height
          if (n<0) rect=[clamp(x+dx,0,1-w),clamp(y+dy,0,1-h),w,h]
          else {
            const left=n%2?x:clamp(x+dx,0,x+w-.02), top=n>=2?y:clamp(y+dy,0,y+h-.02)
            rect=[left,top,(n%2?clamp(x+w+dx,x+.02,1):x+w)-left,(n>=2?clamp(y+h+dy,y+.02,1):y+h)-top]
          }
          draw()
        })
      }
    })
  }
  function tools(anchor) {
    menu(anchor,[['maximize','画面变换',transform],['ratio','自由裁剪',crop],['film','插入 2 秒定格',freeze],
      ['image','保存当前帧 PNG',()=>snapshotImage()],['image','保存当前帧 JPG',()=>snapshotImage(true)]])
  }
  $('#previewQuality').onclick=()=>quality($('#previewQuality'))
  $('#frameTools').onclick=()=>tools($('#frameTools'))
  return {previewSize,fit,quality,tools,hide,update,crop,freeze,transform}
})()
