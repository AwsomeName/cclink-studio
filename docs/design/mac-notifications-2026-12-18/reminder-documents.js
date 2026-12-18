// Local interaction demo. The textarea, dialogue and export share one document per plan.
// A real implementation must validate and persist in main before updating the schedule.
let opened = null
const notes = new Map()
const exchanges = new Map()
const messages = {}
const reminderText = (i) => messages[i] ?? rows[i][2]
const weekly = {
  result: '成功',
  message: '周报已生成，记得检查草稿',
  paused: false,
  run: 0,
}
const isoDay = (d) => new Date(Date.UTC(2026, 11, 18 + d)).toISOString().slice(0, 10)
function describeDoc(key) {
  const routine = key === 'routine',
    event = key === 'weekly'
  const single = singles[key]
  const name = routine ? '日常作息' : event ? '周报进展' : '单次提醒-' + -key
  const scope = routine ? groupScope : event ? 'project' : single.scope
  const path =
    (scope === 'project' ? '产品研发/提醒/本机/' : 'Studio 个人/提醒/') + name + '.reminder.md'
  const dateRule =
    repeat === 2
      ? '每天'
      : repeat === 1
        ? isoDay(start) + ' 至 ' + isoDay(start + 2)
        : isoDay(start)
  const rules = routine
    ? [...chosen]
        .sort((a, b) => trigger(a) - trigger(b))
        .map((i) => [i, dateRule + ' ' + hm(trigger(i)), reminderText(i)])
    : event
      ? [['report', '周报生成 · 运行' + weekly.result, weekly.message]]
      : [[key, isoDay(day(single.at)) + ' ' + hm(single.at), single.text]]
  const id = routine ? 1 : event ? 2 : 2 - key
  const header = [
    '---',
    'cclink: reminder/1',
    'id: 872f3352-bd14-43b5-9013-' + String(id).padStart(12, '0'),
    'title: ' + name,
    'timezone: Asia/Shanghai',
  ]
  if (event) header.push('taskId: 1b46219d-7311-408c-9c52-abdae8b38dcb')
  header.push('---', '', '## 提醒', '', '| 编号 | 触发规则 | 通知内容 |', '| --- | --- | --- |')
  const line = ([i, rule, text]) =>
    '| ' + i + ' | ' + rule + ' | ' + text.replaceAll('|', '&#124;') + ' |'
  const raw = [...header, ...rules.map(line), '', notes.get(key) ?? ''].join('\n')
  return { key, routine, event, single, scope, path, name, rules, header, raw, line }
}
function docLink(key) {
  const d = describeDoc(key)
  return `<div class="doclink"><span>${d.name}.reminder.md</span>${btn('打开文档', "openDoc('" + key + "')", 'link')}${btn('让 Agent 修改', "openDoc('" + key + "',true)", 'link')}</div>`
}
function weeklyCard() {
  return `<div class="box"><div class="line"><h2>周报进展</h2>${btn(weekly.paused ? '恢复条件提醒' : '暂停条件提醒', 'weekly.paused=!weekly.paused;enter(3)')}</div>
 <small class="scope">项目 · 产品研发</small>　<small>条件提醒 · 周报生成 · 运行${weekly.result}</small>
 <p>${esc(weekly.message)}</p>${docLink('weekly')}</div>`
}
function openDoc(key, focusChat = false) {
  opened = key === 'routine' || key === 'weekly' ? key : Number(key)
  banner = null
  notice = ''
  editing = null
  draw()
  $(focusChat ? 'chat' : 'original').focus({ preventScroll: true })
  $('app').scrollIntoView({ block: 'nearest' })
}
function sample(d) {
  if (d.event) return weekly.result === '成功' ? '以后周报只在失败时提醒我' : '改成周报成功时提醒我'
  const row = d.rules.find((r) => r[2].includes('喝水')) ?? d.rules[0]
  const at = mins(row[1].slice(-5))
  return (
    '把' +
    (row[2].includes('喝水') ? '喝水' : row[1].slice(-5)) +
    '提醒改到 ' +
    hm(at > 5 ? at - 5 : at + 5)
  )
}
function docPage() {
  const d = describeDoc(opened)
  const reply = exchanges.get(opened)
  const isPaused = d.routine ? paused : d.event ? weekly.paused : d.single.paused
  return `<div class="line"><h1>${d.name}.reminder.md</h1>${btn('返回提醒计划', 'manage(describeDoc(opened).scope)')}</div>
 <div class="line"><small>${d.path}</small><span class="status">${isPaused ? '已暂停' : d.event ? '等待周报生成事件' : '定时提醒'}</span></div>
 <div class="dialogue">
 <div class="line"><strong>对话修改</strong><small>模拟 Agent · 只修改当前文档</small></div>
 <form onsubmit="askDemo(event)"><input id="chat" aria-label="对话修改提醒" value="${esc(reply?.request ?? sample(d))}" maxlength="120"><button class="primary">发送</button></form>
 <div id="diff" role="status">${reply ? esc(reply.result) : d.event ? '可试「成功时提醒我」或「只在失败时提醒我」' : '可按关键词或原时间指定一项，例如「把 ' + d.rules[0][1].slice(-5) + ' 改到 09:15」。'}</div></div>
 <div class="line"><strong>Markdown 原文</strong>${btn('下载 .md', 'exportDoc()', 'link')}</div>
 <textarea id="original" spellcheck="false" aria-label="Markdown 原文" oninput="document.getElementById('diff').textContent='手动修改尚未保存。' ">${esc(d.raw)}</textarea>
 <div class="line"><small>可改规则、通知内容和表格后的备注。</small>${btn('保存修改', 'applyDoc()', 'primary')}</div>
 <div id="issue" role="alert"></div>`
}
function docGuide() {
  const d = describeDoc(opened)
  const first = upcoming().find((x) => (d.routine ? x.i >= 0 : x.i === d.key))
  if (d.event)
    return (
      '<h2>模拟周报生成结果</h2><p>当前条件为运行' +
      weekly.result +
      '。试试发送相反的结果。</p><div class="flex">' +
      btn('模拟成功', "simulateResult('成功')") +
      btn('模拟失败', "simulateResult('失败')") +
      '</div>'
    )
  return (
    '<h2>模拟时钟</h2><p>' +
    (first ? stamp(first.at) + ' · ' + esc(first.text) : '此文档没有待触发的提醒。') +
    '</p>' +
    (first ? btn('模拟到 ' + hm(first.at), 'simulateTime(' + first.at + ')', 'primary wide') : '')
  )
}
function cleanEditor() {
  if (opened !== null && $('original') && $('original').value !== describeDoc(opened).raw) {
    $('issue').textContent = '原文里还有未保存的手动修改，请先保存或还原。'
    return false
  }
  return true
}
function simulateResult(result) {
  if (!cleanEditor()) return
  weekly.run++
  if (weekly.paused || weekly.result !== result) {
    banner = null
    notice =
      '第 ' +
      weekly.run +
      ' 次运行' +
      result +
      '。' +
      (weekly.paused ? '已暂停。' : '条件未命中，未发送。')
    draw()
    return
  }
  push('condition', weekly.message, '周报生成 · 第 ' + weekly.run + ' 次运行' + result, 'weekly')
}
function simulateTime(at) {
  if (!cleanEditor()) return
  now = at
  if (opened === 'routine') {
    const i = [...chosen].find((i) => trigger(i) === at % 1440)
    states[i] = '已到时'
    push('schedule', reminderText(i), hm(at) + ' · 日常作息', 'r' + i)
  } else {
    const item = singles[opened]
    item.state = '已到时'
    push('schedule', item.text, hm(at) + ' · 单次提醒', 'single' + opened)
  }
}
function askDemo(event) {
  event.preventDefault()
  if (!cleanEditor()) return
  const d = describeDoc(opened)
  const request = $('chat').value.trim()
  const times = request.match(/(?:[01]\d|2[0-3]):[0-5]\d/g) ?? []
  const output = $('diff')
  let revised, match
  if (d.event) {
    const target = request.includes('失败') ? '失败' : request.includes('成功') ? '成功' : ''
    if (!target || (request.includes('失败') && request.includes('成功'))) {
      output.textContent = '请明确是成功还是失败时提醒。'
      return
    }
    match = d.rules[0]
    revised = [
      'report',
      '周报生成 · 运行' + target,
      target === '成功' ? '周报已生成，记得检查草稿' : '周报生成失败，请查看运行记录',
    ]
  } else {
    const candidates = d.rules.filter(
      (r) =>
        (times.length === 2 && r[1].endsWith(times[0])) ||
        request.includes(r[2]) ||
        r[2].split('、').some((part) => part && request.includes(part)) ||
        d.rules.length === 1,
    )
    if (candidates.length !== 1 || !times.length || times.length > 2) {
      output.textContent =
        '请指定一条提醒和目标时间，例如「把 ' + d.rules[0][1].slice(-5) + ' 改到 10:25」。'
      return
    }
    match = candidates[0]
    revised = [match[0], match[1].slice(0, -5) + times.at(-1), match[2]]
  }
  const before = d.line(match),
    after = d.line(revised)
  if (before === after) {
    output.textContent = '当前规则已经符合要求。'
    return
  }
  applyDoc(
    d.raw.replace(before, () => after),
    match.slice(1).join('　') + ' → ' + revised.slice(1).join('　'),
  )
}
function applyDoc(raw = $('original').value, change = '') {
  const d = describeDoc(opened)
  const lines = raw.replaceAll('\r', '').split('\n')
  const fail = (message) => {
    $('issue').textContent = message + ' 未写入，原规则保持不变。'
  }
  if (d.header.some((s, i) => lines[i] !== s)) return fail('演示只允许修改表格内容和备注。')
  const patch = []
  for (const [n, [i, old]] of d.rules.entries()) {
    const index = d.header.length + n
    const cells = lines[index]?.split('|').map((s) => s.trim()) ?? []
    if (cells.length !== 5 || cells[0] || cells[4] || cells[1] !== String(i) || !cells[3])
      return fail('请检查第 ' + (index + 1) + ' 行的编号、分隔符和内容。')
    const rule = cells[2],
      message = cells[3].replaceAll('&#124;', '|')
    if (d.event) {
      if (!/^周报生成 · 运行(成功|失败)$/.test(rule)) return fail('条件仅支持周报生成成功或失败。')
      patch.push(() => {
        weekly.result = rule.slice(-2)
        weekly.message = message
      })
    } else {
      if (
        old.slice(0, -5) !== rule.slice(0, -5) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(rule.slice(-5))
      )
        return fail('第 ' + (index + 1) + ' 行请保留日期规则，用 HH:mm 表示提醒时间。')
      const at = mins(rule.slice(-5))
      if (d.routine)
        patch.push(() => {
          overrides[i] = at
          messages[i] = message
        })
      else {
        const next = day(d.single.at) * 1440 + at
        if (next <= now) return fail('这个单次提醒已经过期。')
        patch.push(() => {
          d.single.at = next
          d.single.text = message
        })
      }
    }
  }
  const rest = lines.slice(d.header.length + d.rules.length)
  if (rest[0] !== '' || rest.some((r) => r.trim().startsWith('|')))
    return fail('表格之后留一行空白再添加备注，演示不支持手动增删行。')
  exchanges.set(opened, {
    request: change ? $('chat').value : sample(d),
    result: change ? '已更新 · ' + change : '已保存，两个入口已刷新。',
  })
  patch.forEach((save) => save())
  notes.set(opened, rest.slice(1).join('\n'))
  notice = '已更新模拟文档。'
  banner = null
  draw()
}
function exportDoc() {
  if (!cleanEditor()) return
  const d = describeDoc(opened)
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([d.raw], { type: 'text/markdown;charset=utf-8' }))
  a.download = d.name + '.reminder.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
