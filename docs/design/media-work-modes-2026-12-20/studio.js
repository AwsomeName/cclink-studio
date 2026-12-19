'use strict'
// 本地可交互设计稿。示例数据与 Studio 服务完全隔离。
const $ = (s) => document.querySelector(s),
  app = $('#app'),
  modal = $('#modal'),
  audio = $('#audio')
const MEDIA = '../ai-glasses-suite-2026-11-26/02-video/'
const iconPaths = {
  video: 'M3 5h12v14H3z M15 10l6-4v12l-6-4z',
  post: 'M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h5',
  file: 'M5 3h9l5 5v13H5z M14 3v5h5 M9 13h6 M9 17h4',
  pin: 'M8 3h8l-1 7 4 4H5l4-4z M12 14v7',
  plus: 'M5 12h14 M12 5v14',
  close: 'M6 6l12 12 M6 18L18 6',
  check: 'M4 12l5 5L20 6',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l4 2',
  play: 'M7 4v16l13-8z',
  pause: 'M8 5v14 M16 5v14',
  next: 'M5 5v14l10-7z M19 5v14',
  prev: 'M19 5v14L9 12z M5 5v14',
  sound: 'M3 9h4l5-4v14l-5-4H3z M16 8q4 4 0 8 M19 5q7 7 0 14',
  mute: 'M3 9h4l5-4v14l-5-4H3z M16 9l6 6 M16 15l6-6',
  image: 'M3 4h18v16H3z M3 17l6-6 4 4 3-3 5 5 M16 8h.1',
  agent: 'M10 3Q10 12 2 12Q10 12 10 21Q10 12 18 12Q10 12 10 3 M19 2v6 M16 5h6',
  export: 'M12 15V3 M7 8l5-5 5 5 M4 14v6h16v-6',
  reset: 'M4 10a8 8 0 1 1 2 8 M4 4v6h6',
  folder: 'M3 6h7l2 2h9v11H3z',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M9 9a3 3 0 0 1 6 0q0 2-3 4v1 M12 17v.1',
  text: 'M4 7V5h16v2 M12 5v14 M8 19h8',
  layers: 'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  back: 'M19 12H5 M11 6l-6 6 6 6',
  down: 'M6 9l6 6 6-6',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3',
  list: 'M4 6h1 M4 12h1 M4 18h1 M9 6h11 M9 12h11 M9 18h11',
  alert: 'M12 3L2 21h20z M12 10v4 M12 17v.2',
  dot: 'M18 12a6 6 0 1 1-12 0 6 6 0 0 1 12 0',
}
const I = (name, size = 16) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${['play', 'next', 'prev'].includes(name) ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${iconPaths[name]}"/></svg>`
const E = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const B = (act, title, icon = '', cls = '', disabled = false) =>
  `<button type="button" data-do="${act}" class="${cls}" ${disabled ? 'disabled' : ''}>${icon ? I(icon) : ''}${title}</button>`
const K = (act, icon, label, cls = '') =>
  `<button type="button" data-do="${act}" class="sq ${cls}" aria-label="${label}" title="${label}">${I(icon)}</button>`
const opt = (values, val) =>
  values
    .map(([k, t]) => `<option value="${k}" ${k == val ? 'selected' : ''}>${t}</option>`)
    .join('')
const copy = (x) => JSON.parse(JSON.stringify(x)),
  pad = (i) => ('0' + i).slice(-2)
const time = (t) => pad(Math.floor(t / 60)) + ':' + pad(Math.floor(t % 60))
const photos = ['package', 'main', 'front'],
  shotNames = ['包装与全貌', '侧面与相机', '正面与鼻托']
const photo = (i) => MEDIA + 'reference-' + photos[i] + '.jpg'
const texts = [
  '打开包装，先看整副眼镜。\n细细的框架绕过鼻梁，两端的镜腿形状并不相同。',
  '从侧前方看，黑色外壳连接着镜框。\n相机旁边的透明部件向前伸出。',
  '转到正面，两个鼻托的位置清晰可见。\n这三张历史照片，记录了同一款眼镜的外形。',
]
const short = [
  '细框绕过鼻梁，左右镜腿形状不同。',
  '相机旁的透明部件向前伸出。',
  '从正面可以清楚看到两个鼻托。',
]
const docs = ['眼镜结构观察.md', '设计周报 · 镜框细节.md']
const accounts = [
  ['知乎专栏', '样机实验室', 'lab_031'],
  ['知乎专栏', '研发手记', 'rd_016'],
  ['CSDN', '光学笔记', 'optics_05'],
]
const names = { video: '视频创作', post: '文章发布' },
  key = 'cclink.media.prototype.v3'
function build(kind, id, name, source = 0) {
  const common = { kind, id, name, source, sel: 1, msg: '', ask: '', hint: null }
  const order = source ? [2, 1, 0] : [0, 1, 2]
  if (kind === 'video') {
    const shots = order.map((i) => ({
      i,
      pic: i,
      sec: 10,
      voice: texts[i],
      sub: texts[i],
      sound: true,
      checked: true,
    }))
    return {
      ...common,
      shots,
      ratio: '16:9',
      v: 1,
      versions: [{ shots: copy(shots), exported: false }],
      pos: 10,
      view: '剪辑',
      sound: false,
    }
  }
  return {
    ...common,
    sel: 0,
    acc: 0,
    title: source ? '设计周报｜从鼻托看镜框细节' : '从三张照片，读懂一副智能眼镜',
    tags: '工业设计，智能眼镜',
    paragraphs: order.map((i) => ({ i, body: texts[i].replace('\n', ''), caption: shotNames[i] })),
    view: '平台预览',
    stage: 'edit',
    scope: '',
    at: 0,
    focus: 0,
    scenario: 'normal',
    dispatch: 0,
    recovered: false,
    events: [],
    checks: 0,
    identity: true,
  }
}
function fresh() {
  return {
    jobs: [build('video', 1, '眼镜结构观察'), build('post', 2, '眼镜结构观察 · 知乎')],
    active: 1,
    next: 3,
  }
}
let state = fresh(),
  memory = false
try {
  state = JSON.parse(sessionStorage.getItem(key)) || state
} catch {
  memory = true
}
const job = () => state.jobs.find((x) => x.id === state.active)
function save() {
  try {
    sessionStorage.setItem(key, JSON.stringify(state))
  } catch {
    memory = true
  }
}
let timer,
  playing = false,
  setup = null,
  historyIndex = 0
function toast(t) {
  $('#toast').textContent = t
  $('#toast').classList.add('show')
  clearTimeout(timer)
  timer = setTimeout(() => $('#toast').classList.remove('show'), 3000)
}
function dialog(title, body, footer = '', wide = false) {
  modal.className = wide ? 'wide' : ''
  modal.innerHTML = `<header><h2>${title}</h2>${K('close', 'close', '关闭')}</header><div class="dlg">${body}</div>${footer ? `<footer>${footer}</footer>` : ''}`
  if (!modal.open) modal.showModal()
}
const total = (shots) => shots.reduce((a, s) => a + s.sec, 0),
  startAt = (j, i) => total(j.shots.slice(0, i))
const dirty = (j) => JSON.stringify(j.shots) !== JSON.stringify(j.versions.at(-1).shots)
const problem = (s) =>
  s.sound && s.voice !== texts[s.i]
    ? '口播已改，原声不匹配'
    : s.sound && s.sec < 10
      ? '旁白超出 ' + (10 - s.sec) + ' 秒'
      : !s.sub.trim()
        ? '缺少字幕'
        : !s.checked
          ? '改动待复核'
          : ''
const issue = (j) => j.shots.findIndex((s) => !!problem(s))
const stages = {
  edit: '待核对',
  run: '执行中',
  pause: '上传中断',
  failure: '字段失败',
  login: '待登录',
  saved: '草稿已核验',
  unknown: '回执未知',
  review: '审核中',
  public: '已公开核验',
  cancel: '已取消',
}
const status = (j) =>
  j.ai
    ? Director.status(j)
    : j.kind === 'post'
      ? stages[j.stage]
      : issue(j) >= 0
        ? '待复核'
        : dirty(j)
          ? '草案'
          : j.versions.at(-1).exported
            ? '已导出模拟版'
            : 'V' + j.v
const bad = (j) =>
  j.ai
    ? false
    : j.kind === 'video'
      ? issue(j) >= 0
      : ['unknown', 'pause', 'login', 'review', 'failure'].includes(j.stage)
const active = (a, b) => (a === b ? 'selected' : '')
function switchTo(id) {
  stop()
  state.active = id
  const j = job()
  if (location.hash !== '#' + j.kind)
    try {
      history.replaceState(null, '', '#' + j.kind)
    } catch {}
  state[j.kind] = id
  render()
}
function mode(kind) {
  switchTo(state[kind] || state.jobs.find((j) => j.kind === kind).id)
}
function sidebar(j) {
  const video = j.kind === 'video',
    arr = video ? j.shots : j.paragraphs
  return `<aside class="side">
 <div class="eyebrow">工作模式</div>
 ${Object.keys(names)
   .map((k) =>
     B(
       'mode:' + k,
       names[k] + `<span class="count">${state.jobs.filter((x) => x.kind === k).length}</span>`,
       k,
       'nav ' + active(k, j.kind),
     ),
   )
   .join('')}
 <div class="divide"></div><div class="line section"><b>${names[j.kind]}</b>${K('new', 'plus', '新建' + names[j.kind])}</div>
 <div class="works">${state.jobs
   .filter((x) => x.kind === j.kind)
   .map((x) =>
     B(
       'work:' + x.id,
       `<span class="crop">${E(x.name)}</span><small class="${bad(x) ? 'warn' : ''}">${status(x)}</small>`,
       'pin',
       'work ' + active(x.id, j.id),
     ),
   )
   .join('')}</div>
 ${B('new', '新建工作', 'plus', 'new')}
 <div class="divide"></div>
 <div class="line section"><b>${video ? '作品资源' : '本次稿件'}</b><small>${video ? 'V' + j.v : '原稿 V3'}</small></div>
 ${B('source', `<span class="crop">${docs[j.source]}</span>`, 'file', 'nav resource')}
 <div class="eyebrow">${video ? '镜头' : '段落与配图'} · 03</div>
 ${arr.map((s, n) => B('select:' + n, `<img src="${photo(video ? s.pic : s.i)}" alt=""><span><b>${pad(n + 1)}　${shotNames[s.i]}</b><small class="${video && problem(s) ? 'warn' : ''}">${video ? problem(s) || time(startAt(j, n)) + ' · ' + s.sec + ' 秒' : '图 ' + (n + 1) + ' · ' + photos[s.i] + '.jpg'}</small></span>`, '', 'asset ' + active(n, j.sel))).join('')}
 <div class="divide"></div>
 ${video ? B('history', '版本与导出记录', 'clock', 'nav') : B('log', '执行记录 · ' + j.events.length, 'clock', 'nav')}
 <div class="push"></div>
 ${B('help', '体验指引与素材来源', 'help', 'nav subtle')}
 </aside>`
}
function render() {
  if (Director.enabled()) return Director.draw()
  const j = job(),
    v = j.kind === 'video'
  const same = app.dataset.job == j.id,
    rt = same ? $('.right')?.scrollTop : 0,
    lt = $('.side')?.scrollTop || 0
  const mainScroll = same && app.dataset.view === j.view ? $('.scroll')?.scrollTop : 0
  app.dataset.job = j.id
  app.dataset.view = j.view
  save()
  app.innerHTML = `<header class="top"><span class="brand"><svg width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#2566dd"/><path d="M13 6H9a6 6 0 0 0 0 12h4M20 6h-4a6 6 0 0 0 0 12h4" stroke="white" stroke-width="2.3" fill="none"/></svg>CCLink Studio</span><span class="project">${I('folder')} 眼镜研发</span><div class="push"></div><span class="demo">交互原型 · 离线模拟</span>${B('reset', '重新演示', 'reset', 'subtle')}</header>
 <div class="desk">${sidebar(j)}
 <div class="tabs">${state.jobs.map((x) => B('work:' + x.id, `<span class="crop">${E(x.name)}</span>${I('pin', 12)}`, x.kind, 'tab ' + active(j.id, x.id))).join('')}${K('new', 'plus', '在当前模式新建')}</div>
 <main>${v ? videoMain(j) : postMain(j)}</main>
 <aside class="right">${v ? videoPanel(j) : postPanel(j)}</aside></div>
 <footer class="bar"><span>${I(j.kind, 14)} ${names[j.kind]}　/　W${pad(j.id)}　${E(j.name)}</span><div class="push"></div><span>${I('lock', 13)} ${v ? '本地样片 · 不调用生成服务' : '模拟平台 · 不会真实发布'}</span><span>${memory ? '仅保留在当前页' : '当前标签已记忆'}</span></footer>`
  $('.tab.selected').scrollIntoView({ block: 'nearest', inline: 'nearest' })
  $('.right').scrollTop = rt || 0
  $('.side').scrollTop = lt
  if ($('.scroll')) $('.scroll').scrollTop = mainScroll || 0
  if (!same && j.kind === 'post' && j.view === '执行计划')
    $('.planrow.selected')?.scrollIntoView({ block: 'nearest' })
  if (!same && j.kind === 'post' && j.view === '平台预览' && j.sel > 0)
    $('.paragraph.selected')?.scrollIntoView({ block: 'nearest' })
  if (v) paint()
}
function sourceBody(j) {
  return `<div class="line"><b>${docs[j.source]}</b><span class="tag">只读 · V3</span></div>${(j.source ? [2, 1, 0] : [0, 1, 2]).map((i) => `<div class="source"><img src="${photo(i)}" alt="${shotNames[i]}"><p>${texts[i]}</p></div>`).join('')}<small>Tim.Reckmann · CC BY-SA 3.0 · Google Glass 历史照片</small>`
}
function setupDialog() {
  const v = setup.kind === 'video',
    a = accounts[setup.acc]
  dialog(
    '新建' + names[setup.kind],
    `<div class="setup"><div class="stack">
 <label>从项目选择原稿<select data-setup="source">${opt(
   docs.map((d, i) => [i, d]),
   setup.source,
 )}</select></label>
 <label>工作名称<input maxlength="32" data-setup="name" value="${E(setup.name)}"></label>
 ${
   v
     ? `<label>画幅<select data-setup="ratio">${opt(
         [
           ['16:9', '16:9　横版'],
           ['9:16', '9:16　竖版'],
         ],
         setup.ratio,
       )}</select></label><p>将三张图片和示例配音排成 30 秒初稿。开始后可逐镜调整。</p>`
     : `<label>平台与目标账号<select data-setup="acc">${opt(
         accounts.map((x, i) => [i, x[0] + ' · ' + x[1]]),
         setup.acc,
       )}</select></label>
 <div class="box"><small>当前登录身份</small><b>@${setup.identity ? a[2] : 'other_092'}</b>
 <span class="${setup.identity ? 'ok' : 'warn'}">${setup.identity ? '与目标账号一致' : '账号不一致，不能开始'}</span>
 ${B('identity', setup.identity ? '模拟登录成其他人' : '切回目标账号', '', 'link')}</div>`
 }
 </div><div class="stack">${sourceBody(setup)}</div></div>
 <p class="note">${v ? '仅操作作品副本，原稿和音视频素材保持只读。' : '开始只创建本地工作。核对全文和配图后，单独选择草稿或公开授权。'}</p>`,
    B('close', '取消') + B('create', '开始工作', 'check', 'primary', !v && !setup.identity),
    true,
  )
}
function newJob() {
  const j = job()
  setup = {
    kind: j.kind,
    source: j.source,
    name: j.kind === 'video' ? '眼镜观察 · 新剪辑' : '眼镜观察 · 新投稿',
    acc: 0,
    ratio: '16:9',
    identity: true,
  }
  setupDialog()
}
function agent(j) {
  const v = j.kind === 'video',
    s = v ? j.shots[j.sel] : j.paragraphs[j.sel]
  return `<section class="agent stack"><div class="line"><b>${I('agent')} 工作助手</b><small>本地演示</small></div>
 <p>${v ? '只调整第 ' + (j.sel + 1) + ' 镜。试试「缩到 6 秒」或「精简字幕」。' : '只提议修改当前渠道稿。试试「精简标题」或「精简本段」。'}</p>
 <div class="row">${B('suggest:short', v ? '精简字幕' : '精简本段', '', 'chip')}${B('suggest:other', v ? '缩到 6 秒' : '精简标题', '', 'chip')}</div>
 ${
   j.hint
     ? `<div class="proposal"><small>${E(j.hint.label)} · 待采纳</small><del>${E(j.hint.old)}</del><b>${E(j.hint.value)}</b>
 ${v && j.hint.field === 'sec' && s.sound && j.hint.value < 10 ? '<small class="warn">保留原声将超时，需要处理声音。</small>' : ''}
 <div class="row">${B('adopt', '采纳', 'check', 'primary')}${B('discard', '放弃提议')}</div></div>`
     : ''
 }
 <div class="compose"><input data-field="ask" value="${E(j.ask)}" aria-label="给工作助手的要求" placeholder="${v ? '只改当前镜头…' : '只改渠道稿…'}" maxlength="80">${K('send', 'arrow', '发送要求', 'primary')}</div></section>`
}
function suggest(j, cmd) {
  const v = j.kind === 'video',
    s = v ? j.shots[j.sel] : j.paragraphs[j.sel]
  const field = v ? (cmd === 'short' ? 'sub' : 'sec') : cmd === 'short' ? 'body' : 'title'
  let value = cmd === 'short' ? short[s.i] : v ? 6 : '三张照片看懂智能眼镜结构'
  if (cmd === 'custom') {
    const msg = j.ask.trim(),
      m = msg.match(/(\d+)\s*秒/)
    if (v && m && +m[1] >= 2 && +m[1] <= 20) value = +m[1]
    else if (/精简|缩短|短一点/.test(msg))
      return suggest(j, !v && msg.includes('标题') ? 'other' : 'short')
    else
      return toast(
        v ? '演示支持「精简字幕」和「改成 2 到 20 秒」' : '演示支持「精简标题」和「精简本段」',
      )
  }
  const old = field === 'title' ? j.title : s[field]
  if (old === value) return toast('当前已经是这一版')
  j.hint = {
    field,
    old,
    value,
    label: { title: '平台标题', body: '本段正文', sub: '本镜字幕', sec: '时长（秒）' }[field],
  }
  j.ask = ''
  redrawRight()
}
function redrawRight() {
  const j = job(),
    r = $('.right'),
    top = r.scrollTop
  save()
  r.innerHTML = j.kind === 'video' ? videoPanel(j) : postPanel(j)
  r.scrollTop = top
  if (j.hint) r.querySelector('.proposal')?.scrollIntoView({ block: 'nearest' })
}

function videoMain(j) {
  const s = j.shots[j.sel],
    d = total(j.shots)
  const track = (label, icon, type, make) =>
    `<div class="track ${type}"><small>${I(icon, 14)} ${label}</small><div>${j.shots.map((x, i) => `<button style="flex:${x.sec} 1 0" data-do="select:${i}" class="clip ${active(i, j.sel)}" title="第 ${i + 1} 镜 · ${label}">${make(x, i)}</button>`).join('')}</div></div>`
  return `<div class="tools">${['剪辑', '分镜表'].map((x) => B('view:' + x, x, x === '剪辑' ? 'video' : 'list', active(x, j.view))).join('')}<div class="push"></div>${B('history', 'V' + j.v, 'clock', 'subtle')}${dirty(j) ? B('acceptCut', '采纳 V' + (j.v + 1), 'check', 'outline', issue(j) >= 0) : ''}${B('export', '预览与导出', 'export', 'primary')}</div>
 ${
   j.view === '剪辑'
     ? `<div class="viewer"><div class="frame ${j.ratio === '9:16' ? 'vertical' : ''}"><img id="still" src="${photo(s.pic)}" alt="所选镜头"><span id="caption"></span></div><span class="ratio">${j.ratio}</span></div>`
     : `<div class="board scroll"><div class="line"><b>分镜与口播</b><small>选中一行，右侧编辑</small></div>${j.shots.map((x, i) => B('select:' + i, `<img src="${photo(x.pic)}" alt=""><span><b>${pad(i + 1)}　${shotNames[x.i]} · ${x.sec} 秒</b><p>${E(x.voice)}</p><small class="${problem(x) ? 'warn' : 'ok'}">${problem(x) || '已复核'}</small></span>`, '', 'boardrow ' + active(i, j.sel))).join('')}</div>`
 }
 <div class="transport"><span class="mono"><b id="elapsed"></b> / ${time(d)}</span><div class="row">${K('prev', 'prev', '上一镜')}${K('play', playing ? 'pause' : 'play', playing ? '暂停' : '播放', 'circle')}${K('next', 'next', '下一镜')}</div><div class="row end">${K('volume', j.sound ? 'sound' : 'mute', j.sound ? '关闭样片声音' : '开启样片声音')}${K('compare', 'layers', '对比已采纳版')}</div></div>
 <div class="timeline"><div class="line"><b>时间线 <small>· 3 镜</small></b><small>${issue(j) >= 0 ? B('locate', '定位待复核镜头', 'alert', 'warn') : '画面、旁白与字幕'} </small></div>
 <div class="tracks"><div class="ruler">${[0, 1, 2, 3, 4, 5].map((n) => `<span>${time((n * d) / 5)}</span>`).join('')}<input type="range" id="seek" min="0" max="${d}" step="0.01" value="${j.pos}" aria-label="拖动播放位置"></div>
 ${track('画面', 'video', 'film', (x, i) => `<span style="background-image:url(${photo(x.pic)})"><b>${pad(i + 1)} · ${x.sec}s</b></span>`)}
 ${track('旁白', 'sound', 'wave', (x) => (x.sound ? `<span class="${x.sec < 10 || x.voice !== texts[x.i] ? 'conflict' : ''}">${Array.from({ length: 64 }, (_, i) => `<i style="height:${15 + 70 * Math.abs(Math.sin(i * 7.4 + x.i) * Math.cos(i / 6))}%"></i>`).join('')}</span>` : '无旁白'))}
 ${track('字幕', 'text', 'subs', (x) => `<span>${E(x.sub)}</span>`)}
 <div id="playhead"></div></div></div>`
}
function videoPanel(j) {
  const s = j.shots[j.sel],
    p = problem(s)
  return `<div class="panelhead"><b>${I('video')} 镜头 ${pad(j.sel + 1)}</b><small>${time(startAt(j, j.sel))} – ${time(startAt(j, j.sel + 1))}</small></div>
 <section class="stack">
 <div class="line"><b>${shotNames[s.i]}</b><span class="${p ? 'warn' : 'ok'}">${p || '已复核'}</span></div>
 <div class="fields"><label>画面素材<select data-field="pic">${opt(
   shotNames.map((x, i) => [i, x]),
   s.pic,
 )}</select></label><label>秒数<input type="number" data-field="sec" min="2" max="20" value="${s.sec}"></label></div>
 <label>口播稿<textarea rows="3" maxlength="120" data-field="voice">${E(s.voice)}</textarea></label>
 <div class="line"><label class="row"><input type="checkbox" data-field="sound" ${s.sound ? 'checked' : ''}>沿用原旁白 · 10 秒</label>${B('listen', '试听本镜', 'sound', 'link', !s.sound || s.voice !== texts[s.i])}</div>
 <label>字幕<textarea rows="3" maxlength="120" data-field="sub">${E(s.sub)}</textarea></label>
 <div class="line">${B('sync', '用口播更新字幕', '', 'link', s.sub === s.voice)}${B('revert', '还原本镜', 'reset', 'subtle', JSON.stringify(s) === JSON.stringify(j.versions.at(-1).shots.find((x) => x.i === s.i)))}</div>
 <div class="row order">${B('move:-1', '前移一镜', 'prev', 'outline', j.sel === 0)}${B('move:1', '后移一镜', 'next', 'outline', j.sel === 2)}</div>
 ${p ? `<div class="warning">${s.sound && s.voice !== texts[s.i] ? '旧录音已静音。恢复原稿，或去掉旁白并核对字幕。' : s.sound && s.sec < 10 ? '保留声音需 10 秒。也可关闭原旁白，按字幕片交付。' : !s.sub.trim() ? '补上本镜字幕后继续。' : '请核对画面、声音和字幕的内容与时长。'}<div class="row">${s.sound && s.voice !== texts[s.i] ? B('voiceReset', '恢复原稿') : s.sound && s.sec < 10 ? B('fit', '延长到 10 秒') : B('checked', '已核对本镜', 'check', 'primary', !s.sub.trim())}</div></div>` : ''}
 </section>${agent(j)}`
}
let last = 0,
  raf = 0,
  until = null
function paint() {
  const j = job(),
    s = j.shots[j.sel],
    d = total(j.shots),
    local = j.pos - startAt(j, j.sel)
  if ($('#still')) {
    if ($('#still').dataset.pic != s.pic) {
      $('#still').dataset.pic = s.pic
      $('#still').src = photo(s.pic)
    }
    const lines = s.sub.split('\n')
    $('#caption').textContent =
      lines[Math.min(lines.length - 1, Math.floor((local / s.sec) * lines.length))]
  }
  $('#elapsed').textContent = time(j.pos)
  $('#seek').value = j.pos
  $('#playhead').style.left = `calc(var(--indent) + (100% - var(--indent)) * ${j.pos / d})`
}
function syncAudio() {
  audio.pause()
  const j = job(),
    s = j.shots[j.sel],
    offset = j.pos - startAt(j, j.sel)
  if (!playing || !j.sound || !s.sound || s.voice !== texts[s.i] || offset >= 10) return
  audio.currentTime = s.i * 10 + offset
  audio.play().catch((e) => {
    if (e.name !== 'AbortError' && playing) toast('浏览器未能播放样片声音，可继续静音预览')
  })
}
function stop() {
  playing = false
  until = null
  cancelAnimationFrame(raf)
  audio.pause()
  save()
}
function seek(t) {
  const j = job(),
    d = total(j.shots)
  j.pos = Math.max(0, Math.min(t, d))
  const i = j.shots.findIndex((_, i) => j.pos < startAt(j, i + 1)),
    index = i < 0 ? j.shots.length - 1 : i
  if (j.sel !== index) {
    j.sel = index
    j.hint = null
    j.ask = ''
    render()
    syncAudio()
  } else paint()
  if (j.pos - startAt(j, index) >= 10) audio.pause()
}
function tick(now) {
  const j = job(),
    end = until ?? total(j.shots),
    t = j.pos + (now - last) / 1000
  last = now
  if (t >= end) {
    const limit = until
    stop()
    seek(limit ? end - 0.01 : end)
    render()
    return
  }
  seek(t)
  raf = requestAnimationFrame(tick)
}
function play(only = false) {
  const j = job()
  if (playing && !only) {
    stop()
    render()
    return
  }
  stop()
  if (only) {
    j.pos = startAt(j, j.sel)
    j.sound = true
    until = startAt(j, j.sel + 1)
  } else if (j.pos >= total(j.shots)) seek(0)
  playing = true
  last = performance.now()
  render()
  syncAudio()
  raf = requestAnimationFrame(tick)
}
function videoChange(j, field, value) {
  const s = j.shots[j.sel]
  stop()
  s[field] = value
  s.checked = false
  j.hint = null
  j.pos = startAt(j, j.sel)
  render()
}
function diff(j, x, i, old = j.versions.at(-1).shots) {
  const labels = { i: '顺序', sec: '时长', pic: '画面', voice: '口播', sub: '字幕', sound: '旁白' }
  return (
    Object.keys(labels)
      .filter((k) => old[i][k] !== x[k])
      .map((k) => labels[k])
      .join('、') || '未变'
  )
}
function compare(j) {
  const i = j.sel
  dialog(
    '第 ' + (i + 1) + ' 镜 · 改前改后',
    `<div class="setup">${[j.versions.at(-1).shots.find((x) => x.i === j.shots[i].i), j.shots[i]].map((x, n) => `<div class="stack"><b>${n ? '当前剪辑' : '已采纳 V' + j.v}</b><img class="compare" src="${photo(x.pic)}" alt=""><small>${x.sec} 秒 · ${x.sound ? '原旁白' : '无旁白'}</small><p>${E(x.voice)}</p><b>字幕</b><p>${E(x.sub)}</p></div>`).join('')}</div>`,
    B('close', '返回剪辑') + B('revert', '还原本镜', 'reset'),
    true,
  )
}
function exportDialog(j) {
  const idx = issue(j),
    v = j.v + Number(dirty(j))
  dialog(
    '预览与导出',
    `<div class="line"><b>${E(j.name)} · V${v}</b><small>${j.ratio} · ${total(j.shots)} 秒</small></div>
 ${j.shots.map((s, i) => B('jump:' + i, `<img src="${photo(s.pic)}" alt=""><span>镜头 ${i + 1}　${diff(j, s, i)}</span><small class="${problem(s) ? 'warn' : 'ok'}">${problem(s) || '已复核'}</small>`, '', 'checkrow')).join('')}
 <p class="note">${idx >= 0 ? '点击待复核镜头，处理后再导出。' : '已采纳的版本独立保留。原型记录模拟 MP4，可下载真实字幕文件。'}</p>`,
    B('preview', '从头播放', 'play') +
      (idx < 0
        ? B('commit', '采纳 V' + v + ' 并模拟导出', 'export', 'primary')
        : B('locate', '处理第 ' + (idx + 1) + ' 镜', 'arrow', 'primary')),
  )
}
function versions(j, n = j.v - 1) {
  historyIndex = n
  const v = j.versions[n]
  dialog(
    '版本与导出记录',
    `<div class="row">${j.versions.map((_, i) => B('version:' + i, 'V' + (i + 1), '', active(i, n))).join('')}</div>
 <p>${E(j.name)} · V${n + 1}　${total(v.shots)} 秒　${v.exported ? 'MP4 已模拟导出' : '已采纳'}</p>
 <div class="row">${v.shots.map((s) => `<img class="miniature" src="${photo(s.pic)}" alt="">`).join('')}</div>
 ${v.shots.map((s, i) => `<p><small>${time(startAt(v, i))} · ${s.sound ? '原旁白' : '无旁白'}</small>　${E(s.sub)}</p>`).join('')}
 <p class="note">查看版本不会影响当前剪辑。沿用时会用所选版本替换当前草案。</p>`,
    B('srt', '下载 SRT', 'export') + B('restore', '沿用本版剪辑', 'layers', 'primary'),
  )
}
function download(j) {
  const v = j.versions[historyIndex],
    stamp = (t) => '00:' + time(t) + ',000'
  let number = 0
  const content = v.shots
    .flatMap((s, i) => {
      const lines = s.sub.split('\n')
      const cue = (k) => {
        const ms = Math.round((s.sec * 1000 * k) / lines.length)
        return stamp(startAt(v, i) + ms / 1000).slice(0, -3) + String(ms % 1000).padStart(3, '0')
      }
      return lines.flatMap((line, k) =>
        line.trim() ? [`${++number}\n${cue(k)} --> ${cue(k + 1)}\n${line}\n`] : [],
      )
    })
    .join('\n')
  const a = document.createElement('a')
  a.download = j.name + '-V' + (historyIndex + 1) + '.srt'
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}

const scenarios = [
  ['normal', '正常公开'],
  ['interrupt', '图 2 上传中断'],
  ['login', '登录失效'],
  ['failure', '话题字段写入失败'],
  ['review', '平台审核中'],
  ['unknown', '提交后回执丢失'],
]
const draftId = (j) => 'D-' + (8040 + j.id)
function plan(j) {
  const [site, acc, uid] = accounts[j.acc]
  return [
    [
      '准备',
      'Studio',
      '固定本次渠道稿',
      '用户已选择授权范围',
      '原稿 V3、渠道标题、三段正文与 3 图可读取',
      '锁定 W' + pad(j.id) + ' · ' + site + ' · 3 图',
    ],
    [
      '账号',
      'Studio',
      '核对当前登录账号',
      '已打开目标账号的独立页面',
      '页面账号与授权目标一致',
      acc + ' · @' + uid,
    ],
    [
      '原稿',
      'Studio',
      '核对原稿和目标草稿',
      '账号一致',
      '稿件版本、草稿归属和写入目标匹配',
      '原稿 V3 · 独立新草稿 ' + draftId(j),
    ],
    [
      '正文',
      'Agent',
      '写入标题与正文',
      '原稿与目标已核对',
      '回读标题和三段文字，逐段一致',
      '标题一致 · 正文 3/3 段一致',
    ],
    ...j.paragraphs.map((p, i) => [
      '图片',
      'Agent',
      '上传图 ' + (i + 1) + ' · ' + shotNames[p.i],
      '第 ' + (i + 1) + ' 段已写入，前序操作已核对',
      '平台回读图片已加载、段后位置及图注一致',
      '第 ' + (i + 1) + ' 段后 · ' + photos[p.i] + '.jpg · 图注一致',
    ]),
    [
      '平台字段',
      'Agent',
      '填写话题与可见范围',
      '三张图已核验',
      '逐项读回话题和可见范围',
      j.tags + ' · 公开可见（提交后）',
    ],
    [
      '保存',
      'Agent',
      '保存平台草稿',
      '平台字段已核对',
      '平台返回草稿编号和保存标记',
      draftId(j) + ' · 已保存',
    ],
    [
      '草稿核验',
      'Studio',
      '重开同一份草稿',
      '已有保存回执',
      '账号、草稿编号、标题、正文、图片与字段都一致',
      '@' + uid + ' · ' + draftId(j) + ' · 全文及 3 图一致',
    ],
    [
      '发布前',
      'Studio',
      '核对一次公开授权',
      '草稿核验通过且用户明确授权',
      '账号、稿件、权限范围一致，尚未派发',
      '本稿可提交 1 次 · 无历史派发',
    ],
    [
      '提交',
      'Agent',
      '提交本篇文章一次',
      '授权有效且公开提交次数为 0',
      '原任务写入唯一派发记录',
      '派发 #1 · ' + draftId(j),
    ],
    [
      '结果',
      'Studio',
      '只读核验公开页面',
      '存在派发记录，禁止再次提交',
      '公开页作者、正文、图片和可见范围均一致',
      '示例作品 P-' + (2000 + j.id) + ' · @' + uid + ' · 公开全文及三图一致',
    ],
  ]
}
const frozen = (j) => j.stage !== 'edit'
const cap = (j) => (j.scope === 'draft' ? 10 : 13)
function labelAt(j, i) {
  if (j.stage === 'cancel') return '已取消'
  if (i < j.at) return i === 11 ? '已派发' : '已核验'
  if (i >= cap(j)) return '本次不执行'
  if (i === j.at && frozen(j))
    return (
      {
        failure: '执行失败',
        login: '待登录',
        pause: '待核对',
        review: '审核中',
        unknown: '回执未知',
        run: '当前步骤',
      }[j.stage] || '未开始'
    )
  return '未开始'
}
function reason(j) {
  return {
    edit: '请先核对标题、三段正文、图片位置与话题。',
    run: '等待下一条模拟执行事件。',
    failure: '平台话题控件加载失败。未写入话题，可重新读取控件后继续。',
    pause: '图 2 上传时中断，尚未收到回执。先读回原草稿，禁止直接重传。',
    login: '账号登录已失效。切回绑定账号后重新核对身份。',
    saved: '已重开 ' + draftId(j) + '，全文与三图一致。没有公开提交。',
    unknown: '已派发 1 次，未取得匹配的公开回执。只允许只读核验。',
    review: '管理页显示同一篇稿正在审核。公开结果尚未确认。',
    public: '已核对公开页面的作者、正文、三张图与可见范围。',
    cancel: '已取消本地任务。未接触平台，原稿保留。',
  }[j.stage]
}
function postMain(j) {
  const [site, acc, uid] = accounts[j.acc],
    p = j.paragraphs[j.sel],
    locked = frozen(j),
    view = j.view
  return `<div class="tools">${['平台预览', '图文核对', '执行计划'].map((x, i) => B('view:' + x, x, ['post', 'image', 'list'][i], active(view, x))).join('')}<div class="push"></div><span class="tag">${site} · 模拟</span></div>
 ${
   view === '执行计划'
     ? planUI(j)
     : view === '图文核对'
       ? `<div class="scroll checks"><h2>图文位置与来源</h2>${j.paragraphs.map((x, i) => B('select:' + i, `<img src="${photo(x.i)}" alt=""><span><b>图 ${i + 1} · 第 ${i + 1} 段后</b><p>${E(x.body)}</p><small>${photos[x.i]}.jpg　·　${E(x.caption)}</small></span>`, '', 'boardrow ' + active(i, j.sel))).join('')}<small>Tim.Reckmann · CC BY-SA 3.0 · 历史照片</small></div>`
       : `<div class="web scroll"><div class="address">${I('lock', 13)} ${site}　/　${j.stage === 'public' ? '模拟公开页' : j.at >= 9 ? '草稿 ' + draftId(j) : '渠道稿预览'}<span class="push"></span>@${uid}</div>
 <article><h1>${E(j.title)}</h1><div class="byline"><span>${acc[0]}</span> ${acc}　·　${site}　·　${j.paragraphs.reduce((n, s) => n + s.body.length, 0)} 字</div>
 ${j.paragraphs.map((x, i) => `<button data-do="select:${i}" class="paragraph ${active(i, j.sel)}"><p>${E(x.body)}</p><img src="${photo(x.i)}" alt="${E(x.caption)}"><small>图 ${i + 1}　${E(x.caption)}</small></button>`).join('')}
 <small>摄影 Tim.Reckmann · CC BY-SA 3.0</small><p class="blue">${E(j.tags)}</p></article></div>`
 }
 <div class="postfoot"><div class="line"><b class="${bad(j) ? 'warn' : j.stage === 'public' || j.stage === 'saved' ? 'ok' : ''}">${stages[j.stage]}</b><small>${locked ? j.at + ' / ' + cap(j) + ' 步　·　' : ''}公开提交 ${j.dispatch} 次</small></div><p>${reason(j)}</p>
 <div class="row">${postButtons(j)}</div></div>`
}
function postButtons(j) {
  const a = (k, t) => B(k, t, 'arrow', 'primary')
  switch (j.stage) {
    case 'edit':
      return B('cancel', '取消工作', '', 'subtle') + a('authorize', '核对并授权')
    case 'run':
      return B('step', '下一事件', '', 'outline') + a('batch', '模拟到下个停点')
    case 'failure':
      return a('retryField', '重读话题控件并重试')
    case 'pause':
      return a('recover', '只读找回图 2')
    case 'login':
      return a('login', '模拟登录原账号并核对')
    case 'saved':
      return B('reviewDraft', '查看已存草稿', 'post') + a('authorize', '另行授权公开一次')
    case 'unknown':
    case 'review':
      return B('recheck', '模拟仍无公开结果', '', 'outline') + a('match', '模拟查到公开页面')
    case 'public':
      return B('reviewDraft', '查看模拟公开页', 'post', 'outline') + B('log', '核验证据', 'list')
    default:
      return a('new', '新建工作')
  }
}
function planUI(j) {
  const items = plan(j),
    n = j.focus,
    step = items[n]
  return `<div class="scroll plan"><div class="line"><b>执行计划 · 模拟事件</b>${B('follow', '定位当前步骤', 'arrow', 'link')}</div>
 <div class="planrows">${items.map(([g, o, t], i) => B('focus:' + i, `<span class="stepnum ${i < j.at ? 'done' : ''}">${i < j.at ? I('check', 14) : pad(i + 1)}</span><small>${o}</small><span class="crop">${E(t)}</span><small class="${i < j.at ? 'ok' : i === j.at && bad(j) ? 'warn' : ''}">${labelAt(j, i)}</small>`, '', 'planrow ' + active(i, n))).join('')}</div></div>
 <div class="proof"><div class="line"><b>${step[0]} · ${E(step[2])}</b><span class="tag">${j.stage === 'login' && n === j.at ? '用户接管' : step[1]} · ${labelAt(j, n)}</span></div><dl>
 <dt>进入条件</dt><dd>${step[3]}</dd><dt>完成条件</dt><dd>${step[4]}</dd><dt>核验证据</dt><dd>${n < j.at ? E(step[5]) : '尚无完成证据'}</dd><dt>允许操作</dt><dd>${j.stage === 'cancel' ? '仅查看' : n < j.at ? '查看原记录' : n >= cap(j) ? '本次仅授权保存草稿' : n === j.at ? (j.stage === 'run' ? '接收模拟事件，核对结果' : reason(j)) : '等待前序步骤完成'}</dd></dl></div>`
}
function postPanel(j) {
  const [site, acc, uid] = accounts[j.acc],
    p = j.paragraphs[j.sel],
    locked = frozen(j)
  return `<div class="panelhead"><b>${I('post')} ${locked ? '发布现场' : '渠道稿设置'}</b><small>${locked ? '已锁定' : '本地草案'}</small></div>
 <section class="stack">
 <div class="line"><b>${site} · ${acc}</b><span class="${j.stage === 'login' ? 'warn' : 'ok'}">${j.stage === 'login' ? '登录失效' : '@' + uid}</span></div>
 ${
   locked
     ? `<div class="box"><small>本次授权</small><b>${j.scope === 'public' ? '本稿公开提交一次' : j.scope === 'draft' ? '仅保存平台草稿' : '没有授权'}</b><p>${E(j.title)}</p><small>V3 · 3 张图 · ${E(j.tags)}</small></div>
 <div class="line"><span>公开提交</span><b>${j.dispatch} / ${Number(j.scope === 'public')} 次</b></div>
 ${j.at >= 9 ? `<div class="line"><span>平台草稿</span><b>${draftId(j)}</b></div>` : ''}
 ${j.checks ? `<div class="line"><span>追加只读核验</span><b>${j.checks} 次</b></div>` : ''}
 <div class="note"><b>${I('agent')} 工作助手</b><p>${j.stage === 'run' ? '当前由' + plan(j)[j.at][1] + '处理「' + E(plan(j)[j.at][2]) + '」。' : reason(j)}</p></div>
 ${B('log', '查看全部事件', 'clock', 'outline')}`
     : `<label>目标账号<select data-field="acc">${opt(
         accounts.map((a, i) => [i, a[0] + ' · ' + a[1]]),
         j.acc,
       )}</select></label>
 <label>平台标题<input data-field="title" maxlength="56" value="${E(j.title)}"></label>
 <label>话题<input data-field="tags" maxlength="60" value="${E(j.tags)}"></label>
 <label>第 ${j.sel + 1} 段正文<textarea rows="3" data-field="body" maxlength="240">${E(p.body)}</textarea></label>
 <label>图 ${j.sel + 1} 图注<input data-field="caption" maxlength="50" value="${E(p.caption)}"></label>`
 }
 </section>
 ${!locked ? agent(j) : ''}
 ${
   !locked || j.stage === 'saved'
     ? `<section class="stack"><label>模拟情景<select data-field="scenario">${opt(
         scenarios.filter(([k]) => !locked || !['interrupt', 'login', 'failure'].includes(k)),
         j.scenario,
       )}</select></label><small>只影响原型内的模拟事件。</small></section>`
     : ''
 }`
}
function authorize(j) {
  const [site, acc, uid] = accounts[j.acc],
    saved = j.stage === 'saved'
  if (
    !j.title.trim() ||
    !j.tags.trim() ||
    j.paragraphs.some((p) => !p.body.trim() || !p.caption.trim())
  )
    return toast('请补齐平台标题、话题、每段正文和图注')
  dialog(
    '核对本次投稿 · 模拟',
    `<div class="line"><b>${site} · ${acc}</b><span class="ok">@${uid}</span></div><h3>${E(j.title)}</h3><small>原稿 V3　·　${E(j.tags)}　·　${saved ? '复用 ' + draftId(j) : '新建独立草稿'}</small>
 ${j.paragraphs.map((p) => `<div class="source"><img src="${photo(p.i)}" alt=""><div><p>${E(p.body)}</p><small>${E(p.caption)}</small></div></div>`).join('')}
 <p class="note">公开范围为所有人可见。授权仅绑定上方账号、正文、配图及字段。演示不联网，不产生真实授权。</p>
 ${saved ? '' : '<label class="choice"><input type="radio" name="scope" value="draft">只保存平台草稿，提交 0 次</label>'}
 <label class="choice"><input type="radio" name="scope" value="public">授权本篇公开提交一次</label>
 <label>模拟情景<select id="scenario">${opt(
   scenarios.filter(([k]) => !saved || !['interrupt', 'login', 'failure'].includes(k)),
   j.scenario,
 )}</select></label>`,
    B('close', '返回') + B('approve', '开始模拟执行', 'arrow', 'primary', true),
  )
}
function record(j, text) {
  j.events.push({ at: new Date().toLocaleTimeString('zh-CN', { hour12: false }), text })
}
function step(j) {
  if (j.stage !== 'run') return
  const i = j.at,
    t = plan(j)[i],
    mode = j.scenario
  if (!j.recovered && mode === 'failure' && i === 7) {
    j.stage = 'failure'
    record(j, reason(j))
    return
  }
  if (!j.recovered && ((mode === 'interrupt' && i === 5) || (mode === 'login' && i === 1))) {
    j.stage = i === 5 ? 'pause' : 'login'
    record(j, reason(j))
    return
  }
  if (i === 11) {
    if (j.dispatch || j.scope !== 'public') return
    j.dispatch = 1
  }
  if (i === 12 && (mode === 'unknown' || mode === 'review')) {
    j.stage = mode
    record(j, reason(j))
    return
  }
  record(j, t[2] + ' · ' + t[5])
  j.at++
  if (j.at === cap(j)) {
    j.stage = j.scope === 'draft' ? 'saved' : 'public'
    if (j.stage === 'saved' && ['interrupt', 'login', 'failure'].includes(mode))
      j.scenario = 'normal'
  }
  j.focus = Math.min(j.at, cap(j) - 1)
}
function follow(j) {
  j.view = '执行计划'
  j.focus = Math.min(j.at, cap(j) - 1)
  render()
  $('.planrow.selected')?.scrollIntoView({ block: 'nearest' })
}
function log(j) {
  dialog(
    'W' + pad(j.id) + ' · 模拟事件记录',
    `<p>${stages[j.stage]}　·　公开提交 ${j.dispatch} 次</p>${j.events.map((ev) => `<div class="event"><small>${ev.at}</small>${E(ev.text)}</div>`).join('') || '<p>尚未授权或执行。</p>'}`,
    B('close', '返回工作'),
  )
}

function select(j, i) {
  stop()
  j.sel = Math.max(0, Math.min(2, i))
  j.hint = null
  j.ask = ''
  if (j.kind === 'video') j.pos = startAt(j, j.sel)
  else if (j.view === '执行计划') j.view = '平台预览'
  render()
  if (j.kind === 'post')
    $('.paragraph.selected, .boardrow.selected')?.scrollIntoView({ block: 'nearest' })
}
function action(a, arg) {
  if (a.startsWith('ai')) return Director.handle(a, arg)
  Director.handle(a, arg)
  if (a === 'new' && (job().kind === 'video' || Director.isNew())) return Director.setup()
  const j = job(),
    v = j.kind === 'video',
    i = Number(arg),
    s = v ? j.shots[j.sel] : j.paragraphs[j.sel]
  if (modal.open && !['approve', 'srt'].includes(a)) modal.close()
  if (playing && !['play', 'volume'].includes(a)) {
    stop()
    render()
  }
  switch (a) {
    case 'close':
      return
    case 'help':
      return dialog(
        '体验指引',
        `<h3>视频创作</h3><p>选第二镜，用助手「缩到 6 秒」并采纳。核对 4 秒超时，取消沿用原旁白，复核本镜，再预览与模拟导出。时间线上方可拖动，按空格播放。</p>
 <h3>文章发布</h3><p>核对并授权，选「只保存平台草稿」和「图 2 上传中断」。模拟到停点，找回原图后继续。保存后另行授权一次公开，模拟回执丢失，再只读核验。</p>
 <p>左侧和固定标签都可切换工作。新建工作可换原稿、画幅或账号。原型记忆仅在当前浏览器标签保留。</p>
 <small>Google Glass 历史照片 © Tim.Reckmann · CC BY-SA 3.0。示例声音为 Kokoro 中文合成。画面有裁切，时间线波形为示意。<br>历史照片裁切及示意图按 <a target="_blank" rel="noopener" href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA 3.0</a> 提供。原图 ${['Package', 'Main', 'Front'].map((x) => `<a target="_blank" rel="noopener" href="https://commons.wikimedia.org/wiki/File:Google_Glass_${x}.jpg">${x}</a>`).join(' · ')}</small>`,
        B('close', '知道了', '', 'primary'),
      )
    case 'reset':
      return dialog(
        '重新演示？',
        '<p>将清除本标签的示例工作和修改，恢复两个初始样例。</p>',
        B('close', '保留') + B('resetYes', '重置示例', '', 'primary'),
      )
    case 'resetYes':
      state = fresh()
      return j.kind === 'video' ? Director.setup() : mode(j.kind)
    case 'mode':
      return mode(arg)
    case 'work':
      return switchTo(i)
    case 'source':
      return dialog('原稿与资料', sourceBody(j), B('close', '返回'))
    case 'new':
      return newJob()
    case 'identity':
      setup.identity = !setup.identity
      return setupDialog()
    case 'create': {
      if (!setup.name.trim() || !setup.identity) {
        setupDialog()
        return toast('请核对工作名称和账号')
      }
      const item = build(setup.kind, state.next++, setup.name.trim(), setup.source)
      if (item.kind === 'video') item.ratio = setup.ratio
      else item.acc = setup.acc
      state.jobs.push(item)
      return switchTo(item.id)
    }
    case 'view':
      j.view = arg
      if (arg === '执行计划') return follow(j)
      break
    case 'select':
    case 'jump':
      return select(j, i)
    case 'prev':
      return select(j, j.sel - 1)
    case 'next':
      return select(j, j.sel + 1)
    case 'suggest':
      return suggest(j, arg)
    case 'send':
      return suggest(j, 'custom')
    case 'discard':
      j.hint = null
      return redrawRight()
    case 'adopt': {
      const { field, value } = j.hint
      j.hint = null
      if (v) return videoChange(j, field, value)
      if (field === 'title') j.title = value
      else s[field] = value
      break
    }
    case 'play':
      return play()
    case 'listen':
      return play(true)
    case 'volume':
      j.sound = !j.sound
      syncAudio()
      break
    case 'voiceReset':
      return videoChange(j, 'voice', texts[s.i])
    case 'fit':
      return videoChange(j, 'sec', 10)
    case 'sync':
      return videoChange(j, 'sub', s.voice)
    case 'checked':
      s.checked = true
      break
    case 'revert':
      j.shots[j.sel] = copy(j.versions.at(-1).shots.find((x) => x.i === s.i))
      return select(j, j.sel)
    case 'move': {
      const dest = j.sel + i
      if (dest < 0 || dest >= j.shots.length) return
      s.checked = false
      j.shots[dest].checked = false
      j.shots[j.sel] = j.shots[dest]
      j.shots[dest] = s
      return select(j, dest)
    }
    case 'compare':
      return compare(j)
    case 'locate':
      return select(j, issue(j))
    case 'export':
      return exportDialog(j)
    case 'preview':
      j.view = '剪辑'
      select(j, 0)
      return play()
    case 'acceptCut':
      if (issue(j) >= 0 || !dirty(j)) return
      j.versions.push({ shots: copy(j.shots), exported: false })
      j.v++
      j.hint = null
      toast('已采纳 V' + j.v + '，可在版本记录中回看')
      break
    case 'commit':
      if (issue(j) >= 0) return
      if (dirty(j)) {
        j.v++
        j.versions.push({ shots: copy(j.shots), exported: true })
      } else j.versions.at(-1).exported = true
      render()
      return versions(j)
    case 'history':
      return versions(j)
    case 'version':
      return versions(j, i)
    case 'srt':
      return download(j)
    case 'restore':
      if (dirty(j))
        return dialog(
          '替换当前未采纳的剪辑？',
          '<p>沿用 V' + (historyIndex + 1) + '，已采纳的版本和导出记录会保留。</p>',
          B('close', '取消') + B('restoreYes', '替换草案', '', 'primary'),
        )
    case 'restoreYes':
      j.shots = copy(j.versions[historyIndex].shots)
      return select(j, 0)
    case 'authorize':
      return authorize(j)
    case 'approve': {
      const scope = $('input[name=scope]:checked')?.value
      if (!scope || !['edit', 'saved'].includes(j.stage) || j.dispatch) return
      j.scenario = $('#scenario').value
      modal.close()
      j.scope = scope
      j.stage = 'run'
      j.hint = null
      record(j, scope === 'draft' ? '仅授权保存草稿' : '授权本稿公开一次')
      return follow(j)
    }
    case 'cancel':
      return dialog(
        '取消这项发布工作？',
        '<p>原稿和配图保留，工作记录将标为已取消。</p>',
        B('close', '保留') + B('cancelYes', '确认取消', '', 'primary'),
      )
    case 'cancelYes':
      j.stage = 'cancel'
      record(j, '用户取消未开始的工作')
      break
    case 'step':
      step(j)
      return follow(j)
    case 'batch':
      for (let n = 0; n < 13 && j.stage === 'run'; n++) step(j)
      return follow(j)
    case 'follow':
      return follow(j)
    case 'focus': {
      const top = $('.plan').scrollTop
      j.focus = i
      render()
      $('.plan').scrollTop = top
      return
    }
    case 'retryField':
      j.recovered = true
      j.stage = 'run'
      record(j, '已重新载入话题控件')
      step(j)
      return follow(j)
    case 'recover':
    case 'login':
      j.recovered = true
      j.stage = 'run'
      record(j, a === 'login' ? '已重新登录原账号' : '只读找到图 2，未重传')
      step(j)
      return follow(j)
    case 'recheck':
      j.checks++
      record(j, reason(j))
      toast('尚未找到公开证据，提交次数保持为 1')
      break
    case 'match':
      j.checks++
      j.scenario = 'normal'
      j.stage = 'run'
      step(j)
      return follow(j)
    case 'reviewDraft':
      j.view = '平台预览'
      break
    case 'log':
      return log(j)
  }
  render()
}
// A field's blur can rebuild the inspector before the target button receives click.
let pointerButton = null
document.addEventListener('pointerdown', (e) => {
  pointerButton = e.target.closest('button[data-do]:enabled')
})
document.addEventListener('pointerup', (e) => {
  const el = pointerButton
  pointerButton = null
  if (!el || el.isConnected || modal.open) return
  const match = [...app.querySelectorAll('button[data-do]:enabled')].find(
    (b) => b.dataset.do === el.dataset.do,
  )
  if (match) {
    e.preventDefault()
    match.click()
  }
})
document.addEventListener('click', (ev) => {
  const el = ev.target.closest('button[data-do]')
  if (el && !el.disabled) action(...el.dataset.do.split(':'))
})
document.addEventListener('keydown', (e) => {
  if (modal.open || e.isComposing) return
  if (e.target.dataset.field === 'ask' && e.key === 'Enter') {
    e.preventDefault()
    action('send')
    return
  }
  if (e.target.closest('button,input,select,textarea')) return
  if (e.code === 'Space' && job().kind === 'video' && !Director.enabled()) {
    e.preventDefault()
    action('play')
  }
})
document.addEventListener('input', (ev) => {
  const t = ev.target,
    j = job()
  if (t.dataset.setup === 'name') setup.name = t.value
  if (t.name === 'scope') $('[data-do="approve"]').disabled = false
  if (t.id === 'seek') {
    const was = playing
    seek(+t.value)
    if (was) syncAudio()
    save()
  }
  if (t.dataset.field === 'ask') {
    j.ask = t.value
    save()
  }
})
document.addEventListener('change', (ev) => {
  const t = ev.target,
    k = t.dataset.field,
    j = job()
  if (t.dataset.setup && t.dataset.setup !== 'name') {
    const a = t.dataset.setup
    setup[a] = a === 'ratio' ? t.value : Number(t.value)
    setup.identity = true
    setupDialog()
    return
  }
  if (!k || k === 'ask') return
  if (j.kind === 'video') {
    const val =
      k === 'sound'
        ? t.checked
        : k === 'sec'
          ? Math.min(20, Math.max(2, Math.round(+t.value)))
          : k === 'pic'
            ? +t.value
            : t.value
    videoChange(j, k, val)
  } else {
    const top = $('.web')?.scrollTop ?? 0
    if (['caption', 'body'].includes(k)) j.paragraphs[j.sel][k] = t.value
    else j[k] = k === 'acc' ? +t.value : t.value
    if (k === 'acc' && j.name.startsWith('眼镜结构观察 · '))
      j.name = '眼镜结构观察 · ' + accounts[j.acc][0]
    j.hint = null
    render()
    if ($('.web')) $('.web').scrollTop = top
  }
})
window.addEventListener('pagehide', stop)
window.addEventListener('hashchange', () => {
  if (location.hash === '#shots') return Director.openExample()
  if (names[location.hash.slice(1)]) action('mode', location.hash.slice(1))
})
const initial = location.hash.slice(1)
window.addEventListener('DOMContentLoaded', () => {
  if (initial === 'shots') return Director.openExample()
  if (initial === 'create' || (!initial && !state.startedDirector)) {
    state.startedDirector = true
    Director.setup()
  } else if (names[initial]) mode(initial)
  else render()
})
