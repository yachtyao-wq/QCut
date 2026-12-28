'use strict'
// Export uses a separate, seekable decoder per layer. Frame timestamps never depend on playback speed.
const sampleRate = 48000
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// Demux large containers directly from the File. Decoding a whole video with
// decodeAudioData can exceed the browser's ArrayBuffer limit even for a short cut.
async function audioReader(m, ctx, peaksOnly = false) {
  const { Input, BlobSource, MP4, QTFF, WEBM, MATROSKA, AudioBufferSink } = ClipReader
  const formats = [MP4, QTFF, WEBM, MATROSKA]
  if (peaksOnly) formats.push(ClipReader.MP3, ClipReader.WAVE, ClipReader.FLAC, ClipReader.OGG, ClipReader.ADTS)
  const input = new Input({ source: new BlobSource(m.file), formats })
  let keep = false
  try {
    if (await input.canRead()) {
      const track = await input.getPrimaryAudioTrack()
      if (!track) {
        if (m.kind === 'audio') throw Error('未找到音轨')
        return null
      }
      if (await track.canDecode()) {
        const reader = { input, sink: new AudioBufferSink(track), end: await track.getDurationFromMetadata() }
        keep = true
        return reader
      }
    }
  } catch (err) {
    if (m.file.size > 256 * 1024 ** 2) throw err
  } finally {
    if (!keep) input.dispose()
  }
  // Keep native decoding for ordinary standalone audio and small legacy formats.
  if (m.file.size > 256 * 1024 ** 2 && (peaksOnly || m.kind === 'video'))
    throw Error('浏览器不支持此大文件的音轨，请转为 H.264 / AAC 格式')
  return { buffer: await ctx.decodeAudioData(await m.file.arrayBuffer()) }
}

async function audioSection(reader, clip, check) {
  const start = clip.offset, stop = start + clip.len * clip.speed
  if (reader.end != null && start >= reader.end) return null
  let result, copied = 0
  // Preroll allows AAC and Opus decoders to warm up before the cut.
  for await (const { buffer, timestamp } of reader.sink.buffers(Math.max(0, start - 0.15), stop)) {
    check()
    const rate = buffer.sampleRate
    const at = Math.round((timestamp - start) * rate)
    const from = Math.max(0, -at), dest = Math.max(0, at)
    if (from >= buffer.length) continue
    if (!result) result = new AudioBuffer({
      sampleRate: rate, numberOfChannels: buffer.numberOfChannels, length: Math.ceil((stop - start) * rate),
    })
    if (rate !== result.sampleRate || buffer.numberOfChannels !== result.numberOfChannels)
      throw Error('音轨的采样率或声道数发生变化')
    const n = Math.min(buffer.length - from, result.length - dest)
    if (n <= 0) continue
    for (let ch = 0; ch < buffer.numberOfChannels; ch++)
      result.copyToChannel(buffer.getChannelData(ch).subarray(from, from + n), ch, dest)
    copied += n
  }
  if (!copied) throw Error('选中区间未读取到音频数据')
  return result
}

async function mixAudio(check, from=0, to=duration(), include=()=>true, original=null) {
  const clips = original?[{...original,detached:false,volume:100,gainDb:0,fadeIn:0,fadeOut:0}]:project.clips.filter((c) => {
    const m = source(c), track = project.tracks[c.track]
    return include(c) && c.start<to && end(c)>from && !c.detached && !track.hidden && !track.mute && c.volume > 0 && m?.file && m.kind !== 'image'
  })
  if (!clips.length) return
  const ctx = new OfflineAudioContext(2, Math.ceil(round(to-from) * sampleRate), sampleRate)
  const readers = new Map()
  let audio = false
  try {
    clips.sort((a,b)=>a.track-b.track || a.start-b.start)
    let joined
    const runs = recordings.groups(clips)
    const starts = new Map(runs.map(run=>[run[0],run]))
    for (const c of clips) {
      check()
      if (starts.has(c)) {
        const run = starts.get(c)
        joined = run.length>1 ? await recordings.audioBuffer(run,ctx,check) : null
      }
      const m = source(c)
      const begin = Math.max(from,c.start), finish = Math.min(to,end(c))
      const skip = begin-c.start
      let buf, offset
      try {
        if (joined) {
          buf = joined.buffer
          offset = begin-joined.origin
        } else {
          if (!readers.has(m.id)) readers.set(m.id, await audioReader(m, ctx))
          const reader = readers.get(m.id)
          if (!reader) continue // Container explicitly has no audio track.
          const section = {offset:c.offset+(m.videoStart || 0)+skip*c.speed,len:finish-begin,speed:c.speed}
          buf = reader.buffer || await audioSection(reader, section, check)
          offset = reader.buffer ? section.offset : 0
        }
      } catch (err) {
        check()
        console.error(err)
        throw Error('无法读取「' + m.name + '」的音轨。请检查音频格式，或将该轨道静音后再导出。')
      }
      if (!buf) continue
      const src = ctx.createBufferSource(), gain = ctx.createGain()
      src.buffer = buf
      src.playbackRate.value = c.speed
      // Evaluate the original fade at the range edges, including cuts inside a ramp.
      gain.gain.setValueAtTime(clipGain(c,begin),begin-from)
      for (const t of [c.start+c.fadeIn,end(c)-c.fadeOut]) {
        if (t>begin && t<finish) gain.gain.linearRampToValueAtTime(clipGain(c,t),t-from)
      }
      gain.gain.linearRampToValueAtTime(clipGain(c,finish),finish-from)
      src.connect(gain).connect(ctx.destination)
      src.start(begin-from,offset)
      src.stop(finish-from)
      audio = true
    }
  } finally {
    for (const reader of readers.values()) reader?.input?.dispose()
  }
  if (audio) return ctx.startRendering()
}
async function encodeSound(buffer, config, muxer, check) {
  let error, chunks = 0
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      try {
        muxer.addAudioChunk(chunk, meta)
        chunks++
      } catch (e) {
        error = e
      }
    },
    error: (e) => (error = e),
  })
  try {
    encoder.configure(config)
    const left = buffer.getChannelData(0),
      right = buffer.getChannelData(1)
    for (let i = 0; i < buffer.length; i += 4800) {
      check()
      if (error) throw error
      const n = Math.min(4800, buffer.length - i),
        data = new Float32Array(2 * n)
      data.set(left.subarray(i, i + n))
      data.set(right.subarray(i, i + n), n)
      const frame = new AudioData({
        format: 'f32-planar',
        sampleRate,
        numberOfFrames: n,
        numberOfChannels: 2,
        timestamp: Math.round((i / sampleRate) * 1e6),
        data,
      })
      encoder.encode(frame)
      frame.close()
      while (encoder.encodeQueueSize > 12) {
        await delay(3)
        check()
      }
    }
    await encoder.flush()
    if (error) throw error
    if (!chunks) throw Error('音频编码没有输出，请更换浏览器重试。')
  } finally {
    if (encoder.state !== 'closed') encoder.close()
  }
}
// AAC encoders insert platform-specific leading samples. Measure with an
// in-memory impulse once per session, without playing or exporting the test.
let primingPromise
async function measurePriming(config) {
  if (!window.AudioDecoder) return 0
  const probe = new AudioBuffer({ length: 8192, numberOfChannels: 2, sampleRate })
  for (let ch = 0; ch < 2; ch++) probe.getChannelData(ch)[2048] = 1
  let peak = 0, index = 0, pos = 0, failure
  const decoder = new AudioDecoder({
    output(frame) {
      try {
        const data = new Float32Array(frame.numberOfFrames)
        frame.copyTo(data, { planeIndex: 0, format: 'f32-planar' })
        for (let i = 0; i < data.length; i++) {
          if (Math.abs(data[i]) > peak) {
            peak = Math.abs(data[i])
            index = pos + i
          }
        }
        pos += data.length
      } finally {
        frame.close()
      }
    },
    error(e) { failure = e },
  })
  try {
    await encodeSound(probe, config, {
      addAudioChunk(chunk, meta) {
        if (decoder.state === 'unconfigured') decoder.configure(meta.decoderConfig)
        decoder.decode(chunk)
      },
    }, () => {})
    await decoder.flush()
    if (failure || peak < 0.05 || index < 2048 || index > 6144) return 0
    return index - 2048
  } finally {
    if (decoder.state !== 'closed') decoder.close()
  }
}
const videoFormats = {
  mp4: [['avc','H.264 / AVC'],['hevc','H.265 / HEVC']],
  webm: [['vp9','VP9'],['av1','AV1']],
}
function recommendedBitrate([w,h],fps,codec,mode = 'auto') {
  const factor = {auto:1,low:0.55,medium:0.8,high:1.5}[mode] || 1
  const efficiency = {avc:1,hevc:0.7,vp9:0.8,av1:0.65}[codec]
  return clamp(Math.round(90 * (w*h/2073600)**0.88 * (fps/30)**0.7 * efficiency * factor),5,2000)*100000
}
function videoConfig(options) {
  const {size:[width,height], fps, codec, bitrate, acceleration} = options
  const framerate = exactFPS(fps)
  const samples = width*height, throughput = samples*framerate
  const blocks = Math.ceil(width/16)*Math.ceil(height/16)
  const level = [[8192,245760,40],[8704,522240,42],[22080,589824,50],[36864,983040,51],
    [36864,2073600,52],[139264,4177920,60],[139264,8355840,61],[139264,16711680,62]]
    .find(([limit,total])=>blocks<=limit && blocks*framerate<=total)?.[2] || 62
  const tier = samples <= 2228224 && throughput <= 66846720 ? 0 :
    samples <= 2228224 && throughput <= 133693440 ? 1 :
    samples <= 8912896 && throughput <= 267386880 ? 2 :
    samples <= 8912896 && throughput <= 534773760 ? 3 :
    samples <= 8912896 && throughput <= 1069547520 ? 4 : 5
  const codes = {
    avc: 'avc1.6400' + level.toString(16).padStart(2,'0'),
    hevc: 'hvc1.1.6.L' + [120,123,150,153,156,183][tier] + '.B0',
    vp9: 'vp09.00.' + [40,41,50,51,52,61][tier] + '.08',
    av1: 'av01.0.' + ['08','09','12','13','14','17'][tier] + 'M.08',
  }
  const config = {codec:codes[codec],width,height,bitrate,framerate,
    hardwareAcceleration: acceleration || 'no-preference', latencyMode:'quality'}
  if (codec === 'avc') config.avc = { format:'avc' }
  if (codec === 'hevc') config.hevc = { format:'hevc' }
  return config
}
async function canEncode(config) {
  try { return !!(await VideoEncoder.isConfigSupported(config)).supported }
  catch { return false }
}
async function audioConfig(webm) {
  for (const codec of webm ? ['opus'] : ['mp4a.40.2','opus']) {
    const config = { codec, sampleRate, numberOfChannels:2, bitrate:160000 }
    if (window.AudioEncoder && (await AudioEncoder.isConfigSupported(config).catch(()=>null))?.supported) return config
  }
  return null
}
async function renderVideo(options, check, progress) {
  // Numeric argument retained for callers of the original 720/1080 helper.
  if (typeof options === 'number') {
    const size = sizeFor(options)
    options = { size, fps:project.fps, format:'mp4', codec:'avc', bitrate:recommendedBitrate(size,project.fps,'avc') }
  }
  const {size, fps, format, codec} = options
  if (!validSize(size) || !rates.includes(fps) || !videoFormats[format]?.some(([v])=>v===codec))
    throw Error('请检查导出尺寸、帧率及编码组合')
  const [width,height] = size
  const webm = format === 'webm', rate = exactFPS(fps)
  const [from,to] = options.range || [0,duration()]
  if (!(from>=0 && to>from && to<=duration()+1e-7)) throw Error('导出区间无效')
  const count = Math.ceil(round(to-from)*rate - 1e-6)
  const video = videoConfig(options)
  if (!await canEncode(video)) throw Error('当前浏览器不支持所选编码参数，请更换编码或降低分辨率。')
  const surface = document.createElement('canvas')
  surface.width = width
  surface.height = height
  const mix = await mixAudio(check,from,to)
  if(mix && options.delivery)sound.amplify(mix,options.delivery.m.gain)
  check()
  const audio = mix && await audioConfig(webm)
  if (mix && !audio) throw Error('当前浏览器不支持所需的音频编码，请更换格式或浏览器。')
  let edit
  if (audio?.codec === 'mp4a.40.2') {
    primingPromise ??= measurePriming(audio).catch(() => 0)
    const skipSamples = await primingPromise
    if (skipSamples) edit = { skipSamples, duration: mix.duration }
  }
  const library = webm ? WebMMuxer : Mp4Muxer
  const target = new library.ArrayBufferTarget()
  // mp4-muxer uses its frameRate option as the integer track timescale.
  // 30000/1001 therefore gets a timescale of 30000 and a sample delta of 1001.
  const timebase = Number.isInteger(fps) ? fps : Math.round(fps)*1000
  const muxer = new library.Muxer({
    target,
    video: {codec:webm ? (codec === 'vp9' ? 'V_VP9' : 'V_AV1') : codec, width, height,
      frameRate:webm ? rate : timebase},
    audio: audio ? {codec:webm ? 'A_OPUS' : audio.codec === 'opus' ? 'opus' : 'aac',
      sampleRate,numberOfChannels:2,edit} : undefined,
    ...(webm ? {durationMs:count/rate*1000} : {fastStart:'in-memory'}),
    firstTimestampBehavior: 'offset',
  })
  if (mix) {
    // Some Opus implementations deliver a negative timestamp for the initial pre-skip.
    let first
    await encodeSound(mix, audio, webm ? {
      addAudioChunk(chunk,meta) {
        first ??= chunk.timestamp
        muxer.addAudioChunk(chunk,meta,chunk.timestamp-first)
      }
    } : muxer, check)
  }
  let failure, encoded = 0
  const encoder = new VideoEncoder({
    output(chunk,meta) {
      try {
        muxer.addVideoChunk(chunk,meta)
        encoded++
      } catch (e) { failure = e }
    },
    error: e => failure = e,
  })
  const elements = new Map()
  async function frameFor(c, t, k = playerKey(c)) {
    if (isText(c.track)) return
    const m = source(c)
    if (!m) throw Error('部分素材丢失，请检查时间线。')
    if (m.kind === 'audio') return
    if (!elements.has(k)) {
      const el = mediaElement(m)
      elements.set(k, el)
      await ready(el, m.kind === 'image' ? 'load' : 'loadeddata')
      if (m.kind === 'video' && !el.videoWidth)
        throw Error('无法解码「' + m.name + '」的画面，请转为 H.264 MP4。')
    }
    if (m.kind === 'video') {
      const el = elements.get(k),
        at = mediaTime(el,(m.videoStart || 0) + clamp(c.offset + (t - c.start) * c.speed, 0, m.len - 0.001))
      if (Math.abs(at - el.currentTime) > 0.0001) {
        el.currentTime = at
        await ready(el, 'seeked')
      }
    }
  }
  try {
    encoder.configure(video)
    const ordered = project.clips.filter(c=>!project.tracks[c.track].hidden && c.start<to && end(c)>from &&
      (isText(c.track) || source(c)?.kind!=='audio')).sort((a,b)=>a.start-b.start)
    let upcoming=0, visible=[]
    for (let i = 0; i < count; i++) {
      check()
      if (failure) throw failure
      const t = from + i / rate
      while (upcoming<ordered.length && ordered[upcoming].start<=t+1e-8) visible.push(ordered[upcoming++])
      visible=visible.filter(c=>end(c)>t+1e-8)
      const clips=visible.sort(layerOrder)
      if (elements.size>12) {
        const keep=new Set(clips.map(playerKey))
        for (const c of clips) {
          const fx=transitions.at(c,t)
          if (fx) keep.add('edge-'+playerKey(fx.other))
        }
        for (const [key,el] of elements) if (!keep.has(key)) {
          el.removeAttribute('src')
          el.load?.()
          elements.delete(key)
        }
      }
      const frames = clips.map(c=>frameFor(c,t))
      for (const c of clips) {
        const fx = transitions.at(c,t)
        if (fx && fx.type!=='black' && fx.type!=='white')
          frames.push(frameFor(fx.other,fx.hold,'edge-'+playerKey(fx.other)))
      }
      await Promise.all(frames)
      compose(surface, clips, c=>elements.get(playerKey(c)),t,
        fx=>elements.get('edge-'+playerKey(fx.other)))
      const timestamp = Math.round(i / rate * 1e6)
      const frame = new VideoFrame(surface, { timestamp, duration: Math.round((i+1) / rate * 1e6) - timestamp })
      encoder.encode(frame, { keyFrame: i % Math.round(2 * rate) === 0 })
      frame.close()
      while (encoder.encodeQueueSize > 8) {
        await delay(4)
        check()
      }
      if (i % 4 === 0) progress(i / count)
    }
    await encoder.flush()
    if (failure) throw failure
    check()
    if (encoded !== count) throw Error('编码器未输出完整帧，请更换编码或降低分辨率。')
    muxer.finalize()
    return { blob: new Blob([target.buffer], { type: 'video/' + format }), hasAudio: !!mix }
  } finally {
    if (encoder.state !== 'closed') encoder.close()
    for (const el of elements.values())
      if (el.load) {
        el.removeAttribute('src')
        el.load()
      }
  }
}
function download(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name + (blob.type === 'video/webm' ? '.webm' : '.mp4')
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}
async function startExport(options, name) {
  exporting = true
  let cancelled = false
  const check = () => {
    if (cancelled) throw Error('已取消')
  }
  dialog.innerHTML =
    '<h2>正在导出视频</h2><progress max="1" value="0"></progress><p id="status">正在准备音视频…</p><div class="actions"><button class="secondary">取消导出</button></div>'
  const cancel = () => {
    cancelled = true
    $('.actions button').disabled = true
    $('#status').textContent = '正在取消…'
  }
  $('.actions button').onclick = cancel
  dialog.oncancel = (e) => {
    e.preventDefault()
    cancel()
  }
  try {
    const { blob, hasAudio } = await renderVideo(options, check, (value) => {
      $('progress').value = value
      $('#status').textContent = '正在合成画面 · ' + Math.floor(value * 100) + '%'
    })
    check()
    let report=''
    if(hasAudio && options.verify){
      $('#status').textContent='正在回读成片，检查响度…'
      try{report=await sound.verify(blob,check,options.delivery?.limit??-1)}
      catch{report='无法回读成片响度，请单独检查音轨'}
      check()
    }
    if(options.delivery)sound.clearDelivery()
    download(blob, name)
    modal(
      '导出完成',
      `<p>${esc(name)}.${blob.type.split('/')[1]} · ${(blob.size / 1048576).toFixed(1)} MB</p><p>${hasAudio ? '已写入音轨' : '本次导出没有音轨，请检查素材、轨道静音和片段音量。'}</p><p>${esc(report)}</p><p>已开始下载，可在浏览器的下载列表中查看。</p><div class="actions"><button class="secondary">再次下载</button><button class="primary">完成</button></div>`,
    )
    $('.actions .secondary').onclick = () => download(blob, name)
    $('.actions .primary').onclick = () => dialog.close()
  } catch (e) {
    if (cancelled) {
      dialog.close()
      toast('已取消导出')
    } else {
      console.error(e)
      modal('无法导出', '<p>' + esc(e.message) + '</p><p>请检查素材是否可播放，或尝试降低分辨率。</p>')
    }
  } finally {
    exporting = false
    framePreviews.schedule()
    dialog.oncancel = null
  }
}

const outputFields = ['container','codec','quality','outputFPS','widthPx','heightPx','bitrateMode','acceleration','mbps']
function exportDialog() {
  const range = studio.range()
  if (importing) return toast('请等待素材导入完成')
  let options, revision = 0
  modal('导出视频', `<div id="exportForm" class="formatGrid">
    <label class="wide">文件名<input type="text" id="exportName" maxlength="100" value="${esc(project.name)}"></label>
    ${range ? '<label class="wide">导出范围<select id="outputRange"><option value="all">完整时间线</option><option value="range" selected>选中区间 · '+timecode(range[0],true)+' 至 '+timecode(range[1],true)+' · 时长 '+timecode(range[1]-range[0],true)+'</option></select></label>' : ''}
    <label>封装格式<select id="container">${choices([['mp4','MP4'],['webm','WebM']],'mp4')}</select></label>
    <label>视频编码<select id="codec">${choices(videoFormats.mp4,'avc')}</select></label>
    <label>分辨率<select id="quality">${qualityChoices(project.ratio,'project',project.size)}</select></label>
    <label>帧率<select id="outputFPS">${rateChoices(project.fps)}</select></label>
    <div class="wide" id="customSize" hidden>宽 × 高（像素）${sizeInputs(project.size)}</div>
    <label>视频码率<select id="bitrateMode">${choices([['auto','推荐'],['low','低'],['medium','中'],['high','高'],['custom','自定义']],'auto')}</select></label>
    <label>编码加速<select id="acceleration">${choices([['no-preference','自动'],['prefer-hardware','硬件优先'],['prefer-software','软件优先']],'no-preference')}</select></label>
    <label id="customBitrate" hidden class="wide">目标码率（Mbps）<input type="number" id="mbps" min="0.1" max="300" step="0.1" value="10"></label>
    <label class="wide" id="normDelivery" hidden><select id="useNorm"><option>应用已分析的混音增益</option><option>保留原混音</option></select></label>
    <label class="wide">成片响度检查<select id="verifyMix"><option>应用增益时回读</option><option>始终回读</option></select></label>
    <div id="exportInfo" class="formatNote" aria-live="polite"></div>
    </div><p class="hint">视频在本机合成。隐藏轨道不参与导出，静音轨道不输出声音。</p>`,
    '开始导出', () => {
      if (options) {
        const base = $('#exportName').value.trim().replace(/\.(mp4|webm)$/i,'') || project.name
        startExport(options, base)
      }
      return false
    })
  const form = $('#exportForm'), note = $('#exportInfo'), submit = $('dialog .primary')
  const format = $('#container'), codec = $('#codec'), res = $('#quality'), mode = $('#bitrateMode')
  const accel = $('#acceleration')
  const stored = project.output
  let fixedFPS = !!stored?.outputFPS
  if (stored) {
    for (const key of outputFields) {
      const control = $('#'+key)
      if (key==='codec') codec.innerHTML = choices(videoFormats[format.value],'')
      if (control.tagName==='SELECT') {
        if ([...control.options].some(option=>option.value===stored[key])) control.value = stored[key]
      } else if (Number.isFinite(+stored[key]) && +stored[key]>=+control.min && +stored[key]<=+control.max)
        control.value = stored[key]
    }
  }
  function message(text,error = false) {
    note.textContent = text
    note.classList.toggle('invalid',error)
  }
  async function update(e) {
    if (e?.target.id === 'exportName') return
    const seq = ++revision
    options = null
    submit.disabled = true
    if (e?.target === format) codec.innerHTML = choices(videoFormats[format.value],'')
    const custom = res.value === 'custom'
    $('#customSize').hidden = !custom
    $('#customBitrate').hidden = mode.value !== 'custom'
    const size = custom ? readSize() : res.value === 'project' ? project.size : sizeFor(+res.value)
    if (!custom) {
      $('#widthPx').value = size[0]
      $('#heightPx').value = size[1]
    }
    if (!validSize(size)) return message(sizeHelp,true)
    if (mode.value === 'custom' && (!$('#mbps').validity.valid || !+$('#mbps').value))
      return message('请输入 0.1 到 300 Mbps 的码率。',true)
    if (e) {
      project.output = Object.fromEntries(outputFields.map(key=>[key,$('#'+key).value]))
      if (e.target.id==='outputFPS') fixedFPS = true
      if (!fixedFPS) delete project.output.outputFPS
      save()
    }
    const fps = +$('#outputFPS').value, webm = format.value === 'webm'
    if (!window.VideoEncoder) return message('此页面无法使用视频编码器，请用新版桌面浏览器打开本地文件或 HTTPS 网站。',true)
    message('正在检测本机编码能力…')
    const candidates = videoFormats[format.value].map(([key,label]) => {
      const bitrate = mode.value === 'custom' ? Math.round(+$('#mbps').value * 1e6) :
        recommendedBitrate(size,fps,key,mode.value)
      return { size, fps, format:format.value, codec:key, label, bitrate }
    })
    const modes = Array.from(accel.options,o=>o.value)
    const matrix = await Promise.all(candidates.map(c=>Promise.all(modes.map(acceleration =>
      canEncode(videoConfig({...c,acceleration}))))))
    const audio = await audioConfig(webm)
    if (revision !== seq || !form.isConnected) return
    matrix.forEach((row,i) => {
      codec.options[i].disabled = !row.some(Boolean)
      codec.options[i].textContent = candidates[i].label + (row.some(Boolean) ? '' : '（不可用）')
    })
    if (!matrix[codec.selectedIndex]?.some(Boolean)) {
      const available = matrix.findIndex(row => row.some(Boolean))
      if (available < 0) return message('本机不支持当前编码组合。请降低尺寸、帧率或改用其他封装格式。',true)
      codec.selectedIndex = available
    }
    const row = matrix[codec.selectedIndex]
    row.forEach((ok,i)=>accel.options[i].disabled = !ok)
    if (!row[accel.selectedIndex]) accel.selectedIndex = row.indexOf(true)
    const c = candidates[codec.selectedIndex]
    const bounds = $('#outputRange')?.value==='range' ? range : null
    const fileMB = (c.bitrate + (audio?.bitrate || 0))*(bounds ? bounds[1]-bounds[0] : duration())/8e6
    const estimated = fileMB >= 1000 ? (fileMB/1000).toFixed(2)+' GB' : fileMB.toFixed(1)+' MB'
    const audioName = audio ? (audio.codec === 'opus' ? 'Opus' : 'AAC') : '无可用音频编码器'
    const lines = [size.join(' × ') + '  ·  ' + fps + ' fps  ·  ' + c.bitrate/1e6 + ' Mbps  ·  约 ' + estimated,
      c.label + '  ·  ' + audioName + '  ·  ' + (row[1] ? '本机支持硬件优先' : '未检测到硬件编码支持')]
    if (!validSize(size,project.ratio)) lines.push('导出比例与工程不同，保留原构图并补黑边。')
    if (fps !== project.fps) lines.push('将按导出帧率重新采样，工程帧率不变。')
    if (fileMB > 1000) lines.push('成片较大，导出需要充足内存。可降低码率或分段导出。')
    if (!audio) lines.push('若有声音，请切换格式或浏览器。')
    const plan=sound.match(bounds)
    $('#normDelivery').hidden=!plan
    const delivery=plan&&!$('#useNorm').selectedIndex?plan:null
    if(delivery)lines.push('混音增益 '+delivery.m.gain.toFixed(2)+' dB · 导出后复测')
    else if(sound.pending())lines.push('没有应用增益，请确认范围、音量与分析时一致。')
    message(lines.join('\n'))
    options = {...c, acceleration:accel.value, range:bounds,delivery,verify:!!delivery||project.clips.some(c=>c.gainDb)||!!$('#verifyMix').selectedIndex}
    submit.disabled = false
  }
  form.oninput = update
  update()
}
$('#export').onclick = exportDialog
