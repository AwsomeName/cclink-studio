'use strict'
const $ = (s) => document.querySelector(s),
  original = $('#sample').textContent,
  drawer = $('#drawer')
const names = [
  '项目概览',
  '研发进度',
  '功能清单',
  '研发动态',
  '技术架构',
  '质量与风险',
  '未来规划',
  '知识与决策',
]
const paths = {
  home: 'M3 10L12 3L21 10V21H15V14H9V21H3Z',
  hub: 'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',
  reset: 'M3 10A9 9 0 1 1 4 17M3 4V10H9',
  file: 'M5 2H14L19 7V22H5ZM14 2V8H19M9 12H15M9 16H14',
  up: 'M12 16V3M6 9L12 3L18 9M3 15V21H21V15',
  go: 'M9 6L15 12L9 18',
  out: 'M7 17L19 5M8 5H19V16',
  ok: 'M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M7 12L11 16L17 9',
  list: 'M4 6L5 7L7 4M11 6H21M4 13L5 14L7 11M11 13H21M4 20L5 21L7 18M11 20H21',
  warn: 'M12 3L22 21H2ZM12 10V14M12 17V17.1',
  x: 'M6 6L18 18M6 18L18 6',
  branch:
    'M6 3V16M19 9Q19 15 7 17M9 19A3 3 0 1 1 3 19A3 3 0 1 1 9 19M22 6A3 3 0 1 1 16 6A3 3 0 1 1 22 6',
  terminal: 'M4 5L11 12L4 19M13 19H21',
  copy: 'M8 8H21V21H8ZM16 5V3H3V16H5',
  edit: 'M4 16L16 4L20 8L8 20H4ZM13 7L17 11',
}
const icon = (k) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s],
  )
const btn = (action, text, cls = '') =>
  `<button type="button" data-do="${esc(action)}" class="${cls}">${text}</button>`
const next = (n, t) => btn('tab:' + n, t + icon('go'), 'next')
const tag = (t, c = '') => `<span class="badge ${c}">${esc(t)}</span>`
const status = (w) =>
  tag(w.state, w.done ? 'teal' : w.state === '待验收' ? 'blue' : w.risk ? 'amber' : '')
const groups = (s) => s.split(/\s+/).filter(Boolean)
const linkRE = /\[([^\]]+)\]\(([^)]+)\)/
function url(path) {
  if (/^https:\/\/[a-z0-9.-]+\//i.test(path)) return path
  if (!path || /[\s:?#%\\]/.test(path) || path.split('/').some((x) => !x || x.startsWith('.')))
    return ''
  return '../../../' + path
}
function link(s, cls = '', custom = '') {
  const m = s?.match(linkRE)
  if (!m || !url(m[2])) return esc(s)
  return `<a class="${cls}" href="${esc(url(m[2]))}" target="_blank" rel="noopener noreferrer">${custom || esc(m[1]) + icon('out')}</a>`
}
const dateOK = (t) =>
  /^\d{4}-\d{2}-\d{2}$/.test(t) &&
  Number.isFinite(Date.parse(t)) &&
  new Date(t).toISOString().slice(0, 10) === t
function parse(raw) {
  const s = raw.replaceAll('\r', '')
  const require = (ok, msg) => {
    if (!ok) throw Error(msg)
  }
  require(new TextEncoder().encode(raw).length <= 131072, '超过 128 KB')
  const head = s.match(/^---\n([\s\S]+?)\n---\n/)
  require(head, '缺少文件头')
  const attrs = (lines) =>
    Object.fromEntries(
      lines.map((l) =>
        l
          .replace(/^- /, '')
          .split(/[:：] *(.*)/s)
          .slice(0, 2),
      ),
    )
  const meta = attrs(head[1].split('\n'))
  require(meta.schema === 'studio-home/v2' &&
    meta.project === 'cclink-studio' &&
    dateOK(meta.updated), '请核对格式版本、样例项目 ID 与更新日期')
  const intro = s.slice(head[0].length).split(/^## /m)[0].trim().split('\n').filter(Boolean)
  require(intro[0]?.startsWith('# ') && intro[1], '请填写项目名称与简介')
  const blocks = Object.create(null),
    keys = []
  let key = ''
  for (const l of s.split('\n')) {
    if (/^###? /.test(l)) {
      key = l.replace(/^###? /, '').trim()
      require(!Object.hasOwn(blocks, key), '标题重复 · ' + key)
      blocks[key] = []
      keys.push(key)
    } else if (l.trim() && key) blocks[key].push(l.trim())
  }
  const get = (k) => blocks[k] || []
  const lines = (k) => get(k).map((x) => x.replace(/^- /, ''))
  const table = (k, len) =>
    get(k)
      .slice(2)
      .map((l, i) => {
        let a = l
          .slice(1, -1)
          .split('|')
          .map((t) => t.trim())
        require(l.startsWith('|') && l.endsWith('|') && a.length === len, k +
          ' 第 ' +
          (i + 1) +
          ' 行的列数有误')
        return a
      })
  const info = attrs(lines(names[0]))
  const tests = table('测试', 5),
    features = table(names[2], 4),
    events = table('进展', 3),
    release = table('发布', 5),
    deps = table('依赖', 4)
  for (const [date] of events) require(dateOK(date), '请核对进展日期')
  for (const [date, ch, v, t, l] of release)
    require(dateOK(date) &&
      ch &&
      v &&
      ['已上线', '已撤回'].includes(t) &&
      url(l.match(linkRE)?.[2]), '请核对发布记录')
  require(names.every((k) => keys.includes(k)), '请保留原型所需的八个栏目')
  const ids = new Set()
  const work = table(names[1], 7).map(([id, title, kind, priority, rawState, action, proof]) => {
    require(/^[A-Z][A-Z0-9-]*$/.test(id) && !ids.has(id), '重复或非法编号 · ' + id)
    ids.add(id)
    require(title &&
      /^P[0-3]$/.test(priority) &&
      ['工作', '工程', '问题', '技术债', '里程碑'].includes(kind) &&
      ['已计划', '进行中', '待核实', '阻塞', '待验收', '已验证'].includes(
        rawState,
      ), '请核对工作项 · ' + id)
    require(rawState === '已验证' || (action && action !== '—'), '未验证项需要下一步 · ' + id)
    const history = tests.filter((t) => t[1] === id).sort((a, b) => a[0].localeCompare(b[0])),
      last = history.at(-1)
    const done =
      rawState === '已验证' &&
      last?.[2] === '通过' &&
      !!last[3] &&
      !!url(last[4]?.match(linkRE)?.[2]) &&
      !!url(proof.match(linkRE)?.[2])
    const state = rawState === '已验证' && !done ? '待核实' : rawState
    const risk =
      state === '阻塞' || (!done && ['问题', '技术债'].includes(kind)) || last?.[2] === '未通过'
    return { id, title, kind, priority, state, rawState, action, proof, history, last, done, risk }
  })

  const pins = groups(info['精选'] || '')
  require(new Set(pins).size === pins.length, '精选编号重复')
  for (const id of [...pins, ...tests.map((t) => t[1]), ...features.flatMap((f) => groups(f[3]))])
    require(ids.has(id), '找不到关联工作项 · ' + id)
  for (const [date, , result] of tests)
    require(dateOK(date) && ['通过', '部分通过', '未通过'].includes(result), '请核对测试日期或结果')
  const heads = [...s.matchAll(/^### (.+)$/gm)].map((m) => m[1])
  for (const h of heads)
    require(['进展', '发布', '依赖', '测试', '决策', '常用资料', '项目约定', '快捷入口'].includes(
      h,
    ) || /^(待排期|\d{4}-)/.test(h), '无法识别小节或日期 · ' + h)
  const plans = keys
    .filter((k) => /^(待排期|\d{4}-)/.test(k))
    .map((k) => {
      const [date, title, mark, other] = k.split(' · ')
      require((date === '待排期' || dateOK(date)) &&
        title &&
        (!mark || mark === '当前') &&
        !other, '请核对阶段标题 · ' + k)
      const l = get(k)
      const acceptance = l
        .find((x) => x.startsWith('**验收**'))
        ?.slice(6)
        .trim()
      require(acceptance, '缺少验收方式 · ' + title)
      return {
        k,
        date,
        title,
        current: mark === '当前',
        jobs: l.filter((x) => x.startsWith('- ')).map((x) => x.slice(2)),
        acceptance,
        links: l.filter((x) => x.startsWith('[')).flatMap((x) => x.split(' · ')),
      }
    })
    .sort((a, b) =>
      (a.date === '待排期' ? 'z' : a.date).localeCompare(b.date === '待排期' ? 'z' : b.date),
    )
  require(new Set(plans.map((p) => p.title)).size === plans.length, '请用不同的阶段名')
  require(plans.filter((p) => p.current).length <= 1, '只允许标记一个当前阶段')
  require(names.every((k) => keys.includes(k)) &&
    work.length &&
    plans.length &&
    release.length, '原型样例需保留八个栏目、工作项、发布记录和计划')
  return {
    meta,
    name: intro[0].slice(2),
    intro: intro.slice(1).join(' '),
    info,
    features,
    work,
    events,
    release,
    deps,
    tests,
    plans,
    pins,
    lines,
    all: work.length,
    done: work.filter((w) => w.done),
    todo: work.filter((w) => !w.done),
    risk: work.filter((w) => w.risk),
  }
}
let local = original,
  hub = original,
  mode = 0,
  tab = 0,
  filter = '全部',
  stage = '',
  d,
  stamp = '初始样例',
  q = '',
  timer
const toast = (t) => {
  clearTimeout(timer)
  $('#toast').textContent = t
  timer = setTimeout(() => ($('#toast').textContent = ''), 3200)
}
const by = (id) => d.work.find((x) => x.id === id)
const badgeID = (id) => btn('work:' + id, esc(id), 'badge blue id')
const card = (title, body, action = '') =>
  `<section class="card"><div class="split"><h2>${title}</h2>${action}</div>${body}</section>`
const kv = (a) =>
  `<div class="kv">${a.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`
const files = (a) =>
  a.map((s) => link(s, 'file', icon('file') + esc(s.match(linkRE)?.[1]) + icon('out'))).join('')
function metric(label, n, c, i, to) {
  return btn(
    to,
    `<span class="symbol ${c}">${icon(i)}</span><span><small>${label}</small><b class="${c}">${n}</b></span>${icon('go')}`,
    'metric',
  )
}
function stats() {
  return `<div class="metrics">${metric(d.done.length && d.done.every((w) => w.kind === '工程') ? '已验证 · 工程' : '已验证', d.done.length, 'teal', 'ok', 'filter:已验证')}${metric('待办', d.todo.length, 'blue', 'list', 'filter:待办')}${metric('风险', d.risk.length, 'red', 'warn', 'filter:风险')}</div>`
}
function pick(w, long = false) {
  return btn(
    'work:' + w.id,
    `<span class="id">${esc(w.id)}</span><span class="grow"><h3>${esc(w.title)}</h3>${long ? `<small>${esc(w.done ? w.last[3] : w.action)}</small>` : ''}</span>${long ? tag(w.kind) : ''}<small class="${w.priority === 'P0' ? 'red' : 'muted'}">${esc(w.priority)}</small>${status(w)}${icon('go')}`,
    'pick',
  )
}
function timeline() {
  const idx = Math.max(
    0,
    d.plans.findIndex((p) => p.title === stage),
  )
  const p = d.plans[idx]
  return card(
    '开发计划',
    `<div class="timeline" style="grid-template-columns:repeat(${d.plans.length},minmax(102px,1fr))">
 ${d.plans.map((p, i) => btn('stage:' + i, `<small>${esc(p.date)}</small><i></i>${esc(p.title)}`, 'point ' + (i === idx ? 'active ' : '') + (p.current ? 'current' : ''))).join('')}</div>
 <div class="box"><div class="line"><b>${esc(p.title)}</b>${p.current ? tag('当前阶段', 'blue') : ''}<span class="grow"></span>${p.links.map((x) => link(x, 'small')).join(' ')}</div>
 <div class="jobs">${p.jobs.map((j) => `<span>${esc(j)}</span>`).join('')}</div>
 <p><strong>验收</strong>${esc(p.acceptance)}</p></div>
 <div class="planfoot"><small>${esc(d.info['排期说明'])}</small>${!mode ? btn('date', icon('edit') + '调整日期', 'next') : ''}</div>`,
    tab === 6 ? '' : next(6, '全部规划'),
  )
}
function activity() {
  return [...d.events]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(
      ([time, t, l]) =>
        `<div class="move"><time class="muted small">${esc(time)}</time><span class="grow">${esc(t)}</span>${link(l, 'small')}</div>`,
    )
    .join('')
}
function versions() {
  return card(
    '版本与上线',
    `<div class="split"><span class="info">开发版</span><b>${esc(d.meta.dev)}</b></div>${[...new Map([...d.release].sort((a, b) => a[0].localeCompare(b[0])).map((r) => [r[1], r])).values()].map(([date, ch, v, t, l]) => `<div class="rule"></div><div class="split"><h3>${esc(ch)}</h3>${tag(t, t === '已上线' ? 'teal' : 'amber')}</div><div class="split" style="margin-top:5px">${link(l, '', esc(v) + icon('out'))}<small>${esc(date)}</small></div>`).join('')}<p class="info" style="margin-top:12px">${esc(d.info['版本说明'])}</p>`,
    next(3, '历史'),
  )
}
function about() {
  return card(
    '项目资料',
    kv([
      ['所属产品', esc(d.info['所属产品'])],
      ['目标用户', esc(d.info['目标用户'])],
      ['源码仓库', esc(d.meta.repo)],
      ['研发阶段', esc(d.meta.phase)],
      ['资料更新', esc(d.meta.updated)],
      ['统计范围', esc(d.info['统计范围'])],
    ]),
  )
}
function tools() {
  return card(
    '常用资料',
    files(d.lines('常用资料')) +
      '<div class="rule"></div>' +
      d
        .lines('快捷入口')
        .map((s) =>
          s.includes(String.fromCharCode(96))
            ? btn(
                'copy:' + s.split(String.fromCharCode(96))[1],
                icon('terminal') +
                  '<code>' +
                  esc(s.split(String.fromCharCode(96))[1]) +
                  '</code>' +
                  icon('copy'),
                'file',
              )
            : files([s]),
        )
        .join(''),
    next(7, '全部'),
  )
}
function overview() {
  return `<div class="layout"><div class="stack">
 <div><div class="focus"><b>当前重点</b>${esc(d.info['当前重点'])}</div>${stats()}</div>
 ${timeline()}
 ${card(
   '精选待办',
   d.pins
     .map(by)
     .filter((w) => !w.done)
     .map((w) => pick(w))
     .join('') || '暂无精选待办',
   next(1, '全部进度'),
 )}
 ${card('最近进展', activity(), next(3, '全部动态'))}
 </div><aside class="stack">${about()}${versions()}${tools()}</aside></div>`
}
function list() {
  const items = d.work.filter(
    (w) =>
      (filter === '全部' ||
        (filter === '待办' && !w.done) ||
        (filter === '已验证' && w.done) ||
        (filter === '风险' && w.risk) ||
        filter === w.state) &&
      (w.id + w.title + w.action).toLowerCase().includes(q.toLowerCase()),
  )
  return items.map((w) => pick(w, true)).join('') || '<p class="muted">没有符合条件的工作项</p>'
}
function progress() {
  return `<div class="stack">${stats()}${card('工作项', `<div class="filters">${['全部', '待办', '待验收', '已验证', '风险'].map((k) => btn('filter:' + k, k, k === filter ? 'on' : '')).join('')}<input id="search" placeholder="搜索编号或事项" aria-label="搜索工作项" value="${esc(q)}"></div><div id="rows">${list()}</div>`, btn('rules', '统计口径', 'next'))}</div>`
}
function features() {
  return `<div class="grid">${d.features
    .map(([title, desc, check, refs]) =>
      card(
        esc(title),
        `<p>${esc(desc)}</p><p class="info" style="margin:8px 0 15px">验收　${esc(check)}</p>${groups(
          refs,
        )
          .map((id) => pick(by(id)))
          .join('')}`,
      ),
    )
    .join('')}</div>`
}
function history() {
  return `<div class="layout"><div class="stack">${card('研发记录', activity())}${card(
    '发布历史',
    [...d.release]
      .reverse()
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(
        ([date, ch, v, t, l]) =>
          `<div class="move"><small>${esc(date)}</small><b>${esc(ch)}</b><span class="grow">${esc(v)}</span>${tag(t)}${link(l)}</div>`,
      )
      .join(''),
  )}</div>${versions()}</div>`
}
function architecture() {
  return `<div class="stack">${card(
    '架构与技术栈',
    d
      .lines(names[4])
      .map(
        (l) =>
          `<div class="item"><b>${esc(l.split('：')[0])}</b><span class="grow info">${esc(l.split('：').slice(1).join('：'))}</span></div>`,
      )
      .join(''),
    link(
      d.lines('常用资料').find((s) => s.startsWith('[架构说明]')),
      'next',
    ),
  )}
 ${card('上下游依赖与契约', d.deps.map(([n, r, b, l]) => `<div class="move">${tag(r)}<b>${esc(n)}</b><span class="grow info">${esc(b)}</span>${link(l)}</div>`).join(''))}</div>`
}
function testRow([date, id, res, msg, e], show = true) {
  return `<div class="move"><span class="grow"><small>${esc(date)}　${show ? badgeID(id) : ''}　${tag(res, res === '通过' ? 'teal' : res === '未通过' ? 'red' : 'amber')}</small><p style="margin-top:5px">${esc(msg)}</p></span>${link(e, 'small')}</div>`
}
function quality() {
  return `<div class="stack">${card('风险事项', d.risk.map((w) => pick(w, true)).join('') || '未登记风险', btn('rules', '统计口径', 'next'))}
 ${card(
   '测试记录',
   [...d.tests]
     .reverse()
     .sort((a, b) => b[0].localeCompare(a[0]))
     .map((t) => testRow(t))
     .join(''),
 )}</div>`
}
function future() {
  const p = d.plans.find((x) => x.title === stage)
  return `<div class="stack">${timeline()}${card('全部阶段', d.plans.map((t, i) => btn('stage:' + i, `<small>${esc(t.date)}</small><span class="grow"><h3>${esc(t.title)}</h3><small>${esc(t.jobs.join('　·　'))}</small></span>${tag(t === p ? '正在查看' : '查看验收', t === p ? 'blue' : '')}`, 'item')).join(''))}${card('待推进的工作', d.todo.map((w) => pick(w, true)).join(''))}</div>`
}
function knowledge() {
  return `<div class="layout"><div class="stack">${card(
    '历史决策',
    d
      .lines('决策')
      .map(
        (l) =>
          `<div class="move"><span>${link(l.split(' · ')[0])}　${esc(l.split(' · ')[1])}</span></div>`,
      )
      .join(''),
  )}${card(
    '项目约定',
    d
      .lines('项目约定')
      .map((x) => `<div class="move">${link(x)}</div>`)
      .join(''),
  )}</div>${tools()}</div>`
}
function render(top = false) {
  d = parse(mode ? hub : local)
  if (!d.plans.some((x) => x.title === stage))
    stage = (d.plans.find((x) => x.current) || d.plans[0]).title
  $('#bar').innerHTML =
    `<span class="brand line">${icon('home')} 统一项目主页</span><small class="minor">/　交互原型</small><span class="grow"></span><div class="toggle">${btn('mode:0', icon('home') + '实地项目', mode ? '' : 'on')}${btn('mode:1', icon('hub') + '项目管理 · Hub', mode ? 'on' : '')}</div><span class="grow"></span>${btn('report', icon('branch') + (local === hub ? '内容一致' : mode ? '有新版待汇报' : '待汇报'), local === hub ? 'teal' : 'amber')}${btn('reset', icon('reset') + '<span class="hidephone">重置</span>')}`
  $('#hero').innerHTML =
    `<div class="hero line"><img src="../../../resources/icon.png" alt=""><div class="grow"><div class="title"><h1>${esc(d.name)}</h1>${tag(d.meta.phase === '开发' ? '开发中' : d.meta.phase, 'teal')}</div><small>${esc(d.intro)}</small></div><div class="actions">${btn('source', icon(mode ? 'file' : 'edit') + (mode ? '查看原文' : '编辑原文'), 'btn')}${btn('report', icon(mode ? 'branch' : 'up') + (mode ? '汇报记录' : '模拟汇报'), 'btn ' + (mode ? '' : 'primary'))}</div></div>`
  $('#tabs').innerHTML = names.map((x, i) => btn('tab:' + i, x, i === tab ? 'on' : '')).join('')
  $('#body').innerHTML =
    [overview, progress, features, history, architecture, quality, future, knowledge][tab]() +
    `<div class="foot">${icon('file')} ${mode ? 'Hub 汇报副本' : '项目根目录'} / STUDIO_HOME.md　·　${btn('source', '查看原文', 'blue')}　·　${btn('rules', '统计口径', 'blue')}</div>`
  $('#search')?.addEventListener('input', (e) => {
    q = e.target.value
    $('#rows').innerHTML = list()
  })
  if (top) {
    window.scrollTo(0, 0)
    $('#tabs .on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }
}
function openPanel(title, html, tail = '', wide = false) {
  drawer.className = wide ? 'wide' : ''
  drawer.innerHTML = `<div class="dhead"><h2 id="caption" class="grow">${title}</h2><button aria-label="关闭" data-do="close">${icon('x')}</button></div><div class="content">${html}</div>${tail ? '<div class="dbottom">' + tail + '</div>' : ''}`
  if (!drawer.open) drawer.showModal()
}
function detail(w) {
  const image = w.history
    .map((t) => t[4].match(linkRE)?.[2])
    .find((x) => x?.endsWith('.png') && url(x)?.startsWith('../../../'))
  const fs = d.features.filter((f) => groups(f[3]).includes(w.id))
  openPanel(
    '工作项详情',
    `<div class="line"><code>${esc(w.id)}</code>${status(w)}${w.risk ? tag('风险', 'red') : ''}${tag(w.priority)}${tag(w.kind)}</div>
 <h2>${esc(w.title)}</h2>
 ${w.rawState !== w.state ? '<p class="amber">最新测试或依据未满足已验证要求，已降为待核实。</p>' : ''}
 ${w.done ? '' : '<div class="box"><small>下一步</small><p>' + esc(w.action) + '</p></div>'}
 ${fs.map(([title, desc, check]) => `<h3>${esc(title)} · 功能验收</h3><p>${esc(check)}</p>`).join('')}
 <h3>工作依据</h3>${link(w.proof)}
 <h3>测试记录 · ${w.history.length}</h3>${
   [...w.history]
     .reverse()
     .map((t) => testRow(t, false))
     .join('') || '<p>尚未登记测试。</p>'
 }
 ${image ? `<img alt="历史实测截图" src="${esc(url(image))}">` : ''}`,
    btn('locate:' + w.id, icon('file') + '定位原文', 'btn') + btn('close', '返回', 'btn primary'),
  )
}
let log = []
function report() {
  const a = local.split('\n'),
    b = hub.split('\n'),
    same = local === hub
  let first = 0,
    tail = 0
  while (first < Math.min(a.length, b.length) && a[first] === b[first]) first++
  while (tail < Math.min(a.length, b.length) - first && a.at(-1 - tail) === b.at(-1 - tail)) tail++
  const diff = [
    ...b.slice(first, b.length - tail).map((t) => '- ' + t),
    ...a.slice(first, a.length - tail).map((t) => '+ ' + t),
  ].join('\n')
  openPanel(
    '汇报到 Hub',
    `<div class="box">${kv([
      ['来源', '项目根目录 / STUDIO_HOME.md'],
      ['目标', 'Hub / projects / cclink-studio / STUDIO_HOME.md'],
      ['最近汇报', esc(stamp)],
      ['原文对照', same ? '两处一致' : '本地有修改，Hub 保留上次内容'],
    ])}</div>
 <h3>${same ? '试试改期后汇报' : '变更预览'}</h3>${same ? '<p>在实地项目调整一个阶段的日期，切到 Hub 对比，回到实地项目再汇报。</p>' : '<pre>' + esc(diff || '行序或空白发生变化') + '</pre>'}
 <h3>本次演示记录</h3>${log.map((t) => '<p>' + esc(t) + '</p>').join('') || '<p>尚未模拟汇报。</p>'}
 <div class="rule"></div><small>原型只在当前页面内复制完整原文，不写文件，不访问远程仓库。刷新后恢复初始样例。</small>`,
    btn('close', '关闭', 'btn') +
      (mode
        ? btn('mode:0', '回实地项目', 'btn primary')
        : same
          ? btn('date', '调整日期', 'btn primary')
          : btn('push', '确认模拟汇报', 'btn primary')),
  )
}
function source(id) {
  const raw = mode ? hub : local
  openPanel(
    'STUDIO_HOME.md　·　' + (mode ? 'Hub 只读副本' : '编辑样例'),
    `<textarea id="raw" spellcheck="false" aria-label="Markdown 原文" ${mode ? 'readonly' : ''}></textarea>`,
    `<small class="grow" id="notice">${mode ? '来自最近一次模拟汇报' : '只修改当前页面的样例，刷新即还原'}</small>` +
      btn('close', '关闭', 'btn') +
      (mode ? '' : btn('apply', '应用到样例', 'btn primary')),
    true,
  )
  const box = $('#raw')
  box.value = raw
  if (id) {
    const i = raw.indexOf('| ' + id + ' |')
    if (i >= 0) {
      box.focus()
      box.setSelectionRange(i, raw.indexOf('\n', i))
      box.scrollTop = 0
      box.blur()
      box.focus()
      box.style.whiteSpace = 'pre'
      box.scrollTop = (raw.slice(0, i).split('\n').length - 4) * 24
    }
  }
}
function modalDate() {
  const p = d.plans.find((x) => x.title === stage)
  openPanel(
    '调整日期',
    `<h2>${esc(p.title)}</h2><p>预计完成日</p><input aria-label="预计完成日" type="date" value="${esc(p.date)}" id="day"><p>仅修改样例中的阶段标题。时间轴随日期重排，工作与验收方式留在同一阶段。</p><small class="red" id="notice"></small>`,
    btn('close', '取消', 'btn') + btn('setdate', '应用改期', 'btn primary'),
  )
}
function apply(raw) {
  try {
    parse(raw)
  } catch (e) {
    $('#notice').textContent = e.message
    $('#notice').classList.add('red')
    return
  }
  local = raw
  drawer.close()
  render()
  toast(local === hub ? '两处内容一致' : '样例已更新，Hub 仍显示上次汇报')
}
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-do]')
  if (!el) return
  const [k, v] = el.dataset.do.split(/:(.*)/)
  if (k === 'close') return drawer.close()
  if (k === 'reset')
    return openPanel(
      '重置演示',
      '<p>丢弃本页的样例修改和汇报记录，恢复初始内容。</p>',
      btn('close', '取消', 'btn') + btn('reset-ok', '确认重置', 'btn primary'),
    )
  if (k === 'reset-ok') {
    drawer.close()
    local = hub = original
    log = []
    mode = tab = 0
    stage = q = ''
    filter = '全部'
    stamp = '初始样例'
    render(true)
    toast('已恢复初始样例')
  } else if (k === 'mode') {
    drawer.close()
    mode = +v
    render()
  } else if (k === 'tab') {
    tab = +v
    filter = '全部'
    q = ''
    render(true)
  } else if (k === 'filter') {
    filter = v
    q = ''
    tab = 1
    render(true)
  } else if (k === 'stage') {
    stage = d.plans[+v].title
    render(tab === 6)
    $('.point.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  } else if (k === 'work') detail(by(v))
  else if (k === 'source' || k === 'locate') source(v)
  else if (k === 'date' && !mode) modalDate()
  else if (k === 'setdate' && !mode) {
    const val = $('#day').value,
      p = d.plans.find((x) => x.title === stage)
    if (!dateOK(val)) return ($('#notice').textContent = '请填写有效日期')
    apply(local.replace('### ' + p.k, () => '### ' + val + p.k.slice(p.date.length)))
  } else if (k === 'apply' && !mode) apply($('#raw').value)
  else if (k === 'report') report()
  else if (k === 'push' && !mode) {
    hub = local
    stamp = new Date().toLocaleTimeString('zh-CN')
    log.unshift(stamp + '　模拟汇报成功，全文一致')
    mode = 1
    drawer.close()
    render()
    toast('已模拟汇报，正在查看 Hub 副本')
  } else if (k === 'copy') {
    try {
      await navigator.clipboard.writeText(v)
      toast('命令已复制')
    } catch {
      openPanel('复制命令', '<code>' + esc(v) + '</code>')
    }
  } else if (k === 'rules')
    openPanel(
      '统计口径',
      `<p>${esc(d.info['统计范围'])}，共 ${d.all} 项。优先级为样例建议。</p><h3>已验证 · ${d.done.length}</h3><p>工作项声明已验证，且最近测试通过，登记了工作和测试依据。此处 ${d.done.filter((w) => w.kind === '工程').length} 项为工程验证。原型仅校验链接格式，不验证外部内容。</p><h3>待办 · ${d.todo.length}</h3><p>其余工作全部计入，含 ${d.todo.filter((w) => w.state === '待验收').length} 项已实现待验收。精选是其中手动挑选的事项。</p><h3>风险 · ${d.risk.length}</h3><p>阻塞、未验证的问题或技术债、最近测试失败，按编号去重。风险与待办可以重叠。</p>`,
    )
})
drawer.addEventListener('click', (e) => {
  if (e.target === drawer && e.clientX < drawer.getBoundingClientRect().left) drawer.close()
})
render()
