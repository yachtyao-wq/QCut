'use strict'
// Only join consecutive files produced by our recorder. Edits remain independent clips.
const recordings = (() => {
  const fileName = /^(\d{8}-\d{6}-[a-f\d]{6})-(\d{6})\.mp4$/
  const byClip = new Map()
  const near = (x,y) => Math.abs(x-y)<.00001
  const name = c => fileName.exec(media.get(c.mid)?.name || '')
  function follows(a,b) {
    if (!a || a.track!==b.track || !near(end(a),b.start) || a.speed!==1 || b.speed!==1 ||
        !!a.audioOnly!==!!b.audioOnly) return false
    if (a.mid===b.mid) return near(a.offset+a.len,b.offset)
    const left = name(a), right = name(b)
    return left && right && left[1]===right[1] && +left[2]+1===+right[2] &&
      near(a.offset+a.len,media.get(a.mid).len) && near(b.offset,0)
  }
  function groups(clips) {
    const result = []
    for (const c of clips) {
      const last = result.at(-1)
      if (last && follows(last.at(-1),c)) last.push(c)
      else result.push([c])
    }
    return result
  }
  // Repackage encoded packets without a decode/encode round trip. Keep the
  // audio packets that straddle a video keyframe, including negative AAC PTS.
  async function remux(parts,video,check,audioEnd) {
    const {Input,BlobSource,MP4,EncodedPacketSink,EncodedVideoPacketSource,EncodedAudioPacketSource,
      Output,BufferTarget,Mp4OutputFormat} = ClipReader
    const target = new BufferTarget()
    const format = new Mp4OutputFormat({fastStart:video ? 'fragmented' : 'in-memory'})
    const output = new Output({target,format})
    let streams, mime
    let slice = performance.now()
    try {
      for (const {file,offset} of parts) {
        check()
        const input = new Input({source:new BlobSource(file),formats:[MP4]})
        try {
          const tracks = []
          const picture = await input.getPrimaryVideoTrack()
          const base = offset - await picture.getFirstTimestamp()
          if (video) tracks.push(picture)
          const audio = await input.getPrimaryAudioTrack()
          if (audio) tracks.push(audio)
          if (!tracks.length) return null
          const configs = await Promise.all(tracks.map(t=>t.getDecoderConfig()))
          const type = 'video/mp4; codecs="'+configs.map(c=>c.codec).join(',')+'"'
          if (!streams) {
            mime = type
            streams = tracks.map((track,i)=>{
              if (video && !i) {
                const src = new EncodedVideoPacketSource('avc')
                output.addVideoTrack(src)
                return src
              }
              const src = new EncodedAudioPacketSource('aac')
              output.addAudioTrack(src)
              return src
            })
            await output.start()
          }
          if (mime!==type) throw Error('分段编码发生变化')
          await Promise.all(tracks.map(async (track,i)=>{
            const config = configs[i]
            const isVideo = track===picture
            if (isVideo ? !config.codec.startsWith('avc1') : !config.codec.startsWith('mp4a.40'))
              throw Error('不支持连续封装的编码')
            let first = true
            for await (const packet of new EncodedPacketSink(track).packets()) {
              if (video && performance.now()-slice>5) {
                // Yield between batches of packets while the previous clip plays.
                await new Promise(resolve=>setTimeout(resolve,0))
                slice = performance.now()
              }
              check()
              let timestamp = packet.timestamp+base, duration = packet.duration
              if (!isVideo && config.codec==='mp4a.40.2') {
                // RTMP carries millisecond timestamps. Keep adjacent AAC-LC
                // packets on the sample grid when rounding is the only drift.
                const span = 1024/config.sampleRate
                if (Math.abs(timestamp-audioEnd)<.002) timestamp = audioEnd
                if (Math.abs(duration-span)<.002) duration = span
                audioEnd = timestamp+duration
              }
              const timed = packet.clone({timestamp,duration})
              await streams[i].add(timed, first ? {decoderConfig:config} : undefined)
              first = false
            }
          }))
        } finally { input.dispose() }
      }
      await output.finalize()
      return {data:target.buffer,mime,audioEnd}
    } finally {
      if (output.state==='started') await output.cancel()
    }
  }

  // Decode a contiguous run as a single AAC stream. Gain, fades and cuts
  // still belong to individual clips in the offline mixer.
  async function audioBuffer(clips,ctx,check) {
    const origin = clips[0].start-clips[0].offset
    const parts = []
    let previous
    for (const c of clips) {
      if (c.mid!==previous) parts.push({file:media.get(c.mid).file,offset:c.start-c.offset-origin})
      previous = c.mid
    }
    if (parts.length<2) return
    let reader
    try {
      const joined = await remux(parts,false,check)
      if (!joined) return
      reader = await audioReader({file:new Blob([joined.data],{type:'audio/mp4'}),kind:'audio'},ctx)
      const len = end(clips.at(-1))-origin
      const buffer = reader.buffer || await audioSection(reader,{offset:0,len,speed:1},check)
      if (buffer) return {buffer,origin}
    } catch (e) {
      check()
      console.debug('连续音频读取失败，使用分段解码',e.message)
    } finally { reader?.input?.dispose() }
  }

  // The fragmented preview muxer buffers an entire input file. For long
  // segments use native range decoding and the same lookahead as normal cuts.
  const smallSegment = c => (media.get(c.mid)?.file?.size || 0) <= 24*1024*1024
  function register(clips) {
    const first = clips[0]
    if (!name(first) || !clips.every(smallSegment) || first.speed!==1 || (!liveCapture.active && first.mid===clips.at(-1).mid)) return
    const run = {key:'recording-'+first.id, origin:first.start-first.offset,clips,index:0,until:-Infinity,starts:[]}
    for (const c of clips) byClip.set(c,run)
  }
  function start() {
    if (!window.MediaSource) return
    for (const track of trackIds('video')) {
      if (project.tracks[track].hidden) continue
      for (const clips of groups(laneClips(track).filter(c=>end(c)>now))) register(clips)
    }
  }
  function appended(c) {
    if (!playing || !window.MediaSource || project.tracks[c.track].hidden || end(c)<=now) return
    const last = laneClips(c.track).at(-2)
    const run = byClip.get(last)
    if (!run || !smallSegment(c) || !follows(last,c) || run.ms?.readyState==='ended') return register([c])
    run.clips.push(c)
    byClip.set(c,run)
  }
  function dispose(run) {
    run.closed = true
    for (const c of run.clips) byClip.delete(c)
    if (!run.el) return
    players.delete(run.key)
    disconnectPreview(run.el)
    run.el.onloadedmetadata = run.el.onloadeddata = run.el.onseeked = run.el.onerror = null
    run.el.pause()
    run.el.removeAttribute('src')
    run.el.load()
    URL.revokeObjectURL(run.url)
  }
  function stop() {
    for (const run of new Set(byClip.values())) dispose(run)
  }
  function fallback(run) {
    if (run.closed) return
    dispose(run)
    queueMicrotask(()=>{ if (playing) sync() })
  }
  function attach(run) {
    run.ms = new MediaSource()
    run.url = URL.createObjectURL(run.ms)
    run.el = mediaElement({kind:'video',url:run.url})
    run.ms.addEventListener('sourceopen',()=>pump(run),{once:true})
    return run.el
  }
  // Feed the active decoder ahead of the cut. No need to keep an entire live
  // recording in memory. The same element and clock survive each boundary.
  async function pump(run) {
    if (run.busy || run.closed || run.ms?.readyState!=='open' || run.buffer?.updating) return
    if (run.until-now>2) return
    run.busy = true
    try {
      if (run.index===run.clips.length) {
        if (run.until-now < (liveCapture.active ? .1 : .25)) run.ms.endOfStream()
        return
      }
      const c = run.clips[run.index]
      const offset = c.start-c.offset-run.origin
      const check = ()=>{ if (run.closed) throw Error('预览已停止') }
      const part = await remux([{file:media.get(c.mid).file,offset}],true,check,run.audioEnd)
      check()
      if (!run.buffer) {
        run.mime = part.mime
        run.buffer = run.ms.addSourceBuffer(part.mime)
        run.buffer.onerror = ()=>fallback(run)
        run.buffer.onupdateend = ()=>pump(run)
      }
      if (run.mime!==part.mime) throw Error('分段编码发生变化')
      run.buffer.appendBuffer(part.data)
      run.audioEnd = part.audioEnd
      run.starts.push(offset)
      do {
        run.until = end(run.clips[run.index++])
      } while (run.clips[run.index]?.mid===c.mid)
    } catch {
      fallback(run)
    } finally { run.busy = false }
  }
  function update(c) {
    const run = byClip.get(c)
    if (!run || !run.el) return
    // A browser can accept a fragment but fail to advance across a timestamp gap.
    if (run.position!==run.el.currentTime) {
      run.position = run.el.currentTime
      run.progress = performance.now()
    } else if (performance.now()-run.progress>1500) return fallback(run)
    // MSE can extend a removal through the next video keyframe. Never
    // cut into a GOP needed by the playhead. Keep the preceding file and
    // at least eight seconds of history, in the media element's timebase.
    if (run.buffer && !run.buffer.updating && !run.busy && run.ms.readyState==='open') {
      const time = run.el.currentTime
      let drop = 0
      while (drop+2<run.starts.length && run.starts[drop+2]<=time &&
             run.starts[drop+1]<=time-8) drop++
      if (drop) {
        // Stop short of the boundary to tolerate MP4 timestamp rounding.
        const cutoff = run.starts[drop]-.1
        run.starts.splice(0,drop)
        if (cutoff>0) {
          try { run.buffer.remove(0,cutoff) } catch { fallback(run) }
          return
        }
      }
    }
    pump(run)
  }
  function retire(key) {
    if (!key.startsWith('recording-')) return false
    for (const run of byClip.values()) {
      if (run.key===key && now>=end(run.clips.at(-1))) {
        dispose(run)
        return true
      }
    }
    return false
  }
  const offset = c=>byClip.has(c) ? c.start-byClip.get(c).origin : c.offset+(media.get(c.mid)?.videoStart || 0)
  return {groups,audioBuffer,start,stop,appended,attach,update,retire,offset,fallback,
    run:c=>byClip.get(c),isSegment:file=>fileName.test(file.name)}
})()
