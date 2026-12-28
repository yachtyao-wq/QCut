'use strict'
// All list edits, file imports and recognition results operate on ordinary text clips.
const subtitles = (()=>{
  let owner, track, query='', pending=false, following=true, rows=[], activeRow, page=0
  const stamp = t=>{
    const ms=Math.round(t*1000)
    return pad(Math.floor(ms/3600000))+':'+pad(Math.floor(ms/60000)%60)+':'+pad(Math.floor(ms/1000)%60)+','+String(ms%1000).padStart(3,'0')
  }
  function parse(raw) {
    const out=[], errors=[]
    const lines=raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n')
    const read=s=>{
      const m=/^(\d{1,4}):([0-5]\d):([0-5]\d)[,.](\d{1,3})$/.exec(s)
      return m ? +m[1]*3600 + +m[2]*60 + +m[3] + Number('0.'+m[4]) : NaN
    }
    for(let i=0;i<lines.length;) {
      if (!lines[i].trim()) { i++;continue }
      const line=i+1
      if (/^\d+$/.test(lines[i].trim())) i++
      const bounds=String(lines[i++]||'').trim().split(/\s*-->\s*/)
      const [a,b]=bounds.length===2?bounds.map(read):[]
      const text=[]
      while(i<lines.length && lines[i].trim()) text.push(lines[i++])
      const value=text.join('\n').trim()
      if (!(b>a) || b>1e7 || !value || value.length>500 || value.includes('-->')) {
        errors.push('第 '+line+' 行 · '+(!(b>a)?'时间码无效或倒序':'检查正文、分隔空行和长度（最多 500 字）'))
      } else out.push({start:round(a),len:round(b-a),text:value,line})
    }
    return {rows:out.sort((a,b)=>a.start-b.start),errors}
  }
  function serialize(list,from=0,to=Infinity,zero=true) {
    const offset=zero?from:0, parts=[]
    for(const c of list) {
      const a=Math.round((Math.max(from,c.start)-offset)*1000),b=Math.round((Math.min(end(c),to)-offset)*1000)
      if(b>a && c.text.trim()) parts.push([parts.length+1,stamp(a/1000)+' --> '+stamp(b/1000),c.text.trim()].join('\r\n'))
    }
    return parts.join('\r\n\r\n')+(parts.length?'\r\n':'')
  }
  function downloadText(name,text) {
    const a=document.createElement('a')
    a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}))
    a.download=name
    a.click()
    setTimeout(()=>URL.revokeObjectURL(a.href),30000)
  }
  function write(items,dest='new',mode='append',bounds) {
    if(!items.length) throw Error('没有可写入的字幕')
    const fresh=dest==='new', id=fresh?project.tracks.length:+dest
    if(id>=128 || (!fresh && (!isText(id)||project.tracks[id].lock))) throw Error('轨道已锁定或数量达到上限')
    const remove=new Set()
    const existing=fresh?[]:laneClips(id)
    if(mode==='replace' && bounds) for(const c of existing) {
      if(c.start>=bounds[0] && end(c)<=bounds[1] && !c.reviewed) remove.add(c)
    }
    const keep=existing.filter(c=>!remove.has(c))
    let at=0, last=0
    const accepted=[]
    for(const c of items) {
      while(at<keep.length && end(keep[at])<=c.start) at++
      if(c.start<last || (keep[at] && end(c)>keep[at].start)) {
        if(mode==='fill') continue
        throw Error('时间重叠，无法写入 '+stamp(c.start)+'。请检查源字幕、跨区或已校对条目。')
      }
      if(!(c.len>0 && c.start>=0 && end(c)<=1e7 && c.text.trim() && c.text.length<=500)) throw Error('请检查时间与正文长度')
      last=end(c)
      accepted.push(Object.assign(clip(null,id,c.start,c.len,c.text),project.captionPosition))
    }
    if(!accepted.length || project.clips.length+accepted.length-remove.size>50000) throw Error('没有空位或工程片段过多')
    edit(()=>{
      if(fresh) project.tracks.push({kind:'text'})
      project.clips=project.clips.filter(c=>!remove.has(c)).concat(accepted)
      selected=accepted[0].id
      clipSelection.single(accepted[0])
      trackFocus.set(id)
      track=id;query='';pending=false;following=true
      now=accepted[0].start
      if(+zoom.value===0 && duration()>fitDuration) fitScale()
    })
    follow()
    toast('已写入 '+accepted.length+' 条字幕'+(items.length>accepted.length?'，跳过重叠 '+(items.length-accepted.length)+' 条':''))
  }
  const tracks=()=>trackIds('text').map(i=>[i,trackName(i)])
  function importSrt() {
    modal('导入 SRT',`<div class="formatGrid">
    <input class="wide" type="file" id="srtFile" accept=".srt,.txt">
    <label>编码<select id="srtEncoding"><option>UTF-8</option><option>GB18030</option></select></label>
    <label>目标轨道<select id="srtDest">${choices([['new','新字幕轨'],...tracks()],'new')}</select></label>
    <label>起点<select id="srtAlign">${choices([['abs','文件原时间'],['cursor','首句对齐播放头'],...(studio.range()?[['in','首句对齐入点']]:[])],'abs')}</select></label>
    <label>额外偏移（毫秒）<input type="number" id="srtOffset" value="0" step="1"></label>
    <div class="formatNote" id="srtInfo">选择字幕文件，导入前会检查时间码与重叠。</div>
    <button hidden id="srtIssues">保存问题清单</button></div>`,'导入字幕',()=>{
      try { write(result,$('#srtDest').value) } catch(e){ note.textContent=e.message;return false }
    })
    const note=$('#srtInfo'), submit=$('dialog .primary'),issues=$('#srtIssues')
    let data,result,seq=0
    submit.disabled=true
    function preview() {
      if(!data)return
      submit.disabled=true;issues.hidden=true
      try{
        const text=new TextDecoder($('#srtEncoding').value,{fatal:true}).decode(data)
        const {rows,errors}=parse(text), align=$('#srtAlign').value
        let delta=$('#srtOffset').valueAsNumber/1000
        if(!Number.isFinite(delta))return note.textContent='请输入有效偏移'
        if(align!=='abs' && rows.length)delta+=(align==='in'?studio.range()[0]:now)-rows[0].start
        let prev=0
        for(const c of rows) {
          c.start=round(c.start+delta)
          if(c.start<prev) errors.push('第 '+c.line+' 行 · '+(c.start<0?'早于零点':'时间重叠'))
          prev=end(c)
        }
        result=rows
        const last=rows.length?end(rows.at(-1)):0
        note.textContent=(rows.length?rows.length+' 条 · '+stamp(rows[0].start)+' — '+stamp(last)+'\n偏移 '+Math.round(delta*1000)+' ms'+(last>duration()?' · 将延长时间线':'')+'\n'+rows.slice(0,3).map(c=>c.text).join('\n'):'无有效字幕')+
          (errors.length?'\n'+errors.length+' 处问题，修正后重新选择文件\n'+errors.slice(0,3).join('\n'):'')
        issues.hidden=!errors.length
        issues.onclick=()=>downloadText('字幕问题.txt',errors.join('\n'))
        submit.disabled=!!errors.length||!rows.length
      }catch{note.textContent='无法解码，请切换编码或检查文件'}
    }
    $('#srtFile').onchange=async e=>{
      const file=e.target.files[0], id=++seq
      result=data=null;submit.disabled=true
      if(!file||file.size>10*1024**2)return note.textContent='请使用 10 MB 以内的字幕文件'
      try{const bytes=await file.arrayBuffer();if(seq===id && note.isConnected){data=bytes;preview()}}
      catch{note.textContent='文件读取失败'}
    }
    for(const el of $$('#srtEncoding,#srtAlign,#srtOffset,#srtDest'))el.oninput=preview
  }
  function exportSrt() {
    const range=studio.range()
    modal('导出 SRT',`<div class="formatGrid">
      <label>轨道<select id="srtOut">${choices([...tracks(),['all','每轨单独导出']],track??captionTrack())}</select></label>
      <label>范围<select id="srtRange">${choices([['all','完整时间线'],...(range?[['io','入出点区间']]:[])],range?'io':'all')}</select></label>
      <label class="wide">时间码<select id="srtTime"><option>区间从零开始</option><option>保留工程时间码</option></select></label>
      <div class="formatNote" id="srtStats"></div></div><p class="hint">UTF-8 纯文本，样式保留在工程内。多轨下载时请允许多个文件。</p>`,'下载 SRT',()=>{
        for(const [name,text] of output)downloadText(name,text)
      })
    let output
    function update(){
      const key=$('#srtOut').value,[a,b]=$('#srtRange').value==='io'?range:[0,duration()]
      output=trackIds('text').filter(i=>key==='all'||i===+key).map(i=>[project.name+'-'+trackName(i)+'.srt',serialize(laneClips(i),a,b,!$('#srtTime').selectedIndex)]).filter(x=>x[1])
      $('#srtStats').textContent=output.length?output.length+' 个文件 · '+stamp(a)+' — '+stamp(b)+'\n'+output[0][1].split('\r\n').slice(0,3).join('\n'):'此范围没有字幕'
      $('dialog .primary').disabled=!output.length
    }
    for(const el of $$('dialog select'))el.onchange=update
    update()
  }
  function revise(c){
    if(locked(c))return toast('请先解锁字幕轨')
    const lane=laneClips(c.track),i=lane.indexOf(c),next=lane[i+1]
    modal('校对字幕 · '+stamp(c.start)+' — '+stamp(end(c)),`<div class="formatGrid">
      <textarea class="wide" id="cueBody" maxlength="500" rows="4" aria-label="字幕正文">${esc(c.text)}</textarea>
      <button id="cueSplit">按光标与播放头拆分</button><button id="cueJoin" ${next?'':'disabled'}>合并下句${next?' · 间隔 '+round(next.start-end(c))+'s':''}</button>
      <div class="formatNote" id="cueNote">Enter 校对并继续，Shift + Enter 换行，Esc 取消</div></div>`,'确认校对',()=>commit(false))
    const field=$('#cueBody'),note=$('#cueNote')
    field.focus()
    function commit(advance) {
      if(!field.value.trim()){note.textContent='正文不能为空';return false}
      edit(()=>{c.text=field.value;c.reviewed=true})
      if(advance && next){seek(next.start);follow();revise(next);return false}
    }
    field.onkeydown=e=>{
      if(e.key==='Enter' && !e.shiftKey && !e.isComposing){e.preventDefault();if(commit(true)!==false)dialog.close()}
    }
    $('#cueSplit').onclick=()=>{
      const a=field.value.slice(0,field.selectionStart).trim(),b=field.value.slice(field.selectionStart).trim()
      if(!a||!b||now<=c.start||now>=end(c)||project.clips.length>=50000)return note.textContent='先将播放头移到句中，再把文字光标放到分句处'
      edit(()=>{
        project.clips.push({...c,id:uid(),text:b,start:now,len:round(end(c)-now),reviewed:false})
        Object.assign(c,{text:a,len:round(now-c.start),reviewed:false})
      })
      dialog.close()
    }
    $('#cueJoin').onclick=()=>{
      const text=(field.value+'\n'+next.text).trim()
      if(text.length>500)return note.textContent='合并超过 500 字'
      edit(()=>{Object.assign(c,{text,len:round(end(next)-c.start),reviewed:false});project.clips.splice(project.clips.indexOf(next),1)})
      dialog.close()
    }
  }
  function batch(){
    const list=rows.slice()
    if(!list.length)return toast('没有命中的字幕')
    modal('批量校对 · 当前筛选结果',`<div class="formatGrid">
      <label>查找<input type="text" id="cueFind" value="${esc(query)}"></label><label>替换为<input type="text" id="cueWith"></label>
      <label>整体偏移<input type="number" id="cueDelta" value="0"></label><label>单位<select id="cueUnit"><option>毫秒</option><option>工程帧</option></select></label>
      <div class="formatNote" id="cueDiff"></div><div class="wide cueReview"></div></div>`,'应用修改',()=>{
        if(!preview())return false
        edit(()=>{for(const [c,text,start] of changes)Object.assign(c,{text,start,reviewed:false})})
      })
    let changes=[]
    const excluded=new Set()
    function preview(rebuild=false){
      const find=$('#cueFind').value, sub=$('#cueWith').value
      const dt=$('#cueDelta').valueAsNumber*($('#cueUnit').selectedIndex?1/frameRate:.001)
      const hits=list.filter(c=>!find||c.text.includes(find))
      const box=$('.cueReview')
      if(rebuild){
        box.replaceChildren()
        for(const c of hits){
          const label=document.createElement('label'),cb=document.createElement('input')
          cb.type='checkbox';cb.checked=!excluded.has(c)
          cb.onchange=()=>{if(cb.checked)excluded.delete(c);else excluded.add(c);preview()}
          label.append(cb,stamp(c.start)+' '+c.text+(find?' → '+c.text.replaceAll(find,()=>sub):''))
          box.append(label)
        }
      }
      changes=hits.filter(c=>!excluded.has(c)).map(c=>[c,find?c.text.replaceAll(find,()=>sub):c.text,round(c.start+dt)])
      const moving=new Set(changes.map(a=>a[0]))
      let bad=!Number.isFinite(dt)||changes.some(([c,t,s])=>locked(c)||!t.trim()||t.length>500||s<0||s+c.len>1e7)
      for(const id of trackIds('text')){
        let prev=0
        for(const c of laneClips(id)){
          const at=round(c.start+(moving.has(c)?dt:0))
          if(at<prev)bad=true
          prev=round(at+c.len)
        }
      }
      $('#cueDiff').textContent=bad?'请检查轨道锁定、时间越界、重叠和正文长度':changes.length+' 条 · 可取消勾选以排除'
      $('dialog .primary').disabled=!!bad||!changes.length||(!dt&&!find)
      return !$('dialog .primary').disabled
    }
    for(const el of $$('#cueFind,#cueWith,#cueUnit,#cueDelta'))el.oninput=()=>preview(true)
    preview(true)
  }
  let runningEnds=[]
  function draw(){
    const box=$('#cueRows')
    if(!box)return
    const filtered=project.clips.filter(c=>isText(c.track)&&(track==null||track===c.track)).sort((a,b)=>a.start-b.start)
    rows=filtered.filter(c=>(!pending||!c.reviewed)&&c.text.includes(query))
    let latest=0
    runningEnds=rows.map(c=>latest=Math.max(latest,end(c)))
    page=clamp(page,0,Math.max(0,Math.ceil(rows.length/40)-1))
    $('#cueCount').textContent=rows.length+' 条 · '+(page+1)+' / '+Math.max(1,Math.ceil(rows.length/40))
    $('#cuePrev').disabled=page===0;$('#cueNext').disabled=(page+1)*40>=rows.length
    box.innerHTML=rows.slice(page*40,page*40+40).map(c=>`<div class="cueLine">
      <button class="cueJump"><small>${trackName(c.track)} · ${stamp(c.start)} → ${stamp(end(c))} ${c.reviewed?'✓':''}</small><span>${esc(c.text)}</span></button>
      <button class="cueListen" title="回放本句（前后各 0.3 秒）" aria-label="回放本句">▶</button>
      <button class="cueEdit"  ${locked(c)?'disabled':''}>校对</button></div>`).join('')||'<p class="hint">没有符合条件的字幕</p>'
    $$('.cueLine').forEach((el,i)=>{
      const c=rows[page*40+i]
      el.querySelector('.cueJump').onclick=()=>{
        seek(c.start);follow()
        if(!locked(c)){trackFocus.set(c.track);clipSelection.single(c);clipSelection.selectVisible(c)}
      }
      el.querySelector('.cueListen').onclick=()=>{
        seek(Math.max(0,c.start-.3))
        toggle(Math.min(duration(),end(c)+.3))
      }
      el.querySelector('.cueEdit').onclick=()=>revise(c)
    })
    activeRow=undefined
    tick()
  }
  function tick(){
    if(tab!==2 || !$('#cueRows'))return
    let lo=0,hi=rows.length
    while(lo<hi){
      const mid=(lo+hi)>>1
      if(rows[mid].start<=now)lo=mid+1
      else hi=mid
    }
    let index=lo-1
    while(index>=0 && end(rows[index])<=now){
      if(index===0 || runningEnds[index-1]<=now){index=-1;break}
      index--
    }
    if(activeRow===index)return
    activeRow=index
    if(index>=0 && following && playing && Math.floor(index/40)!==page){page=Math.floor(index/40);return draw()}
    const lines=$$('.cueLine')
    for(const [i,el] of lines.entries())el.classList.toggle('on',index===i+page*40)
    if(following && playing)lines[index-page*40]?.scrollIntoView({block:'nearest'})
  }
  function mount(){
    if(owner!==project){owner=project;track=null;query='';pending=false;following=true;page=0}
    if(track!=null&&!isText(track))track=null
    $('.import').insertAdjacentHTML('afterend',`<div class="qcTools"><button id="autoCue">自动识别</button><button id="inCue">导入 SRT</button><button id="outCue">导出 SRT</button></div>
      <div class="qcTools"><select id="cueTrack" aria-label="字幕轨道">${choices([['all','全部轨道'],...tracks()],track??'all')}</select><input id="cueQuery" placeholder="搜索字幕" value="${esc(query)}"><button id="cueBatch">批量</button></div>
      <div class="qcTools"><button id="cuePending" aria-pressed="${pending}">待校对</button><button id="cueFollow" aria-pressed="${following}">跟随</button><button id="cuePrev">‹</button><small id="cueCount"></small><button id="cueNext">›</button></div><div id="cueRows"></div>`)
    $('#inCue').onclick=importSrt;$('#outCue').onclick=exportSrt;$('#autoCue').onclick=transcription.open
    $('#cueTrack').onchange=e=>{track=e.target.value==='all'?null:+e.target.value;page=0;draw()}
    $('#cueQuery').oninput=e=>{query=e.target.value;page=0;draw()}
    $('#cueBatch').onclick=batch
    $('#cuePending').onclick=e=>{pending=!pending;e.target.setAttribute('aria-pressed',pending);page=0;draw()}
    const setFollow=v=>{following=v;$('#cueFollow')?.setAttribute('aria-pressed',v)}
    $('#cueFollow').onclick=()=>{setFollow(!following);if(following && activeRow>=0){page=Math.floor(activeRow/40);draw();$('.cueLine.on')?.scrollIntoView({block:'nearest'})}}
    const move=n=>{setFollow(false);page+=n;draw()}
    $('#cuePrev').onclick=()=>move(-1);$('#cueNext').onclick=()=>move(1)
    draw()
  }
  for(const event of ['wheel','touchmove'])lib.addEventListener(event,()=>{if(tab===2){following=false;$('#cueFollow')?.setAttribute('aria-pressed',false)}})
  return {mount,tick,draw,parse,serialize,stamp,write,tracks,downloadText}
})()
