'use strict'
const catalog=(()=>{
  let owner,category,term='',filter='all',page=0,results=[],used=new Set(),offsets=new Map(),gap=''
  const limit=80
  const meta=m=>project.assetMeta?.[m.id]||{}
  function restore(p,raw,mapping){
    p.assetMeta={}
    for(const [id,newId] of mapping){
      const a=raw?.[id]
      if(!a || typeof a!=='object')continue
      const b=p.assetMeta[newId]={favorite:a.favorite===true}
      for(const k of ['tags','alias','folder','take'])if(typeof a[k]==='string')b[k]=a[k].slice(0,160)
      for(const k of ['wall','gap','part'])if(Number.isFinite(a[k])&&a[k]>=0&&a[k]<1e14)b[k]=a[k]
    }
  }
  function clock(ms){
    const t=new Date(ms)
    return pad(t.getHours())+':'+pad(t.getMinutes())+':'+pad(t.getSeconds())
  }
  function search(){
    if(owner!==project || category!==tab){
      owner=project;category=tab;filter='all';term='';page=0
    }
    const words=term.trim().toLowerCase().split(/\s+/)
    const time=words.find(x=>/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(x))
    used=new Set(project.clips.map(c=>c.mid))
    gap='';offsets.clear()
    results=[]
    for(const id of project.assetIds){
      const m=media.get(id)
      if(!m || (m.kind==='audio')!==(tab===1))continue
      const a=meta(m)
      if(filter==='star'&&!a.favorite||filter==='used'&&!used.has(id)||filter==='free'&&used.has(id)||
        filter==='live'&&!a.take||filter==='import'&&a.take||
        filter==='video'&&m.kind!=='video'||filter==='image'&&m.kind!=='image'||
        filter.startsWith('f:')&&a.folder!==filter.slice(2)||filter.startsWith('t:')&&a.take!==filter.slice(2))continue
      if(time){
        if(!a.wall)continue
        const t=new Date(a.wall)
        t.setHours(...time.split(':').map(Number),0)
        let diff=(t-a.wall)/1000
        if(diff < -43200)diff+=86400
        if(diff > 43200)diff-=86400
        if(diff<0 && a.gap>=-diff)gap='现场断流约 '+a.gap+' 秒，恢复于 '+clock(a.wall)
        if(diff<0||diff>=m.len)continue
        offsets.set(id,diff)
      }
      if(term){
        const d=a.wall?new Date(a.wall):null
        const date=d?d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()):''
        const label=[m.name,a.alias,a.tags,a.folder,a.take,date,m.codec,m.width+'x'+m.height,m.height+'p',m.fps+'fps',timecode(m.len)].join(' ').toLowerCase()
        if(!words.every(x=>x===time||label.includes(x)))continue
      }
      results.push(m)
    }
    page=clamp(page,0,Math.max(0,Math.ceil(results.length/limit)-1))
    return results
  }
  function decorate(el,m){
    const a=meta(m)
    const label=el.querySelector('.assetName')
    label.textContent=(a.favorite?'★ ':'')+(a.alias||m.name)
    const info=[used.has(m.id)?'已用':'',a.wall?'约 '+clock(a.wall):'',a.folder,a.tags].filter(Boolean).join(' · ')
    if(info){
      const detail=document.createElement('small')
      detail.className='assetInfo';detail.textContent=info
      label.append(detail)
      el.title+='\n'+info
    }
  }
  function mount(){
    const options=[['all','全部'],['star','★ 收藏'],['used','已使用'],['free','未使用'],['live','录制'],['import','非录制']]
    if(!tab)options.push(['video','视频'],['image','图片'])
    const folders=new Set(),takes=new Map()
    for(const a of Object.values(project.assetMeta||{})){
      if(a.folder)folders.add(a.folder)
      if(a.take&&!takes.has(a.take))takes.set(a.take,a.wall)
    }
    for(const f of folders)options.push(['f:'+f,'目录 · '+f])
    for(const [id,t] of takes)options.push(['t:'+id,'场次 · '+(t?displayTime(t):id)])
    $('.libTitle').insertAdjacentHTML('beforebegin',`<div class="qcTools" id="catalogTools">
      <input type="search" aria-label="搜索素材" placeholder="名称、标签、20:41:52" id="assetSearch" value="${esc(term)}">
      <select aria-label="素材筛选" id="assetFilter">${choices(options,filter)}</select></div>`)
    $('#assetSearch').oninput=e=>{term=e.target.value;page=0;assetSelection.clear();search();paint()}
    $('#assetFilter').onchange=e=>{filter=e.target.value;page=0;assetSelection.clear();search();paint()}
    $('#assetBatch .row').insertAdjacentHTML('beforeend','<button id="assetManage">整理</button>')
    $('#assetManage').onclick=()=>manage(assetSelection.targets())
    $('#lib .grid').insertAdjacentHTML('beforebegin','<div id="catalogPages" class="qcTools"></div>')
    paint()
  }
  function paint(){
    const grid=$('#lib .grid')
    if(!grid)return
    grid.replaceChildren()
    $('#lib .libTitle span').textContent=results.length
    $('#lib .empty')?.remove()
    for(const m of results.slice(page*limit,(page+1)*limit))appendAssetCard(m)
    const pages=$('#catalogPages')
    pages.replaceChildren()
    if(results.length>limit){
      pages.innerHTML='<button>上一页</button><small>'+(page+1)+' / '+Math.ceil(results.length/limit)+'</small><button>下一页</button>'
      pages.firstChild.disabled=page===0
      pages.lastChild.disabled=(page+1)*limit>=results.length
      pages.firstChild.onclick=()=>{page--;paint()}
      pages.lastChild.onclick=()=>{page++;paint()}
    }
    if(offsets.size)pages.insertAdjacentText('beforeend','按本机时区估算 · 点击素材预览')
    if(!results.length){
      const empty=document.createElement('div')
      empty.className='empty'
      empty.textContent=gap||(term||filter!=='all'?'没有匹配素材':'导入素材后可拖动到时间线')
      grid.after(empty)
    }
    assetSelection.update()
  }
  function manage(items){
    if(!items.length)return toast('请先选择素材')
    const one=items.length===1,a=one?meta(items[0]):{}
    modal('整理素材 · '+items.length+' 项',`<div class="formatGrid">
      ${one?'<label class="wide">显示名称<input id="assetAlias" type="text" maxlength="100" value="'+esc(a.alias||'')+'"></label>':''}
      <label class="wide">标签（空格分隔）<input type="text" id="assetTags" maxlength="160" value="${esc(a.tags||'')}"></label>
      <label>工程内目录<input type="text" id="assetFolder" maxlength="100" value="${esc(a.folder||'')}"></label>
      <label>收藏<select id="assetStar">${choices([['keep','保持原状态'],['yes','收藏'],['no','取消收藏']],one&&a.favorite?'yes':'keep')}</select></label>
      <div class="formatNote">只更新工程分类，不移动原件。${one?'':'批量时空白字段保持不变，标签追加到原有标签。'}</div>
      </div>`,'保存分类',()=>{
        const tags=$('#assetTags').value.trim(),folder=$('#assetFolder').value.trim(),star=$('#assetStar').value
        project.assetMeta||={}
        for(const m of items){
          const b=project.assetMeta[m.id]||={}
          if(one)b.alias=$('#assetAlias').value.trim()
          if(one||folder)b.folder=folder
          if(one||tags)b.tags=one?tags:[...new Set(((b.tags||'')+' '+tags).trim().split(/\s+/))].join(' ').slice(0,160)
          if(star!=='keep')b.favorite=star==='yes'
        }
        assetSelection.clear();filter='all';save();renderLibrary()
      })
  }
  function locate(m){
    const list=project.clips.filter(c=>c.mid===m.id).sort((a,b)=>a.start-b.start)
    if(!list.length)return toast('素材尚未使用')
    modal('在时间线定位',`<div class="cueReview">${list.map(c=>'<button>'+trackName(c.track)+' · '+timecode(c.start,true)+' — '+timecode(end(c),true)+'</button>').join('')}</div>`)
    $$('.cueReview button').forEach((b,i)=>b.onclick=()=>{
      const c=list[i]
      dialog.close()
      const t=offsets.get(m.id)
      seek(t!=null&&t>=c.offset&&t<c.offset+c.len*c.speed?c.start+(t-c.offset)/c.speed:c.start)
      clipSelection.selectVisible(c);trackFocus.set(c.track);follow()
    })
  }
  function reveal(c){
    const m=media.get(c.mid)
    tab=m.kind==='audio'?1:0;category=tab;term='';filter='all';assetSelection.clear()
    page=Math.floor(search().indexOf(m)/limit)
    renderLibrary()
    const card=$$('#lib .asset').find(el=>el.dataset.asset===m.id)
    if(card){card.scrollIntoView({block:'nearest'});card.animate([{background:'#38e3cc66'},{background:'transparent'}],1800)}
  }
  function appended(m){
    if(tab!==0)return
    if(term||filter!=='all'||results.length===limit||meta(m).part===0){
      const input=$('#assetSearch'),focus=document.activeElement===input,pos=input?.selectionStart
      renderLibrary()
      if(focus){$('#assetSearch').focus();$('#assetSearch').setSelectionRange(pos,pos)}
    }else{
      results.push(m)
      if(project.clips.some(c=>c.mid===m.id))used.add(m.id)
      $('#lib .empty')?.remove()
      if(results.length<=limit)appendAssetCard(m)
      else if(results.length-1<(page+1)*limit)paint()
      else if($('#catalogPages small')){
        $('#catalogPages small').textContent=(page+1)+' / '+Math.ceil(results.length/limit)
        $('#catalogPages').lastElementChild.disabled=false
      }
      assetSelection.update();$('#lib .libTitle span').textContent=results.length
    }
  }
  return {restore,search,decorate,mount,manage,locate,reveal,appended,offset:m=>offsets.get(m.id),get items(){return results}}
})()
