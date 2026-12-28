'use strict'
const transcription=(()=>{
  const base='http://127.0.0.1:19372'
  let profile
  const profiles=new Map()
  async function revoke(){
    if(!profile)return
    const token=profile.token
    profiles.delete(token)
    profile=Array.from(profiles.values()).at(-1)
    try{
      const r=await fetch(base+'/api/forget',{method:'POST',redirect:'error',credentials:'omit',headers:{'X-QJ-Key':token}})
      if(!r.ok)throw Error()
    }catch{toast('网页已移除配置。本机服务未确认撤销，可退出服务清除授权。')}
  }
  function configure(show,info){
    const popup=window.open(base+'/speech.html','_blank','popup,width=520,height=620')
    if(!popup)return info.textContent='请允许弹窗，启动新版 QCut Recorder 后重试'
    info.textContent='请在本机窗口核对来源并配置。若无法打开，请安装或启动新版 QCut Recorder。'
    function receive(e){
      if(e.source!==popup || e.origin!==base || e.data!=='qc-speech-ready')return
      window.removeEventListener('message',receive)
      const {port1,port2}=new MessageChannel()
      port1.onmessage=ev=>{
        port1.close()
        popup.close()
        if(!info.isConnected)return
        profile=ev.data
        profiles.set(profile.token,profile)
        show()
      }
      popup.postMessage('qc-speech',base,[port2])
    }
    window.addEventListener('message',receive)
    dialog.addEventListener('close',()=>{window.removeEventListener('message',receive);popup.close()},{once:true})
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
    return 90
  }
  async function wav(mix,length=mix.duration){
    const ctx=new OfflineAudioContext(1,Math.max(1,Math.round(length*16000)),16000)
    const src=ctx.createBufferSource()
    src.buffer=mix;src.connect(ctx.destination);src.start()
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
    const resp=await fetch(base+'/api/speech',{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',signal,body,
      headers:{'Content-Type':'audio/wav','X-QJ-Key':service.token,'X-QJ-Language':language,'X-QJ-Prompt':encodeURIComponent(prompt)}})
    const data=await resp.json()
    if(!resp.ok)throw Error(data.error||'请更新本机服务')
    return data
  }
  function open(){
    const io=studio.range(),c=current(),p=project
    const ranges=[...(io?[['入出点区间',io]]:[]),...(c && !isText(c.track)?[['所选片段时段',[c.start,end(c)]]]:[]),['完整时间线',[0,duration()]]]
    const tracks=project.tracks.flatMap((t,i)=>!isText(i)&&!t.hidden&&!t.mute?[[i,trackName(i)]]:[])
    modal('自动字幕',`<div class="formatGrid" id="asr">
      <div class="wide" id="asrSetup"><button id="asrConfig">配置 API · 本机窗口</button>
      <select id="asrProfiles" aria-label="选择已授权的服务"></select>
      <div class="qcTools"><button id="asrCheck">发送 1 秒测试音</button><button id="asrRevoke">撤销授权</button></div>
      <div id="asrService"  class="hint"></div></div>
      <label>识别区间<select id="asrRange">${choices(ranges.map(([name],i)=>[i,name]),0)}</select></label>
      <label>音频来源<select id="asrSource">${choices([['mix','可听混音'],...tracks,...(c&&source(c)?.file&&source(c).kind!=='image'?[['raw','所选片段原声（忽略静音）']]:[])],'mix')}</select></label>
      <label>语言<select id="asrLanguage">${choices([['zh','中文'],['','自动检测'],['en','英文'],['ja','日语'],['ko','韩语']],'zh')}</select></label>
      <label>专有词（选填）<input id="asrPrompt" type="text" maxlength="240"></label>
      <div id="asrInfo" class="formatNote"></div>
      <button id="asrRun" class="primary wide">确认发送并识别</button>
      <div id="asrStatus" class="formatNote" aria-live="polite"></div>
      <div id="asrReview" class="wide" hidden>
      <textarea rows="7" id="asrText" aria-label="识别结果"></textarea>
      <select id="asrDest" aria-label="目标轨道">${choices([['new','新增字幕轨'],...subtitles.tracks()],'new')}</select>
      <select id="asrMode" aria-label="写入方式"><option value="fill">只补空白</option><option value="replace">替换区间内未校对的整句</option></select>
      <button id="asrApply" class="primary">写入校对后的结果</button></div></div>
      <p class="hint">首次使用请启动新版 QCut Recorder。仅支持兼容的同步转写接口。关闭窗口会停止后续发送，已提交的请求可能仍计费。</p>`)
    const info=$('#asrInfo'),status=$('#asrStatus'),body=$('#asrText'),go=$('#asrRun'),review=$('#asrReview')
    const bounds=()=>ranges[+$('#asrRange').value][1]
    let controller,done=[],at,service,lockedRange
    function preview(){
      const [a,b]=bounds()
      at=a;done=[];review.hidden=true;status.textContent='';go.textContent='确认发送并识别'
      const list=$('#asrProfiles')
      list.hidden=profiles.size<2
      list.innerHTML=choices(Array.from(profiles.values(),(p,i)=>[i,p.host+' · '+p.model]),Array.from(profiles.values()).indexOf(profile))
      $('#asrCheck').disabled=$('#asrRevoke').disabled=!profile
      $('#asrService').textContent=profile?profile.host+' · '+profile.model:'未授权 · 密钥仅在本机服务内存中使用'
      info.textContent=subtitles.stamp(a)+' — '+subtitles.stamp(b)+'\n将向 '+(profile?.host||'所选服务')+' 提交最多 '+round(b-a)+' 秒音频'+($('#asrPrompt').value?'及专有词':'')+'，可能产生费用。外部服务会收到这些数据。'
      if($('#asrSource').value==='raw')info.textContent+='\n原声会忽略轨道静音、隐藏和音量调整，仅发送所选片段。'
      go.disabled=!profile||!(b>a)
    }
    $('#asrConfig').onclick=()=>configure(preview,status)
    $('#asrProfiles').onchange=e=>{profile=Array.from(profiles.values())[+e.target.value];preview()}
    $('#asrRevoke').onclick=()=>{revoke();preview()}
    $('#asrCheck').onclick=async e=>{
      const service=profile
      if(!confirm('向 '+service.host+' 发送一秒本机合成测试音？不含工程音频，服务商可能收费。'))return
      const btn=e.currentTarget
      btn.disabled=true
      try{
        const buf=new AudioBuffer({length:16000,sampleRate:16000,numberOfChannels:1})
        const data=buf.getChannelData(0)
        for(let i=0;i<data.length;i++)data[i]=.06*Math.sin(i*Math.PI/20)
        const response=await send(await wav(buf),'zh','',undefined,service)
        status.textContent=response.segments?.length?'接口连通，已收到时间戳':'接口连通，测试音未返回分句。请用短语音验证时间戳。'
      }catch(err){status.textContent=err.message}
      finally{btn.disabled=!!controller||!profile}
    }
    for(const el of $$('#asrRange,#asrSource,#asrLanguage,#asrPrompt'))el.oninput=()=>{
      if($('#asrSource').value==='raw')$('#asrRange').value=String(ranges.findIndex(r=>r[0]==='所选片段时段'))
      $('#asrRange').disabled=$('#asrSource').value==='raw'
      preview()
    }
    dialog.addEventListener('close',()=>controller?.abort(),{once:true})
    const present=()=>{
      if(!done.length)return
      review.hidden=false
      const timed=done.every(r=>r.len)
      body.value=timed?subtitles.serialize(done):done.map(r=>r.text).join('\n')
      $('#asrApply').disabled=!timed
      if(!timed)status.textContent+=' · 缺少有效时间戳，仅提供文稿'
    }
    go.onclick=async()=>{
      if(controller){controller.abort();return}
      const [a,b]=lockedRange=bounds(),lang=$('#asrLanguage').value,prompt=$('#asrPrompt').value,src=$('#asrSource').value
      service=profile
      const {signal}=controller=new AbortController()
      const check=()=>{if(signal.aborted||p!==project||!info.isConnected||!dialog.open)throw Error('已取消')}
      const fields=$$('#asrConfig,#asrRevoke,#asrProfiles,#asrCheck,#asrRange,#asrLanguage,#asrPrompt,#asrSource')
      fields.forEach(el=>el.disabled=true);go.textContent='取消识别';review.hidden=true
      try{
        while(at<b){
          let stop=Math.min(b,round(at+90))
          status.textContent='识别中 · '+subtitles.stamp(at)+' — '+subtitles.stamp(stop)
          const buffer=await mixAudio(check,at,stop,item=>src==='mix'||item.track===+src,src==='raw'?c:null)
          check()
          if(buffer && stop<b)stop=round(at+cutPoint(buffer))
          const sound=buffer && await wav(buffer,stop-at)
          check()
          if(sound){
            const res=await send(sound,lang,prompt,signal,service)
            check()
            if(!res.segments?.length && res.text)done.push({text:res.text})
            for(const s of res.segments||[]){
              if(!s.text)continue
              if(!(s.start>=0&&s.start<stop-at&&s.end>s.start&&s.end<=stop-at+.05))done.push({text:s.text})
              else done.push({start:round(at+s.start),len:round(Math.min(stop-at,s.end)-s.start),text:s.text})
            }
          }
          at=stop
        }
        status.textContent=done.length?'识别完成，请检查时间码与正文。':'未检测到可用语音或字幕'
      }catch(e){
        status.textContent=(signal.aborted?'已取消':e.message)+' · 重试前请核对计费，仅重试未完成部分。'
      }finally{
        controller=null
        if(info.isConnected&&dialog.open){
          fields.forEach(el=>el.disabled=false)
          $('#asrRange').disabled=src==='raw'
          go.textContent=at<b?'确认从失败分段继续':'识别完成'
          go.disabled=at>=b
          present()
        }
      }
    }
    $('#asrApply').onclick=()=>{
      try{
        const {rows,errors}=subtitles.parse(body.value)
        if(errors.length)throw Error(errors[0])
        if(rows.some(c=>c.start<lockedRange[0]-.00051||end(c)>at+.00051))throw Error('请将时间码限制在已识别范围内')
        const dest=$('#asrDest').value,mode=$('#asrMode').value
        if(dest!=='new'&&mode==='replace'){
          const n=laneClips(+dest).filter(c=>!c.reviewed&&c.start>=lockedRange[0]&&end(c)<=at).length
          if(!confirm('将替换 '+n+' 条未校对字幕。已校对与跨界字幕会保留。继续？'))return
        }
        subtitles.write(rows,dest,dest==='new'?'append':mode,[lockedRange[0],at])
        dialog.close()
      }catch(e){status.textContent=e.message}
    }
    preview()
  }
  return {open,wav}
})()
