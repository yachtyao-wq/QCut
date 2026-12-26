'use strict'
// Cache source-time peaks only. Cuts of the same file share these arrays.
// Readers are released once visible work finishes or the project changes.
const waveforms = (() => {
  const hz = 200, seconds = 12, samples = hz * seconds
  const cache = new WeakMap()
  let frame = 0, running = false, queue = [], generation = 0

  // Individual blocks keep an edited excerpt cheap to reopen. Caching is
  // optional: a missing or full IndexedDB must not block the editor.
  const blockKey = (id, index) => ['peaks-v1', id, index]
  function remove(id, settings) {
    settings.delete(IDBKeyRange.bound(blockKey(id, 0), blockKey(id, Number.MAX_SAFE_INTEGER)))
  }
  async function cached(m,index) {
    if (!db) return
    try {
      const block = await request(store('settings').get(blockKey(m.id,index)))
      if (block instanceof Float32Array && block.length === samples) return block
    } catch {}
  }
  function remember(m,index,peaks) {
    if (!db || !media.has(m.id)) return
    try {
      request(store('settings','readwrite').put(peaks,blockKey(m.id,index))).catch(() => {})
    } catch {}
  }
  function refresh() {
    if (!frame) frame = requestAnimationFrame(render)
  }
  function clear() {
    generation++
    queue = []
    cancelAnimationFrame(frame)
    frame = 0
  }
  // Reduce all channels into 5 ms peak windows without retaining decoded PCM.
  function collect(peaks, buffer, timestamp, start) {
    const rate = buffer.sampleRate
    const offset = Math.round((start - timestamp) * rate)
    const first = Math.max(0, Math.floor(-offset * hz / rate))
    const last = Math.min(samples, Math.ceil((buffer.length - offset) * hz / rate))
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch)
      for (let i = first; i < last; i++) {
        let peak = peaks[i]
        const stop = Math.min(data.length, offset + Math.round((i + 1) * rate / hz))
        for (let j = Math.max(0, offset + Math.round(i * rate / hz)); j < stop; j++)
          peak = Math.max(peak, Math.abs(data[j]))
        peaks[i] = peak
      }
    }
  }
  async function process() {
    if (running || !queue.length || !project) return
    running = true
    const epoch = generation
    let reader, owner
    try {
      while (epoch === generation && queue.length) {
        if (exporting) { await delay(120); continue }
        const { m, state, index } = queue.shift()
        if (state.failed || state.blocks.has(index)) continue
        try {
          const hit = await cached(m, index)
          if (epoch !== generation) break
          if (hit) {
            state.blocks.set(index,hit)
            state.version++
            refresh()
            continue
          }
          if (owner !== m.file) {
            reader?.input?.dispose()
            reader = null
            owner = m.file
            reader = await audioReader(m, new OfflineAudioContext(2, 1, sampleRate), true)
            if (!reader) throw Error('素材没有音轨')
          }
          if (epoch !== generation) break
          const start = index * seconds + (m.videoStart || 0)
          const peaks = new Float32Array(samples)
          if (reader.buffer) collect(peaks, reader.buffer, 0, start)
          else {
            let stamp = performance.now()
            for await (const part of reader.sink.buffers(Math.max(0, start - 0.12), start + seconds)) {
              if (epoch !== generation) return
              collect(peaks, part.buffer, part.timestamp, start)
              if (performance.now() - stamp > (playing ? 3 : 9)) {
                await delay(playing ? 32 : 1)
                stamp = performance.now()
              }
            }
          }
          if (epoch !== generation) break
          remember(m,index,peaks)
          state.blocks.set(index,peaks)
          state.version++
        } catch (e) {
          state.failed = true
          console.warn('无法生成音频波形', e)
        }
        if (epoch === generation) refresh()
        await delay(playing ? 18 : 2)
      }
    } finally {
      reader?.input?.dispose()
      running = false
      if (queue.length) refresh()
    }
  }

  function render() {
    frame = 0
    queue = []
    if (!project) return
    const nodes = $$('.waveform')
    if (!nodes.length) return
    const clips = new Map(project.clips.map(c=>[c.id,c]))
    const left = viewport.scrollLeft, right = left + viewport.clientWidth
    const ratio = Math.min(2,window.devicePixelRatio || 1)
    const pending = new Set()
    for (const node of nodes) {
      const c = clips.get(node.parentElement.dataset.id)
      const m = media.get(c?.mid)
      if (!m?.file) continue
      const x = xAt(c.start)
      const begin = Math.max(0, Math.floor(left - x - 32))
      const stop = Math.ceil(Math.min(c.len * pixels, right - x + 32))
      const width = stop - begin
      const height = node.clientHeight
      if (width <= 0 || !height) continue
      let state = cache.get(m.file)
      if (!state) {
        state = {blocks:new Map(), version:0, failed:false}
        cache.set(m.file,state)
      }
      const srcTime = u => c.offset + u / pixels * c.speed
      const first = Math.floor(srcTime(begin) / seconds)
      const last = Math.ceil(Math.min(m.len,srcTime(stop)) / seconds)
      let loading = false
      for (let i = first; i < last && !state.failed; i++) {
        if (state.blocks.has(i)) continue
        loading = true
        const id = m.id + '/' + i
        if (!pending.has(id)) {
          pending.add(id)
          const at = clamp(now - c.start,0,c.len) * c.speed + c.offset
          queue.push({ m, state, index:i, distance:Math.abs(i - Math.floor(at / seconds)) })
        }
      }
      const key = [m.id,state.version,state.failed,begin,width,height,pixels,ratio,c.offset,c.speed,
        c.len,c.fadeIn,c.fadeOut,c.volume,project.tracks[c.track].mute].join()
      if (node.dataset.view === key) continue
      node.dataset.view = key
      node.dataset.state = state.failed ? 'error' : loading ? 'loading' : 'ready'
      const label = node.parentElement.querySelector('.clipName span')
      label.dataset.wave = state.failed ? ' · 波形不可用' : loading ? ' · 读取波形中…' : ''
      node.style.left = begin + 'px'
      node.style.width = width + 'px'
      node.width = Math.ceil(width * ratio)
      node.height = Math.ceil(height * ratio)
      const ctx = node.getContext('2d')
      ctx.scale(ratio,ratio)
      const mid = height / 2
      ctx.fillStyle = '#d6c9ff52'
      ctx.fillRect(0,mid,width,1)
      ctx.fillStyle = project.tracks[c.track].mute ? '#ada9bd' : '#d4bfff'
      // Only allocate a canvas as wide as the viewport, even at maximum zoom.
      const step = width > 140 ? 2 : 1
      for (let u = 0; u < width; u += step) {
        const a = Math.floor(srcTime(begin+u) * hz)
        const b = Math.ceil(srcTime(begin+u+step) * hz)
        let peak = 0
        for (let i = a; i < b; i++) {
          const block = state.blocks.get(Math.floor(i / samples))
          if (block) peak = Math.max(peak, block[i % samples])
          else i += samples - (i % samples) - 1
        }
        if (!peak) continue
        const t = c.start + (begin + u + 0.5) / pixels
        const h = Math.sqrt(Math.min(1,peak)) * clipGain(c,t) * mid
        if (h > 0) ctx.fillRect(u,mid-h,1,Math.max(1,2*h))
      }
    }
    queue.sort((a,b) => a.distance - b.distance)
    process()
  }
  return { refresh, clear, remove }
})()
