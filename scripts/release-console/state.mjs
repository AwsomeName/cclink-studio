import { compareStableVersions, incrementPatch } from '../oss-release.mjs'

export function targetVersion(input, current) {
  const version = input?.trim().replace(/^v/, '') || incrementPatch(current)
  if (
    !version.split('.').every((n) => Number.isSafeInteger(Number(n)) && String(Number(n)) === n) ||
    compareStableVersions(version, current) <= 0
  )
    throw Error('版本须为高于当前的 X.Y.Z')
  return version
}

export function blockers(git, cloud, host, version) {
  const reasons = []
  if (git.primary === false) reasons.push('当前项目不是主工作目录')
  if (git.branch !== 'main') reasons.push('当前分支不是 main')
  if (cloud.contents?.length === 0) reasons.push('没有新的待发布提交')
  if (host.concurrent) reasons.push('已有发版任务进行中')
  if (git.operation) reasons.push('Git 操作未结束 ' + git.operation)
  if (host.other) reasons.push('已有发版会话运行')
  for (const lock of git.locks) {
    if (lock.active || lock.primary) reasons.push(lock.label)
  }
  if (cloud.active) reasons.push('release-oss 正在排队或运行')
  if (git.tags.has('v' + version) || cloud.tags.has('v' + version)) reasons.push('目标 Tag 已存在')
  return reasons
}

export function questions(pending = []) {
  return pending.map(({ interactionId, kind, request }) => ({
    interactionId,
    kind,
    items: (kind === 'requestUserInputAsync'
      ? [{ ...request, id: 'answer' }]
      : request.questions
    ).map((q) => ({
      id: q.id,
      title: q.question || q.title || q.header,
      options: (q.options || []).map((o) => (typeof o === 'string' ? o : o.label)),
    })),
  }))
}

export function answerBody(question, values) {
  if (
    !question?.items.length ||
    !Array.isArray(values) ||
    values.length !== question.items.length ||
    values.some((v) => typeof v !== 'string' || !v.trim())
  )
    throw Error('请回答全部问题')
  if (question.kind === 'requestUserInputAsync') return { answer: values[0] }
  if (question.kind !== 'requestUserInput') throw Error('未知问题类型')
  return {
    answers: Object.fromEntries(question.items.map(({ id }, i) => [id, { answers: [values[i]] }])),
  }
}

// Only the first source commit is the integration proof. Later pushes replace the gate SHA.
// With local facts, the starting remote only counts when nothing local is ahead of it.
// Otherwise it is the previous release, and its checks say nothing about this one.
export function candidates(run, cloud, git) {
  const chain = cloud.chain || []
  const last = chain.at(-1)
  const version = last?.version === run.version && last.sha === cloud.tagSha ? last : null
  if (cloud.tagSha && !version)
    return { first: null, current: undefined, version: null, pushed: false }
  const source = version ? chain.slice(0, -1) : chain
  const direct =
    !source.length && (version ? version.parent === run.remote : cloud.remote === run.remote)
  const tree = run.local === run.remote ? run.tree : cloud.baseTree
  const baseline = !git || run.local === run.remote || (!!tree && git.fastForwardTree === tree)
  const first = source[0] || (direct && tree && baseline ? { sha: run.remote, tree } : null)
  const current = source.at(-1)?.sha || first?.sha
  return {
    first,
    current,
    version,
    pushed: !!current && (cloud.remote === current || version?.parent === current),
  }
}

export function evidence(run, git, cloud) {
  const fresh = cloud.runId === run.runId && cloud.at > run.started && git.at > run.started
  const { current, version } = candidates(run, cloud, git)
  // The verified version commit was remote main at the atomic tag push.
  const synced = run.synced || (fresh && git.commits.has(version?.sha || cloud.remote))
  const failed = new Set(run.failed)
  if (fresh) for (const sha of cloud.failed || []) failed.add(sha)
  if (
    fresh &&
    current &&
    cloud.checks?.sha === current &&
    [cloud.checks.linux, cloud.checks.mac].includes('failed')
  )
    failed.add(current)
  return {
    synced: !!synced,
    failed: [...failed],
    reviewed: (fresh && cloud.reviewed) || run.reviewed,
  }
}

export function stopPids(run, locks, pids = []) {
  return [
    ...new Set([
      ...pids,
      ...locks
        .filter(
          (l) =>
            l.active &&
            (l.runId === run.runId ||
              (l.primary && l.kind !== 'local' && !(Date.parse(l.startedAt) < run.started))),
        )
        .map((l) => l.pid),
    ]),
  ]
}
const stopped = new Set(['completed', 'interrupted', 'failed'])
export function project(run, git, cloud, host, errors = []) {
  const pending = questions(host.thread?.pendingQuestions)
  const status = host.thread?.status
  const terminal = stopped.has(status)
  const view = {
    pending,
    status,
    errors,
    phase: 'idle',
    label: '就绪 · 可一键发版',
    steps: Array(6).fill(false),
    repairs: 0,
  }
  if (!run) return errors.length ? { ...view, label: '事实过期' } : view
  if (run.stopped)
    return {
      ...view,
      phase: 'stopped',
      label: '已停止',
      terminal: true,
      pending: [],
      tagged: run.stopped.tagged,
    }
  if (run.testComplete)
    return { ...view, phase: 'testComplete', label: '测试完成', terminal: true, pending: [] }
  if (run.finished)
    return {
      ...view,
      phase: 'done',
      label: '发版成功',
      steps: Array(6).fill(true),
      tagged: true,
      terminal: true,
      current: run.finished.current,
      checks: run.finished.checks,
      repairs: run.finished.repairs,
      workflow: 'success',
      workflowRunId: run.finished.workflowRunId,
    }
  if (!run.threadId && run.dispatchFailure) {
    const { kind, attempts, reason } = run.dispatchFailure
    return {
      ...view,
      phase: 'dispatchFailed',
      label: kind === 'blocked' ? '派发受阻' : kind === 'rejected' ? '派发被拒绝' : '派发结果不明',
      reason,
      canAbandon: attempts >= 2,
    }
  }
  const { first, current, version, pushed } = candidates(run, cloud, git)
  const { synced, failed } = evidence(run, git, cloud)
  const fresh =
    !errors.length && cloud.runId === run.runId && cloud.at > run.started && git.at > run.started
  const integrated =
    !!first &&
    git.trees.has(first.tree) &&
    (first.sha !== run.remote ||
      run.local === run.remote ||
      (git.commits.has(run.remote) && git.fastForwardTree === first.tree))
  const checks = fresh && current && cloud.checks?.sha === current ? cloud.checks : {}
  const passed = checks.linux === 'success' && checks.mac === 'success'
  const published =
    !!version && !!cloud.workflowRunId && !!cloud.workflowSha && cloud.workflow === 'success'
  const visible = fresh && cloud.release?.tag === 'v' + run.version && cloud.release.public
  const local =
    !!version &&
    git.branch === 'main' &&
    git.commits.has(version.sha) &&
    git.version === run.version
  const steps = [
    synced,
    integrated,
    pushed,
    passed,
    published,
    !!(visible && cloud.release.complete && local),
  ].map((ok) => fresh && ok)
  Object.assign(view, {
    steps,
    repairs: failed.length,
    current,
    checks,
    tagged: !!cloud.tagSha,
    workflow: fresh ? cloud.workflow : undefined,
    workflowRunId: cloud.workflowRunId,
    retry: cloud.retry,
    terminal,
  })
  const show = (phase, label, extra = {}) => ({ ...view, phase, label, ...extra })
  if (run.stop) {
    view.pending = []
    if (errors.length || host.uncertain || (!terminal && run.cancelError))
      return show('uncertain', '无法确认是否已停', { reason: run.cancelError || host.uncertain })
    if (!terminal || host.checkedStop !== run.stop) return show('stopping', '正在核对停止结果')
    const pids = stopPids(run, git.locks, host.pids)
    if (pids.length) return show('residual', '会话已停，本机发布进程仍在运行', { pids })
    return show('stopping', '正在核对停止结果')
  }
  if (run.waiting || pending.length) return show('ask', '等待你确认')
  if (steps.every(Boolean) && !run.test && (run.threadId || run.studio))
    return show('done', '发版成功')
  if (visible && !local && !run.test) return show('closing', '发版收尾未完成', { resume: terminal })
  if (run.test && status === 'completed' && !errors.length) return show('testComplete', '测试完成')
  if (terminal) return show('paused', '会话已停止，发版未完成', { resume: true })
  if (errors.length) return show('stale', '事实过期')
  if (!run.threadId && !run.studio) return show('dispatch', '正在派发会话')
  if (view.workflow && view.workflow !== 'success') {
    if (['failure', 'cancelled', 'timed_out', 'action_required', 'skipped'].includes(view.workflow))
      return show('failed', view.retry ? '云端重试失败' : '云端打包失败')
    if (view.workflow === 'verifying') return show('running', '等待公开构建记录')
    if (view.workflow === 'confirming') return show('running', '云端运行中，正在核对 Tag')
    return show('running', view.retry ? '云端重试中' : '云端打包中')
  }
  if (fresh && [checks.mac, checks.linux].includes('failed')) return show('fix', '自动修复中')
  return show(
    'running',
    run.test
      ? '测试任务运行中'
      : ['同步远端中', '整理并合入', '推送与冻结', '门禁检查中', '打 Tag 打包', '核对发布结果'][
          steps.indexOf(false)
        ] || '运行中',
  )
}
