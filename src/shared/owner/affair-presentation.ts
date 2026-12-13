import type { ToolConfirmationRequest } from '../agent-protocol'
import { affairDelivered, PAUSED_OWNER_DISABLED, type Affair, type HomeLocation } from './affair'
import { revisedAgreement } from './desk-revision'
import { parseOwnerConversation, type OwnerProfile } from './profile'
import { amendmentText } from './amendment'
import { pendingSkips, planSources, sourceLabel } from './research'
import { unfinishedWorker } from './research-work-core'

export interface AffairRuntimeFacts {
  viewedDeliveryAt?: number
  now: number
  runtimeBusy?: boolean
  runtimeQueued?: boolean
  answering?: { questionId: string; queued?: boolean }
  workerLoading?: boolean
  pendingPermissions?: readonly ToolConfirmationRequest[]
  owner?: Pick<OwnerProfile, 'id' | 'status' | 'name' | 'doNotDisturb'>
  deletedOwnerName?: string
  ownerBusyElsewhere?: boolean
  homeLocation?: HomeLocation
  directoryConflict?: boolean
  canReassign?: boolean
}

type Command =
  | 'retrySave'
  | 'loadSaved'
  | 'diagnostics'
  | 'repairHome'
  | 'personalHome'
  | 'assign'
  | 'allow'
  | 'deny'
  | 'pause'
  | 'log'
  | 'resume'
  | 'reassign'
  | 'ownerBoard'
  | 'confirm'
  | 'acceptDesk'
  | 'rejectDesk'
  | 'acceptRevision'
  | 'withdraw'
  | 'discuss'
  | 'sources'
  | 'folders'
  | 'continue'
  | 'grant'
  | 'decline'
  | 'partial'
  | 'recover'
  | 'restart'
  | 'draft'
  | 'redraft'
  | 'closeDelivery'
  | 'followUp'
  | 'report'
  | 'export'
  | 'selectAgentExcerpts'
  | 'selectLocalExcerpts'
  | 'excerpt'
  | 'stopExcerpt'
  | 'newAffair'
export interface PresentationAction {
  kind: Command
  label: string
  target?: string
}
const action = (kind: Command, label: string, target?: string): PresentationAction => ({
  kind,
  label,
  target,
})
export type AffairTone = 'error' | 'wait' | 'warn' | 'run' | 'paused' | 'done'
export interface AffairPresentation {
  plan?: NonNullable<Affair['research']>['plan']
  botWorking: boolean
  lifecycle: 'active' | 'done'
  group: 'wait' | 'active' | 'paused' | 'done'
  tone: AffairTone
  label: string
  stageIndex: 1 | 2 | 3 | 4
  blocker: string
  summary: string
  evidence: string[]
  primaryAction: PresentationAction
  secondaryAction?: PresentationAction
  timeHint: string
  stepSummary: string
  activityHint: string
  notifyOutsideDesk: boolean
  blockedOnYou: boolean
  ownerId: Affair['ownerId']
  ownerName: string
  readOnly?: boolean
  /** Only verified deliveries contribute an unread item, independently of their current blocker. */
  unreadDelivery?: { gaps: number }
  /** Absent until an agreement defines its scope. An empty agreement scope is meaningful. */
  scope?: string[]
  deskRevision?: {
    current: boolean
    rows?: ReturnType<typeof revisedAgreement>['rows']
    plan?: ReturnType<typeof revisedAgreement>['plan']
    writable?: string[]
  }
}

type State = Pick<
  AffairPresentation,
  'tone' | 'label' | 'blocker' | 'summary' | 'primaryAction' | 'secondaryAction'
> &
  Partial<
    Pick<
      AffairPresentation,
      'group' | 'stageIndex' | 'timeHint' | 'activityHint' | 'evidence' | 'blockedOnYou'
    >
  >

function stageOf(a: Affair): AffairPresentation['stageIndex'] {
  if (affairDelivered(a) || a.research?.report || a.research?.phase === 'writing') return 4
  if (a.confirmed) return 3
  return a.research && !a.research.plan ? 1 : 2
}

function currentSteps(a: Affair) {
  if (!a.confirmed) return '尚未进入执行'
  const r = a.research
  if (!r) return affairDelivered(a) ? '已交付' : '整理摘录'
  const dispatches = (r.decisions ?? []).filter((d) => d.kind !== 'deliver')
  const skips = r.skips ?? []
  // Same order as the step document: agreement, recorded dispatches, skipped files, delivery.
  const total = 2 + dispatches.length + skips.length
  const skip = pendingSkips(r).find((s) => s.required) ?? pendingSkips(r)[0]
  if (r.phase === 'decide' && !r.block && skip)
    return '步骤 ' + (2 + dispatches.length + skips.indexOf(skip)) + '/' + total
  if (
    r.phase === 'writing' ||
    r.phase === 'done' ||
    r.block ||
    r.decisions?.at(-1)?.kind === 'deliver'
  )
    return '步骤 ' + total + '/' + total
  if (dispatches.length) return '步骤 ' + (1 + dispatches.length) + '/' + total
  return '等待首个执行步骤'
}

function explicitQuestion(reply: string) {
  // Only an explicit request in the latest answer. A question quoted in an example or a
  // failed plan appended by the runtime must not switch the recommended action.
  if (/附带的(?:方案|约定)草案没有生效/.test(reply)) return false
  // Ignore quoted examples and code. An actual question may be followed by an explanation.
  const sentences = reply
    .replace(/```[\s\S]*?(?:```|$)|「[^」]*」|“[^”]*”/g, '')
    .split(/(?<=[。！？?!])|\n/)
  return sentences
    .map((line) => line.trim())
    .find(
      (line) =>
        !/^(?:>|例如|比如|示例|研究问题|问题示例)/.test(line) &&
        (/[？?]$/.test(line) ||
          /^(?:请|还需要你|需要你)(?:先|再)?(?:补充|提供|确认|说明|选择|告诉我)/.test(line)),
    )
}

export const DELIVERY_WINDOW = 48 * 3600_000

export function deliveryAt(a: Affair): number | undefined {
  if (!a.ownerId || a.directory?.error) return
  if (a.research ? a.research.phase !== 'done' : !a.result) return
  return a.directory ? a.directory.deliveries?.at(-1)?.at : a.updated
}

function reviewDeskRevision(a: Affair, now: number): AffairPresentation['deskRevision'] {
  const proposal = a.directory?.deskRevision
  if (!proposal) return
  if (proposal.revision !== a.directory?.revision || proposal.expiresAt <= now)
    return { current: false }
  if (a.research?.plan) {
    try {
      const { rows, plan, writable } = revisedAgreement(
        a.research.plan,
        a.writableSubdirs ?? [],
        proposal.changes,
      )
      if (rows.length) return { current: true, rows, plan, writable }
    } catch {
      // Incompatible targets can still be rejected without applying any changes.
    }
  }
  return { current: true }
}

function classify(
  a: Affair,
  f: AffairRuntimeFacts,
  name: string,
  review: AffairPresentation['deskRevision'],
): State {
  const r = a.research
  const phase = r?.phase
  const delivered = affairDelivered(a)
  const directory = a.directory
  if (directory?.error)
    return {
      tone: 'error',
      label: '保存失败',
      blocker: '系统故障',
      summary: r?.report ? '引文已核对，报告未写入磁盘。' : '本次修改保留在内存中，写入磁盘失败。',
      evidence: [directory.error],
      primaryAction: action('retrySave', '重试保存'),
      secondaryAction: f.directoryConflict
        ? action('loadSaved', '放弃本次修改，载入磁盘版本')
        : action('diagnostics', '复制诊断'),
    }
  if (a.closedAt || f.deletedOwnerName)
    return {
      group: 'done',
      tone: 'done',
      label: a.closedAt ? '已关闭' : '已完成',
      blocker: '无',
      summary: a.closedAt ? '用户已关闭这件交办。' : '历史交办已归档。',
      stageIndex: 4,
      primaryAction: a.closedAt ? action('log', '查看记录') : action('report', '打开报告'),
    }
  if (f.homeLocation?.status === 'missing')
    return {
      tone: 'error',
      label: '原项目找不到',
      blocker: '等你处理',
      summary: '原项目目录已移走或删除，请重新选择归属。',
      evidence: [
        f.homeLocation.path ??
          (a.workspaceHome?.kind === 'local' ? a.workspaceHome.path : '项目位置核验失败'),
      ],
      primaryAction: action('repairHome', '重新定位项目'),
      secondaryAction: action('personalHome', '改归我的空间'),
    }
  // Local-storage excerpts predate affair directories; the directory assignment command cannot claim them.
  if (!a.ownerId && !delivered && (r || directory))
    return {
      tone: 'error',
      label: '待指派',
      blocker: '等你处理',
      summary: directory
        ? '请选择交办所在项目的负责人。'
        : '这条旧记录没有交办目录，重新交办时可以选择负责人。',
      primaryAction: directory ? action('assign', '指派负责人') : action('newAffair', '重新交办'),
    }
  const permissions = (f.pendingPermissions ?? []).filter(
    (p) => parseOwnerConversation(p.conversationId)?.affairId === a.id,
  )
  const permission = permissions[0]
  if (permission)
    return {
      tone: 'wait',
      label: '权限待批',
      stageIndex: 3,
      blocker: '卡在你',
      summary: '本步骤需要一次操作授权。',
      evidence: [
        permission.toolName +
          ' · ' +
          { read: '读取', write: '写入', destructive: '破坏性操作' }[permission.riskLevel] +
          ' · 第 1/' +
          permissions.length +
          ' 条',
        ...permission.summary.map((s) => s.label + '：' + s.value),
        ...(permission.guard ? [permission.guard] : []),
        ...(permission.toolName === 'owner_read_local_file'
          ? ['仅此文件、只读。60 秒无回应将跳过。']
          : permission.toolName === 'owner_web_more'
            ? ['此次申请增加联网次数。60 秒无回应将停止联网，使用已有资料继续。']
            : ['允许只执行本次操作。拒绝后 Bot 会收到拒绝结果。']),
      ],
      activityHint: '等待审批',
      primaryAction: action('allow', '允许并继续', permission.id),
      secondaryAction: action('deny', '跳过 / 拒绝', permission.id),
    }
  if (
    review?.current &&
    f.owner?.status !== 'disabled' &&
    a.paused?.reason !== PAUSED_OWNER_DISABLED
  )
    return {
      tone: 'wait',
      label: '方案修订',
      blocker: '卡在你',
      summary: review.rows ? '方案有未生效的变更。' : '提议已失效，请在主聊天重新提议。',
      evidence: review.rows?.map(
        (x) => x.label + '：' + (x.before || '无') + ' → ' + (x.after || '无'),
      ),
      primaryAction: review.rows
        ? action('acceptDesk', '采纳')
        : action('discuss', '去主聊天重新提议'),
      secondaryAction: action('rejectDesk', '拒绝'),
    }
  if (f.runtimeBusy || f.runtimeQueued || f.answering || f.workerLoading) {
    const queued = f.runtimeQueued || f.answering?.queued
    const step = currentSteps(a)
    const label = queued
      ? '排队中'
      : f.answering && (a.confirmed || r?.plan)
        ? '正在答复'
        : !a.confirmed
          ? '正在起草方案'
          : phase === 'writing'
            ? '正在生成报告'
            : step.startsWith('步骤 ')
              ? '执行中 · 第 ' + step.slice(3) + ' 步'
              : '执行中'
    return {
      tone: 'run',
      label,
      blocker: queued ? '等待运行名额' : '推进中',
      summary: queued ? '轮到这件交办后会继续。' : name + ' · ' + label,
      evidence: [r?.decisions?.at(-1)?.ask, r?.log.at(-1)].filter((s): s is string => !!s),
      primaryAction:
        !r && !directory
          ? action('stopExcerpt', '停止本次执行')
          : action('pause', queued ? '取消排队 / 暂停' : '暂停'),
      secondaryAction: action('log', '查看运行记录'),
    }
  }
  const disabled = f.owner?.status === 'disabled' || a.paused?.reason === PAUSED_OWNER_DISABLED
  if (a.paused || disabled) {
    const reassign = disabled && f.canReassign !== false
    return {
      tone: 'paused',
      label: disabled ? '负责人已停用' : '已暂停',
      blocker: '已暂停',
      summary: '当前没有会话运行。',
      evidence: a.paused
        ? [a.paused.reason, new Date(a.paused.at).toLocaleString()]
        : [name + '已停用'],
      blockedOnYou:
        !!disabled &&
        (!a.paused || a.paused.reason === PAUSED_OWNER_DISABLED) &&
        (!delivered || !!r?.proposal || !!review?.current),
      primaryAction: reassign
        ? action('reassign', '改派给同项目 Bot')
        : disabled
          ? action('ownerBoard', '去启用')
          : action('resume', '恢复推进'),
      secondaryAction: reassign ? action('ownerBoard', '去启用') : undefined,
    }
  }
  return remainingState(a, f, name)
}

function remainingState(a: Affair, f: AffairRuntimeFacts, name: string): State {
  const r = a.research
  const phase = r?.phase
  const delivered = affairDelivered(a)
  const directory = a.directory
  const discuss = action('discuss', '去主聊天补充要求')
  const draft = action('draft', '让' + name + '继续起草')
  const report = action('report', '打开报告')
  const snapshots = '已保留 ' + (r?.docs.length ?? 0) + ' 份原文'
  if (r?.proposal)
    return {
      tone: 'wait',
      label: '方案修订',
      blocker: '卡在你',
      summary: r.proposal.why,
      evidence: [
        '方案修订 v' + ((r.amendments?.length ?? 0) + 2),
        ...(r.plan ? [amendmentText(r)] : []),
        r.proposal.plan.scope,
        r.proposal.plan.output,
        ...(r.proposal.plan.outcomes ?? []).map(
          (o) => (o.required ? '必需 · ' : '可选 · ') + o.text,
        ),
      ],
      primaryAction: action('acceptRevision', '确认修订并继续'),
      secondaryAction: action('withdraw', '不改，返回'),
    }
  if (!a.confirmed && phase === 'ready' && r?.plan)
    return {
      tone: 'wait',
      label: '方案草稿',
      stageIndex: 2,
      activityHint: '方案 v1 待确认',
      blocker: '卡在你',
      summary: '确认后，' + name + '将按方案的范围执行。',
      evidence: [
        '方案 v1 · ' +
          planSources(r.plan).length +
          ' 个来源 · ' +
          (r.plan.outcomes?.length ?? 0) +
          ' 项目标',
        r.plan.scope,
        r.plan.output,
        ...planSources(r.plan).map((k) => sourceLabel(r.plan, k)),
        ...(a.writableSubdirs ?? []).map((d) => '可写项目子目录 · ' + d),
      ],
      primaryAction: action('confirm', '确认方案并开始'),
      secondaryAction: action('redraft', '让 Bot 重拟'),
    }
  if (r && phase === 'decide') {
    const block = r.block
    if (block)
      return {
        tone: 'wait',
        label: block.kind === 'sources' ? '缺证据' : '步骤停留',
        blocker: '卡在你',
        summary: {
          sources:
            '方案来源不足，仍缺 ' + block.gaps.filter((g) => g.required).length + ' 项必需目标。',
          rounds: '本轮执行次数已用完。',
          request: '新要求超出已确认的方案。',
        }[block.kind],
        evidence: [
          block.reason,
          ...block.gaps.map((g) => g.text + ' · ' + g.why),
          snapshots,
          block.kind === 'request'
            ? '继续会保留当前方案；修改要求会形成新草稿。'
            : '补查会保留已有证据；按现有证据交付会在报告中列出缺口。',
          ...(block.proposal ? [block.proposal.why, ...block.proposal.repos] : []),
        ].filter(Boolean),
        primaryAction:
          block.kind === 'sources'
            ? block.proposal
              ? action('sources', '补充来源并继续')
              : action('folders', '打开参考目录')
            : action('continue', block.kind === 'rounds' ? '按原来源再查一轮' : '按原方案继续'),
        secondaryAction:
          block.kind === 'request'
            ? action('discuss', '去主聊天改方案')
            : action('partial', '按现有证据先交付'),
      }
    const skips = pendingSkips(r)
    const skip = skips.find((s) => s.required) ?? skips[0]
    if (skip)
      return {
        tone: 'wait',
        label: '步骤停留',
        blocker: '卡在你',
        summary: '补查需要你允许读取这个文件。',
        evidence: [skip.path, skip.affects ?? '仅此文件、只读', snapshots],
        primaryAction: action('grant', '允许读取并补查', skip.id),
        secondaryAction: skip.required ? undefined : action('decline', '不需要', skip.id),
      }
  }
  if (r && (phase === 'error' || ['planning', 'reading', 'checking', 'writing'].includes(r.phase)))
    return {
      tone: 'error',
      label: phase === 'error' ? '执行失败' : '已中断',
      blocker: a.confirmed ? '卡在执行' : '卡在' + name,
      summary: a.issue || '上次运行已停下，尚未自动重派。',
      evidence: [r.log.at(-1) ?? '停在' + (a.confirmed ? currentSteps(a) : '起草方案'), snapshots],
      primaryAction: a.confirmed
        ? action('recover', unfinishedWorker(r) ? '核对原步骤并继续' : '从断点继续')
        : draft,
      secondaryAction: a.confirmed
        ? unfinishedWorker(r)
          ? action('restart', '重新取证')
          : undefined
        : discuss,
    }
  if (r && !delivered && !r.plan && !a.confirmed) {
    const last = r.chat.at(-1)
    const reply = last?.who === 'Owner' ? last.text : last?.answer
    const error = last?.answerError || a.issue
    const question = !error && !!reply && explicitQuestion(reply)
    const minutes = Math.max(0, Math.floor((f.now - a.updated) / 60000))
    return {
      tone: 'warn',
      label: error || (last && !reply) ? '起草失败' : '卡在起草',
      stageIndex: 1,
      blocker: question ? '等你补充' : '卡在' + name,
      summary: name + (f.ownerBusyElsewhere ? '在忙其他工作' : '当前空闲') + '，方案草稿尚未生成。',
      evidence: [
        error ||
          (reply ? '上次回复：' + (question || reply).slice(0, 240) : '尚未收到有效方案草稿'),
      ],
      timeHint: minutes > 0 ? minutes + ' 分钟前无动静' : undefined,
      primaryAction: question ? discuss : draft,
      secondaryAction: question ? action('draft', '让' + name + '按当前要求直接起草') : discuss,
    }
  }
  if (delivered) {
    const gaps = r?.report?.gaps ?? []
    const citations = r?.report?.items.length ?? a.result?.length ?? 0
    return {
      group: 'done',
      activityHint: directory?.reportFile ? '报告已保存' : undefined,
      tone: gaps.length ? 'warn' : 'done',
      blockedOnYou: !!gaps.length && !!a.ownerId,
      label: gaps.length ? '已交付 · 缺 ' + gaps.length + ' 项' : '已完成',
      stageIndex: 4,
      blocker: gaps.length ? '待你收口' : '无',
      summary:
        '已核对 ' + citations + ' 条引文。' + (gaps.length ? '报告已列明未完成的目标。' : ''),
      evidence: [
        directory?.reportFile ?? (r ? '交付报告' : '摘录简报'),
        snapshots,
        ...(gaps.length ? ['补查会继续收集证据；接受缺口会关闭事务并保留报告。'] : []),
        ...gaps.map((g) => (g.required ? '必需' : '可选') + ' · ' + g.text),
      ],
      primaryAction:
        gaps.length && a.ownerId
          ? action(r?.block?.proposal ? 'sources' : 'followUp', '补充来源并补查')
          : report,
      secondaryAction:
        gaps.length && a.ownerId && a.directory
          ? action('closeDelivery', '接受缺口并结束')
          : gaps.length && a.ownerId
            ? report
            : r?.report || a.result
              ? action('export', '导出 Markdown')
              : undefined,
    }
  }
  if (!r) {
    const missing = a.sources.filter((s) => !s.text.trim())
    const label = !a.confirmed
      ? '方案草稿'
      : missing.length
        ? '缺证据'
        : a.issue
          ? '执行失败'
          : '等你整理摘录'
    return {
      tone: 'wait',
      label,
      blocker: '卡在你',
      summary: a.issue || label,
      evidence: missing.map((s) => s.name),
      primaryAction: !a.confirmed
        ? action('selectAgentExcerpts', '确认交办 · 由 A 选摘')
        : action('excerpt', '查看材料'),
      secondaryAction:
        !a.confirmed || (a.issue && !missing.length)
          ? action('selectLocalExcerpts', '仅在本机汇编摘录')
          : undefined,
    }
  }
  return {
    tone: 'wait',
    label: '步骤停留',
    blocker: '卡在你',
    summary: '请在主聊天核对下一步要求。',
    primaryAction: discuss,
  }
}

export function deriveAffairPresentation(a: Affair, facts: AffairRuntimeFacts): AffairPresentation {
  const ownerName =
    facts.owner?.name ??
    (facts.deletedOwnerName ? '已删除的 Bot：' + facts.deletedOwnerName : undefined) ??
    (a.ownerId ? 'Bot' : '未指派')
  const deskRevision = reviewDeskRevision(a, facts.now)
  const state = classify(a, facts, ownerName, deskRevision)
  const at = deliveryAt(a)
  const plan = a.research?.plan
  const group =
    state.group ?? (state.tone === 'run' ? 'active' : state.tone === 'paused' ? 'paused' : 'wait')
  const blockedOnYou = state.blockedOnYou ?? group === 'wait'
  const updated = new Date(a.updated)
  const today = updated.toDateString() === new Date(facts.now).toDateString()
  const changedAt = updated.toLocaleString('zh-CN', {
    ...(today ? {} : { year: 'numeric', month: 'numeric', day: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const timeHint = state.timeHint ?? '最近变更于 ' + changedAt
  return {
    ...state,
    botWorking: !!(facts.runtimeBusy || facts.workerLoading || facts.answering),
    plan,
    deskRevision,
    unreadDelivery:
      !a.closedAt &&
      !facts.deletedOwnerName &&
      at !== undefined &&
      (facts.viewedDeliveryAt ?? -1) < at &&
      facts.now < at + DELIVERY_WINDOW
        ? { gaps: a.directory?.deliveries?.at(-1)?.gaps ?? a.research?.report?.gaps?.length ?? 0 }
        : undefined,
    scope: plan
      ? [...(plan.folders ?? []).map((folder) => folder.label), ...plan.repos]
      : undefined,
    ownerId: a.ownerId,
    ownerName,
    readOnly: !a.directory?.error && (!!a.closedAt || !!facts.deletedOwnerName),
    group,
    lifecycle: group === 'done' ? 'done' : 'active',
    timeHint,
    stepSummary: currentSteps(a),
    activityHint:
      state.activityHint ??
      (state.tone === 'run' && a.research?.log.at(-1)
        ? '最近记录：' + a.research.log.at(-1)
        : timeHint),
    blockedOnYou,
    notifyOutsideDesk: blockedOnYou && !facts.owner?.doNotDisturb,
    stageIndex: state.stageIndex ?? stageOf(a),
    evidence: state.evidence ?? [],
  }
}
