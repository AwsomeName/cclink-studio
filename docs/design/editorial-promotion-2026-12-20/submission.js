// 离线投稿提案。平台响应由体验者选择，不连接账号或网站。
const Submission = (() => {
  const E = esc
  const sites = [
    {
      name: '知乎',
      mark: '知',
      style: '问答解读',
      desc: '从读者的问题切入，图放在解释之后',
      field: '话题',
      ratio: '16/9',
      limit: 64,
      summary: 180,
      users: ['样机实验室', '阿远看产品'],
    },
    {
      name: 'CSDN',
      mark: 'C',
      style: '技术笔记',
      desc: '提炼摘要，按编号分节，保留图注与出处',
      field: '分类专栏',
      ratio: '4/3',
      limit: 80,
      summary: 200,
      users: ['研发手记', '硬件笔记'],
    },
    {
      name: '掘金',
      mark: '掘',
      style: '短篇图解',
      desc: '先看图再读短段落，突出关键细节',
      field: '分类',
      ratio: '3/2',
      limit: 50,
      summary: 120,
      users: ['设计观察室', '小林的开发日志'],
    },
  ]
  const accounts = sites.flatMap((s, k) =>
    s.users.map((user, n) => ({
      k,
      user,
      id: k * 2 + n,
      uid: ['zh', 'cs', 'jj'][k] + '0' + (n + 1),
    })),
  )
  const acct = (x) => accounts[x.id],
    site = (x) => sites[acct(x).k],
    name = (x) => site(x).name + ' · ' + acct(x).user
  const mark = (k) => `<span class="slogo sl${k}">${sites[k].mark}</span>`
  const steps = ['收稿与选投', 'AI 适配', '逐项投稿', '结果跟踪']
  const stamp = () => new Date().toLocaleString('zh-CN', { hour12: false })
  const S = (act, label, cls = '', disabled = false) =>
    `<button type="button" data-s="${act}" class="${cls}" ${disabled ? 'disabled' : ''}>${label}</button>`
  const pill = (state) =>
    `<span class="spill ${['审核中', '待核验', '草稿已核验'].includes(state) ? 'sky' : state === '已发布' ? 'mint' : ['退回修改', '回执未知', '公开页不符', '上传中断'].includes(state) ? 'amber' : ''}">${state}</span>`
  const field = (key, label, val, n = 0) =>
    `<label>${label}${n ? `<textarea rows="${n}" data-sf="${key}">${E(val)}</textarea>` : `<input data-sf="${key}" value="${E(val)}">`}</label>`
  const sel = (key, label, val, options) =>
    `<label>${label}<select data-ss="${key}">${options.map(([id, label]) => `<option value="${id}" ${String(id) === String(val) ? 'selected' : ''}>${E(label)}</option>`).join('')}</select></label>`
  const opts = (xs) => xs.map((x) => [x, x])
  const photos = (v) => v.parts.filter((p) => p.photo != null)
  const clone = structuredClone
  const frozen = (x) =>
    ['审核中', '回执未知', '待核验', '公开页不符', '已发布', '上传中断'].includes(x.state)
  const status = (x) =>
    x.state === '待审稿'
      ? '审阅渠道稿'
      : x.state === '待投稿'
        ? '确认投稿'
        : x.state === '草稿已核验'
          ? '查看草稿'
          : x.state === '退回修改'
            ? '按意见修改'
            : x.state === '上传中断'
              ? '处理上传'
              : x.state === '已发布'
                ? '查看公开页'
                : '核验结果'
  const num = (i) => String(i + 1).padStart(2, '0')
  const time = (x) => x.events.at(-1)?.time || ''
  const log = (x, text, snap = false) =>
    x.events.push({
      time: stamp(),
      text,
      rev: x.rev,
      edition: x.edition,
      copy: snap ? clone(x.copy) : null,
    })
  const version = (x) => `V${x.rev} · 渠道稿 ${x.edition}`
  function adapt(v, id) {
    const k = accounts[id].k,
      title = v.title.trim(),
      pics = photos(v)
    const glass = /Google Glass/i.test(title) && v.parts.some((p) => /镜腿|鼻托/.test(p.text))
    const subject = glass ? 'Google Glass' : title.replace(/[？。！]$/, '')
    const parts = v.parts.map((p, i) => {
      const tag = glass
        ? /鼻托/.test(p.text)
          ? '正面细节'
          : /黑色外壳/.test(p.text)
            ? i
              ? '镜腿侧面'
              : '整体外观'
            : '观察的局限'
        : '段落 ' + (i + 1)
      const head = [
        glass
          ? {
              正面细节: '正面还能看到什么？',
              镜腿侧面: '从侧面看呢？',
              整体外观: '第一眼能看出什么？',
              观察的局限: '还有什么需要验证？',
            }[tag]
          : i
            ? '还有哪些细节？'
            : '先看什么？',
        num(i) + '　' + tag,
        glass ? tag : i ? '再看细节' : '先看重点',
      ][k]
      let text = p.text.trim()
      if (glass && k === 1)
        text = text
          .replace(
            '把 Google Glass 放在盒子里俯视，两侧的差别一下就显出来了。',
            '俯视包装中的 Google Glass，左右镜腿明显不同。',
          )
          .replace('换个角度，顺着镜架看过去。', '从侧面观察，')
          .replace('回到正面。', '正面视角下，')
      if (k === 0)
        text = text.replace(
          '把 Google Glass 放在盒子里俯视，两侧的差别一下就显出来了。',
          '从上往下看，最显眼的是两侧并不对称。',
        )
      if (k === 2)
        text = text
          .replace(/([。！？])(?=[^\n])/g, '$1\n')
          .replace('换个角度，顺着镜架看过去。', '看侧面。')
      return { ...p, head, text }
    })
    const first = parts[0].text.split(/(?<=[。！？])|\n/)[0]
    return {
      title: [
        /[?？]$/.test(title) ? '读图｜' + title : subject + '，怎么看？',
        '观察笔记｜' + subject,
        subject + ' · ' + (pics.length ? pics.length + ' 图详解' : '要点速读'),
      ][k],
      lead: [
        glass
          ? '这副眼镜到底特别在哪儿？我们从外观说起。'
          : '读完这篇记录，可以先记住一点。' + first,
        first,
        glass ? '从镜架到鼻托，一起看看容易忽略的细节。' : '先看重点，再逐段展开。',
      ][k],
      parts,
      layout: sites[k].style,
      cover: pics[Math.min(k, pics.length - 1)]?.photo ?? -1,
      crop: '居中',
      topic: glass ? ['智能眼镜', '硬件设计', '硬件'][k] : ['讨论', '学习记录', '阅读'][k],
      tags: glass ? 'Google Glass，产品设计' : '分享，笔记',
    }
  }
  let events
  function open(post, ctx) {
    events?.abort()
    events = new AbortController()
    const { root, dialog, ic, tip, pop, store, article, figure, count, src, credit, assets, back } =
      ctx
    const latest = () => post.versions.length,
      source = (x) => post.versions[x.rev - 1],
      v = post.versions.at(-1)
    if (!post.ui) {
      // 旧版的示例任务保留原样，已用过的账号仍绑定收到的版本。
      if (post.writer) {
        post.legacyChannels = post.channels
        post.channels = post.channels
          .filter((x) => x.rev)
          .map((old) => {
            const id = old.site === '知乎' ? 0 : 2,
              copy = adapt(source(old), id)
            copy.title = old.title
            const lines = old.body.split(/\n\s*\n/)
            if (lines.length === copy.parts.length)
              copy.parts.forEach((p, i) => (p.text = lines[i]))
            else copy.parts = [{ text: old.body, head: '' }]
            const state = { 公开已核验: '已发布', 待核对: '待审稿' }[old.state] || old.state
            return {
              id,
              rev: old.rev,
              edition: 1,
              copy,
              state,
              tries: old.tries,
              events: [{ time: stamp(), text: '旧版演示记录 · ' + state }],
              link: old.link,
              share: old.share,
              receipt: '旧版记录',
            }
          })
      }
      post.ui = { step: 0, index: 0, picks: [], tab: 0, ready: [] }
    }
    const u = post.ui,
      list = post.channels,
      current = () => list[u.index],
      exists = (id) => list.find((x) => x.id === id)
    // 仅独立宣发样例使用预置回执，正常写稿交接不能跳过投稿核验。
    if (ctx.demo && !list.length) {
      for (const id of [0, 2, 4]) {
        const item = {
          id,
          rev: latest(),
          edition: 1,
          copy: adapt(v, id),
          state: id === 4 ? '审核中' : '已发布',
          tries: 1,
          events: [],
          intent: 'submit',
          receipt: 'R-' + accounts[id].uid + '-1',
          draftId: 'D-' + accounts[id].uid + '-1',
        }
        if (id !== 4) {
          item.link = 'https://example.invalid/' + accounts[id].uid + '/' + item.receipt
          item.share = '《' + item.copy.title + '》\n' + item.link
        }
        log(item, '预置示例 · ' + item.state, true)
        list.push(item)
      }
      u.promo = 0
      u.step = 3
    }
    function promote(index) {
      if (list[index]?.state !== '已发布' || !list[index].link) return
      events.abort()
      u.promo = index
      Promotion.open(post, {
        ...ctx,
        sourceName: name,
        sourceArticle: preview,
        exit: (i) => {
          delete u.promo
          Object.assign(u, { index: i, step: 3 })
          open(post, { ...ctx, demo: false })
        },
      })
    }
    const photo = (id) => assets[id],
      img = (id, cls = '') =>
        `<img class="${cls}" alt="${E(photo(id).name)}" src="${src(photo(id))}">`
    const group = (title, body) => `<div class="ws"><b>${title}</b>${body}</div>`
    const row = (a, b) => `<div class="wr">${a}${b}</div>`
    const heading = (x) =>
      row(
        `<div class="sidentity">${mark(acct(x).k)}<div><h2>${name(x)}</h2><small>@${acct(x).uid}　·　${version(x)}</small></div></div>`,
        pill(x.state),
      )
    const needsLogin = (id) => [3, 5].includes(id) && !u.ready.includes(id)
    const allPicks = () => [...list.map((x) => x.id), ...u.picks]
    const pickCount = () => new Set(allPicks().map((i) => accounts[i].k)).size
    const created = () => list.filter((x) => x.state === '已发布').length
    const brief = (x) =>
      `${x.copy.parts.length} 段 · ${count(x.copy)} 张正文图 · ${x.copy.cover < 0 ? '无封面' : '含封面'}`
    function rail() {
      return `<div class="kicker">工作模式　/　投稿</div>${S('back', ic('pen') + ' 返回写稿', 'wide')}
      <div class="kicker">已收定稿</div>${S('latest', `<span>${ic('file')}　V${latest()} · ${E(v.title)}<small>${v.parts.length} 段正文 · ${count(v)} 张配图</small></span>`, 'item')}
      <div class="divider"></div><div class="kicker">投稿任务　${list.length}</div>
      ${list.map((x, i) => S('channel:' + i, `${mark(acct(x).k)}<span>${acct(x).user}<small>${site(x).name} · V${x.rev} · ${x.state}</small></span>`, 'item ' + (u.step && i === u.index ? 'chosen' : ''))).join('') || '<div class="sempty">选择账号后，每个账号会在这里保留一份独立稿件。</div>'}
      ${list.length ? S('step:0', ic('plus') + ' 添加投稿账号', 'item plain') : ''}
      <div class="divider"></div>${S('step:3', ic('eye') + ' 跟踪结果　' + created() + ' / ' + list.length, 'item', !list.length)}`
    }
    function picker() {
      return `<div class="intro"><h1>选择投稿平台和账号</h1><p>同一篇定稿可以投给多个账号。先生成渠道稿，再逐份审阅。</p></div>
      <div class="sreceived"><div><span class="spill mint">已收稿 V${latest()}</span><h3>${E(v.title)}</h3>${S('original', '查看全文与署名　↗', 'plain')}</div><div class="sphotos">${photos(
        v,
      )
        .slice(0, 3)
        .map((p) => img(p.photo))
        .join('')}</div></div>
      ${sites
        .map(
          (s, k) =>
            `<div class="sgroup"><div class="sidentity">${mark(k)}<b>${s.name}</b><small>${s.desc}</small></div><div class="saccounts">${accounts
              .filter((a) => a.k === k)
              .map((a) => {
                const chosen = u.picks.includes(a.id),
                  x = exists(a.id)
                return `<div class="saccount ${chosen ? 'on' : ''}"><label class="tick"><input type="checkbox" data-pick="${a.id}" ${chosen || x ? 'checked' : ''} ${x || needsLogin(a.id) ? 'disabled' : ''}><span>${a.user}<small>@${a.uid}　·　${x ? 'V' + x.rev : needsLogin(a.id) ? '登录失效' : '已登录'}</small></span></label>${x ? S('channel:' + list.indexOf(x), x.state + ' →', 'plain') : needsLogin(a.id) ? S('login:' + a.id, '模拟登录', 'plain') : ''}</div>`
              })
              .join('')}</div></div>`,
        )
        .join('')}`
    }
    function selection() {
      return (
        group(
          ic('send') + '　投稿清单',
          `<div class="wstats"><div>${pickCount()}<small>个平台</small></div><div>${allPicks().length}<small>个账号</small></div></div>
      ${
        allPicks()
          .map((id) =>
            row(
              '<span>' + name({ id }) + '</span>',
              exists(id) ? pill(exists(id).state) : S('remove:' + id, '移除', 'plain'),
            ),
          )
          .join('') || '<small>先勾选左侧的目标账号，可多选。</small>'
      }`,
        ) +
        group(
          ic('ai') + '　AI 会调整什么',
          `<p>各自改写标题和导语、调整段落与图序，并从定稿配图中选封面。</p><p>保留原稿、署名和图注。你可以在对照页逐项还原。</p><div class="hint">只生成新选账号的本地稿件。已有任务不会被覆盖，也不会提交到平台。</div>`,
        )
      )
    }

    function cover(d, x) {
      if (d.cover < 0) return '<small>不使用封面</small>'
      const pos = { 居中: 'center', 靠上: 'top', 靠下: 'bottom' }[d.crop]
      return `<div class="scover" style="aspect-ratio:${site(x).ratio};--pos:${pos}">${img(d.cover)}</div><small>${E(photo(d.cover).name)} · 已裁切<br>${credit(photo(d.cover))}</small>`
    }
    const siteByLayout = (d) => sites.find((s) => s.style === d.layout) || sites[0]
    function preview(x, d = x.copy) {
      const first = d.layout === '短篇图解'
      return `<article class="reading sread mode${sites.indexOf(siteByLayout(d))}"><h1>${E(d.title)}</h1>
       <small>${name(x)}　·　${E(d.topic)}</small><p class="slead">${E(d.lead)}</p>
       ${d.parts.map((p) => `${p.head ? '<h2>' + E(p.head) + '</h2>' : ''}${first ? figure(p) : ''}<p>${E(p.text)}</p>${first ? '' : figure(p)}`).join('')}<small># ${E(d.tags)}</small></article>`
    }
    function entire(x, d = x.copy) {
      return `<div class="smeta"><div>${cover(d, x)}</div><div><b>${name(x)} · @${acct(x).uid}</b><p>${d.layout} · ${site(x).field}　${E(d.topic)}</p><small>标签　${E(d.tags)}</small></div></div>${preview(x, d)}`
    }
    function diff(x) {
      const d = x.copy,
        o = source(x)
      const pair = (label, a, b, action) =>
        `<div class="spair">${row('<b>' + label + '</b>', a === b ? '<small>未更改</small>' : !frozen(x) && action ? S(action, '还原此项', 'plain') : pill('有调整'))}<div class="sduo"><div>${a}</div><div>${b}</div></div></div>`
      const text = (p) => (p.head ? '<b>' + E(p.head) + '</b><br>' : '') + E(p.text)
      return (
        `<div class="sduo"><b>定稿 V${x.rev}</b><b>${site(x).name} · ${acct(x).user}</b></div>` +
        pair('标题', E(o.title), E(d.title), 'undo:title') +
        pair('导语', '无独立导语', E(d.lead)) +
        pair('封面与版式', '无封面 · 段后配图', cover(d, x) + '<br>' + d.layout) +
        d.parts
          .map((p, i) => {
            const old = o.parts[i]
            if (!old) return ''
            return (
              pair('段落 ' + num(i), text(old), text(p), 'undo:' + i) +
              (p.photo != null || old.photo != null
                ? pair('配图与图注', figure(old) || '无图', figure(p) || '无图', 'restorePic:' + i)
                : '')
            )
          })
          .join('')
      )
    }
    const choices = (x) => [
      [-1, '不使用'],
      ...photos(source(x)).map((p) => [p.photo, photo(p.photo).name]),
    ]
    function edit(x) {
      const d = x.copy
      return `${field('title', '渠道标题', d.title)}${field('lead', '导语 / 摘要', d.lead, 2)}
       ${d.parts
         .map(
           (
             p,
             i,
           ) => `<div class="sblock"><b>段落 ${num(i)}</b>${field('head:' + i, '小标题（可留空）', p.head)}${field('text:' + i, '正文', p.text, 3)}
       <div class="sidentity">${p.photo != null ? img(p.photo, 'sthumb') : ''}${sel('photo:' + i, '段落配图 · 已用图片会交换位置', p.photo ?? -1, choices(x))}</div>
       ${p.photo != null ? field('cap:' + i, '图注', p.cap) + '<small>' + credit(photo(p.photo)) + '</small>' : ''}</div>`,
         )
         .join('')}`
    }
    function ruleErrors(x) {
      const d = x.copy,
        errors = []
      if (!d.title.trim() || d.title.length > site(x).limit)
        errors.push('标题需为 1–' + site(x).limit + ' 字')
      if (!d.lead.trim() || d.lead.length > site(x).summary)
        errors.push('导语需为 1–' + site(x).summary + ' 字')
      if (!d.topic.trim() || !d.tags.trim()) errors.push('请补齐' + site(x).field + '与标签')
      if (d.parts.some((p) => !p.text.trim() || (p.photo != null && !p.cap.trim())))
        errors.push('正文与所用图片的图注不能为空')
      if (unsupported({ title: d.title, body: JSON.stringify(d) }))
        errors.push('“续航提升 30%”缺少依据')
      if (x.rejectTitle && d.title.trim() === x.rejectTitle.trim())
        errors.push('按退回意见修改标题后再审阅')
      return errors
    }
    function newer(x) {
      if (x.rev === latest()) return ''
      return `<div class="werror">写稿已交来 V${latest()}，本账号仍用 V${x.rev}。${S('compare', '查看换版差异', 'plain')}</div>`
    }
    const feedback = (x) =>
      x.rejectTitle
        ? '<div class="werror">平台退回 · 请在标题中明确文章是观察记录，避免读者误解为测评。' +
          (frozen(x) ? '' : S('fix', '按意见改标题', 'plain')) +
          '</div>'
        : ''
    function review(x) {
      return (
        heading(x) +
        newer(x) +
        feedback(x) +
        `<div class="wbuttons stabs">${['平台预览', '对照定稿', '编辑图文'].map((t, i) => S('tab:' + i, t, u.tab === i ? 'chosen' : '', i === 2 && frozen(x))).join('')}<div class="spacer"></div>${S('full', ic('eye') + ' 全文', 'plain')}</div>` +
        [preview, diff, edit][u.tab](x)
      )
    }
    function checks(x) {
      const errors = ruleErrors(x)
      return errors.length
        ? `<div class="werror">${errors.join('<br>')}</div>`
        : '<div class="okay">示例字段检查通过，事实和图文仍需人工核对。</div>'
    }
    function options(x) {
      const d = x.copy,
        s = site(x)
      if (frozen(x))
        return (
          group(
            '已锁定本次投稿',
            pill(x.state) +
              '<small>只读查看提交版本，不能修改或再次投稿。</small>' +
              S('step:3', '查看跟踪结果', 'outline'),
          ) + history(x)
        )
      return (
        group(
          ic('ai') + '　' + s.name + ' 适配建议',
          `<small>演示模板 · ${s.desc}。标题 ≤ ${s.limit} 字，导语 ≤ ${s.summary} 字。</small>
      ${sel(
        'layout',
        '图文排版',
        d.layout,
        sites.map((s, i) => [s.style, s.style + ' · ' + ['段后图', '编号分节', '图在文前'][i]]),
      )}
      <div class="wbuttons">${S('refine', ic('ai') + ' 让 AI 再改', 'outline')}${S('redo', '恢复模板', 'plain')}</div>`,
        ) +
        group(
          '封面 · ' + s.ratio.replace('/', '∶'),
          cover(d, x) +
            (photos(source(x)).length
              ? sel('cover', '从定稿中选图', d.cover, choices(x)) +
                (d.cover >= 0
                  ? sel('crop', '裁切位置', d.crop, opts(['居中', '靠上', '靠下']))
                  : '')
              : '<small>本版未交付配图</small>'),
        ) +
        group(
          '平台字段',
          field('topic', s.field, d.topic) +
            field('tags', '标签', d.tags) +
            '<div id="schecks">' +
            checks(x) +
            '</div>',
        )
      )
    }
    function history(x) {
      return group(
        '操作记录 · 本账号',
        `<div class="stimeline">${x.events
          .map(
            (e, i) =>
              `<div><b>${E(e.text)}</b><small>${e.time} · V${e.rev || x.rev}${e.edition ? ' / 稿 ' + e.edition : ''}</small>${e.copy ? S('past:' + i, '查看当时图文', 'plain') : ''}</div>`,
          )
          .reverse()
          .join('')}</div>`,
      )
    }
    function next(x) {
      const i = list.findIndex((y) => y !== x && ['待审稿', '待投稿', '退回修改'].includes(y.state))
      return i < 0 ? '' : S('channel:' + i, '下一份 · ' + site(list[i]).name + ' →', 'outline')
    }
    function actions(x) {
      if (!u.step)
        return `<small>新增 ${u.picks.length} 个账号 · 不外发</small><div class="spacer"></div>${list.length ? S('step:3', '查看已有任务', 'outline') : ''}${S('generate', ic('ai') + ' AI 生成渠道稿' + (u.picks.length ? ' × ' + u.picks.length : ''), 'primary', !u.picks.length)}`
      if (u.step === 1)
        return (
          S('mobile', '封面与字段', 'mobile') +
          S('original', '定稿 V' + x.rev, 'outline') +
          '<div class="spacer"></div>' +
          (frozen(x)
            ? S('step:3', '查看结果', 'primary')
            : S('approve', '审阅完成，去投稿 →', 'primary'))
        )
      if (u.step === 2) {
        if (x.state === '上传中断')
          return S('cancel', '停止本次操作', 'outline') + S('recover', '核对并继续上传', 'primary')
        if (frozen(x)) return next(x) + S('step:3', '跟踪审核与发布 →', 'primary')
        if (!['待投稿', '草稿已核验'].includes(x.state))
          return S('step:1', '去审阅渠道稿 →', 'primary')
        return (
          S('step:1', '返回改稿', 'plain') +
          '<div class="spacer"></div>' +
          (x.state === '草稿已核验' ? next(x) : S('draft', '仅保存平台草稿', 'outline')) +
          S('submit', ic('send') + ' 确认投稿', 'primary')
        )
      }
      return next(x) + S('route', status(x) + ' →', 'primary')
    }

    function plan(x) {
      const finished = [
        '草稿已核验',
        '审核中',
        '回执未知',
        '退回修改',
        '公开页不符',
        '待核验',
        '已发布',
      ].includes(x.state)
      const begun = finished || x.state === '上传中断'
      const sent = finished && x.state !== '草稿已核验'
      const sequence = [
        ['Studio', '锁定收稿版本', true, '定稿 V' + x.rev + ' · 渠道稿 ' + x.edition],
        ['用户', '审阅图文与平台字段', begun || x.state === '待投稿', '已核对 · ' + brief(x)],
        [
          '用户',
          '确认账号与操作范围',
          begun,
          begun
            ? (x.intent === 'draft' ? '仅保存草稿' : '公开一次') + ' · @' + acct(x).uid
            : '等待本次确认',
        ],
        ['Studio', '核验登录与原稿', begun, '@' + acct(x).uid + ' · V' + x.rev + ' 一致'],
        ['Agent', '填入并回读标题、正文', begun, '标题一致 · ' + x.copy.parts.length + ' 段'],
        ...photos(x.copy).map((p, i) => [
          'Agent',
          '核对图 ' + (i + 1) + ' 与图注',
          finished || (begun && i < x.broken),
          photo(p.photo).name + ' · 位置和图注一致',
        ]),
        ...(x.copy.cover >= 0
          ? [['Agent', '核对封面', finished, photo(x.copy.cover).name + ' · ' + x.copy.crop]]
          : []),
        ['Agent', '填写并核对平台字段', finished, x.copy.topic + ' · ' + x.copy.tags],
        ['Studio', '保存后重开草稿', finished, '草稿 ' + x.draftId + ' · 图文一致'],
        ['Agent', '提交一次', sent, '已发出 · 第 ' + x.tries + ' 次'],
        ['Studio', '核验平台回执', sent && x.state !== '回执未知', x.receipt],
        ['Studio', '核验公开页', x.state === '已发布', '账号、可见性、正文与图片一致'],
      ]
      let waiting = false
      return `<div class="splan">${sequence
        .map(([who, title, ok, proof]) => {
          const current = !ok && !waiting
          if (!ok) waiting = true
          return `<div class="${ok ? 'pass' : current ? 'wait' : ''}"><i>${ok ? '✓' : current ? '•' : ' '}</i><div><b>${title}</b><small>${who} · ${ok ? E(proof) : current ? { 待审稿: '先审阅本账号渠道稿', 待投稿: '等待你确认', 上传中断: '上传中断，需先核对', 草稿已核验: '仅存草稿，到此停止', 回执未知: '仅查询，禁止再次提交', 审核中: '等待平台审核', 退回修改: '已退回，需修改后重新确认', 待核验: '通过审核，需核对公开页', 公开页不符: '内容不符，待复核' }[x.state] : '未执行'}</small></div></div>`
        })
        .join('')}</div>`
    }
    function submitPage(x) {
      return (
        heading(x) +
        newer(x) +
        feedback(x) +
        (x.state === '上传中断'
          ? note(
              '图 ' + (x.broken + 1) + ' 上传中断。尚未公开提交，先核对编辑器中已有的图片。',
              'warn',
            )
          : x.state === '草稿已核验'
            ? note('已回读草稿 ' + x.draftId + '。本次没有公开提交。可稍后再授权。', 'success')
            : frozen(x)
              ? note('本次已提交。后续只核验平台结果。')
              : x.state !== '待投稿'
                ? note('先审阅这份渠道稿，审阅后仍需单独授权。', 'warn')
                : note('仅操作当前账号。保存草稿和公开投稿需要分别确认范围。')) +
        entire(x)
      )
    }
    function tracking(x) {
      return `<div class="intro"><h1>审核与发布结果</h1><p>${list.length} 个账号　·　${list.filter((y) => ['审核中', '待核验', '回执未知', '公开页不符'].includes(y.state)).length} 个待核验　·　${created()} 个已核验公开</p></div>
      <div class="sresults">${list.map((y, i) => S('track:' + i, `${mark(acct(y).k)}<div><b>${name(y)}</b><small>${version(y)} · 投稿 ${y.tries} 次</small></div>${pill(y.state)}<span>${status(y)} ›</span>`, 'item ' + (i === u.index ? 'chosen' : ''))).join('')}</div>
      <div class="sblock">${heading(x)}<h3>${E(x.copy.title)}</h3>
      <small>最近记录　${time(x)}　·　${x.state === '回执未知' ? '待查询原提交' : x.receipt || x.draftId || '未收到平台回执'}</small>${newer(x)}${result(x)}
      ${x.link ? '' : '<details><summary>准备预热文案</summary><small>仅本地草拟，尚无已核验的公开链接。</small><textarea id="sblurb" rows="3">' + E(x.blurb ?? '下一篇将分享《' + x.copy.title + '》。') + '</textarea></details>'}
      <div class="wbuttons">${S('full', '核对本版全文', 'outline')}${S('step:2', '查看执行计划', 'outline')}</div></div>`
    }
    const pending = (x) => ['回执未知', '审核中'].includes(x.state)
    const verify = (x) => ['待核验', '公开页不符'].includes(x.state)
    function result(x) {
      if (x.state === '已发布')
        return `<div class="okay">已核验公开 · @${acct(x).uid} · ${brief(x)}<br>${E(x.link)}</div><div class="wbuttons">${S('public', '打开模拟公开页', 'outline')}${S('share', '快速复制文案', 'outline')}${S('promote', x.promotion ? '回到宣发台 →' : '交给宣发 →', 'primary')}</div>`
      if (pending(x))
        return (
          note(
            x.state === '回执未知'
              ? '已发出一次请求，但没有收到回执。只能查询原提交，不能重投。'
              : '平台正在审核。可以先处理其他账号。',
          ) +
          `<small>模拟查询结果 · 不新增投稿</small><div class="wbuttons">${S('unknown', '未查到回执', 'outline')}${S('review', '仍在审核', 'outline')}${S('reject', '退回修改', 'outline')}${S('pass', '审核通过', 'primary')}</div>`
        )
      if (verify(x))
        return (
          note(
            x.state === '待核验'
              ? '审核已通过，尚未确认页面公开。请核对账号、可见性与图文。'
              : '页面与提交稿不一致，保留原记录，暂不提供宣发链接。',
            'warn',
          ) +
          `<div class="wbuttons">${S('mismatch', '模拟页面不符', 'outline')}${S('verify', '核验模拟公开页', 'primary')}</div>`
        )
      if (x.state === '退回修改') return feedback(x) + S('step:1', '修改本渠道稿', 'outline')
      return (
        note(
          x.state === '草稿已核验'
            ? '已核对平台草稿，未公开。'
            : x.state === '上传中断'
              ? '配图上传中断，待处理。'
              : '本版尚未投稿。',
        ) + S('route', status(x), 'outline')
      )
    }
    function draw(keep = false) {
      const x = current(),
        idx = u.step
      const old = ['.sheet', '.inspect', '.rail'].map((s) =>
        keep ? root.querySelector(s)?.scrollTop || 0 : 0,
      )
      root.innerHTML = `<div class="wtop"><b>${ic('send')}　CCLink Studio</b><small>投稿台　/　${E(ctx.name)}</small><div class="spacer"></div><small class="demo">AI 与平台均为模拟 · 不外发</small>${S('help', '使用说明', 'plain')}</div>
      <div class="workarea submission"> <div class="rail">${rail()}</div>
      <div class="workcenter"><div class="wsteps">${steps.map((s, i) => S('step:' + i, '<span>' + (i + 1) + '</span>' + s, i === idx ? 'chosen' : '', i && !list.length)).join('')}</div>
      <div class="sheet"><div class="paper">${[picker, review, submitPage, tracking][idx](x)}</div></div><div class="wa">${actions(x)}</div></div>
      <div class="inspect">${idx === 0 ? selection() : idx === 1 ? options(x) : idx === 2 ? group('执行计划 · 模拟回读', plan(x)) + history(x) : group('当前账号 · ' + name(x), row(pill(x.state), '<small>投稿 ' + x.tries + ' 次</small>') + '<small>切换账号查看各自回执和历史。仅核验公开后可交给宣发。</small>') + history(x)}</div></div>
      <div class="wfoot">${ic('lock')} 本地模拟 · 无真实投稿 <div class="spacer"></div><span id="localSave"></span></div>`
      ;['.sheet', '.inspect', '.rail'].forEach((s, i) => (root.querySelector(s).scrollTop = old[i]))
      if (!keep) window.scrollTo(0, 0)
      store()
    }
    function go(step, index = u.index, tab = 0) {
      Object.assign(u, { step, index, tab })
      draw()
    }
    function route(i) {
      const x = list[i]
      if (u.step === 3 && (pending(x) || verify(x))) return showResult(x)
      if (u.step === 3 && x.state === '已发布') return showPublic(x)
      go(
        ['待审稿', '退回修改'].includes(x.state)
          ? 1
          : pending(x) || verify(x) || x.state === '已发布'
            ? 3
            : 2,
        i,
      )
    }
    function showResult(x) {
      pop('核验投稿结果', heading(x) + result(x))
    }
    function showPublic(x) {
      pop('公开页 · 本地模拟', note(E(x.link) + ' · 已核验公开', 'success') + preview(x))
    }
    function authorize(x, intent) {
      if (frozen(x) || !['待投稿', '草稿已核验'].includes(x.state) || ruleErrors(x).length) return
      const save = intent === 'draft'
      const label = save ? '仅保存草稿' : '公开投稿一次'
      pop(
        '确认' + label + ' · 本地模拟',
        heading(x) +
          note(
            save
              ? '只保存到这个账号的草稿箱，停在草稿回读。'
              : '将以此账号提交公开版，可能进入审核。其他账号不受影响。',
            'warn',
          ) +
          `<div class="sblock"><b>${E(x.copy.title)}</b><small>${brief(x)} · ${x.copy.layout} · ${E(x.copy.topic)} · ${E(x.copy.tags)}</small><details><summary>展开完整图文和封面</summary>${entire(x)}</details></div>
        ${x.state === '草稿已核验' ? note('沿用已回读的草稿 ' + x.draftId) : ''}
        <label>模拟平台响应<select id="sscenario"><option value="ok">${save ? '保存后回读一致' : '收到回执，进入审核'}</option>${count(x.copy) ? '<option value="broken">图 ' + Math.min(2, count(x.copy)) + ' 上传中断</option>' : ''}${!save ? '<option value="lost">投稿后回执丢失</option>' : ''}<option value="wrong">登录账号不符</option></select></label>
        <label class="tick"><input type="checkbox" id="sagree">我已核对 ${name(x)}、稿件与配图，授权本次模拟${label}</label>`,
        S('close', '取消', 'outline') + S('commit:' + intent, '模拟' + label, 'primary', true),
      )
    }
    function complete(x, lost = false) {
      x.draftId = 'D-' + acct(x).uid + '-' + x.edition
      log(x, '草稿回读一致 · ' + x.draftId, true)
      if (x.intent === 'draft') {
        x.state = '草稿已核验'
        return go(2)
      }
      x.tries++
      x.state = lost ? '回执未知' : '审核中'
      x.receipt = lost ? '' : 'R-' + acct(x).uid + '-' + x.tries
      log(x, '已提交第 ' + x.tries + ' 次 · ' + (x.receipt || '回执未知'), true)
      go(3)
    }
    function modified(x) {
      if (x.state !== '待审稿') {
        log(x, '保留修改前的版本', true)
        x.edition++
        x.state = '待审稿'
        delete x.draftId
        delete x.receipt
        delete x.intent
      }
    }
    function swap(x, i, id) {
      const d = x.copy,
        p = d.parts[i],
        other = id < 0 ? null : d.parts.find((t) => t.photo === id)
      const numbered = photos(d).every((t) => /^图 \d+ · /.test(t.cap)) && count(d) > 0
      if (other && other !== p) {
        ;[other.photo, p.photo] = [p.photo, other.photo]
        ;[other.cap, p.cap] = [p.cap, other.cap]
      } else if (!other) {
        p.photo = id < 0 ? null : id
        p.cap = source(x).parts.find((t) => t.photo === id)?.cap || ''
      }
      if (numbered)
        photos(d).forEach(
          (t, n) => (t.cap = '图 ' + (n + 1) + ' · ' + t.cap.replace(/^图 \d+ · /, '')),
        )
    }

    function refine(x) {
      const d = x.copy
      pop(
        '让 AI 再改 · ' + name(x),
        note('只调整勾选的内容。未选部分保留当前编辑。') +
          `<label class="tick"><input type="checkbox" id="sshort" checked>精简段落，保留关键描述和限制条件</label>
         <label class="tick"><input type="checkbox" id="snumber" ${count(d) ? 'checked' : 'disabled'}>按正文图序给图注编号</label>
         <label class="tick"><input type="checkbox" id="sfirst" ${count(d) ? '' : 'disabled'}>用正文第一张图做封面</label>
         <label class="tick"><input type="checkbox" id="shead">改成编号小标题，配图置于段后</label>`,
        S('close', '取消', 'outline') + S('suggest', '预览调整', 'primary'),
      )
    }
    let suggestion
    function suggest(x) {
      const d = clone(x.copy)
      let i = 0
      for (const [n, p] of d.parts.entries()) {
        if ($('sshort').checked) {
          const sentences = p.text
            .trim()
            .split(/(?<=[。！？])|\n/)
            .filter(Boolean)
          const longest = sentences.reduce((a, b) => (a.length >= b.length ? a : b), '')
          p.text =
            sentences
              .filter((s) => s === longest || /[\d不未无仅]|没法|不能|可能|仍需/.test(s))
              .join('') || p.text
        }
        if ($('snumber').checked && p.photo != null)
          p.cap = '图 ' + ++i + ' · ' + p.cap.replace(/^图 \d+ · /, '')
        if ($('shead').checked) {
          d.layout = '技术笔记'
          p.head = num(n) + '　' + p.head.replace(/^\d+　/, '')
        }
      }
      if ($('sfirst').checked && count(d)) d.cover = photos(d)[0].photo
      if (JSON.stringify(d) === JSON.stringify(x.copy))
        return tip('所选要求未产生改动，保留当前稿件')
      suggestion = d
      const changed = d.parts
        .map((p, i) => {
          const old = x.copy.parts[i]
          return JSON.stringify(old) === JSON.stringify(p)
            ? ''
            : `<b>段落 ${num(i)}</b><div class="sduo"><div class="quote">${E([old.head, old.text, old.cap].filter(Boolean).join('\n'))}</div><div class="hint">${E([p.head, p.text, p.cap].filter(Boolean).join('\n'))}</div></div>`
        })
        .join('')
      pop(
        'AI 调整预览 · ' + name(x),
        note('请核对删减后是否遗漏关键事实或限制条件。') +
          `<div class="sduo"><b>当前稿 · ${x.copy.layout}</b><b>建议稿 · ${d.layout}</b></div>${changed}
         ${d.cover !== x.copy.cover ? `<b>封面</b><div class="sduo"><div>${cover(x.copy, x)}</div><div>${cover(d, x)}</div></div>` : ''}
         <details><summary>查看调整后的全文</summary>${preview(x, d)}</details>`,
        S('close', '放弃', 'outline') +
          S('refine', '调整要求', 'outline') +
          S('adopt', '采用到本账号', 'primary'),
      )
    }
    const on = (type, fn) => document.addEventListener(type, fn, { signal: events.signal })
    on('input', (e) => {
      const t = e.target,
        x = current()
      if (t.id === 'sagree') dialog.querySelector('[data-s^="commit:"]').disabled = !t.checked
      if (t.id === 'sblurb') {
        x.blurb = t.value
        store()
      }
      if (t.id === 'sshare') {
        x.share = t.value
        store()
      }
      if (!t.dataset.sf || !x || frozen(x)) return
      const [key, n] = t.dataset.sf.split(':')
      const changed = x.state !== '待审稿'
      modified(x)
      ;(n == null ? x.copy : x.copy.parts[+n])[key] = t.value
      if (changed) {
        root.querySelector('.rail').innerHTML = rail()
        root.querySelector('.paper>.wr').outerHTML = heading(x)
      }
      if (u.tab === 0) root.querySelector('.sread').outerHTML = preview(x)
      $('schecks').innerHTML = checks(x)
      store()
    })
    on('change', (e) => {
      const t = e.target,
        x = current()
      if (t.dataset.pick != null) {
        const id = +t.dataset.pick
        u.picks = u.picks.filter((a) => a !== id)
        if (t.checked && !exists(id) && !needsLogin(id)) u.picks.push(id)
        draw(true)
      }
      if (t.dataset.ss && x && !frozen(x)) {
        const [key, n] = t.dataset.ss.split(':')
        modified(x)
        if (key === 'photo') swap(x, +n, +t.value)
        else {
          if (key === 'layout')
            x.copy.parts.forEach((p, n) => {
              if (x.copy.layout === '技术笔记') p.head = p.head.replace(/^\d+　/, '')
              if (t.value === '技术笔记') p.head = num(n) + '　' + p.head
            })
          x.copy[key] = key === 'cover' ? +t.value : t.value
        }
        draw(true)
      }
    })
    on('click', async (e) => {
      const cmd = e.target.closest('[data-s]')?.dataset.s
      if (!cmd) return
      const [a, k] = cmd.split(':'),
        i = Number(k),
        x = current()
      const sc = $('sscenario')?.value,
        confirmed = $('sagree')?.checked
      if (dialog.open) dialog.close()
      switch (a) {
        case 'help':
          return pop(
            '体验多平台投稿',
            '<p>多选账号，生成各自的渠道稿。点击左侧账号切换，在「对照定稿」中比较改动，或用「编辑图文」手动修改。每个账号单独审阅、授权。</p><p>模拟提交后，在结果页选择平台回读情形。只有核验公开页才有宣发链接。所有模板、账号、页面和回执均为离线示例，关闭标签后记录清除。</p>',
          )
        case 'close':
          return
        case 'back':
          events.abort()
          return back()
        case 'mobile':
          return root.querySelector('.inspect').scrollIntoView()
        case 'step':
          return go(i)
        case 'channel':
          return go(frozen(list[i]) ? (list[i].state === '上传中断' ? 2 : 3) : 1, i)
        case 'track':
          return go(3, i)
        case 'route':
          return route(u.index)
        case 'tab':
          return go(1, u.index, i)
        case 'latest':
          return pop('已收定稿 V' + latest(), article(v))
        case 'original': {
          const rev = u.step ? x.rev : latest()
          return pop('已收定稿 V' + rev, article(post.versions[rev - 1]))
        }
        case 'full':
          return pop('渠道稿 · ' + version(x), entire(x))
        case 'past': {
          const ev = x.events[i]
          return pop(name(x) + ' · V' + ev.rev + ' / 稿 ' + ev.edition, entire(x, ev.copy))
        }
        case 'remove':
          u.picks = u.picks.filter((p) => p !== i)
          return draw(true)
        case 'login':
          u.ready.push(i)
          draw(true)
          return tip('已模拟核对 @' + accounts[i].uid + '，请勾选账号')
        case 'generate': {
          const start = list.length
          for (const id of u.picks) {
            if (exists(id) || needsLogin(id)) continue
            const item = {
              id,
              rev: latest(),
              edition: 1,
              copy: adapt(v, id),
              state: '待审稿',
              tries: 0,
              events: [],
            }
            log(item, 'AI 生成渠道稿', true)
            list.push(item)
          }
          u.picks = []
          if (list.length > start) return go(1, start)
          return draw()
        }
        case 'compare':
          return pop(
            '原稿换版 · 仅限 ' + name(x),
            note(
              frozen(x)
                ? '当前任务已锁定，继续核验原提交。'
                : '换版会重新生成这份渠道稿，当前编辑保留在记录中。',
            ) +
              `<details open><summary>新定稿 V${latest()}</summary>${article(v)}</details><details><summary>原定稿 V${x.rev}</summary>${article(source(x))}</details><details><summary>当前渠道稿</summary>${preview(x)}</details>`,
            S('close', '沿用 V' + x.rev, 'outline') +
              (frozen(x) ? '' : S('replace', '改用 V' + latest() + ' 重新适配', 'primary')),
          )
        case 'refine':
          if (!frozen(x)) return refine(x)
          return
        case 'suggest':
          if (!frozen(x)) return suggest(x)
          return
        case 'adopt':
          if (!suggestion || frozen(x)) return
          if (x.state === '待审稿') log(x, '保留 AI 调整前的版本', true)
          modified(x)
          x.copy = suggestion
          suggestion = null
          log(x, '采纳 AI 局部调整', true)
          return go(1)
        case 'redo':
          return pop(
            '恢复平台模板 · ' + name(x),
            note('仅恢复这份稿件的默认平台模板。当前修改可在操作记录中查看。'),
            S('close', '取消', 'outline') + S('replaceOld', '重新适配', 'primary'),
          )
        case 'replace':
        case 'replaceOld':
          if (frozen(x)) return
          log(x, '保留上版稿件', true)
          if (a === 'replace') x.rev = latest()
          x.edition++
          Object.assign(x, {
            copy: adapt(source(x), x.id),
            state: '待审稿',
            blurb: null,
            intent: null,
            draftId: null,
            receipt: null,
          })
          log(x, '重新适配', true)
          return go(1)
        case 'undo':
        case 'restorePic':
          if (frozen(x)) return
          modified(x)
          if (k === 'title') x.copy.title = source(x).title
          else {
            const old = source(x).parts[i],
              p = x.copy.parts[i]
            if (a === 'undo') {
              p.text = old.text
              p.head = ''
            } else {
              swap(x, i, old.photo ?? -1)
              p.cap = old.cap
            }
          }
          return draw(true)
        case 'fix':
          if (frozen(x)) return
          modified(x)
          x.copy.title = (
            '观察记录｜' + x.copy.title.replace(/^(观察记录|观察笔记|读图)｜/, '')
          ).slice(0, site(x).limit)
          if (x.copy.title === x.rejectTitle)
            x.copy.title = ('外观观察｜' + source(x).title).slice(0, site(x).limit)
          return go(1, u.index, 2)
        case 'approve': {
          if (frozen(x)) return
          const errors = ruleErrors(x)
          if (errors.length) {
            go(1, u.index, 2)
            return tip(errors.join(' · '))
          }
          if (x.state !== '草稿已核验') {
            x.state = '待投稿'
            delete x.rejectTitle
            log(x, '人工审阅完成', true)
          }
          return go(2)
        }
        case 'submit':
        case 'draft':
          return authorize(x, a)
        case 'commit':
          if (
            !confirmed ||
            !sc ||
            !['待投稿', '草稿已核验'].includes(x.state) ||
            ruleErrors(x).length
          )
            return
          if (sc === 'wrong') {
            log(x, '账号不符 · 已停止，未提交')
            draw()
            return pop(
              '已停止 · 模拟账号不符',
              note(
                '页面登录身份与 @' +
                  acct(x).uid +
                  ' 不符。没有写入或提交。切回正确账号后请重新确认。',
                'warn',
              ),
              S('close', '模拟切回目标账号', 'primary'),
            )
          }
          x.intent = k
          log(x, k === 'draft' ? '本次仅保存草稿' : '已授权本账号公开一次', true)
          if (sc === 'broken') {
            x.state = '上传中断'
            x.broken = Math.min(1, count(x.copy) - 1)
            log(x, '图 ' + (x.broken + 1) + ' 上传中断')
            return go(2)
          }
          return complete(x, sc === 'lost')
        case 'cancel':
          if (x.state !== '上传中断') return
          log(x, '停止并解除本次授权')
          x.state = '待投稿'
          delete x.intent
          return go(2)
        case 'recover':
          return pop(
            '只读核对原编辑器',
            heading(x) +
              note(
                '回读到前 ' +
                  x.broken +
                  ' 张图片，图 ' +
                  (x.broken + 1) +
                  ' 尚未写入。身份与草稿一致，从缺图处继续，不重复填入正文。',
              ) +
              figure(photos(x.copy)[x.broken]),
            S('close', '稍后处理', 'outline') +
              S('continue', x.intent === 'draft' ? '继续并仅存草稿' : '继续并投稿一次', 'primary'),
          )
        case 'continue':
          if (x.state !== '上传中断') return
          log(x, '已核对并从图 ' + (x.broken + 1) + ' 继续')
          return complete(x)
        case 'unknown':
        case 'review':
        case 'reject':
        case 'pass':
          if (!pending(x)) return
          if (a !== 'unknown') x.receipt = 'R-' + acct(x).uid + '-' + x.tries
          if (a === 'review') x.state = '审核中'
          if (a === 'pass') x.state = '待核验'
          if (a === 'reject') {
            x.state = '退回修改'
            x.rejectTitle = x.copy.title
          }
          log(
            x,
            {
              unknown: '本次未查到回执 · 保留上次结果',
              review: '平台回读 · 审核中',
              pass: '审核通过 · 尚未核验公开页',
              reject: '退回 · 标题需明确是观察记录',
            }[a],
          )
          return go(3)
        case 'mismatch':
          if (!verify(x)) return
          x.state = '公开页不符'
          log(x, '公开页核对失败 · 内容不符')
          return go(3)
        case 'verify':
          if (!verify(x)) return
          return pop(
            '对照公开页面 · 模拟回读',
            heading(x) +
              note(
                '公开可访问 · @' +
                  acct(x).uid +
                  ' · 标题、正文、图序及图注一致。下方为模拟公开页。',
                'success',
              ) +
              preview(x),
            S('close', '暂不确认', 'outline') + S('verified', '确认公开页一致', 'primary'),
          )
        case 'verified':
          if (!verify(x)) return
          x.state = '已发布'
          x.link = 'https://example.invalid/' + acct(x).uid + '/' + x.receipt
          x.share = '《' + x.copy.title + '》\n' + x.copy.lead + '\n' + x.link
          log(x, '已核验公开 · ' + x.receipt, true)
          return go(3)
        case 'public':
          return showPublic(x)
        case 'promote':
          return promote(u.index)
        case 'share':
          if (x.link)
            return pop(
              '交给宣发 · ' + name(x),
              note('仅本地准备。示例链接不可用于真实推广。') +
                `<textarea id="sshare" rows="6">${E(x.share)}</textarea>`,
              S('copy', '复制文案与示例链接', 'primary'),
            )
          return
        case 'copy':
          try {
            await navigator.clipboard.writeText(x.share)
            tip('已复制，未转发')
          } catch {
            dialog.showModal()
            $('sshare').select()
          }
      }
    })
    if (u.promo != null && list[u.promo]?.link) return promote(u.promo)
    draw()
  }
  return { open }
})()
