'use strict'
const $ = (s) => document.querySelector(s),
  $$ = (s) => Array.from(document.querySelectorAll(s))
const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
const icon = (n, cls = '') =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[n]}</svg>`
$$('[data-icon]').forEach((e) => (e.outerHTML = icon(e.dataset.icon)))
const uid = () => Math.random().toString(36).slice(2, 11)
const clamp = (v, l, r) => Math.max(l, Math.min(r, v)),
  round = (n) => Math.round(n * 1e9) / 1e9
const pad = (n) => String(n).padStart(2, '0')
// Timeline and export share the same frame grid. Store persisted times in seconds.
let frameRate = 25, frameDuration = 1 / 25
const frameTime = n => n / frameRate
const nominalFPS = () => Math.round(frameRate)
const frameCount = seconds => Math.ceil(seconds * frameRate - 1e-6)
const nearestFrame = seconds => frameTime(Math.round(seconds * frameRate))
const frameIndex = seconds => Math.floor(seconds * frameRate + 1e-6)
function timecode(t, frames = false) {
  const rate = nominalFPS()
  const f = Math.round(t * frameRate)
  const s = frames ? Math.floor(f / rate) : Math.floor(t)
  return (
    (frames || s >= 3600 ? pad(Math.floor(s / 3600)) + ':' : '') +
    pad(Math.floor(s / 60) % 60) +
    ':' +
    pad(s % 60) +
    (frames ? ':' + String(f % rate).padStart(rate > 100 ? 3 : 2, '0') : '')
  )
}
function rangeFill(e) {
  e.style.setProperty('--percent', ((+e.value - e.min) / (e.max - e.min)) * 100 + '%')
}
document.addEventListener('input', (e) => {
  if (e.target.type === 'range') rangeFill(e.target)
})
const pop = $('#popup'),
  dialog = $('dialog')
let toastTimer
function toast(t) {
  clearTimeout(toastTimer)
  $('#toast').textContent = t
  $('#toast').hidden = false
  toastTimer = setTimeout(() => ($('#toast').hidden = true), 2600)
}
function menu(anchor, items) {
  const r = anchor.getBoundingClientRect()
  pop.innerHTML = items
    .map(([n, t, , cls]) => `<button class="${cls || ''}">${icon(n)}${esc(t)}</button>`)
    .join('')
  pop.hidden = false
  pop.style.left = clamp(r.left, 6, innerWidth - pop.offsetWidth - 6) + 'px'
  const y = r.bottom + pop.offsetHeight + 6 > innerHeight ? r.top - pop.offsetHeight - 4 : r.bottom + 5
  pop.style.top = Math.max(5, Math.min(y, innerHeight - pop.offsetHeight - 5)) + 'px'
  Array.from(pop.children).forEach(
    (b, i) =>
      (b.onclick = () => {
        pop.hidden = true
        items[i][2]()
      }),
  )
}
document.addEventListener('pointerdown', (e) => {
  if (!pop.contains(e.target)) pop.hidden = true
})
function modal(title, body, ok, action) {
  pause()
  dialog.innerHTML = `<div class="row"><h2>${esc(title)}</h2><div class="spacer"></div><button class="close" title="关闭">${icon('x')}</button></div>${body}
  ${ok ? `<div class="row actions"><button class="secondary">取消</button><button class="primary">${ok}</button></div>` : ''}`
  if (!dialog.open) dialog.showModal()
  $('.close').onclick = () => dialog.close()
  if (ok) {
    $('.actions .secondary').onclick = () => dialog.close()
    $('.actions .primary').onclick = () => {
      if (action() !== false) dialog.close()
    }
  }
}
dialog.onclose = () => {
  if (!dialog.open) dialog.innerHTML = ''
}
dialog.onclick = (e) => {
  const r = dialog.getBoundingClientRect()
  if (
    !exporting &&
    e.target === dialog &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  )
    dialog.close()
}
$('#keys').onclick = () =>
  modal(
    '快捷键',
    [
      ['播放 / 暂停', '空格'],
      ['上一帧 / 下一帧', '← / →　或　, / .'],
      ['后退 / 前进 10 帧', 'Shift + ← / →'],
      ['选中片段左移 / 右移 1 帧', '⌥ / Alt + ← / →'],
      ['放大 / 缩小时间线', '+ / −'],
      ['逐帧放大 / 返回原比例', 'F'],
      ['适应整个项目', '0'],
      ['跳到开头 / 结尾', 'Home / End'],
      ['分割片段', 'S'],
      ['添加字幕', 'T'],
      ['片段多选 / 同轨连选', '⌘ / Ctrl 点选 · Shift 连选'],
      ['全选当前轨道', '⌘ / Ctrl + A'],
      ['全选音视频片段', '⌘ / Ctrl + Shift + A'],
      ['删除片段', 'Delete'],
      ['复制副本', '⌘ / Ctrl + D'],
      ['复制 / 剪切 / 粘贴', '⌘ / Ctrl + C / X / V'],
      ['组合 / 取消组合', '⌘ / Ctrl + G / Shift + G'],
      ['入点 / 出点 / 清除区间','I / O / Alt + X'],
      ['添加时间标记','M'],
      ['上一剪辑点 / 下一剪辑点','↑ / ↓'],
      ['撤销', '⌘ / Ctrl + Z'],
      ['重做', '⌘ / Ctrl + Shift + Z'],
      ['保存工程文件', '⌘ / Ctrl + S'],
      ['导入素材', '⌘ / Ctrl + I'],
    ]
      .map(([a, b]) => `<div class="row">${a}<div class="spacer"></div><kbd>${b}</kbd></div>`)
      .join('') + '<p>时间线为 ' + project.fps + ' 帧/秒。按住 ⌘ 或 Ctrl 滚动可围绕鼠标位置缩放。拖动片段的左右边缘可裁剪。</p>',
  )

const media = new Map(),
  players = new Map(),
  historyBack = [],
  historyNext = []
let project,
  selected,
  now = 0,
  playing = false,
  muted = false,
  tab = 0,
  propTab = 0,
  listMode = false,
  snapping = true,
  db,
  saving,
  exporting = false
// An audio-only clip refers to the same File as its source video.
const source = (c) => {
  const m = media.get(c?.mid)
  return m && c.audioOnly ? { ...m, kind: 'audio', thumb: null, strip: null } : m
},
  current = () => project.clips.find((c) => c.id === selected)
const end = (c) => round(c.start + c.len),
  duration = () => Math.max(0, ...project.clips.map(end))
const locked = (c) => project.tracks[c.track].lock
const sample = [
  ['waves', '海浪拍岸', 12],
  ['cliff', '海岸悬崖', 6],
  ['road', '沿海公路', 8],
  ['shore', '蓝色海湾', 9],
  ['rocks', '浪花与礁石', 9],
  ['sunset', '海边日落', 14],
]
const assetURL = (file) => window.bundled?.[file] || 'assets/' + file
function initSample() {
  for (const [id, name, len] of sample)
    media.set(id, {
      id,
      name: name + '.mp4',
      len,
      kind: 'video',
      url: assetURL(id + '.mp4'),
      thumb: assetURL(id + '.jpg'),
      strip: assetURL(id + '-strip.jpg'),
      count: len,
      sample: true,
    })
}
const defaultCaptionPosition = Object.freeze({ x: 0, y: 34 })
function clip(mid, track, start, len, text) {
  return {
    id: uid(),
    mid,
    track,
    start,
    len,
    offset: 0,
    scale: 100,
    fit: 'contain',
    x: 0,
    y: 0,
    rotation: 0,
    opacity: 100,
    flipX: false,
    flipY: false,
    volume: 100,
    fadeIn: 0,
    fadeOut: 0,
    speed: 1,
    blend: 'source-over',
    filter: 0,
    brightness: 100,
    contrast: 100,
    saturation: 100,
    ...(mid === null
      ? {
          text,
          size: 42,
          ...defaultCaptionPosition,
          color: '#ffffff',
          bold: true,
          italic: false,
          shadow: true,
          bg: false,
          font: 'sans-serif',
        }
      : {}),
  }
}
// Fade durations are timeline seconds. Keep both ramps inside the clip.
function fitFades(c, input = c) {
  const a = Math.max(0, input.fadeIn ?? 0)
  const b = Math.max(0, input.fadeOut ?? 0)
  if (round(a + b) > c.len) {
    c.fadeIn = round(c.len * a / (a + b))
    c.fadeOut = round(c.len - c.fadeIn)
  } else {
    c.fadeIn = a
    c.fadeOut = b
  }
}
function clipGain(c, t) {
  const level = c.volume / 100 * 10 ** ((c.gainDb || 0)/20)
  if (c.fadeIn && t < c.start + c.fadeIn)
    return level * clamp((t - c.start) / c.fadeIn, 0, 1)
  if (c.fadeOut && t > end(c) - c.fadeOut)
    return level * clamp((end(c) - t) / c.fadeOut, 0, 1)
  return level
}
function fadeShape(c) {
  const left = c.fadeIn * 100 / c.len, right = 100 - c.fadeOut * 100 / c.len
  return '0,' + (c.fadeIn ? 28 : 2) + ' ' + left + ',2 ' + right + ',2 100,' + (c.fadeOut ? 28 : 2)
}
function drawFades(el, c) {
  if (!el) return
  let curve = el.querySelector('.fadeCurve')
  if (c.detached || (!c.fadeIn && !c.fadeOut)) {
    curve?.remove()
    return
  }
  if (!curve) {
    el.insertAdjacentHTML('afterbegin', '<svg class="fadeCurve" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polyline vector-effect="non-scaling-stroke"/></svg>')
    curve = el.querySelector('.fadeCurve')
  }
  curve.firstChild.setAttribute('points', fadeShape(c))
}
function blank(name, demo = false) {
  const clips = demo
    ? [
        clip('waves', 0, 0, 8),
        clip('shore', 0, 8, 7),
        clip('sunset', 0, 15, 9),
        clip('cliff', 1, 5.6, 4.2),
        clip('road', 1, 12.8, 4.6),
        clip(null, 2, 0.8, 4.4, '听见海的声音'),
        clip(null, 2, 8.4, 4.6, '沿着海岸线出发'),
        clip(null, 2, 17.4, 5, '等一场橘色的日落'),
      ]
    : []
  return {
    id: uid(),
    name,
    clips,
    tracks: [{}, {}, {}, {}, {}],
    ratio: '16:9',
    fps: 25,
    size: [1920, 1080],
    autoMatch: !demo,
    rippleDelete: false,
    captionPosition: { ...defaultCaptionPosition },
    demo,
    assetIds: demo ? sample.map((s) => s[0]) : [],
    pos: demo ? 3.2 : 0,
  }
}
function request(req) {
  return new Promise((res, rej) => {
    req.onsuccess = () => res(req.result)
    req.onerror = () => rej(req.error)
  })
}
function store(name, mode = 'readonly') {
  return db.transaction(name, mode).objectStore(name)
}
function snapshot() {
  const { clips, tracks, ratio, size, fps, autoMatch, captionPosition } = project
  return structuredClone({ clips, tracks, ratio, size, fps, autoMatch, captionPosition, selected, now, marks:project.marks, range:project.range, selection: clipSelection.snapshot() })
}
function checkpoint(s = snapshot()) {
  historyBack.push(s)
  if (historyBack.length > 80) historyBack.shift()
  historyNext.length = 0
}
function travel(from, to) {
  if (!from.length) return
  pause()
  to.push(snapshot())
  const s = from.pop()
  selected = s.selected
  clipSelection.restore(s.selection)
  now = s.now
  propTab = 0
  Object.assign(project, { clips: s.clips, tracks: s.tracks, ratio: s.ratio, size: s.size, fps: s.fps, autoMatch: s.autoMatch,
    marks:s.marks, range:s.range, captionPosition: s.captionPosition })
  render()
  save()
}
$('#undo').onclick = () => travel(historyBack, historyNext)
$('#redo').onclick = () => travel(historyNext, historyBack)
function edit(fn) {
  pause()
  checkpoint()
  fn()
  now = Math.min(now, duration())
  render()
  save()
}
function buttons() {
  trackFocus.refresh()
  const video = current()
  const multi = clipSelection.count > 1
  $('#separate').disabled = multi || !video || locked(video) || source(video)?.kind !== 'video' || !!video.detached
  $('#undo').disabled = !historyBack.length
  $('#redo').disabled = !historyNext.length
  $('#delete').disabled = !video || locked(video)
  $('#delete').title = multi ? '删除所选 ' + clipSelection.count + ' 个片段' : '删除片段 (Delete)'
  $('#copy').disabled = multi || !video || locked(video)
  $('#split').disabled = multi
  $('#export').disabled = $('#play').disabled = !duration()
  $('#emptyPreview').hidden = !!project.clips.length
}
function render() {
  sound.checkTrack()
  clipSelection.syncSelection()
  trackFocus.refresh()
  $('#name').textContent = project.name
  document.title = project.name + ' · 央视频轻剪'
  frameRate = exactFPS(project.fps)
  frameDuration = round(1 / frameRate)
  $('#settings').textContent = '工程设置 · ' + project.fps + ' fps'
  $('#settings').title = project.size.join(' × ') + ' · 工程设置'
  $('#aspect span').textContent = project.ratio
  const [w, h] = picture.previewSize()
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w
    canvas.height = h
  }
  picture.fit()
  renderLibrary()
  inspector()
  timeline()
  buttons()
  sync()
}
function sizeFor(side) {
  return dimensions(project.ratio, side)
}
$('#aspect').onclick = () => aspectMenu($('#aspect'))
function aspectMenu(anchor) {
  menu(
    anchor,
    [...ratios.map((r) => [
      r === project.ratio ? 'check' : 'ratio',
      r,
      () => edit(() => setFormat(r, project.fps, dimensions(r, Math.min(...project.size)))),
    ]), ['ratio', '自定义画幅…', () => projectSettings(true)]],
  )
}

// Canvas compositing is shared by preview and export.
const canvas = $('canvas')
const filters = [
  ['原图', 'none'],
  ['清透', 'saturate(1.25) brightness(1.08)'],
  ['暖阳', 'sepia(.28) saturate(1.35)'],
  ['胶片', 'sepia(.25) contrast(1.24)'],
  ['黑白', 'grayscale(1)'],
  ['褪色', 'contrast(.8) saturate(.7) brightness(1.12)'],
]
function active(t) {
  const at = Math.min(t, Math.max(0, duration() - 0.0001))
  return project.clips
    .filter((c) => !project.tracks[c.track].hidden && c.start <= at + 1e-8 && at + 1e-8 < end(c))
    .sort(layerOrder)
}
function drawCaption(ctx, c, w, h) {
  const size = (c.size * Math.min(w, h)) / 720
  ctx.font = `${c.italic ? 'italic' : ''} ${c.bold ? 600 : 400} ${size}px ${captionFonts.stack(c.font)}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.letterSpacing = size * 0.085 + 'px'
  const lines = []
  for (const para of c.text.split('\n')) {
    let line = ''
    for (const char of para) {
      if (ctx.measureText(line + char).width > w * 0.91 && line) {
        lines.push(line)
        line = ''
      }
      line += char
    }
    lines.push(line)
  }
  const lineH = size * 1.4
  let maxWidth = 0
  lines.forEach((str, i) => {
    const y = (i - (lines.length - 1) / 2) * lineH
    const width = c.bg || ctx.canvas===canvas ? ctx.measureText(str).width + size * 0.6 : 0
    maxWidth = Math.max(maxWidth,width)
    if (c.bg) {
      ctx.fillStyle = '#000a'
      ctx.fillRect(-width / 2, y - lineH / 2, width, lineH)
    }
    if (c.shadow) {
      ctx.shadowColor = '#000d'
      ctx.shadowBlur = size * 0.15
      ctx.shadowOffsetY = size * 0.06
    }
    ctx.fillStyle = c.color
    ctx.fillText(str, 0, y)
    ctx.shadowColor = 'transparent'
  })
  if (ctx.canvas===canvas && c.opacity>0 && (c.bg || c.text.trim()) && !locked(c)) {
    const t = ctx.getTransform(), height = lines.length*lineH
    return {c,w,h,x:t.e,y:t.f,width:Math.abs(t.a)*maxWidth+Math.abs(t.c)*height,
      height:Math.abs(t.b)*maxWidth+Math.abs(t.d)*height}
  }
}
function compose(target, clips, getElement, t = now, getEdge = transitions.still) {
  const ctx = target.getContext('2d')
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, target.width, target.height)
  // Keep the same project framing for custom output sizes of another aspect.
  const aspect = aspectValue(project.ratio)
  let w = target.width, h = target.height
  let captionBox
  ctx.save()
  if (!validSize([w,h], project.ratio)) {
    w = Math.min(w, h*aspect)
    h = w/aspect
    ctx.translate((target.width-w)/2, (target.height-h)/2)
    ctx.beginPath()
    ctx.rect(0,0,w,h)
    ctx.clip()
  }
  function draw(ctx,c,el) {
    if (!isText(c.track) && (!el || el.tagName === 'AUDIO' || el.readyState < 2 || el.complete === false))
      return
    ctx.save()
    const pos = target===canvas && isText(c.track) ? captionDrag.position(c) : c
    ctx.translate(w * (0.5 + pos.x / 100), h * (0.5 + pos.y / 100))
    ctx.rotate((c.rotation * Math.PI) / 180)
    ctx.scale(((c.flipX ? -1 : 1) * c.scale) / 100, ((c.flipY ? -1 : 1) * c.scale) / 100)
    ctx.globalAlpha = c.opacity / 100
    if (isText(c.track)) {
      const box = drawCaption(ctx,c,w,h)
      if (box && captionBox?.c.id!==selected) captionBox=box
    }
    else {
      const sw = el.videoWidth || el.naturalWidth || el.width, sh = el.videoHeight || el.naturalHeight || el.height
      const [sx0,sy0,cw,ch] = c.crop || [0,0,1,1]
      const mw = sw*cw, mh = sh*ch
      const swapped = Math.abs(c.rotation % 180) === 90
      const sx = w / (swapped ? mh : mw), sy = h / (swapped ? mw : mh)
      const cover = Math.max(sx, sy)
      const k = c.fit === 'cover' ? cover : Math.min(sx, sy)
      if (c.fit === 'blur' && mw && mh && Math.abs(sx - sy) > 1e-6) {
        ctx.save()
        ctx.filter = 'blur(' + Math.max(4, Math.round(Math.min(w, h) / 36)) + 'px) brightness(0.72)'
        const b = cover * 1.22
        ctx.drawImage(el,sw*sx0,sh*sy0,mw,mh, -mw*b/2, -mh*b/2, mw*b, mh*b)
        ctx.restore()
      }
      ctx.globalCompositeOperation = c.blend
      const filter = filters[c.filter][1]
      if (c.brightness !== 100 || c.saturation !== 100 || c.contrast !== 100 || c.filter)
        ctx.filter = `${c.filter ? filter : ''} brightness(${c.brightness}%) saturate(${c.saturation}%) contrast(${c.contrast}%)`
      if (mw && mh) ctx.drawImage(el,sw*sx0,sh*sy0,mw,mh, (-mw * k) / 2, (-mh * k) / 2, mw * k, mh * k)
    }
    ctx.restore()
  }
  for (const c of clips) {
    const fx = transitions.at(c,t)
    if (!fx) draw(ctx,c,getElement(c))
    else transitions.composite(ctx,w,h,fx,(context,item)=>
      draw(context,item,item===c ? getElement(c) : getEdge(fx)))
  }
  ctx.restore()
  return captionBox
}
function mediaElement(m) {
  const el = document.createElement(m.kind === 'image' ? 'img' : m.kind)
  el.playsInline = true
  el.preload = 'auto'
  el.src = m.url
  return el
}
// The MP4 track's first PTS + length can exceed the browser's playable
// duration. Seeking past the end repeatedly prevents seeked from settling.
function mediaTime(el,t) {
  return Number.isFinite(el.duration) ? clamp(t,0,Math.max(0,el.duration-.001)) : Math.max(0,t)
}
const playerKey = c => c.mid + '-' + c.track + (c.audioOnly ? '-audio' : '')
// Compile the playback order once per edit, not once per animation frame.
// Each cut into a different part of the same file can warm a second decoder.
// A straight split keeps its decoder, even when gain or effects change.
let previewPlan = null
function continuousCut(prev,c) {
  return prev.mid===c.mid && Math.abs(end(prev)-c.start)<1e-6 &&
    Math.abs(prev.offset+prev.len*prev.speed-c.offset)<1e-5
}
function preparePreview() {
  const slots = new Map(), latest = new Map()
  const list = project.clips.filter(c=>!project.tracks[c.track].hidden && end(c)>now)
    .sort((a,b)=>a.start-b.start)
  for (const c of list) {
    if (!c.mid || media.get(c.mid)?.kind==='image') continue
    const key = playerKey(c), prev = latest.get(key)
    // Appending a live segment must not swap the decoder currently on screen.
    let alternate = previewPlan?.slots.has(c)
    if (prev) alternate = continuousCut(prev,c) ? slots.has(prev) : !slots.has(prev)
    if (alternate) slots.set(c,key+'-alternate')
    latest.set(key,c)
  }
  previewPlan = {list,slots,window:[],next:0,count:project.clips.length,span:duration(),at:-1}
}
function previewKey(c) {
  return recordings.run(c)?.key || previewPlan?.slots.get(c) || playerKey(c)
}
function previewDuration() {
  return previewPlan?.count===project.clips.length ? previewPlan.span : duration()
}
function playbackWindow() {
  if (!previewPlan || previewPlan.count!==project.clips.length || now<previewPlan.at) preparePreview()
  const plan = previewPlan
  plan.at = now
  const at = Math.min(now, Math.max(0,plan.span-.0001))+1e-8
  while (plan.next<plan.list.length && plan.list[plan.next].start<=now+1.5)
    plan.window.push(plan.list[plan.next++])
  plan.window = plan.window.filter(c=>end(c)>at)
  return plan.window.filter(c=>c.start<=at).sort(layerOrder)
}
// A shared audio output keeps the audio device running when switching
// decoders. If the context is unavailable, keep native media playback.
let previewAudio
function startPreviewAudio() {
  if (!window.AudioContext) return
  try {
    previewAudio ||= new AudioContext({latencyHint:'interactive'})
    previewAudio.resume().catch(()=>{})
  } catch { /* The browser may limit the number of open audio contexts. */ }
}
function audioOutput(el,state,track) {
  if(state.gain && state.audioTrack!==track){
    state.gain.disconnect(state.out)
    state.out=sound.output(previewAudio,track)
    state.gain.connect(state.out)
    state.audioTrack=track
  }
  if (!playing || previewAudio?.state!=='running' || state.input || state.native) return
  try {
    const gain = previewAudio.createGain()
    gain.gain.value = 0
    state.input = previewAudio.createMediaElementSource(el)
    state.out=sound.output(previewAudio,track)
    state.audioTrack=track
    state.input.connect(gain).connect(state.out)
    state.gain = gain
    el.muted = false
    el.volume = 1
  } catch {
    state.native = true
  }
}
function disconnectPreview(el) {
  const state = previewState.get(el)
  state?.input?.disconnect()
  state?.gain?.disconnect()
}
const previewState = new WeakMap()
let raf, clock, lastTick, paintedFrame = -1, paintedLayers = '', waitingForCut = false
function paint(clips = active(now), edgesReady = transitions.ready(clips,now)) {
  // Leave the previous composite on screen while any visible layer is seeking.
  // An empty timeline interval, unlike a pending decode, must still paint black.
  for (const c of clips) {
    const kind = source(c)?.kind
    if (kind !== 'video' && kind !== 'image') continue
    const el = players.get(previewKey(c))
    if (!el || (!el.error && (el.seeking || el.readyState < 2 || el.complete === false))) return
  }
  if (!edgesReady) return
  const frame = frameIndex(now)
  const layers = clips.map(c => c.id).join('/')
  if (playing && frame === paintedFrame && layers === paintedLayers) return
  captionDrag.show(compose(canvas, clips, c => players.get(previewKey(c))))
  picture.update(clips)
  paintedFrame = frame
  paintedLayers = layers
}
function ensurePlayer(c, m) {
  const k = previewKey(c)
  let el = players.get(k)
  if (!el) {
    const run = recordings.run(c)
    el = run ? recordings.attach(run) : mediaElement(m)
    players.set(k, el)
    previewState.set(el, { clip: null, pending: false, driftSince: 0 })
    const ready = () => {
      if (project && players.get(k) === el && !playing) sync()
    }
    el.onloadedmetadata = el.onloadeddata = el.onload = ready
    el.onseeked = () => {
      if (!project || players.get(k) !== el) return
      const state = previewState.get(el)
      if (!playing && state.pending && active(now).includes(state.clip)) paint()
      ready()
    }
    el.onerror = () => run ? recordings.fallback(run) : toast('无法读取 ' + m.name + '，请检查视频格式')
  }
  return el
}
function sync() {
  const clips = playing ? playbackWindow() : active(now)
  if (!playing) picture.hide()
  pointer()
  if (playing) follow()
  const edgesReady = transitions.ready(clips,now)
  if (playing && !edgesReady) {
    waitingForCut ||= performance.now()
    if (performance.now()-waitingForCut>4000) {
      pause()
      toast('转场画面加载超时，请检查素材后重试')
      return
    }
  } else waitingForCut = false
  const keys = new Set(clips.map(previewKey))
  // When a detached sound still lines up, use the video's native audio clock
  // with the audio clip's controls. Independent offsets still get a decoder.
  const paired = new Map()
  for (const audio of clips) {
    if (!audio.audioOnly) continue
    const video = clips.find(v => v.detached && v.mid === audio.mid && !paired.has(v) &&
      v.speed === audio.speed && Math.abs(v.offset - audio.offset + (audio.start - v.start) * v.speed) < 0.002)
    if (video) {
      paired.set(video, audio)
      keys.delete(previewKey(audio))
    }
  }
  const upcoming = new Map()
  if (playing) {
    const queuedTracks = new Set()
    for (const c of previewPlan.window) {
      if (isText(c.track) || c.start<=now+1e-8 || queuedTracks.has(c.track)) continue
      const k = previewKey(c)
      if (keys.has(k)) continue
      queuedTracks.add(c.track)
      upcoming.set(k,c)
    }
  }
  const stamp = performance.now()
  clock = null
  for (const [k, el] of players) {
    if (keys.has(k) || recordings.retire(k)) continue
    if (el.pause && !el.paused) el.pause()
    const state = previewState.get(el)
    state.clip = null
    state.pending = false
    // Keep only a small set of idle decoders as new live segments arrive.
    if (players.size > 12 && !upcoming.has(k)) {
      players.delete(k)
      disconnectPreview(el)
      el.onloadedmetadata = el.onloadeddata = el.onseeked = el.onload = el.onerror = null
      el.removeAttribute('src')
      el.load?.()
    }
  }
  for (const c of clips) {
    const m = source(c)
    if (!m || !keys.has(previewKey(c))) continue
    const el = ensurePlayer(c, m)
    if (m.kind === 'image' || el.error) continue
    const state = previewState.get(el)
    const offset = recordings.offset(c)
    const time = clamp((now - c.start) * c.speed + c.offset, 0, m.len - 0.001) + offset - c.offset
    const target = recordings.run(c) ? time : mediaTime(el,time)
    if (waitingForCut && !el.paused) el.pause()
    if (!waitingForCut) recordings.update(c)
    const entered = !state.clip || (state.clip!==c && !recordings.run(c) && !continuousCut(state.clip,c))
    state.clip = c
    if (playing && !clock) clock = { c, el, offset }
    const sound = paired.get(c) || c
    const silent = !!(muted || sound.detached || project.tracks[sound.track].mute)
    audioOutput(el,state,sound.track)
    const gain = clipGain(sound, now)
    if (state.gain) {
      const level = sound.detached || project.tracks[sound.track].mute ? 0 : gain
      if (state.level!==level) {
        state.gain.gain.value = level
        state.level = level
      }
    } else {
      if (el.muted !== silent) el.muted = silent
      if (el.volume !== Math.min(gain,1)) el.volume = Math.min(gain,1)
    }
    if (el.playbackRate !== c.speed) el.playbackRate = c.speed
    if (el.preservesPitch) el.preservesPitch = false
    if (el.readyState < 1 || (recordings.run(c) && !el.buffered.length)) {
      state.pending = true
      continue
    }
    const error = Math.abs(el.currentTime - target)
    // Only secondary players need sustained drift correction. A decoding stall
    // must not turn into a sequence of seeks that starves the primary player.
    if (playing && clock.el !== el && !el.seeking && error > 0.16 * c.speed) {
      if (!state.driftSince) state.driftSince = stamp
    } else state.driftSince = 0
    if (!playing || entered || state.pending || (state.driftSince && stamp - state.driftSince > 350)) {
      state.pending = false
      state.driftSince = 0
      if (error > (playing && entered ? 0.025 : 0.0001)) {
        if (el.seeking) state.pending = true
        else if (playing || state.lastSeek!==target) {
          el.currentTime = target
          state.lastSeek = target
        }
      }
    }
    if (playing && !waitingForCut && el.paused && !el.ended && !state.pending) {
      state.lastSeek = undefined
      el.play().catch(e => {
        if (e.name !== 'AbortError' && playing && players.get(previewKey(c)) === el) {
          if (recordings.run(c)) return recordings.fallback(recordings.run(c))
          pause()
          toast('预览播放失败，请检查素材编码')
        }
      })
    }
    if (!playing && !el.paused) el.pause()
  }
  if (playing) {
    for (const c of upcoming.values()) {
      const m = source(c)
      if (!m) continue
      const el = ensurePlayer(c, m)
      if (m.kind!=='image') audioOutput(el,previewState.get(el),c.track)
      let offset = recordings.offset(c)
      if (!recordings.run(c)) offset = mediaTime(el,offset)
      previewState.get(el).lastSeek = undefined
      if (!el.seeking && el.readyState >= 1 && Math.abs(el.currentTime - offset) > 0.01)
        el.currentTime = offset
    }
  }
  paint(clips,edgesReady)
}
function pause() {
  if (!playing) return
  playing = false
  studio.stopLoop()
  waitingForCut = false
  previewPlan = null
  clock = null
  cancelAnimationFrame(raf)
  recordings.stop()
  framePreviews.schedule()
  for (const el of players.values()) if (!el.paused) el.pause?.()
  if (previewAudio?.state==='running') previewAudio.suspend().catch(()=>{})
  $('#play').innerHTML = icon('play')
}
function toggle(stopAt) {
  if (!duration()) return
  if (playing) {
    pause()
    sync()
    return
  }
  if (now >= duration()) seek(0)
  playing = true
  sound.reset()
  picture.hide()
  startPreviewAudio()
  recordings.start()
  paintedFrame = -1
  $('#play').innerHTML = icon('pause')
  lastTick = performance.now()
  let discarded = 0
  function refreshPlayback() {
    // A discarded video frame must not leave audio running without a UI clock.
    try {
      sync()
      discarded = 0
    }
    catch (error) {
      if (error.name==='InvalidStateError' && ++discarded<=3) {
        // An interrupted composite may have left transforms or a clip on the stack.
        canvas.getContext('2d').reset?.()
        paintedFrame = -1
      } else {
        pause()
        toast('播放中断，请检查当前片段')
        console.error(error)
      }
    }
    if (playing) raf = requestAnimationFrame(tick)
  }
  function tick() {
    const stamp = performance.now()
    const delta = (stamp - lastTick) / 1000
    lastTick = stamp
    if (waitingForCut) {
      refreshPlayback()
      return
    }
    if (clock) {
      const { c, el, offset } = clock
      // A missing picture need not mean the media clock has stopped.
      if (!el.seeking && !previewState.get(el).pending && (el.ended || el.readyState >= 1)) {
        const t = c.start + (el.currentTime - offset) / c.speed
        now = el.ended ? end(c) : clamp(t, now, end(c))
      }
    } else now = Math.min(now + delta, previewDuration())
    if (Number.isFinite(stopAt) && now>=stopAt) {
      if (studio.repeatAt(stopAt)) return
      now = stopAt
      pause()
    } else if (now >= previewDuration()) pause()
    refreshPlayback()
    if (!playing) follow()
  }
  refreshPlayback()
}
function seek(t, retarget = true) {
  sound.reset()
  pause()
  now = clamp(round(t), 0, duration())
  sync()
  if (retarget && tab===4 && !timelineDragging) transitions.panel(true)
}
$('#play').onclick = canvas.onclick = toggle
function playheadFrame(span = duration()) {
  // The end marker is exclusive, including for sources with a partial last frame.
  return now >= span ? frameCount(span) : frameIndex(now)
}
function stepFrames(count) {
  if (!duration()) return
  seek(frameTime(playheadFrame() + count))
  follow()
}
function shiftFrame(t, direction) {
  const i = Math.round(t * frameRate)
  return round(Math.abs(frameTime(i) - t) < 1e-8 ? frameTime(i + direction) : t + frameTime(direction))
}
function nudgeClip(direction) {
  if (clipSelection.count > 1) return toast('请选择单个片段进行移动')
  const c = current()
  if (!c) return toast('请先选中片段')
  if (locked(c)) return toast('轨道已锁定')
  const start = shiftFrame(c.start, direction)
  if (start < 0 || laneClips(c.track, c.id).some(other =>
      start < end(other) && round(start + c.len) > other.start))
    return toast('没有足够的空间移动一帧')
  const inside = now >= c.start && now < end(c)
  pause()
  checkpoint()
  c.start = start
  now = clamp(inside ? shiftFrame(now, direction) : now, 0, duration())
  if (tab===4 || tab===2) renderLibrary()
  timeline()
  buttons()
  sync()
  if (inside) follow()
  save()
}
$('#prev').onclick = () => stepFrames(-1)
$('#next').onclick = () => stepFrames(1)
$('#mute').onclick = () => {
  muted = !muted
  sound.listen()
  $('#mute').innerHTML = icon(muted ? 'volume-x' : 'volume-2')
  sync()
}
function updateFullscreen() {
  const expanded = document.fullscreenElement || $('#player').classList.contains('expanded')
  $('#full').innerHTML = icon(expanded ? 'minimize' : 'maximize')
  $('#full').title = expanded ? '退出全屏' : '全屏预览'
}
$('#full').onclick = async () => {
  const player = $('#player')
  if (document.fullscreenElement) return document.exitFullscreen()
  if (!player.classList.contains('expanded') && document.fullscreenEnabled && player.requestFullscreen) {
    try { await player.requestFullscreen(); return } catch { /* Fall back to filling the page. */ }
  }
  player.classList.toggle('expanded')
  updateFullscreen()
}
document.onfullscreenchange = updateFullscreen

// Media bin and timeline insertion.
const lib = $('#lib'),
  fileInput = $('#files')
const libTabs = [
  ['clapperboard', '素材'],
  ['music-2', '音频'],
  ['type', '字幕'],
  ['blend', '滤镜'],
  ['between-vertical-start', '转场'],
]
function renderLibrary() {
  $('#libNav').innerHTML = libTabs
    .map(([n, t], i) => `<button class="${tab === i ? 'active' : ''}">${icon(n)}${t}</button>`)
    .join('')
  $$('#libNav button').forEach(
    (b, i) =>
      (b.onclick = () => {
        if (tab!==i) assetSelection.clear()
        tab = i
        transitions.markers()
        lib.scrollTop = 0
        renderLibrary()
      }),
  )
  phoneEditor.highlight()
  if (tab === 2) {
    lib.innerHTML = '<button class="import">' + icon('plus') + '添加字幕</button>'
    $('.import').onclick = () => addText()
    captions.panel(lib,true)
    subtitles.mount()
    return
  }
  if (tab === 4) return transitions.panel()
  if (tab === 3) {
    const c = current(),
      m = source(c)
    const ok = m && m.kind !== 'audio' && !locked(c) && clipSelection.count===1
    lib.innerHTML = `<div class="grid">${filters.map(([name, filter], i) => `<button class="preset ${ok && c.filter === i ? 'active' : ''}" ${ok ? '' : 'disabled'}><img alt="" src="${m?.thumb || assetURL('waves.jpg')}" style="filter:${filter}"><small>${name}</small></button>`).join('')}</div><p class="hint">${ok ? '点击滤镜应用到当前片段' : '请先选中一个可编辑的视频或图片片段'}</p>`
    $$('.preset').forEach((b, i) => (b.onclick = () => edit(() => (c.filter = i))))
    return
  }
  const items = catalog.search()
  lib.innerHTML = `<button class="import">${icon('plus')}导入${tab ? '音频' : '素材'}</button>
 <div class="row libTitle"><b>${tab ? '我的音频' : '项目素材'}</b><span>${items.length}</span><div class="spacer"></div><button title="网格视图" class="${listMode ? '' : 'active'}">${icon('layout-grid')}</button><button title="列表视图" class="${listMode ? 'active' : ''}">${icon('list')}</button></div>
 <div class="grid ${listMode ? 'list' : ''}"></div>${items.length ? '' : '<div class="empty">' + icon(tab ? 'music-2' : 'folder-plus') + (phoneEditor.enabled ? '点上方按钮导入，再点素材上的 ＋ 添加到时间线' : '拖放文件到这里导入') + '</div>'}`
  $('.import').onclick = choose
  $$('.libTitle button').forEach(
    (b, i) =>
      (b.onclick = () => {
        listMode = !!i
        renderLibrary()
      }),
  )
  assetSelection.mount()
  catalog.mount()
  if(tab===1){
    $('.import').insertAdjacentHTML('afterend','<div class="qcTools"><button id="loudness">响度统一</button><button id="toggleMeter">电平表 · 显示 / 隐藏</button></div>')
    sound.trackPicker()
    $('#loudness').onclick=sound.open
    $('#toggleMeter').onclick=()=>$('#levels').hidden=!$('#levels').hidden
  }
}
function appendAssetCard(m) {
  const e = document.createElement('div')
  e.className = 'asset'
  e.draggable = true
  e.title = m.name + videoDetails(m) + ' · 单击预览，双击添加或拖动到轨道'
  e.innerHTML = `<div class="thumb">${m.thumb ? `<img src="${m.thumb}" alt="" draggable="false">` : icon('audio-lines')}
 ${icon(m.kind === 'image' ? 'image' : m.kind === 'audio' ? 'music-2' : 'video', 'kind')}
 ${m.kind !== 'image' ? `<span class="duration">${timecode(m.len)}</span>` : ''}
 <button class="preview" title="预览素材">${icon('play')}</button><button class="options" title="素材选项">${icon('ellipsis')}</button><button class="plus" title="添加到时间线">${icon('plus')}</button></div>
 <div class="assetName">${esc(m.name)}</div>`
  catalog.decorate(e,m)
  assetSelection.bind(e,m)
  e.querySelector('.plus').onclick = () => insert(m)
  e.querySelector('.options').onclick = (ev) => assetMenu(ev.currentTarget, m)
  e.oncontextmenu = (ev) => {
    ev.preventDefault()
    if (ev.ctrlKey) return
    if (assetSelection.contains(m.id)) assetSelection.contextMenu(e)
    else assetMenu(e, m)
  }
  $('.grid').append(e)
}
function previewAsset(m) {
  modal(m.name + videoDetails(m), m.kind === 'image' ? '<img alt="素材预览">' : `<${m.kind} controls autoplay></${m.kind}>`)
  const el=$('dialog img,dialog video,dialog audio')
  el.src=m.url
  const offset=catalog.offset(m)
  if(offset!=null)el.onloadedmetadata=()=>{el.currentTime=offset+(m.videoStart||0)}
}
function assetMenu(anchor, m) {
  menu(anchor, [
    ['play', '预览素材', () => previewAsset(m)],
    ['folder-plus','标签、目录与收藏',()=>catalog.manage([m])],
    ['video','在时间线定位',()=>catalog.locate(m)],
    ...(m.kind === 'video' && m.width ? [['ratio', '工程匹配此视频', () => {
      edit(() => matchSource(m))
      follow()
    }]] : []),
    ['plus', '添加到主轨道', () => insert(m, 0)],
    ['plus', '添加到叠加轨道', () => insert(m, 1)],
    ['trash-2','移除素材', () => assetSelection.remove([m]),'danger'],
  ])
}
function choose() {
  fileInput.accept = tab === 1 ? 'audio/*' : 'video/*,image/*,audio/*'
  fileInput.click()
}
fileInput.onchange = () => {
  importFiles([...fileInput.files])
  fileInput.value = ''
}
function ready(el, event) {
  return new Promise((ok, fail) => {
    const done = () => {
      clearTimeout(timer)
      el.removeEventListener(event, success)
      el.removeEventListener('error', error)
    }
    const success = () => {
      done()
      ok()
    }
    const error = () => {
      done()
      fail(new Error('无法解码素材'))
    }
    const timer = setTimeout(error, 18000)
    el.addEventListener(event, success)
    el.addEventListener('error', error)
  })
}
function thumbnail(el, width = 384) {
  const thumb = document.createElement('canvas')
  const w = el.videoWidth || el.naturalWidth,
    h = el.videoHeight || el.naturalHeight
  thumb.width = width
  thumb.height = Math.min(680, Math.round((width * h) / w))
  thumb.getContext('2d').drawImage(el, 0, 0, thumb.width, thumb.height)
  return thumb.toDataURL('image/jpeg', 0.8)
}
async function loadFile(file, cache = true, local = null) {
  const kind = file.type.split('/')[0]
  if (!['video', 'audio', 'image'].includes(kind)) throw Error('格式不支持')
  const m = { id: uid(), name: file.name, kind, file, url: URL.createObjectURL(file) }
  const el = mediaElement(m)
  const info = kind === 'video' ? inspectVideo(file) : null
  try {
    await ready(el, kind === 'image' ? 'load' : 'loadeddata')
    m.len = kind === 'image' ? 5 : round(el.duration)
    if (!Number.isFinite(m.len) || m.len <= 0) throw Error('时长无效')
    if (kind === 'video') {
      Object.assign(m, await info, { width: el.videoWidth, height: el.videoHeight })
      if (!m.width || !m.height) throw Error('视频画面无法解码')
      // Container duration can include an audio tail shorter than one frame.
      if (m.videoLength > 0 && (recordings.isSegment(file) ||
          Math.abs(m.videoLength - m.len) < 1 / exactFPS(m.fps)))
        m.len = round(m.videoLength)
      el.currentTime = (m.videoStart || 0) + Math.min(0.15, m.len / 2)
      await ready(el, 'seeked')
    }
    if (kind !== 'audio') m.thumb = thumbnail(el)
    // Stop the thumbnail decoder before caching a large original in IndexedDB.
    if (el.load) {
      el.removeAttribute('src')
      el.load()
    }
    if (local==='import' && disk?.folder) {
      try {
        const {key,handle} = await copyImported(disk.folder,m)
        m.local = key
        m.file = await handle.getFile()
        URL.revokeObjectURL(m.url)
        m.url = URL.createObjectURL(m.file)
      } catch { throw Error('无法保存到工程文件夹，请检查磁盘空间，点击「保存工程」授权后重试') }
    } else if (local==='recording') m.local = local
    if (db && cache) {
      const { url, ...record } = m
      const transaction = db.transaction('media', 'readwrite')
      await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve
        transaction.onabort = () => reject(transaction.error)
        transaction.objectStore('media').put(record)
      })
    }
    return m
  } catch (e) {
    const decodeFailed = info && (!el.videoWidth || el.error) && !m.thumb
    el.removeAttribute('src')
    el.load?.()
    URL.revokeObjectURL(m.url)
    if (decodeFailed) {
      const metadata = await info
      throw Error((metadata.codec || '此视频') + ' 无法解码画面，请转为 H.264 MP4 后导入')
    }
    throw e
  }
}
let importing = false
async function importFiles(files, track, position) {
  if (isAudio(track) && files.some(f => !f.type.startsWith('audio/'))) return toast('请将视频放到 V1 或 V2 后分离音频')
  if (importing || exporting) return toast('请等待当前操作完成')
  importing = true
  const dest = project
  let added = 0,
    errors = []
  for (const f of files) {
    try {
      toast('正在导入 ' + f.name)
      const m = await loadFile(f,true,'import')
      if (project !== dest) {
        URL.revokeObjectURL(m.url)
        break
      }
      media.set(m.id, m)
      project.assetIds.unshift(m.id)
      if (project.autoMatch && m.kind === 'video') {
        matchSource(m)
        render()
      }
      added++
      tab = m.kind === 'audio' ? 1 : 0
      if (track != null) {
        insert(m, track, position)
        position += m.len
      }
      renderLibrary()
      lib.scrollTop = 0
      save()
    } catch (e) {
      errors.push(f.name + ' · ' + (e.name === 'QuotaExceededError' ? '本机存储空间不足' : e.message))
      console.warn(e)
    }
  }
  importing = false
  if (errors.length && !dialog.open)
    modal('素材无法导入', errors.map(msg => '<p>' + esc(msg) + '</p>').join(''))
  else toast(errors.length ? errors[0] : `已导入 ${added} 个素材${track == null ? '，可拖到时间线' : ''}`)
}
document.ondragover = (e) => e.preventDefault()
document.ondrop = (e) => {
  e.preventDefault()
  if (project && !busy && !dialog.open && e.dataTransfer.files.length) importFiles([...e.dataTransfer.files])
}
lib.ondragover = () => lib.classList.add('over')
lib.ondragleave = lib.ondrop = () => lib.classList.remove('over')
function laneClips(track, ignore) {
  return project.clips.filter((c) => c.track === track && c.id !== ignore).sort((a, b) => a.start - b.start)
}
function freeStart(track, t, len, ignore) {
  for (const c of laneClips(track, ignore)) {
    if (round(t + len) <= c.start) break
    if (t < end(c)) t = end(c)
  }
  return round(t)
}
function appendTime(track) {
  return Math.max(0, ...laneClips(track).map(end))
}
function insert(m, track = m.kind === 'audio' ? 3 : 0, t = appendTime(track)) {
  if (isAudio(track) && m.kind !== 'audio') return toast('音轨仅接收音频，请将视频放到 V1 或 V2 后分离音频')
  if (project.tracks[track].lock) return toast('请先解锁轨道')
  const start = freeStart(track, t, m.len)
  const c = clip(m.id, track, start, m.len)
  addClip(c)
  if (start !== t) toast('该位置已有片段，已放到后面的空位')
}
function addClip(c) {
  edit(() => {
    project.clips.push(c)
    selected = c.id
    propTab = 0
    now = c.start
    if (project.clips.length === 1 || (+zoom.value === 0 && duration() > fitDuration)) fitScale()
  })
  phoneEditor.show(isText(c.track) ? 'inspector' : 'timeline')
  follow()
}
function addText(i = 0) {
  const track = captionTrack()
  if (project.tracks[track].lock || project.tracks[track].hidden) return toast('请先解锁并显示字幕轨道')
  const inside = laneClips(track).find((c) => c.start <= now && now < end(c))
  const start = inside ? end(inside) : now
  const next = laneClips(track).find((c) => c.start >= start)
  const tail = duration() - start
  const len = round(Math.min(3, next ? next.start - start : 3, tail >= frameDuration ? tail : 3))
  if (len < frameDuration) return toast('此处没有空位，请移动播放头')
  const c = clip(null, track, start, len, '输入字幕')
  Object.assign(c, captions.style(i), project.captionPosition)
  addClip(c)
  const text = $('#inspector textarea')
  text?.select()
  if (phoneEditor.enabled) text?.scrollIntoView({block:'nearest'})
}
$('#addText').onclick = () => addText()
$('#copy').onclick = () => {
  const c = current()
  if (!c || locked(c)) return
  const copy = { ...c, id: uid(), start: freeStart(c.track, end(c), c.len) }
  delete copy.group
  delete copy.transition
  addClip(copy)
}
$('#delete').onclick = () => clipSelection.remove()
$('#rippleDelete').onclick = () => {
  project.rippleDelete = !project.rippleDelete
  $('#rippleDelete').setAttribute('aria-pressed',String(project.rippleDelete))
  toast(project.rippleDelete ? '删除后自动吸附，仅影响所删片段所在的音视频轨' : '删除后保留空隙')
  save()
}
$('#split').onclick = () => {
  const inside = (c) => c && !locked(c) && now - c.start + 1e-8 >= frameDuration &&
    end(c) - now + 1e-8 >= frameDuration
  const c = inside(current())
    ? current()
    : active(now)
        .filter((c) => !isText(c.track))
        .reverse()
        .find(inside)
  if (!c) return toast('请将播放头移到要分割的片段中间')
  edit(() => {
    const t = round(now),
      other = {
        ...c,
        id: uid(),
        start: t,
        len: round(end(c) - t),
        offset: round(c.offset + (t - c.start) * c.speed),
      }
    delete other.transition
    for (const next of project.clips) {
      if (next.transition?.from===c.id) next.transition.from = other.id
    }
    c.len = round(t - c.start)
    // Only the outer boundaries get a fade. Do not fade twice at the cut.
    c.fadeOut = other.fadeIn = 0
    fitFades(c)
    fitFades(other)
    project.clips.push(other)
    selected = other.id
    propTab = 0
  })
}

// Inspector. Inputs share one undo point per gesture.
function inspector() {
  const panel = $('#inspector'),
    c = current()
  if (!c) {
    panel.innerHTML =
      '<nav><button class="active">属性</button></nav><div class="empty">' +
      icon('mouse-pointer-2') +
      '选择时间线上的片段进行编辑</div>'
    return
  }
  if (clipSelection.count>1 && clipSelection.targets().some(item=>!isText(item.track))) {
    const count = clipSelection.count
    const tracks = new Set(clipSelection.targets().map(item=>item.track))
    panel.innerHTML = `<nav><button class="active">多选片段</button></nav>
      <div class="scroll mediaSelection"><strong>已选 ${count} 个片段</strong>
      <p class="hint">涉及 ${tracks.size} 条轨道。拖动任一选中片段可整体移动，保持相对时间不变。按住 ⌘ / Ctrl 可增减选择。</p>
      <button id="groupPicked" class="secondary">${studio.grouped()?'取消组合':'组合片段'}</button>
      <div class="row"><button class="secondary" data-clear>取消选择</button>
        <button class="danger" data-remove>删除所选</button></div></div>`
    $('#groupPicked').onclick = ()=>studio.group(studio.grouped())
    panel.querySelector('[data-clear]').onclick = clipSelection.clear
    panel.querySelector('[data-remove]').onclick = () => clipSelection.remove()
    return
  }
  const text = isText(c.track),
    m = source(c),
    audio = m?.kind === 'audio',
    image = m?.kind === 'image'
  const tabs = text
    ? ['字幕']
    : audio
      ? ['音频', '变速']
      : image
        ? ['画面', '调节']
        : ['画面', '音频', '变速', '调节']
  if (propTab >= tabs.length) propTab = 0
  panel.innerHTML =
    '<nav>' +
    tabs.map((t, i) => `<button class="${i === propTab ? 'active' : ''}">${t}</button>`).join('') +
    '</nav><div class="scroll"></div>'
  $$('#inspector nav button').forEach(
    (b, i) =>
      (b.onclick = () => {
        propTab = i
        inspector()
      }),
  )
  const box = $('#inspector .scroll')
  if (locked(c)) {
    box.innerHTML = '<div class="empty">' + icon('lock-keyhole') + '轨道已锁定</div>'
    return
  }
  const groupTargets = text ? captions.targets() : [c]
  const multi = groupTargets.length > 1
  const field = (label, html) => `<div class="field"><span>${label}</span>${html}</div>`
  const num = (key, min, max, unit = '', pre = '', step = 1) =>
    `<label class="box">${pre}<input aria-label="${key}" type="number" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${c[key]}">${unit}</label>`
  const slider = (label, key, min, max, unit = '%', step = 1) =>
    field(
      label,
      `<input type="range" aria-label="${label}" min="${min}" max="${max}" step="${step}" value="${c[key]}" data-key="${key}">` +
        num(key, min, max, unit, '', step),
    )
  const toggle = (key, n, label) =>
    `<button class="${c[key] ? 'active' : ''}" title="${label}" data-toggle="${key}">${n ? icon(n) : label}</button>`
  const pos = field('位置', num('x', -150, 150, '', 'X', text ? 0.1 : 1) +
    num('y', -150, 150, '', 'Y', text ? 0.1 : 1))
  function group(title, html, values) {
    const g = document.createElement('div')
    g.className = 'group'
    g.innerHTML = `<div class="groupTitle"><button>${icon('chevron-down')}${title}</button><div class="spacer"></div><button title="重置${title}">${icon('rotate-ccw')}</button></div><div class="controls">${html}</div>`
    g.querySelector('button').onclick = () => g.classList.toggle('folded')
    g.querySelector('button:last-child').onclick = () =>
      edit(() => {
        if (values.speed) setSpeed(c, 1)
        else for (const item of groupTargets) Object.assign(item, values)
        if (text && 'x' in values) captions.rememberPosition(c)
      })
    box.append(g)
  }
  switch (tabs[propTab]) {
    case '画面':
      group(
        '基础变换',
        field('适配', '<select aria-label="画面适配" data-key="fit">' +
          choices([['contain','完整显示'],['cover','裁剪铺满'],['blur','背景模糊']],c.fit || 'contain') + '</select>') +
        '<div class="row pictureActions"><button id="editPicture">画面变换</button><button id="cropPicture">自由裁剪</button><button id="freezePicture">定格</button></div>' +
        slider('缩放', 'scale', 1, 300) +
          pos +
          field(
            '旋转',
            num('rotation', -360, 360, '°') +
              '<button id="rotate" title="顺时针旋转 90°">' +
              icon('rotate-cw') +
              '</button>',
          ) +
          field(
            '翻转',
            toggle('flipX', 'flip-horizontal-2', '水平翻转') + toggle('flipY', 'flip-vertical-2', '垂直翻转'),
          ),
        { fit: 'contain', scale: 100, x: 0, y: 0, rotation: 0, flipX: false, flipY: false, crop: undefined },
      )
      $('#editPicture').onclick = picture.transform
      $('#cropPicture').onclick = picture.crop
      $('#freezePicture').onclick = picture.freeze
      $('#freezePicture').hidden = image
      $('#rotate').onclick = () => edit(() => (c.rotation = (c.rotation + 90) % 360))
      group(
        '混合',
        field(
          '模式',
          '<select aria-label="混合模式" data-key="blend">' +
            [
              ['source-over', '正常'],
              ['screen', '滤色'],
              ['multiply', '正片叠底'],
              ['overlay', '叠加'],
              ['lighten', '变亮'],
            ]
              .map(([v, t]) => `<option value="${v}" ${v === c.blend ? 'selected' : ''}>${t}</option>`)
              .join('') +
            '</select>',
        ) + slider('不透明度', 'opacity', 0, 100),
        { opacity: 100, blend: 'source-over' },
      )
      break
    case '音频':
      if (c.detached) {
        box.innerHTML = '<p class="hint">原声已分离。请在独立音轨上编辑声音。如需撤销分离，可使用撤销按钮。</p>'
        break
      }
      group('基础', slider('音量', 'volume', 0, 100), { volume: 100 })
      box.insertAdjacentHTML('beforeend','<div class="qcTools"><button id="clipNorm">响度统一</button><button id="gainReset">增益 '+(c.gainDb||0).toFixed(1)+' dB · 重置</button></div>')
      $('#clipNorm').onclick=sound.open
      $('#gainReset').onclick=()=>edit(()=>{c.gainDb=0})
      if (!m?.sample) {
        const limit = Math.min(10, c.len)
        const fadeField = (title, key) => field(title,
          '<input type="range" aria-label="' + title + '" min="0" max="' + Math.max(limit, c[key]) +
          '" step="0.01" data-key="' + key + '" value="' + c[key] + '">' +
          num(key, 0, c.len, '秒', '', 0.001))
        group('淡入淡出',
          '<svg id="fadeGraph" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">' +
          '<polyline vector-effect="non-scaling-stroke" points="' + fadeShape(c) + '"/></svg>' +
          fadeField('淡入', 'fadeIn') + fadeField('淡出', 'fadeOut') +
          '<p class="hint">片段长 ' + c.len + ' 秒。两端合计超出片段时，自动缩短另一端。</p>',
          { fadeIn: 0, fadeOut: 0 })
      }
      if (m?.kind === 'video' && !m.sample) {
        const separate = document.createElement('button')
        separate.className = 'secondary'
        separate.innerHTML = icon('audio-lines') + '分离音频'
        separate.onclick = () => separateAudio(c)
        box.append(separate)
      }
      if (m?.sample) box.insertAdjacentHTML('beforeend', '<p class="hint">此示例素材为静音视频。</p>')
      break
    case '变速':
      group('常规变速', slider('倍速', 'speed', 0.25, 4, '×', 0.05), { speed: 1 })
      box.insertAdjacentHTML(
        'beforeend',
        '<p class="hint">片段时长 <span id="length">' +
          c.len +
          '</span> 秒<br>变速会同步改变音调。减速前请为片段留出空间。</p>',
      )
      break
    case '调节':
      group(
        '色彩',
        slider('亮度', 'brightness', 0, 200) +
          slider('对比度', 'contrast', 0, 200) +
          slider('饱和度', 'saturation', 0, 200),
        { brightness: 100, contrast: 100, saturation: 100 },
      )
      break
    case '字幕':
      captions.panel(box,false)
      group(
        multi ? '批量调整样式' : '字幕内容',
        field('字体', '<button id="captionFont" aria-haspopup="dialog"><span></span>'+icon('chevron-down')+'</button>') +
          (multi ? '' : `<textarea data-key="text" maxlength="500" aria-label="字幕内容">${esc(c.text)}</textarea>`) +
          slider('字号', 'size', 10, 150, 'px') +
          field(
            '样式',
            `<input aria-label="文字颜色" type="color" data-key="color" value="${c.color}">` +
              toggle('bold', 'bold', '粗体') +
              toggle('italic', 'italic', '斜体'),
          ) +
          field('效果', toggle('shadow', null, '阴影') + toggle('bg', null, '背景')) +
          pos +
          '<p class="hint">拖动预览画面中的字幕可' + (multi ? '整体移动所选字幕' : '调整位置') + '。新字幕会沿用调整后的位置。</p>' +
          slider('不透明度', 'opacity', 0, 100),
        {
          font: 'sans-serif',
          size: 42,
          color: '#ffffff',
          bold: true,
          italic: false,
          shadow: true,
          bg: false,
          ...defaultCaptionPosition,
          opacity: 100,
        },
      )
      captionFonts.bind(groupTargets)
      break
  }
  $$('#inspector [data-toggle]').forEach(b => {
    const key = b.dataset.toggle
    const enabled = groupTargets.every(item=>item[key])
    b.classList.toggle('active',enabled)
    b.classList.toggle('mixed',!enabled && groupTargets.some(item=>item[key]))
    b.onclick = () => edit(() => {
      for (const item of groupTargets) item[key] = !enabled
    })
  })
  $$('#inspector [data-key]').forEach((e) => {
    const key = e.dataset.key
    if (e.type === 'range') rangeFill(e)
    let changed = false
    e.oninput = () => {
      if (e.type === 'number' && (!e.value || !e.validity.valid)) return
      if (!changed) {
        pause()
        checkpoint()
        changed = true
      }
      const value = typeof c[key] === 'number' ? +e.value : e.value
      if (key === 'speed') {
        setSpeed(c, value)
        $('#length').textContent = c.len
        if (tab===4 || tab===2) renderLibrary()
        timeline()
      } else for (const item of groupTargets) item[key] = value
      if (text && (key === 'x' || key === 'y')) captions.rememberPosition(c)
      for (const peer of $$('[data-key="' + key + '"]')) {
        if (e !== peer || key === 'speed') peer.value = c[key]
        if (peer.type === 'range') rangeFill(peer)
      }
      if (key === 'fadeIn' || key === 'fadeOut') {
        const other = key === 'fadeIn' ? 'fadeOut' : 'fadeIn'
        c[other] = Math.min(c[other], round(c.len - c[key]))
        for (const peer of $$('#inspector input[data-key^="fade"]')) {
          const length = c[peer.dataset.key]
          if (peer.type === 'range') {
            if (length > +peer.max) peer.max = length
            peer.value = length
            rangeFill(peer)
          } else if (peer !== e) peer.value = length
        }
        $('#fadeGraph polyline').setAttribute('points', fadeShape(c))
        drawFades($('.clip.selected'), c)
      }
      if (key === 'fadeIn' || key === 'fadeOut' || key === 'volume') waveforms.refresh()
      if (key === 'text') { c.reviewed=false;timeline();if(tab===2)subtitles.draw() }
      buttons()
      sync()
      save()
    }
    e.onchange = () => {
      e.value = c[key]
      changed = false
    }
    e.onblur = () => {
      e.value = c[key]
      changed = false
    }
  })
}
function setSpeed(c, n) {
  const len = round((c.len * c.speed) / n)
  const next = laneClips(c.track).find((v) => v.start > c.start)
  if (next && round(c.start + len) > next.start) return toast('后方空间不足，请先移动下一个片段')
  c.len = Math.max(frameDuration, len)
  c.speed = n
  fitFades(c)
  now = Math.min(now, duration())
}

// Timeline coordinates are in seconds. Only draw visible filmstrip cells.
const viewport = $('#viewport'),
  strip = $('#strip'),
  zoom = $('#zoom'),
  origin = 15
let pixels = 40,
  fitDuration = 24,
  previousZoom = 0
const frameView = () => pixels / frameRate >= 6
const gridTime = t => frameView() && snapping ? nearestFrame(t) : round(t)
function fitScale() {
  fitDuration = duration() || 24
  previousZoom = 0
}
function xAt(t) {
  return origin + t * pixels
}
function tAt(x) {
  return Math.max(0, gridTime((x - strip.getBoundingClientRect().left - origin) / pixels))
}
function pointer() {
  if(tab===2)subtitles.tick()
  // Keep the animated transform local even on multi-hour, frame-zoomed strips.
  const x = xAt(now), base = Math.floor(x/8192)*8192
  const head = $('#head')
  if (head.style.left!==base+'px') head.style.left = base+'px'
  head.style.transform = 'translateX('+(x-base)+'px)'
  const span = previewDuration()
  const currentTime = timecode(frameTime(playheadFrame(span)),true)
  const total = timecode(frameTime(frameCount(span)),true)
  if ($('#current').textContent !== currentTime) $('#current').textContent = currentTime
  if ($('#total').textContent !== total) $('#total').textContent = total
}
function follow() {
  const x = xAt(now)
  if (x < viewport.scrollLeft + 7 || x > viewport.scrollLeft + viewport.clientWidth - 8)
    viewport.scrollLeft = Math.max(0, x - viewport.clientWidth * 0.2)
}
function ruler() {
  const fine = frameView()
  const pxFrame = pixels / frameRate
  const framesPerTick = pxFrame >= 90 ? 1 : pxFrame >= 20 ? 5 : 20
  const step = fine ? frameTime(framesPerTick) :
    [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].find(n => pixels * n >= 80) || 7200
  const from = Math.max(0, Math.floor(viewport.scrollLeft / (pixels * step)) - 1)
  const count = Math.ceil(viewport.clientWidth / (pixels * step)) + 3
  const key = [from, count, step, pixels, frameRate].join()
  const ruler = $('#ruler')
  if (ruler.dataset.key === key) return
  ruler.dataset.key = key
  ruler.classList.toggle('frameRuler',fine)
  let html = ''
  for (let i = from; i < from + count; i++) {
    const t = fine ? frameTime(i * framesPerTick) : i * step
    const label = fine ? timecode(t,true).slice(t >= 3600 ? 0 : 3) :
      timecode(Math.floor(t)) + (step < 1 ? '.' + pad(Math.round((t % 1) * 100)) : '')
    const x = xAt(t)
    html += `<div class="tick${fine && (i * framesPerTick) % nominalFPS() === 0 ? ' second' : ''}" style="left:${x}px">${label}</div>`
    const parts = fine ? framesPerTick : 10
    for (let j = 1; j < parts; j++)
      html += `<i class="minor" style="left:${x + j * step * pixels / parts}px;height:${j % 5 === 0 ? 10 : 5}px"></i>`
  }
  ruler.innerHTML = html
}
// A separate, muted decoder supplies only the visible frame thumbnails.
// Bound both the work queue and the cache independently of project duration.
const framePreviews = (() => {
  const cache = new Map()
  let jobs = [], timer, running = false, player, asset, idle
  function release() {
    clearTimeout(idle)
    if (player) {
      player.removeAttribute('src')
      player.load()
    }
    player = asset = null
  }
  function clear() {
    clearTimeout(timer)
    jobs = []
    cache.clear()
    if (!running) release()
  }
  async function run() {
    if (running || !jobs.length || !project || playing || exporting) return
    running = true
    clearTimeout(idle)
    try {
      while (jobs.length && !playing && !exporting) {
        const {m, t, key, cell} = jobs.shift()
        if (!cell.isConnected || cell.dataset.frame !== key) continue
        let url = cache.get(key)
        if (!url) {
          if (asset !== m) {
            release()
            player = mediaElement(m)
            player.muted = true
            asset = m
            await ready(player, 'loadeddata')
          }
          if (playing || exporting || !project) {
            if (project && cell.isConnected && cell.dataset.frame === key) jobs.unshift({m, t, key, cell, distance: 0})
            break
          }
          const target = mediaTime(player,t)
          if (Math.abs(player.currentTime - target) > 0.00001) {
            player.currentTime = target
            await ready(player,'seeked')
          }
          if (!project || media.get(m.id) !== m) continue
          url = thumbnail(player, 224)
          if (cache.size >= 160) cache.delete(cache.keys().next().value)
          cache.set(key,url)
        }
        if (cell.isConnected && cell.dataset.frame === key) cell.style.backgroundImage = 'url("' + url + '")'
      }
    } catch (e) {
      release()
      console.warn('逐帧缩略图读取失败',e)
    } finally {
      running = false
      if (jobs.length && !playing && !exporting) schedule()
      idle = setTimeout(release, 2500)
    }
  }
  function show(film,c,m,left,right) {
    const exact = pixels / frameRate >= 45
    const length = c.len * pixels
    const start = xAt(c.start)
    if (start + length < left || start > right) {
      if (film.childElementCount) film.replaceChildren()
      return
    }
    if (film.dataset.thumb !== m.id) {
      film.classList.add('frames')
      film.style.setProperty('--poster','url("' + m.thumb + '")')
      film.dataset.thumb = m.id
    }
    film.classList.toggle('sampled',!exact)
    const ratio = clamp((m.width || 16)/(m.height || 9),0.65,2.2)
    const desired = clamp(film.clientHeight * ratio,40,130)
    // Distribute samples over the whole cut. Scrolling preserves the same grid.
    const count = Math.max(1, Math.round(length/desired))
    const width = exact ? pixels/frameRate : length/count
    const first = exact ? Math.max(frameCount(c.start),frameIndex((left-origin)/pixels)-1)
      : Math.max(0,Math.floor((left-start)/width)-1)
    const last = exact ? Math.min(frameCount(end(c)),Math.ceil((right-origin)/width)+1)
      : Math.min(count,Math.ceil((right-start)/width)+1)
    const remaining = new Map(Array.from(film.children, cell => [Number(cell.dataset.index),cell]))
    for (let i = first; i < last; i++) {
      const time = exact ? frameTime(i) : c.start + c.len*(i+0.5)/count
      const at = (m.videoStart || 0) + clamp(c.offset + (time-c.start)*c.speed, 0, m.len-0.001)
      const key = m.id + ':' + Math.round(at*1e6)
      const cell = remaining.get(i) || film.appendChild(document.createElement('div'))
      remaining.delete(i)
      cell.dataset.index = i
      cell.style.left = (exact ? (time-c.start)*pixels : i*width) + 'px'
      cell.style.width = width + 'px'
      if (cell.dataset.frame !== key) {
        cell.dataset.frame = key
        cell.style.backgroundImage = ''
      }
      if (cache.has(key)) {
        if (!cell.style.backgroundImage) cell.style.backgroundImage = 'url("' + cache.get(key) + '")'
      } else if (!cell.style.backgroundImage) jobs.push({m,t:at,key,cell,distance:Math.abs(time-now)})
    }
    for (const cell of remaining.values()) cell.remove()
  }
  function begin() {
    clearTimeout(timer)
    jobs = []
  }
  function schedule() {
    if (!jobs.length) return
    clearTimeout(timer)
    jobs.sort((a,b)=>a.distance-b.distance)
    timer = setTimeout(run, 80)
  }
  return { begin, show, schedule, clear }
})()
function filmstrips() {
  framePreviews.begin()
  const left = viewport.scrollLeft, right = left + viewport.clientWidth
  const byId = mountedClips
  for (const film of $$('.film')) {
    const c = byId.get(film.parentElement.dataset.id)
    const m = source(c)
    if (!m?.thumb) continue
    if (m.kind === 'video') framePreviews.show(film,c,m,left,right)
    else if (film.dataset.thumb !== m.id) {
      film.style.background = 'url("' + m.thumb + '") left center / auto 100% repeat-x'
      film.dataset.thumb = m.id
    }
  }
  framePreviews.schedule()
}
// Focus belongs to the timeline UI, independent of the selected clip group.
const trackFocus = (() => {
  let index = null, lastClip = null, lastTrack, owner
  function highlight() {
    for (const row of $$('#tracks .lane, #headers .trackHead')) {
      const active = +(row.dataset.track ?? row.dataset.lane) === index
      row.classList.toggle('trackFocused',active)
      if (active) row.setAttribute('aria-current','true')
      else row.removeAttribute('aria-current')
    }
  }
  function set(value) {
    if (index===value) return
    index = value
    highlight()
  }
  function refresh() {
    if (!project) return
    const c = current()
    if (owner!==project || (c && (c!==lastClip || c.track!==lastTrack)))
      index = c?.track ?? null
    owner = project
    lastClip = c
    lastTrack = c?.track
    if (!project.tracks[index] || (index===4 && !showA2())) index = null
    highlight()
  }
  function focus(e) {
    const row = e.target.closest('.lane, .trackHead')
    if (!row) return
    set(+(row.dataset.track ?? row.dataset.lane))
    if (tab===4 && row.classList.contains('trackHead')) transitions.panel()
  }
  for (const name of ['pointerdown','focusin','drop'])
    $('#tracks').addEventListener(name,focus,true)
  return {get index(){return index},set,refresh}
})()
function positionClip(el, c) {
  const lane = $('.lane[data-track="' + c.track + '"]')
  if (el.parentElement !== lane) lane.append(el)
  el.style.left = xAt(c.start) + 'px'
  el.style.width = c.len * pixels + 'px'
}
// Keep only a buffered viewport of DOM nodes in long projects. The playback
// plan, grouping, undo and export always reference the full clip collection.
let windowLeft=-Infinity, windowRight=Infinity
const mountedClips=new Map()
function inTimelineWindow(x) {return x>=windowLeft && x<=windowRight}
function refreshWindow() {
  if (timelineDragging || project.clips.length<=250) return false
  const width=viewport.clientWidth
  if (viewport.scrollLeft>=windowLeft+width*.25 && viewport.scrollLeft+width<=windowRight-width*.25) return false
  drawClips(true)
  return true
}
function drawClips(scrolling=false) {
  const width=viewport.clientWidth
  windowLeft=project.clips.length>250 ? viewport.scrollLeft-width : -Infinity
  windowRight=project.clips.length>250 ? viewport.scrollLeft+2*width : Infinity
  mountedClips.clear()
  const prior = new Map($$('.lane .clip').map(el => [el.dataset.id, el]))
  for (const lane of $$('.lane')) {
    const track = project.tracks[+lane.dataset.track]
    lane.classList.toggle('dim', !!track.hidden)
    lane.classList.toggle('locked', !!track.lock)
  }
  for (const c of project.clips) {
    if (c.id!==selected && (xAt(end(c))<windowLeft || xAt(c.start)>windowRight)) continue
    mountedClips.set(c.id,c)
    const m = source(c)
    const title = isText(c.track) ? c.text :
      (c.audioOnly ? '原声 · ' : c.detached ? '已分离 · ' : '') + (m?.name || '素材丢失')
    let el = prior.get(c.id)
    prior.delete(c.id)
    if (!el) {
      const sym = isText(c.track) ? 'type' : m?.kind === 'audio' ? 'music-2' : m?.kind === 'image' ? 'image' : 'video'
      el = document.createElement('div')
      el.dataset.id = c.id
      el.className = 'clip'
      el.innerHTML = '<div class="clipName">' + icon(sym) + '<span></span></div>' +
        (m?.kind === 'audio' ? '<canvas class="waveform" aria-label="音频波形"></canvas>' :
          isText(c.track) ? '' : '<div class="film"></div>') +
        '<i class="trim left"></i><i class="trim right"></i>'
    }
    el.classList.toggle('grouped',!!c.group)
    el.classList.toggle('audioClip', m?.kind === 'audio')
    el.classList.toggle('selected', c.id === selected || clipSelection.has(c.id))
    const label = el.querySelector('.clipName span')
    const text = title + (c.speed !== 1 ? ' · ' + c.speed + '×' : '')
    if (label.textContent !== text) label.textContent = text
    positionClip(el,c)
    drawFades(el,c)
  }
  for (const unused of prior.values()) unused.remove()
  transitions.markers(scrolling)
  trackFocus.refresh()
  filmstrips()
  waveforms.refresh()
  pointer()
}
function timeline() {
  // Zoom limits are based on frame width, not a fixed multiple of project fit.
  // Keep the scrollable area below Chromium's CSS layout size limit.
  const span = Math.max(duration() * 1.1, fitDuration)
  const limit = Math.min(frameRate * 120, 28000000 / span)
  const base = Math.min(limit, Math.max(0.01, (viewport.clientWidth - 2 * origin) * 0.91 / fitDuration))
  const wasMax = +zoom.max > 0 && zoom.value === zoom.max
  zoom.max = Math.max(0, Math.ceil(10 * Math.log2(limit / base)))
  if (wasMax) zoom.value = zoom.max
  pixels = Math.min(limit,base * 2 ** (+zoom.value / 10))
  const maximum = zoom.value === zoom.max
  $('#frameZoom').classList.toggle('active',maximum)
  $('#frameZoom').setAttribute('aria-pressed', String(maximum))
  $('#more').disabled = maximum
  $('#less').disabled = zoom.value === zoom.min
  const detail = frameView() ? (pixels / frameRate).toFixed(1) + ' 像素/帧' : pixels.toFixed(2) + ' 像素/秒'
  zoom.title = detail
  zoom.setAttribute('aria-valuetext',detail)
  rangeFill(zoom)
  strip.style.width = Math.ceil(span * pixels + 2 * origin) + 'px'
  const headers = $('#headers')
  $('#rippleDelete').setAttribute('aria-pressed',String(project.rippleDelete===true))
  headers.innerHTML = '<button id="allMedia" title="全选所有未锁定音视频轨 (⌘ / Ctrl + Shift + A)">全选音视频</button>'
  if (phoneEditor.enabled) $('#allMedia').textContent = '全选'
  $('#allMedia').onclick = () => clipSelection.all()
  $('#allMedia').disabled = !project.clips.some(c=>!isText(c.track) && !locked(c))
  const extra = showA2()
  $('.lane[data-track="4"]').hidden = !extra
  $('#tracks').classList.toggle('extraAudio', extra)
  for (const i of studio.layout()) {
    const h = document.createElement('div'),
      tr = project.tracks[i]
    h.className = 'trackHead'
    h.dataset.lane = i
    h.tabIndex = 0
    const btn = (key, on, off, title) =>
      `<button title="${title}" data-tr="${key}" class="${tr[key] ? 'active' : ''}">${icon(tr[key] ? on : off)}</button>`
    h.innerHTML =
      icon(isText(i) ? 'type' : isAudio(i) ? 'audio-lines' : 'video') +
      `<span>${trackName(i)}</span><div class="spacer"></div>` +
      btn('lock', 'lock-keyhole', 'lock-keyhole-open', '锁定 / 解锁') +
      btn('hidden', 'eye-off', 'eye', '隐藏 / 显示') +
      (!isText(i) ? btn('mute', 'volume-x', 'volume-2', '轨道静音') : '')
    h.setAttribute('aria-label',trackName(i)+' 轨道')
    h.querySelectorAll('button').forEach(
      (b) =>
        (b.onclick = () =>
          edit(() => {
            const p = b.dataset.tr
            tr[p] = !tr[p]
          })),
    )
    const all = document.createElement('button')
    const label = trackName(i)
    if (i===2) all.id = 'allCaptions'
    all.className = 'trackAll'
    all.dataset.allTrack = i
    all.textContent = '全选'
    all.title = '全选'+label+' (⌘ / Ctrl + A)'
    all.setAttribute('aria-label','全选'+label)
    all.disabled = !!tr.lock || !project.clips.some(c=>c.track===i)
    all.onclick = () => clipSelection.all(i)
    h.querySelector('.spacer').after(all)
    if (phoneEditor.enabled) phoneEditor.trackMenu(h, label, tr, all)
    h.oncontextmenu = e=>{ e.preventDefault(); studio.trackMenu(h,i) }
    headers.append(h)
  }
  ruler()
  studio.annotations()
  drawClips()
}
let scrollXLast = -1
viewport.onscroll = () => {
  if (!project) return
  $('#headers').scrollTop = viewport.scrollTop
  strip.style.setProperty('--vertical',viewport.scrollTop+'px')
  if (scrollXLast===viewport.scrollLeft) return
  scrollXLast = viewport.scrollLeft
  ruler()
  if (refreshWindow()) return
  filmstrips()
  waveforms.refresh()
}
function zoomAt(value, cursor, center = false) {
  const width = viewport.clientWidth
  const anchor = cursor == null ? now : Math.max(0, (viewport.scrollLeft + cursor - origin) / pixels)
  const prior = xAt(anchor) - viewport.scrollLeft
  const position = center || prior < 0 || prior > width ? width / 2 : prior
  zoom.value = value
  save()
  timeline()
  viewport.scrollLeft = xAt(anchor) - position
  ruler()
  if (refreshWindow()) return
  filmstrips()
  waveforms.refresh()
}
zoom.oninput = () => zoomAt(zoom.value)
$('#more').onclick = () => zoomAt(+zoom.value + 10)
$('#less').onclick = () => zoomAt(+zoom.value - 10)
$('#frameZoom').onclick = () => {
  if (zoom.value === zoom.max) zoomAt(previousZoom)
  else {
    previousZoom = +zoom.value
    if (!playing && now < duration()) seek(frameTime(playheadFrame()))
    zoomAt(zoom.max, null, true)
  }
}
$('#fit').onclick = () => {
  fitScale()
  zoom.value = 0
  viewport.scrollLeft = 0
  save()
  timeline()
}
viewport.addEventListener('wheel', e => {
  if (!(e.ctrlKey || e.metaKey) || !e.deltaY || !project || dialog.open || exporting) return
  e.preventDefault()
  const delta = clamp(Math.round(Math.abs(e.deltaY) / 10), 1, 10)
  zoomAt(+zoom.value - Math.sign(e.deltaY) * delta, e.clientX - viewport.getBoundingClientRect().left)
}, {passive:false})
$('#snap').onclick = () => {
  snapping = !snapping
  save()
  $('#snap').classList.toggle('active', snapping)
  toast(snapping ? '已开启磁吸对齐' : '已关闭磁吸对齐')
}
function snap(t, ignore, len = 0) {
  if (!snapping) return round(t)
  const points = [0, now, ...project.clips.filter(c => ignore instanceof Set ? !ignore.has(c.id) : c.id !== ignore).flatMap((c) => [c.start, end(c)])]
  let best = 7 / pixels,
    delta = 0
  for (const p of points)
    for (const candidate of [t, t + len]) {
      if (Math.abs(p - candidate) < best) {
        best = Math.abs(p - candidate)
        delta = p - candidate
      }
    }
  return best < 7 / pixels ? round(t + delta) : gridTime(t)
}
function bindLane(lane) {
  const i = +lane.dataset.track
  if (isText(i)) return
  lane.ondragover = (e) => {
    e.preventDefault()
    lane.classList.add('over')
  }
  lane.ondragleave = () => lane.classList.remove('over')
  lane.ondrop = (e) => {
    e.preventDefault()
    e.stopPropagation()
    lane.classList.remove('over')
    if (project.tracks[i].lock) return toast('请先解锁轨道')
    const m = media.get(e.dataTransfer.getData('application/x-clip')),
      t = Math.max(0, snap(tAt(e.clientX)))
    if (m && assetSelection.contains(m.id)) assetSelection.add(i,t)
    else if (m) insert(m, i, t)
    else if (e.dataTransfer.files.length) importFiles([...e.dataTransfer.files], i, t)
  }
}
strip.oncontextmenu = (e) => {
  if (e.target.closest('.cutMarker,#annotations')) { e.preventDefault(); return }
  const el = e.target.closest('.clip'),
    lane = e.target.closest('.lane')
  if (!lane) return
  e.preventDefault()
  const tr = +lane.dataset.track
  if (e.ctrlKey) return
  if (project.tracks[tr].lock) return toast('请先解锁轨道')
  const loc = { getBoundingClientRect: () => ({ left: e.clientX, top: e.clientY, bottom: e.clientY }) }
  const t = tAt(e.clientX)
  if (!el) {
    const clips = laneClips(tr)
    const next = clips.find((c) => c.start > t),
      prev = clips.filter((c) => end(c) <= t).at(-1)
    if (!next) return
    const gap = next.start - (prev ? end(prev) : 0)
    menu(loc, [
      [
        'between-vertical-start',
        '消除本轨空隙',
        () =>
          edit(() => {
            const from = next.start
            for (const c of clips) if (c.start >= from) c.start = round(c.start - gap)
          }),
      ],
    ])
    return
  }
  const clicked = project.clips.find(c=>c.id===el.dataset.id)
  if (clicked?.group && !e.altKey) {
    if (!studio.pickGroup(clicked)) return
  } else if (!clipSelection.has(el.dataset.id)) {
    selected = el.dataset.id
    clipSelection.single(current())
  }
  propTab = 0
  seek(t)
  inspector()
  drawClips()
  buttons()
  if (tab >= 2) renderLibrary()
  const c = current()
  const multi = clipSelection.count>1
  menu(loc, [
    ...(multi ? [] : [
      ...(c.mid?[['folder-plus','定位原素材',()=>catalog.reveal(c)]]:[]),
      ...(source(c)?.kind === 'video' && !c.detached ? [['audio-lines', '分离音频', () => separateAudio(c)]] : []),
      ['scissors', '在此分割', () => $('#split').click()],
      ['copy-plus', '复制片段', () => $('#copy').click()],
    ]),
    ['trash-2', multi ? '删除所选 '+clipSelection.count+' 个片段' : '删除片段', () => clipSelection.remove()],
    ['between-vertical-start', multi ? '删除所选并前移后续片段' : '删除并前移本轨片段', () => clipSelection.remove(true)],
    ...studio.clipItems(),
  ])
}
let timelineDragging = false
function drag(e, move, done) {
  timelineDragging = true
  const el = e.currentTarget
  el.setPointerCapture(e.pointerId)
  let pending, task
  function flush() {
    task = 0
    if (!pending) return
    const point = pending
    pending = null
    move(point)
  }
  el.onpointermove = point => {
    pending = point
    if (!task) task = requestAnimationFrame(flush)
  }
  el.onlostpointercapture = () => {
    cancelAnimationFrame(task)
    flush()
    timelineDragging = false
    el.onpointermove = el.onlostpointercapture = null
    done?.()
  }
}
strip.onpointerdown = (e) => {
  if (e.button !== 0) return
  e.preventDefault()
  const target = e.target.closest('.clip')
  if (!target) {
    if (phoneEditor.enabled && e.pointerType==='touch' && e.target.closest('.lane')) {
      const left = viewport.scrollLeft, top = viewport.scrollTop
      let scrolled = false
      drag(e,point=>{
        const dx = point.clientX-e.clientX
        if (!scrolled && Math.hypot(dx,point.clientY-e.clientY)<6) return
        scrolled = true
        viewport.scrollLeft = left-dx
        viewport.scrollTop = top+e.clientY-point.clientY
      },()=>{
        if (scrolled) return
        if (clipSelection.count) clipSelection.clear()
        seek(tAt(e.clientX))
      })
      return
    }
    if (clipSelection.count && e.target.closest('.lane')) clipSelection.clear()
    seek(tAt(e.clientX))
    drag(e, (v) => seek(tAt(v.clientX)), ()=>{ if (tab===4) transitions.panel(true) })
    return
  }
  pause()
  const c = project.clips.find((c) => c.id === target.dataset.id)
  if (locked(c)) return toast('轨道已锁定')
  if (e.metaKey || e.ctrlKey || e.shiftKey) {
    clipSelection.pick(c,e)
    return
  }
  if (c.group && !e.altKey) {
    if (!studio.pickGroup(c)) return
    return clipSelection.moveGroup(e,c)
  }
  if (!e.altKey && !isText(c.track) && clipSelection.count>1 && clipSelection.has(c.id)) return clipSelection.moveGroup(e,c)
  const trim = e.target.classList.contains('trim') ? (e.target.classList.contains('left') ? -1 : 1) : 0
  const before = snapshot(),
    o = { ...c },
    m = source(c),
    finite = m && m.kind !== 'image'
  selected = c.id
  clipSelection.single(c)
  propTab = 0
  inspector()
  buttons()
  if (tab >= 2) renderLibrary()
  $$('.clip').forEach((el) => el.classList.toggle('selected', el === target))
  let changed = false
  drag(
    e,
    (v) => {
      const dx = (v.clientX - e.clientX) / pixels
      if (!changed && Math.hypot(v.clientX - e.clientX, v.clientY - e.clientY) < (e.pointerType==='touch' ? 7 : 3)) return
      changed = true
      if (trim) {
        const others = laneClips(o.track, o.id)
        if (trim < 0) {
          const prev = others.filter((b) => end(b) <= o.start).at(-1)
          const low = Math.max(prev ? end(prev) : 0, finite ? o.start - o.offset / o.speed : 0)
          c.start = round(clamp(snap(o.start + dx, o.id), low, end(o) - frameDuration))
          c.len = round(end(o) - c.start)
          if (finite) c.offset = Math.max(0, round(o.offset + (c.start - o.start) * o.speed))
        } else {
          const after = others.find((b) => b.start >= end(o))
          const high = Math.min(
            after ? after.start : Infinity,
            finite ? o.start + (m.len - o.offset) / o.speed : Infinity,
          )
          c.len = round(clamp(snap(end(o) + dx, o.id), o.start + frameDuration, high) - o.start)
        }
      } else {
        const lane = $$('.lane').find((el) => {
          const r = el.getBoundingClientRect()
          return !el.hidden && v.clientY >= r.top && v.clientY <= r.bottom
        })
        const tr = lane && isText(o.track)===isText(+lane.dataset.track) ? +lane.dataset.track : o.track
        if (isAudio(tr) && m?.kind !== 'audio') return
        if (project.tracks[tr].lock) return
        const desired = Math.max(0, snap(o.start + dx, o.id, o.len))
        let min = 0,
          best = Infinity,
          pos = desired
        for (const b of [...laneClips(tr, o.id), { start: Infinity }]) {
          if (round(min + o.len) <= b.start) {
            const possible = clamp(desired, min, b.start - o.len),
              distance = Math.abs(possible - desired)
            if (distance < best) {
              best = distance
              pos = possible
            }
          }
          min = end(b)
        }
        c.start = round(pos)
        c.track = tr
      }
      if (trim) {
        fitFades(c, o)
        drawFades(target,c)
      }
      positionClip(target, c)
      trackFocus.set(c.track)
      if (m?.kind === 'video') filmstrips()
      if (m?.kind === 'audio') waveforms.refresh()
      sync()
    },
    () => {
      if (changed) {
        checkpoint(before)
        if (trim) inspector()
        if (tab===4 || tab===2) renderLibrary()
        now = Math.min(now, duration())
        timeline()
        buttons()
        sync()
        save()
      } else {
        if (!trim) seek(clamp(tAt(e.clientX), c.start, end(c) - 0.001))
        if (e.detail >= 2 && isText(c.track)) $('textarea')?.select()
      }
    },
  )
}
strip.ondblclick = (e) => {
  if (!e.target.closest('.clip') || !current()) return
  phoneEditor.show('inspector')
  if (isText(current().track)) $('textarea')?.select()
}
$('#resize').onpointerdown = (e) => {
  const height = $('#timeline').offsetHeight
  if (phoneEditor.enabled) {
    const main = $('main')
    const available = main.clientHeight - $('#phoneNav').offsetHeight - $('#resize').offsetHeight
    drag(e,point=>{
      const px = clamp(height + e.clientY - point.clientY, 200, Math.max(200,available-150))
      main.style.setProperty('--phone-height',px+'px')
    })
    return
  }
  drag(e, (v) => {
    document.documentElement.style.setProperty(
      '--timeH',
      clamp(height + e.clientY - v.clientY, 225, innerHeight - 330) + 'px',
    )
  })
}
new ResizeObserver(() => {
  if (project) timeline()
}).observe(viewport)
document.addEventListener('keydown', (e) => {
  if (e.key==='Escape' && $('#player').classList.contains('expanded') && !captionDrag.active) {
    $('#full').click()
    return
  }
  if (captionDrag.active) {
    if (e.key==='Escape') captionDrag.cancel()
    e.preventDefault()
    return
  }
  if (dialog.open || !project || busy || exporting || e.isComposing) return
  if (assetSelection.keyboard(e) || studio.keyboard(e)) return
  if (e.key === 'Escape') {
    pop.hidden = true
    if (clipSelection.count > 1 && !e.target.closest('input,select,textarea')) clipSelection.clear()
    e.target.blur()
    return
  }
  if (e.target.id==='cutSeconds' || (['TEXTAREA', 'INPUT', 'SELECT'].includes(e.target.tagName) && e.target.type !== 'range')) return
  const cmd = e.metaKey || e.ctrlKey,
    k = e.key.toLowerCase()
  if (cmd && k === 'a') {
    e.preventDefault()
    const track = trackFocus.index ?? current()?.track ?? (tab===2 ? 2 : undefined)
    clipSelection.all(e.shiftKey ? undefined : track)
    return
  }
  if (!cmd && (k === 'arrowleft' || k === 'arrowright')) {
    e.preventDefault()
    const direction = k === 'arrowleft' ? -1 : 1
    if (e.altKey) nudgeClip(direction)
    else stepFrames(direction * (e.shiftKey ? 10 : 1))
    return
  }
  if (e.altKey) return
  if (!cmd && (k === 'home' || k === 'end')) {
    e.preventDefault()
    seek(k === 'home' ? 0 : duration())
    follow()
    return
  }
  const action = cmd
    ? { s: 'save', b: 'split', z: e.shiftKey ? 'redo' : 'undo', y: 'redo', d: 'copy', i: 'import' }[k]
    : {
        ' ': 'play',
        ',': 'prev', '.': 'next',
        '，': 'prev', '。': 'next',
        '+': 'more', '=': 'more', '-': 'less', '0': 'fit', f: 'frameZoom',
        delete: 'delete',
        backspace: 'delete',
        s: 'split',
        t: 'addText',
      }[k]
  if (!action) return
  e.preventDefault()
  if (e.repeat && (action === 'frameZoom' || action === 'play')) return
  if (action === 'save') saveToDisk()
  else if (action === 'import') choose()
  else $('#' + action).click()
})

// Split without duplicating media or moving the sound away from its picture.
const audioChecks = new WeakMap()
async function separateAudio(c) {
  const m = source(c)
  if (m?.kind !== 'video' || c.detached || locked(c)) return
  if (!m.file) return toast('此示例视频没有音轨')
  pause()
  if (!audioChecks.has(m.file)) {
    const probe = async () => {
      const reader = await audioReader(m, new OfflineAudioContext(2, 1, sampleRate))
      reader?.input?.dispose()
      return !!reader
    }
    audioChecks.set(m.file, probe())
  }
  try {
    if (!(await audioChecks.get(m.file))) return toast('此视频没有音轨')
  } catch (e) {
    audioChecks.delete(m.file)
    return toast('无法读取原声，请检查视频的音频格式')
  }
  if (!project?.clips.includes(c) || c.detached || locked(c) || exporting) return
  const tr = trackIds('audio').find(i => {
    const t = project.tracks[i]
    return !t.lock && !t.hidden && !t.mute && freeStart(i, c.start, c.len) === round(c.start)
  })
  if (!tr) return toast('对应时间的音轨不可用，请先移开片段或解除锁定、隐藏和静音')
  const audio = { ...clip(c.mid, tr, c.start, c.len), audioOnly: true,
    offset: c.offset, speed: c.speed, volume: c.volume, gainDb:c.gainDb||0, fadeIn: c.fadeIn, fadeOut: c.fadeOut }
  edit(() => {
    // A muted source track must not become audible as a side effect.
    if (project.tracks[c.track].mute || project.tracks[c.track].hidden) audio.volume = 0
    c.detached = true
    project.clips.push(audio)
    selected = audio.id
    propTab = 0
  })
  toast('原声已分离到 ' + trackName(tr) + (audio.volume ? '' : '，当前音量为 0'))
}
$('#separate').onclick = () => separateAudio(current())

// Phone panels share the desktop controls and project state. Keep the timeline
// laid out behind other panels so its zoom and scroll position survive a switch.
const phoneEditor = (() => {
  const query = matchMedia('(max-width: 760px), (pointer: coarse) and (max-width: 1024px) and (max-height: 600px)')
  const main = $('main'), nav = $('#phoneNav')
  const tools = {undo:'撤销',redo:'重做',split:'分割',copy:'复制',delete:'删除',less:'缩小',more:'放大',editMenu:'更多'}
  for (const [id,label] of Object.entries(tools)) $('#'+id).dataset.short = label

  function highlight() {
    for (const button of nav.children) {
      const on = button.dataset.panel===main.dataset.panel &&
        (button.dataset.tab==null || +button.dataset.tab===tab)
      button.classList.toggle('active',on)
      button.setAttribute('aria-pressed',String(on))
    }
  }
  function show(panel, index) {
    if (!query.matches || !project) return
    if (panel==='inspector' && !current()) {
      const clip = active(now).find(c=>!locked(c))
      if (!clip) return toast('请先在时间线上选择片段')
      clipSelection.selectVisible(clip)
    }
    main.dataset.panel = panel
    if (panel==='library' && index!=null) {
      $('#libNav').children[index].click()
    }
    highlight()
  }
  function reset() {
    main.style.removeProperty('--phone-height')
    main.dataset.panel = project.clips.length ? 'timeline' : 'library'
    lib.scrollTop = 0
    highlight()
  }
  function resize() {
    document.body.classList.toggle('phoneEditor',query.matches)
    pop.hidden = true
    if (!project) return
    reset()
    renderLibrary()
    timeline()
    follow()
  }
  $('#resize').ondblclick = ()=>main.style.removeProperty('--phone-height')
  query.addEventListener('change',resize)
  resize()
  for (const button of nav.children) {
    button.onclick = ()=>show(button.dataset.panel,button.dataset.tab)
  }
  $('#emptyPreview').onclick = ()=>{
    const audio = tab===1
    show('library',audio ? 1 : 0)
    if (!project.assetIds.some(id=>(media.get(id)?.kind==='audio')===audio)) choose()
  }
  $('#editMenu').onclick = ()=>{
    const items = [
      ['image','画面与定格',()=>picture.tools($('#editMenu'))],
      ['ratio','预览清晰度',()=>picture.quality($('#editMenu'))],
      ...studio.mobileItems(),
      ['captions','添加字幕',()=>addText()],
      ['film',frameView() && zoom.value===zoom.max ? '退出逐帧放大' : '逐帧放大',()=>$('#frameZoom').click()],
      ['between-vertical-start','适应时间线',()=>$('#fit').click()],
      ['magnet',(snapping?'关闭':'开启')+'磁吸对齐',()=>$('#snap').click()],
      ['between-vertical-start',(project.rippleDelete?'关闭':'开启')+'删除后吸附',()=>$('#rippleDelete').click()],
    ]
    if (!$('#separate').disabled) items.unshift(['audio-lines','分离音频',()=>$('#separate').click()])
    menu($('#editMenu'),items)
  }
  function trackMenu(row,label,state,all) {
    const trigger = document.createElement('button')
    trigger.className = 'trackMenu'
    trigger.title = label+' 轨道操作'
    const status = state.lock ? 'lock-keyhole' : state.hidden ? 'eye-off' : state.mute ? 'volume-x' : 'chevron-down'
    trigger.innerHTML = label+icon(status)
    trigger.classList.toggle('active',status!=='chevron-down')
    trigger.onclick = ()=>{
      const options = []
      if (!all.disabled) options.push(['check','全选'+label,()=>all.click()])
      for (const btn of row.querySelectorAll('[data-tr]')) {
        const key = btn.dataset.tr
        const [symbol,off,on] = {
          lock:['lock-keyhole','锁定','解锁'],
          hidden:['eye','隐藏','显示'],
          mute:['volume-2','静音','取消静音'],
        }[key]
        options.push([symbol,label+' · '+(state[key]?on:off),()=>btn.click()])
      }
      if(label.startsWith('V'))options.push(['between-vertical-start','视频轨道时码对齐',()=>timecodeAlignment.open()])
      menu(trigger,options)
    }
    row.append(trigger)
  }
  return {get enabled(){return query.matches},reset,show,highlight,trackMenu}
})()
