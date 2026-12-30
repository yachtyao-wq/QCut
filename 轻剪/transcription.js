'use strict'
const transcription=(()=>{
  const base='http://127.0.0.1:19372'
  let profile
  const profiles=new Map()
  // Only trusted local copies offer direct key entry. Hosted editors retain
  // the separate loopback authorization window and never handle the secret.
  const direct=location.protocol==='file:' || location.origin===base || location.origin==='http://localhost:19372'
  const funModel='fun-asr-flash-2026-06-15'
  const funUrl='https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'

  function cloudSettings(){
    return `<div id="asrCloud" class="formatGrid" hidden>
      <label class="wide">服务商<select id="cloudProvider">
        <option value="fun">阿里云百炼 · 北京（国内推荐）</option>
        <option value="compatible">自定义 · OpenAI 兼容转写</option>
        <option value="local">本机转发 · 兼容转写接口</option>
      </select></label>
      <div class="formatNote" id="cloudHelp"></div>
      <label class="wide">完整 API 地址<input type="url" id="cloudUrl" autocomplete="off" spellcheck="false" placeholder="https://…/v1/audio/transcriptions"></label>
      <label class="wide">模型<input id="cloudModel" type="text" maxlength="120" autocomplete="off" spellcheck="false" placeholder="填写语音转写模型 ID"></label>
      <label class="wide">API Key<input id="cloudKey" type="password" maxlength="2048" autocomplete="new-password" placeholder="粘贴服务商提供的密钥"></label>
      <div class="wide" id="cloudPrivacy">请核对接口域名。密钥仅保留在当前页面内存中，刷新或移除配置即清除。测试或识别时，浏览器会直接向服务商发送密钥和音频。</div>
      <div class="formatNote invalid" id="cloudError" role="alert" hidden></div>
      <button id="cloudBack">返回</button><button id="cloudSave" class="primary">使用此配置</button>
    </div>`
  }

  function setupCloud(preview,status){
    const panel=$('#asrCloud'),main=$('#asr'),provider=$('#cloudProvider'),url=$('#cloudUrl')
    const model=$('#cloudModel'),key=$('#cloudKey'),save=$('#cloudSave'),error=$('#cloudError')
    const title=$('dialog h2')
    function toggle(show){
      key.value=''
      panel.hidden=!show
      main.hidden=show
      title.textContent=show?'配置字幕识别 API':'自动字幕'
      dialog.scrollTop=0
      if(show){provider.value='fun';provider.onchange()}
      else $('#asrConfig').focus()
    }
    $('#asrConfig').onclick=()=>toggle(true)
    $('#cloudBack').onclick=()=>toggle(false)
    provider.onchange=()=>{
      const fun=provider.value==='fun',local=provider.value==='local'
      error.hidden=true
      key.value=''
      url.value=fun?funUrl:''
      model.value=fun?funModel:''
      url.readOnly=model.readOnly=fun
      url.parentElement.hidden=model.parentElement.hidden=fun||local
      key.parentElement.hidden=local
      $('#cloudPrivacy').hidden=local
      save.textContent=local?'打开本机设置':'使用此配置'
      $('#cloudHelp').innerHTML=fun?
        'Fun-ASR-Flash · dashscope.aliyuncs.com<br>在<a href="https://bailian.console.aliyun.com/" target="_blank" rel="noopener noreferrer">百炼控制台</a>选择华北 2（北京），开通服务并创建密钥。':
        local?'通过 QCut Recorder 2.1 或更高版本转发请求。密钥仅保留在本机服务内存中，授权有效期 1 小时。':
        '请使用允许浏览器跨域请求的 HTTPS 语音转写接口。生成字幕需要 verbose_json 和带秒级起止时间的 segments。聊天接口不适用。'
    }
    save.onclick=async()=>{
      error.hidden=true
      if(provider.value==='local'){
        save.disabled=provider.disabled=$('#cloudBack').disabled=true
        try{
          // An empty revocation has no token to remove. Older recorders lack this route.
          const check=await fetch(base+'/api/forget',{method:'POST',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(3000)})
          if(!check.ok||!(await check.json()).ok)throw Error()
          if(panel.isConnected&&!panel.hidden&&dialog.open){toggle(false);configure(preview,status)}
        }catch{
          error.textContent='未检测到支持字幕的本机服务。请启动 QCut Recorder 2.1，或选择阿里云百炼直接连接。'
          error.hidden=false
        }finally{save.disabled=provider.disabled=$('#cloudBack').disabled=false}
        return
      }
      try{
        const fun=provider.value==='fun'
        const endpoint=fun?funUrl:url.value.trim(),id=fun?funModel:model.value.trim()
        if(!URL.canParse(endpoint))throw Error('请填写完整的 HTTPS 转写地址')
        const u=new URL(endpoint)
        if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||u.pathname==='/')
          throw Error('需要 HTTPS 接口路径，不能包含账号、密码或查询参数')
        if(!/^[!-~]{1,120}$/.test(id))throw Error('请检查模型 ID')
        if(!/^[!-~]+$/.test(key.value.trim()))throw Error('请填写有效的 API Key，不含 Bearer 前缀或空格')
        profile={token:Symbol(),host:u.host,model:id,url:u.href,key:key.value.trim(),fun}
        profiles.set(profile.token,profile)
        toggle(false)
        preview()
      }catch(e){error.textContent=e.message;error.hidden=false}
    }
    url.oninput=()=>{key.value=''}
    dialog.addEventListener('close',()=>{key.value=''},{once:true})
  }

  // Fun-ASR Flash may return one long sentence. Use word boundaries for
  // readable cues, converting milliseconds to seconds before timeline offsets.
  function funResult(output){
    if(typeof output?.text!=='string')throw Error('百炼未返回有效的转写结果')
    const s=output.sentence,segments=[]
    const transcript={text:output.text,segments}
    if(!s||s.sentence_end===false||s.text!==output.text)return transcript
    const words=s.words||[]
    const parts=words.map(w=>w.text+(w.punctuation||''))
    function add(a,b,text){
      if(text.trim())segments.push({start:a/1000,end:b/1000,text:text.trim()})
    }
    if(!words.length||parts.join('').trim()!==s.text.trim()||
       words.some(w=>!Number.isFinite(w.begin_time)||!Number.isFinite(w.end_time))){
      if(Number.isFinite(s.begin_time)&&Number.isFinite(s.end_time))add(s.begin_time,s.end_time,s.text)
      return transcript
    }
    let start=words[0].begin_time,line=''
    words.forEach((w,i)=>{
      line+=parts[i]
      const next=words[i+1]
      if(!next||/[。！？!?，,；;.]$/.test(line.trim())||next.begin_time-w.end_time>600||
         w.end_time-start>=5000||line.length>=24){
        add(start,w.end_time,line)
        start=next?.begin_time
        line=''
      }
    })
    return transcript
  }

  async function cloudSend(body,language,prompt,signal,service){
    const headers={Authorization:'Bearer '+service.key}
    const {model,fun}=service
    let payload
    if(fun){
      const data=await new Promise((resolve,reject)=>{
        const reader=new FileReader()
        reader.onload=()=>resolve(reader.result)
        reader.onerror=()=>reject(Error('无法读取音频'))
        reader.readAsDataURL(new Blob([body],{type:'audio/wav'}))
      })
      const messages=[]
      if(prompt)messages.push({role:'user',content:[{type:'input_text',text:prompt}]})
      messages.push({role:'user',content:[{type:'input_audio',input_audio:{data}}]})
      const parameters={format:'wav',sample_rate:'16000'}
      if(language)parameters.language_hints=[language]
      headers['Content-Type']='application/json'
      payload=JSON.stringify({model,input:{messages},parameters})
    }else{
      payload=new FormData()
      payload.append('file',new Blob([body],{type:'audio/wav'}),'part.wav')
      payload.append('model',model)
      payload.append('response_format','verbose_json')
      if(language)payload.append('language',language)
      if(prompt)payload.append('prompt',prompt)
    }
    let resp
    try{
      resp=await fetch(service.url,{method:'POST',headers,body:payload,credentials:'omit',redirect:'error',
        referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(100000)].filter(Boolean))})
    }catch{
      throw Error('连接失败，请检查网络和接口跨域权限。兼容转写接口也可通过本机服务连接。')
    }
    if([401,403].includes(resp.status))throw Error('鉴权失败，请核对 API Key、地域和模型权限')
    if(resp.status===429)throw Error('服务限流或额度不足，请检查账户')
    if(!resp.ok)throw Error('识别失败（HTTP '+resp.status+'），请核对接口地址和模型')
    const result=await resp.json().catch(()=>null)
    if(!result||result.error||result.code)throw Error('服务返回异常，请检查模型和接口协议')
    if(fun)return funResult(result.output)
    if(!Array.isArray(result.segments)&&typeof result.text!=='string')throw Error('未收到转写文本，请检查接口格式')
    return {text:result.text,segments:(result.segments||[]).map(s=>({start:Number(s.start),end:Number(s.end),text:String(s.text||'')}))}
  }

  async function revoke(){
    if(!profile)return
    const {token,url}=profile
    if(url)profile.key=""
    profiles.delete(token)
    profile=Array.from(profiles.values()).at(-1)
    if(url)return
    try{
      const r=await fetch(base+'/api/forget',{method:'POST',redirect:'error',credentials:'omit',headers:{'X-QJ-Key':token}})
      if(!r.ok)throw Error()
    }catch{toast('网页已移除配置。本机服务未确认撤销，可退出服务清除授权。')}
  }
  function configure(show,info,offline=false,popup){
    const url=base+'/speech.html'+(offline?'#offline':'')
    if(!popup||popup.closed)popup=window.open('about:blank','_blank','popup,width=520,height=620')
    if(!popup)return info.textContent='请允许弹窗，启动新版 QCut Recorder 后重试'
    info.textContent=offline?'请在本机窗口点击「允许本地识别」。':'请在本机窗口核对来源并配置。'
    function receive(e){
      if(e.source!==popup || e.origin!==base || e.data!=='qc-speech-ready')return
      window.removeEventListener('message',receive)
      const {port1,port2}=new MessageChannel()
      port1.onmessage=ev=>{
        port1.close()
        popup.close()
        if(!info.isConnected||!dialog.open||$('#asrConfig').disabled)return
        if(offline&&!ev.data?.offline)return info.textContent="请更新带离线模型的录制服务"
        profile=ev.data
        profiles.set(profile.token,profile)
        show()
      }
      popup.postMessage('qc-speech',base,[port2])
    }
    window.addEventListener('message',receive)
    dialog.addEventListener('close',()=>{window.removeEventListener('message',receive);popup.close()},{once:true})
    popup.location.href=url
  }
  // Prefer a quiet break near the end of long requests. Keep the next
  // request anchored to exactly the same time, with no double-counted samples.
  function cutPoint(mix){
    const l=mix.getChannelData(0),r=mix.numberOfChannels>1?mix.getChannelData(1):l
    const step=Math.round(.02*mix.sampleRate)
    let quiet=0
    for(let i=l.length-1;i>=Math.max(0,l.length-8*mix.sampleRate);i-=step){
      let power=0
      for(let j=Math.max(0,i-step+1);j<=i;j++)power+=l[j]*l[j]+r[j]*r[j]
      quiet=power<step*.00004?quiet+1:0
      if(quiet===10)return Math.round((i+5*step)/mix.sampleRate*1000)/1000
    }
    return mix.duration
  }
  // Whisper can stretch a cue across a long pause or repeat text in silence.
  // Keep sample positions in the uncompressed timeline, including all gaps.
  function localWindows(mix,length){
    const rate=mix.sampleRate,step=Math.round(rate*.02)
    const left=mix.getChannelData(0),right=mix.numberOfChannels>1?mix.getChannelData(1):left
    const limit=Math.min(left.length,Math.round(length*rate))
    const levels=[]
    for(let i=0;i<limit;i+=step){
      const stop=Math.min(i+step,limit)
      let power=0
      for(let j=i;j<stop;j++)power+=left[j]*left[j]+right[j]*right[j]
      levels.push(Math.sqrt(power/(2*(stop-i))))
    }
    const threshold=Math.max(1/32767,Math.min(.003,Math.max(...levels)*.012))
    const windows=[]
    let first=-1,last=-1
    function finish(){
      if(first<0)return
      // Allow a little context for soft consonants at either edge.
      windows.push([Math.max(0,(first-5)*step/rate),Math.min(length,(last+8)*step/rate)])
      first=-1
    }
    for(let i=0;i<levels.length;i++){
      if(levels[i]<threshold)continue
      if(first>=0 && (i-last-1)*step>=rate*.8)finish()
      if(first<0)first=i
      last=i
    }
    finish()
    return windows
  }
  async function wav(mix,length=mix.duration,offset=0){
    const ctx=new OfflineAudioContext(1,Math.max(1,Math.round(length*16000)),16000)
    const src=ctx.createBufferSource()
    src.buffer=mix;src.connect(ctx.destination);src.start(0,offset)
    const pcm=(await ctx.startRendering()).getChannelData(0)
    const out=new DataView(new ArrayBuffer(44+pcm.length*2))
    const str=(i,s)=>[...s].forEach((v,k)=>out.setUint8(i+k,v.charCodeAt(0)))
    str(0,'RIFF');str(8,'WAVEfmt ');str(36,'data')
    for(const [k,n] of [[4,out.byteLength-8],[16,16],[24,16000],[28,32000],[40,out.byteLength-44]])out.setUint32(k,n,true)
    for(const [k,n] of [[20,1],[22,1],[32,2],[34,16]])out.setUint16(k,n,true)
    let peak=0
    pcm.forEach((v,i)=>{peak=Math.max(peak,Math.abs(v));out.setInt16(44+2*i,clamp(v,-1,1)*32767,true)})
    return peak>1/32767?out.buffer:null
  }
  async function send(body,language,prompt,signal,service){
    if(service.url)return cloudSend(body,language,prompt,signal,service)
    const resp=await fetch(base+'/api/speech',{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal,body,
      headers:{'Content-Type':'audio/wav','X-QJ-Key':service.token,'X-QJ-Language':language,'X-QJ-Prompt':encodeURIComponent(prompt)}})
    const data=await resp.json()
    if(!resp.ok)throw Error(data.error||'请更新本机服务')
    return data
  }
  function testResult(ok,message){
    const result=document.createElement('dialog')
    result.id='asrTestResult'
    result.setAttribute('role','alertdialog')
    result.setAttribute('aria-labelledby','asrTestTitle')
    result.setAttribute('aria-describedby','asrTestMessage')
    result.innerHTML=`<h2 id="asrTestTitle" class="${ok?'success':'failure'}">1 秒测试音 · ${ok?'测试成功':'测试失败'}</h2>
      <p id="asrTestMessage"></p>
      <div class="row actions"><button class="primary" autofocus>知道了</button></div>`
    result.querySelector('p').textContent=message
    result.querySelector('button').onclick=()=>result.close()
    result.onclose=()=>result.remove()
    document.body.append(result)
    result.showModal()
  }
  function installPrompt(message,retry){
    const prompt=document.createElement('dialog')
    prompt.id='asrInstall'
    prompt.setAttribute('role','alertdialog')
    prompt.setAttribute('aria-labelledby','asrInstallTitle')
    prompt.setAttribute('aria-describedby','asrInstallReason')
    prompt.innerHTML=`<h2 id="asrInstallTitle">本地离线识别</h2>
      <p id="asrInstallReason"></p>
      <div id="asrDownloads">
        <a download href="https://github.com/yachtyao-wq/QCut/releases/download/v2.2.3/qcut-windows-x64.exe">${icon('download')}Windows x64 · EXE</a>
        <a download href="https://github.com/yachtyao-wq/QCut/releases/download/v2.2.3/qcut-macos.pkg">${icon('download')}macOS · PKG</a>
      </div>
      <p>已安装？请启动 QCut Recorder，并允许浏览器弹窗和访问本地网络，再重试连接。</p>
      <div class="row actions"><button class="secondary">返回</button><button class="primary">重试连接</button></div>`
    prompt.querySelector('#asrInstallReason').textContent=message
    prompt.querySelector('.secondary').onclick=()=>prompt.close()
    prompt.querySelector('.primary').onclick=()=>{
      prompt.close()
      retry.click()
    }
    const dismiss=()=>prompt.close()
    dialog.addEventListener('close',dismiss,{once:true})
    prompt.onclose=()=>{
      dialog.removeEventListener('close',dismiss)
      prompt.remove()
    }
    document.body.append(prompt)
    prompt.showModal()
  }
  function open(){
    const io=studio.range(),c=current(),p=project
    const ranges=[...(io?[['入出点区间',io]]:[]),...(c && !isText(c.track)?[['所选片段时段',[c.start,end(c)]]]:[]),['完整时间线',[0,duration()]]]
    const tracks=project.tracks.flatMap((t,i)=>!isText(i)&&!t.hidden&&!t.mute?[[i,trackName(i)]]:[])
    modal('自动字幕',`${direct?cloudSettings():''}<div class="formatGrid" id="asr">
      <div id="asrSetup" class="wide">
        <div id="asrModes">
          <button id="asrOffline">${icon('audio-lines')}<span>本地离线识别<small>音频留在本机 · 无需密钥</small></span></button>
          <button id="asrConfig">${icon('cloud-check')}<span>在线识别<small>${direct?'配置云端 API · 可能收费':'通过本机服务配置 API'}</small></span></button>
        </div>
        <div id="asrOptions" hidden>
          <select id="asrProfiles" aria-label="选择已授权的服务"></select>
          <div class="asrConnection"><span id="asrService"></span><button id="asrCheck">发送 1 秒测试音</button></div>
          <div class="asrFields">
            <label>识别区间<select id="asrRange">${choices(ranges.map(([name],i)=>[i,name]),0)}</select></label>
            <label>语言<select id="asrLanguage">${choices([['zh','中文'],['','自动检测'],['en','英文'],['ja','日语'],['ko','韩语']],'zh')}</select></label>
          </div>
          <details id="asrMore">
            <summary>更多设置</summary>
            <div class="asrFields">
              <label>音频来源<select id="asrSource">${choices([['mix','可听混音'],...tracks,...(c&&source(c)?.file&&source(c).kind!=='image'?[['raw','所选片段原声（忽略静音）']]:[])],'mix')}</select></label>
              <label>专有词（选填）<input id="asrPrompt" type="text" maxlength="240" placeholder="人名、地名等"></label>
            </div>
            <button id="asrRevoke">移除配置</button>
          </details>
          <div id="asrInfo"></div>
        </div>
      </div>
      <div id="asrProgress" class="wide" hidden>
        <div class="row"><span id="asrPhase"></span><span class="spacer"></span><strong id="asrPercent"></strong></div>
        <progress aria-label="字幕识别进度" max="100" value="0"></progress>
        <span id="asrElapsed"></span>
      </div>
      <div id="asrStatus" class="wide" role="status"></div>
      <div id="asrReview" class="wide" hidden>
        <textarea rows="8" id="asrText" aria-label="识别结果"></textarea>
        <div class="asrFields" id="asrTarget">
          <label>写入轨道<select id="asrDest">${choices([['new','新增字幕轨'],...subtitles.tracks()],'new')}</select></label>
          <label hidden>写入方式<select id="asrMode"><option value="fill">只补空白</option><option value="replace">替换区间内未校对的整句</option></select></label>
        </div>
        <button id="asrApply" class="primary">写入字幕轨</button>
      </div>
      <button id="asrRun" class="primary wide" hidden></button>
      <button id="asrPartial" hidden>查看已识别字幕</button>
      <button id="asrBack" hidden>返回设置</button>
    </div>`)
    const info=$('#asrInfo'),status=$('#asrStatus'),body=$('#asrText'),go=$('#asrRun'),review=$('#asrReview')
    const bounds=()=>ranges[+$('#asrRange').value][1]
    let controller,done=[],at,service,lockedRange
    const progress=$('#asrProgress'),bar=progress.querySelector('progress')
    const setup=$('#asrSetup'),options=$('#asrOptions'),back=$('#asrBack'),partial=$('#asrPartial')
    const title=$('dialog h2')
    $('#asrDest').onchange=e=>{$('#asrMode').parentElement.hidden=e.target.value==='new'}
    function stage(name){
      const configuring=name==='setup',running=name==='running',paused=name==='paused'
      setup.hidden=!configuring
      progress.hidden=configuring||name==='review'
      review.hidden=name!=='review'||!done.length
      go.hidden=configuring?!profile:!(running||paused)
      go.classList.toggle('primary',!running)
      partial.hidden=!paused||!done.length
      back.hidden=configuring||running
      status.classList.toggle('interrupted',paused)
      title.textContent=configuring?'自动字幕':name==='review'?'校对字幕':'自动字幕 · '+(service.offline?'本地离线':'在线识别')
      if(!configuring)dialog.scrollTop=0
    }
    back.onclick=()=>{
      if(done.length&&!confirm('返回设置将清除尚未写入的字幕。继续吗？'))return
      preview()
    }
    partial.onclick=()=>{
      stage('review')
      status.textContent='仅显示已完成部分。写入后将结束本次识别。'
      present()
      go.hidden=false
      go.classList.remove('primary')
    }
    function report(phase){
      const [a,b]=lockedRange
      const percent=at>=b?100:Math.min(99,Math.floor(100*(at-a)/(b-a)))
      bar.value=percent
      $('#asrPhase').textContent=phase
      $('#asrPercent').textContent=percent+'%'
      $('#asrElapsed').textContent='已处理 '+subtitles.stamp(at-a)+' / '+subtitles.stamp(b-a)+' · '+done.length+' 条字幕'
    }
    function preview(){
      const [a,b]=bounds()
      at=a;done=[];status.textContent=''
      options.hidden=!profile
      stage('setup')
      const list=$('#asrProfiles')
      list.hidden=profiles.size<2
      list.innerHTML=choices(Array.from(profiles.values(),(p,i)=>[i,p.host+' · '+p.model]),Array.from(profiles.values()).indexOf(profile))
      $('#asrOffline').setAttribute('aria-pressed',String(!!profile?.offline))
      $('#asrConfig').setAttribute('aria-pressed',String(!!profile&&!profile.offline))
      $('#asrCheck').disabled=$('#asrRevoke').disabled=!profile
      $('#asrService').textContent=profile?(profile.offline?profile.model:profile.host+' · '+profile.model):''
      go.textContent=profile?.offline?'开始本地识别':'确认发送并识别'
      info.textContent=subtitles.stamp(a)+' — '+subtitles.stamp(b)
      if(profile&&!profile.offline)info.textContent+='\n将向 '+profile.host+' 发送音频'+($('#asrPrompt').value?'和专有词':'')+'，可能产生费用。'
      if($('#asrSource').value!=='mix')info.textContent+='\n音频来源 · '+$('#asrSource').selectedOptions[0].textContent
      if($('#asrSource').value==='raw')info.textContent+='，忽略隐藏和音量调整。'
      go.disabled=!profile||!(b>a)
    }
    $('#asrOffline').onclick=async e=>{
      const btn=e.currentTarget
      const active=()=>dialog.open&&info.isConnected&&!controller&&!$('#asr').hidden
      const help=message=>{
        if(!active())return
        status.textContent=''
        installPrompt(message,btn)
      }
      let popup
      btn.disabled=true
      status.textContent='正在连接本机服务…'
      try{
        if(!await liveCapture.reachable()){
          if(!active())return
          try{popup=await liveCapture.wake(active,status)}
          catch{
            return help('未连接到本机服务。首次使用请下载并安装 QCut Recorder。')
          }
        }
        if(!active())return
        status.textContent='已连接本机服务，正在检查离线模型…'
        const check=await fetch(base+'/api/offline-status',{method:'POST',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(3000)})
          .catch(()=>{throw Error('无法读取模型状态。请检查浏览器的本地网络权限，并确认 QCut Recorder 已更新到 2.2 或以上版本。')})
        if(check.status===404)return help('当前服务不支持离线字幕。请安装 QCut Recorder 2.2 或以上版本。')
        if(!check.ok)throw Error('模型状态检查失败（HTTP '+check.status+'），请重启轻剪后台服务后重试。')
        const data=await check.json().catch(()=>null)
        if(data?.offline===false)return help('离线模型或识别程序不可用。请等录制和分段导入完成后，重新安装 QCut Recorder。')
        if(data?.offline!==true)throw Error('本机服务返回了未知的模型状态，请检查 QCut Recorder 版本。')
        if(!active())return
        configure(preview,status,true,popup)
        popup=null
      }catch(err){
        if(active())status.textContent=err.message
      }finally{
        if(popup&&!popup.closed)popup.close()
        btn.disabled=!!controller
      }
    }
    if(direct)setupCloud(preview,status)
    else $('#asrConfig').onclick=()=>configure(preview,status)
    $('#asrProfiles').onchange=e=>{profile=Array.from(profiles.values())[+e.target.value];preview()}
    $('#asrRevoke').onclick=()=>{revoke();preview()}
    $('#asrCheck').onclick=async e=>{
      const service=profile
      if(!service.offline&&!confirm('向 '+service.host+' 发送一秒本机合成测试音？不含工程音频，服务商可能收费。'))return
      const btn=e.currentTarget
      btn.disabled=true
      btn.textContent='正在测试…'
      let ok=false,message
      try{
        const buf=new AudioBuffer({length:16000,sampleRate:16000,numberOfChannels:1})
        const data=buf.getChannelData(0)
        for(let i=0;i<data.length;i++)data[i]=.06*Math.sin(i*Math.PI/20)
        const response=await send(await wav(buf),'zh','',AbortSignal.timeout(100000),service)
        if(!response||response.error||(!Array.isArray(response.segments)&&typeof response.text!=='string'))
          throw Error('未收到有效的识别结果，请检查服务配置。')
        message=service.offline?'本机模型运行正常，测试音未使用工程素材。':response.segments?.length?'接口连通，已收到时间戳。':'接口连通，测试音未返回分句。请用短语音验证时间戳。'
        ok=true
      }catch(err){
        message=err.name==='TimeoutError'?'测试超时，请检查服务状态后重试。':
          service.offline&&err instanceof TypeError?'无法连接本机服务，请启动 QCut Recorder 后重新授权。':
          err.message||'未收到识别结果，请检查服务后重试。'
      }finally{
        btn.textContent='发送 1 秒测试音'
        btn.disabled=!!controller||!profile
      }
      testResult(ok,message)
    }
    for(const el of $$('#asrRange,#asrSource,#asrLanguage,#asrPrompt'))el.oninput=()=>{
      if($('#asrSource').value==='raw')$('#asrRange').value=String(ranges.findIndex(r=>r[0]==='所选片段时段'))
      $('#asrRange').disabled=$('#asrSource').value==='raw'
      preview()
    }
    dialog.addEventListener('close',()=>controller?.abort(),{once:true})
    const present=()=>{
      if(!done.length)return
      const timed=done.every(r=>r.len)
      body.value=timed?subtitles.serialize(done):done.map(r=>r.text).join('\n')
      $('#asrApply').disabled=!timed
      $('#asrTarget').hidden=!timed
      body.readOnly=!timed
      body.scrollTop=0
      if(!timed)status.textContent+=' · 缺少有效时间戳，仅提供文稿'
    }
    function readCues(){
      const {rows,errors}=subtitles.parse(body.value)
      if(errors.length)throw Error(errors[0])
      if(rows.some(c=>c.start<lockedRange[0]-.00051||end(c)>at+.00051))throw Error('请将时间码限制在已识别范围内')
      if(!rows.length)throw Error('没有可写入的字幕')
      return rows
    }
    go.onclick=async()=>{
      if(controller){controller.abort();return}
      // Keep corrections made in the partial review when resuming.
      if(!review.hidden&&!body.readOnly){
        try{done=readCues()}
        catch(e){status.classList.add('interrupted');status.textContent=e.message;return}
      }
      const [a,b]=lockedRange=bounds(),lang=$('#asrLanguage').value,prompt=$('#asrPrompt').value,src=$('#asrSource').value
      service=profile
      const {signal}=controller=new AbortController()
      const check=()=>{if(signal.aborted||p!==project||!info.isConnected||!dialog.open)throw Error('已取消')}
      const fields=$$('#asrOffline,#asrConfig,#asrRevoke,#asrProfiles,#asrCheck,#asrRange,#asrLanguage,#asrPrompt,#asrSource')
      fields.forEach(el=>el.disabled=true)
      go.textContent='停止识别'
      stage('running')
      status.textContent=service.offline?'':'停止后不再提交新分段，已发送的请求仍可能计费。'
      try{
        while(at<b){
          const origin=at
          // Stay within one local decoder window. Flash accepts under a minute.
          let stop=Math.min(b,round(origin+(service.offline?24:service.fun?55:90)))
          report('正在提取音频')
          const buffer=await mixAudio(check,origin,stop,item=>src==='mix'||item.track===+src,src==='raw'?c:null)
          check()
          if(buffer && stop<b)stop=Math.min(stop,round(origin+cutPoint(buffer)))
          const windows=!buffer?[]:service.offline?localWindows(buffer,stop-origin):[[0,stop-origin]]
          while(windows.length){
            const [from,to,depth=0]=windows.shift()
            const start=round(origin+from),finish=round(origin+to)
            at=start
            report(depth?'正在分段重试':service.offline?'本地识别中':'正在请求识别')
            const sound=await wav(buffer,to-from,from)
            check()
            if(!sound){at=finish;continue}
            let res
            try{
              res=await send(sound,lang,prompt,signal,service)
            }catch(error){
              check()
              // Recorder <= 2.2.2 reports split UTF-8 characters as a generic
              // failure. Retry only that local window with shorter requests.
              if(!service.offline||error.message!=='本地识别失败，请检查模型安装和可用内存'||depth>=3||to-from<4)throw error
              const mid=round((from+to)/2)
              windows.unshift([from,mid,depth+1],[mid,to,depth+1])
              continue
            }
            check()
            if(!res.segments?.length && res.text)done.push({text:res.text})
            for(const s of res.segments||[]){
              if(!s.text)continue
              if(!(s.start>=0&&s.start<to-from&&s.end>s.start&&s.end<=to-from+.05))done.push({text:s.text})
              else done.push({start:round(start+s.start),len:round(Math.min(to-from,s.end)-s.start),text:s.text})
            }
            at=finish
          }
          at=stop
        }
        report('识别完成')
        stage('review')
        status.textContent=done.length?'已识别 '+done.length+' 条字幕，请核对时间码和正文。':'未检测到语音，请检查识别区间和音频来源。'
        present()
      }catch(e){
        if(!info.isConnected||!dialog.open)return
        stage('paused')
        report(signal.aborted?'已停止':'识别中断')
        status.classList.toggle('interrupted',!signal.aborted)
        status.textContent=signal.aborted?'已保留本次进度。':e.message
        if(service.offline&&e.message==='本地识别失败，请检查模型安装和可用内存')
          status.textContent='当前分段仍无法识别。请更新 QCut Recorder 至 2.2.3 或更高版本。'
        if(!service.offline)status.textContent+=' 继续前请核对云端计费。'
      }finally{
        controller=null
        if(info.isConnected&&dialog.open){
          fields.forEach(el=>el.disabled=false)
          $('#asrRange').disabled=src==='raw'
          go.textContent=at<b?'从 '+subtitles.stamp(at).replace(/,000$/,'')+' 继续识别':'识别完成'
          go.disabled=at>=b
        }
      }
    }
    $('#asrApply').onclick=()=>{
      try{
        const rows=readCues()
        const dest=$('#asrDest').value,mode=$('#asrMode').value
        if(dest!=='new'&&mode==='replace'){
          const n=laneClips(+dest).filter(c=>!c.reviewed&&c.start>=lockedRange[0]&&end(c)<=at).length
          if(!confirm('将替换 '+n+' 条未校对字幕。已校对与跨界字幕会保留。继续？'))return
        }
        subtitles.write(rows,dest,dest==='new'?'append':mode,[lockedRange[0],at])
        dialog.close()
      }catch(e){status.classList.add('interrupted');status.textContent=e.message}
    }
    preview()
  }
  return {open,wav}
})()
