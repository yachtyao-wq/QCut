'use strict'
// Store family names only. The font list lives in this page until it is closed.
const captionFonts = (() => {
  const standard = 'sans-serif'
  const aliases = new Map([
    ['PingFang SC','苹方'], ['Songti SC','宋体'], ['Kaiti SC','楷体'], ['Heiti SC','黑体'],
    ['Yuanti SC','圆体'], ['STFangsong','华文仿宋'], ['STSong','华文宋体'], ['STKaiti','华文楷体'],
    ['STHeiti','华文黑体'], ['Hiragino Sans GB','冬青黑体'], ['Microsoft YaHei','微软雅黑'],
    ['SimSun','宋体'], ['KaiTi','楷体'], ['SimHei','黑体'], ['FangSong','仿宋'], ['DengXian','等线'],
  ])
  let library = null
  function normalize(value) {
    const name = typeof value === 'string' ? value.trim() : ''
    return name && name.length <= 128 && !/[\x00-\x1f\x7f"\\]/.test(name) ? name : standard
  }
  function stack(value) {
    const family = normalize(value)
    return (family === standard ? '' : `"${family}",`) + '"PingFang SC","Microsoft YaHei",sans-serif'
  }
  function label(family) {
    if (family === standard) return '系统默认'
    return aliases.has(family) ? aliases.get(family)+' · '+family : family
  }
  function catalog(faces) {
    const names = new Map()
    for (const face of faces) {
      const family = normalize(face.family)
      if (family === standard) continue
      const key = family.toLowerCase()
      if (!names.has(key)) names.set(key,{family, search:label(family).toLowerCase()})
      names.get(key).search += (' '+face.fullName+' '+face.postscriptName).toLowerCase()
    }
    const chinese = family => aliases.has(family) || /[\u3400-\u9fff]/.test(family)
    return [...names.values()].sort((a,b)=>chinese(b.family)-chinese(a.family) ||
      a.family.localeCompare(b.family,'zh-CN'))
  }
  function bind(group) {
    const button = $('#captionFont')
    const family = normalize(group[0].font)
    const mixed = group.some(c=>normalize(c.font)!==family)
    button.title = mixed ? '多种字体' : label(family)
    button.querySelector('span').textContent = button.title
    button.onclick = () => choose(group,mixed ? null : family)
  }
  function choose(group,initial) {
    let selectedFont = initial
    const currentClip = current()
    modal('字幕字体 · '+group.length+' 条',`<div id="fontPicker">
      <div class="row"><input type="text" id="fontSearch" maxlength="128" autocomplete="off"
        aria-label="搜索或输入字体名称" placeholder="搜索或输入字体名称，如 楷体">
        <button class="secondary" id="readFonts">读取本机字体</button></div>
      <div class="hint" id="fontStatus" role="status"></div>
      <div id="fontList" aria-label="字体列表"></div>
      <div id="fontSample" dir="auto"></div>
      <div id="fontChoice" aria-live="polite"></div>
    </div>`,'应用字体',()=>{
      if (!selectedFont || project.tracks[2].lock) return false
      if (group.some(c=>c.font!==selectedFont)) edit(()=>{
        for (const clip of group) clip.font = selectedFont
      })
    })
    const input = $('#fontSearch'), read = $('#readFonts'), status = $('#fontStatus')
    const list = $('#fontList'), sample = $('#fontSample'), choice = $('#fontChoice')
    const apply = $('dialog .primary')
    const supported = typeof window.queryLocalFonts === 'function' && window.isSecureContext
    sample.textContent = currentClip.text.trim() || '央视频轻剪 Aa 123'
    sample.style.fontWeight = currentClip.bold ? 600 : 400
    sample.style.fontStyle = currentClip.italic ? 'italic' : 'normal'
    function preview() {
      sample.style.fontFamily = stack(selectedFont)
      const known = selectedFont === standard || library?.some(f=>f.family===selectedFont)
      choice.textContent = !selectedFont ? '多种字体，请选择统一的字体' :
        label(selectedFont)+(known ? '' : '　· 未核实此字体，缺失时使用系统默认')
      apply.disabled = !selectedFont
      for (const row of list.children) row.setAttribute('aria-pressed',String(row.value===selectedFont))
    }
    function renderList() {
      const term = input.value.trim()
      const query = term.toLowerCase()
      const rows = document.createDocumentFragment()
      function add(name,caption = label(name)) {
        const button = document.createElement('button')
        button.value = name
        button.textContent = caption
        button.title = caption
        button.onclick = () => { selectedFont = name; preview() }
        rows.append(button)
      }
      if (!query || label(standard).includes(query)) add(standard)
      if (initial && initial!==standard && !library?.some(f=>f.family===initial) &&
          label(initial).toLowerCase().includes(query)) add(initial,'当前 · '+label(initial))
      for (const entry of library || []) {
        if (entry.search.includes(query)) add(entry.family)
      }
      if (term && normalize(term)===term && (!library || !rows.childElementCount) && initial!==term)
        add(term,'按名称试用 · '+term)
      list.replaceChildren(rows)
      if (!list.childElementCount) list.textContent = '没有匹配的字体'
      preview()
      list.scrollTop = 0
      if (!term) list.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:'nearest'})
    }
    function report() {
      read.textContent = library ? '刷新本机字体' : '读取本机字体'
      status.textContent = library ? '已读取 '+library.length+' 个字体家族，点选可预览效果。' :
        supported ? '允许浏览器访问本机字体后即可浏览，也可直接输入字体全名。' :
        '当前浏览器无法列出字体。可输入已安装的字体全名，或使用桌面版 Chrome。'
    }
    read.disabled = !supported
    read.onclick = async () => {
      read.disabled = true
      status.textContent = '正在读取本机字体…'
      try {
        const faces = await window.queryLocalFonts()
        if (!read.isConnected) return
        library = faces.length ? catalog(faces) : null
        report()
        if (!library?.length) status.textContent = '未读取到字体，请检查浏览器的本机字体权限，或输入字体全名。'
      } catch {
        if (!read.isConnected) return
        library = null
        report()
        status.textContent = '无法读取字体库。请在浏览器中允许访问本机字体，或输入字体全名。'
      } finally {
        read.disabled = false
      }
      renderList()
    }
    input.oninput = renderList
    report()
    renderList()
    input.focus()
  }
  return {bind,normalize,stack}
})()
