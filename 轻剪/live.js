'use strict'
// Capture runs on the user's loopback service. Never put source URLs or the pairing key in projects.
const maxSegmentSeconds = 3600
const validSegmentSeconds = value=>Number.isInteger(value) && value>=1 && value<=maxSegmentSeconds
const liveCapture = (() => {
  const presets = [[10,'10 秒'],[30,'30 秒'],[60,'1 分钟'],[300,'5 分钟']]
  const segmentLabel = seconds=>presets.find(([v])=>v===seconds)?.[1] || seconds+' 秒'
  const base = 'http://127.0.0.1:19372'
  const same = location.origin === base || location.origin === 'http://localhost:19372'
  const endpoint = (same ? '' : base) + '/api/live'
  const button = $('#liveOpen'), stopButton = $('#liveStop')
  let state = null, pairing = '', lastFolder = '', lastNotice = '', lastProject = null
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

  const wakeURL = 'qcut-recorder://start'
  const popupOptions = 'popup,width=490,height=390'
  const platform = navigator.userAgentData?.platform || navigator.platform
  const desktop = !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) &&
    !(/Mac/i.test(platform) && navigator.maxTouchPoints>1)
  const canLaunch = desktop && /Win|Mac/i.test(platform)
  function helpPanel() {
    if (!desktop) return '<div id="runtimeHelp" class="runtimeHelp" hidden>手机端暂不支持本机拉流录制。请在电脑上打开央视频轻剪，安装 Windows 或 macOS 录制环境。</div>'
    const mac = /Mac/i.test(platform)
    const link = isMac=>isMac ?
      '<a download href="https://github.com/yachtyao-wq/QCut/releases/download/v2.2.3/qcut-macos.pkg">macOS · PKG</a>' :
      '<a download href="https://github.com/yachtyao-wq/QCut/releases/download/v2.2.3/qcut-windows-x64.exe">Windows · EXE</a>'
    return `<div id="runtimeHelp" class="runtimeHelp" hidden>
      <strong>拉流录制与本地离线字幕需要本机服务</strong>
      <p>导入素材、剪辑、手动添加字幕和导出视频均无需安装。</p>
      <div>${link(mac)}${link(!mac)}</div>
      <p>更新前请结束录制和字幕识别。2.2.1 及以上版本会自动关闭空闲旧服务，旧版需手动退出。双击安装包，按向导安装，完成后回到这里重试。直播地址和分段设置会保留。</p>
      <p>未启动时，从${mac?'「应用程序」':'开始菜单'}打开 QCut Recorder。请允许浏览器打开应用、弹窗和访问本机网络。</p>
      <p>安装包尚无受信任的发布者签名，Mac 版未经 Apple 公证。若系统阻止安装，请勿关闭安全防护。</p>
    </div>`
  }
  // A read-only probe works with older portable services too. It never sends
  // the pairing grant or stream address. Authorization still uses pair.html.
  async function reachable() {
    const controller = new AbortController()
    const timer = setTimeout(()=>controller.abort(),750)
    try {
      const response = await fetch(base+'/pair.html',{
        method:'HEAD', mode:'no-cors', credentials:'omit', cache:'no-store', referrerPolicy:'no-referrer',
        signal:controller.signal,
      })
      return response.ok || response.type==='opaque'
    } catch { return false }
    finally { clearTimeout(timer) }
  }
  // Reuse the same popup for authorization after an OS handoff.
  async function wake(active,feedback,help) {
    if (!canLaunch) {
      if (help) help.hidden = false
      throw Error(desktop ? '未连接本机服务。请先手动启动轻剪服务。' : '当前设备无法启动电脑录制服务。')
    }
    feedback.textContent = '正在唤起本机服务，请确认打开 QCut Recorder…'
    // The dedicated window keeps an unhandled protocol out of the editor.
    const popup = window.open(wakeURL,'_blank',popupOptions)
    if (!popup) {
      if (help) help.hidden = false
      throw Error('浏览器拦截了启动窗口。请允许本站弹窗后重试。')
    }
    const close = ()=>{ if (!popup.closed) popup.close() }
    dialog.addEventListener('close',close,{once:true})
    try {
      try {
        if (popup.location.href==='about:blank') {
          popup.document.title = '央视频轻剪 · 启动轻剪服务'
          popup.document.body.textContent = '正在启动本机服务。请允许打开应用。如未安装，请返回剪辑页查看安装说明。'
        }
      } catch { /* The browser may already be handing the URL to the OS. */ }
      const started = Date.now()
      let ready = false
      while (active() && Date.now()-started<9000) {
        await wait(400)
        if (!active()) break
        if (await reachable()) { ready = true; break }
        if (help && Date.now()-started>=1600) help.hidden = false
      }
      if (!active() || !ready) {
        close()
        if (!active()) return
        if (help) help.hidden = false
        throw Error('未连接到 QCut Recorder。请从「应用程序」或开始菜单启动服务，并允许浏览器访问本地网络后重试。')
      }
    } finally { dialog.removeEventListener('close',close) }
    return popup
  }
  async function prepare(form,feedback,help,restartLocal=false) {
    const active = ()=>form.isConnected && dialog.open
    let popup
    if ((!same || restartLocal) && !(await reachable())) {
      if (!active()) return false
      pairing = ''
      popup = await wake(active,feedback,help)
      if (!popup) return false
      if (same) popup.close()
    }
    if (!active()) return false
    if (!same && !pairing) {
      help.hidden = true
      feedback.textContent = '请核对本机授权窗口中的网站来源，点击「允许连接」。'
      try { await connect(popup) }
      catch (error) {
        if (!error.message.includes('取消')) help.hidden = false
        throw error
      }
    }
    return active()
  }

  function connect(popup) {
    if (!popup || popup.closed) popup = window.open('about:blank','_blank',popupOptions)
    if (!popup) throw Error('请允许弹出授权窗口，或直接使用启动脚本打开的本机页面。')
    return new Promise((resolve,reject)=>{
      const {port1,port2} = new MessageChannel()
      let ready = false, completed = false
      function finish(error) {
        if (completed) return
        completed = true
        clearInterval(pollWindow)
        clearTimeout(timer)
        window.removeEventListener('message',onReady)
        dialog.removeEventListener('close',cancel)
        port1.close()
        if (!popup.closed) popup.close()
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
      const timer = setTimeout(()=>finish('请先启动本机录制服务。首次拉流录制前，请从启动页下载安装对应系统的录制环境。'),8000)
      window.addEventListener('message',onReady)
      dialog.addEventListener('close',cancel)
      port1.onmessage = event => {
        if (typeof event.data !== 'string' || !event.data) return cancel()
        pairing = event.data
        finish()
      }
      try { popup.location.href = base+'/pair.html' }
      catch { finish('请允许本机授权窗口后重新点击「开始录制」。') }
    })
  }

  async function call(action, params = {}, keepalive = false) {
    const headers = {'Content-Type':'application/json'}
    if (!same) headers['X-QJ-Key'] = pairing
    const controller = new AbortController()
    const timer = setTimeout(()=>controller.abort(), action === 'segment' ? 300000 : 8000)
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
        throw Object.assign(Error('连接本机服务失败，请允许浏览器访问本机网络。'),{offline:true})
      throw e
    } finally {
      clearTimeout(timer)
    }
  }
  const recoveryKey=()=> 'qcut.recover.'+(project.lastTake || project.id)
  function savedSession(){
    try{
      const s=JSON.parse(localStorage.getItem(recoveryKey()))
      if(s && /^[a-f0-9]{32}$/.test(s.session) && /^\d{8}-\d{6}-[a-f0-9]{6}$/.test(s.folder) &&
          [0,1,null].includes(s.track) && validSegmentSeconds(s.seconds) && /^[a-z0-9]{1,32}$/.test(s.take))return s
    }catch{}
  }
  function rememberSession(s){
    if(!s.folder)return
    const {session,folder,take,track,seconds,managed,preserveGap}=s
    const previous=recoveryKey()
    localStorage.setItem('qcut.recover.'+take,JSON.stringify({session,folder,take,track,seconds,managed,preserveGap}))
    project.lastTake=take
    if(previous!==recoveryKey())localStorage.removeItem(previous)
    save()
  }
  function sessionParams(s){return {session:s.session,folder:s.folder}}
  function refresh() {
    const s = state
    const status = !s ? '拉流录制' : s.stopping ? '正在收尾' :
      s.offline?'状态待确认':s.reconnecting?'正在重连':!s.count && s.elapsed===0 ? '正在拉流' : '录制中'
    button.classList.toggle('recording',!!s)
    button.querySelector('span').textContent = s ? status + ' ' + timecode(s.elapsed) + ' · ' + s.next + ' 段' : status
    button.title = s ? '查看录制状态与本机目录' : '从 RTMP / RTMPS 直播源录制'
    stopButton.hidden = !s
    stopButton.disabled = !!s?.stopping
    const summary = $('#liveSummary')
    if(s && $('#retrySource')){
      $('#retrySource').hidden=!s.retry||s.stopping
      $('#retryArchive').hidden=!s.archiveError||!disk?.folder
    }
    if (s && summary) summary.textContent = status + ' · ' + timecode(s.elapsed) + ' · 每段约 ' + segmentLabel(s.seconds) + ' · 已导入 ' + s.next +
      ' 段 / 已录好 ' + s.count + ' 段' +
      (s.directory ? ' · 工程已存 '+s.archived+' 段' : '') +
      (s.managed?' · 本机托管 '+s.managed+' 分钟':'')+
      (s.remaining!=null?'\n录制盘预计剩余 '+s.remaining+' 分钟'+(s.remaining<15?' · 空间不足，请准备收尾':''):'')+
      (s.retry?'\n'+s.retry+' 秒后重试':'')+(s.events?.length?'\n'+s.events.slice(-4).join('\n'):'')+
      (s.archiveError ? '\n'+s.archiveError : '') + (s.notice ? '\n' + s.notice : '')
  }
  // Keep history local to this browser. A failed storage operation must never stop capture.
  const historyKey = 'qcut.liveHistory.v1'
  const historyLimit = 20
  let memoryHistory = [], temporaryHistory = false, nextSource = null
  function validSource(url) {
    if (typeof url!=='string' || url.length>4096 || !/^rtmps?:\/\/[^/\s]+\/\S+$/i.test(url) ||
        /[\\\s#\x00-\x1f]/.test(url)) return false
    try {
      const u = new URL(url)
      return !!u.hostname && !u.username && !u.password && u.port!=='0' && /[^/]/.test(u.pathname)
    } catch { return false }
  }
  function historyEntries() {
    if (temporaryHistory) return memoryHistory
    let stored
    try { stored = localStorage.getItem(historyKey) }
    catch { temporaryHistory = true; return memoryHistory }
    try {
      const rows = JSON.parse(stored)
      if (!Array.isArray(rows)) return []
      return rows.filter(r=>r && validSource(r.url) && validSegmentSeconds(r.seconds) &&
        ['v1','v2','bin'].includes(r.target) && typeof r.transcode==='boolean' &&
        Number.isSafeInteger(r.time) && r.time>0 && r.time<8640000000000000).slice(0,historyLimit)
    } catch { return [] }
  }
  function saveHistory(rows) {
    if (nextSource && !rows.some(r=>r.url===nextSource)) nextSource = null
    if (!temporaryHistory) {
      try {
        if (rows.length) localStorage.setItem(historyKey,JSON.stringify(rows))
        else localStorage.removeItem(historyKey)
        return
      } catch {
        temporaryHistory = true
        toast('本机存储不可用，历史记录的变更仅在本页有效。')
      }
    }
    memoryHistory = rows
  }
  function rememberSource(entry) {
    const others = historyEntries().filter(row=>row.url!==entry.url)
    saveHistory([entry,...others].slice(0,historyLimit))
  }
  const historyButton = `<button id="historyToggle" aria-controls="streamHistory" aria-expanded="false">
            <span>拉流历史<span id="historyCount"></span></span>${icon('chevron-down')}
          </button>`
  const historyPanel = `<div id="streamHistory" hidden>
          <div class="streamBar">最近使用<button class="danger" id="clearStreams">清空记录</button></div>
          <div id="streamList"></div>
        </div>`
  const sourceLabel = url=>url.split('?')[0]+(url.includes('?') ? '?…' : '')
  function setupHistory(select) {
    const toggle = $('#historyToggle'), panel = $('#streamHistory')
    const list = $('#streamList'), clear = $('#clearStreams')
    function show(expanded) {
      panel.hidden = !expanded
      toggle.setAttribute('aria-expanded',String(expanded))
      clear.textContent = '清空记录'
    }
    function renderHistory() {
      const entries = historyEntries()
      if ($('#nextStream')) {
        if (!entries.some(r=>r.url===nextSource)) nextSource = null
        $('#nextStream').textContent = nextSource ? '下次预填 '+sourceLabel(nextSource) : '可为下一次录制预选地址，当前录制不受影响。'
        $('#cancelNext').hidden = !nextSource
      }
      $('#historyCount').textContent = entries.length ? ' · '+entries.length : ''
      clear.hidden = !entries.length
      clear.textContent = '清空记录'
      list.replaceChildren()
      if (!entries.length) list.textContent = '暂无记录。勾选记住地址后，录到首段就会出现在这里。'
      for (const entry of entries) {
        const row = document.createElement('div')
        row.className = 'streamRow'
        const pick = document.createElement('button')
        pick.className = 'pickStream'
        const title = document.createElement('span')
        const label = sourceLabel(entry.url)
        title.textContent = label
        pick.title = label
        const detail = document.createElement('small')
        detail.textContent = [displayTime(entry.time),segmentLabel(entry.seconds),
          {v1:'V1',v2:'V2',bin:'仅素材库'}[entry.target],entry.transcode?'兼容转码':'原码'].join(' · ')
        pick.append(title,detail)
        pick.onclick = ()=>{
          show(false)
          select(entry)
        }
        const remove = document.createElement('button')
        remove.className = 'danger removeStream'
        remove.title = '删除此条记录'
        remove.setAttribute('aria-label','删除记录 '+label)
        remove.innerHTML = icon('trash-2')
        remove.onclick = ()=>{
          saveHistory(historyEntries().filter(r=>r.url!==entry.url))
          renderHistory()
        }
        row.append(pick,remove)
        list.append(row)
      }
    }
    toggle.onclick = ()=>{
      if (panel.hidden) renderHistory()
      show(panel.hidden)
    }
    clear.onclick = ()=>{
      if (clear.textContent==='清空记录') { clear.textContent = '确认清空'; return }
      saveHistory([])
      renderHistory()
    }
    panel.addEventListener('historychange',renderHistory)
    renderHistory()
  }

  function open() {
    if (lastProject!==project.id) {
      lastProject = project.id
      nextSource = null
      lastFolder = lastNotice = ''
    }
    if (state) {
      const target = state.track == null ? '已完成的分段只加入素材库。' :
        '已完成的分段会追加到 V'+(state.track+1)+' 末尾。该轨道锁定时只加入素材库。'
      modal('拉流录制', `<div class="formatNote" id="liveSummary"></div>
        <div class="qcTools"><button id="retrySource" hidden>立即重连</button><button id="retryArchive" hidden>补存到工程目录</button><a target="_blank" rel="noopener" href="http://127.0.0.1:19372/monitor.html">本机状态</a></div>
        <p>${target}
        可关闭此窗口继续剪辑。导出时暂缓导入，录制会继续。</p>
        <div class="streamField nextStreamField">
          <div class="streamBar"><span>下次录制</span>${historyButton}</div>
          ${historyPanel}
          <div class="streamBar"><span id="nextStream" aria-live="polite"></span><button id="cancelNext" hidden>取消预选</button></div>
        </div>
        <p class="hint">保存位置<br>${esc(lastFolder)}</p>`,
        '停止录制', () => stop())
      $('#retrySource').onclick=()=>{if(state)call('retry',sessionParams(state)).catch(e=>toast(e.message))}
      $('#retryArchive').onclick=async()=>{
        const s=state
        try{
          if(!s||!disk?.folder)return
          if(await disk.folder.requestPermission({mode:'readwrite'})!=='granted')throw Error('请允许写入工程目录')
          s.directory=await recordingDirectory(disk.folder)
          s.archiveError=''
          refresh()
        }catch(e){toast(e.message)}
      }
      const panel = $('#streamHistory')
      const preselect = url=>{
        nextSource = url
        panel.dispatchEvent(new Event('historychange'))
      }
      setupHistory(entry=>preselect(entry.url))
      $('#cancelNext').onclick = ()=>preselect(null)
      $('dialog .secondary').textContent = '继续剪辑'
      $('dialog .primary').disabled = state.stopping
      refresh()
      return
    }
    modal('拉流录制', `<div class="formatGrid" id="liveForm">
      <div class="wide streamField">
        <div class="streamBar">
          <label for="streamURL">直播地址</label>
          ${historyButton}
        </div>
        <input type="text" id="streamURL" autocomplete="off" spellcheck="false"
          placeholder="rtmp://服务器/应用/直播流" maxlength="4096">
        ${historyPanel}
        <label class="rememberSource"><input type="checkbox" id="rememberStream" checked><span id="rememberHint"></span></label>
      </div>
      <label>目标分段时长<select id="segmentSeconds">
        ${choices([...presets,['custom','自定义']],10)}</select></label>
      <label>分段去向<select id="liveTarget"><option value="v1">素材库 + V1 末尾</option><option value="v2">素材库 + V2 末尾</option><option value="bin">仅加入素材库</option></select></label>
      <label class="wide" id="customSegment" hidden>自定义分段时长（秒）
        <input id="customSeconds" type="number" min="1" max="${maxSegmentSeconds}" step="1" required
          inputmode="numeric" placeholder="输入 1 至 ${maxSegmentSeconds} 的整数，例如 90"></label>
      <label class="wide">录制方式<select id="liveMode"><option value="copy">原码录制 · 按关键帧分段</option>
        <option value="transcode">兼容转码 · H.264 + AAC</option></select></label>
      <label class="wide">关闭网页后<select id="hostLimit"><option value="0">停止录制（默认）</option><option value="30">本机托管 · 总计最多 30 分钟</option><option value="120">本机托管 · 最多 2 小时</option><option value="360">本机托管 · 最多 6 小时</option><option value="720">本机托管 · 最多 12 小时</option></select></label>
      <label class="wide">重连后时间线<select id="liveGap"><option value="compact">紧接上段并标记缺口</option><option value="preserve">按本机时间预留缺口并标记</option></select></label>
      <button class="wide" id="recoverTake" ${savedSession()?'':'hidden'}>重新接管 / 补入上次录制分段</button>
      <div id="liveFeedback" class="formatNote" aria-live="polite"></div>
      </div>
      ${helpPanel()}
      <p class="hint">支持 RTMP / RTMPS。原码模式推荐 H.264 + AAC。每段完成后才会导入，新版服务断流会自动重试。托管从起录时计时，关闭编辑器后可从 <a href="http://127.0.0.1:19372/monitor.html" target="_blank" rel="noopener">本机状态页</a> 停录。新场次会替换上次的接管入口，原件保留。提前停止会保留尾段。分段原件保留在本机，浏览器也会缓存一份。</p>
      <p class="hint">${disk?.folder ? '自动保存到 '+esc(disk.folder.name)+' / '+recordingSubdir+'，录制服务另保留原件。' : '当前工程未关联文件夹，分段保存在本机录制服务目录。'}</p>
      ${lastFolder ? '<p class="hint">上次录制目录<br>'+esc(lastFolder)+'</p>' : ''}`,
      '开始录制', () => { start(); return false })
    $('#recoverTake').onclick=recoverTake
    if (desktop) {
      const guide = $('.runtimeBox .macInstallHelp').cloneNode(true)
      guide.open = false
      $('#runtimeHelp').append(guide)
    }
    const feedback = $('#liveFeedback')
    feedback.textContent = lastNotice || (same || pairing ? '录制和剪辑均在本机完成。' :
      !desktop ? '手机端暂不支持本机拉流录制，请使用电脑。' :
      '拉流录制与自动字幕需要本机服务。点击「开始录制」将检查并尝试启动服务。')
    if (!desktop && !same) $('#runtimeHelp').hidden = false
    const picker = $('#segmentSeconds'), custom = $('#customSeconds')
    const previous = validSegmentSeconds(project.segmentSeconds) ? project.segmentSeconds : 10
    function setDuration(seconds) {
      picker.value = presets.some(([v])=>v===seconds) ? String(seconds) : 'custom'
      custom.value = picker.value==='custom' ? seconds : ''
      showCustom()
    }
    function showCustom() {
      $('#customSegment').hidden = custom.disabled = picker.value!=='custom'
    }
    setDuration(previous)
    const input = $('#streamURL'), remember = $('#rememberStream')
    function updateRemember() {
      const signed = input.value.includes('?')
      if (signed) remember.checked = false
      $('#rememberHint').textContent = (temporaryHistory ? '仅在本页' : '在本机') +
        (signed ? '记住完整地址（含查询参数）和设置' : '记住此地址和录制设置')
    }
    function fillSource(entry) {
      input.value = entry.url
      setDuration(entry.seconds)
      $('#liveTarget').value = entry.target
      $('#liveMode').value = entry.transcode ? 'transcode' : 'copy'
      updateRemember()
      feedback.classList.remove('invalid')
      feedback.textContent = '已填入历史地址和录制设置，确认后点「开始录制」。'
      input.focus()
    }
    setupHistory(fillSource)
    input.addEventListener('input',updateRemember)
    updateRemember()
    if (nextSource) {
      const selected = historyEntries().find(r=>r.url===nextSource)
      if (selected) fillSource(selected)
      nextSource = null
    }
    picker.onchange = ()=>{
      showCustom()
      if (!custom.disabled) custom.focus()
    }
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
    if (!validSource(url)) return fail('请填写完整的 RTMP 或 RTMPS 地址。')
    const app = project
    const managed=+$('#hostLimit').value, preserveGap=$('#liveGap').value==='preserve'
    const session = Array.from(crypto.getRandomValues(new Uint8Array(16)), n=>n.toString(16).padStart(2,'0')).join('')
    const target = $('#liveTarget').value
    const track = {v1:0, v2:1, bin:null}[target]
    const choice = $('#segmentSeconds').value
    const seconds = choice==='custom' ? $('#customSeconds').valueAsNumber : Number(choice)
    if (!validSegmentSeconds(seconds)) {
      $('#customSeconds').focus()
      return fail('分段时长请输入 1 至 '+maxSegmentSeconds+' 之间的整数秒。')
    }
    const transcode = $('#liveMode').value === 'transcode'
    const historyEntry = $('#rememberStream').checked ? {url,seconds,target,transcode,time:Date.now()} : null
    const submit = $('dialog .primary')
    const help = $('#runtimeHelp')
    help.hidden = true
    submit.disabled = true
    const recover=$('#recoverTake')
    recover.disabled=true
    form.querySelector('.streamField').inert = true
    feedback.textContent = '正在连接本机录制服务…'
    feedback.classList.remove('invalid')
    let issued = false
    try {
      if (!await prepare(form,feedback,help) || project!==app) return
      feedback.textContent = '正在检查本机录制环境…'
      let check
      try { check = await call('check') }
      catch (error) {
        if (!form.isConnected || !dialog.open || project!==app) return
        if (same && error.offline) {
          if (!await prepare(form,feedback,help,true) || project!==app) return
          check = await call('check')
        } else if (!same && !pairing) {
          await connect()
          check = await call('check')
        } else {
          help.hidden = false
          throw error
        }
      }
      if(managed && !check.recovery)throw Error('请升级本机录制服务后再启用托管')
      if(!check.recovery)toast('旧版服务，仅支持普通录制，升级后可自动重连')
      if (!check.available) {
        help.hidden = false
        throw Error('FFmpeg 缺失或无法运行，请安装或更新录制环境后重试。')
      }
      // Earlier services only accepted 2, 4 or 10 seconds.
      if (check.maxSegmentSeconds==null ? ![2,4,10].includes(seconds) : seconds>check.maxSegmentSeconds) {
        help.hidden = false
        throw Error('当前本机录制服务不支持该时长。请关闭旧服务，从启动页重新下载并启动新版录制环境。')
      }
      if (!form.isConnected || !dialog.open || project !== app) return
      let directory = null
      try {
        directory = await recordingDirectory(disk?.folder)
      } catch (error) {
        if (error.name !== 'NotFoundError' || !disk) throw error
        missingLinks.add(disk)
        await persist()
        throw Error('原工程目录已失效。请关闭此窗口，点「另存工程」选择新位置，再开始录制。')
      }
      if (!form.isConnected || !dialog.open || project !== app) return
      issued = true
      const info = await call('start',{session,url,seconds,transcode,managed})
      if (!form.isConnected || !dialog.open || project !== app) {
        await call('stop',{session})
        return
      }
      lastFolder = (directory ? disk.folder.name+'/'+recordingSubdir+' · 录制服务原件 ' : '')+info.folder
      lastNotice = ''
      if (project.segmentSeconds!==seconds) {
        project.segmentSeconds = seconds
        save()
      }
      const s = {session,folder:info.takeFolder,managed,preserveGap,take:uid(),track,seconds,elapsed:0,next:0,count:0,stopping:false,notice:'',app,
        directory,archived:0,files:new Map(),archiveError:'',historyEntry}
      try{rememberSession(s)}catch{
        if(managed)throw Error('浏览器无法保存接管凭据，已取消托管录制')
        toast('浏览器禁止保存，本次无法接管')
      }
      state=s
      dialog.close()
      refresh()
      poll(s)
    } catch (e) {
      if (issued) call('stop',{session}).catch(()=>{})
      if (!help.hidden) submit.textContent = '重试连接'
      fail(e.message)
    } finally {
      submit.disabled = false
      recover.disabled=false
      form.querySelector('.streamField').inert = false
    }
  }

  async function recoverTake(){
    const saved=savedSession(),form=$('#liveForm'),feedback=$('#liveFeedback'),app=project
    if(!saved||state||busy||importing||exporting)return
    const btn=$('#recoverTake'),submit=$('dialog .primary')
    btn.disabled=submit.disabled=true
    try{
      if(!await prepare(form,feedback,$('#runtimeHelp')))return
      const info=await call('status',sessionParams(saved))
      if(project!==app||state||!form.isConnected||!dialog.open)return
      const last=app.captureLog?.[saved.take]
      const next=last?.next||0
      if(info.count<next)throw Error('本机场次清单不完整，请检查原件')
      let directory,archiveError=''
      try{directory=await recordingDirectory(disk?.folder)}
      catch{archiveError='工程目录未授权，暂存于本机服务'}
      if(project!==app||state||!form.isConnected||!dialog.open)return
      const s=state={...saved,app,next,archived:last?.archived||0,directory,archiveError,
        files:new Map(),notice:'',elapsed:info.elapsed,count:info.count,stopping:info.closed,previous:last,restoring:true}
      lastFolder=info.folder
      dialog.close()
      refresh()
      poll(s)
    }catch(e){feedback.textContent=e.message;feedback.classList.add('invalid')}
    finally{btn.disabled=submit.disabled=false}
  }
  function appendSegment(s,m) {
    const initial = project.autoMatch
    if (initial) matchSource(m)
    media.set(m.id,m)
    project.assetIds.push(m.id)
    const finish=s.files.get(s.next)?.finish||m.file.lastModified
    const wall=Math.max(0,Math.round(finish-m.len*1000))
    const batch=m.name.replace(/-\d+\.mp4$/,'')
    const gap=s.previous && s.previous.batch!==batch ? Math.max(0,round((wall-s.previous.finish)/1000)):0
    project.assetMeta||={}
    project.assetMeta[m.id]={take:s.take,part:s.next,wall,gap}
    project.captureLog||={}
    s.previous=project.captureLog[s.take]={next:s.next+1,archived:s.archived,batch,finish}
    const {track} = s
    const add = track != null && !project.tracks[track].lock
    const skip=s.preserveGap && gap>.25?gap:0
    const at = add ? round(appendTime(track)+skip) : null
    if (add) {
      const c = clip(m.id,track,at,m.len)
      c.take = s.take
      if(gap>.25){
        const mark={time:at,name:'断流约 '+gap.toFixed(1)+' 秒'}
        ;(project.marks||=[]).push(mark)
      }
      project.clips.push(c)
      recordings.appended(c)
      // Undoing a prior edit must not remove subsequently received footage.
      for (const snapshot of [...historyBack,...historyNext]) {
        const start = round(skip+snapshot.clips.reduce((t,item)=>item.track === track ? Math.max(t,end(item)) : t,0))
        snapshot.clips.push({...c,start})
        if(gap>.25)(snapshot.marks||=[]).push({time:start,name:'断流约 '+gap.toFixed(1)+' 秒'})
      }
      if (project.clips.length === 1) {
        selected = c.id
        propTab = 0
        fitScale()
      } else if (+zoom.value === 0 && duration() > fitDuration) fitScale()
    } else if (track != null) {
      s.notice = 'V'+(track+1)+' 已锁定，新分段只加入素材库。'
    }
    if (initial) {
      for (const snapshot of [...historyBack,...historyNext]) {
        if (snapshot.autoMatch) Object.assign(snapshot, {autoMatch:false,ratio:project.ratio,size:project.size,fps:project.fps})
      }
    }
    if (initial || (add && project.clips.length === 1)) render()
    else {
      if (tab === 0) catalog.appended(m)
      if (add) {
        if (tab===4) transitions.panel()
        timeline()
        buttons()
        if (!playing && now >= at-1e-6) sync()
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
      const file = await call('segment',{...sessionParams(s),index})
      try {
        const handle = await archiveSegment(s.directory,file,s.restoring)
        if(index>=s.next)s.files.set(index,{handle,finish:file.lastModified})
        const cached=project.captureLog?.[s.take]
        if(cached){cached.archived=index+1;save()}
        s.archived++
        refresh()
      } catch (e) {
        s.archiveError = e.name==='NotFoundError'
          ? '找不到录制素材目录。原件仍在本机录制目录，停止后请将工程另存到新文件夹。'
          : '工程文件夹写入失败，请从录制服务目录取回未同步的分段。'+e.message
        s.directory = null
        toast(s.archiveError)
      }
    }
    while (state === s && s.next < s.count && readyForImport()) {
      if (!s.pending) {
        const handle = s.files.get(s.next)?.handle
        const saved = handle && await handle.getFile().catch(()=>null)
        const file = saved || await call('segment',{...sessionParams(s),index:s.next})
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
  function finish(s,message,unknown=false) {
    if (state !== s) return
    state = null
    if (s.archiveError) message = [message,s.archiveError].filter(Boolean).join(' ')
    if (saving) persist()
    lastNotice = message || ('录制结束，已导入 ' + s.next + ' 个分段。')
    refresh()
    if ($('#liveSummary')) dialog.close()
    if (message && !dialog.open) {
      modal(unknown?'录制状态待确认':'录制已停止', '<p>'+esc(message)+'</p><p>已导入 '+s.next+' 个分段。请保留原始文件。</p><p class="hint">'+esc(lastFolder)+'</p>')
    } else toast(lastNotice)
  }
  async function poll(s) {
    let misses = 0
    while (state === s) {
      try {
        const result = await call(s.stopping ? 'stop' : 'status',sessionParams(s))
        if (state !== s) return
        misses = 0
        Object.assign(s,{offline:false,events:result.events,reconnecting:result.reconnecting,retry:result.retry,remaining:result.remaining})
        if(result.remaining!=null && result.remaining<15 && !s.warned){
          s.warned=true
          toast('录制盘预计不足 15 分钟，请尽快收尾')
        }
        s.elapsed = result.elapsed
        s.count = result.count
        if (s.count>0 && s.historyEntry) {
          rememberSource(s.historyEntry)
          s.historyEntry = null
          $('#streamHistory')?.dispatchEvent(new Event('historychange'))
        }
        s.stopping ||= result.stopping || result.closed
        s.notice = result.error || ''
        refresh()
        try {
          // Long segments can take longer than the recorder's heartbeat window
          // to transfer, archive and decode on slower disks.
          const heartbeat = setInterval(()=>{
            if (state===s && !s.stopping) call('status',{session:s.session}).catch(()=>{})
          },30000)
          try { await drain(s) } finally { clearInterval(heartbeat) }
        } catch (e) {
          s.notice='导入失败，已保留原件。'+e.message
          refresh()
          if(result.closed){finish(s,s.notice+' 请使用补入或从本机目录找回。');return}
          await wait(3000)
        }
        if (result.closed && s.next === s.count) {
          finish(s,result.error || (!s.next ? '未收到完整分段。' : ''))
          return
        }
      } catch (e) {
        s.offline=true
        if (++misses >= 4) {
          if(!s.folder)await call('stop',{session:s.session}).catch(()=>{})
          finish(s,'无法确认录制状态。'+e.message+' 请从拉流窗口接管，或在本机状态页检查并停止录制。',true)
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
    if (!state || state.managed) return
    e.preventDefault()
    e.returnValue = true
  })
  window.addEventListener('pagehide',()=>{
    if (state && !state.managed) call('stop',{session:state.session},true).catch(()=>{})
  })
  return { wake, reachable, get active() { return !!state }, get track() {return state?.track}, get take() {return state?.take}, stop }
})()
