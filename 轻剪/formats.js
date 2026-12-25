'use strict'
// UI and .qjian store recognizable rate labels. Time calculations use the exact rational.
const rates = [23.976,24,25,29.97,30,50,59.94,60,120]
const exactFPS = fps => Number.isInteger(fps) ? fps : Math.round(fps) * 1000 / 1001
const ratios = ['16:9','9:16','1:1','4:3','3:4','4:5','21:9','2.35:1']
const qualities = [480,720,1080,1440,2160]
const even = n => Math.round(n / 2) * 2
const aspectValue = r => {
  const [w,h] = r.split(':').map(Number)
  return w/h
}
function validRatio(r) {
  return ratios.includes(r) || (typeof r === 'string' && /^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(r) &&
    aspectValue(r) >= 1/8 && aspectValue(r) <= 8)
}
function ratioFor(w,h) {
  const gcd = (a,b) => b ? gcd(b, a%b) : a
  const d = gcd(w,h)
  return ratios.find(r => Math.abs(aspectValue(r)*h-w) < 0.01) || (w/d) + ':' + (h/d)
}
function dimensions(ratio, side, max = 8192) {
  const [w,h] = ratio.split(':').map(Number)
  const factor = Math.min(max / Math.max(w,h), side / Math.min(w,h))
  return [even(w * factor), even(h * factor)]
}
function validSize(size, ratio) {
  if (!Array.isArray(size) || size.length !== 2 ||
    !size.every(n => Number.isInteger(n) && n >= 16 && n <= 8192 && !(n % 2))) return false
  const [w,h] = size
  if (!ratio) return w/h >= 1/8 && w/h <= 8
  const k = aspectValue(ratio)
  return Math.abs(w-h*k) <= Math.max(1,k) + 1e-6
}
function normalizeFormat(p) {
  if (!validRatio(p.ratio)) p.ratio = '16:9'
  if (!validSize(p.size,p.ratio)) p.size = dimensions(p.ratio,1080)
  if (!rates.includes(p.fps)) p.fps = 25
  p.autoMatch = p.autoMatch === true
}
function setFormat(ratio, fps, size) {
  Object.assign(project, { ratio, fps, size, autoMatch:false })
}
function matchSource(m) {
  const size = [even(m.width), even(m.height)]
  const ratio = validSize(size) ? ratioFor(...size) : project.ratio
  setFormat(ratio, m.fps || project.fps, validSize(size) ? size : project.size)
}
function videoDetails(m) {
  if (!m.width) return ''
  return ' · ' + [m.codec, m.width + ' × ' + m.height, m.measured ? m.measured + ' fps' + (m.variable ? '（可变）' : '') : '',
    m.decodeHint].filter(Boolean).join(' · ')
}
async function inspectVideo(file) {
  const info = {}
  let input
  try {
    const { Input, BlobSource, MP4, QTFF, WEBM, MATROSKA } = ClipReader
    input = new Input({source:new BlobSource(file), formats:[MP4,QTFF,WEBM,MATROSKA]})
    if (!await input.canRead()) return info
    const track = await input.getPrimaryVideoTrack()
    if (!track) return info
    const codec = await track.getCodec()
    info.codec = ({avc:'H.264',hevc:'H.265',vp9:'VP9',vp8:'VP8',av1:'AV1',prores:'ProRes'})[codec] ||
      (await track.getInternalCodecId())?.toString() || '未知编码'
    // Read a bounded sample of packet metadata, never the entire source.
    const stats = await track.computeFrameRateMetrics({targetPacketCount:240})
    const count = stats.probedPacketCount
    let trackLength = await track.getDurationFromMetadata()
    if (recordings.isSegment(file)) {
      const start = await track.getFirstTimestamp()
      // The segment muxer can delay the first video PTS to accommodate B-frames.
      if (start>0 && start<trackLength) {
        info.videoStart = start
        trackLength -= start
      }
      if (trackLength>0) info.videoLength = trackLength
    }
    if (count >= 2) {
      info.variable = !stats.frameRateIsConstant
      let rate = info.variable ? stats.averageFrameRate : stats.bestGuessFrameRate
      // A short WebM can round every frame time to milliseconds. Prefer the
      // exact total when it coincides with a standard frame grid.
      if (count < 240 && trackLength > 0 && rates.some(fps =>
        Math.abs(count/exactFPS(fps)-trackLength) < 0.00001)) rate = count/trackLength
      if (Number.isFinite(rate) && rate > 0) {
        info.measured = +rate.toFixed(3)
        info.fps = rates.reduce((a,b) => Math.abs(exactFPS(a)-rate) <= Math.abs(exactFPS(b)-rate) ? a : b)
        info.videoLength = trackLength
        if (count < 240 && !info.variable && Math.abs(rate-exactFPS(info.fps)) < 0.001)
          info.videoLength = count/exactFPS(info.fps)
      }
    }
    if (window.VideoDecoder) {
      const config = await track.getDecoderConfig()
      if (config && (await VideoDecoder.isConfigSupported({...config, hardwareAcceleration:'prefer-hardware'})).supported)
        info.decodeHint = '支持硬解优先'
    }
  } catch (e) {
    // The native media element is authoritative even for unsupported metadata containers.
    console.debug('部分视频参数不可读取',e.message)
  } finally {
    input?.dispose()
  }
  return info
}
const choices = (pairs,value) => pairs.map(([v,text]) =>
  `<option value="${esc(v)}"${String(v) === String(value) ? ' selected' : ''}>${esc(text)}</option>`).join('')
const rateChoices = v => choices(rates.map(n => [n,n + ' fps']),v)
function qualityChoices(ratio, value, original) {
  const list = original ? [['project','跟随工程 · ' + original.join(' × ')]] : []
  for (const side of qualities) {
    const size = dimensions(ratio, side)
    if (Math.min(...size) !== side) continue
    const label = ({1440:'2K',2160:'4K'})[side] || side+'p'
    list.push([side,label+' · '+size.join(' × ')])
  }
  list.push(['custom','自定义尺寸'])
  return choices(list,value)
}
function sizeInputs([w,h]) {
  return `<div class="dimensions"><input type="number" id="widthPx" aria-label="宽度" min="16" max="8192" step="2" value="${w}">
    <span>×</span><input type="number" id="heightPx" aria-label="高度" min="16" max="8192" step="2" value="${h}"></div>`
}
const readSize = () => [+$('#widthPx').value,+$('#heightPx').value]
const sizeHelp = '宽高须为 16 到 8192 的偶数，比例在 1:8 到 8:1 之间。'
function projectSettings(custom = false) {
  const {ratio,fps,size} = project
  const preset = !custom && ratios.includes(ratio)
  const side = Math.min(...size)
  const resolution = preset && qualities.includes(side) && dimensions(ratio,side).join() === size.join() ? side : 'custom'
  const options = ratios.map(r=>[r,r])
  options.push(['custom','自定义比例'])
  modal('工程设置', `<div class="formatGrid" id="projectFormat">
    <label>画幅<select id="ratioChoice">${choices(options,preset?ratio:'custom')}</select></label>
    <label>时间线帧率<select id="projectFPS">${rateChoices(fps)}</select></label>
    <label>工程分辨率<select id="projectSize">${qualityChoices(ratio,resolution)}</select></label>
    <div>宽 × 高（像素）${sizeInputs(size)}</div>
    <div class="formatNote" id="formatHelp"></div>
    </div><p class="hint">修改帧率会更新逐帧步长和默认导出参数，已有片段的时长与速度保持不变。应用后将关闭自动匹配。</p>`,
    '应用设置', () => {
      const size = readSize()
      if (!validSize(size)) return false
      const r = $('#ratioChoice').value
      edit(() => setFormat(r === 'custom' ? ratioFor(...size) : r,+$('#projectFPS').value,size))
      follow()
    })
  const aspect = $('#ratioChoice'), res = $('#projectSize')
  function update(e) {
    const target = e?.target
    if (target === aspect) {
      const v = aspect.value === 'custom' ? 'custom' : res.value === 'custom' ? 1080 : res.value
      res.innerHTML = qualityChoices(aspect.value === 'custom' ? ratio : aspect.value,v)
    }
    if ((target === res && res.value === 'custom') || target?.type === 'number') aspect.value = 'custom'
    if (target === res && aspect.value === 'custom' && res.value !== 'custom') {
      const current = readSize()
      const [w,h] = dimensions(validSize(current) ? ratioFor(...current) : ratio,+res.value)
      $('#widthPx').value = w
      $('#heightPx').value = h
      res.value = 'custom'
    }
    if (res.value !== 'custom') {
      const [w,h] = dimensions(aspect.value,+res.value)
      $('#widthPx').value = w
      $('#heightPx').value = h
    }
    $('#widthPx').disabled = $('#heightPx').disabled = res.value !== 'custom'
    const size = readSize(), valid = validSize(size)
    $('#formatHelp').classList.toggle('invalid',!valid)
    $('#formatHelp').textContent = valid ? '画布  ' + size.join(' × ') + '   ·   ' +
      (aspect.value === 'custom' ? ratioFor(...size) : aspect.value) + '   ·   ' + $('#projectFPS').value + ' fps' : sizeHelp
    $('dialog .primary').disabled = !valid
  }
  $('#projectFormat').oninput = update
  update()
}
$('#settings').onclick = () => projectSettings()
