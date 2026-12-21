const cc = document.body.dataset.service === 'cclink',
  name = cc ? 'CCLink' : 'CodexHost',
  autoName = cc ? 'Studio' : 'CodexHost'
const $ = (id) => document.getElementById(id),
  dlg = $('dialog')
const paths = {
  cloud: 'M7 18a5 5 0 1 1 0-10 6 6 0 0 1 11.7 1.5A4.3 4.3 0 0 1 18 18z',
  pc: 'M2 4h20v13H2zM12 17v4m-4 0h8',
  mac: 'M4 5h16v12H4zM2 20h20',
  server: 'M3 4h18v7H3zM3 14h18v6H3zM7 7.5h1m-1 9.5h1',
  settings: 'M3 6h5m4 0h9M3 12h10m4 0h4M3 18h3m4 0h11M8 4h4v4H8zM13 10h4v4h-4zM6 16h4v4H6z',
  folder: 'M3 6h7l2 2h9v12H3z',
  user: 'M5 21v-2a7 5 0 0 1 14 0v2M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  link: 'M10 14l4-4m-2-3 3-3a4 4 0 0 1 6 6l-3 3m-6 4-3 3a4 4 0 0 1-6-6l3-3',
  refresh: 'M20 11A8 8 0 1 0 18 17M20 5v6h-6',
  plus: 'M12 4v16M4 12h16',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
}
const icon = (k) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k]}"/></svg>`
const mark = (k) => `<span class="mark">${icon(k)}</span>`
const esc = (v) =>
  String(v)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const btn = (t, fn, cls = '', ic = '', disabled = false) =>
  `<button class="${cls}" onclick="${fn}" ${disabled ? 'disabled' : ''}>${ic ? icon(ic) : ''}${t}</button>`
const state = (label, tone = 'ok') => `<span class="state ${tone}">${label}</span>`
const tag = (t) => `<span class="tag">${t}</span>`
const row = (title, desc, actions = '', ic = '') =>
  `<div class="row line">${ic ? mark(ic) : ''}<div class="grow"><b>${title}</b><p>${desc}</p></div><div class="actions">${actions}</div></div>`
const note = (s, w = false) => `<div class="note ${w ? 'caution' : ''}">${s}</div>`
const kv = (items) =>
  `<div class="kv">${items.map((t) => `<span>${t[0]}</span><span>${t[1]}</span>`).join('')}</div>`
const cancel = btn('取消', 'closeBox()')
function closeBox() {
  dlg.close()
  dlg.innerHTML = ''
}
function modal(title, body, actions = btn('知道了', 'closeBox()', 'primary')) {
  dlg.innerHTML = `<header class="row"><h2>${title}</h2>${btn('✕', 'closeBox()', 'flat')}</header><div class="body">${body}</div><footer>${actions}</footer>`
  if (!dlg.open) dlg.showModal()
}
let timer,
  rev = 0,
  s
function tell(text) {
  clearTimeout(timer)
  $('notice').textContent = text
  timer = setTimeout(() => ($('notice').textContent = ''), 3200)
}
const brand = cc ? 'cloud' : 'pc'
function host(id, n, code, ip, route, os = 'macOS') {
  return { id, n, code, ip, route, os, phase: 'online' }
}
function init(fresh = false) {
  rev++
  s = {
    side: 'a',
    role: 'out',
    focus: fresh ? 2 : 1,
    connected: true,
    login: true,
    stage: 'ready',
    paired: !fresh,
    opened: !fresh,
    queue: true,
    code: false,
    clip: '',
    expired: false,
    a: { share: false, auto: false, lan: false, relay: false },
    b: { share: !fresh, auto: false, lan: !fresh, relay: false },
    list: [
      host(1, '工作室 Mac mini', '78D2', '192.168.1.26:4321', '可信局域网'),
      host(2, cc ? '研发主机' : '办公室 Mac Studio', '25A9', 'office.example.test', '官方加密中转'),
      host(3, cc ? '研发主机' : '构建服务器', 'E440', '10.0.0.28:4321', '可信局域网', 'Linux'),
    ],
  }
  s.list[2].phase = 'idle'
  if (fresh) s.list.shift()
  render()
}
const get = (i) => s.list.find((x) => x.id === i),
  local = () => s[s.side],
  isA = () => s.side === 'a'
function goto(side, role) {
  s.side = side
  s.role = role
  render()
}
function render() {
  closeBox()
  $('notice').textContent = ''
  const stopped = s.stage === 'login' || s.stage === 'manual'
  $('demo').innerHTML =
    `<b>双机原型</b>${btn('A　我的电脑', "goto('a','out')", isA() ? 'on' : '', 'mac')}${btn('B　工作室 Mac mini', "goto('b','in')", isA() ? '' : 'on', 'pc', s.stage === 'login')}<span>仅模拟，不访问真实设备</span>
 <div class="actions push">${btn('首次配对', 'init(true)')}${btn(stopped ? (s.stage === 'login' ? '模拟 B 登录系统' : '在 B 手动启动 ' + autoName) : '模拟 B 重启', stopped ? (s.stage === 'login' ? 'loginB()' : 'startB()') : 'reboot()', stopped ? 'primary' : '', 'refresh', !get(1) || s.stage === 'sync')}
 <select aria-label="异常模拟" onchange="fault(this.value)"><option value="">更多场景</option>${(cc
   ? [
       ['cloud', '控制端掉线'],
       ['external', '外部 Agent 占用'],
       ['newid', '同名主机换身份'],
       ['logout', '尚未登录'],
     ]
   : [
       ['ip', 'B 的地址变化'],
       ['auth', 'B 的授权失效'],
       ['id', 'B 的身份不符'],
       ['partial', '一个目录失效'],
     ]
 )
   .concat([['unknown', '自启状态未知']])
   .map((x) => `<option value="${x[0]}">${x[1]}</option>`)
   .join('')}</select>
 ${btn('重置', 'init()', 'flat')}</div>`
  $('shell').innerHTML = `<aside><h3>${icon('settings')}　Studio 设置</h3><h4>资源管理</h4>
 <div class="item">${icon('user')}网站与账号</div><div class="item">${icon('grid')}数据源连接</div>
 <a class="${cc ? 'active' : ''}" href="cclink.html">${icon('cloud')}CCLink</a>
 <a class="${cc ? '' : 'active'}" href="codexhost.html">${icon('pc')}CodexHost</a>
 <div class="item">${icon('folder')}局域网目录共享</div>
 <h4>通用</h4><div class="item">${icon('settings')}外观与启动</div><div class="item">${icon('grid')}编辑器</div><h4>AI 与服务</h4><div class="item">${icon('user')}Agent 与模型</div><div class="item">${icon('server')}运行时额度</div></aside>
 <main><div class="row hero"><div class="flex">${mark(brand)}<div><h1>${name}</h1><p>${cc ? '远程读写文件、运行 AI 任务和使用终端。' : '只读浏览远程文件，使用远程 AI 对话。'}</p></div></div>
 ${cc ? btn(isA() && s.login ? '尾号 0628　·　' + (s.connected ? '远程已连接' : '仅登录') : '账号未登录', 'account()', '', 'user') : btn('运行时额度 ↗', 'quota()', 'flat')}</div>
 <nav class="tabs">${btn('我连接的主机', "goto(s.side,'out')", s.role === 'out' ? 'current' : '', 'pc')}${btn('允许访问本机', "goto(s.side,'in')", s.role === 'in' ? 'current' : '', 'link')}</nav>
 ${!isA() && s.stage === 'manual' ? manualView() : s.role === 'out' ? outgoing() : incoming()}</main>`
}
function manualView() {
  return `<div class="group gate stack">${mark(brand)}<h2>${autoName} 尚未启动</h2><p>这台电脑已登录系统，未开启登录后自启。启动后可在「允许访问本机」配置。</p>${btn('手动启动 ' + autoName, 'startB()', 'primary')}</div>`
}
function outgoing() {
  if (cc && (!isA() || !s.connected))
    return `<div class="group gate stack">${mark('cloud')}<h2>${isA() && s.login ? '远程服务未连接' : '用账号连接远程主机'}</h2>
 <p>连接后可查看已配对主机。已有项目和授权会保留，无需重新配对。</p>${btn(isA() && s.login ? '连接远程服务' : '登录 CCLink', 'account()', 'primary')}</div>`
  if (!isA())
    return `<div class="group gate stack">${mark('pc')}<h2>这台电脑还没有添加主机</h2><p>当前演示由 A 访问 B。在这里管理 B 的远程访问权限。</p>${btn('允许访问本机', "goto('b','in')", 'primary')}</div>`
  return `<div class="row"><div><h2>${cc ? '已配对主机' : '已保存的连接'}　<small>${s.list.length} 台</small></h2>
 <p>${cc ? '显示这台电脑已配对的主机。同名时请核对 ID。' : '登录链接由对方电脑生成，无需登录账号。'}</p></div><div class="actions">${btn(cc ? '刷新列表' : '检查全部', 'checkAll()', '', 'refresh')}${btn(cc ? '配对新主机' : '添加主机', cc ? 'issue()' : 'linkBox(0)', 'primary', 'plus')}</div></div>
 <div class="group">${s.list.map(card).join('') || row('尚无主机', '从右上角添加第一台电脑。')}</div>
 ${!s.paired && s.stage === 'ready' ? note(cc ? '首次配对时，在这台电脑生成配对码，交给工作室 Mac mini 输入。' : '首次添加时，先在工作室 Mac mini 开启远程访问并复制登录链接。') : ''}
 <div class="row"><div class="grow"><b>想让其他电脑连接这台电脑？</b><p>${cc ? '开启本机托管，并输入另一台设备生成的配对码。' : '在本机开启访问入口，复制登录链接给可信设备。'}</p></div>${btn('设置本机访问 →', "goto('a','in')", 'flat')}</div>`
}
function card(h) {
  let i = h.id,
    on = ['online', 'partial'].includes(h.phase),
    expand = s.focus === i,
    which = s.list.filter((x) => x.n === h.n).length > 1
  const label = {
    online: '在线',
    partial: '部分可用',
    idle: '离线',
    retry: '正在重连',
    sync: '正在同步',
    auth: '授权被拒绝',
    id: '身份不符',
    ip: '原地址不可达',
    checking: '检查中',
  }[h.phase]
  const act = on
    ? btn(i === 1 && s.opened ? '返回项目' : '打开项目', `project(${i})`, 'primary')
    : h.phase === 'auth' || h.phase === 'id'
      ? btn('更新连接', `linkBox(${i})`)
      : btn(
          cc ? '刷新状态' : '原址重试',
          `probe(${i})`,
          '',
          '',
          h.phase === 'sync' || h.phase === 'checking',
        )
  return `<div class="line row ${expand ? 'selected' : ''}">${mark(i === 3 ? 'server' : 'pc')}<div class="grow"><div class="flex"><h3>${esc(h.n)}</h3>${which ? tag('ID …' + h.code) : ''}</div>
 <p>${cc ? h.os + (i === 1 && s.opened ? '　·　已打开 2 个项目' : which ? '' : '　·　ID …' + h.code) : h.route + '　·　' + h.ip}</p></div>
 <div style="min-width:112px">${state(label, h.phase === 'online' ? 'ok' : h.phase === 'idle' ? '' : 'warn')}${!on ? '<small>最后在线 ' + (i === 1 ? '14:32' : '昨天 18:20') + '</small>' : ''}</div>
 <div class="actions">${act}${btn(expand ? '收起 ︿' : '管理 ﹀', `s.focus=s.focus===${i}?0:${i};render()`)}</div></div>
 ${
   expand
     ? `<div class="detail">
 ${i === 1 ? statusText(h) : ''}
 ${kv(
   cc
     ? [
         ['主机身份', h.os + '　·　ID …' + h.code],
         ['连接状态', on ? '远程服务已连接，主机在线' : '远程服务已连接，等待主机上线'],
       ]
     : [
         [
           '主机身份',
           (i === 1 ? 'studio-mini.local' : h.os) + '　·　…' + h.code + '　·　CodexHost 0.37.1',
         ],
         ['访问范围', '文件只读　·　AI 对话单独授权'],
       ],
 )}
 <div class="actions">${on ? btn(cc ? '刷新状态' : '检查连接', `probe(${i})`, '', 'refresh') : ''}${btn('连接排查', `diagnose(${i})`)}${!cc ? btn('重命名', `rename(${i})`) + btn('更新连接', `linkBox(${i})`) : ''}${btn(cc ? '从账号移除' : '移除连接', `remove(${i})`, 'danger')}</div></div>`
     : ''
 }`
}
function statusText(h) {
  const t = {
    retry: cc
      ? '正在等待原主机上线。无需重新配对。'
      : s.opened
        ? '正按原地址重试。两个项目暂时只读，无需重新添加。'
        : '原地址暂不可用，打开项目时将再次检查。',
    sync: '已连接到原主机。正在核对目录、会话和上一轮任务。',
    auth: '自动重试已停止。请从原电脑复制新登录链接。',
    id: '原地址对应另一台电脑，已停止连接。原有绑定未变。',
    ip: '请在原电脑核对地址。地址变化后，用新链接更新这条连接。',
    partial: '项目 Atlas 已恢复。找不到外接盘上的 Archive。',
    online:
      s.stage === 'done'
        ? s.opened
          ? '两个项目已恢复。上一轮已中断，未自动重发。'
          : '上次检查已连接，可以打开项目。'
        : '',
  }[h.phase]
  return t
    ? `<div style="margin-bottom:14px">${note(t, !['online', 'sync'].includes(h.phase))}</div>`
    : ''
}
function incoming() {
  const l = local(),
    running = cc ? l.share : l.lan || l.relay
  const m = isA() ? '我的 MacBook Pro' : '工作室 Mac mini'
  if (cc && l.external)
    return `<h2>${m}</h2><div class="group">${row('外部 Agent 正在运行', '请在原安装环境管理进程与自启。Studio 不会接管、重启或重置它。', btn('重新检测', "tell('外部 Agent 仍在运行')"), 'server')}</div>`
  return `<div class="row"><div><h2>${m}</h2><p>${cc ? '由 Studio 托管本机 Agent，退出 Studio 会停止托管。' : '由本机 CodexHost 提供访问，退出 Studio 后入口仍可能运行。'}</p></div>
 ${state(running ? '本机服务已开启' : '尚未开启', running ? 'ok' : '')}</div>
 <div class="group">${
   cc
     ? row(
         'Studio 托管',
         l.share
           ? s.paired && !isA()
             ? '已完成配对 · ID …' + get(1)?.code
             : '已启动，等待可信设备配对。'
           : '允许已授权设备读写文件、执行任务和使用终端。',
         l.share
           ? btn('输入配对码', 'inputCode()', 'primary') + btn('管理 Agent', 'agent()')
           : btn('开启托管', 'toggleHost()', 'primary'),
         'server',
       )
     : row(
         '可信局域网',
         l.lan
           ? (isA() ? '192.168.1.8:4321' : s.changed ? '192.168.1.79:4321' : '192.168.1.26:4321') +
               '　·　HTTP 明文传输'
           : '仅适用于同一可信网络。HTTP 明文传输。',
         routeButton('lan'),
         'link',
       ) +
       row(
         '官方加密中转',
         l.relay ? 'mini.example.test　·　HTTPS' : '跨网络连接，使用 HTTPS。',
         routeButton('relay'),
         'cloud',
       )
 } </div>
 ${!cc ? `<div class="row"><p class="grow">两种入口共用整机授权，请只把链接交给可信设备。</p>${btn('管理远程访问', 'manageRoutes()', 'flat')}</div>` : ''}
 <h2 class="subhead">重启后恢复访问</h2>
 <div class="group">${row('登录系统后自动启动 ' + autoName, l.unknown ? '尚未核实系统设置，请重新检测。' : cc ? '会打开完整工作台，并按已保存设置恢复托管。' : '启动后台服务和已保存的访问入口，无需打开 Studio。', l.unknown ? btn('重新检测', 'local().unknown=false;render()') : state(l.auto ? '已开启' : '已关闭', l.auto ? 'ok' : '') + btn(l.auto ? '关闭自启' : '开启自启', 'autoBox()'), 'refresh')}
 <div class="detail" style="padding:16px 20px"><b>${l.unknown ? '自启状态待核实' : !running ? '还需开启' + (cc ? '本机托管' : '访问入口') : l.auto ? '下次系统登录后将尝试恢复' : '重启后需要手动启动 ' + autoName}</b><p>停在系统登录界面或电脑休眠时，仍可能连不上。重启不会自动重跑中断的任务。</p></div></div>
 ${!cc ? `<h2 class="subhead">本机工具</h2><div class="group">${row('Codex 桌面 · 0.37.1', '桌面共享与登录后启动分别管理。', btn('重新检测', "tell('已检测到本机安装')") + btn('桌面与接入', 'desktop()'), 'pc')}</div>` : ''}`
}
function autoBox() {
  const l = local()
  modal(
    (l.auto ? '关闭' : '开启') + '登录后自启',
    l.auto
      ? '只影响以后登录。当前连接和授权保持不变。'
      : `<p>${cc ? '将在当前系统用户登录后打开完整的 Studio，可能恢复项目、标签和浏览器。已开启的托管会随 Studio 启动。这也会影响依赖 Studio 的目录共享。' : '由 CodexHost 管理登录项。登录后尝试启动后台服务，恢复已保存的入口，包括已保存的局域网监听或跨网中转。'}</p>${note('需要先完成系统登录。自启不负责唤醒电脑或重跑任务。未开启的访问权限不会自动授予。', true)}`,
    cancel +
      btn(
        l.auto ? '确认关闭' : '确认开启',
        "local().auto=!local().auto;render();tell('已模拟回读登录项状态')",
        'primary',
      ),
  )
}
function account() {
  if (!isA())
    return modal(
      '账号未登录',
      '被控端可以单独开启托管。此原型只在 A 演示控制端登录。',
      btn('切到 A', "goto('a','out')"),
    )
  if (!s.login)
    return modal(
      '登录 CCLink',
      '演示手机号验证，不需要提供真实信息。登录后可单独连接远程服务。',
      cancel + btn('模拟登录', 's.login=true;render()', 'primary'),
    )
  if (!s.connected)
    return modal(
      '连接远程服务',
      note(
        '将登记本机并占用设备名额，可能获得账号下已有主机的访问权限。名额已满时可能影响其他设备。',
        true,
      ),
      cancel + btn('确认连接', 's.connected=true;render()', 'primary'),
    )
  modal(
    'CCLink 账号 · 尾号 0628',
    '退出账号会中断本机的远程连接，不移除已配对主机。',
    cancel + btn('确认退出', 's.connected=false;s.login=false;s.code=false;render()', 'danger'),
  )
}
function routeButton(k) {
  return local()[k]
    ? btn('复制登录链接', `copyRoute('${k}')`, 'primary')
    : btn('开启' + (k === 'lan' ? '局域网' : '中转'), `enableRoute('${k}')`)
}
function enableRoute(k) {
  modal(
    k === 'lan' ? '开启可信局域网' : '开启官方加密中转',
    note(
      '链接持有者具有整机权限。' +
        (k === 'lan' ? 'HTTP 明文传输，仅在可信网络中开启。' : '此入口可以跨网络访问。'),
      true,
    ) +
      (k === 'lan'
        ? '<label><input type="checkbox" onchange="dlg.querySelector(\'.primary\').disabled=!this.checked"> 同意必要时重启 Web 服务，现有连接可能中断。</label>'
        : ''),
    cancel + btn('确认开启', `local()['${k}']=true;render()`, 'primary', '', k === 'lan'),
  )
}
function copyRoute(k) {
  s.clip = (isA() ? 'A' : 'B') + k
  modal(
    '登录链接已复制到模拟剪贴板',
    note('仅交给可信设备。链接中含有长期整机授权。') +
      '在控制端打开设置 → CodexHost，粘贴链接并测试。',
    btn('完成', 'closeBox()') +
      (!isA()
        ? btn('模拟切到 A 继续', `goto('a','out');linkBox(${get(1) ? 1 : 0},'B${k}')`, 'primary')
        : ''),
  )
}
function manageRoutes() {
  modal(
    '管理远程访问',
    '请在本机 CodexHost 的「设置 → 连接设备」关闭入口或重新生成令牌。轮换后两个入口的旧链接都会失效。退出 Studio 不会撤销授权。',
    btn('刷新状态', "render();tell('已模拟检查两个入口')"),
  )
}
function desktop() {
  modal(
    '本机 Codex 桌面',
    '保留已有桌面重启与一键接入流程。重启桌面前先保存窗口并处理任务和审批。此处只预览入口。',
  )
}
function toggleHost() {
  modal(
    local().share ? '停止本机托管？' : '允许远程访问本机？',
    local().share
      ? '将中断当前远程任务和终端。保留配对信息，下次登录不会恢复已关闭的托管。'
      : note(
          '将下载并自动更新 CCLink Agent，上传脱敏错误和警告日志。授权设备可读写文件、运行任务和使用终端。',
          true,
        ),
    cancel + btn(local().share ? '确认停止' : '确认开启', 'toggleConfirmed()', 'primary'),
  )
}
function toggleConfirmed() {
  const l = local()
  l.share = !l.share
  if (!isA() && get(1) && s.paired) {
    get(1).phase = l.share ? 'online' : 'retry'
    s.stage = l.share ? 'ready' : 'off'
  }
  render()
}
function agent() {
  modal(
    '管理本机 Agent',
    row(
      'CCLink Agent',
      '当前由 Studio 托管。',
      btn('检查更新', "modal('检查更新','演示版本已是最新。')"),
    ) +
      btn('重启 Agent', 'agentConfirm(false)') +
      btn('停止托管', 'toggleHost()') +
      btn('重置本机配对', 'agentConfirm(true)', 'danger'),
  )
}
function agentConfirm(reset) {
  modal(
    reset ? '重置本机配对？' : '重启本机 Agent？',
    note(
      reset
        ? '会清除共享的本机 Agent 身份，旧配对无法继续。此操作不是普通重连步骤。'
        : '会中断使用中的任务和终端。',
      true,
    ) +
      (reset
        ? '<label><input type="checkbox" onchange="dlg.querySelector(\'.primary\').disabled=!this.checked"> 我理解需要重新配对</label>'
        : ''),
    cancel +
      btn(
        '确认' + (reset ? '重置' : '重启'),
        reset ? 'resetAgent()' : "render();tell('已模拟重新启动 Agent')",
        'primary danger',
        '',
        reset,
      ),
  )
}
function resetAgent() {
  if (!isA() && get(1)) {
    get(1).phase = 'idle'
    s.paired = false
    s.stage = 'off'
    s.newIdentity = true
    s.opened = false
  }
  render()
  tell('已模拟重置，旧主机不会自动改绑')
}
function pairDiagram(from, to) {
  return `<div class="pair"><div>${mark('mac')}${from}</div><span class="arrow">→</span><div>${mark('pc')}${to}</div></div>`
}
function issue() {
  modal(
    '配对新主机',
    pairDiagram('在 A 生成配对码', '在被控机输入并授权') +
      (s.code
        ? `<p>已生成完整配对码，请通过可信方式交给另一台电脑。</p><div class="row"> <b class="ident">CC-DEMO@演示环境</b>${btn(s.clip === 'code' ? '已复制' : '复制完整配对码', "s.clip='code';issue()")}</div>${btn('模拟切到 B 输入', "goto('b','in')", 'demoLink')}${btn('模拟过期', "s.code=false;s.expired=true;s.clip='';issue()", 'flat')}`
        : s.expired
          ? note('配对码已过期。重新生成前先核对列表，避免重复授权。', true)
          : '只有确认配对后，发码账号的已授权设备才能访问对方电脑。'),
    cancel +
      (s.code
        ? btn('检查配对结果', 'verifyCode()', 'primary')
        : btn(
            s.expired ? '重新生成' : '生成配对码',
            "s.code=true;s.expired=false;s.clip='';issue()",
            'primary',
          )),
  )
}
function inputCode(ready = false) {
  modal(
    '输入配对码',
    ready
      ? tag('CC-DEMO@演示环境')
      : btn(
          '粘贴完整配对码',
          s.clip === 'code' && s.code
            ? 'inputCode(true)'
            : "modal('未找到有效配对码','请先在控制端生成并复制完整配对码。')",
        ),
    cancel + btn('确认配对并授权', 'authorize()', 'primary', '', !ready || isA()),
  )
  if (ready)
    dlg
      .querySelector('.body')
      .insertAdjacentHTML(
        'beforeend',
        note(
          '确认后，发码账号的已授权设备可读写文件、执行 AI 任务和使用终端。请核对发码人。',
          true,
        ),
      )
}
function authorize() {
  s.code = false
  s.clip = ''
  s.pending = true
  modal(
    '本机已授权',
    '请在控制端刷新主机列表，按主机身份核对配对结果。',
    btn('模拟返回 A 检查', "goto('a','out');verifyCode()", 'primary'),
  )
}
function verifyCode() {
  if (!s.pending)
    return modal(
      '尚未发现新主机',
      '确认被控机已开启托管并输入完整配对码。',
      btn('返回配对', 'issue()'),
    )
  s.pending = false
  if (!get(1) || s.newIdentity) {
    if (get(1)) get(1).id = Math.max(...s.list.map((h) => h.id)) + 1
    s.opened = false
    s.list.unshift(host(1, '工作室 Mac mini', s.newIdentity ? 'D630' : '78D2', '', ''))
  }
  s.newIdentity = false
  s.paired = true
  s.focus = 1
  get(1).phase = 'online'
  s.stage = 'ready'
  render()
  modal(
    '核对已配对主机',
    kv([
      ['主机', '工作室 Mac mini'],
      ['系统', 'macOS'],
      ['ID', '…' + get(1).code],
    ]) + note('请核对主机身份。已配对的主机不会重复添加。'),
    btn('返回列表', 'closeBox()') + btn('打开项目', 'project(1)', 'primary'),
  )
}
function linkBox(id, pick = '', tested = false) {
  const h = get(id),
    other = pick === 'other',
    relay = pick === 'Brelay',
    bad = pick === 'bad'
  const code = other ? 'D921' : pick.startsWith('B') ? '78D2' : h ? h.code : '907E'
  const ip = other
    ? 'other.example.test'
    : relay
      ? 'mini.example.test'
      : pick === 'Blan'
        ? s.changed
          ? '192.168.1.79:4321'
          : '192.168.1.26:4321'
        : h
          ? h.ip
          : 'design.example.test'
  const duplicate = s.list.find((x) => x.code === code && x.id !== id)
  const mismatch = h && (h.code !== code || (s.block === 'id' && id === 1 && h.ip === ip))
  const button = (label, k) => btn(label, `linkBox(${id},'${k}')`, k === pick ? 'primary' : '')
  const valid = tested && !bad && !mismatch && !duplicate
  modal(
    h ? '更新连接 · ' + esc(h.n) : '添加主机',
    h
      ? kv([
          ['原地址', h.ip],
          ['主机标识', '…' + h.code],
        ]) + linkForm()
      : pairDiagram('被控机复制链接', '本机测试并核对') + linkForm(),
    cancel +
      (tested
        ? valid
          ? btn(h ? '保存更新' : '确认添加', `storeLink(${id},'${code}','${ip}')`, 'primary')
          : duplicate && !mismatch
            ? btn('查看已有主机', `s.focus=${duplicate.id};render()`)
            : ''
        : btn('测试连接', `linkBox(${id},'${pick}',true)`, 'primary', '', !pick)),
  )
  function linkForm() {
    return `<p>仅使用可信电脑的登录链接。此处只接受模拟数据。</p><div class="actions">${button('粘贴演示链接', s.clip.startsWith('B') ? s.clip : id === 1 ? 'Blan' : id || get(1) ? 'sample' : 'Blan')}${button('另一台主机', 'other')}${button('无效链接', 'bad')}</div>
 ${pick ? tag(bad ? '无法识别链接' : ip + '　·　授权已隐藏') : ''}
 ${
   tested
     ? bad
       ? note('链接无效，请重新复制。没有保存任何更改。', true)
       : mismatch
         ? note('身份不一致，返回 …' + code + '。原记录和项目保持不变。', true)
         : duplicate
           ? note('已添加为「' + esc(duplicate.n) + '」，请更新已有连接。')
           : kv([
               ['主机', h ? esc(h.n) : code === '78D2' ? '工作室 Mac mini' : '设计室 Mac'],
               ['标识', '…' + code + (h ? '　·　与原主机一致' : '')],
               [
                 '入口',
                 ip.startsWith('192.') || ip.startsWith('10.')
                   ? '可信局域网 · HTTP 明文'
                   : '加密中转 · HTTPS',
               ],
               ['版本', 'CodexHost 0.37.1'],
             ]) + note('文件只读。登录链接拥有整机权限，开启 AI 对话后可执行命令。', true)
     : ''
 }
 ${!tested ? btn('模拟前往 B 获取链接', "goto('b','in')", 'demoLink') : ''}`
  }
}
function storeLink(id, code, ip) {
  const route = /^(192|10)\./.test(ip) ? '可信局域网' : '官方加密中转'
  if (!id) {
    id = code === '78D2' ? 1 : Math.max(3, ...s.list.map((x) => x.id)) + 1
    s.list.unshift(host(id, id === 1 ? '工作室 Mac mini' : '设计室 Mac', code, ip, route))
  }
  Object.assign(get(id), { ip, route, phase: 'online' })
  if (id === 1) {
    s.block = ''
    s.paired = true
    s.stage = 'ready'
    s.b[route === '可信局域网' ? 'lan' : 'relay'] = true
  }
  s.clip = ''
  s.focus = id
  render()
  tell('已保存，主机身份核对通过')
}
function reboot() {
  rev++
  s.stage = 'login'
  get(1).phase = s.block || 'retry'
  s.focus = 1
  s.queue = true
  s.code = false
  s.clip = ''
  goto('a', 'out')
}
function loginB() {
  if (s.b.auto) return startB()
  s.stage = 'manual'
  render()
  tell('B 已登录系统，自启未开启')
}
function startB() {
  if (!get(1)) return
  const l = s.b
  if (!cc && s.block) {
    s.stage = 'off'
    get(1).phase = s.block
    render()
    return
  }
  if (cc ? !l.share || !s.paired || l.external : !l.lan && !l.relay) {
    s.stage = 'off'
    get(1).phase = 'idle'
    render()
    tell('B 上的服务尚不可用，请到 B 检查')
    return
  }
  if (!cc && s.changed && get(1).ip === '192.168.1.26:4321') {
    s.stage = 'ready'
    get(1).phase = 'ip'
    render()
    return
  }
  const token = ++rev
  s.stage = 'sync'
  get(1).phase = 'sync'
  render()
  setTimeout(() => {
    if (token !== rev || !get(1) || s.stage !== 'sync') return
    s.stage = 'done'
    get(1).phase = 'online'
    if (isA() && !dlg.open) {
      render()
      tell(s.opened ? '已重新连接到原主机，项目已刷新' : '主机已上线')
    }
  }, 1550)
}
function fault(v) {
  if (!v) return
  init()
  if (v === 'unknown') {
    s.b.unknown = true
    return goto('b', 'in')
  }
  if (v === 'external') {
    s.b.external = true
    return goto('b', 'in')
  }
  if (v === 'cloud' || v === 'logout') {
    s.connected = false
    s.login = v !== 'logout'
  } else if (v === 'newid') {
    get(1).phase = 'idle'
    s.list.push(host(4, '工作室 Mac mini', '98BA', '', ''))
    s.stage = 'off'
    s.paired = false
    s.newIdentity = true
  } else {
    get(1).phase = v
    if (v === 'auth' || v === 'id') s.block = v
    s.changed = v === 'ip' || v === 'id'
  }
  render()
}
function probe(i) {
  let h = get(i)
  if (!h || ['checking', 'sync', 'auth', 'id'].includes(h.phase)) return
  const prior = h.phase
  h.phase = 'checking'
  render()
  setTimeout(() => {
    if (h !== get(i) || h.phase !== 'checking') return
    h.phase = prior
    if (!isA() || dlg.open) return
    render()
    tell(h.phase === 'online' ? '主机在线' : '检查完成，原状态未改变')
  }, 850)
}
function checkAll() {
  if (cc && s.pending) return verifyCode()
  s.list.forEach((h) => probe(h.id))
}
function diagnose(id) {
  const h = get(id)
  modal(
    '连接排查 · ' + esc(h.n),
    kv([
      ['控制端', cc ? '远程服务已连接' : '当前网络可用'],
      ['检查对象', cc ? '配对 ID …' + h.code : h.ip],
    ]) +
      note(
        cc
          ? '若另一台电脑刚重启，请确认已登录系统，Studio 正在运行且托管已开启。自行管理的 Agent 需单独检查。'
          : '若另一台电脑刚重启，请确认已登录系统、CodexHost 正在运行，并检查原入口。地址变化时从原电脑复制新链接更新，保留原项目。',
      ) +
      '<p>控制端不能代替被控机登录或开启服务。</p>',
    (id === 1 && s.stage !== 'login'
      ? btn('模拟查看 B 的设置', "goto('b','in')", 'demoLink')
      : '') + btn('返回主机', 'closeBox()', 'primary'),
  )
}
function project(i) {
  const h = get(i)
  if (!h || !['online', 'partial'].includes(h.phase)) return
  const recovered = i === 1 && s.opened && s.stage === 'done'
  if (i === 1 && !s.opened) {
    s.opened = true
    s.stage = 'ready'
    render()
  }
  modal(
    esc(h.n) + ' · 远程项目',
    kv([
      ['Atlas', 'README.md 已刷新 · ' + (cc ? '文件可读写' : '只读')],
      ['Archive', h.phase === 'partial' ? '目录不可用，请核对外接盘' : '可访问'],
      ['会话', recovered ? '上一轮已中断，旧审批已失效。' : '最新记录已同步。'],
      ...(cc ? [['终端', recovered ? '原进程已结束，可新建终端。' : '可用']] : []),
    ]) +
      (recovered && s.queue
        ? note('有一条未发送消息「补充测试」。重新连接后仍暂停。', true) +
          btn('核对消息', 'reviewQueue()')
        : ''),
    (h.phase === 'partial'
      ? btn('模拟挂载后复查', `get(${i}).phase='online';render();project(${i})`)
      : '') + btn('返回设置', 'closeBox()', 'primary'),
  )
}
function reviewQueue() {
  modal(
    '在原会话中发送？',
    '补充测试' + note('本次发送会开始新一轮，已核对当前会话与权限。'),
    cancel + btn('确认发送', "s.queue=false;closeBox();tell('已模拟发送一次')", 'primary'),
  )
}
function rename(i) {
  modal(
    '修改本机备注',
    `<label>仅在本机 Studio 显示<input id="remark" maxlength="35" value="${esc(get(i).n)}"></label>`,
    cancel + btn('保存', `get(${i}).n=$('remark').value.trim()||get(${i}).n;render()`, 'primary'),
  )
}
function remove(i) {
  const h = get(i)
  modal(
    (cc ? '从账号移除' : '移除本机连接') + '？',
    kv([
      ['主机', esc(h.n) + '　…' + h.code],
      [
        '影响',
        i === 1 && s.opened ? '两个项目将断开，先检查未发送消息。' : '无法再通过这条记录连接。',
      ],
    ]) +
      note(
        cc
          ? '本账号的所有设备都将与此主机解绑，包括手机和其他电脑。其他账号不受影响。'
          : '只删除本机保存的连接。不会撤销对方的整机授权，也不会删除远端文件。',
        true,
      ),
    cancel + btn(cc ? '确认从账号移除' : '确认移除连接', `drop(${i})`, 'primary danger'),
  )
}
function drop(i) {
  s.list = s.list.filter((h) => h.id !== i)
  if (i === 1) {
    rev++
    s.paired = false
    s.opened = false
    s.stage = 'ready'
  }
  s.focus = s.list[0]?.id
  render()
}
function quota() {
  modal('运行时额度', '这里沿用运行时额度面板。额度读取失败不改变主机连接状态。')
}
init()
