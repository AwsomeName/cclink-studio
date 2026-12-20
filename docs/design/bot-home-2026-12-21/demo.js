;(() => {
  const $ = (s) => document.querySelector(s)
  const esc = (v) =>
    String(v ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  const paths = {
    plus: 'M12 5v14M5 12h14',
    list: 'M3 4h18v16H3zM9 4v16',
    bot: 'M4 7h16v12H4zM12 3v4M9 12v2m6-2v2M1 11v4m22-4v4',
    grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    file: 'M5 2h9l5 5v15H5zM14 2v6h5M8 12h8m-8 4h6',
    work: 'M4 6h16v15H4zM9 6V3h6v3M8 13l3 3 5-6',
    home: 'M2 11l10-9 10 9M5 9v12h14V9M10 21v-7h4v7',
    folder: 'M3 5h7l2 3h9v12H3z',
    clock: 'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M12 6v6l4 2',
    chat: 'M3 4h18v13H9l-6 4zM7 9h10M7 13h5',
    shield: 'M12 2l9 4v5q-1 8-9 11-8-3-9-11V6zM8 11l3 3 5-5',
    right: 'M9 5l7 7-7 7',
    send: 'M5 11l7-7 7 7M12 4v17',
    down: 'M5 9l7 7 7-7',
    check: 'M4 12l6 6L20 6',
    settings: 'M3 6h6m4 0h8M3 17h11m4 0h3M9 4h4v4H9zM14 15h4v4h-4z',
    box: 'M3 6l9-4 9 4v12l-9 4-9-4zM3 6l9 5 9-5M12 11v11',
    globe: 'M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
  }
  const icon = (k) =>
    `<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[k]}"/></svg>`
  const btn = (a, t, c = 'flat', extra = '') =>
    `<button class="${c}" data-act="${a}" ${extra}>${t}</button>`
  const link = (a, t) => btn(a, t, 'link')
  const opts = (items, v) =>
    items.map((t) => `<option ${t === v ? 'selected' : ''}>${esc(t)}</option>`).join('')
  const sel = (id, items, v, extra = '') => `<select id="${id}" ${extra}>${opts(items, v)}</select>`
  const field = (t, k, v, n = 40) =>
    `<label class="field">${t}<input id="${k}" value="${esc(v)}" maxlength="${n}"></label>`
  const area = (t, k, v, n = 300) =>
    `<label class="field">${t}<textarea id="${k}" maxlength="${n}">${esc(v)}</textarea></label>`
  const row = (label, hint, controls = '') =>
    `<div class="entry"><div class="grow"><b>${label}</b><small>${hint}</small></div>${controls}</div>`
  const av = (b, big = false) =>
    `<span class="avatar ${b.color} ${big ? 'big' : ''}">${esc(b.glyph)}</span>`
  const dot = '<span class="dot"></span>'
  const levels = ['完全访问', 'Bot 代批', '写入时确认', '逐项确认']
  const risks = [
    '命令在你的登录 shell 运行，可联网、删除和访问项目外文件。命令和项目内写入免逐次确认。',
    '写入交给独立 AI 审核，严格模式等仍按 Studio 要求确认。',
    '写入逐次确认，读取沿用 Studio 策略。',
    '每个需要权限的动作都询问你。',
  ]
  const def = {
    engine: 'Codex',
    plan: 'Claude Code',
    backup: 'Codex',
    fixed: '否',
    research: 'Codex',
    spare: 'Claude Code',
    pin: '否',
    limit: 20,
    github: '是',
    docs: '是',
    third: '否',
    folder: '',
    badge: '是',
  }
  const make = (id, name, glyph, color, duty = '', level = levels[0]) => ({
    id,
    name,
    glyph,
    color,
    duty,
    level,
    role: '未绑定',
    memo: [],
    history: [],
    custom: {},
    desc: '',
    live: 'Codex',
  })
  const bots = [
    make(1, '小研', '研', '', '比对光学方案，整理有出处的选型建议。', levels[2]),
    make(2, '小舟', '舟', 'teal', '跟踪供应商和打样进度。', levels[1]),
    make(3, '小禾', '禾', 'violet', '归档结构测试资料。', levels[3]),
  ]
  Object.assign(bots[0], {
    role: '研究员 · v2',
    desc: '先列出结论和依据，再对比测量条件。对缺少原始数据的说法标明“待核实”。',
    memo: ['引用参数时标注测试条件和资料版本。', '对比表使用公制单位。'],
    custom: { limit: 30 },
    suggest: '以后都按可见光和近红外两个波段列出结果。',
    history: [
      [1, '上次的实测数据够做选型吗？'],
      [0, '镜片 A 和 B 的测试波段不同。我把测量条件列进了方案，等你确认后再查原始记录。'],
    ],
  })
  const states = ['等你确认方案', '进行中', '已暂停', '已交付', '已关闭']
  function task(id, bid, title, state, info, time, limit = 20) {
    return { id, bid, title, state, info, time, limit, goal: info, rev: 1 }
  }
  const jobs = [
    task(
      1,
      1,
      '镜片透过率对比',
      0,
      '按同一波段比较 A、B 两款镜片，列出测试条件和出处。',
      '10:42',
      20,
    ),
    task(2, 1, '衍射光波导选型', 1, '已核对 3 份规格书，正在查找视场角的测量条件。', '10:28'),
    task(3, 1, '镜腿温升调研', 2, '缺少第二轮温升记录，已手动暂停。', '昨天'),
    task(4, 1, '微显示屏亮度测试', 3, '亮度测试报告.md · 6 条引用已核对', '周五'),
    task(5, 1, '光机重量与功耗对比', 3, '功耗对比表.md · 缺 1 项可选数据', '周三'),
    task(6, 2, '镜架打样周期', 0, '核对两家供应商的打样周期和起订量。', '09:12'),
    task(7, 3, '铰链疲劳测试', 3, '测试记录.md · 引用已核对', '昨天'),
  ]
  const bot = (id) => bots.find((b) => b.id == id),
    mine = (b) => jobs.filter((j) => j.bid === b.id)
  const value = (b, k) => b?.custom[k] ?? def[k],
    waits = (b) => mine(b).filter((j) => j.state === 0)
  const active = () => bots.filter((b) => !b.deleted),
    enabled = () => active().filter((b) => !b.off)
  const status = (b) =>
    b.off
      ? '已停用'
      : waits(b).length
        ? '待决'
        : mine(b).some((j) => j.state === 1)
          ? '忙碌中'
          : mine(b).some((j) => j.state === 2)
            ? '已暂停'
            : '空闲'
  const stateColor = (b) => (b.off ? 'muted' : waits(b).length ? 'gold' : 'green')
  const count = () => active().reduce((a, b) => a + (b.quiet ? 0 : waits(b).length), 0)
  let current = 1,
    desk = 1,
    job = null,
    page = 'home',
    section = '工作看板',
    cat = '身份与职责',
    filter = '全部',
    left = 'Bot',
    showL = true,
    showR = true,
    full = false,
    fail = false,
    remote = false,
    all = false,
    createLevel = levels[0],
    timer
  const drafts = {},
    settingsDrafts = {},
    texts = {},
    tabs = [1],
    opened = []
  const textKey = (k) => (page === 'global' ? 'global' : current) + '/' + k
  const dialog = $('dialog'),
    narrow = () => innerWidth <= 640
  const project = () => (remote ? '远程项目' : '轻量眼镜')
  function toast(s) {
    $('#toast').textContent = s
    $('#toast').className = 'show'
    clearTimeout(timer)
    timer = setTimeout(() => ($('#toast').className = ''), 3100)
  }
  function modal(title, body) {
    dialog.innerHTML = `<div class="row"><h2 class="grow">${title}</h2>${btn('close', '✕', 'flat', 'aria-label="关闭"')}</div>${body}`
    if (!dialog.open) dialog.showModal()
  }
  function home(id, sec = '工作看板', group = '身份与职责') {
    current = +id
    page = 'home'
    section = sec
    cat = group
    job = null
    filter = '全部'
    if (!tabs.includes(current)) tabs.push(current)
    if (narrow()) {
      showL = false
      showR = false
    }
  }
  function chat(id) {
    desk = +id
    showR = true
    all = false
  }
  function openJob(id) {
    job = jobs.find((j) => j.id == id)
    page = 'job'
    current = job.bid
    if (!opened.includes(job.id)) opened.push(job.id)
    if (!bot(current).deleted) chat(current)
    if (narrow()) {
      showL = false
      showR = false
    }
  }
  function top() {
    $('#top').innerHTML =
      btn('left', icon('list'), 'flat', 'aria-label="展开或收起左栏"') +
      `<span class="project">${project()}</span><i></i><div class="group">${btn('bots', icon('list'), showL && left === 'Bot' ? 'on' : '', 'aria-label="本项目 Bot 列表"')}${btn('right', icon('bot') + ' Bot ' + (!showR && def.badge === '是' && count() ? count() : ''), showR ? 'on' : '', 'aria-label="Bot 面板"')}${btn('quick', icon('plus'), '', 'aria-label="新建 Bot" title="新建 Bot · 完全访问"')}</div><span class="wide muted">　☷　 对话　＋　 │　 微信　</span>${btn('global', icon('settings') + ' 设置')}<span class="wide muted">　CCLink 登录 / 注册</span>`
    $('#layout').className = (showL ? '' : 'hideL ') + (showR ? '' : 'hideR')
  }
  function sidebar() {
    const list = active()
      .map(
        (b) =>
          `<div class="contact ${desk === b.id && showR ? 'on' : ''}">${btn('chat:' + b.id, av(b) + `<span class="grow"><b class="cut">${esc(b.name)}</b><small class="cut">${b.quiet ? '免打扰' : status(b) === '待决' ? '<span class="gold">' + dot + '</span>' + waits(b).length + ' 件待决' : status(b)}</small></span>`)}${btn('home:' + b.id, '主页', 'flat', `aria-label="${esc(b.name)}主页"`)}</div>`,
      )
      .join('')
    $('#left').innerHTML = `<div class="nav">${[
      '首页',
      '应用',
      '后台',
      '进度',
      '交办',
      'Bot',
      '文件',
      '浏览器',
    ]
      .map((t, n) => {
        const val = icon(['home', 'grid', 'box', 'clock', 'work', 'bot', 'folder', 'globe'][n]) + t
        return [4, 5].includes(n)
          ? btn('nav:' + t, val, t === left ? 'on' : '')
          : '<span>' + val + '</span>'
      })
      .join('')}</div>
 <div class="listhead muted">工作模式　⌄<i></i>更多</div>
 <div class="listhead"><b>${left === 'Bot' ? '本项目 Bot' : '本项目交办'}</b> <small>${left === 'Bot' ? active().length : jobs.length}</small><i></i>${btn(left === 'Bot' ? 'quick' : 'new', icon('plus'), 'flat', 'aria-label="新建"')}</div>
 <div class="scroll">${remote ? '<p class="empty">远程项目暂不支持本机 Bot。</p>' : left === 'Bot' ? list || '<p class="empty">这个项目还没有 Bot</p>' : jobs.map((j) => btn('job:' + j.id, `<span class="grow"><b class="cut">${esc(j.title)}</b><small class="cut">${esc(bot(j.bid).name)} · ${states[j.state]}</small></span>`, 'task ' + (job === j ? 'selected' : ''))).join('')}</div>
 <div class="bottom">${btn('new', icon('work') + '交办一件事', 'flat', enabled().length ? '' : 'disabled')}<div class="row">${btn('quick', icon('plus') + '新建 Bot', 'grow', remote ? 'disabled' : '')}${btn('create', icon('down'), '', 'aria-label="填写资料创建" ' + (remote ? 'disabled' : ''))}</div><small>快速新建 · 完全访问</small>${btn('bin', '已删除 Bot　' + bots.filter((b) => b.deleted).length)}${btn('global', icon('settings') + 'Bot 全局默认 ↗')}</div>`
  }
  function tabbar() {
    $('#tabs').innerHTML =
      tabs
        .filter((id) => !bot(id).deleted)
        .map((id) =>
          btn(
            'home:' + id,
            icon('bot') + '<span class="cut">' + esc(bot(id).name) + '</span>',
            current === id && page === 'home' ? 'on' : '',
          ),
        )
        .join('') +
      opened
        .map((id) =>
          btn(
            'job:' + id,
            icon('work') +
              '<span class="cut">' +
              esc(jobs.find((j) => j.id === id).title) +
              '</span>',
            job?.id === id ? 'on' : '',
          ),
        )
        .join('') +
      (page === 'global' ? btn('global', '设置 · Bot 全局默认', 'on') : '')
  }

  function board(b) {
    const rows = mine(b),
      groups = [
        ['进行中', [0, 1]],
        ['已暂停', [2]],
        ['最近交付', [3]],
        ['已关闭', [4]],
      ]
    return (
      `<div class="tools">${['全部', ...groups.filter((g) => g[1].some((n) => rows.some((j) => j.state === n))).map((g) => g[0])].map((t) => btn('filter:' + t, t, filter === t ? 'flat on' : 'flat')).join('')}<i></i><small>共 ${rows.length} 件</small></div>` +
      (rows.length
        ? groups
            .map(([title, types]) => {
              const group = rows
                .filter((j) => types.includes(j.state))
                .sort((a, c) => a.state - c.state)
              if (!group.length || (filter !== '全部' && filter !== title)) return ''
              return `<h3 class="block">${title}　<small>${group.length}</small></h3><div class="box">${group.map((j) => btn('job:' + j.id, `<span class="status ${['gold', 'blue', 'muted', 'green', 'muted'][j.state]}">${['等你确认', '执行中', '已暂停', '已交付', '已关闭'][j.state]}</span><span class="grow"><strong>${esc(j.title)}</strong><small>${esc(j.info)}</small></span><time class="muted">${j.time}</time>${icon('right')}`, 'task')).join('')}</div>`
            })
            .join('')
        : '<p class="empty">还没有交办。可以先问个问题，或派一件需要跟踪结果的调研。</p>')
    )
  }
  function detail(b) {
    return `<div class="hero row">${av(b, true)}<div class="grow"><div class="row"><h1 class="cut">${esc(b.name)}</h1><span class="status ${stateColor(b)}">${dot + status(b)}</span><small class="cut">${esc(b.role)}</small></div><p class="cut muted">${esc(b.duty) || link('cat:身份与职责', '补充一句职责')}</p></div><div class="acts">${btn('chat:' + b.id, icon('chat') + '聊天', '')}${btn('new:' + b.id, icon('plus') + '派活', 'primary', b.off ? 'disabled' : '')}</div></div>
 <div class="row meta"><span>${icon('folder')}　轻量眼镜 · 已核验</span>${link('cat:权限', icon('shield') + (full ? '全局完全访问' : b.level))}${link('cat:记忆', '记忆 ' + b.memo.length)}${link('cat:运行方式', '主聊天 · ' + b.live)}${link('cat:交办默认', '新交办 · 联网 ' + value(b, 'limit') + ' 次')}${b.quiet ? '免打扰' : ''}</div>
 <nav>${['工作看板', '设置', '管理'].map((t) => btn('sec:' + t, t, section === t ? 'on' : '')).join('')}</nav>
 ${b.off ? '<div class="note warn">已停用，不能新派工作。' + link('toggle', '恢复启用') + '</div>' : ''}
 ${section === '工作看板' ? board(b) : section === '设置' ? config(b) : manage(b)}`
  }
  const fields = {
    engine: ['主聊天', ['Codex', 'Claude Code']],
    plan: ['统筹首选'],
    backup: ['统筹备选'],
    fixed: ['统筹只用首选'],
    research: ['检索取证首选'],
    spare: ['检索取证备选'],
    pin: ['取证只用首选'],
    limit: ['联网上限（次）'],
    github: ['官方 GitHub 仓库'],
    docs: ['官方文档站'],
    third: ['论文与第三方博客'],
    folder: ['建议写入的项目子目录'],
    badge: ['收起 Bot 面板后显示顶栏数量'],
  }
  const engines = ['Codex', 'Claude Code', 'agy'],
    yesno = ['是', '否']
  function preferences(b, keys) {
    return (
      '<div class="box">' +
      keys
        .map((k) => {
          const own = b && k in b.custom,
            v = value(b, k),
            choices =
              fields[k][1] ||
              (['plan', 'research'].includes(k)
                ? engines
                : ['backup', 'spare'].includes(k)
                  ? ['无', ...engines]
                  : yesno)
          const hint = !b
            ? '全局默认'
            : own
              ? '仅此 Bot · 默认 ' + esc(def[k] || '无')
              : k === 'folder'
                ? '仅预填建议，每行一个相对子目录'
                : '跟随全局 · ' + esc(def[k])
          const control =
            k === 'limit'
              ? `<input aria-label="联网上限" id="limit" type="number" min="1" max="200" style="width:78px" value="${esc(texts[textKey(k)] ?? v)}">${btn('pref:limit', '保存', '')}`
              : k === 'folder'
                ? `<textarea aria-label="建议写入的子目录" id="folder">${esc(texts[textKey(k)] ?? v)}</textarea>${btn('pref:folder', '保存', '')}`
                : sel(k, choices, v, `aria-label="${fields[k][0]}" data-pref="${k}"`)
          return row(fields[k][0], hint, control + (own ? link('inherit:' + k, '恢复默认') : ''))
        })
        .join('') +
      '</div>'
    )
  }
  function runtime(b) {
    return `<h3 class="block">新会话使用的运行时</h3><p class="muted">当前会话继续使用原运行时。单件交办指定后固定使用指定项，只用首选时不可用就暂停。继承的备选与首选相同时只试一次。agy 仅支持纯文本交办，不能用于主聊天。</p>${preferences(b, ['engine', 'plan', 'backup', 'fixed', 'research', 'spare', 'pin'])}
 <small>仅本机可选。CodexHost 等远程算力位缺少所需的 Studio 工具。</small>`
  }
  function defaults(b) {
    return `<h3 class="block">新调研的方案草稿</h3><p class="muted">只预填新交办，原有方案保持不变。登记目录和填写建议均不授予权限。联网搜索和读取各计 1 次，上限为 1–200 次。</p>${preferences(b, ['limit', 'github', 'docs', 'third', ...(b ? ['folder'] : [])])}`
  }
  function identity(b) {
    return `<div class="row block"><h3>身份与职责</h3><i></i>${btn('profile', '编辑资料', '')}</div><div class="box">${row(esc(b.name), esc(b.duty) || '暂未填写', av(b))}${row('角色模板', esc(b.role) + ' · 切换保留记忆和交办')}${row('所在项目', '轻量眼镜 · 已核验，创建后固定')}</div>
 <h3 class="block">工作说明 <small>描述.md</small></h3><p class="muted">写下工作方法、常用格式和交付要求。仅用于后续对话和任务，不改变权限。</p>
 <textarea style="width:100%;min-height:122px" id="desc" aria-label="工作说明">${esc(settingsDrafts[b.id] ?? b.desc)}</textarea>
 <div class="acts"><small id="dirty">${settingsDrafts[b.id] != null ? '有未保存的修改' : '已与本地文件同步'}</small><i></i>${btn('discard', '还原')}${btn('saveDesc', '保存说明', 'primary')}</div>`
  }
  function permissions(b) {
    return `<div class="note ${full || b.level === levels[0] ? 'warn' : ''}"><b>${full ? '实际生效 · Studio 全局完全访问' : '当前生效 · ' + b.level}</b><p>${full ? '已保存「' + b.level + '」暂不生效。全局模式允许项目外读写、命令、联网和删除，也覆盖外来内容确认和追加联网确认。切回后恢复原设置。' : risks[levels.indexOf(b.level)]}</p>${full ? link('where', '查看全局权限位置 ↗') : '权限变更在运行空闲后应用。'}</div>
 <div class="row block"><h3>此 Bot 的权限</h3><i></i>${btn('ask', '降到逐项确认', 'compact', full || b.level === levels[3] ? 'disabled' : '')}</div><div class="box">${levels.map((l, n) => `<label class="choice"><input type="radio" name="level" value="${n}" ${b.level === l ? 'checked' : ''} ${full ? 'disabled' : ''}><span>${l}<small>${risks[n]}</small></span></label>`).join('')}</div>
 <div class="box">${row('读过外来内容后逐项确认', '本轮后续写入和命令均要单独确认。', btn('external', b.external ? '已开启' : '已关闭', '', full ? 'disabled' : ''))}</div>
 <small>付款、验证码、账号权限和未经授权的对外提交仍受保护。完全访问下的命令可以越过项目目录，不能依赖路径检查防止误删。</small>`
  }
  function config(b) {
    const groups = ['身份与职责', '权限', '记忆', '运行方式', '交办默认', '提醒']
    return (
      `<div class="tools">${groups.map((t) => btn('cat:' + t, t, t === cat ? 'flat on' : 'flat')).join('')}</div>` +
      {
        身份与职责: () => identity(b),
        权限: () => permissions(b),
        记忆: () => `<h3 class="block">已生效 · ${b.memo.length}</h3><small>只用于 ${esc(b.name)} 的后续工作，改派时不会转给其他 Bot。</small>
 ${b.suggest ? '<p>' + link('suggest', '在右栏查看 1 条记忆建议 →') + '</p>' : ''}
 <div class="box">${b.memo.map((m, n) => row(esc(m), '规则', btn('revoke:' + n, '撤销'))).join('') || row('暂无记忆', '可以手动添加一条规则。')}</div>${area('手动新增规则', 'rule', texts[textKey('rule')] || '')}${btn('rule', '确认新增并生效', 'primary')}`,
        运行方式: () =>
          `<div class="note">主聊天正在使用 ${b.live}。更改默认值后，新开会话才能切换。${link('segment', '新开会话并保留历史')}</div>${runtime(b)}`,
        交办默认: () => defaults(b),
        提醒: () =>
          `<div class="box">${row('免打扰', '保留主聊天中的待决，关闭项目提醒。', btn('quiet', b.quiet ? '已开启' : '已关闭', ''))}${row('全局顶栏计数', def.badge === '是' ? '面板收起时显示' : '已关闭', link('global', '全局默认 ↗'))}</div>`,
      }[cat]() +
      `<div class="acts"><small>此页的更改只影响 ${esc(b.name)}</small><i></i>${link('global', 'Bot 全局默认 ↗')}</div>`
    )
  }
  function manage(b) {
    const open = mine(b).filter((j) => j.state < 3)
    return `<h3>交办与启停</h3><div class="box">${row('名下交办', open.length + ' 件未完成。暂停现有交办后仍可接新工作。', btn('pauseAll', '全部暂停', '', !b.off && open.some((j) => j.state !== 2) ? '' : 'disabled') + btn('resumeAll', '恢复手动暂停项', '', !b.off && open.some((j) => j.state === 2) ? '' : 'disabled'))}${row(b.off ? '已停用' : '已启用', '停用后不再接单，恢复启用后请检查各件进度。', btn('toggle', b.off ? '恢复启用' : '停用', ''))}</div>
 <h3 class="block">诊断与审计</h3><div class="box">${row('项目目录', '轻量眼镜 · 已核验')}${row('命令隔离', full || b.level === levels[0] ? '完全访问 · 命令直接使用登录 shell' : 'macOS 沙箱可启动 · 实际隔离按每轮核验')}${row('自动放行记录', '按交办检查，诊断不含聊天或报告正文。', btn('audit', '查看记录', ''))}</div>
 <h3 class="block danger">删除 Bot</h3><div class="box">${row('移至已删除', '先处理未完成交办。聊天归档只读，30 天内可恢复。', btn('delete', '检查并删除…', 'danger'))}</div>`
  }
  function globalPage() {
    return `<div class="row"><h2>设置 / Bot 全局默认</h2><i></i>${btn('back', '返回项目', '')}</div>
 <div class="note">作用于所有项目中跟随默认的 Bot。单个 Bot 已自定义的值不会改变。</div>
 ${preferences(null, ['badge'])}
 <h3 class="block">常用参考目录与取证通道</h3><div class="box">${row('参考目录 · 规格书', '仅登记为候选，按具体交办核对读取授权。')}${row('公开网页 · GitHub · 本地文件', '演示状态 · 通道可用，网页取证计入用量')}</div>
 ${runtime(null) + defaults(null)}${link('bin', '查看已删除 Bot')}`
  }
  function affair(j) {
    const b = bot(j.bid)
    return `<div class="row"><span class="muted">交办 / 调研</span><i></i>${b.deleted ? '已归档' : link('home:' + j.bid, esc(b.name) + '主页')}</div><h1>${esc(j.title)}</h1>
 <div class="acts">${av(b)}<b>${esc(b.name)}</b><span class="tag">${states[j.state]}</span><i></i>${j.state < 3 ? btn('assign', '改派…', '') + btn('pause', j.state === 2 ? '继续' : '暂停', '', b.off ? 'disabled' : '') : ''}</div>
 <div class="note">${j.state === 0 ? '方案 v' + j.rev + ' 尚未生效。' + link('focus', '到右栏查看 →') : esc(j.info)}</div>
 ${j.state === 3 ? `<h2>交付物</h2><div class="box">${row(esc(j.info), '文件已保存 · 演示数据', btn('report', '打开报告', 'primary'))}</div>` : ''}
 <div class="row block"><h2>方案 v${j.rev}</h2><i></i>${j.state === 0 ? btn('editJob', '修改方案', '') : ''}</div><p>${esc(j.goal)}</p>
 <div class="box">${row('验收要求', '列出数据来源、测试条件和未验证项。')}${row('读取范围', esc(j.sources || '项目内已选资料、公开规格书') + ' · 联网上限 ' + j.limit + ' 次')}${row('写入范围', '仅交办目录。对外发送须单独授权。')}${j.suggestion ? row('子目录建议', esc(j.suggestion) + ' · 未授权') : ''}</div>
 <h3 class="block">证据与进度</h3>
 <p>${j.state === 0 ? '尚未开始取证。' : j.state === 3 ? '已保留证据原文和引用位置，可在报告中逐条核对。' : esc(j.info)}</p>
 ${j.state === 1 ? '<div class="acts">' + btn('deliver', '模拟收到核验通过的报告', 'compact') + '</div>' : ''}`
  }
  const target = () => (job && job.bid === desk ? job : null)
  const draftKey = () => desk + '/' + (target()?.id || 'desk')
  function panel() {
    const b = bot(desk)
    if (!b || b.deleted || remote) {
      $('#right').innerHTML = '<p class="empty">请从左栏选择本项目的 Bot。</p>'
      return
    }
    const j = target(),
      asks = all || !j ? waits(b) : waits(b).filter((x) => x === j)
    $('#right').innerHTML =
      `<div class="rail">${av(b)}<div class="grow"><b class="cut">${esc(b.name)}</b><small>${status(b)} · 轻量眼镜</small></div>${btn('home:' + b.id, '主页', '')}${btn('more', '•••', 'flat', 'aria-label="主聊天菜单"')}</div>
 <div class="scroll chat">
 ${current && current !== desk && ['job', 'home'].includes(page) ? `<div class="note warn">这里正与 ${esc(b.name)} 聊天，中栏是 ${esc(bot(current).name)} 的${job ? '交办' : '主页'}。${bot(current).deleted ? '' : link('chat:' + current, '切到 ' + esc(bot(current).name))}</div>` : ''}
 <div class="row"><small class="grow cut">${j ? '交办 · ' + esc(j.title) : '主聊天'}</small>${j ? link('all', all ? '仅当前交办' : '全部待决 · ' + waits(b).length) : '<small>待决 · ' + asks.length + '</small>'}</div>
 ${asks.map((x) => `<div class="request"><small class="gold">${dot}确认方案 · v${x.rev}</small><h3 style="margin:7px 0">${esc(x.title)}</h3><p>${esc(x.goal)}</p><p class="muted">${esc(x.sources || '项目内已选资料、公开规格书')} · 联网最多 ${x.limit} 次<br>写入交办目录 · 不对外发送</p><div class="acts">${btn('approve:' + x.id, '确认方案并开始', 'primary', b.off ? 'disabled' : '')}${link('job:' + x.id, '查看方案 ↗')}</div></div>`).join('')}
 ${b.suggest && (!j || all) ? `<div class="card"><b>要记住这个习惯吗？</b><p>${esc(b.suggest)}</p><small>来自主聊天 · 确认后用于后续工作</small><div class="acts">${btn('remember', '记住', 'compact')}${btn('forget', '不记')}</div></div>` : ''}
 ${b.history.map(([mine, t]) => (mine ? `<div class="msg mine">${esc(t)}</div>` : `<div class="msg"><b class="blue">${esc(b.name)}</b><p>${esc(t)}</p></div>`)).join('') || '<p class="empty">在这里聊想法。要持续跟踪结果，可以从主页派活。</p>'}
 </div>
 <div class="composer">${j ? '<small class="blue cut">↳ ' + esc(j.title) + '</small>' : ''}<textarea id="message" placeholder="${b.off ? '已停用' : '给' + esc(b.name) + '发消息…'}" aria-label="消息草稿" ${b.off ? 'disabled' : ''}>${esc(drafts[draftKey()])}</textarea>
 <div class="row"><small>${b.live} · ${full ? '全局完全访问' : b.level}</small><i></i>${btn('send', icon('send'), 'primary', 'aria-label="发送模拟消息" ' + (b.off ? 'disabled' : ''))}</div></div>`
  }
  function render(keep = false) {
    const y = $('#content').scrollTop
    top()
    sidebar()
    tabbar()
    panel()
    const body =
      page === 'global'
        ? globalPage()
        : page === 'job'
          ? affair(job)
          : page === 'home' && bot(current) && !bot(current).deleted
            ? detail(bot(current))
            : `<div class="empty"><h2>${remote ? '远程项目暂不支持本机 Bot' : '本项目 Bot'}</h2><p>${remote ? 'Bot 需要本机项目目录，请切回本地项目。' : '从左栏选择 Bot 的主页，或新建一个 Bot。'}</p>${remote ? '' : btn('quick', '＋ 新建 Bot', 'primary')}</div>`
    $('#content').innerHTML = '<div class="wrap">' + body + '</div>'
    $('#content').scrollTop = keep ? y : 0
  }
  function chooseBot(list, id) {
    return `<label class="field">负责人 · 轻量眼镜<select id="recipient">${list.map((b) => `<option value="${b.id}" ${id == b.id ? 'selected' : ''}>${esc(b.name)} · ${full ? '全局完全访问' : b.level}</option>`).join('')}</select></label>`
  }
  function profileForm(b) {
    modal(
      b ? '编辑资料' : '填写资料创建',
      field('名字', 'name', b?.name || '') +
        field('头像文字', 'glyph', b?.glyph || '', 2) +
        field('一句话职责', 'duty', b?.duty, 300) +
        `<label class="field">角色模板${sel('role', ['未绑定', '研究员 · v2', '资料员 · v1'], b?.role)}</label>${b ? '' : `<label class="field">权限${sel('creation', levels, createLevel)}</label><p class="gold">完全访问允许命令联网、读写项目外文件和删除。${full ? '当前全局完全访问会覆盖所选档位。' : ''}</p>`}<div class="acts">${btn(b ? 'update' : 'createNow', b ? '保存资料' : '创建并打开主页', 'primary')}<small>仅属轻量眼镜</small></div>`,
    )
  }
  function saveFail() {
    if (!fail) return false
    fail = false
    $('#scene').value = full ? 'full' : 'norm'
    const msg = '模拟保存失败，原值未变。已保留输入，请重试。'
    if (dialog.open) {
      dialog.insertAdjacentHTML('beforeend', '<p class="danger">' + msg + '</p>')
    } else toast(msg)
    return true
  }
  function created(b) {
    bots.push(b)
    home(b.id)
    chat(b.id)
    left = 'Bot'
    showL = true
    toast('已新建 ' + b.name + '，可在主页完善资料')
  }
  function pause(j, reason = '手动') {
    if (j.state >= 2) return
    j.previous = [j.state, j.info]
    j.state = 2
    j.reason = reason
    j.info = reason + '暂停 · 保留已有记录'
  }
  function resume(j) {
    if (j.state !== 2) return
    ;[j.state, j.info] = j.previous || [1, '继续核对第二轮温升记录。']
    j.reason = null
  }
  function checkDelete(b) {
    const pending = mine(b).filter((j) => j.state < 3),
      others = enabled().filter((x) => x !== b)
    modal(
      '删除「' + esc(b.name) + '」',
      pending.length
        ? `<p>还有 ${pending.length} 件未完成交办。先移交或逐件关闭，处理完再确认删除。</p>${others.length ? chooseBot(others) : '<p>本项目没有其他启用的 Bot。</p>'}<p class="muted">改派保留交办记录和产物，停止原执行，不传递私人记忆。接手后按新负责人的权限继续。</p>
 <div class="box">${pending.map((j) => row(esc(j.title), states[j.state], (others.length ? link('move:' + j.id, '改派') : '') + btn('stop:' + j.id, '关闭', 'danger'))).join('')}</div>${others.length ? btn('move:all', '全部改派', 'primary') : ''}`
        : `<p>主聊天将归档只读，历史交办保留署名。描述与记忆在 30 天内可恢复。</p><div class="acts">${btn('destroy', '确认删除 Bot', 'danger')}${btn('close', '取消')}</div>`,
    )
  }
  function changePref(k, inherit = false) {
    const b = page === 'global' ? null : bot(current),
      input = $('#' + k)
    let v = input.value
    if (k === 'limit') {
      v = Number(v)
      if (!inherit && (!Number.isInteger(v) || v < 1 || v > 200))
        return toast('请输入 1 到 200 的整数')
    }
    if (
      k === 'folder' &&
      !inherit &&
      v.split('\n').some((s) => s.startsWith('/') || s.split('/').includes('..'))
    )
      return toast('请填写项目内相对路径')
    const other = { plan: 'backup', backup: 'plan', research: 'spare', spare: 'research' }[k]
    if (!inherit && other && v === value(b, other) && (!b || other in b.custom)) {
      input.value = value(b, k)
      return toast('首选和备选不能相同，请先调整另一项')
    }
    if (saveFail()) {
      if (input.tagName === 'SELECT') {
        input.value = value(b, k)
        toast('模拟保存失败，已恢复原选项。请重新选择。')
      }
      return
    }
    delete texts[textKey(k)]
    if (inherit) delete b.custom[k]
    else (b ? b.custom : def)[k] = v
    render(true)
    toast(inherit ? '已恢复默认' : b ? '已保存到 ' + b.name : '已保存到全局默认')
  }
  document.addEventListener('input', (e) => {
    if (['limit', 'folder', 'rule'].includes(e.target.id))
      texts[textKey(e.target.id)] = e.target.value
    if (e.target.id === 'message') drafts[draftKey()] = e.target.value
    if (e.target.id === 'desc') {
      settingsDrafts[current] = e.target.value
      $('#dirty').textContent = '有未保存的修改'
    }
  })
  document.addEventListener('change', (e) => {
    const el = e.target,
      b = bot(current)
    if (el.dataset.pref) changePref(el.dataset.pref)
    if (el.name === 'level') {
      const n = +el.value
      render(true)
      modal(
        '更改 ' + esc(b.name) + ' 的权限',
        `<p>${b.level} → ${levels[n]}</p><p class="gold">${risks[n]}</p><div class="acts">${btn('level:' + n, '确认更改', 'primary')}${btn('close', '取消')}</div>`,
      )
    }
    if (el.id === 'scene') {
      if (['remote', 'empty'].includes(el.value) || remote || !active().length) {
        location.href = location.pathname + '?scene=' + el.value
        return
      }
      fail = el.value === 'fail'
      full = el.value === 'full'
      if (!fail && b && !b.deleted) home(b.id, '设置', '权限')
      render(fail)
    }
  })

  document.addEventListener('click', (e) => {
    const action = e.target.closest('[data-act]')?.dataset.act
    if (!action) return
    const [a, id] = action.split(':'),
      b = bot(current),
      d = bot(desk),
      j = jobs.find((x) => x.id == id)
    const close = () => dialog.close(),
      recipient = () => bot($('#recipient').value)
    let keep = false
    switch (a) {
      case 'close':
        close()
        return
      case 'reset':
        location.href = location.pathname
        return
      case 'left':
        showL = !showL
        if (narrow()) showR = false
        break
      case 'bots':
      case 'nav':
        showL = a === 'nav' || !showL || left !== 'Bot' || (narrow() && showR)
        left = id || 'Bot'
        if (narrow()) showR = false
        break
      case 'right':
        showR = !showR
        if (narrow()) showL = false
        if (!desk && enabled()[0]) chat(enabled()[0].id)
        break
      case 'home':
        home(id)
        break
      case 'chat':
        chat(id)
        break
      case 'job':
        openJob(id)
        break
      case 'focus':
        chat(current)
        break
      case 'all':
        all = !all
        keep = true
        break
      case 'sec':
        section = id
        filter = '全部'
        break
      case 'cat':
        section = '设置'
        cat = id
        break
      case 'filter':
        filter = id
        keep = true
        break
      case 'global':
        page = 'global'
        job = null
        if (narrow()) showR = showL = false
        break
      case 'back':
        if (b && !b.deleted) home(current, '设置', cat)
        else page = 'empty'
        break
      case 'more':
        return modal(
          '主聊天 · ' + esc(d.name),
          `<div class="bottom">${btn('new:' + desk, '派活', '', d.off ? 'disabled' : '')}${btn('settings:' + desk, '设置')}${btn('global', 'Bot 全局默认 ↗')}</div>`,
        )
      case 'settings':
        home(id, '设置')
        break
      case 'create':
        return profileForm(null)
      case 'quick': {
        if (remote) return toast('远程项目无法创建本机 Bot')
        const name =
          ['小研', '小文', '小禾', '小舟', '小星'].find((n) => !bots.some((x) => x.name === n)) ||
          'Bot ' + (bots.length + 1)
        created(make(bots.length + 1, name, name.slice(-1), 'amber'))
        break
      }
      case 'profile':
        return profileForm(b)
      case 'update':
      case 'createNow': {
        const name = $('#name').value.trim()
        if (!name || /[\\/:*?"<>|]/.test(name) || ['.', '..'].includes(name)) {
          $('#name').setCustomValidity('请填写有效名字')
          $('#name').reportValidity()
          $('#name').oninput = () => $('#name').setCustomValidity('')
          return
        }
        if (saveFail()) return
        const obj = {
          name,
          glyph: $('#glyph').value.trim() || name.slice(0, 1),
          duty: $('#duty').value.trim(),
          role: $('#role').value,
        }
        if (a === 'update') Object.assign(b, obj)
        else
          created({
            ...make(bots.length + 1, name, obj.glyph, 'teal', '', $('#creation').value),
            ...obj,
          })
        break
      }
      case 'discard':
        delete settingsDrafts[current]
        keep = true
        break
      case 'saveDesc':
        if (saveFail()) return
        b.desc = $('#desc').value
        delete settingsDrafts[current]
        keep = true
        toast('已保存，后续对话和任务使用新说明')
        break
      case 'where':
        return modal(
          'Studio 权限模式',
          '<p>全局完全访问由 Studio 权限选择器控制。原型可在底栏切换到「日常工作」查看恢复效果。</p>',
        )
      case 'level':
      case 'ask':
        if (full || saveFail()) return
        b.level = levels[id ?? 3]
        toast('已模拟在空闲时应用权限')
        break
      case 'quiet':
      case 'external':
        if (saveFail()) return
        b[a] = !b[a]
        keep = true
        break
      case 'rule':
        if (!$('#rule').value.trim()) return toast('请先输入规则')
        if (saveFail()) return
        b.memo.push($('#rule').value.trim())
        delete texts[textKey('rule')]
        keep = true
        break
      case 'revoke':
        b.memo.splice(+id, 1)
        keep = true
        break
      case 'suggest':
        chat(current)
        all = true
        break
      case 'remember':
      case 'forget':
        if (a === 'remember') d.memo.push(d.suggest)
        d.suggest = ''
        keep = true
        break
      case 'pref':
      case 'inherit':
        return changePref(id, a === 'inherit')
      case 'segment':
        b.live = value(b, 'engine')
        chat(current)
        toast('已模拟新开会话，历史保留')
        break
      case 'new': {
        if (!enabled().length) return toast('请先启用或新建 Bot')
        return modal(
          '交办一件事',
          chooseBot(enabled(), id) +
            field('调研主题', 'title', '', 80) +
            area('希望拿到什么结果？', 'goal', '') +
            '<p class="muted">目前只演示调研。创建后先核对方案，在右栏确认才开始。agy 仅支持纯文本交办。</p><div class="acts">' +
            btn('start', '生成方案草稿', 'primary') +
            '</div>',
        )
      }
      case 'start': {
        const r = recipient(),
          title = $('#title').value.trim(),
          goal = $('#goal').value.trim()
        if (!goal || !title) {
          const el = !title ? $('#title') : $('#goal')
          el.required = true
          el.value = ''
          el.reportValidity()
          return
        }
        const x = task(jobs.length + 1, r.id, title, 0, goal, '刚刚', value(r, 'limit'))
        x.sources =
          ['github', 'docs', 'third']
            .filter((k) => value(r, k) === '是')
            .map((k) => fields[k][0])
            .join('、') || '未选择外部来源'
        x.suggestion = value(r, 'folder')
        jobs.push(x)
        openJob(x.id)
        left = '交办'
        break
      }
      case 'editJob':
        return modal(
          '修改方案',
          area('预期结果', 'goal', job.goal) + btn('revision', '更新草稿', 'primary'),
        )
      case 'revision':
        if (!$('#goal').value.trim()) return
        job.info = job.goal = $('#goal').value.trim()
        job.rev++
        break
      case 'approve':
        if (j.bid !== desk || j.state !== 0 || d.off) return
        j.state = 1
        j.info = '已确认方案 v' + j.rev + '，开始核对资料。'
        d.history.push([0, j.title + ' · ' + j.info])
        break
      case 'deliver':
        job.state = 3
        job.info = job.title + '.md · 引用与文件已核对'
        b.history.push([0, job.info])
        break
      case 'report':
        return modal(
          esc(job.title) + ' · 示例报告',
          `<p>${esc(job.info)}</p><p>核对结果：两组样本的测试条件不同，保留原始数据，不直接比较。</p><p class="muted">来源：测试记录 A，第 2 页 ／ 规格书 B，第 4 页。</p>`,
        )
      case 'pause':
        job.state === 2 ? resume(job) : pause(job)
        break
      case 'send': {
        const key = draftKey(),
          text = drafts[key]?.trim()
        if (!text || d.off) return
        d.history.push([1, text], [0, '这是模拟聊天。消息没有发给真实 Bot，也没有改变交办。'])
        delete drafts[key]
        panel()
        $('.chat').scrollTop = $('.chat').scrollHeight
        return
      }
      case 'pauseAll':
        mine(b).forEach((j) => pause(j))
        break
      case 'resumeAll':
        mine(b)
          .filter((j) => j.reason !== '停用')
          .forEach(resume)
        break
      case 'toggle':
        if (!b.off)
          return modal(
            '停用 ' + esc(b.name) + '？',
            '<p>将暂停未完成的交办，不再接新工作。已有记录保留。</p>' +
              btn('disable', '确认停用', 'danger'),
          )
        b.off = false
        break
      case 'disable':
        b.off = true
        mine(b).forEach((j) => pause(j, '停用'))
        break
      case 'audit':
        return modal(
          '自动放行记录',
          mine(b)
            .map((x) =>
              row(esc(x.title), x.state === 3 ? '已放行 · 读取授权资料' : '暂无自动放行记录'),
            )
            .join('') || '<p>暂无记录</p>',
        )
      case 'assign': {
        const options = enabled().filter((x) => x !== b)
        return modal(
          '改派交办',
          options.length
            ? chooseBot(options) +
                '<p>原执行会停止。保留产物和交办记录，不传递私人记忆。后续按新负责人的权限执行。</p>' +
                btn('assignNow', '确认改派', 'primary')
            : '<p>暂无本项目其他可接手的 Bot。</p>',
        )
      }
      case 'assignNow':
        job.bid = recipient().id
        if (job.reason === '停用') resume(job)
        openJob(job.id)
        break
      case 'delete':
        return checkDelete(b)
      case 'move':
        for (const x of mine(b).filter((x) => x.state < 3 && (id === 'all' || x === j))) {
          x.bid = recipient().id
          if (x.reason === '停用') resume(x)
        }
        render(true)
        return checkDelete(b)
      case 'stop':
        return modal(
          '关闭这件交办？',
          '<p>' +
            esc(j.title) +
            ' 将停止执行，记录保留。</p>' +
            btn('stopNow:' + id, '确认关闭', 'danger') +
            btn('delete', '返回'),
        )
      case 'stopNow':
        j.state = 4
        j.info = '已关闭，历史记录保留'
        render(true)
        return checkDelete(b)
      case 'destroy':
        if (mine(b).some((x) => x.state < 3)) return checkDelete(b)
        b.deleted = true
        if (desk === current) desk = null
        page = 'empty'
        left = 'Bot'
        showL = true
        showR = false
        toast('已删除，可在左栏「已删除 Bot」中恢复')
        break
      case 'bin':
        return modal(
          '已删除 Bot · 轻量眼镜',
          bots
            .filter((x) => x.deleted)
            .map((x) =>
              row(
                esc(x.name),
                '剩余 30 天',
                link('archive:' + x.id, '只读聊天') + btn('restore:' + x.id, '恢复', ''),
              ),
            )
            .join('') || '<p>暂无已删除的 Bot。</p>',
        )
      case 'archive':
        return modal(
          '只读归档',
          bot(id)
            .history.map(
              ([me, t]) => '<p>' + esc(me ? '你' : bot(id).name) + ' · ' + esc(t) + '</p>',
            )
            .join('') + btn('bin', '返回'),
        )
      case 'restore':
        bot(id).deleted = false
        home(id, '管理')
        chat(id)
        break
    }
    close()
    render(keep)
  })
  const scenario = new URLSearchParams(location.search).get('scene')
  if (scenario === 'empty' || scenario === 'remote') {
    remote = scenario === 'remote'
    bots.length = jobs.length = tabs.length = 0
    page = 'empty'
    current = desk = null
    showR = false
    $('#scene').value = scenario
  }
  if (scenario === 'full') {
    full = true
    $('#scene').value = 'full'
    home(1, '设置', '权限')
  }
  if (scenario === 'fail') {
    fail = true
    $('#scene').value = 'fail'
  }
  if (narrow()) showL = showR = false
  render()
})()
