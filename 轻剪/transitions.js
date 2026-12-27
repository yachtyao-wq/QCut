'use strict'
// Transitions are attached to a specific pair. They never change media or audio timing.
const transitions = (() => {
  const types = new Map([
    ['mix','交叉叠化'], ['black','淡入黑场'], ['white','闪白'],
    ['left','向左推移'], ['right','向右推移'], ['up','向上推移'],
    ['wipe','横向擦除'], ['open','中间展开'], ['circle','圆形展开'],
  ])
  const valid = fx => fx && types.has(fx.type) && Number.isFinite(fx.seconds) && fx.seconds>0 && fx.seconds<=3
  const visual = c => c && isVideo(c.track) && ['image','video'].includes(source(c)?.kind)
  const joined = (a,b) => a.track===b.track && Math.abs(end(a)-b.start)<1e-6
  function cuts() {
    const pairs = []
    for (const track of trackIds('video')) {
      const lane = laneClips(track)
      for (let i=1;i<lane.length;i++) {
        const a = lane[i-1], b = lane[i]
        if (visual(a) && visual(b) && joined(a,b)) pairs.push({a,b})
      }
    }
    return pairs
  }
  const limit = ({a,b}) => Math.min(3,a.len,b.len)
  const effect = ({a,b}) => b.transition?.from===a.id && valid(b.transition) ? b.transition : null
  const length = pair => Math.min(limit(pair),effect(pair)?.seconds || .6)
  function restore(raw, clips) {
    const ids = new Map(raw.map((c,i)=>[c.id,clips[i].id]))
    raw.forEach((c,i)=>{
      const fx = c.transition
      if (clips[i].mid!==null && valid(fx) && typeof fx.from==='string' && ids.has(fx.from))
        clips[i].transition = {from:ids.get(fx.from),type:fx.type,seconds:fx.seconds}
    })
  }

  let edges = new WeakMap(), chosenId
  let indexed = []
  function markers(scrolling=false) {
    if (!scrolling) {
      edges = new WeakMap()
      indexed = cuts()
    }
    for (const el of $$('.cutMarker')) el.remove()
    for (const pair of indexed) {
      const {a,b} = pair, fx = effect(pair)
      if (fx && !scrolling) {
        for (const c of [a,b]) {
          if (!edges.has(c)) edges.set(c,[])
          edges.get(c).push(pair)
        }
      }
      if ((!fx && tab!==4) || !inTimelineWindow(xAt(b.start))) continue
      const el = document.createElement('button')
      el.className = 'cutMarker'+(fx?' applied':'')
      el.dataset.cut = b.id
      if (tab===4 && chosenId===b.id) el.setAttribute('aria-current','true')
      el.title = fx ? types.get(fx.type)+' · '+round(length(pair))+' 秒，点击编辑' : '添加转场'
      el.setAttribute('aria-label',el.title)
      el.style.left = xAt(b.start)+'px'
      el.innerHTML = icon(fx?'between-vertical-start':'plus')
      el.disabled = locked(b)
      el.onpointerdown = e=>e.stopPropagation()
      el.onclick = ()=>choose(b)
      $('.lane[data-track="'+b.track+'"]').append(el)
    }
  }
  function choose(b) {
    pause()
    tab = 4
    trackFocus.set(b.track)
    selected = b.id
    clipSelection.single(b)
    propTab = 0
    now = b.start
    render()
    phoneEditor.show('library')
    follow()
  }
  // A short clip may participate at both ends. Each end uses at most half.
  function at(c,t,lead=0) {
    const pairs = edges.get(c)
    if (!pairs) return
    for (const pair of pairs) {
      const {a,b} = pair
      const fx = effect(pair)
      if (!fx || !joined(a,b)) continue
      const len = length(pair)
      const progress = (t-b.start)/len+.5
      if (progress < -lead/len || progress>=1) continue
      const other = c===a ? b : a
      const hold = c===a ? b.start : end(a)-Math.min(.001,a.len/2)
      return {type:fx.type,progress,other,hold,a,b}
    }
  }
  // Independent silent edge frames keep the main decoder and its audio clock untouched.
  const cache = new Map()
  function dispose(el) {
    el.onload = el.onloadedmetadata = el.onloadeddata = el.onseeked = el.onerror = null
    el.removeAttribute('src')
    el.load?.()
  }
  function clear() {
    for (const item of cache.values()) dispose(item.el)
    cache.clear()
    indexed=[]
    chosenId = undefined
    buffer = null
  }
  function still(fx) {
    const c = fx.other, m = source(c)
    const key = c.track+'-'+(c===fx.a?'out':'in')
    const time = (m.videoStart || 0)+clamp(c.offset+(fx.hold-c.start)*c.speed,0,m.len-.001)
    let item = cache.get(key)
    if (!item || item.url!==m.url) {
      if (item) dispose(item.el)
      const el = mediaElement(m)
      item = {url:m.url,el}
      cache.set(key,item)
      el.muted = true
      el.onload = el.onloadedmetadata = el.onloadeddata = el.onseeked = ()=>{
        if (project && !playing && cache.get(key)===item) paint()
      }
      el.onerror = ()=>toast('转场画面读取失败，请检查素材')
    }
    const el = item.el
    // Browsers may round a seek to a sample boundary. Request a given
    // target once, even when the reported playback time differs slightly.
    if (m.kind==='video' && el.readyState>=1 && !el.seeking && item.requested!==time) {
      const target = mediaTime(el,time)
      item.requested = time
      if (Math.abs(el.currentTime-target)>.0001) el.currentTime = target
    }
    return el
  }
  function ready(clips,t) {
    let complete = true
    for (const c of clips) {
      const fx = at(c,t,playing ? 2 : 0)
      if (!fx || fx.type==='black' || fx.type==='white') continue
      const frames = [still(fx)]
      if (playing && c===fx.a)
        frames.push(still({...fx,other:c,hold:end(c)-Math.min(.001,c.len/2)}))
      // Starting preview just before the cut? Buffer before starting audio.
      if (fx.progress<0 && !(paintedFrame===-1 && fx.b.start-t<=.5+length(fx)/2)) continue
      if (frames.some(el=>!el.error && (el.seeking || el.readyState<2 || el.complete===false)))
        complete = false
    }
    return complete
  }
  let buffer
  function composite(ctx,w,h,fx,draw) {
    const {a,b,type,progress:p} = fx
    const k = p*p*(3-2*p)
    if (type==='black' || type==='white') {
      draw(ctx,p<.5?a:b)
      ctx.save()
      ctx.globalAlpha = 1-Math.abs(2*k-1)
      ctx.fillStyle = type==='black'?'#000':'#fff'
      ctx.fillRect(0,0,w,h)
      ctx.restore()
    } else if (type==='mix') {
      // Blend complete composites so transparent or letterboxed V2 clips reveal V1.
      buffer ??= document.createElement('canvas')
      if (buffer.width!==ctx.canvas.width) buffer.width = ctx.canvas.width
      if (buffer.height!==ctx.canvas.height) buffer.height = ctx.canvas.height
      const second = buffer.getContext('2d')
      second.drawImage(ctx.canvas,0,0)
      second.save()
      second.setTransform(ctx.getTransform())
      draw(second,b)
      second.restore()
      draw(ctx,a)
      ctx.save()
      ctx.resetTransform()
      ctx.globalAlpha = k
      ctx.drawImage(buffer,0,0)
      ctx.restore()
    } else if (['left','right','up'].includes(type)) {
      const dx = type==='up'?0:Math.round(w)*(type==='left'?-1:1)
      const dy = type==='up'?-Math.round(h):0
      for (const c of [a,b]) {
        ctx.save()
        ctx.translate(Math.round(dx*k)-(c===b?dx:0),Math.round(dy*k)-(c===b?dy:0))
        ctx.beginPath()
        ctx.rect(0,0,w,h)
        ctx.clip()
        draw(ctx,c)
        ctx.restore()
      }
    } else {
      // Draw complementary regions of the two clips, even for transparent images.
      for (const c of [a,b]) {
        ctx.save()
        ctx.beginPath()
        if (c===a) ctx.rect(0,0,w,h)
        if (type==='circle') {
          const radius = Math.hypot(w,h)*k/2
          ctx.moveTo(w/2+radius,h/2)
          ctx.arc(w/2,h/2,radius,0,Math.PI*2)
        }
        else ctx.rect(type==='open'?w*(1-k)/2:0,0,w*k,h)
        ctx.clip('evenodd')
        draw(ctx,c)
        ctx.restore()
      }
    }
  }

  function panel(onlyIfChanged=false) {
    const pairs = cuts()
    const near = pairs.filter(p=>p.b.track===trackFocus.index)
    const options = near.length?near:pairs
    const pair = options.reduce((best,p)=>
      !best || Math.abs(p.b.start-now)<Math.abs(best.b.start-now)?p:best,null)
    if (onlyIfChanged && chosenId===pair?.b.id) return
    chosenId = pair?.b.id
    for (const el of $$('.cutMarker[aria-current]')) el.removeAttribute('aria-current')
    if (pair) $('.cutMarker[data-cut="'+CSS.escape(chosenId)+'"]')?.setAttribute('aria-current','true')
    const covered = pair && active(pair.b.start).some(c=>isVideo(c.track) && c.track>pair.b.track)
    const fx = pair && effect(pair)
    const disabled = !pair || locked(pair.b)
    const max = pair ? limit(pair) : 3
    const secs = pair ? length(pair) : .6
    const label = p=>trackName(p.b.track)+' · '+timecode(p.b.start,true)+'　'+source(p.a).name+' → '+source(p.b).name
    lib.innerHTML = `<div class="transitionPanel">
      <label>片段接缝<select id="cutSelect" ${pair?'':'disabled'}>
        ${pairs.map((p,i)=>'<option value="'+i+'" '+(pair===p?'selected':'')+'>'+esc(label(p))+'</option>').join('') || '<option>暂无相邻片段</option>'}
      </select></label>
      <div class="row cutTime"><label for="cutSeconds">时长</label>
        <input id="cutSeconds" type="range" min="${Math.min(.1,max)}" max="${max}" step="0.01" value="${secs}" ${disabled?'disabled':''}>
        <output>${+secs.toFixed(2)} 秒</output></div>
      ${covered?'<div class="cutHint">上层画面可能遮住此处转场，可暂时隐藏上层视频轨查看。</div>':''}
      <div class="cutTiles">${Array.from(types,([id,name])=>
        `<button data-effect="${id}" aria-pressed="${fx?.type===id}" ${disabled?'disabled':''}>
          <canvas width="200" height="112"></canvas><span>${name}</span></button>`).join('')}</div>
      <div class="row cutActions"><button id="cutPreview" ${!fx || project.tracks[pair.b.track].hidden?'disabled':''}>${icon('play')}预览转场</button>
        <button id="cutRemove" ${!fx || disabled?'disabled':''}>${icon('trash-2')}移除</button></div>
      <p class="hint">${!pair?'把两段视频或图片首尾相接放到 V1 或 V2，即可添加转场。':
        disabled?'请先解锁该轨道。':project.tracks[pair.b.track].hidden?'轨道已隐藏，请先显示轨道再预览。':
        '点击时间线上的接缝选择位置，再点模板应用。转场不改变片段时长和声音。'}</p>
    </div>`
    const slider = $('#cutSeconds')
    rangeFill(slider)
    slider.oninput = ()=>$('.cutTime output').textContent = +slider.value+' 秒'
    $('#cutSelect').onchange = e=>choose(pairs[+e.target.value].b)
    function apply(type) {
      if (disabled || locked(pair.b) || !project.clips.includes(pair.b) || !joined(pair.a,pair.b)) return
      edit(()=>{
        selected = pair.b.id
        clipSelection.single(pair.b)
        propTab = 0
        now = pair.b.start
        if (type) pair.b.transition = {type,from:pair.a.id,seconds:Math.min(max,+slider.value)}
        else delete pair.b.transition
      })
      follow()
    }
    slider.onchange = ()=>{ if (fx) apply(fx.type) }
    $('#cutRemove').onclick = ()=>apply(null)
    $('#cutPreview').onclick = ()=>{
      seek(Math.max(pair.a.start,pair.b.start-length(pair)/2-.4),false)
      follow()
      toggle(Math.min(end(pair.b),pair.b.start+length(pair)/2+.4))
    }
    for (const el of $$('.cutTiles button')) {
      const type = el.dataset.effect
      el.onclick = ()=>apply(type)
      tile(el,type)
    }
  }
  const photos = ['waves','sunset'].map(id=>{
    const img = new Image()
    img.src = assetURL(id+'.jpg')
    return img
  })
  function tile(el,type) {
    const ctx = el.querySelector('canvas').getContext('2d')
    const show = progress=>{
      if (!photos.every(img=>img.naturalWidth)) return
      ctx.fillStyle='#10161e'
      ctx.fillRect(0,0,200,112)
      composite(ctx,200,112,{type,progress,a:photos[0],b:photos[1]},(ctx,img)=>ctx.drawImage(img,0,0,200,112))
    }
    const reset = ()=>show(['black','white'].includes(type) ? .33 : .48)
    if (photos.every(img=>img.naturalWidth)) reset()
    else Promise.all(photos.map(img=>img.decode())).then(reset).catch(()=>{})
    let animation
    el.onpointerenter = ()=>{
      if (el.disabled || matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const start = performance.now()
      const loop = time=>{
        if (!el.isConnected) return
        show(clamp(((time-start)%1600-200)/1100,0,1))
        animation = requestAnimationFrame(loop)
      }
      animation = requestAnimationFrame(loop)
    }
    el.onpointerleave = ()=>{ cancelAnimationFrame(animation); reset() }
  }
  return {at,still,ready,clear,composite,markers,panel,restore}
})()
