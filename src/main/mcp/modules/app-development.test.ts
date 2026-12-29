import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
  symlink,
  rename,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agentIpcEvents, type ToolConfirmationRequest } from '../../../shared/ipc/agent'
import type { AgentOpenSessionRequest } from '../../../shared/ipc/agent-session-open'
import { AgentRuntimeStateStore } from '../../agent/agent-runtime-state-store'
import { SessionOpenCoordinator } from '../../agent/session-open-coordinator'
import { McpToolHost } from '../tool-host'
import { PermissionManager } from '../permission'
import { FileService } from '../../fs/file-service'
import {
  executeProductCasesAction as casesAction,
  readProductCases,
} from '../../fs/product-cases-service'
import { scanProduct } from '../../fs/product-scan'
import { executeProductDefineAction as define } from '../../fs/product-define-service'
import { executeProductDevelopAction as develop } from '../../fs/product-develop-service'
import {
  executeProductIterateAction as iterate,
  readProductIterate,
} from '../../fs/product-iterate-service'
import { ProductRuns, unreported } from '../../fs/product-runs'
import { AppDevelopmentTools } from './app-development'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  Notification: { isSupported: () => false },
  shell: { beep: vi.fn() },
}))
let root: string
let active: string
let fs: FileService
let runs: ProductRuns
let state: AgentRuntimeStateStore
let host: McpToolHost
let manager: PermissionManager
let port: number
let allow: boolean
let cards: ToolConfirmationRequest[]
let started: ReturnType<typeof vi.fn>
let abort: ReturnType<typeof vi.fn>
const featurePath = 'product/home'
const path = (suffix: string) => join(root, featurePath, suffix)
const ledger = async () => JSON.parse(await readFile(path('runs/2-develop/screens.json'), 'utf8'))
const snapshot = () => scanProduct(fs, root, undefined, runs)
let screens: Record<string, string>
const enqueue = (requestId = 'once', scope = screens, feature = featurePath) =>
  develop(
    { workspacePath: root, featurePath: feature, action: 'enqueue', requestId, screens: scope },
    { runs },
  )
const redraw = () =>
  define(
    { workspacePath: root, featurePath, screenId: 'a', action: 'redraw', requestId: 'draw' },
    { runs },
  )
const context = (job: { conversationId?: string; runId?: string }) => ({
  agentBackend: 'codex' as const,
  conversationId: job.conversationId,
  agentRunId: job.runId,
  trustedWorkspace: { kind: 'local' as const, workspaceKey: root, rootPath: root },
})
async function rpc(token: string, name?: string, args?: object) {
  const response = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: name ? 'tools/call' : 'tools/list',
      params: name ? { name, arguments: args } : {},
    }),
  })
  const { error, result } = await response.json()
  return error || result?.isError
    ? false
    : name
      ? JSON.parse(result.content[0].text)
      : result.tools.map((t: { name: string }) => t.name)
}
beforeEach(async () => {
  root = active = await realpath(await mkdtemp(join(tmpdir(), 'studio-appdev-run-')))
  fs = new FileService({ getActiveWorkspace: () => active })
  state = new AgentRuntimeStateStore(join(root, 'state.json'))
  await state.load()
  started = vi.fn(async ({ conversationId, context, text, source }) => {
    expect(source.kind).toBe('ui-background')
    expect(context.workspaceRef.path).toBe(root)
    if (text.includes('appdev_report_develop')) {
      const queued = Object.values((await ledger()).jobs).at(-1)
      expect(queued).toMatchObject({ status: '排队中' })
      expect(queued).not.toHaveProperty('runId')
    } else if (text.includes('appdev_report_cases')) {
      const job = await authoring()
      expect(job).toMatchObject({ status: '排队中' })
      expect(job).not.toHaveProperty('runId')
      expect(text).toContain(job.jobId)
    } else if (text.includes('appdev_report_iterate')) {
      const { jobs } = JSON.parse(await readFile(path('runs/4-iterate/screens.json'), 'utf8'))
      expect(Object.values(jobs).at(-1)).toMatchObject({ status: '排队中' })
    } else expect(text).toContain('appdev_report_redraw')
    await state.beginRun({ conversationId, runId: context.runId, workspaceKey: root })
    await context.onRunPrepared({ runId: context.runId })
    return { runId: context.runId }
  })
  abort = vi.fn(async (id: string, runId: string, wait: boolean) => {
    expect(wait).toBe(true)
    await state.finishRun(id, runId, 'cancelled')
    return { accepted: true }
  })
  const sessions: SessionOpenCoordinator = new SessionOpenCoordinator({
    getWindow: () =>
      ({
        isDestroyed: () => false,
        webContents: {
          send: (_: string, req: AgentOpenSessionRequest) => {
            expect(req).toMatchObject({
              workspaceKey: root,
              workspaceKind: 'local',
              send: true,
              focus: false,
            })
            sessions.resolveOpenSession({
              requestId: req.requestId,
              ok: true,
              sessionId: 'agent-' + req.requestId,
            })
          },
        },
      }) as never,
    state: () => state,
    bridge: () => ({ startStudioRun: started, abort }) as never,
  })
  runs = new ProductRuns(sessions, () => phone)
  cards = []
  allow = false
  manager = new PermissionManager({
    isDestroyed: () => false,
    webContents: {
      send: (event: string, card: ToolConfirmationRequest) => {
        if (event !== agentIpcEvents.requestConfirmation) return
        cards.push(card)
        manager.resolveConfirmation(card.id, allow, false)
      },
    },
  } as never)
  host = new McpToolHost(manager)
  host.registerModule(new AppDevelopmentTools(runs))
  port = await host.start()
  await mkdir(path('screens'), { recursive: true })
  await mkdir(path('mockups'))
  await writeFile(path('node.yaml'), 'id: home\nkind: feature\ntitle: 首页\nscreens: [a, b]\n')
  for (const id of ['a', 'b']) {
    await writeFile(path('screens/' + id + '.yaml'), 'name: ' + id + '\n')
    await writeFile(path('mockups/' + id + '.html'), '<p>' + id + '</p>')
  }
  screens = {}
  for (const node of (await snapshot()).nodes) {
    if (!node.screenWorkflow?.digest) continue
    screens[node.id!] = node.screenWorkflow.digest
    await define({
      action: 'confirm',
      workspacePath: root,
      featurePath,
      screenId: node.id!,
      expectedDigest: node.screenWorkflow.digest,
    })
  }
  expect(Object.keys(screens)).toHaveLength(2)
})
afterEach(async () => {
  await host?.stop()
  runs?.sessions.dispose()
  await state?.flush()
  await rm(root, { recursive: true, force: true })
})
it('先写盘、后启动、回填身份，重复请求只启动一次，跨功能互斥，停止成功才取消', async () => {
  const [a, b] = await Promise.all([enqueue(), enqueue()])
  expect([a, b].filter((result) => result.deduplicated)).toHaveLength(1)
  expect(b).toMatchObject({ jobId: a.jobId, runId: a.runId, conversationId: a.conversationId })
  expect(started).toHaveBeenCalledOnce()
  expect((await ledger()).jobs[a.jobId]).toMatchObject({
    conversationId: a.conversationId,
    runId: a.runId,
    status: '开发中',
  })
  const other = 'product/other'
  await mkdir(join(root, other, 'scenes'), { recursive: true })
  await writeFile(join(root, other, 'node.yaml'), 'id: other\nkind: feature\n')
  await writeFile(join(root, other, 'scenes/s.yaml'), 'id: s\nkind: scene\nname: 同步\n')
  const expectedDigest = (await snapshot()).nodes.find((n) => n.id === 's')!.screenWorkflow!.digest!
  await define({
    action: 'confirm',
    workspacePath: root,
    featurePath: other,
    screenId: 's',
    expectedDigest,
  })
  await expect(enqueue('two', { s: expectedDigest }, other)).rejects.toThrow('已有写码')
  const cancel = () =>
    develop(
      {
        workspacePath: root,
        featurePath,
        action: 'cancel',
        jobId: a.jobId,
        expectedStatus: '开发中',
      },
      { runs },
    )
  abort.mockRejectedValueOnce(Error('停止失败'))
  await expect(cancel()).rejects.toThrow('停止失败')
  expect((await ledger()).jobs[a.jobId].status).toBe('开发中')
  await cancel()
  expect(abort).toHaveBeenCalledWith(a.conversationId, a.runId, true)
  expect(state.getActiveRun(a.conversationId!)).toBeNull()
  expect((await ledger()).jobs[a.jobId].status).toBe('已取消')
})
it('启动失败结单，重试后重启丢失运行归属，扫描显示已结束且只显式重试', async () => {
  started.mockRejectedValueOnce(Error('未启动'))
  await expect(enqueue()).rejects.toThrow('未启动')
  const jobId = Object.keys((await ledger()).jobs)[0]
  expect((await ledger()).jobs[jobId].status).toBe('执行失败')
  const retry = (expectedStatus: string) =>
    develop({ workspacePath: root, featurePath, jobId, action: 'retry', expectedStatus }, { runs })
  const job = await retry('执行失败')
  await state.flush()
  state = new AgentRuntimeStateStore(join(root, 'state.json'))
  await state.load()
  runs = new ProductRuns(runs.sessions)
  expect(
    (await snapshot()).nodes.find((n) => n.id === 'home')!.featureWorkflow!.devJobs![0],
  ).toMatchObject({ status: unreported, canRetry: true, runId: job.runId })
  expect(started).toHaveBeenCalledTimes(2)
  expect((await retry(unreported)).runId).not.toBe(job.runId)
})
for (const kind of ['develop', 'redraw'] as const) {
  const name = 'appdev_report_' + kind
  it.each(['full', 'auto', 'strict'] as const)(
    kind + ' 统一授权 %s，切档、切走项目、工具禁用、冒用身份与越界',
    async (mode) => {
      const job = kind === 'develop' ? await enqueue() : await redraw()
      const args =
        'jobId' in job
          ? {
              jobId: job.jobId,
              inventories: '已盘点 src/Home.ts',
              evidence: '测试 a 通过，b 编译失败',
              outcomes: { a: '已完成', b: '执行失败' },
            }
          : { turnId: job.turnId, status: '已完成', detail: '已更新页面' }
      if (kind === 'redraw') await writeFile(path('mockups/a.html'), '<p>更新</p>')
      expect(started.mock.calls[0][0].text).toContain('jobId' in job ? job.jobId : job.turnId)
      manager.setMode(mode)
      const ctx = context(job)
      const token = host.createToolSession(ctx)
      expect(await rpc(token)).toEqual([name])
      for (const invalid of [
        { agentRunId: 'wrong' },
        { conversationId: 'agent-1-other' },
        { trustedWorkspace: { ...ctx.trustedWorkspace, rootPath: tmpdir() } },
      ]) {
        const forged = host.createToolSession({ ...ctx, ...invalid })
        expect(await rpc(forged)).toEqual([])
        expect(await rpc(forged, name, args)).toBe(false)
      }
      host.setModuleEnabled('app-development', false)
      expect(await rpc(token, name, args)).toBe(false)
      host.setModuleEnabled('app-development', true)
      manager.setMode(mode === 'strict' ? 'full' : 'strict')
      active = join(root, 'other')
      if (mode === 'strict') {
        expect(await rpc(token, name, args)).toBe(false)
        expect(cards).toHaveLength(1)
        allow = true
      }
      expect(await rpc(token, name, { ...args, featurePath: '../outside' })).toBe(false)
      expect(
        await rpc(token, name, {
          ...args,
          [kind === 'develop' ? 'jobId' : 'turnId']: 'a'.repeat(32),
        }),
      ).toBe(false)
      if (kind === 'develop')
        expect(await rpc(token, name, { ...args, outcomes: { a: '已完成' } })).toBe(false)
      expect(await rpc(token, name, args)).toMatchObject({
        status: kind === 'develop' ? '执行失败' : '已完成',
      })
      expect(cards.length > 0).toBe(mode === 'strict')
      expect(await rpc(token, name, args)).toBe(false)
      active = root
      const nodes = (await snapshot()).nodes
      if (kind === 'develop') {
        expect(nodes.find((n) => n.id === 'a')!.screenWorkflow!.development).toBe('已完成')
        expect(nodes.find((n) => n.id === 'b')!.screenWorkflow!.development).toBe('执行失败')
        expect((await ledger()).jobs[args.jobId!]).toMatchObject({
          evidence: args.evidence,
          inventories: args.inventories,
          outcomes: args.outcomes,
        })
      } else {
        const receipt = JSON.parse(await readFile(path('runs/1-define/redraw.json'), 'utf8')).a
        expect(receipt.artifact.digest).toHaveLength(64)
        expect(receipt.state).toBe('已完成')
      }
    },
  )
}
it('回传重新检查功能目录，拒绝链接逃逸', async () => {
  const job = await redraw()
  manager.setMode('full')
  const token = host.createToolSession(context(job))
  await rename(path(''), join(root, 'outside'))
  await symlink(join(root, 'outside'), path(''))
  expect(
    await rpc(token, 'appdev_report_redraw', {
      turnId: job.turnId,
      status: '执行失败',
      detail: '失败',
    }),
  ).toBe(false)
})

it('分组跨功能合批只开一个会话，作用域独立，逐功能回传、取消未回传部分', async () => {
  const second = 'product/second'
  await mkdir(join(root, second, 'scenes'), { recursive: true })
  await writeFile(join(root, second, 'node.yaml'), 'id: second\nkind: feature\n')
  await writeFile(join(root, second, 'scenes/s.yaml'), 'id: s\nkind: scene\nname: 同步\n')
  const expectedDigest = (await snapshot()).nodes.find((n) => n.id === 's')!.screenWorkflow!.digest!
  await define({
    action: 'confirm',
    workspacePath: root,
    featurePath: second,
    screenId: 's',
    expectedDigest,
  })
  const batch = () =>
    develop(
      {
        workspacePath: root,
        featurePath,
        action: 'enqueue',
        screens,
        requestId: 'all',
        additionalFeatures: [{ featurePath: second, screens: { s: expectedDigest } }],
      },
      { runs },
    )
  const job = await batch()
  expect((await batch()).deduplicated).toBe(true)
  expect(started).toHaveBeenCalledOnce()
  const peer = (await snapshot()).nodes.find((n) => n.id === 'second')!.featureWorkflow!.devJobs![0]
  expect(peer.conversationId).toBe(job.conversationId)
  expect(peer.runId).toBe(job.runId)
  manager.setMode('full')
  const token = host.createToolSession(context(job))
  expect(
    await rpc(token, 'appdev_report_develop', {
      jobId: peer.jobId,
      inventories: 'src/s',
      evidence: 'test passed',
      outcomes: { s: '已完成' },
    }),
  ).toMatchObject({ status: '已完成' })
  await develop(
    {
      action: 'cancel',
      workspacePath: root,
      featurePath,
      jobId: job.jobId,
      expectedStatus: '开发中',
    },
    { runs },
  )
  expect((await ledger()).jobs[job.jobId].status).toBe('已取消')
  expect((await snapshot()).nodes.find((n) => n.id === 's')!.screenWorkflow!.development).toBe(
    '已完成',
  )
})

it('切档只影响下一轮，重画失败也回传；新一轮严格档拒绝后可真实取消', async () => {
  manager.setMode('full')
  const first = await redraw()
  expect((await redraw()).turnId).toBe(first.turnId)
  expect(started).toHaveBeenCalledOnce()
  const token = host.createToolSession(context(first))
  manager.setMode('strict')
  const name = 'appdev_report_redraw'
  const args = { turnId: first.turnId, status: '执行失败', detail: '未能生成样稿' }
  expect(await rpc(token, name, { ...args, status: '已完成' })).toBe(false)
  expect(await rpc(token, name, args)).toMatchObject({ status: '执行失败' })
  expect(cards).toHaveLength(0)
  await state.finishRun(first.conversationId!, first.runId!, 'succeeded')
  host.finishRun(first.conversationId!, first.runId!)
  const second = await define(
    { workspacePath: root, featurePath, screenId: 'a', action: 'redraw', requestId: 'next' },
    { runs },
  )
  const next = host.createToolSession(context(second))
  expect(await rpc(next, name, { ...args, turnId: second.turnId })).toBe(false)
  expect(cards).toHaveLength(1)
  await define(
    {
      workspacePath: root,
      featurePath,
      screenId: 'a',
      action: 'cancelRedraw',
      turnId: second.turnId!,
    },
    { runs },
  )
  expect(abort).toHaveBeenCalledWith(second.conversationId, second.runId, true)
  expect(JSON.parse(await readFile(path('runs/1-define/redraw.json'), 'utf8')).a.state).toBe(
    '已取消',
  )
})

it('独立 worktree 只作为执行目录，回传落在宿主绑定的主项目', async () => {
  manager.setMode('full')
  const job = await enqueue()
  const tree = join(root, 'checkout')
  await mkdir(tree)
  const matches = vi.fn(
    (id: string, key: string, cwd: string) =>
      id === job.conversationId && key === root && cwd === tree,
  )
  Object.defineProperty(runs.sessions, 'worktrees', { value: { isBound: () => true, matches } })
  const token = host.createToolSession({
    ...context(job),
    trustedWorkspace: {
      kind: 'local',
      execution: 'session-worktree',
      rootPath: tree,
      workspaceKey: root,
    },
  })
  expect(
    await rpc(token, 'appdev_report_develop', {
      jobId: job.jobId,
      inventories: '现有组件',
      evidence: '测试通过，b 需决策',
      outcomes: { a: '已完成（原有实现）', b: '需你定' },
    }),
  ).toMatchObject({ status: '需你定' })
  expect(matches).toHaveBeenCalled()
  expect((await ledger()).jobs[job.jobId].outcomes.b).toBe('需你定')
})

it('合批部分失败后只重试目标页，保留兄弟页开发基线', async () => {
  const job = await enqueue()
  manager.setMode('full')
  const token = host.createToolSession(context(job))
  await rpc(token, 'appdev_report_develop', {
    jobId: job.jobId,
    inventories: 'src',
    evidence: 'a 通过，b 失败',
    outcomes: { a: '已完成', b: '执行失败' },
  })
  await state.finishRun(job.conversationId!, job.runId!, 'succeeded')
  const before = (await snapshot()).nodes
  const revision = before.find((n) => n.id === 'a')!.screenWorkflow!.devRevision
  expect(revision).toBeTruthy()
  expect(
    before.find((n) => n.id === 'home')!.featureWorkflow!.devJobs![0].retryableScreens,
  ).toEqual(['b'])
  const retry = await develop(
    {
      workspacePath: root,
      featurePath,
      jobId: job.jobId,
      action: 'retry',
      screenId: 'b',
      expectedStatus: '执行失败',
    },
    { runs },
  )
  expect(retry.jobId).not.toBe(job.jobId)
  expect((await ledger()).jobs[retry.jobId].screens).toEqual({ b: screens.b })
  expect((await snapshot()).nodes.find((n) => n.id === 'a')!.screenWorkflow!.devRevision).toBe(
    revision,
  )
})

it('取消与回传争用产品锁时能排空 MCP 调用，不会在取消后迟写', async () => {
  const job = await enqueue()
  manager.setMode('full')
  const token = host.createToolSession(context(job))
  const wait = vi.spyOn(runs, 'withReportLock')
  abort.mockImplementationOnce(async (id: string, runId: string) => {
    const report = rpc(token, 'appdev_report_develop', {
      jobId: job.jobId,
      inventories: 'src',
      evidence: '通过',
      outcomes: { a: '已完成', b: '已完成' },
    })
    await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce())
    await host.cancelToolSession(token)
    expect(await report).toBe(false)
    await state.finishRun(id, runId, 'cancelled')
    return { accepted: true }
  })
  await develop(
    {
      workspacePath: root,
      featurePath,
      jobId: job.jobId,
      action: 'cancel',
      expectedStatus: '开发中',
    },
    { runs },
  )
  expect((await ledger()).jobs[job.jobId].status).toBe('已取消')
})

const authoring = async () =>
  JSON.parse(await readFile(path('runs/3-cases/authoring.json'), 'utf8'))
const author = (requestId = 'once', mode: 'sync' | 'screen' | 'write' = 'screen') =>
  casesAction(
    {
      action: 'author',
      workspacePath: root,
      featurePath,
      mode,
      requestId,
      screenId: mode === 'screen' ? 'a' : undefined,
    },
    { runs },
  )
const readCases = () => readProductCases({ workspacePath: root, featurePath }, { runs })
const report = 'appdev_report_cases'
const item = { screenId: 'a', name: '点击保存后显示成功', type: '正常进入', verify: '机器' }
it.each(['full', 'auto', 'strict'] as const)(
  '清单后台回传 %s 复用运行授权，切项目后仍写原项目，拒绝跨项目和越界',
  async (mode) => {
    manager.setMode(mode)
    const job = await author()
    expect((await author()).deduplicated).toBe(true)
    expect(started).toHaveBeenCalledOnce()
    expect(job).not.toHaveProperty('prompt')
    expect(
      (await snapshot()).nodes.find((n) => n.id === 'home')?.featureWorkflow?.caseRun,
    ).toMatchObject({ active: true, runId: job.runId, conversationId: job.conversationId })
    const ctx = context(job)
    const token = host.createToolSession(ctx)
    const args = { jobId: job.jobId, cases: [item], syncedScreens: ['a'] }
    expect(await rpc(token)).toEqual([report])
    for (const forged of [
      { agentRunId: 'wrong' },
      { conversationId: 'other' },
      { trustedWorkspace: { ...ctx.trustedWorkspace, rootPath: tmpdir(), workspaceKey: tmpdir() } },
    ]) {
      const bad = host.createToolSession({ ...ctx, ...forged })
      expect(await rpc(bad)).toEqual([])
      expect(await rpc(bad, report, args)).toBe(false)
    }
    host.setModuleEnabled('app-development', false)
    expect(await rpc(token)).toEqual([])
    expect(await rpc(token, report, args)).toBe(false)
    host.setModuleEnabled('app-development', true)
    manager.setMode(mode === 'strict' ? 'full' : 'strict')
    active = join(root, 'other')
    if (mode === 'strict') {
      expect(await rpc(token, report, args)).toBe(false)
      expect(cards).toHaveLength(1)
      allow = true
    }
    for (const invalid of [
      { jobId: 'f'.repeat(32) },
      { featurePath: '../escape' },
      { syncedScreens: ['b'] },
      { cases: [item, { ...item, screenId: 'b' }] },
      { cases: [{ ...item, caseId: '../bad' }] },
      { questions: [{ screenId: 'b', text: '是否允许', options: ['是', '否'] }] },
      { answerQuestion: '代签' },
    ]) {
      expect(await rpc(token, report, { ...args, ...invalid })).toBe(false)
    }
    expect((await readCases()).totalCases).toBe(0)
    expect(await rpc(token, report, args)).toMatchObject({ status: '已完成', caseIds: ['home-01'] })
    expect(cards.length > 0).toBe(mode === 'strict')
    expect(await rpc(token, report, args)).toBe(false)
    expect(await authoring()).toMatchObject({
      reviews: { a: { design: screens.a } },
      status: '已完成',
      runId: job.runId,
    })
    expect(await readCases()).toMatchObject({
      stationPassed: true,
      totalCases: 1,
      caseRun: { active: false },
    })
    active = root
    await state.finishRun(job.conversationId!, job.runId!, 'succeeded')
    host.finishRun(job.conversationId!, job.runId!)
    const second = await author('next')
    const nextToken = host.createToolSession(context(second))
    const count = cards.length
    allow = false
    const response = await rpc(nextToken, report, {
      jobId: second.jobId,
      questions: [{ screenId: 'a', text: '可以撤销吗', options: ['可以', '不可以'] }],
    })
    if (mode === 'strict') {
      expect(response).toMatchObject({ status: '需你定' })
      expect(cards).toHaveLength(count)
      expect((await readCases()).stationPassed).toBe(false)
    } else {
      expect(response).toBe(false)
      expect(cards).toHaveLength(count + 1)
      await casesAction(
        { workspacePath: root, featurePath, action: 'cancelAuthor', jobId: second.jobId! },
        { runs },
      )
      expect(abort).toHaveBeenCalledWith(second.conversationId, second.runId, true)
      expect((await authoring()).status).toBe('已取消')
    }
  },
)
it('整功能提炼后只派过期页面，保留兄弟页和未决问题，禁止覆盖并发轻编辑', async () => {
  manager.setMode('full')
  const first = await author('both', 'write')
  expect(
    await rpc(host.createToolSession(context(first)), report, {
      jobId: first.jobId,
      cases: [item, { ...item, screenId: 'b' }],
      questions: [{ screenId: 'b', text: '如何处理', options: ['保留', '清除'] }],
    }),
  ).toMatchObject({ status: '需你定' })
  await state.finishRun(first.conversationId!, first.runId!, 'succeeded')
  const sibling = await readFile(path('cases/home-02/case.yaml'), 'utf8')
  await writeFile(path('mockups/a.html'), '<p>新设计</p>')
  const before = (await readCases()).blocks[0]
  expect(before.changed).toBe(true)
  await define({
    action: 'confirm',
    workspacePath: root,
    featurePath,
    screenId: 'a',
    expectedDigest: before.designDigest,
  })
  const sync = await author('sync', 'sync')
  expect((await authoring()).targets).toEqual(['a'])
  const token = host.createToolSession(context(sync))
  const update = {
    jobId: sync.jobId,
    cases: [{ ...item, caseId: 'home-01', name: '新设计保存入口' }],
    syncedScreens: ['a'],
  }
  expect(await rpc(token, report, { ...update, syncedScreens: ['b'] })).toBe(false)
  expect(await rpc(token, report, update)).toMatchObject({ status: '需你定' })
  expect(await readFile(path('cases/home-02/case.yaml'), 'utf8')).toEqual(sibling)
  const after = await readCases()
  expect(after.blocks[0]).toMatchObject({ changed: false, reviewStatus: 'checked' })
  expect(after.cases[0].name).toBe('新设计保存入口')
  expect(after.questions).toHaveLength(1)
  await state.finishRun(sync.conversationId!, sync.runId!, 'succeeded')
  const third = await author('new')
  await casesAction({
    workspacePath: root,
    featurePath,
    action: 'toggleVerify',
    screenId: 'a',
    expectedDigest: after.blocks[0].digest,
    caseId: 'home-01',
  })
  expect(
    await rpc(host.createToolSession(context(third)), report, { ...update, jobId: third.jobId }),
  ).toBe(false)
  expect((await readCases()).cases[0].verify).toBe('人工')
  await state.finishRun(third.conversationId!, third.runId!, 'succeeded')
  expect((await readCases()).caseRun?.status).toBe(unreported)
})

const phone = {
  serial: 'usb',
  acquire: vi.fn(async (_id: string) => {}),
  release: vi.fn(async (_id: string) => {}),
  capture: vi.fn(),
}
const iterateName = 'appdev_report_iterate'
const scope = () => ({ workspacePath: root, featurePath, screenId: 'a' })
const startIteration = (
  kind: 'repair' | 'retest' | 'install' | 'compare',
  requestId: string,
  issueIds?: string[],
) => iterate({ ...scope(), action: 'dispatch', kind, requestId, issueIds }, { runs })
const build = { apkSha256: 'c'.repeat(64), appVersion: '1.2', device: 'usb' }
async function prepareIteration() {
  const base = { workspacePath: root, featurePath }
  const batch = await develop({ ...base, action: 'enqueue', requestId: 'seed', screens })
  await develop({
    ...base,
    action: 'completeJob',
    jobId: batch.jobId!,
    expectedStatus: '排队中',
    outcome: '已完成',
  })
  await develop({ ...base, action: 'verifyFeature' })
  await mkdir(path('cases/home-01'), { recursive: true })
  await writeFile(
    path('cases/home-01/case.yaml'),
    'screen: a\nname: 保存\nverify: 机器\nthen: 成功\ntype: 正常进入\nround: 1',
  )
  await mkdir(path('cases/walk'))
  await writeFile(
    path('cases/walk/case.yaml'),
    'screen: a\nname: 检查\nverify: 人工\nthen: 成功\ntype: 正常进入\nround: 1',
  )
  await writeFile(
    path('frame.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    ),
  )
}
const results = [
  { caseId: 'home-01', state: 'PASSED', note: '保存成功', screenshots: ['frame.png'] },
]
it.each(['full', 'auto', 'strict'] as const)(
  '实机任务 %s 三档权限、切档、禁用、跨项目身份/路径、禁止代签、主进程绑定对照包',
  async (mode) => {
    await prepareIteration()
    manager.setMode(mode)
    const job = await startIteration('install', 'new-build')
    expect((await startIteration('install', 'new-build')).deduplicated).toBe(true)
    expect(started).toHaveBeenCalledOnce()
    expect(started.mock.calls[0][0].text).toContain('install -r')
    expect(phone.acquire).toHaveBeenCalledWith('agent:' + job.jobId)
    expect(job.prompt).toBeUndefined()
    const ctx = context(job)
    const token = host.createToolSession(ctx)
    expect(await rpc(token)).toEqual([iterateName])
    const args = { ...build, jobId: job.jobId, results }
    for (const invalid of [
      { agentRunId: 'other' },
      { conversationId: 'other' },
      { trustedWorkspace: { ...ctx.trustedWorkspace, rootPath: tmpdir(), workspaceKey: tmpdir() } },
    ]) {
      const bad = host.createToolSession({ ...ctx, ...invalid })
      expect(await rpc(bad)).toEqual([])
      expect(await rpc(bad, iterateName, args)).toBe(false)
    }
    host.setModuleEnabled('app-development', false)
    expect(await rpc(token, iterateName, args)).toBe(false)
    host.setModuleEnabled('app-development', true)
    active = join(root, 'other')
    manager.setMode(mode === 'strict' ? 'full' : 'strict')
    if (mode === 'strict') {
      expect(await rpc(token, iterateName, args)).toBe(false)
      expect(cards).toHaveLength(1)
      allow = true
    }
    await symlink(tmpdir(), path('outside'))
    for (const invalid of [
      { jobId: '0'.repeat(32) },
      { device: 'different' },
      { walkSign: true },
      { finish: true },
      { featurePath: '../x' },
      { results: [{ ...results[0], caseId: 'walk' }] },
      { results: [{ ...results[0], screenshots: ['../x.png'] }] },
      { results: [{ ...results[0], screenshots: ['outside/x.png'] }] },
      { comparisons: [{ screenId: 'b', conclusion: '可交用户验收' }] },
    ]) {
      expect(await rpc(token, iterateName, { ...args, ...invalid })).toBe(false)
    }
    expect((await readProductIterate(scope())).testedBuild).toBe('')
    expect(await rpc(token, iterateName, args)).toMatchObject({ status: '已完成' })
    expect(cards.length > 0).toBe(mode === 'strict')
    expect(await rpc(token, iterateName, args)).toBe(false)
    const snap = await readProductIterate(scope())
    expect(snap.cases[0].latestResult).toMatchObject({
      ...build,
      screenshots: ['frame.png'],
      state: 'PASSED',
    })
    expect(snap.jobs[0]).toMatchObject({ status: '已完成', runId: job.runId })
    active = root
    await state.finishRun(job.conversationId!, job.runId!, 'succeeded')
    host.finishRun(job.conversationId!, job.runId!)
    const next = await startIteration('compare', 'cmp')
    const compare = host.createToolSession(context(next))
    const count = cards.length
    allow = false
    const audit = {
      jobId: next.jobId,
      comparisons: [{ screenId: 'a', conclusion: '可交用户验收' }],
    }
    if (mode !== 'strict') {
      expect(await rpc(compare, iterateName, audit)).toBe(false)
      expect(cards.length).toBe(count + 1)
      allow = true
    }
    expect(await rpc(compare, iterateName, audit)).toMatchObject({ status: '已完成' })
    const ledger = JSON.parse(await readFile(path('runs/4-iterate/screens.json'), 'utf8'))
    expect(ledger.comparisons.a).toMatchObject({ design: screens.a, build: build.apkSha256 })
    expect((await readProductIterate(scope())).comparedScreens).toBe(1)
  },
)
it('合批修复与开发互斥，回写限定问题单，自动测停跑与重启对账', async () => {
  await prepareIteration()
  manager.setMode('full')
  for (const summary of ['错位', '无法点击'])
    await iterate({ ...scope(), action: 'createIssue', summary })
  const ids = ['ISSUE-0001', 'ISSUE-0002']
  const job = await startIteration('repair', 'fix', ids)
  const token = host.createToolSession(context(job))
  expect(() =>
    runs.assertAvailable({
      workspacePath: root,
      productReal: join(root, 'product'),
      featurePath: 'product/other',
      kind: 'develop',
      jobId: 'dev',
    }),
  ).toThrow('已有写码')
  const issues = ids.map((issueId) => ({ issueId, nextState: 'RETEST', note: '已修复' }))
  expect(await rpc(token, iterateName, { jobId: job.jobId, issues: issues.slice(1) })).toBe(false)
  expect(await rpc(token, iterateName, { jobId: job.jobId, issues })).toMatchObject({
    status: '已完成',
  })
  expect((await readProductIterate(scope())).issuesList.every((i) => i.state === 'RETEST')).toBe(
    true,
  )
  await state.finishRun(job.conversationId!, job.runId!, 'succeeded')
  const test = await startIteration('retest', 'test')
  await iterate({ ...scope(), action: 'cancelJob', jobId: test.jobId! }, { runs })
  expect(abort).toHaveBeenCalledWith(test.conversationId, test.runId, true)
  expect(phone.release).toHaveBeenCalledWith('agent:' + test.jobId)
  const next = await startIteration('retest', 'test2')
  await state.finishRun(next.conversationId!, next.runId!, 'succeeded')
  runs = new ProductRuns(runs.sessions)
  expect((await readProductIterate(scope(), { runs })).jobs[0].status).toBe(unreported)
  expect(started).toHaveBeenCalledTimes(3)
})

it('实测失败生成问题，单修、保数据覆盖复测和关单复用同一证据链', async () => {
  await prepareIteration()
  manager.setMode('full')
  async function reportJob(kind: 'retest' | 'install' | 'repair', payload: object, id?: string) {
    const job = await iterate(
      { ...scope(), action: 'dispatch', kind, issueId: id, requestId: kind },
      { runs },
    )
    const token = host.createToolSession(context(job))
    expect(await rpc(token, iterateName, { jobId: job.jobId, ...payload })).toMatchObject({
      status: '已完成',
    })
    await state.finishRun(job.conversationId!, job.runId!, 'succeeded')
    runs.releaseMirror(job.runId!)
    return readProductIterate(scope())
  }
  const failed = await reportJob('retest', {
    ...build,
    results: [{ ...results[0], state: 'FAILED', note: '按钮失灵' }],
  })
  const issueId = failed.issuesList[0].id
  expect(failed.issuesList[0]).toMatchObject({
    ...build,
    caseId: 'home-01',
    screenshots: ['frame.png'],
  })
  const fixed = await reportJob(
    'repair',
    { issues: [{ issueId, nextState: 'RETEST', note: '修复点击处理' }] },
    issueId,
  )
  expect(fixed.issuesList[0].state).toBe('RETEST')
  const installed = await reportJob(
    'install',
    {
      ...build,
      apkSha256: 'd'.repeat(64),
      results,
      issues: [{ issueId, nextState: 'ACCEPTANCE', note: '按钮正常' }],
    },
    issueId,
  )
  expect(installed.issuesList[0].state).toBe('ACCEPTANCE')
  expect(installed.machinePassed).toBe(1)
  await iterate({
    ...scope(),
    action: 'updateIssue',
    caseId: 'home-01',
    issueId,
    nextState: 'CLOSED',
  })
  expect((await readProductIterate(scope())).openIssuesCount).toBe(0)
})
