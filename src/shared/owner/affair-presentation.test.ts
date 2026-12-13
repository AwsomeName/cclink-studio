import { describe, expect, it } from 'vitest'
import type { Affair } from './affair'
import type { Research, Plan, Block } from './research'
import type { ToolConfirmationRequest } from '../agent-protocol'
import {
  deriveAffairPresentation as derive,
  DELIVERY_WINDOW,
  type AffairRuntimeFacts,
} from './affair-presentation'

const plan: Plan = {
  scope: '项目文档',
  output: '报告',
  repos: ['org/repo'],
  outcomes: [{ text: '比较差异', required: true }],
}
const gap = { text: '缺少版本对比', why: '资料不足', required: true }
const report = { conclusion: '结论', items: [], gaps: [gap] }
const directory = {
  path: '/project/report',
  revision: 1,
  files: ['交付物/简报.md'],
  reportFile: '交付物/简报.md',
}
const facts: AffairRuntimeFacts = {
  now: 800000,
  owner: { id: 'owner', name: '小研', status: 'active' },
}
function affair(research: Partial<Research> = {}, patch: Partial<Affair> = {}): Affair {
  return {
    id: 'one',
    ownerId: 'owner',
    title: '项目调研',
    goal: '比较差异',
    sources: [],
    confirmed: false,
    issue: '',
    run: null,
    attempt: null,
    result: null,
    method: null,
    updated: 80000,
    research: {
      phase: 'draft',
      plan: null,
      docs: [],
      log: [],
      chat: [],
      report: null,
      ...research,
    },
    ...patch,
  }
}
const permission: ToolConfirmationRequest = {
  id: 'permit',
  conversationId: 'owner-one-b',
  toolName: 'owner_read_local_file',
  summary: [{ label: '路径', value: '/test/a' }],
  riskLevel: 'read',
}
const block: Block = { kind: 'sources', gaps: [gap], outcomes: [], reason: '需要原文', at: 1 }
const read = (a: Affair, f: Partial<AffairRuntimeFacts> = {}) => derive(a, { ...facts, ...f })
const commands = (p: ReturnType<typeof read>) => [p.primaryAction.kind, p.secondaryAction?.kind]
describe('affair progress in strict priority order', () => {
  it('P1 preserves the failed delivery stage above pending permission, missing home and a completed report', () => {
    const a = affair(
      { phase: 'done', report },
      { confirmed: true, directory: { ...directory, error: 'EACCES' } },
    )
    const p = read(a, {
      runtimeBusy: true,
      homeLocation: { status: 'missing' },
      pendingPermissions: [permission],
    })
    expect(p).toMatchObject({
      label: '保存失败',
      stageIndex: 4,
      group: 'wait',
      evidence: ['EACCES'],
      blockedOnYou: true,
    })
    expect(commands(p)).toEqual(['retrySave', 'diagnostics'])
    expect(read(a, { directoryConflict: true }).secondaryAction?.kind).toBe('loadSaved')
  })
  it('P2 handles missing homes before permissions and legacy ownership before running', () => {
    expect(
      commands(
        read(affair(), { homeLocation: { status: 'missing' }, pendingPermissions: [permission] }),
      ),
    ).toEqual(['repairHome', 'personalHome'])
    expect(read(affair({}, { ownerId: null, directory }), { runtimeBusy: true })).toMatchObject({
      label: '待指派',
      primaryAction: { kind: 'assign' },
    })
    expect(read(affair({ phase: 'done', report: null }, { ownerId: null })).group).toBe('done')
  })
  it('P3 keeps permissions bound to the exact affair and the displayed request', () => {
    const p = read(affair(), {
      runtimeBusy: true,
      pendingPermissions: [
        { ...permission, id: 'other', conversationId: 'owner-one-other-a' },
        permission,
        { ...permission, id: 'second' },
      ],
    })
    expect(p).toMatchObject({
      label: '权限待批',
      stageIndex: 3,
      primaryAction: { target: 'permit', kind: 'allow' },
      secondaryAction: { target: 'permit', kind: 'deny' },
    })
    expect(p.evidence.join(' ')).toContain('第 1/2 条')
    expect(p.evidence.join(' ')).toContain('/test/a')
  })
  it.each([
    [{ runtimeBusy: true }, '正在起草方案'],
    [{ workerLoading: true }, '正在起草方案'],
    [{ answering: { questionId: 'q' } }, '正在起草方案'],
    [{ runtimeQueued: true }, '排队中'],
    [{ answering: { questionId: 'q', queued: true } }, '排队中'],
  ] as const)('P4 uses actual activity above paused', (runtime, label) => {
    const p = read(affair({}, { paused: { reason: '你暂停了', at: 0 } }), runtime)
    expect(p).toMatchObject({ label, tone: 'run', blockedOnYou: false })
    expect(commands(p)).toEqual(['pause', 'log'])
  })
  it('P4 numbers recorded steps in the order of the step document', () => {
    const a = affair(
      { phase: 'reading', plan, decisions: [{ kind: 'read', reason: '检索' }] },
      { confirmed: true },
    )
    expect(read(a, { runtimeBusy: true }).label).toBe('执行中 · 第 2/3 步')
    expect(
      read(affair({ phase: 'writing' }, { confirmed: true }), { runtimeBusy: true }).stageIndex,
    ).toBe(4)
  })
  it('P5 keeps user pauses quiet and disabled blockers visible above agreement confirmation', () => {
    const a = affair({ phase: 'ready', plan }, { paused: { at: 1, reason: '你暂停了' } })
    expect(read(a)).toMatchObject({
      label: '已暂停',
      blockedOnYou: false,
      primaryAction: { kind: 'resume' },
    })
    const disabled = read(
      { ...a, paused: null },
      { owner: { ...facts.owner!, status: 'disabled' } },
    )
    expect(disabled.blockedOnYou).toBe(true)
    expect(commands(disabled)).toEqual(['reassign', 'ownerBoard'])
  })
  it('P6 confirms agreements, reviews revisions before decisions and rejects stale desk proposals', () => {
    expect(commands(read(affair({ phase: 'ready', plan })))).toEqual(['confirm', 'redraft'])
    expect(
      commands(
        read(
          affair({
            phase: 'decide',
            block,
            proposal: { kind: 'goal', plan, at: 1, why: '修订范围' },
          }),
        ),
      ),
    ).toEqual(['acceptRevision', 'withdraw'])
    const proposal = { id: 'rev', revision: 1, expiresAt: 900000, changes: { note: '仅本项目' } }
    const a = affair(
      { plan, phase: 'error' },
      { confirmed: true, directory: { ...directory, deskRevision: proposal } },
    )
    expect(commands(read(a))).toEqual(['acceptDesk', 'rejectDesk'])
    const paused = { ...a, paused: { at: 1, reason: '你暂停了' } }
    expect(read(paused)).toMatchObject({ label: '方案修订', blockedOnYou: true })
    expect(read(paused, { now: proposal.expiresAt })).toMatchObject({
      label: '已暂停',
      blockedOnYou: false,
      deskRevision: { current: false },
    })
    expect(read({ ...paused, directory: { ...a.directory!, revision: 2 } })).toMatchObject({
      blockedOnYou: false,
    })
    expect(read(a, { now: proposal.expiresAt }).label).toBe('执行失败')
    expect(read(paused, { pendingPermissions: [permission] }).primaryAction.kind).toBe('allow')
  })
  it('P7 recommends only executable choices for each decision kind', () => {
    for (const kind of ['sources', 'rounds', 'request'] as const) {
      const p = read(
        affair({ phase: 'decide', block: { ...block, kind } }, { confirmed: true, directory }),
      )
      expect(commands(p)).toEqual([
        kind === 'sources' ? 'folders' : 'continue',
        kind === 'request' ? 'discuss' : 'partial',
      ])
    }
    const skip: NonNullable<Research['skips']>[number] = {
      id: 'skip1',
      kind: 'file',
      why: 'denied',
      status: 'skipped',
      path: '/test',
      at: 1,
      required: true,
    }
    expect(
      read(affair({ phase: 'decide', skips: [{ ...skip, required: false, id: 'optional' }, skip] }))
        .primaryAction,
    ).toMatchObject({ kind: 'grant', target: 'skip1' })
    const a = affair({
      phase: 'decide',
      block: {
        ...block,
        proposal: { repos: ['org/other'], folders: [], web: false, why: '补资料' },
      },
    })
    expect(commands(read(a))).toEqual(['sources', 'partial'])
  })
  it('P8 exposes the saved cause or interrupted worker and never calls research on an unconfirmed draft', () => {
    const a = affair(
      { phase: 'error', decisions: [{ kind: 'read', reason: 'r', workerRunId: 'run' }] },
      { confirmed: true, issue: '超时' },
    )
    expect(read(a)).toMatchObject({
      label: '执行失败',
      summary: '超时',
      primaryAction: { label: '核对原步骤并继续' },
    })
    expect(commands(read(a))).toEqual(['recover', 'restart'])
    expect(commands(read({ ...a, confirmed: false }))).toEqual(['draft', 'discuss'])
    expect(read(affair({ phase: 'reading' }, { confirmed: true })).label).toBe('已中断')
  })
  it('P9 matches the idle screenshot across all four surfaces without a running timer', () => {
    const p = read(affair())
    expect(p).toMatchObject({
      label: '卡在起草',
      tone: 'warn',
      group: 'wait',
      stageIndex: 1,
      blocker: '卡在小研',
      blockedOnYou: true,
      stepSummary: '尚未进入执行',
      timeHint: '12 分钟前无动静',
      primaryAction: { kind: 'draft', label: '让小研继续起草' },
      secondaryAction: { kind: 'discuss' },
    })
  })
  it.each([
    [{ answer: '你希望重点比较哪一年？' }, 'discuss'],
    [{ answer: '请补充需要覆盖的时间范围。' }, 'discuss'],
    [{ answer: '你希望重点比较哪一年？收到后我会整理草案。' }, 'discuss'],
    [{ answer: '已收到要求。' }, 'draft'],
    [{ answer: '例如「是否需要对比？」。' }, 'draft'],
    [{ answer: '范围？\n\n（附带的约定草案没有生效：缺少来源）' }, 'draft'],
    [{ answerError: '连接失败' }, 'draft'],
    [{}, 'draft'],
  ] as const)('P9 routes only an explicit follow-up to the main chat', (last, kind) => {
    const p = read(affair({ chat: [{ who: '你', text: '调研', ...last }] }), {
      ownerBusyElsewhere: true,
    })
    expect(p.primaryAction.kind).toBe(kind)
    expect(p.summary).toContain('在忙其他工作')
    if (kind === 'discuss') expect(p.secondaryAction?.label).toBe('让小研按当前要求直接起草')
  })
  it('P10 keeps gaps in deliveries and offers follow-up and the saved report', () => {
    const a = affair({ phase: 'done', plan, report }, { confirmed: true, directory })
    expect(read(a)).toMatchObject({
      tone: 'warn',
      group: 'done',
      label: '已交付 · 缺 1 项',
      stageIndex: 4,
      blockedOnYou: true,
    })
    expect(commands(read(a))).toEqual(['followUp', 'closeDelivery'])
    expect(
      read(
        affair({
          ...a.research,
          block: { ...block, proposal: { repos: [], folders: [], web: true, why: '增加来源' } },
        }),
      ).primaryAction.kind,
    ).toBe('sources')
  })
  it('P11 opens and exports completed reports, including old verified excerpts', () => {
    expect(
      commands(read(affair({ phase: 'done', report: { ...report, gaps: undefined } }))),
    ).toEqual(['report', 'export'])
    expect(read(affair({}, { research: undefined, result: [], ownerId: null }))).toMatchObject({
      group: 'done',
      tone: 'done',
      primaryAction: { kind: 'report' },
    })
  })
})

it('keeps the report watermark independent from a pending revision and later edits', () => {
  const a = affair(
    { phase: 'done', plan, report },
    {
      confirmed: true,
      updated: facts.now,
      directory: {
        ...directory,
        deliveries: [{ ownerId: 'owner', revision: 1, file: '报告.md', gaps: 1, at: 20000 }],
        deskRevision: {
          id: 'change',
          revision: 1,
          expiresAt: facts.now + 500,
          changes: { note: '修订' },
        },
      },
    },
  )
  expect(read(a)).toMatchObject({
    group: 'wait',
    blockedOnYou: true,
    ownerId: 'owner',
    unreadDelivery: { gaps: 1 },
    scope: ['org/repo'],
  })
  expect(read(a, { viewedDeliveryAt: 20000 })).toMatchObject({
    unreadDelivery: undefined,
    blockedOnYou: true,
  })
  expect(read(a, { now: 20000 + DELIVERY_WINDOW })).toMatchObject({
    group: 'done',
    unreadDelivery: undefined,
    blockedOnYou: true,
  })
  expect(read({ ...a, directory: { ...directory } }).unreadDelivery).toBeUndefined()
  expect(read(affair()).scope).toBeUndefined()
})

it('retains deleted authors in history and removes their blockers and unread deliveries', () => {
  const delivered = affair(
    { phase: 'done', report },
    {
      directory: {
        ...directory,
        deliveries: [{ ownerId: 'owner', revision: 1, at: 100, gaps: 1 }],
      },
    },
  )
  const deleted = { owner: undefined, deletedOwnerName: '小研' }
  expect(read(delivered, deleted)).toMatchObject({
    group: 'done',
    ownerName: '已删除的 Bot：小研',
    blockedOnYou: false,
    unreadDelivery: undefined,
  })
  expect(
    read(affair({}, { closedAt: 10, paused: { at: 10, reason: '用户已关闭交办' } }), deleted),
  ).toMatchObject({
    group: 'done',
    label: '已关闭',
    blockedOnYou: false,
    primaryAction: { kind: 'log' },
  })
})
