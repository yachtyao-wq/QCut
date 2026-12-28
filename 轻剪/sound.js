'use strict'
// Stereo programme meter, before the monitor mute. Keep the direct sound path
// intact even if AudioWorklet is unavailable under the page's security policy.
const sound=(()=>{
  let bus,monitor,tap,over=0,held=[0,0],until=[0,0],lastOver=false,unavailable=false
  const lanes=new Map()
  let meterInput,measuring,watch=null,settleUntil=0
  const meter=$('#levels')
  // The measuring branch never changes the monitor or the offline mix.
  function lane(i){
    if(i===null)return bus
    if(!lanes.has(i)){
      const node=bus.context.createGain()
      node.connect(bus)
      lanes.set(i,node)
    }
    return lanes.get(i)
  }
  function switchMeter(i){
    watch=i
    if(bus){
      measuring?.disconnect(meterInput)
      measuring=lane(i)
      measuring.connect(meterInput)
    }
    reset()
  }
  function checkTrack(){
    if(watch!=null && (!project.tracks[watch]||isText(watch)))switchMeter(null)
  }
  function trackPicker(){
    $('#toggleMeter').insertAdjacentHTML('afterend','<select aria-label="电平表来源" id="meterSource">'+
      choices([['mix','成片混音'],...[...trackIds('video'),...trackIds('audio')].map(i=>[i,trackName(i)+' 电平'])],watch??'mix')+'</select>')
    $('#meterSource').onchange=e=>switchMeter(e.target.value==='mix'?null:+e.target.value)
  }
  const readout=n=>n>0?(20*Math.log10(n)).toFixed(1):'−∞'
  const pos=n=>clamp(100+20*Math.log10(n)/.6,0,100)+'%'
  function sample(values){
    // Discard worklet messages and analyser windows from the preceding source.
    if(playing && bus && bus.context.currentTime>=settleUntil)show(values)
  }
  function show(values){
    const stamp=performance.now()
    const hot=values.some(v=>v>=1)
    if(hot&&!lastOver)over++
    lastOver=hot
    for(const [i,el] of $$('#levels .level').entries()){
      const v=values[i]||0
      if(v>=held[i]||stamp>until[i]){held[i]=v;until[i]=stamp+1500}
      el.style.setProperty('--value',pos(v))
      el.style.setProperty('--hold',pos(held[i]))
      el.querySelector('b').textContent=unavailable?'—':readout(held[i])
    }
    meter.classList.toggle('hot',!!over)
    meter.title=unavailable?'无法测量当前浏览器音频':(watch==null?'混音':trackName(watch))+'峰值 dBFS · 过载 '+over+' 次 · 点击复位'+(muted?' · 仅监听静音':'')
    $('#levelFlag').textContent=unavailable?'不可用':over?'过载 '+over:muted?'监听静音':watch==null?'dBFS':trackName(watch)
  }
  function reset(){
    settleUntil=bus?bus.context.currentTime+(tap?0.05:4096/bus.context.sampleRate):0
    over=0;lastOver=false;held=[0,0];until=[0,0];show([0,0])}
  function processMeter(){
    class StereoMeter extends AudioWorkletProcessor {
      constructor(){super();this.peaks=[0,0];this.count=0}
      process(inputs){
        const input=inputs[0]
        for(let i=0;i<2;i++){
          const chan=input[i]||input[0]
          if(chan)for(let k=0;k<chan.length;k++)this.peaks[i]=Math.max(this.peaks[i],Math.abs(chan[k]))
        }
        if(++this.count>=16){this.port.postMessage(this.peaks);this.count=0;this.peaks=[0,0]}
        return true
      }
    }
    registerProcessor('qc-levels',StereoMeter)
  }
  async function attach(ctx){
    const url='data:text/javascript;charset=utf-8,'+encodeURIComponent('('+processMeter.toString()+')()')
    try{
      await ctx.audioWorklet.addModule(url)
      if(bus?.context!==ctx)return
      tap=new AudioWorkletNode(ctx,'qc-levels',{channelCount:2,channelCountMode:'explicit'})
      tap.port.onmessage=e=>{if(bus?.context===ctx)sample(e.data)}
      meterInput.connect(tap).connect(ctx.destination) // worklet emits only silent samples
    }catch{
      if(bus?.context!==ctx)return
      try{
        const splitter=ctx.createChannelSplitter(2)
        meterInput.connect(splitter)
        const channels=[0,1].map(i=>{
          const node=ctx.createAnalyser()
          node.fftSize=4096
          splitter.connect(node,i)
          return node
        })
        const data=new Float32Array(4096)
        const timer=setInterval(()=>{
          if(bus?.context!==ctx){clearInterval(timer);return}
          if(!playing)return
          sample(channels.map(ch=>{
            ch.getFloatTimeDomainData(data)
            let peak=0
            for(let i=0;i<data.length;i++)peak=Math.max(peak,Math.abs(data[i]))
            return peak
          }))
        },40)
      }catch{unavailable=true;show([0,0])}
    }
  }
  function output(ctx,track){
    if(!bus||bus.context!==ctx){
      lanes.clear()
      bus=ctx.createGain()
      meterInput=ctx.createGain()
      meterInput.channelCountMode='explicit'
      meterInput.channelCount=2
      measuring=null
      switchMeter(watch)
      monitor=ctx.createGain()
      monitor.gain.value=muted?0:1
      bus.connect(monitor).connect(ctx.destination)
      attach(ctx)
    }
    return lane(track)
  }
  function listen(){if(monitor)monitor.gain.value=muted?0:1;show([0,0])}
  meter.onclick=reset
  reset()

  // BS.1770 stereo at 48 kHz. Carry filter history and 100 ms sums between
  // chunks. Use four phases of a windowed sinc interpolator for peak estimates.
  function analyser(){
    const blocks=[], filters=[[],[]], hist=[new Float64Array(32),new Float64Array(32)]
    const coeff=[.25,.5,.75].map(p=>{
      const a=Array.from({length:16},(_,k)=>{
        const x=k-7-p
        return Math.sin(Math.PI*x)/(Math.PI*x)*(.5+.5*Math.cos(Math.PI*x/8))
      })
      const sum=a.reduce((a,b)=>a+b)
      return a.map(v=>v/sum)
    })
    let peak=0,n=0,sum=0
    function biquad(b0,b1,b2,a1,a2){
      let z1=0,z2=0
      return x=>{const y=b0*x+z1;z1=b1*x-a1*y+z2;z2=b2*x-a2*y;return y}
    }
    for(let ch=0;ch<2;ch++) filters[ch]=[
      biquad(1.53512485958697,-2.69169618940638,1.19839281085285,-1.69065929318241,.73248077421585),
      biquad(1,-2,1,-1.99004745483398,.99007225036621)
    ]
    function peakAt(ch,x,k){
      const buf=hist[ch],j=k&15
      buf[j]=buf[j+16]=x
      peak=Math.max(peak,Math.abs(x))
      for(let p=0;p<3;p++){
        const a=coeff[p]
        let v=0
        for(let z=0;z<16;z++)v+=a[z]*buf[j+1+z]
        peak=Math.max(peak,Math.abs(v))
      }
    }
    function push(buffer){
      if(buffer && buffer.sampleRate!==48000)throw Error('需要 48 kHz 混音')
      const l=buffer.getChannelData(0),r=buffer.numberOfChannels>1?buffer.getChannelData(1):l
      for(let i=0;i<l.length;i++){
        for(let ch=0;ch<2;ch++){
          const x=ch?r[i]:l[i],f=filters[ch],y=f[1](f[0](x))
          sum+=y*y
          peakAt(ch,x,n)
        }
        if(++n%4800===0){blocks.push(sum/4800);sum=0}
      }
    }
    function result(){
      for(let i=0;i<16;i++)for(let ch=0;ch<2;ch++)peakAt(ch,0,n+i)
      const lu=e=>-.691+10*Math.log10(e), energies=[]
      for(let i=3;i<blocks.length;i++){
        const e=(blocks[i]+blocks[i-1]+blocks[i-2]+blocks[i-3])/4
        if(lu(e)>-70)energies.push(e)
      }
      const mean=a=>a.reduce((x,y)=>x+y,0)/a.length
      const gate=mean(energies)*.1
      const lufs=lu(mean(energies.filter(e=>e>gate)))
      return {lufs,peak:20*Math.log10(peak)}
    }
    return {push,result}
  }
  function suggestion(m,target,limit){
    if(!Number.isFinite(m.lufs)||!Number.isFinite(m.peak))return null
    const gain=Math.min(target-m.lufs,limit-m.peak,30)
    return {...m,gain,limited:gain<target-m.lufs-.001}
  }
  const describe=m=>m?'综合 '+m.lufs.toFixed(1)+' LUFS　真峰值约 '+m.peak.toFixed(1)+' dBTP\n增益 '+m.gain.toFixed(2)+' dB　预计 '+(m.lufs+m.gain).toFixed(1)+' LUFS'+(m.limited?' · 增益受限':''):'无可测音频，静音或不足 400 毫秒'
  async function analyse(a,b,filter,check,update){
    const meter=analyser()
    for(let t=a;t<b;t=round(t+15)){
      check()
      const stop=Math.min(b,round(t+15))
      update(t)
      const buf=await mixAudio(check,t,stop,filter)
      check()
      meter.push(buf||new AudioBuffer({length:Math.max(1,Math.round((stop-t)*48000)),numberOfChannels:2,sampleRate:48000}))
      await delay(0)
    }
    return meter.result()
  }
  // A mix correction belongs to one export range. Never change other clips
  // as a side effect of measuring the delivery range.
  let delivery
  const fingerprint=()=>JSON.stringify([project.id,project.tracks,project.clips.filter(c=>!isText(c.track)).map(c=>
    [c.id,c.mid,c.track,c.start,c.len,c.offset,c.speed,c.volume,c.fadeIn,c.fadeOut,c.gainDb,c.detached])])
  function match(range){
    const [a,b]=range||[0,duration()]
    return delivery&&delivery.a===a&&delivery.b===b&&delivery.key===fingerprint()?delivery:null
  }
  // Preserve stereo and the original sample rate for the gain audition.
  function listenFile(buffer){
    const n=buffer.length,rate=buffer.sampleRate,raw=new DataView(new ArrayBuffer(44+n*4))
    const put=(at,str)=>[...str].forEach((c,i)=>raw.setUint8(at+i,c.charCodeAt(0)))
    put(0,'RIFF');put(8,'WAVEfmt ');put(36,'data')
    for(const [i,v] of [[4,raw.byteLength-8],[16,16],[24,rate],[28,rate*4],[40,n*4]])raw.setUint32(i,v,true)
    for(const [i,v] of [[20,1],[22,2],[32,4],[34,16]])raw.setUint16(i,v,true)
    for(let ch=0;ch<2;ch++){
      const data=buffer.getChannelData(ch)
      for(let i=0;i<n;i++)raw.setInt16(44+i*4+ch*2,clamp(data[i],-1,1)*32767,true)
    }
    return new Blob([raw],{type:'audio/wav'})
  }
  function open(){
    const io=studio.range(),selected=clipSelection.targets().filter(c=>!isText(c.track)&&source(c)?.kind!=='image')
    modal('响度统一',`<div class="formatGrid">
      <label class="wide">分析与应用范围<select id="normScope">${choices([...(io?[['io','入出点混音 · 仅本次导出']]:[]),['mix','全片混音 · 仅本次导出'],...(selected.length?[['clips','分别匹配选中片段 · '+selected.length+' 段']]:[])],io?'io':selected.length?'clips':'mix')}</select></label>
      <label>目标 LUFS<input type="number" min="-40" max="-5" step=".1" id="normTarget" value="-23"></label>
      <label>真峰值上限 dBTP<input type="number" min="-12" max="0" step=".1" id="normLimit" value="-1"></label>
      <button id="normRun" class="wide">开始分析</button>
      <button id="normBefore" disabled>试听原混音</button><button id="normHear" disabled>试听调整后</button>
      <div class="formatNote" id="normResult" aria-live="polite">参考值可改。恒定增益，优先保护峰值。分析会计入已有音量、静音和淡入淡出。</div>
      <label class="wide">试听前 8 秒 · 分别匹配时播放首个可测片段<audio controls id="normAudio"></audio></label>
      </div>`,'应用',()=>{
        if(key!==fingerprint())return fail('声音已变化，请重新分析')
        if(mode==='clips'){
          if(plans.some(p=>locked(p.c)))return fail('请先解锁选中轨道')
          edit(()=>{for(const {c,m} of plans)if(m)c.gainDb=(c.gainDb||0)+m.gain})
          toast('已匹配可测片段，请再检查最终混音')
        }else{
          delivery={...plans[0],key,limit}
          toast('已准备增益，请按相同范围导出')
        }
      })
    const out=$('#normResult'),run=$('#normRun'),hear=$('#normHear'),submit=$('dialog .primary'),audio=$('#normAudio')
    const before=$('#normBefore')
    const fields=$$('#normScope,#normTarget,#normLimit')
    let mode,plans,key,limit,token=0,url
    function invalidate(){
      token++;submit.disabled=before.disabled=hear.disabled=true;run.disabled=false
      audio.pause();audio.removeAttribute('src')
      if(url)URL.revokeObjectURL(url)
    }
    invalidate()
    dialog.addEventListener('close',invalidate,{once:true})
    const fail=msg=>{out.textContent=msg;return false}
    fields.forEach(el=>el.oninput=()=>{invalidate();out.textContent='参数已变更，请重新分析'})
    run.onclick=async()=>{
      invalidate()
      const job=token
      mode=fields[0].value
      limit=fields[2].valueAsNumber
      const target=fields[1].valueAsNumber
      if(!Number.isFinite(target+limit)||fields.some(el=>!el.checkValidity()))return fail('目标范围 −40 至 −5，上限 −12 至 0')
      key=fingerprint()
      const [a,b]=mode==='io'?io:[0,duration()]
      plans=mode==='clips'?selected.map(c=>({a:c.start,b:end(c),c})):[{a,b}]
      const check=()=>{if(token!==job||!dialog.open||!out.isConnected)throw Error('已取消')}
      run.disabled=true
      try{
        for(const p of plans){
          const m=await analyse(p.a,p.b,c=>!p.c||p.c===c,check,t=>{out.textContent='正在分析 '+timecode(t)+' / '+timecode(p.b)+' · 关闭可取消'})
          check()
          p.m=suggestion(m,target,limit)
        }
        out.textContent=plans.map(p=>(p.c?source(p.c).name+' · ':'')+describe(p.m)).join('\n\n')
        submit.disabled=before.disabled=hear.disabled=!plans.some(p=>p.m)
        submit.textContent=mode==='clips'?'应用到片段':'用于本次导出'
      }catch(e){if(job===token)fail(e.message)}finally{if(job===token)run.disabled=false}
    }
    before.onclick=hear.onclick=async e=>{
      const corrected=e.currentTarget===hear
      const job=token
      const p=plans.find(p=>p.m)
      const check=()=>{if(job!==token)throw Error('已取消')}
      try{
        const buf=await mixAudio(check,p.a,Math.min(p.b,p.a+8),c=>!p.c||c===p.c)
        check()
        if(!buf)return fail('前 8 秒没有声音')
        if(corrected)amplify(buf,p.m.gain)
        if(url)URL.revokeObjectURL(url)
        audio.src=url=URL.createObjectURL(listenFile(buf))
        await audio.play()
      }catch(e){if(job===token)fail(e.message)}
    }
  }
  function amplify(buf,db){
    const gain=10**(db/20)
    for(let i=0;i<buf.numberOfChannels;i++){
      const data=buf.getChannelData(i)
      for(let j=0;j<data.length;j++)data[j]*=gain
    }
  }
  async function verify(blob,check,limit){
    const ctx=new OfflineAudioContext(2,1,sampleRate)
    const reader=await audioReader({file:blob,kind:'video'},ctx)
    if(!reader)return '未读取到音轨'
    const meter=analyser()
    async function push(buf){
      if(buf.sampleRate!==48000){
        const offline=new OfflineAudioContext(2,Math.ceil(buf.duration*48000),48000)
        const s=offline.createBufferSource()
        s.buffer=buf;s.connect(offline.destination);s.start()
        buf=await offline.startRendering()
      }
      meter.push(buf)
    }
    try{
      if(reader.buffer)await push(reader.buffer)
      else for await(const {buffer} of reader.sink.buffers()){check();await push(buffer)}
      const r=meter.result()
      return (Number.isFinite(r.lufs)?'回读 '+r.lufs.toFixed(1)+' LUFS':'无有效响度，检查静音或时长')+' · 真峰值约 '+r.peak.toFixed(1)+' dBTP'+(r.peak>limit?' · 超出上限，请降低增益':'')
    }finally{reader.input?.dispose()}
  }
  return {trackPicker,checkTrack,pending:()=>!!delivery,clearDelivery:()=>delivery=null,open,reset,output,listen,analyser,suggestion,match,verify,amplify,clear:()=>{delivery=null;lanes.clear();watch=meterInput=measuring=bus=monitor=tap=null;unavailable=false;reset()}}
})()
