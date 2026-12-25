'use strict'
// Capture runs on the user's loopback service. Never put source URLs or the pairing key in projects.
const liveCapture = (() => {
  const base = 'http://127.0.0.1:19372'
  const same = location.origin === base || location.origin === 'http://localhost:19372'
  const endpoint = (same ? '' : base) + '/api/live'
  const button = $('#liveOpen'), stopButton = $('#liveStop')
  let state = null, pairing = '', lastFolder = '', lastNotice = '', lastProject = null
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

  function connect() {
    const popup = window.open(base+'/pair.html','_blank','popup,width=480,height=340')
    if (!popup) throw Error('请允许弹出授权窗口，或直接使用启动脚本打开的本机页面。')
    return new Promise((resolve,reject)=>{
      const {port1,port2} = new MessageChannel()
      let ready = false
      function finish(error) {
        clearInterval(pollWindow)
        clearTimeout(timer)
        window.removeEventListener('message',onReady)
        dialog.removeEventListener('close',cancel)
        port1.close()
        popup.close()
        if (error) reject(Error(error))
        else resolve()
      }
      function cancel() { finish('已取消连接。') }
      function onReady(event) {
        if (ready || event.origin !== base || event.source !== popup || event.data !== 'qj-ready') return
        ready = true
        clearTimeout(timer)
        popup.postMessage('qj-connect',base,[port2])
      }
      const pollWindow = setInterval(()=>{ if (popup.closed) cancel() },300)
      const timer = setTimeout(()=>finish('请先启动本机录制服务。首次使用请从启动页下载安装对应系统的运行环境。'),8000)
      window.addEventListener('message',onReady)
      dialog.addEventListener('close',cancel)
      port1.onmessage = event => {
        if (typeof event.data !== 'string' || !event.data) return cancel()
        pairing = event.data
        finish()
      }
    })
  }

  async function call(action, params = {}, keepalive = false) {
    const headers = {'Content-Type':'application/json'}
    if (!same) headers['X-QJ-Key'] = pairing
    const controller = new AbortController()
    const timer = setTimeout(()=>controller.abort(), action === 'segment' ? 45000 : 8000)
    try {
      const response = await fetch(endpoint, {
        method:'POST', credentials:'omit', cache:'no-store', redirect:'error', headers, keepalive,
        body:JSON.stringify({action,...params}), signal:controller.signal,
      })
      if (!response.ok) {
        if (response.status === 403) pairing = ''
        const info = await response.json().catch(()=>null)
        throw Error(info?.error || '本机录制服务版本不匹配，请重新启动新版服务。')
      }
      if (action === 'segment') {
        const blob = await response.blob()
        return new File([blob],response.headers.get('X-QJ-Name'), {
          type:'video/mp4', lastModified:Number(response.headers.get('X-QJ-Time')),
        })
      }
      return await response.json()
    } catch (e) {
      if (e.name === 'AbortError' || e instanceof TypeError)
        throw Error('连接本机服务失败。请先启动本机录制服务，并允许浏览器访问本机网络。')
      throw e
    } finally {
      clearTimeout(timer)
    }
  }
  function refresh() {
    const s = state
    const status = !s ? '拉流录制' : s.stopping ? '正在收尾' :
      !s.count ? '正在拉流' : '录制中'
    button.classList.toggle('recording',!!s)
    button.querySelector('span').textContent = s ? status + ' ' + timecode(s.elapsed) + ' · ' + s.next + ' 段' : status
    button.title = s ? '查看录制状态与本机目录' : '从 RTMP / RTMPS 直播源录制'
    stopButton.hidden = !s
    stopButton.disabled = !!s?.stopping
    const summary = $('#liveSummary')
    if (s && summary) summary.textContent = status + ' · ' + timecode(s.elapsed) + ' · 已导入 ' + s.next +
      ' 段 / 已录好 ' + s.count + ' 段' +
      (s.directory ? ' · 工程已存 '+s.archived+' 段' : '') +
      (s.archiveError ? '\n'+s.archiveError : '') + (s.notice ? '\n' + s.notice : '')
  }
  function open() {
    if (lastProject!==project.id) {
      lastProject = project.id
      lastFolder = lastNotice = ''
    }
    if (state) {
      modal('拉流录制', `<div class="formatNote" id="liveSummary"></div>
        <p>${state.append ? '已完成的分段会追加到 V1 末尾。V1 锁定时只加入素材库。' : '已完成的分段只加入素材库。'}
        可关闭此窗口继续剪辑。导出时暂缓导入，录制会继续。</p>
        <p class="hint">保存位置<br>${esc(lastFolder)}</p>`,
        '停止录制', () => stop())
      $('dialog .secondary').textContent = '继续剪辑'
      $('dialog .primary').disabled = state.stopping
      refresh()
      return
    }
    modal('拉流录制', `<div class="formatGrid" id="liveForm">
      <label class="wide">直播地址<input type="text" id="streamURL" autocomplete="off" spellcheck="false"
        placeholder="rtmp://服务器/应用/直播流" maxlength="4096"></label>
      <label>目标分段时长<select id="segmentSeconds">
        <option value="2">2 秒</option><option value="4" selected>4 秒</option><option value="10">10 秒</option></select></label>
      <label>分段去向<select id="liveTarget"><option value="v1">素材库 + V1 末尾</option><option value="bin">仅加入素材库</option></select></label>
      <label class="wide">录制方式<select id="liveMode"><option value="copy">原码录制 · 按关键帧分段</option>
        <option value="transcode">兼容转码 · H.264 + AAC</option></select></label>
      <div id="liveFeedback" class="formatNote" aria-live="polite"></div>
      </div><p class="hint">支持 RTMP / RTMPS。原码模式推荐 H.264 + AAC。每段完成后即可剪辑，停止时会保存尾段。分段原件保留在本机，浏览器也会缓存一份。</p>
      <p class="hint">${disk?.folder ? '自动保存到 '+esc(disk.folder.name)+' / '+recordingSubdir+'，录制服务另保留原件。' : '当前工程未关联文件夹，分段保存在本机录制服务目录。'}</p>
      ${lastFolder ? '<p class="hint">上次录制目录<br>'+esc(lastFolder)+'</p>' : ''}`,
      '开始录制', () => { start(); return false })
    const feedback = $('#liveFeedback')
    feedback.textContent = lastNotice || (same || pairing ? '录制和剪辑均在本机完成。' :
      '请先运行解压目录中的 Start-QCut 启动脚本。首次开始录制时，在本机弹窗点击「允许连接」。')
    $('#streamURL').focus()
  }
  async function start() {
    const form = $('#liveForm'), feedback = $('#liveFeedback')
    const fail = message => {
      feedback.textContent = message
      feedback.classList.add('invalid')
    }
    if (!project || importing || exporting || busy || state) return fail('请等待当前操作完成。')
    const url = $('#streamURL').value.trim()
    if (!/^rtmps?:\/\/[^/\s]+\/\S+$/i.test(url)) return fail('请填写完整的 RTMP 或 RTMPS 地址。')
    const app = project
    const session = Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('')
    const append = $('#liveTarget').value === 'v1', seconds = +$('#segmentSeconds').value
    const transcode = $('#liveMode').value === 'transcode'
    const submit = $('dialog .primary')
    submit.disabled = true
    feedback.textContent = '正在连接本机录制服务…'
    feedback.classList.remove('invalid')
    let issued = false
    try {
      if (!same && !pairing) {
        feedback.textContent = '请在本机授权窗口点击「允许连接」。'
        await connect()
        if (!form.isConnected || !dialog.open || project !== app) return
        feedback.textContent = '正在连接本机录制服务…'
      }
      const directory = await recordingDirectory(disk?.folder)
      const check = await call('check')
      if (!check.available) throw Error('未找到 FFmpeg。请安装 FFmpeg 后重试。')
      if (!form.isConnected || !dialog.open || project !== app) return
      issued = true
      const info = await call('start',{session,url,seconds,transcode})
      if (!form.isConnected || !dialog.open || project !== app) {
        await call('stop',{session})
        return
      }
      lastFolder = (directory ? disk.folder.name+'/'+recordingSubdir+' · 录制服务原件 ' : '')+info.folder
      lastNotice = ''
      const s = state = {session,append,elapsed:0,next:0,count:0,stopping:false,notice:'',app,
        directory,archived:0,files:new Map(),archiveError:''}
      dialog.close()
      refresh()
      poll(s)
    } catch (e) {
      if (issued) call('stop',{session}).catch(()=>{})
      fail(e.message)
    } finally {
      submit.disabled = false
    }
  }

  function appendSegment(s,m) {
    const initial = project.autoMatch
    if (initial) matchSource(m)
    media.set(m.id,m)
    project.assetIds.push(m.id)
    const add = s.append && !project.tracks[0].lock
    if (add) {
      const c = clip(m.id,0,appendTime(0),m.len)
      project.clips.push(c)
      recordings.appended(c)
      // Undoing a prior edit must not remove subsequently received footage.
      for (const snapshot of [...historyBack,...historyNext]) {
        const start = snapshot.clips.reduce((t,item)=>item.track === 0 ? Math.max(t,end(item)) : t,0)
        snapshot.clips.push({...c,start})
      }
      if (project.clips.length === 1) {
        selected = c.id
        propTab = 0
        fitScale()
      } else if (+zoom.value === 0 && duration() > fitDuration) fitScale()
    } else if (s.append) {
      s.notice = 'V1 已锁定，新分段只加入素材库。'
    }
    if (initial) {
      for (const snapshot of [...historyBack,...historyNext]) {
        if (snapshot.autoMatch) Object.assign(snapshot, {autoMatch:false,ratio:project.ratio,size:project.size,fps:project.fps})
      }
    }
    if (initial || (add && project.clips.length === 1)) render()
    else {
      if (tab === 0) {
        $('#lib .empty')?.remove()
        appendAssetCard(m)
        assetSelection.update()
        $('#lib .libTitle span').textContent = $('#lib .grid').childElementCount
      }
      if (add) {
        timeline()
        buttons()
        if (!playing && now >= appendTime(0)-m.len-1e-6) sync()
      }
    }
    save()
  }

  function readyForImport() {
    return !importing && !exporting && !busy && !timelineDragging &&
      (!dialog.open || !!$('#liveSummary'))
  }
  // Archiving is independent of timeline updates. During export or dragging,
  // keep only disk handles for the queued files instead of retaining MP4 blobs.
  async function drain(s) {
    while (state===s && s.directory && s.archived<s.count) {
      const index = s.archived
      const file = await call('segment',{session:s.session,index})
      try {
        const handle = await archiveSegment(s.directory,file)
        s.files.set(index,handle)
        s.archived++
        refresh()
      } catch (e) {
        s.archiveError = '工程文件夹写入失败，请从录制服务目录取回未同步的分段。'+e.message
        s.directory = null
        toast(s.archiveError)
      }
    }
    while (state === s && s.next < s.count && readyForImport()) {
      if (!s.pending) {
        const handle = s.files.get(s.next)
        const saved = handle && await handle.getFile().catch(()=>null)
        const file = saved || await call('segment',{session:s.session,index:s.next})
        if (project !== s.app) return
        s.pending = await loadFile(file,true,saved ? 'recording' : null)
      }
      if (!readyForImport() || project !== s.app) return
      appendSegment(s,s.pending)
      s.files.delete(s.next)
      s.pending = null
      s.next++
      refresh()
    }
  }
  function finish(s,message) {
    if (state !== s) return
    state = null
    if (s.archiveError) message = [message,s.archiveError].filter(Boolean).join(' ')
    if (saving) persist()
    lastNotice = message || ('录制结束，已导入 ' + s.next + ' 个分段。')
    refresh()
    if ($('#liveSummary')) dialog.close()
    if (message && !dialog.open) {
      modal('录制已停止', '<p>'+esc(message)+'</p><p>已导入 '+s.next+' 个分段。请保留原始文件。</p><p class="hint">'+esc(lastFolder)+'</p>')
    } else toast(lastNotice)
  }
  async function poll(s) {
    let misses = 0
    while (state === s) {
      try {
        const result = await call(s.stopping ? 'stop' : 'status',{session:s.session})
        if (state !== s) return
        misses = 0
        s.elapsed = result.elapsed
        s.count = result.count
        s.stopping ||= result.stopping || result.closed
        s.notice = result.error || ''
        refresh()
        try {
          await drain(s)
        } catch (e) {
          await call('stop',{session:s.session}).catch(()=>{})
          finish(s,'导入分段失败。' + e.message + ' 请从本机录制目录取回原件。')
          return
        }
        if (result.closed && s.next === s.count) {
          finish(s,result.error || (!s.next ? '未收到完整分段。' : ''))
          return
        }
      } catch (e) {
        if (++misses >= 4) {
          await call('stop',{session:s.session}).catch(()=>{})
          finish(s,e.message)
          return
        }
        s.notice = '正在重新连接本机服务…'
        refresh()
      }
      await wait(s.stopping ? 350 : 850)
    }
  }
  function stop() {
    if (!state || state.stopping) return
    state.stopping = true
    refresh()
    call('stop',{session:state.session}).catch(()=>{})
  }
  button.onclick = open
  stopButton.onclick = stop
  window.addEventListener('beforeunload',e=>{
    if (!state) return
    e.preventDefault()
    e.returnValue = true
  })
  window.addEventListener('pagehide',()=>{
    if (state) call('stop',{session:state.session},true).catch(()=>{})
  })
  return { get active() { return !!state }, stop }
})()
