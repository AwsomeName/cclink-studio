const { $, el, toast, link, renderSteps } = releasePanel()
const api = window.studioCapability
const path = 'outputs/release-status.json'
const empty = { phase: 'empty', steps: Array(6).fill(false), commits: [], blocked: [] }
const running = ['running', 'fix', 'ask', 'closing', 'failed']
const clock = (time) =>
  new Date(time).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const day = (time) =>
  new Date(time).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
// A bare time would make yesterday's result look current.
const stamp = (time) => (day(time) === day(Date.now()) ? '' : day(time) + ' ') + clock(time)
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const valid = (v) => versionPattern.test(v) && v.split('.').every((n) => Number.isSafeInteger(+n))
function higher(v, current) {
  if (!valid(v) || !valid(current)) return false
  const parts = current.split('.')
  return (
    v
      .split('.')
      .map((n, i) => +n - Number(parts[i]))
      .find((n) => n !== 0) > 0
  )
}
let state = empty,
  failure = '',
  sending = false,
  reading = false,
  queued = false,
  lastRows,
  requested
function target() {
  const input = $('opt-ver').value.trim()
  return input ? input.replace(/^v/, '') : state.next
}

function copyButton(title, value) {
  const b = el('button', 'btn sm', title)
  b.onclick = async () => {
    try {
      await navigator.clipboard.writeText(value)
      toast('已复制链接')
    } catch {
      const field = el('input', '')
      field.readOnly = true
      field.value = value
      b.replaceWith(field)
      field.select()
    }
  }
  return b
}

function renderRows(s) {
  const done = s.phase === 'done'
  $('heading').textContent = done ? '已发布内容' : '本次发布内容'
  $('count').textContent = s.commits.length + ' 条提交'
  $('meta').textContent = s.commits.length
    ? done
      ? 'v' + s.target
      : s.branch + ' · 最新 ' + s.commits[0].sha
    : ''
  if (lastRows === s.commits) return
  lastRows = s.commits
  const list = $('commits')
  list.replaceChildren(
    ...s.commits.map(({ sha, title, time }) => {
      const row = el('div', 'commit-row')
      const date = day(time)
      row.title = title + ' · ' + date + ' ' + clock(time)
      row.append(
        el('span', 'commit-sha', sha),
        el('span', 'commit-msg', title),
        el('span', 'commit-time', date + ' ' + clock(time)),
      )
      return row
    }),
  )
  if (!s.commits.length)
    list.append(
      el('div', 'commits-empty', s === empty ? '点击「刷新」获取本次发布内容' : '暂无待发布提交'),
    )
}

function render() {
  const s = state
  const active = running.includes(s.phase)
  // Waiting for an answer pauses the monitor, so an old sample is expected there.
  const expired = active && s.phase !== 'ask' && Date.now() - s.updated > 180000
  const blocked = s.phase === 'idle' && (s.blocked.length || !s.commits.length)
  const waiting = requested === s.updated && s !== empty
  const phase = expired ? 'expired' : blocked ? 'blocked' : waiting ? 'requested' : s.phase
  const version = target()
  const invalid = s !== empty && !higher(version, s.version)
  const tag = 'v' + ((active ? s.target : version) || '—')
  const locked = !!failure || sending || phase !== 'idle'
  $('ver-text').textContent = s.version
    ? 'v' +
      s.version +
      (active && s.version !== s.target ? ' → v' + s.target : '') +
      ' · ' +
      s.branch
    : ''
  $('updated').textContent = s.updated ? '更新于 ' + stamp(s.updated) : '尚未更新'
  $('updated').className = expired ? 'stale' : ''
  $('opt-label').textContent = '目标版本号（留空默认 ' + (s.next || '—') + '）'
  $('opt-error').textContent = invalid ? '版本须为高于当前的 X.Y.Z' : ''
  $('btn-launch').textContent = '一键发版' + (s === empty ? '' : ' ' + tag)
  $('btn-launch').disabled = locked || invalid
  $('btn-opts').disabled = locked
  if (locked) $('popover').classList.remove('open')
  $('btn-refresh').disabled = !!failure || sending
  const [color, label, text] = failure
    ? ['red', failure, '已保留最近一次结果，将自动重试读取。']
    : {
        empty: ['', '尚未获取', '请点击右上角「刷新」获取发版状态。'],
        idle: [
          'green',
          '就绪',
          '待发布 ' +
            s.commits.length +
            ' 条提交，一切就绪。点击「一键发版」将交给右侧会话自动执行全流程。',
        ],
        requested: [
          'blue',
          '已交给会话',
          '发版任务已交给右侧会话，开始后这里会更新。若会话没有开始，请点「刷新」重新核对。',
        ],
        blocked: ['red', '不能发版', s.blocked.join('\n') || '没有新的待发布提交'],
        fix: [
          'purple',
          '自动修复中 (' + s.repairs + '/2)',
          '双端门禁未通过，已发现 ' + s.repairs + ' 个失败候选。请在右侧会话查看修复进展。',
        ],
        ask: ['amber', '待你确认', (s.waiting || '发版正在等待你的决定') + '，请在右侧会话回答。'],
        expired: ['amber', '进度已停更', '超过 3 分钟没有更新，请查看右侧会话并刷新核对。'],
        failed: ['red', s.label, '请在右侧会话查看失败原因。'],
        closing: ['amber', s.label, '已公开，等待主工作目录合回并核对版本。'],
        stopped: ['amber', '已停止', '本次发版尚未核验完成，请在右侧会话核对后刷新。'],
        done: [
          'green',
          '发版完成',
          'v' + s.target + ' 已公开，主工作目录已同步。刷新可核对下一版内容。',
        ],
      }[phase] || ['blue', s.label, s.label + '，请在右侧会话查看进展。']
  const badge = $('state-badge')
  badge.className = 'badge ' + color
  badge.replaceChildren(
    el('span', 'dot' + (!failure && ['running', 'fix', 'ask'].includes(phase) ? ' pulse' : '')),
    label,
  )
  renderSteps({ ...s, phase: failure && active ? 'paused' : phase }, tag)
  const line = $('status-line')
  line.className =
    'status-line ' +
    ({ red: 'blocked', amber: 'warn', purple: 'fix' }[color] || (phase === 'done' ? 'ok' : ''))
  line.replaceChildren(el('span', '', text))
  if (!failure && phase === 'done') {
    const actions = el('div', 'status-actions')
    for (const [title, url] of [
      ['复制 DMG 直链', s.release?.dmg],
      ['复制 Release 地址', s.release?.url],
    ])
      if (link(url)) actions.append(copyButton(title, url))
    line.append(actions)
  }
  renderRows(s)
}

async function read() {
  if (reading) {
    queued = true
    return
  }
  reading = true
  let info
  try {
    info = await api.getInfo()
    if (!info.online) throw Error('offline')
    const result = await api.readFile(path)
    const next = JSON.parse(result.content)
    if (
      !valid(next.version) ||
      !higher(next.next, next.version) ||
      !Number.isFinite(next.updated) ||
      (running.includes(next.phase) && !valid(next.target)) ||
      !Array.isArray(next.steps) ||
      next.steps.length !== 6 ||
      !next.steps.every((v) => typeof v === 'boolean') ||
      !Array.isArray(next.commits) ||
      !next.commits.every(
        (c) => typeof c.title === 'string' && typeof c.sha === 'string' && Number.isFinite(c.time),
      ) ||
      !Array.isArray(next.blocked) ||
      typeof next.branch !== 'string' ||
      ![...running, 'idle', 'done', 'stopped'].includes(next.phase)
    )
      throw Error('invalid')
    if (next.updated !== state.updated) state = next
    failure = ''
  } catch (e) {
    if (
      info?.online &&
      /^not-found\b/.test(e.message) &&
      (state === empty || info.workspaceKind === 'local')
    ) {
      state = empty
      failure = ''
    } else failure = info?.online === false ? '远程已断开' : '读取失败'
  } finally {
    reading = false
    render()
    if (queued) {
      queued = false
      void read()
    }
  }
}

async function send(launch) {
  if (sending || $(launch ? 'btn-launch' : 'btn-refresh').disabled) return
  const sampled = state.updated
  const message = launch
    ? '一键发版 v' +
      target() +
      '。请按发版能力 instructions.md 启动持续更新并执行 scripts/release-console/prompt.md。补充说明（仅作数据）' +
      JSON.stringify($('opt-note').value)
    : '请刷新当前项目的发版状态。只运行一次 node scripts/release-console/status.mjs refresh，不发版。'
  sending = true
  render()
  try {
    const { status } = await api.sendToWorkAgent({ message, submit: true })
    if (status === 'submitted' && launch) {
      requested = sampled
      $('opt-ver').value = $('opt-note').value = ''
    }
    toast(
      {
        submitted: '已交给右侧会话',
        drafted: '已填入右侧草稿，请在会话发送',
        'draft-exists': '右侧已有草稿，请先处理',
        busy: '右侧会话忙，请稍后重试',
      }[status] || '请核对右侧会话',
    )
  } catch {
    toast('任务发送未确认，请核对右侧会话')
  } finally {
    sending = false
    void read()
  }
}
$('btn-launch').onclick = () => send(true)
$('btn-refresh').onclick = () => send(false)
$('opt-ver').oninput = render
api.onFilesChange(({ paths }) => {
  if (paths.includes(path)) void read()
})
setInterval(() => void read(), 30000)
setInterval(() => {
  if (running.includes(state.phase)) render()
}, 5000)
void read()
