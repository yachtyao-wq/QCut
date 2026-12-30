'use strict'
// Read the first timecode sample without loading large media payloads.
const timecodeAlignment=(()=>{
  async function embedded(file){
    if(!file)return null
    let budget=512
    async function read(at,n){
      if(--budget<0||at<0||!Number.isSafeInteger(at+n)||at+n>file.size)throw Error('无效时码')
      return new DataView(await file.slice(at,at+n).arrayBuffer())
    }
    const wide=(v,i)=>v.getUint32(i)*4294967296+v.getUint32(i+4)
    async function* boxes({at,end}){
      while(at+8<=end){
        const h=await read(at,8)
        const type=String.fromCharCode(...new Uint8Array(h.buffer,4,4))
        const size=h.getUint32(0),header=size===1?16:8
        const next=size===1?at+wide(await read(at+8,8),0):size?at+size:end
        if(next>end||next<at+header)return
        yield {type,at:at+header,end:next}
        at=next
      }
    }
    async function find(parent,...types){
      if(parent)for await(const box of boxes(parent))if(types.includes(box.type))return box
    }
    const moov=await find({at:0,end:file.size},'moov')
    if(!moov)return null
    for await(const trak of boxes(moov)){
      if(trak.type!=='trak')continue
      const mdia=await find(trak,'mdia')
      const handler=await find(mdia,'hdlr')
      if(!handler||handler.end-handler.at<12||(await read(handler.at+8,4)).getUint32(0)!==0x746d6364)continue
      const table=await find(await find(mdia,'minf'),'stbl')
      const desc=await find(table,'stsd'),chunks=await find(table,'stco','co64')
      if(!desc||desc.end-desc.at<41||!chunks)continue
      const v=await read(desc.at,41)
      if(!v.getUint32(4)||v.getUint32(12)!==0x746d6364)continue // tmcd
      const flags=v.getUint32(28),fps=v.getUint32(32)/v.getUint32(36),drop=!!(flags&1)
      if((flags&8)||!(fps>=1&&fps<=120)||Math.round(fps)!==v.getUint8(40)||drop&&!canDrop(fps))continue
      const width=chunks.type==='co64'?8:4
      if(chunks.end-chunks.at<8+width)continue
      const offsets=await read(chunks.at,8+width)
      if(!offsets.getUint32(4))continue
      const sample=width===8?wide(offsets,8):offsets.getUint32(8)
      return {frames:(await read(sample,4)).getInt32(0),fps,drop}
    }
    return null
  }

  const canDrop=fps=>[30,60].some(n=>Math.abs(fps-n*1000/1001)<.001)
  const wrap=(value,period)=>((value%period)+period)%period
  function grid(fps,drop){
    const n=Math.round(fps),skip=drop?n/15:0
    return {n,skip,day:(600*n-9*skip)*144}
  }
  function format(frames,fps,drop){
    const {n,skip,day}=grid(fps,drop)
    let f=wrap(frames,day)
    if(skip){
      const ten=600*n-9*skip
      f+=skip*(9*Math.floor(f/ten)+Math.max(0,Math.floor((f%ten-skip)/(60*n-skip))))
    }
    const s=Math.floor(f/n)
    return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(pad).join(':')+
      (drop?';':':')+String(f%n).padStart(n>100?3:2,'0')
  }
  function parse(value,fps){
    const match=/^(\d\d):(\d\d):(\d\d)([:;])(\d{2,3})$/.exec(value.trim())
    if(!match)return null
    const [,h,m,s,sep,f]=match,drop=sep===';'
    if(drop&&!canDrop(fps))return null
    const {n,skip,day}=grid(fps,drop)
    if(+h>=24||+m>=60||+s>=60||+f>=n||(+m%10&&+s===0&&+f<skip))return null
    const minutes=h*60+Number(m)
    return {frames:(minutes*60+Number(s))*n+Number(f)-skip*(minutes-Math.floor(minutes/10)),day,drop}
  }

  function open(){
    const selected=new Set(clipSelection.targets())
    const rows=[]
    for(const track of trackIds('video')){
      const clips=laneClips(track),videos=clips.filter(c=>source(c)?.kind==='video')
      const c=videos.find(v=>selected.has(v))||videos[0]
      if(c){
        const m=source(c)
        rows.push({track,clips,c,m,fps:m.fps?exactFPS(m.fps):frameRate})
      }
    }
    if(rows.length<2)return toast('请先在至少两条视频轨上放入视频')
    modal('视频轨道时码对齐',`
      <p>按每轨选中视频的入点对齐，未选时用首个视频。整轨平移，保留片段间距，最早的轨道从原最左位置开始。</p>
      <div id="tcTracks"></div>
      <p class="hint">可修改入点时码（时:分:秒:帧）。录制时间为本机估算，直播延迟可能不同。独立音频和字幕轨保持原位。</p>
      <div id="tcStatus" role="status"></div>`,'应用对齐',()=>{
        const plan=preview()
        if(!plan)return false
        edit(()=>{
          for(const r of plan){
            for(const c of r.clips)c.start=round(c.start+r.shift)
            if(r.edited)r.c.manualTC={frames:r.tc.frames-Math.round(r.c.offset*r.fps),fps:r.fps,drop:r.tc.drop}
          }
        })
        toast('已按时码对齐 '+plan.length+' 条视频轨')
      })
    const list=$('#tcTracks'),status=$('#tcStatus'),apply=$('dialog .actions .primary')
    function preview(){
      apply.disabled=true
      const active=rows.filter(r=>r.check.checked)
      for(const r of rows){
        r.output.textContent=locked(r.c)?'已锁定':''
        r.input.disabled=!r.check.checked
        r.tc=parse(r.input.value,r.fps)
        r.input.setAttribute('aria-invalid',!!(r.check.checked&&r.input.value&&!r.tc))
      }
      if(active.length<2){status.textContent='请勾选至少两条未锁定的视频轨。';return}
      if(active.some(r=>!r.tc)){status.textContent='请补全所选视频的有效入点时码。';return}
      // Unwrap around the first anchor for takes spanning midnight.
      const first=active[0],left=Math.min(...active.map(r=>r.clips[0].start))
      for(const r of active){
        const period=r.tc.day/r.fps
        const delta=wrap(r.tc.frames/r.fps-first.tc.frames/first.fps+period/2,period)-period/2
        r.origin=delta-r.c.start+r.clips[0].start
      }
      const earliest=Math.min(...active.map(r=>r.origin))
      const shifts=new Map()
      for(const r of active){
        const target=left+nearestFrame(r.origin-earliest)
        r.shift=round(target-r.clips[0].start)
        const frames=Math.round(r.shift*frameRate)
        r.output.textContent=timecode(target,true)+' · '+(frames>0?'+':'')+frames+' 帧'
        shifts.set(r.track,r.shift)
      }
      const groups=new Map()
      for(const c of project.clips)if(c.group){
        const shift=shifts.get(c.track)||0
        if(groups.has(c.group)&&Math.abs(groups.get(c.group)-shift)>1e-6){
          status.textContent='对齐会拆开跨轨组合，请先解除组合。'
          return
        }
        groups.set(c.group,shift)
      }
      apply.disabled=false
      status.textContent='已选 '+active.length+' 轨 · 预览为对齐后的轨道起点和移动帧数'
      return active
    }
    for(const r of rows){
      const {track,c,m}=r,name=trackName(track)
      const row=document.createElement('section')
      row.innerHTML=`<label><input type="checkbox" ${locked(c)?'disabled':'checked'}>${name} · ${esc(m.name)}</label>
        <input type="text" maxlength="12" placeholder="00:00:00:00" aria-label="${name} 入点时码" autocomplete="off">
        <small></small><output></output>`
      list.append(row)
      r.check=row.querySelector('[type=checkbox]')
      r.input=row.querySelector('[type=text]')
      r.output=row.querySelector('output')
      r.check.onchange=preview
      const describe=label=>row.querySelector('small').textContent=label+' · '+Number(r.fps.toFixed(3))+' fps'
      r.input.oninput=()=>{r.edited=true;describe('手动');preview()}
      if(locked(c))continue
      describe('读取中')
      async function load(){
        const info=c.manualTC||await embedded(m.file).catch(()=>null)
        if(!row.isConnected||r.edited)return
        const wall=project.assetMeta?.[c.mid]?.wall
        if(info){
          r.fps=info.fps
          r.input.value=format(info.frames+Math.round(c.offset*r.fps),r.fps,info.drop)
          describe(c.manualTC?'手动':'内嵌时码')
        }else if(wall){
          r.fps=frameRate
          const date=new Date(wall)
          const seconds=date.getHours()*3600+date.getMinutes()*60+date.getSeconds()+date.getMilliseconds()/1000+c.offset
          const drop=canDrop(r.fps)
          r.input.value=format(Math.round(seconds*(drop?r.fps:Math.round(r.fps))),r.fps,drop)
          describe('本机录制时间（估算）')
        }else describe('手动输入')
        preview()
      }
      Promise.resolve().then(load)
    }
    preview()
  }
  return {open}
})()
