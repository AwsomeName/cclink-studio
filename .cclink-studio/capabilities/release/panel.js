globalThis.releasePanel = () => {
  const $ = (id) => document.getElementById(id)
  const el = (name, cls, text = '') => {
    const node = document.createElement(name)
    node.className = cls
    node.textContent = text
    return node
  }
  let timer
  function toast(text) {
    $('toast').textContent = text
    $('toast').classList.add('show')
    clearTimeout(timer)
    timer = setTimeout(() => $('toast').classList.remove('show'), 4000)
  }
  function link(value) {
    try {
      const url = new URL(value)
      if (
        url.origin === 'https://github.com' &&
        !url.username &&
        !url.password &&
        url.pathname.startsWith('/AwsomeName/cclink-studio/releases/')
      )
        return url.href
    } catch {
      return null
    }
  }
  const steps = ['同步远端', '整理并合入', '推送与冻结', '门禁与修复', '打 Tag 打包', '已发布']
  const short = (value) => value?.slice(0, 9) || '—'
  function renderSteps(s, tag) {
    const index = s.steps.indexOf(false)
    $('stepper').replaceChildren(
      ...steps.map((name, i) => {
        const active =
          i === index &&
          (s.runId || s.target) &&
          ![
            'paused',
            'uncertain',
            'testComplete',
            'stopped',
            'residual',
            'stopping',
            'stale',
            'dispatchFailed',
          ].includes(s.phase)
        const cls = s.steps[i]
          ? 'done'
          : active
            ? { expired: 'wait', ask: 'wait', fix: 'fix', closing: 'fail', failed: 'fail' }[
                s.phase
              ] || 'run'
            : ''
        const step = el('div', 'step ' + cls),
          labels = el('div', 'step-text')
        let sub = s.steps[i] ? '已完成' : s.runId || s.target ? '等待中' : '待执行'
        if (i === 4 && !s.steps[i] && tag) sub = tag
        if (active)
          sub =
            {
              wait: s.phase === 'expired' ? '进度已停更' : '待你确认',
              fix: '修复中 ' + s.repairs + '/2',
              fail: s.phase === 'closing' ? '待合回' : '打包失败',
            }[cls] || '进行中'
        if (i === 2 && s.steps[i]) sub = short(s.current)
        if (i === 3 && s.steps[i]) sub = s.repairs ? '通过（修' + s.repairs + '次）' : '全部通过'
        if (i === 4 && s.workflow && !s.steps[i] && cls !== 'wait') sub = workflowLabel(s)
        if (s.phase === 'empty') sub = '未获取'
        if (s.phase === 'blocked') sub = '待执行'
        labels.append(el('div', 'step-name', name), el('div', 'step-sub', sub))
        step.append(
          el(
            'span',
            'step-num',
            { done: '✓', run: '●', fix: '⚙', wait: '!', fail: '✕' }[cls] || i + 1,
          ),
          labels,
        )
        return step
      }),
    )
  }
  function workflowLabel(s) {
    if (s.workflow === 'confirming') return '运行中，待核对 Tag'
    if (s.workflow === 'verifying') return '等待构建记录'
    if (s.workflow === 'success') return '已成功'
    const action = s.retry ? '重试' : '打包'
    if (s.workflow === 'in_progress') return action + '中'
    if (['queued', 'pending', 'waiting', 'requested'].includes(s.workflow)) return action + '排队中'
    return action + '失败'
  }
  $('btn-opts').onclick = () => $('popover').classList.toggle('open')
  document.addEventListener('click', (e) => {
    if (!$('popover').contains(e.target) && e.target !== $('btn-opts'))
      $('popover').classList.remove('open')
  })

  return { $, el, toast, link, short, renderSteps, workflowLabel }
}
