// 写稿与投稿台共用一份工作记录。生成与平台操作仅为本地演示。
const Writer = (() => {
  const E = esc,
    root = $('writer'),
    dialog = $('writerModal'),
    key = 'cclink.writing.v1'
  const images = ['package', 'main', 'front'].map(
    (x) => '../ai-glasses-suite-2026-11-26/02-video/reference-' + x + '.jpg',
  )
  const files = ['Package', 'Main', 'Front']
  const icons = {
    pen: 'M4 20l5-1L21 7l-4-4L5 15zM14 6l4 4',
    file: 'M5 2h9l5 5v15H5zM14 2v6h5M8 12h8M8 16h6',
    plus: 'M5 12h14M12 5v14',
    pic: 'M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M16 8h.01',
    check: 'M4 12l5 5L20 6',
    arrow: 'M4 12h16M14 6l6 6-6 6',
    ai: 'M10 3Q11 11 19 12Q11 13 10 21Q9 13 1 12Q9 11 10 3M19 2v6M16 5h6',
    lock: 'M5 10h14v11H5zM8 10V7a4 4 0 018 0v3',
    eye: 'M2 12Q12 -3 22 12Q12 27 2 12M15 12a3 3 0 11-6 0a3 3 0 016 0',
    send: 'M3 3l18 9-18 9 4-9zM7 12h14',
    down: 'M12 3v12M7 10l5 5 5-5M4 17v4h16v-4',
  }
  const ic = (name) =>
    `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`
  const B = (a, label, cls = '', icon = '', off = false) =>
    `<button type="button" class="${cls}" data-w="${a}" ${off ? 'disabled' : ''}>${icon ? ic(icon) : ''}${label}</button>`
  const input = (k, v, max = 90) => `<input data-k="${k}" value="${E(v)}" maxlength="${max}">`
  const area = (k, v, n = 3, ph = '') =>
    `<textarea data-k="${k}" rows="${n}" placeholder="${ph}" maxlength="3000">${E(v)}</textarea>`
  const select = (k, opts, v) =>
    `<select data-k="${k}">${opts.map((o) => `<option ${o === v ? 'selected' : ''}>${o}</option>`).join('')}</select>`
  const row = (a, b) => `<div class="wr">${a}${b}</div>`
  const labels = ['选择素材', '写作要求', '图文审稿', '定稿与交接']
  const mk = () => ({
    name: 'Google Glass 结构观察',
    step: 0,
    idx: 0,
    versions: [],
    subject: 'Google Glass',
    audience: '对智能眼镜好奇的普通读者',
    tone: '通俗讲解',
    depth: '标准篇幅',
    brief:
      '从开箱时最显眼的细节写起，讲清楚两侧镜腿有什么不同，再解释透明小方块和鼻托的位置。只写照片能证实的内容。',
    assets: [
      {
        name: '外观观察记录.md',
        text: '打开包装，可以看到镜架一侧很细，另一侧有黑色外壳。黑色外壳沿镜腿向后延伸。\n正面可见一枚圆形镜头，旁边是一块透明的小方块，位置偏在一侧。\n两只鼻托由弯曲的细支架固定在镜架下方。照片不能证明佩戴舒适度、重量或续航。',
        on: true,
      },
      { name: '包装俯视.jpg', src: 0, text: '包装内的两侧镜腿粗细不同', on: true },
      { name: '镜腿侧面.jpg', src: 1, text: '黑色外壳从镜架前端沿一侧镜腿延伸', on: true },
      { name: '正面细节.jpg', src: 2, text: '镜头旁的透明方块和位于中间的两只鼻托', on: true },
      { name: '设备编号与联系人.xlsx', locked: true, text: '包含设备标识与个人信息，仅留本地。' },
    ],
    draft: null,
    post: null,
    ask: '把这段写得更简洁，保留观察到的细节。',
  })
  let state = { jobs: [mk()], at: 0, desk: false },
    memory = false,
    restored = false,
    pending = false
  try {
    const saved = JSON.parse(sessionStorage.getItem(key))
    if (saved) {
      state = saved
      restored = true
    }
  } catch {
    memory = true
  }
  const job = () => state.jobs[state.at],
    draft = () => job().draft,
    part = () => draft().parts[job().idx],
    assets = () => job().assets
  const photo = (a) => a.src != null || !!a.url,
    src = (a) => a.url || images[a.src]
  const active = () =>
    assets()
      .map((a, i) => ({ ...a, id: i }))
      .filter((a) => a.on && !a.locked)
  const pictures = () => active().filter(photo),
    texts = () => active().filter((a) => !photo(a))
  const count = (d) => d.parts.filter((p) => p.photo != null).length
  const clean = (d) => ({
    title: d.title,
    parts: d.parts.map(({ text, photo, cap }) => ({ text, photo, cap })),
  })
  const same = () =>
    draft() && JSON.stringify(clean(draft())) === JSON.stringify(job().versions.at(-1))
  const pv = () => job().post?.versions.length || 0
  const number = (n) => String(n).padStart(2, '0')
  const currentVersion = () => job().versions.length
  function store() {
    try {
      sessionStorage.setItem(key, JSON.stringify(state))
      memory = false
    } catch {
      memory = true
    }
    if ($('localSave'))
      $('localSave').textContent = memory ? '容量不足 · 仅本页保留，请下载稿件' : '已保存在本标签'
  }
  function pop(title, html, buttons = '') {
    dialog.innerHTML = `<div class="wh">${row('<b>' + title + '</b>', B('close', '关闭', 'plain'))}</div><div class="popBody">${html}</div>${buttons ? '<div class="wa">' + buttons + '</div>' : ''}`
    if (!dialog.open) dialog.showModal()
  }
  let timer
  function tip(t) {
    const el = $('wtoast')
    el.textContent = t
    el.hidden = false
    clearTimeout(timer)
    timer = setTimeout(() => (el.hidden = true), 3400)
  }
  function credit(a) {
    return a.src == null
      ? '用户已确认可公开使用'
      : `© Tim.Reckmann · <a target="_blank" rel="noopener" href="https://commons.wikimedia.org/wiki/File:Google_Glass_${files[a.src]}.jpg">原图</a> · <a target="_blank" rel="noopener" href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA 3.0</a>`
  }
  function thumb(a) {
    return photo(a)
      ? `<img src="${src(a)}" alt="${E(a.name)}">`
      : `<span class="fileIcon">${ic(a.locked ? 'lock' : 'file')}</span>`
  }
  function figure(p) {
    if (p.photo == null) return ''
    const a = assets()[p.photo]
    return `<figure><img src="${src(a)}" alt="${E(p.cap)}"><figcaption>${E(p.cap)}<br><small>${credit(a)}</small></figcaption></figure>`
  }
  const article = (d) =>
    `<article class="reading"><h1>${E(d.title)}</h1>${d.parts.map((p) => '<p>' + E(p.text) + '</p>' + figure(p)).join('')}</article>`
  function left(j) {
    return `<div class="rail"><div class="kicker">工作模式　/　写作</div>${B('new', '新建工作', 'wide', 'plus')}
<div class="kicker">我的写稿工作</div>${state.jobs.map((x, i) => B('job:' + i, `<span>${E(x.name || '未命名工作')}<small>${x.post ? '已交稿 V' + x.post.versions.length : x.versions.length ? '定稿 V' + x.versions.length : labels[x.step]}</small></span>`, i === state.at ? 'chosen item' : 'item', 'pen')).join('')}
<div class="divider"></div>
${
  j.draft
    ? `<div class="kicker">文章段落　${j.draft.parts.filter((p) => p.checked).length} / ${j.draft.parts.length} 已核</div>${j.draft.parts.map((p, i) => B('select:' + i, `<span>${number(i + 1)}　${E(p.text.slice(0, 10)) || '空段落'}${p.photo != null ? '　' + ic('pic') : ''}</span>`, 'item ' + (p.checked ? 'done ' : '') + (i === j.idx ? 'chosen' : ''), p.checked ? 'check' : '')).join('')}`
    : `<div class="kicker">本次选材</div>${
        active()
          .map((a) => B('see:' + a.id, E(a.name), 'item', photo(a) ? 'pic' : 'file'))
          .join('') || '<small>尚未选择</small>'
      }`
}
${j.versions.length ? '<div class="divider"></div>' + B('history', '定稿记录 · ' + j.versions.length, 'item', 'file') : ''}
${j.post ? B('desk', '回到投稿台', 'item', 'send') : ''}
</div>`
  }
  function choose(j) {
    return `<div class="intro"><h1>新建写稿工作</h1><p>先选资料和配图，再告诉 AI 这篇文章写给谁。</p></div>
<label>工作名称${input('name', j.name, 42)}</label>
${row('<h3>项目素材</h3>', `<div class="wbuttons">${B('blank', '从空白开始', 'plain')}${B('import', '导入本地素材', 'outline', 'plus')}</div>`)}
<input id="uploadW" type="file" accept=".md,.txt,.png,.webp,.jpg,.jpeg" hidden>
<div class="wList">${assets()
      .map(
        (a, i) => `<div class="asset ${a.on ? 'picked' : ''} ${a.locked ? 'locked' : ''}">
<label><input type="checkbox" data-toggle="${i}" ${a.on ? 'checked' : ''} ${a.locked ? 'disabled' : ''}>${thumb(a)}
<span><b>${E(a.name)}</b><small>${a.locked ? E(a.text) : photo(a) ? '配图 · ' + E(a.text || '请先补充图注') : '资料 · ' + E(a.text.slice(0, 48))}</small></span></label>
${a.locked ? '<small>仅内部</small>' : B('see:' + i, '查看', 'plain', 'eye')}</div>`,
      )
      .join('')}</div>
${row(B('note', '粘贴文字资料', 'plain', 'plus'), B('clear', '清空选择', 'plain'))}
<small>支持 Markdown、TXT 和常见图片。仅勾选的内容用于演示。自带图片请先确认可公开使用。</small>`
  }
  function brief(j) {
    return `<div class="intro"><h1>这篇稿想讲什么？</h1><p>写清重点和不能写的内容。稍后还能逐段调整。</p></div>
<label>文章主题${input('subject', j.subject)}</label>
<label>目标读者${input('audience', j.audience)}</label>
<label>告诉 AI 你的要求${area('brief', j.brief, 5)}</label>
<div class="wbuttons">${(assets()[0].on ? ['从开箱写起', '细节先行', '写成问答'] : ['简短摘要', '客观记录', '写成问答']).map((s, i) => B('preset:' + i, s, 'chip')).join('')}</div>
<div class="wcols"><label>语气${select('tone', ['通俗讲解', '客观记录', '问答体'], j.tone)}</label><label>篇幅${select('depth', ['精简短文', '标准篇幅', '展开说明'], j.depth)}</label></div>
<div class="hint">离线演示用预设文案、资料摘录和关键词模拟生成。可以试试写「先讲鼻托」或「先讲镜腿」。自带资料按原文摘录，可输入「先讲」加关键词。图片按图注匹配。面向工程师时使用客观记录，不会识别图片或调用在线模型。</div>`
  }
  function summary(j) {
    return `<div class="wh"><b>${ic('ai')}　创作助手</b></div><div class="ws">
 <h3>${j.step ? '本次生成范围' : '已选素材'}</h3>
 <div class="wstats"><div>${texts().length}<small>份资料</small></div><div>${pictures().length}<small>张配图</small></div></div>
 ${
   pictures().length
     ? '<div class="collage">' +
       pictures()
         .map((a) => B('see:' + a.id, thumb(a), 'tile'))
         .join('') +
       '</div>'
     : ''
 }
 <small>${j.step ? '按内容安排图片位置。点击图片可看大图和图注。' : '示例图片可换成你的素材。资料不会自动出现在正文末尾。'}</small></div>
 <div class="ws"><b>${j.step ? '交给 AI 之前' : '接下来'}</b>
 ${
   j.step
     ? texts()
         .map((a) => B('see:' + a.id, E(a.name), 'item', 'file'))
         .join('') + B('page:0', '重新选择素材', 'plain')
     : '<p>1　确定文章要求</p><p>2　审阅图文，逐段改写</p><p>3　定稿后交给投稿台</p>'
 }
 <small>无需平台账号。定稿、交稿和提交发布分开操作。</small></div>`
  }

  function generate(j) {
    const picked = pictures(),
      notes = texts(),
      demo = notes.some((a) => a.id === 0)
    if (!notes.length || !j.audience.trim() || !j.subject.trim() || !j.brief.trim())
      return tip('请补齐资料、主题、读者和要求')
    const technical = /工程师|研发|技术人员|设计师/.test(j.audience)
    const q = j.tone === '问答体' || /问答/.test(j.brief),
      short = j.depth === '精简短文',
      long = j.depth === '展开说明',
      flat = j.tone === '客观记录' || (technical && !q)
    const paragraphs = []
    const add = (a, head, literal, body, extra, img) => {
      const pic = picked.find((x) => x.id === img)
      paragraphs.push({
        source: a.id,
        quote: literal,
        text: (q ? head + '\n' : '') + (short || flat ? literal : body) + (long ? ' ' + extra : ''),
        photo: pic?.id ?? null,
        cap: pic?.text || '',
        checked: false,
      })
    }
    for (const a of notes) {
      if (a.id === 0) {
        const lines = a.text.split('\n')
        const first = /先.{0,4}(鼻托|正面|透明)|细节先行/.test(j.brief)
        const list = [
          () =>
            add(
              a,
              '打开盒子，第一眼会看到什么？',
              lines[0],
              '把 Google Glass 放在盒子里俯视，两侧的差别一下就显出来了。一边细得像一条线，另一边却多出一段黑色外壳。',
              '沿着两侧镜腿比较，比单独看一张正面照更容易发现这处差别。',
              1,
            ),
          () =>
            add(
              a,
              '黑色外壳从哪里开始？',
              '黑色外壳沿镜腿向后延伸。',
              '换个角度，顺着镜架看过去。黑色外壳从前端一直延伸到一侧镜腿上，另一侧仍是一根细弧。',
              '把这张侧面照和俯视图放在一起，就能对上这段外壳的位置。',
              2,
            ),
          () =>
            add(
              a,
              '正面的透明小块在什么位置？',
              lines[1],
              '回到正面。圆形镜头旁边有一块透明的小方块，它偏在一边。再往中间看，才是托住镜架的两只鼻托。',
              '鼻托由两段弯曲的细支架连接，和这块透明部件之间留有一段距离。',
              3,
            ),
          () =>
            add(
              a,
              '能看出它戴起来舒服吗？',
              lines[2],
              '外形看得清，佩戴感受还得另说。仅凭这些照片，没法知道它戴久了会不会压鼻梁，也不能得出重量或续航的结论。',
              '如果要继续追问，可以先称重，再记录不同人试戴后的感受。',
              -1,
            ),
        ]
        const order = first
          ? [2, 0, 1, 3]
          : /先.{0,4}镜腿/.test(j.brief)
            ? [1, 0, 2, 3]
            : [0, 1, 2, 3]
        for (const i of order) list[i]()
        paragraphs.find((p) => p.photo === 3 || p.quote === lines[1]).quote = lines
          .slice(1)
          .join(' ')
      } else {
        const excerpts = a.text
          .split(/\n+|(?<=。)/)
          .map((x) => x.trim())
          .filter(Boolean)
        for (const [i, line] of excerpts.slice(0, short ? 2 : long ? 8 : 4).entries()) {
          const quote = line.slice(0, short ? 90 : 400)
          add(a, i ? '还有哪些细节？' : '资料里记录了什么？', quote, quote, '', -1)
        }
      }
    }
    for (const a of picked.filter((a) => !paragraphs.some((p) => p.photo === a.id))) {
      const terms = (s) =>
        Array.from(s.matchAll(/[\u4e00-\u9fa5](?=[\u4e00-\u9fa5])/g), (m) =>
          s.slice(m.index, m.index + 2),
        )
      const score = (p) => terms(a.text).filter((w) => p.text.includes(w)).length
      let p = paragraphs.filter((x) => x.photo == null).sort((x, y) => score(y) - score(x))[0]
      if (!p) {
        p = { source: a.id, quote: a.text, text: a.text, checked: false }
        paragraphs.push(p)
      }
      p.photo = a.id
      p.cap = a.text
    }
    if (!paragraphs.length) return tip('没有可用的正文，请换一份文字资料')
    const focus = demo
      ? /先.{0,4}(鼻托|正面|透明)|细节先行/.test(j.brief)
        ? '正面那块透明的小方块在哪里？'
        : '两侧镜腿到底差在哪儿？'
      : '从资料里读到的细节'
    if (!demo) {
      const topic = j.brief.match(
        /(?:先写|先讲|重点写|重点讲|先介绍|先说)([^，。；、\s]{2,16})/,
      )?.[1]
      if (topic)
        paragraphs.sort((x, y) => Number(y.text.includes(topic)) - Number(x.text.includes(topic)))
    }
    j.draft = {
      title: flat
        ? j.subject + ' · 观察记录'
        : q
          ? j.subject + ' 问答｜' + focus
          : j.subject + '，' + focus,
      parts: paragraphs,
    }
    j.step = 2
    j.idx = 0
    j.ask = '把这段写得更简洁，保留观察到的细节。'
    draw(true)
  }
  const bad = (p) =>
    unsupported({ title: '', body: p.text + ' ' + p.cap }) ||
    !p.text.trim() ||
    (p.photo != null && !p.cap.trim())
  const unresolved = (p) => !p.checked || bad(p) || p.suggestion
  function issues() {
    let d = draft(),
      errors = []
    if (!d.title.trim() || unsupported({ title: d.title, body: '' }))
      errors.push({ i: 0, label: '请核对标题' })
    d.parts.forEach((p, i) => {
      if (unresolved(p))
        errors.push({
          i,
          label:
            '第 ' +
            (i + 1) +
            ' 段 · ' +
            (p.suggestion
              ? '处理改写建议'
              : bad(p)
                ? !p.text.trim()
                  ? '正文为空'
                  : !p.cap.trim() && p.photo != null
                    ? '缺图注'
                    : '缺少续航证据'
                : '待核对'),
        })
    })
    return errors
  }
  function editor(j) {
    const d = draft()
    return `<div class="wtitle">${row('<small>可直接编辑 · 点选段落切换右侧助手</small>', B('preview', '阅读预览', 'plain', 'eye'))}${input('title', d.title, 100)}</div>
 ${d.parts
   .map(
     (p, i) => `<div id="para${i}" class="para ${j.idx === i ? 'focus' : ''}" data-i="${i}">
 ${row('<b>段落 ' + number(i + 1) + '</b>', B('select:' + i, p.checked ? '已核对' : p.suggestion ? '有改写建议' : '待核对', p.checked ? 'reviewed' : 'plain', p.checked ? 'check' : 'pen'))}
 ${area('text', p.text, Math.max(2, Math.min(9, Math.ceil(p.text.length / 30) + 1)))}
 ${p.photo != null ? `<div class="inlinePic">${B('see:' + p.photo, thumb(assets()[p.photo]), 'zoom')}<div><label>图注${input('cap', p.cap, 180)}</label><div class="wbuttons">${B('swap:' + i, '换图', 'plain', 'pic')}${B('movePic:' + i, '移动', 'plain')}${B('removePic:' + i, '移除', 'plain')}</div></div></div>` : B('swap:' + i, '插入配图', 'plain', 'plus', !pictures().length)}
 </div>`,
   )
   .join('')}
 ${B('add', '添加一段', 'outline', 'plus')}`
  }
  function tools(j) {
    const p = part(),
      a = assets()[p.source]
    return `<div class="wh"><b>${ic('ai')}　第 ${j.idx + 1} 段 · 写作助手</b></div>
 <div class="ws"><div class="wr"><b>本段依据</b>${a ? B('see:' + p.source, '查看原文', 'plain') : ''}</div>
 ${a ? `<div class="quote"><small>${E(a.name)}</small><p>${E(p.quote)}</p></div>` : '<small>手写段落，请自行核实事实。</small>'}
 <div id="problem" class="werror" ${bad(p) ? '' : 'hidden'}>请检查正文、图注是否为空，并移除缺少依据的续航提升结论。</div>
 ${B('check', p.checked ? '已核对 · 下一段' : '核对本段，继续', 'primary', 'check', !!p.suggestion || bad(p))}</div>
 <div class="ws"><b>只改这一段</b>${area('ask', j.ask, 3, '说说想怎么修改')}
 <div class="wbuttons">${['精简', '更口语', '按资料重写'].map((t) => B('quick:' + t, t, 'chip')).join('')}</div>
 ${B('rewrite', '生成改写建议', 'outline', 'ai')}
 ${p.suggestion ? `<div class="proposal"><b>候选改写</b><p>${E(p.suggestion.text)}</p><div class="wbuttons">${B('accept', '采纳', 'primary', 'check') + B('reject', '放弃', 'plain')}</div></div>` : ''}
 ${p.previous != null ? B('undo', '撤销上次采纳', 'plain') : ''}
 <small>支持精简、口语、按资料重写，也可输入「改为：新正文」。采纳前保留原文。</small>
 </div><div class="ws"><b>段落操作</b><div class="wbuttons">${B('up', '上移', 'outline', '', !j.idx) + B('down', '下移', 'outline', '', j.idx === draft().parts.length - 1) + B('delete', '删除', 'plain', '', draft().parts.length === 1)}</div>
 <details><summary>查看写作要求</summary><p>${E(j.audience + ' · ' + j.tone + ' · ' + j.brief)}</p></details>
 ${B('fork', '调整要求，另起一稿', 'plain', 'plus')}</div>`
  }
  function revise(j, p) {
    const request = j.ask.trim()
    if (!request || !p.text.trim()) return tip('请填写原文和修改要求')
    const literal = request.match(/^(?:改为|改成|替换为)[：: ]+([\s\S]+)/)?.[1]
    const first = p.text
      .replace(/^[^\n]*？\n/, '')
      .split(/(?<=[。！？])/)
      .filter(Boolean)
    let value =
      literal ||
      (/依据|资料|客观/.test(request)
        ? p.quote || p.text
        : /口语|通俗|自然/.test(request)
          ? '你可以留意这个细节。' + p.text.replace(/仅凭/g, '光看').replace('可以看到', '能看见')
          : /精简|简洁|缩短|短一/.test(request)
            ? first.length > 1
              ? first.at(-1)
              : p.quote || first[0]
            : '')
    if (!value) return tip('试试「精简」「更口语」「按资料重写」或「改为：新正文」')
    if (value === p.text) return tip('这段已和建议一致，可以手改或换一个要求')
    p.suggestion = { before: p.text, text: value }
    draw()
    root.querySelector('.proposal')?.scrollIntoView({ block: 'nearest' })
  }
  function reviewPanel(j) {
    const errs = issues(),
      v = currentVersion()
    return `<div class="wh"><b>定稿检查</b></div><div class="ws">
 ${row('<b>正文与图注</b>', `<small>${draft().parts.length} 段 · ${count(draft())} 图</small>`)}
 ${errs.length ? errs.map((x) => B('select:' + x.i, E(x.label), 'item', 'pen')).join('') : '<div class="okay">每段已人工核对</div>'}
 ${same() ? `<div class="okay">已定稿 V${v} ${pv() === v ? ' · 已交稿' : ''}</div>` : `<label class="tick"><input type="checkbox" id="wConfirm" ${errs.length ? 'disabled' : ''}>我已检查标题、全文、图序和使用权限</label>${B('final', '确认定稿 V' + (v + 1), 'primary', 'check', true)}`}
 ${same() ? B('download', '下载完整图文稿', 'outline', 'down') + B('export', '下载 Markdown', 'outline', 'down') : ''}</div>
 <div class="ws"><b>交给投稿台</b><small>只交出这版标题、正文、配图、图注和署名。资料、批注与改写记录留在本地。交稿不会发到网站。</small>
 ${same() && pv() === v ? B('receipt', '查看收稿单 V' + v, 'primary', 'send') : B('hand', '交给投稿台' + (same() ? ' V' + v : ''), 'primary', 'send', !same() || errs.length > 0)}
 ${pv() && (!same() || pv() !== v) ? `<small>投稿台仍保留 V${pv()}，新修改尚未交稿。</small>` : ''}
 </div>`
  }

  function draw(reset = false) {
    state.desk = false
    document.body.classList.add('writing')
    const j = job(),
      n = j.step,
      d = draft(),
      oldTop = reset ? 0 : root.querySelector('.sheet')?.scrollTop || 0,
      sideTop = reset ? 0 : root.querySelector('.inspect')?.scrollTop || 0
    root.innerHTML = `<div class="wtop"><b>${ic('pen')}　CCLink Studio</b><small>写作　/　${E(j.name)}</small><div class="spacer"></div><small class="demo">交互原型 · AI 离线模拟</small>${B('help', '使用说明', 'plain')}</div>
 <div class="workarea">${left(j)}
 <div class="workcenter"><div class="wsteps">${labels.map((t, i) => B('page:' + i, '<span>' + (i + 1) + '</span>' + t, n === i ? 'chosen' : '', '', d ? i < 2 : i >= 2 || (i === 1 && !texts().length))).join('')}</div>
 <div class="sheet"><div class="paper">${[choose, brief, editor, () => article(d)][n](j)}</div></div>
 <div class="wa">${n === 0 ? '<small>至少选一份文字资料，配图可选</small>' : B('page:' + (n - 1), n === 1 ? '上一步' : n === 2 ? '查看要求' : '返回修改', 'plain')}
 <div class="spacer"></div>
 ${n === 0 ? B('page:1', '下一步，写要求', 'primary', 'arrow', !texts().length) : n === 1 ? B('generate', '生成图文初稿', 'primary', 'ai') : n === 2 ? B('assistant', '改写与核对', 'mobile', 'ai') + B('save', '保存草稿', 'outline') + B('page:3', '预览与定稿', 'primary', 'arrow') : B('assistant', '定稿检查', 'mobile', 'check') + B('preview', '阅读预览', 'outline', 'eye')}</div></div>
 <div class="inspect">${n <= 1 ? summary(j) : n === 2 ? tools(j) : reviewPanel(j)}</div></div>
 <div class="wfoot">${ic('lock')} 本地演示 · 不上传资料<div class="spacer"></div><span id="localSave"></span></div>`
    root.querySelector('.sheet').scrollTop = oldTop
    root.querySelector('.inspect').scrollTop = sideTop
    store()
  }
  function focus(i, scroll = false) {
    const j = job()
    j.idx = i
    if (j.step !== 2) {
      j.step = 2
      draw(true)
    }
    root.querySelectorAll('.para').forEach((node, k) => node.classList.toggle('focus', k === i))
    root
      .querySelectorAll('.rail [data-w^="select:"]')
      .forEach((node, k) => node.classList.toggle('chosen', k === i))
    const panel = root.querySelector('.inspect')
    panel.innerHTML = tools(j)
    panel.scrollTop = 0
    if (scroll) $('para' + i).scrollIntoView({ block: 'nearest' })
    store()
  }
  function start(j) {
    state.at = state.jobs.push(j) - 1
    draw(true)
  }
  function jobSource(i) {
    const a = assets()[i]
    pop(
      E(a.name),
      photo(a)
        ? `<img class="original" src="${src(a)}"><p>${E(a.text)}</p><small>${credit(a)}</small>`
        : `<p class="originalText">${E(a.text)}</p>`,
      !draft()
        ? B('toggle:' + i, a.on ? '取消选择' : '选入本稿', 'primary')
        : B('close', '返回', 'outline'),
    )
  }
  function uploadDialog() {
    const a = pending || null
    pop(
      a ? E(a.name) : '粘贴文字资料',
      a && photo(a)
        ? `<img class="original" src="${src(a)}"><label>画面说明 / 默认图注<input id="wCap" maxlength="180" placeholder="这张照片能说明什么？"></label>`
        : a
          ? `<p class="originalText">${E(a.text)}</p>`
          : '<label>资料名称<input id="wName" maxlength="50" value="我的笔记"></label><label>可用于写作的内容<textarea id="wText" rows="7" maxlength="12000"></textarea></label>',
      '<label class="tick"><input id="wPermit" type="checkbox">我已确认可用于写作和公开成稿</label>' +
        B('useFile', '确认选入', 'primary', '', true),
    )
  }
  async function readFile(f) {
    if (f.size > 12 * 1024 * 1024) throw Error('请选 12 MB 以内的素材')
    if (/\.(md|txt)$/i.test(f.name)) {
      const text = (await f.text()).trim()
      if (!text || text.length > 12000) throw Error('资料为空或超过 12000 字，请改为粘贴节选')
      return { name: f.name, text }
    }
    if (!/^image\/(jpeg|webp|png)$/.test(f.type))
      throw Error('请选择 JPG、PNG、WebP、Markdown 或 TXT')
    const img = await createImageBitmap(f),
      c = document.createElement('canvas'),
      scale = Math.min(1, 1200 / Math.max(img.width, img.height))
    c.width = img.width * scale
    c.height = img.height * scale
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
    img.close()
    return { name: f.name, url: c.toDataURL('image/webp', 0.84) }
  }
  function download(html) {
    const d = job().versions.at(-1)
    let content =
      '# ' +
      d.title +
      '\n\n' +
      d.parts
        .map((p) => {
          const a = assets()[p.photo]
          return (
            p.text +
            (a
              ? '\n\n![' +
                p.cap.replaceAll(']', '\\]') +
                '](' +
                src(a) +
                ')\n\n' +
                p.cap +
                (a.src != null
                  ? ' · © Tim.Reckmann · CC BY-SA 3.0 · https://commons.wikimedia.org/wiki/File:Google_Glass_' +
                    files[a.src] +
                    '.jpg'
                  : '')
              : '')
          )
        })
        .join('\n\n')
    if (html)
      content =
        '<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
        E(d.title) +
        '</title><style>body{font:17px/1.9 system-ui;max-width:720px;margin:40px auto;padding:20px;color:#18243a;overflow-wrap:anywhere}p{white-space:pre-wrap}figure{margin:26px 0}img{width:100%}figcaption{text-align:center;font-size:14px;color:#536578}</style>' +
        article(d) +
        '</html>'
    const link = document.createElement('a')
    link.href = URL.createObjectURL(
      new Blob([content], { type: html ? 'text/html' : 'text/markdown' }),
    )
    link.download = d.title.slice(0, 48) + '-V' + currentVersion() + (html ? '.html' : '.md')
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 3000)
  }
  function receipt() {
    const version = pv(),
      v = job().post.versions.at(-1)
    pop(
      '投稿台已收稿 · V' + version,
      `<div class="okay">本地收稿成功 · ${v.parts.length} 段正文 · ${count(v)} 张配图 · 未触发平台提交</div>
 <p>${job().post.channels.some((c) => c.rev) ? '已有渠道仍保留原版本，进入投稿台后可逐个换稿。' : '尚未选择平台和账号。'}</p>${article(v)}`,
      B('close', '留在写作', 'outline') + B('desk', '进入投稿台', 'primary', 'send'),
    )
  }
  function hand() {
    const j = job()
    const post = j.post || { versions: [], channels: [] },
      v = structuredClone(j.versions.at(-1))
    v.body = v.parts.map((p) => p.text).join('\n\n')
    post.versions[currentVersion() - 1] = v
    if (post.ui) post.ui.step = 0
    j.post = post
    draw()
    receipt()
  }
  function desk(demo = false) {
    state.desk = true
    Submission.open(job().post, {
      demo,
      root,
      dialog,
      ic,
      tip,
      pop,
      store,
      article,
      figure,
      count,
      src,
      credit,
      assets: assets(),
      name: job().name,
      back: () => draw(true),
    })
  }
  function boot(submit = false) {
    const promote = submit === 'promote' || location.hash === '#promote'
    if (((submit || promote) && !restored) || location.hash === '#submit') {
      if (!job().post) {
        const existing = state.jobs.findIndex((j) => j.post)
        if (existing >= 0) state.at = existing
        else {
          if (restored || job().draft) state.at = state.jobs.push(mk()) - 1
          generate(job())
          draft().parts.forEach((p) => (p.checked = true))
          job().versions.push(clean(draft()))
          job().step = 3
          hand()
          dialog.close()
          return desk(promote)
        }
      }
      return desk()
    }
    if (state.desk && job().post) desk()
    else draw(true)
  }

  document.addEventListener('input', (e) => {
    const t = e.target,
      k = t.dataset.k
    if (!k) return
    const j = job()
    if (k === 'title') draft().title = t.value
    else if (k === 'text' || k === 'cap') {
      const i = +t.closest('.para').dataset.i
      if (j.idx !== i) focus(i)
      const p = part()
      p[k] = t.value
      p.checked = false
      if (k === 'text') {
        delete p.suggestion
        delete p.previous
      }
      const panel = root.querySelector('.inspect'),
        top = panel.scrollTop
      panel.innerHTML = tools(j)
      panel.scrollTop = top
      root.querySelector('.rail').outerHTML = left(j)
      const b = t.closest('.para').querySelector('[data-w^="select:"]')
      b.className = 'plain'
      b.textContent = '待核对'
    } else j[k] = t.value
    store()
  })
  document.addEventListener('focusin', (e) => {
    const block = e.target.closest('.para')
    if (block && e.target.dataset.k && job().idx !== +block.dataset.i) focus(+block.dataset.i)
  })
  document.addEventListener('change', async (e) => {
    const t = e.target
    if (t.dataset.toggle != null) {
      assets()[+t.dataset.toggle].on = t.checked
      draw()
    }
    if (t.id === 'wConfirm') root.querySelector('[data-w=final]').disabled = !t.checked
    if (t.id === 'wPermit') dialog.querySelector('[data-w=useFile]').disabled = !t.checked
    if (t.id === 'uploadW' && t.files.length) {
      try {
        const f = t.files[0]
        t.value = ''
        const loaded = await readFile(f)
        if (t.isConnected) {
          pending = loaded
          uploadDialog()
        }
      } catch (err) {
        tip(err.message)
      }
    }
  })
  document.addEventListener('click', (e) => {
    const key = e.target.closest('[data-w]')?.dataset.w
    if (!key) {
      const el = e.target.closest('.para')
      if (el && !e.target.dataset.k) focus(+el.dataset.i)
      return
    }
    const [a, arg] = key.split(':'),
      i = Number(arg),
      j = job(),
      d = draft(),
      p = d && part()
    if (a === 'useFile') {
      if (!$('wPermit').checked) return
      const data = pending || { name: $('wName').value.trim(), text: $('wText').value.trim() }
      if (photo(data)) data.text = $('wCap').value.trim()
      if (!data.name || !data.text) {
        if (!dialog.querySelector('.werror'))
          dialog
            .querySelector('.popBody')
            .insertAdjacentHTML(
              'beforeend',
              '<div class="werror">请补齐资料名称、内容或图注。</div>',
            )
        return
      }
      if (!assets().some((x) => x.url && x.url === data.url)) assets().push({ ...data, on: true })
      else assets().find((x) => x.url === data.url).on = true
      pending = null
    }
    if (dialog.open) dialog.close()
    switch (a) {
      case 'close':
        return
      case 'new':
        return start(mk())
      case 'job':
        state.at = i
        return draw(true)
      case 'page':
        if (d && i === 1)
          return pop(
            '写作要求',
            `<p>${E(j.subject + ' · ' + j.audience + ' · ' + j.tone)}</p><p>${E(j.brief)}</p>`,
            B('fork', '调整要求，另起一稿', 'primary'),
          )
        if (i === 1 && (!j.name.trim() || !texts().length))
          return tip('请填写工作名称并选择文字资料')
        j.step = i
        return draw(true)
      case 'help':
        return pop(
          '体验说明',
          '<p>选取一份文字资料及配图，写下要求生成初稿。逐段检查正文与图注，再定稿交给投稿台。</p><p>示例使用本地规则。换成自己的稿子时先清空选择，导入资料，填写相应主题。只在当前浏览器标签保存，关闭前请下载。</p><p>Google Glass 历史照片 © Tim.Reckmann · CC BY-SA 3.0，图片可能缩放或裁切。点图查看来源。</p>',
        )
      case 'blank':
        if (j.name !== 'Google Glass 结构观察' && j.name !== '我的新稿')
          return start({
            ...mk(),
            name: '我的新稿',
            subject: '',
            brief: '',
            audience: '',
            assets: mk().assets.map((x) => ({ ...x, on: false })),
          })
        assets().forEach((x) => (x.on = false))
        j.subject = ''
        j.brief = ''
        j.audience = ''
        j.name = '我的新稿'
        break
      case 'clear':
        assets().forEach((x) => (x.on = false))
        break
      case 'toggle':
        assets()[i].on = !assets()[i].on
        break
      case 'see':
        return jobSource(i)
      case 'import':
        return $('uploadW').click()
      case 'note':
        pending = null
        return uploadDialog()
      case 'preset':
        j.brief = !assets()[0].on
          ? [
              '写一篇简短摘要，突出资料的主要事实。',
              '用客观记录的口吻写，根据资料组织内容。',
              '整理成问答，回答读者关心的几个问题。',
            ][i]
          : [
              '从开箱写起，观察两侧镜腿、正面部件和鼻托，结尾说明还需要验证什么。',
              '细节先行，先讲鼻托和透明方块，再回到整体外观。',
              '用问答介绍外观，先讲镜腿，再回答看照片能否判断佩戴感受。',
            ][i]
        if (!assets()[0].on) j.depth = i === 0 ? '精简短文' : '标准篇幅'
        j.tone = ['通俗讲解', '客观记录', '问答体'][i]
        break
      case 'generate':
        return generate(j)
      case 'fork':
        return start({
          ...mk(),
          name: j.name.slice(0, 33) + ' · 新稿',
          assets: structuredClone(assets()),
          subject: j.subject,
          brief: j.brief,
          tone: j.tone,
          depth: j.depth,
          audience: j.audience,
          step: 1,
        })
      case 'select':
        return focus(i, true)
      case 'assistant':
        root.querySelector('.inspect').scrollIntoView({ block: 'start' })
        return
      case 'save':
        store()
        return tip(memory ? '容量不足，请保留本页' : '本标签已保存，可从左侧继续')
      case 'preview':
        return pop('阅读预览 · ' + count(d) + ' 张配图', article(d))
      case 'quick':
        j.ask = arg
        return revise(j, p)
      case 'rewrite':
        return revise(j, p)
      case 'accept':
        if (p.suggestion?.before === p.text) {
          p.previous = p.text
          p.text = p.suggestion.text
          p.checked = false
        }
        delete p.suggestion
        break
      case 'undo':
        if (p.previous != null) {
          p.text = p.previous
          delete p.previous
          delete p.suggestion
          p.checked = false
        }
        break
      case 'reject':
        delete p.suggestion
        break
      case 'up':
      case 'down': {
        const n = j.idx + (a === 'up' ? -1 : 1)
        d.parts[j.idx] = d.parts[n]
        d.parts[n] = p
        j.idx = n
        draw()
        return focus(n, true)
      }
      case 'delete':
        if (!confirm('删除本段及随段配图？已定稿版本不变。')) return
        d.parts.splice(j.idx, 1)
        j.idx = Math.min(j.idx, d.parts.length - 1)
        break
      case 'add':
        j.idx = d.parts.push({ text: '', photo: null, cap: '', checked: false }) - 1
        draw()
        focus(j.idx, true)
        return $('para' + j.idx)
          .querySelector('textarea')
          .focus()
      case 'check': {
        if (bad(p) || p.suggestion) return
        p.checked = true
        let next = d.parts.findIndex(unresolved)
        if (next < 0) {
          j.step = 3
          return draw(true)
        }
        j.idx = next
        draw()
        return focus(next, true)
      }
      case 'swap':
        focus(i)
        return pop(
          '选择本段配图',
          '<p>换图时图注随图移动。若图片已在别处使用，两段会交换配图并重新核对。</p>' +
            pictures()
              .map((f) =>
                B(
                  'choose:' + f.id,
                  thumb(f) + '<span>' + E(f.name) + '<small>' + E(f.text) + '</small></span>',
                  'photoRow',
                  '',
                  f.id === part().photo,
                ),
              )
              .join(''),
        )
      case 'movePic':
        focus(i)
        return pop(
          '将配图移到哪段之后？',
          '<p>目标段已有图时交换两张图及其图注。</p>' +
            d.parts
              .map((x, k) =>
                B(
                  'move:' + k,
                  '第 ' + (k + 1) + ' 段 · ' + E(x.text.slice(0, 25)),
                  'item',
                  '',
                  i === k,
                ),
              )
              .join(''),
        )
      case 'choose':
      case 'move': {
        const other = a === 'move' ? d.parts[i] : d.parts.find((x) => x.photo === i)
        const dest = other || { photo: i, cap: assets()[i].text }
        ;[p.photo, dest.photo] = [dest.photo, p.photo]
        ;[p.cap, dest.cap] = [dest.cap, p.cap]
        p.checked = dest.checked = false
        break
      }
      case 'removePic':
        d.parts[i].photo = null
        d.parts[i].cap = ''
        d.parts[i].checked = false
        break
      case 'final':
        if (issues().length || !$('wConfirm')?.checked || same()) return
        j.versions.push(clean(d))
        draw()
        return tip('已定稿 V' + currentVersion() + '，可下载或交给投稿台')
      case 'hand':
        if (same() && !issues().length) hand()
        return
      case 'receipt':
        return receipt()
      case 'desk':
        return desk()
      case 'download':
      case 'export':
        return download(a === 'download')
      case 'history':
        return pop(
          '定稿记录',
          j.versions
            .map((v, k) =>
              B(
                'version:' + k,
                'V' +
                  (k + 1) +
                  ' · ' +
                  E(v.title) +
                  ' · ' +
                  count(v) +
                  ' 图' +
                  (j.post?.versions[k] ? ' · 已交稿' : ''),
                'item',
              ),
            )
            .join(''),
        )
      case 'version':
        return pop('定稿 V' + (i + 1), article(j.versions[i]))
    }
    draw()
  })
  return { boot }
})()
