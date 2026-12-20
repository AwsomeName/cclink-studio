// 宣发设计稿。图卡在浏览器本地排版，平台回执和效果样本由体验者触发。
const Promotion = (() => {
  const E = esc
  const formats = [
    {
      name: '小红书',
      icon: '红',
      color: '#eb4361',
      description: '竖版图集 · 细节与收藏提示',
      size: [900, 1200],
      max: 3,
      limit: 500,
      users: ['造物观察室', '阿远拆细节'],
    },
    {
      name: '微博',
      icon: '微',
      color: '#e78726',
      description: '短帖 · 简短观察与原文链接',
      size: [1200, 675],
      max: 2,
      limit: 280,
      users: ['样机实验室', '设计周报'],
    },
    {
      name: '微信社群',
      icon: '群',
      color: '#159570',
      description: '短消息 · 方图与讨论邀请',
      size: [960, 960],
      max: 1,
      limit: 300,
      users: ['小林 · 产品交流群', '阿远 · 设计读书会'],
    },
  ]
  const profiles = formats.flatMap((f, k) =>
    f.users.map((name, i) => ({
      k,
      name,
      id: k * 2 + i,
      uid: ['note', 'weibo', 'wx'][k] + '0' + (i + 1),
      f,
    })),
  )
  const goals = ['引导阅读', '引发讨论', '收藏分享']
  const colors = [
    ['墨蓝', '#152d46', '#afe6d8'],
    ['朱红', '#8e302e', '#ffdfaa'],
    ['深绿', '#114e49', '#e0f3ac'],
  ]
  const account = (x) => profiles[x.id],
    channel = (x) => account(x).f,
    manual = (x) => account(x).k === 2
  const label = (x) => channel(x).name + ' · ' + account(x).name
  const logo = (x) =>
    `<span class="slogo" style="background:${channel(x).color}">${channel(x).icon}</span>`
  const ok = (x) => ['已核验发布', '已登记转发'].includes(x.state)
  const pending = (x) => ['回执未知', '审核中', '待核验', '内容不符'].includes(x.state)
  const locked = (x) => pending(x) || ok(x)
  const badge = (x) =>
    `<span class="spill ${ok(x) ? 'mint' : ['已退回', '回执未知', '内容不符'].includes(x.state) ? 'amber' : x.state === '待审阅' ? '' : 'sky'}">${x.state}</span>`
  const button = (a, t, c = '', off = false) =>
    `<button data-p="${a}" class="${c}" ${off ? 'disabled' : ''}>${t}</button>`
  const opt = (key, title, value, choices) =>
    `<label>${title}<select data-pickp="${key}">${choices.map(([v, t]) => `<option value="${v}" ${v === value ? 'selected' : ''}>${E(t)}</option>`).join('')}</select></label>`
  const input = (key, title, v, n) =>
    `<label>${title}${n ? `<textarea rows="${n}" data-ptext="${key}">${E(v)}</textarea>` : `<input data-ptext="${key}" value="${E(v)}">`}</label>`
  const row = (a, b) => `<div class="wr">${a}${b}</div>`
  const block = (a, b) => `<div class="ws"><b>${a}</b>${b}</div>`
  const when = () => new Date().toLocaleString('zh-CN', { hour12: false })
  const log = (x, event, snapshot = false) =>
    x.logs.unshift({
      at: when(),
      event,
      rev: x.rev,
      copy: snapshot ? structuredClone(x.copy) : null,
    })
  const short = (s, n) => (s.length <= n ? s : s.slice(0, n - 1) + '…')
  const lines = (t) =>
    t
      .split(/(?<=[。！？])|\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  const releases = ['选渠道', '创作图文', '逐项发布', '效果跟踪']
  const setOf = (xs) => xs.map((t, i) => [i, t])
  const compact = (s, n) => short(s.replace(/\s+/g, ' ').trim(), n)
  const gallery = (v) => v.parts.filter((p) => p.photo != null)
  const atDay = [1, 3, 7]
  function makeCopy(x, v, goal, focus, variant = 0) {
    const k = account(x).k,
      pics = gallery(v)
    const lead = v.parts[focus],
      detail = lines(lead.text).sort((a, b) => b.length - a.length)[0] || v.lead
    const glass = /Google Glass/i.test(v.title)
    const tag =
      glass && /外壳|镜腿|不对称/.test(lead.text)
        ? 'frame'
        : glass && /透明|镜头/.test(lead.text)
          ? 'front'
          : 'other'
    const title =
      tag === 'frame'
        ? ['同一副眼镜，两种镜腿', '仔细看，这副眼镜并不对称'][variant]
        : tag === 'front'
          ? ['镜头旁边的小方块', '从正面看 Google Glass'][variant]
          : compact(lead.head || v.title, 22)
    const subject = glass ? 'Google Glass' : '《' + compact(v.title, 36) + '》'
    const cta = ['完整记录见原文。', '你最想再看哪个细节？', '可以先收藏，和原文对照着看。'][goal]
    const topic = glass ? '智能眼镜' : compact(v.topic, 10)
    const hook =
      tag === 'frame'
        ? '观察 ' + subject + '，可以先从左右两侧看起。'
        : tag === 'front'
          ? '换个角度，从正面看 ' + subject + '。'
          : variant
            ? '这段记录值得再看一遍。'
            : '分享一段来自' + subject + '的观察。'
    const body = [
      `${hook}\n\n${compact(detail, 125)}\n\n${cta}\n#${topic} #细节观察`,
      `#${topic}# ${variant ? '读完这篇，我想聊一个细节。' : title + ' '}${compact(detail, 95)} ${cta}`,
      `${variant ? '想听听大家的看法。' : '大家好，分享一篇新文章。'}\n《${compact(v.title, 45)}》\n${compact(detail, 80)}\n${goal === 1 ? '群里有朋友也观察过这一点吗？' : cta}`,
    ][k]
    const order = [...pics].sort((a, b) => Number(b === lead) - Number(a === lead))
    if (variant && order.length > 2) order.push(order.splice(1, 1)[0])
    const cards = (order.length ? order : [null])
      .slice(0, k === 1 ? 1 : channel(x).max)
      .map((p, i) => ({
        photo: p?.photo ?? -1,
        title: i ? compact(p.cap, 26) : title,
        color: (k + variant) % 3,
        layout: variant ? 1 : 0,
      }))
    return { headline: k === 0 ? title : '', body, cards, goal, focus, variant }
  }

  // 共用预览和下载的排版尺寸。只使用核验稿中出现的配图。
  async function paint(canvas, card, x, n, ctx) {
    const [w, h] = channel(x).size
    const horizontal = w > h
    canvas.width = w
    canvas.height = h
    const c = canvas.getContext('2d'),
      [, ink, accent] = colors[card.color]
    const pad = 52
    const box = (color, x, y, width, height) => {
      c.fillStyle = color
      c.fillRect(x, y, width, height)
    }
    const type = (str, x, y, px, color, weight = 600, max = w - pad * 2) => {
      c.font = weight + ' ' + px + 'px "PingFang SC", system-ui, sans-serif'
      c.fillStyle = color
      c.fillText(str, x, y, max)
    }
    const photo = card.photo >= 0 ? ctx.assets[card.photo] : null
    box(ink, 0, 0, w, h)
    const photoWidth = horizontal ? 592 : w - 2 * pad,
      photoHeight = horizontal ? h - 155 : Math.round(h * 0.48)
    const photoX = horizontal ? (card.layout ? pad : w - photoWidth - pad) : pad,
      photoY = horizontal ? pad : card.layout ? 136 : h - photoHeight - 112
    const titleX = horizontal && card.layout ? photoWidth + pad * 2 : pad,
      titleY = horizontal ? 220 : card.layout ? photoY + photoHeight + 80 : 190
    const titleWidth = horizontal ? w - photoWidth - 3 * pad : w - 2 * pad
    const font = horizontal ? 58 : 66
    if (photo) {
      const im = new Image()
      im.src = ctx.src(photo)
      try {
        await im.decode()
      } catch {
        throw Error('配图加载失败，请更换或使用文字卡')
      }
      box('#f6f4ef', photoX, photoY, photoWidth, photoHeight)
      const scale = Math.min(photoWidth / im.width, photoHeight / im.height)
      c.drawImage(
        im,
        photoX + (photoWidth - im.width * scale) / 2,
        photoY + (photoHeight - im.height * scale) / 2,
        im.width * scale,
        im.height * scale,
      )
    } else {
      box(accent, photoX, photoY, photoWidth, photoHeight)
      type('“', photoX + 25, photoY + 135, 140, ink)
      type('0' + (n + 1), photoX + 50, photoY + photoHeight - 40, 210, ink)
    }
    type(account(x).name, titleX, 82, 30, accent, 600, titleWidth - 115)
    type('0' + (n + 1) + ' / 0' + x.copy.cards.length, titleX + titleWidth - 102, 82, 23, accent)
    if (horizontal || !card.layout) box(accent, titleX, 121, 66, 6)
    const wrapped = ['']
    c.font = '700 ' + font + 'px "PingFang SC",system-ui,sans-serif'
    for (const char of card.title.slice(0, 32).replace(/\s+/g, ' ')) {
      if (c.measureText(wrapped.at(-1) + char).width > titleWidth) wrapped.push('')
      wrapped[wrapped.length - 1] += char
    }
    const room = horizontal
      ? h - 128 - titleY
      : card.layout
        ? h - 120 - titleY
        : photoY - 35 - titleY
    const step = Math.min(font * 1.22, room / Math.max(1, wrapped.length - 1))
    wrapped.forEach((t, i) =>
      type(t, titleX, titleY + i * step, Math.min(font, step * 0.84), '#ffffff', 700, titleWidth),
    )
    const attr = photo?.src != null ? '© Tim.Reckmann · CC BY-SA 3.0 · 排版改编' : ''
    type(attr || channel(x).name + '    /    ' + goals[x.copy.goal], pad, h - 53, 22, accent, 500)
    if (attr)
      type(
        'commons.wikimedia.org/wiki/File:Google_Glass_' +
          ['Package', 'Main', 'Front'][photo.src] +
          '.jpg   ·   creativecommons.org/licenses/by-sa/3.0/',
        pad,
        h - 24,
        15,
        '#fff',
        400,
      )
  }

  function open(post, ctx) {
    const { root, dialog, pop, store, tip, sourceName, sourceArticle, ic, assets, src, credit } =
      ctx
    const controller = new AbortController()
    const source = post.channels[post.ui.promo],
      v = source.copy,
      pics = gallery(v)
    const u = (source.promotion ??= {
      step: 0,
      index: 0,
      picks: [],
      list: [],
      goal: 0,
      focus: 0,
      ready: [],
      n: 0,
      period: 0,
    })
    const list = u.list,
      current = () => list[u.index],
      exists = (id) => list.find((a) => a.id === id)
    const valid = () => source.state === '已发布' && source.link
    const expired = (id) => [1, 3].includes(id) && !u.ready.includes(id)
    const published = () => list.filter(ok)
    const newName = (x) => `${account(x).name} · @${account(x).uid}`
    const head = (x) =>
      row(
        `<div class="sidentity">${logo(x)}<div><h2>${label(x)}</h2><small>@${account(x).uid}　·　宣发稿 ${x.rev}　·　${manual(x) ? '仅指定群' : '公开'}</small></div></div>`,
        badge(x),
      )
    const link = (x) =>
      account(x).k === 0 ? '原文见「' + sourceName(source) + '」《' + v.title + '》' : source.link
    const message = (x) => [x.copy.headline, x.copy.body, link(x)].filter(Boolean).join('\n\n')
    const focusOpts = v.parts.map((p, i) => [i, i + 1 + ' · ' + compact(p.head || p.text, 15)])
    function sources() {
      return opt(
        'source',
        '已发布的文章',
        post.ui.promo,
        post.channels.flatMap((a, i) =>
          a.state === '已发布' && a.link ? [[i, sourceName(a) + ' · V' + a.rev]] : [],
        ),
      )
    }
    function rail() {
      return `<div class="kicker">公司推广　/　宣发</div>${button('back', ic('file') + ' 返回投稿结果', 'wide')}
        <div class="kicker">原文来源</div>${button('article', `<span>${E(sourceName(source))}<small>V${source.rev} · ${source.receipt}</small></span>`, 'item')}
        <div class="divider"></div><div class="kicker">我的宣发稿　${list.length}</div>
        ${list.map((x, i) => button('item:' + i, `${logo(x)}<span>${account(x).name}<small>${channel(x).name} · ${x.state}</small></span>`, 'item ' + (u.step && u.index === i ? 'chosen' : ''))).join('') || '<div class="sempty">按渠道和账号分开准备，每份都由你单独确认。</div>'}
        ${list.length ? button('step:0', ic('plus') + ' 增加账号', 'item plain') : ''}
        <div class="divider"></div>${button('step:3', ic('eye') + ' 效果跟踪　' + published().length + ' / ' + list.length, 'item', !list.length)}`
    }
    function picker() {
      return `<div class="intro"><h1>这篇文章，分享给谁？</h1><p>选择渠道和账号，AI 会分别准备图文，先审稿再发布。</p></div>
      <div class="sreceived"><div><span class="spill mint">已核验公开</span>　<small>${sourceName(source)} · V${source.rev}</small><h3>${E(v.title)}</h3>${button('article', '查看原文与发布回执 ↗', 'plain')}</div><div class="sphotos">${pics
        .slice(0, 3)
        .map((p) => `<img src="${src(assets[p.photo])}" alt="${E(p.cap)}">`)
        .join('')}</div></div>
      ${formats
        .map(
          (f, k) =>
            `<div class="sgroup"><div class="sidentity">${logo({ id: k * 2 })}<b>${f.name}</b><small>${f.description}</small></div><div class="saccounts">${profiles
              .filter((a) => a.k === k)
              .map((a) => {
                const x = exists(a.id),
                  on = u.picks.includes(a.id)
                return `<div class="saccount ${on ? 'on' : ''}"><label class="tick"><input data-target="${a.id}" type="checkbox" ${on || x ? 'checked' : ''} ${x || expired(a.id) ? 'disabled' : ''}><span>${a.name}<small>@${a.uid} · ${expired(a.id) ? '登录失效' : k === 2 ? '人工转发' : '已登录'}</small></span></label>${x ? button('item:' + list.indexOf(x), x.state, 'plain') : expired(a.id) ? button('login:' + a.id, '模拟登录', 'plain') : ''}</div>`
              })
              .join('')}</div></div>`,
        )
        .join('')}`
    }
    function settings() {
      return (
        block(
          '原文与去向',
          sources() +
            '<small>仅列出公开已核验的结果。每条原文链接分别保留宣发记录。</small>' +
            `<div class="wstats"><div>${new Set(u.picks.map((i) => profiles[i].k)).size}<small>个渠道</small></div><div>${u.picks.length}<small>个新账号</small></div></div>` +
            u.picks
              .map((id) => row(label({ id }), button('remove:' + id, '移除', 'plain')))
              .join(''),
        ) +
        block(
          ic('ai') + '　告诉 AI 怎么写',
          opt('goal', '这次的目标', u.goal, setOf(goals)) +
            opt('focus', '从哪一段切入', u.focus, focusOpts) +
            `<div class="quote">${E(v.parts[u.focus].text)}</div><small>只使用本版公开内容。图卡由原图和文字排版生成，没有照片时生成文字卡。</small>`,
        )
      )
    }

    const deck = (x, zoom = true) =>
      `<div class="pdeck pk${account(x).k}">${x.copy.cards.map((c, n) => `<div class="pframe ${n === u.n ? 'now' : ''}"><canvas data-card="${n}" aria-label="${E(c.title)}"></canvas>${zoom ? button('zoom:' + n, ic('eye') + ' 看大图', 'plain') : ''}</div>`).join('')}</div>`
    function mount(el, x) {
      if (!x) return
      el.querySelectorAll('[data-card]').forEach((c) => {
        const n = +c.dataset.card
        paint(c, x.copy.cards[n], x, n, ctx).catch((err) => {
          if (c.isConnected) {
            c.replaceWith(err.message)
            tip(err.message)
          }
        })
      })
    }
    function preview(x) {
      const d = x.copy
      return `<div class="psocial pnet${account(x).k}"><div class="sidentity">${logo(x)}<b>${newName(x)}</b><small>${manual(x) ? '群消息' : '公开可见'}</small></div>
       ${account(x).k === 0 ? deck(x, false) : ''}
       ${d.headline ? '<h3>' + E(d.headline) + '</h3>' : ''}<p>${E(d.body)}</p>
       <div class="plink">${E(link(x))}</div>${account(x).k !== 0 ? deck(x, false) : ''}</div>`
    }
    function errors(x) {
      const d = x.copy,
        errors = []
      if (!valid()) errors.push('原文未核验')
      if (account(x).k === 0 && (!d.headline.trim() || d.headline.length > 32))
        errors.push('笔记标题需为 1–32 字')
      if (!d.body.trim() || message(x).length > channel(x).limit) errors.push('请检查正文和总字数')
      if (d.cards.some((c) => !c.title.trim() || c.title.length > 32))
        errors.push('每张图卡的标题需为 1–32 字')
      if (unsupported({ title: d.headline, body: JSON.stringify(d) }))
        errors.push('续航提升 30% 缺少依据')
      if (/https?:\/\//i.test(d.headline + d.body))
        errors.push('请删去手填网址，原文去向会自动附上')
      if (x.rejected && x.rejected === d.body.trim()) errors.push('请按退回意见修改正文')
      return errors
    }
    function validation(x) {
      const issues = errors(x)
      return `<small>含原文去向　${message(x).length} / ${channel(x).limit} 字　·　${x.copy.cards.length} 张图</small>${issues.length ? note(issues.join(' · '), 'warn') : ''}`
    }
    function compose(x) {
      if (locked(x)) return head(x) + preview(x)
      const d = x.copy
      return (
        '<div class="pcompose">' +
        head(x) +
        (x.rejected
          ? note('模拟退回意见 · 请在正文交代内容来自原文观察。修改后需重新确认。', 'warn')
          : '') +
        `<div class="wbuttons">${button('article', '对照原文', 'plain')}<div class="spacer"></div>${button('again', ic('ai') + ' 换一版图文', 'chip')}</div>
      <div class="sgroup">${account(x).k === 0 ? input('headline', '笔记标题', d.headline) : ''}${input('body', manual(x) ? '群消息' : '正文', d.body, 6)}
      <div class="plink">${E(link(x))}</div><div id="pvalidation">${validation(x)}</div></div>
      <div class="sgroup">${row('<b>宣发配图　<small>' + channel(x).size.join(' × ') + ' px</small></b>', button('add', ic('plus') + ' 加一张', 'plain', d.cards.length >= channel(x).max))}
      ${deck(x)}<div class="wbuttons">${d.cards.map((p, i) => button('card:' + i, i ? '图 ' + (i + 1) : '首图', u.n === i ? 'chosen' : 'outline')).join('')}<div class="spacer"></div>${button('download', ic('down') + ' 下载选中图', 'outline')}</div></div></div>`
      )
    }
    function editor(x) {
      if (locked(x))
        return (
          block('本次宣发已锁定', badge(x) + button('step:2', '查看图文和回执', 'outline')) +
          history(x)
        )
      const d = x.copy,
        c = d.cards[u.n]
      return (
        block(
          ic('ai') + '　' + channel(x).name + ' 写法',
          `<p>${channel(x).description}</p><small>${account(x).k === 0 ? '本模板只注明文章出处，不附外链。' : '自动带上已核验原文链接。'}　目标 · ${goals[d.goal]}</small><details><summary>查看取材段落</summary><p>${E(v.parts[d.focus].text)}</p></details>`,
        ) +
        block(
          '编辑图 ' + (u.n + 1) + ' / ' + d.cards.length,
          opt('photo', '配图素材', c.photo, [
            [-1, '文字卡'],
            ...pics.map((p) => [p.photo, assets[p.photo].name]),
          ]) +
            input('cardTitle', '图上标题', c.title, 2) +
            opt('color', '配色', c.color, setOf(colors.map((t) => t[0]))) +
            opt(
              'layout',
              '版式',
              c.layout,
              setOf(account(x).k === 1 ? ['左文右图', '左图右文'] : ['标题在上', '图片在上']),
            ) +
            `<div class="wbuttons">${button('left', '前移', 'outline', !u.n)}${button('right', '后移', 'outline', u.n === d.cards.length - 1)}${button('drop', '移除', 'plain', d.cards.length === 1)}</div>${c.photo >= 0 ? '<small>' + credit(assets[c.photo]) + '</small>' : '<small>使用本版标题制作文字卡</small>'}`,
        ) +
        history(x)
      )
    }
    function history(x) {
      return block(
        '本账号记录',
        `<div class="stimeline">${x.logs.map((l, i) => `<div><b>${E(l.event)}</b><small>${l.at} · 宣发稿 ${l.rev}</small>${l.copy ? button('history:' + i, '查看当时图文', 'plain') : ''}</div>`).join('')}</div>`,
      )
    }
    function view(title, x, buttons = '', intro = '') {
      pop(title, intro + preview(x), buttons)
      mount(dialog, x)
    }
    const info = (x) =>
      `<div class="sblock">${row('<b>已核验原文</b>', button('article', sourceName(source) + ' ↗', 'plain'))}<span>${E(v.title)}</span><small>${E(source.link)}　·　原稿 V${source.rev}</small></div>`
    function publish(x) {
      return head(x) + result(x) + preview(x)
    }
    function result(x) {
      if (ok(x))
        return note(
          (manual(x) ? '人工登记 · ' + E(x.proof) : '已核验公开 · ' + E(x.url)) + '<br>' + x.sentAt,
          'success',
        )
      if (['回执未知', '审核中'].includes(x.state))
        return (
          note(
            x.state === '回执未知'
              ? '已发出请求，未收到回执。只查询原记录，不能再次发送。'
              : '平台审核中，先处理其他账号。',
          ) +
          `<div class="wbuttons"><small>模拟查询</small>${button('missing', '暂无结果', 'outline')}${button('reject', '审核退回', 'outline')}${button('pass', '查到发布页', 'primary')}</div>`
        )
      if (pending(x))
        return (
          note(
            x.state === '内容不符'
              ? '回读图文不一致，暂不统计效果。请重新核验。'
              : '已找到帖子。核对公开账号、图文、去向与可见性后再统计效果。',
            'warn',
          ) +
          `<div class="wbuttons">${button('mismatch', '模拟内容不符', 'outline')}${button('check', '核对发布页', 'primary')}</div>`
        )
      if (x.rejected) return note('模拟退回意见 · 请在正文交代内容来自原文观察。', 'warn')
      if (x.state !== '待确认') return note('这份图文还未审阅。请先检查内容和配图。')
      return note(
        manual(x)
          ? '仅供人工转发。复制后仍需单独登记，复制不等于已发送。'
          : '只发布本账号的这份图文。每次修改都需要重新审阅。',
      )
    }
    function verifyPanel(x) {
      return (
        block(
          '核对本次去向',
          `<b>${newName(x)}</b><small>${manual(x) ? '指定群 · 人工操作' : '公开 · 仅授权一次'}　·　${x.copy.cards.length} 张图</small>
      ${info(x)}${row('<b>' + (manual(x) ? '登记' : '提交') + ' ' + x.tries + ' 次</b>', badge(x))}<small>${x.receipt || '暂无回执'}</small>`,
        ) + history(x)
      )
    }
    function authorize(x) {
      if (x.state !== '待确认' || errors(x).length) return
      const hand = manual(x)
      view(
        hand ? '确认人工转发记录' : '确认发布一次 · 本地模拟',
        x,
        button('close', '取消', 'outline') +
          button('commit', hand ? '登记本次模拟转发' : '模拟发布一次', 'primary', true),
        note(
          label(x) +
            ' · @' +
            account(x).uid +
            '　/　宣发稿 ' +
            x.rev +
            '　/　' +
            (hand ? '仅此群，人工转发' : '公开可见'),
          'warn',
        ) +
          (hand
            ? `<label>转发凭据 · 本地示例<input id="pProof" placeholder="填写模拟消息编号或转发备注" maxlength="100"></label>`
            : `<label>模拟平台响应<select id="pScenario"><option value="sent">已发布，待核验页面</option><option value="review">进入审核</option><option value="lost">发送后回执丢失</option><option value="wrong">账号不符，停止发送</option><option value="offline">原文失效，停止发送</option></select></label>`) +
          `<label class="tick"><input type="checkbox" id="pAgree">${hand ? '确认已模拟转发给上方指定群，只记录本次结果' : '已核对账号、原文、图文及使用权限，仅授权本账号这一次模拟发布'}</label>`,
      )
    }
    function next(x) {
      const i = list.findIndex((y) => y !== x && !locked(y))
      return i < 0 ? '' : button('item:' + i, '下一份 · ' + channel(list[i]).name + ' →', 'outline')
    }
    function actions(x) {
      if (!u.step)
        return `<small>仅生成本地图文</small><div class="spacer"></div>${list.length ? button('step:3', '查看进度', 'outline') : ''}${button('generate', ic('ai') + ' AI 生成宣发稿' + (u.picks.length ? ' × ' + u.picks.length : ''), 'primary', !u.picks.length)}`
      if (u.step === 1)
        return (
          button('mobile', '编辑配图', 'mobile') +
          button('preview', '预览', 'outline') +
          '<div class="spacer"></div>' +
          (locked(x)
            ? button('step:2', '查看发布记录', 'primary')
            : button('approve', '审阅完成，去确认 →', 'primary'))
        )
      if (u.step === 2) {
        if (locked(x)) return next(x) + button('step:3', '查看宣发效果 →', 'primary')
        if (x.state !== '待确认') return button('step:1', '审阅图文 →', 'primary')
        return (
          button('step:1', '返回修改', 'plain') +
          '<div class="spacer"></div>' +
          (manual(x)
            ? button('copy', '复制群消息', 'outline') +
              button('download', '下载配图', 'outline') +
              button('authorize', '登记模拟转发', 'primary')
            : button('authorize', ic('send') + ' 确认发布', 'primary'))
        )
      }
      return (
        next(x) +
        (ok(x)
          ? button('step:2', '查看发布记录', 'outline')
          : button('item:' + u.index, pending(x) ? '核验结果' : '继续处理 →', 'primary'))
      )
    }

    const metrics = ['曝光', '互动', '原文点击', '咨询']
    const fmt = (n) => (n == null ? '—' : n.toLocaleString('zh-CN'))
    const sample = (x, i) => {
      const byDay = [
        [950, 1270, 720, 550, 430, 300, 235],
        [660, 940, 580, 365, 246, 170, 108],
        [2100, 1440, 926, 709, 472, 345, 227],
        [1670, 1210, 822, 483, 320, 265, 151],
      ]
      const daily = byDay[x.id].slice(0, atDay[i]),
        total = daily.reduce((a, b) => a + b, 0)
      return {
        daily,
        values: [
          total,
          Math.round(total * [0.085, 0.093, 0.034, 0.04][x.id]),
          account(x).k === 0 ? null : Math.round(total * 0.043),
          null,
        ],
        at: when(),
      }
    }
    const data = (x) => x.stats?.[u.period]
    const total = (i) => {
      const known = published()
        .map((x) => data(x)?.values[i])
        .filter((v) => v != null)
      return `<div><small>${metrics[i]}</small><strong>${fmt(known.length ? known.reduce((a, b) => a + b, 0) : null)}</strong><small>${known.length} / ${published().length} 有数据</small></div>`
    }
    function trend(x) {
      const d = data(x)
      if (!d?.daily) return ''
      return `<div class="ptrend"><b>每日曝光</b><div class="pchart">${d.daily.map((m, i) => `<div><small>${fmt(m)}</small><i style="height:${Math.round((68 * m) / Math.max(...d.daily))}px"></i><small>第 ${i + 1} 天</small></div>`).join('')}</div>
      <small>互动率 ${((100 * d.values[1]) / d.values[0]).toFixed(1)}%　·　原文点击率 ${d.values[2] == null ? '—' : ((100 * d.values[2]) / d.values[0]).toFixed(1) + '%'}</small></div>`
    }
    function report(x) {
      const d = data(x),
        span = atDay[u.period]
      return `<div class="intro"><h1>宣发效果</h1><p>公开核验 ${list.filter((a) => a.state === '已核验发布').length}　·　人工登记 ${list.filter(manual).filter(ok).length}　·　待处理 ${list.length - published().length}</p></div>
      <div class="wbuttons">${atDay.map((n, i) => button('period:' + i, '发布后 ' + n + ' 天', u.period === i ? 'chosen' : 'outline')).join('')}<div class="spacer"></div>${button('sync', '读取模拟数据', 'primary', !published().some((y) => !manual(y)))}</div>
      <div class="ptotals">${metrics.map((_, i) => total(i)).join('')}</div>
      <div class="ptable"><div class="ptr"><b>渠道与账号</b>${metrics.map((t) => '<small>' + t + '</small>').join('')}</div>
      ${list.map((y, i) => button('detail:' + i, `<span class="sidentity">${logo(y)}<span>${account(y).name}<small>${channel(y).name} · ${y.state}</small></span></span>${metrics.map((_, m) => '<b>' + fmt(data(y)?.values[m]) + '</b>').join('')}`, 'ptr item ' + (x === y ? 'chosen' : ''))).join('')}</div>
      <small>按各自发布后的前 ${span} 天累计。计次相加，未去重。— 表示暂无数据，实际零次显示 0。</small>
      <div class="sblock">${head(x)}
      ${
        !ok(x)
          ? '<p>还没有核验结果，暂不计入效果。</p>'
          : !d
            ? note(
                manual(x)
                  ? '社群没有自动数据，请在「补录效果数据」中登记点击和咨询。'
                  : '点「读取模拟数据」查看这个时段的演示样本。',
              )
            : `<small>${manual(x) ? '人工登记' : '平台模拟回读'} · ${d.at}</small>
        ${d.note ? '<small>人工补录 · ' + E(d.note) + ' · ' + d.manualAt + '</small>' : ''}`
      }
      </div>`
    }
    function effectTools(x) {
      const d = data(x)
      return (
        block(
          '当前记录 · ' + channel(x).name,
          `<b>${account(x).name}</b>${badge(x)}<small>${ok(x) ? x.sentAt : '等待结果'} · 宣发稿 ${x.rev}</small>` +
            trend(x) +
            (ok(x)
              ? button('viewSent', '查看对应图文', 'outline') +
                button('manual', '补录效果数据', 'outline', !manual(x) && !d)
              : button('item:' + u.index, '前往处理', 'outline')),
        ) +
        block(
          '统计口径',
          '<p>曝光按展示次数统计。互动为点赞、评论、收藏与转发次数之和。两项比率均以曝光为分母。</p><p>只有带原文链接且可归因的点击才计入。社群点击和各渠道咨询需人工补录，并注明来源。</p><div class="hint">演示样本与人工记录分开标记。各时段包含之前的天数，不能相加。</div>',
        ) +
        history(x)
      )
    }
    function manualData(x) {
      const d = data(x)
      pop(
        '补录效果 · 发布后 ' + atDay[u.period] + ' 天',
        head(x) +
          note('仅登记有证据的累计次数。留空表示未知，0 表示确认没有发生。') +
          (manual(x)
            ? `<label>原文点击<input id="pClicks" type="number" min="0" value="${d?.values[2] ?? ''}"></label>`
            : '') +
          `<label>可归因咨询<input id="pLeads" type="number" min="0" value="${d?.values[3] ?? ''}"></label><label>记录来源<input id="pNote" value="${E(d?.note || '')}" placeholder="例如，群内回复统计（模拟）" maxlength="100"></label><small id="pError"></small>`,
        button('close', '取消', 'outline') + button('saveData', '保存本时段', 'primary'),
      )
    }
    let candidate
    function draw(keep = false) {
      const x = current(),
        i = u.step
      const scroll = ['.sheet', '.inspect', '.rail'].map((s) =>
        keep ? root.querySelector(s)?.scrollTop || 0 : 0,
      )
      root.innerHTML = `<div class="wtop"><b>${ic('send')}　CCLink Studio</b><small>宣发台　/　${E(ctx.name)}</small><div class="spacer"></div><small class="demo">图文与数据均为模拟 · 不外发</small>${button('help', '使用说明', 'plain')}</div>
      <div class="workarea submission promotion"><div class="rail">${rail()}</div><div class="workcenter">
      <div class="wsteps">${releases.map((t, n) => button('step:' + n, '<span>' + (n + 1) + '</span>' + t, i === n ? 'chosen' : '', n && !list.length)).join('')}</div>
      <div class="sheet"><div class="paper">${[picker, compose, publish, report][i](x)}</div></div>
      <div class="wa">${actions(x)}</div></div>
      <div class="inspect">${[settings, editor, verifyPanel, effectTools][i](x)}</div></div>
      <div class="wfoot">${ic('lock')} 原型演示 · 无真实发布和数据采集<div class="spacer"></div><span id="localSave"></span></div>`
      mount(root, x)
      ;['.sheet', '.inspect', '.rail'].forEach(
        (s, i) => (root.querySelector(s).scrollTop = scroll[i]),
      )
      if (!keep) window.scrollTo(0, 0)
      store()
    }
    function go(step, index = u.index) {
      Object.assign(u, { step, index, n: 0 })
      draw()
    }
    function touch(x) {
      if (x.state !== '待审阅') {
        log(x, '保留修改前的图文', true)
        x.rev++
        x.state = '待审阅'
        x.receipt = null
      }
    }
    function editCard(x, op) {
      touch(x)
      const d = x.copy,
        n = u.n
      if (op === 'drop') {
        d.cards.splice(n, 1)
        u.n = Math.min(n, d.cards.length - 1)
      } else if (op === 'add') {
        const p = pics.find((p) => !d.cards.some((c) => c.photo === p.photo))
        d.cards.push({
          ...d.cards[n],
          photo: p?.photo ?? -1,
          title: compact(p?.cap || v.title, 26),
        })
        u.n = d.cards.length - 1
      } else {
        const next = n + (op === 'left' ? -1 : 1)
        ;[d.cards[n], d.cards[next]] = [d.cards[next], d.cards[n]]
        u.n = next
      }
      draw(true)
    }
    const on = (type, fn) => document.addEventListener(type, fn, { signal: controller.signal })
    on('input', (e) => {
      const t = e.target,
        x = current(),
        key = t.dataset.ptext
      if (['pAgree', 'pProof'].includes(t.id))
        dialog.querySelector('[data-p=commit]').disabled =
          !$('pAgree').checked || (manual(x) && !$('pProof').value.trim())
      if (!key || !x || locked(x)) return
      const was = x.state
      touch(x)
      if (key === 'cardTitle') {
        const card = x.copy.cards[u.n]
        card.title = t.value
        const old = root.querySelector('[data-card="' + u.n + '"]')
        const fresh = old.cloneNode()
        old.replaceWith(fresh)
        paint(fresh, card, x, u.n, ctx).catch((err) => tip(err.message))
      } else x.copy[key] = t.value
      if (was !== x.state) {
        root.querySelector('.pcompose>.wr').outerHTML = head(x)
        root.querySelector('.rail').innerHTML = rail()
      }
      $('pvalidation').innerHTML = validation(x)
      store()
    })
    on('change', (e) => {
      const t = e.target,
        k = t.dataset.pickp,
        i = +t.value,
        x = current()
      if (t.dataset.target != null) {
        const id = +t.dataset.target
        u.picks = u.picks.filter((n) => n !== id)
        if (t.checked && !exists(id) && !expired(id)) u.picks.push(id)
        return draw(true)
      }
      if (!k || k === 'newFocus' || k === 'newGoal') return
      if (k === 'source') {
        if (!post.channels[i]?.link || post.channels[i].state !== '已发布') return
        controller.abort()
        post.ui.promo = i
        return open(post, ctx)
      }
      if (['focus', 'goal'].includes(k)) u[k] = i
      else if (!locked(x)) {
        touch(x)
        x.copy.cards[u.n][k] = i
      }
      draw(true)
    })
    on('click', async (e) => {
      const trigger = e.target.closest('[data-p]')?.dataset.p
      if (!trigger) {
        if (e.target.matches('#writer .pframe canvas') && u.step === 1 && !locked(current())) {
          u.n = +e.target.dataset.card
          draw(true)
        }
        return
      }
      const [a, arg] = trigger.split(':'),
        i = Number(arg),
        x = current()
      if (a === 'saveData') {
        const fields = [$('pClicks'), $('pLeads')].filter(Boolean),
          memo = $('pNote').value.trim()
        if (
          !memo ||
          fields.some((f) => !f.validity.valid || f.value > 1e8) ||
          fields.every((f) => f.value === '')
        ) {
          $('pError').textContent = '请填写至少一个非负整数和记录来源。'
          return
        }
        const d = structuredClone(data(x)) || { values: [null, null, null, null], at: when() }
        const num = (f) => (f.value === '' ? null : +f.value)
        d.values[3] = num($('pLeads'))
        if (manual(x)) d.values[2] = num($('pClicks'))
        for (const [key, prev] of Object.entries(x.stats)) {
          if (+key === u.period) continue
          for (const m of [2, 3]) {
            if (prev.values[m] == null || d.values[m] == null) continue
            if ((d.values[m] - prev.values[m]) * (u.period - Number(key)) < 0) {
              $('pError').textContent =
                metrics[m] + '的累计值与前 ' + atDay[key] + ' 天的记录冲突，请核对。'
              return
            }
          }
        }
        Object.assign(d, { note: memo, manualAt: when() })
        x.stats[u.period] = d
        log(
          x,
          '补录前 ' +
            atDay[u.period] +
            ' 天 · ' +
            (manual(x) ? '点击 ' + fmt(d.values[2]) + ' · ' : '') +
            '咨询 ' +
            fmt(d.values[3]) +
            ' · ' +
            memo,
        )
      }
      if (dialog.open) dialog.close()
      switch (a) {
        case 'close':
          return
        case 'help':
          return pop(
            '体验宣发流程',
            '<p>从已核验的原文出发，选择多个账号和本次目标。点击图片可选中编辑，换一版可以先预览再采用。</p><p>公开帖逐账号确认，核对回执与发布页。社群消息由本人转发并登记。效果页选时段后读取离线样本或手动补录。</p><p>所有规则、账号、回执和效果均为示例，操作仅保存在本标签。没有真实网络发布。</p>',
          )
        case 'back':
          controller.abort()
          return ctx.exit(post.ui.promo)
        case 'article':
          return pop(
            '原文 · ' + sourceName(source),
            note('已核验公开 · ' + source.receipt + ' · ' + E(source.link), 'success') +
              sourceArticle(source),
          )
        case 'step':
          return go(i)
        case 'item':
          return go(locked(list[i]) ? 2 : 1, i)
        case 'detail':
          go(3, i)
          if (innerWidth <= 890) root.querySelector('.inspect').scrollIntoView({ block: 'start' })
          return
        case 'period':
          u.period = i
          return draw()
        case 'mobile':
          return root.querySelector('.inspect').scrollIntoView()
        case 'remove':
          u.picks = u.picks.filter((n) => n !== i)
          return draw(true)
        case 'login':
          u.ready.push(i)
          draw(true)
          return tip('已模拟登录，请勾选 @' + profiles[i].uid)
        case 'generate': {
          if (!valid()) return
          const start = list.length
          for (const id of u.picks) {
            if (exists(id) || expired(id)) continue
            const item = { id, state: '待审阅', tries: 0, rev: 1, logs: [], stats: {} }
            item.copy = makeCopy(item, v, u.goal, u.focus)
            log(item, 'AI 生成宣发稿', true)
            list.push(item)
          }
          u.picks = []
          return go(1, start)
        }
        case 'card':
          u.n = i
          return draw(true)
        case 'left':
        case 'right':
        case 'drop':
        case 'add':
          return editCard(x, a)
        case 'zoom':
          pop(
            '图 ' + (i + 1) + ' · ' + channel(x).size.join(' × '),
            `<canvas class="pzoom" data-card="${i}"></canvas>`,
            button('download:' + i, '下载 PNG', 'primary'),
          )
          return mount(dialog, x)
        case 'download': {
          const n = Number.isInteger(i) ? i : u.n,
            c = document.createElement('canvas')
          try {
            await paint(c, x.copy.cards[n], x, n, ctx)
            const anchor = document.createElement('a')
            anchor.href = c.toDataURL('image/png')
            anchor.download = account(x).uid + '-v' + x.rev + '-' + (n + 1) + '.png'
            anchor.click()
          } catch {
            tip('当前页面不能导出图片，请使用离线单文件版')
          }
          return
        }
        case 'preview':
          return view('发布预览 · ' + label(x), x)
        case 'history': {
          const l = x.logs[i]
          return view('历史图文 · 宣发稿 ' + l.rev, { ...x, copy: l.copy })
        }
        case 'again':
          return pop(
            '调整生成要求 · 仅本账号',
            opt('newGoal', '目标', x.copy.goal, setOf(goals)) +
              opt('newFocus', '取材段落', x.copy.focus, focusOpts) +
              note('按新角度重写并重新选图。采用前保留当前编辑。'),
            button('close', '取消', 'outline') + button('candidate', '生成候选', 'primary'),
          )
        case 'candidate': {
          const choice = (k) => +dialog.querySelector('[data-pickp="' + k + '"]').value
          candidate = makeCopy(x, v, choice('newGoal'), choice('newFocus'), 1 - x.copy.variant)
          return view(
            '新候选 · ' + label(x),
            { ...x, copy: candidate },
            button('close', '保留原稿', 'outline') + button('adopt', '采用本版', 'primary'),
            `<details><summary>对照当前文案</summary><p>${E(message(x))}</p></details>`,
          )
        }
        case 'adopt':
          if (!candidate || locked(x)) return
          if (x.state === '待审阅') {
            log(x, '保留上版内容', true)
            x.rev++
          } else touch(x)
          x.copy = candidate
          candidate = null
          log(x, '采用 AI 新候选', true)
          return go(1)
        case 'approve':
          if (locked(x)) return
          if (errors(x).length) return tip(errors(x).join(' · '))
          x.state = '待确认'
          delete x.rejected
          log(x, '已审阅图文', true)
          return go(2)
        case 'copy':
          try {
            await navigator.clipboard.writeText(message(x))
            tip('已复制，尚未登记转发')
          } catch {
            pop('复制群消息', `<textarea id="pCopy" rows="6" readonly>${E(message(x))}</textarea>`)
            $('pCopy').select()
          }
          return
        case 'authorize':
          return authorize(x)
        case 'commit': {
          if (x.state !== '待确认' || errors(x).length || !$('pAgree')?.checked) return
          const kind = $('pScenario')?.value
          if (['wrong', 'offline'].includes(kind)) {
            const why = kind === 'wrong' ? '登录账号与目标不符' : '原文暂时不可访问'
            log(x, why + '，已停止')
            draw()
            return pop(
              '未发送 · 本次授权已失效',
              note(why + '。恢复后请重新确认。', 'warn'),
              button('close', '模拟恢复并返回', 'primary'),
            )
          }
          if (manual(x)) {
            x.proof = $('pProof').value.trim()
            if (!x.proof) return
            x.sentAt = when()
            x.state = '已登记转发'
            log(x, '人工登记 · ' + x.proof, true)
          } else {
            x.state = { sent: '待核验', review: '审核中', lost: '回执未知' }[kind]
            x.receipt = kind === 'lost' ? '' : 'P-' + account(x).uid + '-' + (x.tries + 1)
            log(x, '仅此账号提交一次 · ' + x.state, true)
          }
          x.tries++
          return go(2)
        }
        case 'missing':
          log(x, '暂未查到结果，未重发')
          draw()
          return tip('保留原提交，未重发')
        case 'reject':
          x.state = '已退回'
          x.rejected = x.copy.body.trim()
          log(x, '退回 · 需注明来自原文观察')
          return go(1)
        case 'pass':
          x.state = '待核验'
          x.receipt = 'P-' + account(x).uid + '-' + x.tries
          log(x, '查到原发布页')
          return go(2)
        case 'mismatch':
          x.state = '内容不符'
          log(x, '发布页不符，需复核')
          return go(2)
        case 'check':
          return view(
            '模拟公开页 · ' + x.receipt,
            x,
            button('close', '稍后核对', 'outline') +
              button('verified', '确认公开页一致', 'primary'),
            note('只读回查 · ' + newName(x) + ' · 公开可见。请核对图文和原文去向。'),
          )
        case 'verified':
          if (!pending(x)) return
          x.state = '已核验发布'
          x.sentAt = when()
          x.url = 'https://example.invalid/promote/' + source.receipt + '/' + x.receipt
          log(x, '发布页核验一致', true)
          return go(3)
        case 'viewSent':
          return view(label(x), x, '', result(x))
        case 'sync':
          for (const y of published().filter((y) => !manual(y))) {
            y.stats ??= {}
            for (let j = 0; j <= u.period; j++) {
              const prev = y.stats[j],
                fresh = sample(y, j)
              if (prev?.note) {
                fresh.values[3] = prev.values[3]
                Object.assign(fresh, { note: prev.note, manualAt: prev.manualAt })
              }
              y.stats[j] = fresh
            }
          }
          draw()
          return tip('仅更新已核验公开帖的模拟数据，保留人工补录')
        case 'manual':
          return manualData(x)
        case 'saveData':
          return draw()
      }
    })
    draw()
  }
  return { open }
})()
