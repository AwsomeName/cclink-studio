import type { AffairRecord } from '../../shared/owner/affair'
import {
  decisionTitle,
  decisionWorker,
  workerLabel,
  workersOf,
  type Research,
} from '../../shared/owner/research'
import type { Plan } from '../../shared/owner/research'

export const configurationFile = '事务配置.md'
export const scheduleFile = '调度.md'

export function configurationDocument(a: AffairRecord, path: string, revision: number) {
  const r = a.research!
  return (
    [
      documentHeader('owner-configuration', a.id, revision, '事务配置'),
      '## ' + (a.confirmed ? '已确认的约定 · v' + (1 + (r.amendments?.length ?? 0)) : '待确认草案'),
      a.goal,
      '## 范围',
      r.plan?.scope ?? '等待 Bot 提出范围。',
      '## 交付物与验收标准',
      r.plan?.output ?? '等待双方明确交付要求。',
      '## 取证范围',
      '公开 GitHub 仓库：' +
        (r.plan?.repos.join('、') || (r.plan ? '无' : '待拟定')) +
        (a.confirmed ? '（已确认）' : '（尚未授权执行）'),
      '本地参考目录：' + folderLine(r.plan),
      '公开网页：' +
        (r.plan?.web
          ? '最多 ' +
            (r.plan.web.limit + (r.web?.extra ?? 0)) +
            ' 次（搜索、抓取各算 1 次；搜索词和网址会发给所选搜索服务，多家调用分别计费，由 Studio 执行并存档快照）'
          : '不联网。'),
      '## 时间安排',
      r.plan?.timing ?? '未单独约定截止时间或投入上限。',
      ...(r.amendments?.length
        ? [
            '## 约定修订',
            r.amendments
              .map(
                (m, i) =>
                  '- v' + (i + 2) + ' · ' + new Date(m.at).toISOString() + ' · 你确认 · ' + m.text,
              )
              .join('\n'),
          ]
        : []),
      ...(r.proposal
        ? [
            '## 待确认的修订',
            (r.proposal.kind === 'goal' ? '调整目标：' : '扩大来源：') + r.proposal.why,
          ]
        : []),
      '## 执行会话可写目录',
      [path, ...(a.writableSubdirs ?? []).map((d) => '所在项目 / ' + d)].join('\n'),
      '## 实际保存位置',
      path,
    ].join('\n\n') + '\n'
  )
}

/** Folders listed by name only; the grant service holds the actual paths and permissions. */
export function folderLine(plan: Plan | null | undefined) {
  const folders = plan?.folders ?? []
  return folders.length
    ? folders.map((f) => f.label).join('、') + '（只读；所选片段会交给本次使用的模型分析）'
    : '无。'
}

export function documentHeader(kind: string, id: string, revision: number, title: string) {
  return [
    '---',
    'kind: ' + kind,
    'format: 1',
    'affair_id: ' + id,
    'revision: ' + revision,
    '---',
    '',
    '# ' + title,
  ].join('\n')
}

function dispatchState(r: Research, confirmed: boolean, issue: string) {
  if (r.phase === 'error')
    return ['需要处理', issue || '上一步未完成。', '处理原因后，从本事务恢复。']
  if (r.phase === 'decide' && r.block)
    return [
      'Bot · 已停下，等你决定',
      r.block.reason,
      r.proposal
        ? '你确认修订后的约定后，Bot 只补缺口；已核实的原文和核对结论不重做。'
        : '你可以扩大来源、先交付已核实部分，或改目标；照原来源重跑不会得到新证据。',
    ]
  if (!confirmed)
    return [
      '尚未派工',
      r.phase === 'ready' ? '等待你确认当前范围与交付物。' : 'Bot 与你拟定调研约定。',
      '约定经你确认并保存后，Bot 才能派工。',
    ]
  if (r.phase === 'done')
    return [
      '无后续派工',
      'Bot 已核对 ' + r.report!.items.length + ' 条引文。',
      '已完成取证；保存失败时只重试原报告。',
    ]
  if (r.phase === 'reading') {
    const d = r.decisions?.at(-1)
    if (d?.workerReturned)
      return [
        'Studio · 读取原文',
        '执行会话 ' + workerLabel(decisionWorker(d)) + ' 已返回选取的资料。',
        '资料返回后由 Bot 按完成标准核对原文。',
      ]
    if (d?.workerRunId)
      return [
        '执行会话 ' + workerLabel(decisionWorker(d)) + ' · 已接收委托',
        '等待本轮结构化回执。',
        '收到匹配的会话回执后，读取 A 选取的原文并交给 Bot 核对。',
      ]
    if (d?.workerTicket)
      return [
        'Bot · 等待接单回执',
        '已登记本轮委托，尚未取得 A 的运行编号。',
        '先核对原委托，再决定是否需要重新取证。',
      ]
    return [
      'Bot · 准备取证',
      '查找本轮委托所需的候选资料。',
      '找到候选文件后交给本步的执行会话；找不到则由 Bot 复核缺口。',
    ]
  }
  if (r.phase === 'writing')
    return ['执行会话 · 整理结果', '等待原会话交回结果。', 'Bot 逐项核对后决定补查或交付。']
  return [
    'Bot · 核对证据',
    '对照已确认的目标、交付标准与现有原文。',
    '证据不足时说明原因并继续取证；全部关键结论有出处后写报告。',
  ]
}

export function scheduleDocument(a: AffairRecord, revision: number) {
  const r = a.research!
  const [actor, waiting, next] = a.closedAt
    ? ['用户', '交办已关闭', '已结束']
    : dispatchState(r, a.confirmed, a.issue)
  const decision = r.decisions?.at(-1)
  const assignment = r.decisions
    ?.slice()
    .reverse()
    .find((d) => d.kind !== 'deliver')
  return (
    [
      documentHeader('owner-schedule', a.id, revision, '调度'),
      '## 最近记录的步骤',
      actor + '　·　' + waiting,
      decision && '## Bot 的判断',
      decision && decisionTitle(decision) + '：' + decision.reason,
      decision?.choiceReason && '会话选择：' + decision.choiceReason,
      assignment && '## 最近一次委托',
      assignment !== decision && assignment?.reason,
      assignment?.requests
        ?.map(
          (request) => '- ' + request.repo + ' · ' + (request.terms.join('、') || '项目 README'),
        )
        .join('\n'),
      assignment?.ask && '本步问题：' + assignment.ask,
      assignment?.deliverable && '要交回：' + assignment.deliverable,
      assignment?.doneWhen && '完成标准：' + assignment.doneWhen,
      assignment?.withdrawn && '这一步在派出前被你撤回，未执行。',
      assignment?.verdict &&
        '验收：' + (assignment.verdict.met ? '满足' : '未满足') + ' · ' + assignment.verdict.note,
      assignment?.workerRunId &&
        '会话：owner-' +
          a.id +
          '-' +
          decisionWorker(assignment) +
          '　·　运行：' +
          assignment.workerRunId,
      workersOf(r).length > 0 && '## 执行会话',
      workersOf(r)
        .map((w) => '- ' + workerLabel(w.key) + '：' + w.purpose + '（' + w.reason + '）')
        .join('\n'),
      '## 继续条件与下一步',
      next,
      '## 触发方式',
      '按本事务的确认与执行回执推进，无定时安排。',
    ]
      .filter(Boolean)
      .join('\n\n') + '\n'
  )
}
