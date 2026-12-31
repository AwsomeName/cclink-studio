import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
  readFile,
  symlink,
  readdir,
} from 'node:fs/promises'
import { FileService } from '../fs/file-service'
import { ProjectAffairFiles } from './project-affair-files'
import { ProjectAffairHarness } from './project-affair-harness'
import type { GenerateAffair } from './project-research'
import type {
  ProjectAffairSnapshot,
  ProjectAdvance,
} from '../../shared/project-affair/project-affair'
import { projectAffairIpcContracts } from '../../shared/ipc/project-affair-contract'
const home = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => home.path }, shell: {} }))
let root: string,
  dir: string,
  source: string,
  task: ProjectAffairSnapshot,
  files: FileService,
  service: ProjectAffairFiles,
  h: ProjectAffairHarness
const access = <T>(fn: () => Promise<T>) =>
  files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, fn)
const quote = '可见光透过率为百分之九十'
const candidate = JSON.stringify({ paragraphs: [{ text: '透过率 90%', source: '报告.md', quote }] })
const verdict = (prompt: string, pass = true) =>
  JSON.stringify({
    checks: JSON.parse(prompt.split('\n').at(-1)!).checks.map((_: unknown, index: number) => ({
      index,
      pass,
      reason: pass ? '可定位' : '未说明测量条件',
    })),
  })
const worker = vi.fn<GenerateAffair>()
function restart() {
  service = new ProjectAffairFiles(files)
  h = new ProjectAffairHarness(service, join(root, '.receipts'), worker, () => {})
}
const read = () => h.read(root, task.path)
async function request(action: ProjectAdvance['action'] = 'auto') {
  const a = await read()
  return { action, id: task.id, path: task.path, revision: a.execution!.revision }
}
async function advance(action: ProjectAdvance['action'] = 'auto') {
  await h.command(root, await request(action))
  await h.settled(root, task.id)
  return (await read()).execution!
}
beforeEach(async () => {
  root = home.path = await realpath(await mkdtemp(join(tmpdir(), 'affair-run-')))
  files = new FileService({ getActiveWorkspace: () => root })
  restart()
  worker
    .mockReset()
    .mockImplementation(async (role, prompt) => (role === 'execute' ? candidate : verdict(prompt)))
  await access(async () => {
    task = await service.create(root, {
      root,
      title: '镜片',
      goal: '核实参数',
      acceptance: '逐段引文',
    })
    dir = dirname(task.path)
    source = join(dir, '证据', '报告.md')
    await writeFile(source, '测试数据\n' + quote)
  })
})
afterEach(async () => {
  await h.stop()
  await rm(root, { recursive: true, force: true })
})
it('uses one dispatcher across manual, automatic and fresh host, publishes only after independent checks', () =>
  access(async () => {
    const one = await advance('single')
    expect(one).toMatchObject({ status: 'paused', step: 1 })
    expect(worker.mock.calls.map((c) => c[0])).toEqual(['execute', 'evaluate'])
    expect(await readdir(join(dir, '产出'))).toEqual([])
    restart()
    const result = await advance()
    expect(result.status, result.message).toBe('done')
    expect(result.report).toContain('报告.md · 第 2 行')
    expect(worker.mock.calls.map((c) => c[0])).toEqual([
      'execute',
      'evaluate',
      'execute',
      'evaluate',
      'execute',
      'evaluate',
    ])
    expect(await readFile(join(dir, result.output!), 'utf8')).toBe(result.report)
    restart()
    await expect(advance()).rejects.toThrow(/已通过/)
    await writeFile(join(dir, result.output!), '伪造')
    expect((await read()).execution?.blocked).toMatch(/报告被修改/)
  }))
it('fails closed on missing quotes, feeds back the error, persists both attempts and requires explicit retry', () =>
  access(async () => {
    worker.mockResolvedValue(candidate.replace(quote, '虚构的未授权报告原文'))
    const first = await advance('single')
    expect(first.stalls).toBe(1)
    restart()
    const result = await advance()
    expect(result).toMatchObject({ status: 'decision', stalls: 2, attempt: 2 })
    expect(worker).toHaveBeenCalledTimes(2)
    expect(worker.mock.calls[1][1]).toContain('请在授权资料中定位')
    restart()
    expect((await read()).execution?.stalls).toBe(2)
    expect(await readdir(join(dir, '产出'))).toEqual([])
    worker.mockImplementation(async (role, p) => (role === 'execute' ? candidate : verdict(p)))
    expect((await advance()).status).toBe('done')
  }))
it('counts repeated independent refusals, including after a successful hard gate', () =>
  access(async () => {
    worker.mockImplementation(async (role, p) =>
      role === 'execute' ? candidate : verdict(p, false),
    )
    expect(await advance()).toMatchObject({ stalls: 2, status: 'decision' })
    expect(worker).toHaveBeenCalledTimes(4)
    expect(worker.mock.calls[2][1]).toContain('未说明测量条件')
  }))
it('reconciles a draft on restart before any new generation, evaluator outages have a separate budget', () =>
  access(async () => {
    worker.mockImplementation(async (role) => (role === 'execute' ? candidate : '{}'))
    expect(await advance()).toMatchObject({ status: 'decision', stalls: 0, reviewing: true })
    expect(worker.mock.calls.map((c) => c[0])).toEqual(['execute', 'evaluate', 'evaluate'])
    restart()
    worker.mockImplementation(async (_, p) => verdict(p))
    expect(await advance('single')).toMatchObject({ status: 'paused', step: 1 })
    expect(worker.mock.calls.at(-1)?.[0]).toBe('evaluate')
  }))
it('does not dispatch on stale confirmation, outside links or a forged progress summary', () =>
  access(async () => {
    const old = await request()
    await writeFile(source, '修改材料')
    await expect(h.command(root, old)).rejects.toThrow(/变化/)
    await writeFile(join(dir, '进度.md'), '已完成')
    expect((await read()).execution?.status).toBe('ready')
    await symlink(task.path, join(dir, '证据', '旁路.md'))
    expect((await read()).execution?.blocked).toBeTruthy()
    expect(worker).not.toHaveBeenCalled()
    expect(() =>
      projectAffairIpcContracts.advanceProjectAffair.parseArgs([{ ...old, approved: true }]),
    ).toThrow()
  }))
it('rejects changed input on return and never commits a stale acceptance', () =>
  access(async () => {
    worker.mockImplementation(async (role, p) => {
      if (role === 'execute') return candidate
      await writeFile(join(dir, '方案.md'), '外部新目标')
      return verdict(p)
    })
    expect(await advance()).toMatchObject({ status: 'decision' })
    expect(worker).toHaveBeenCalledTimes(2)
    expect(await readdir(join(dir, '产出'))).toEqual([])
  }))
it('pauses at an in-flight boundary, rejects duplicate dispatch and verifies the exact saved draft', () =>
  access(async () => {
    const pause = await request('pause')
    worker.mockImplementationOnce(async () => {
      await expect(h.command(root, { ...pause, action: 'auto' })).rejects.toThrow(/正在运行/)
      await h.command(root, pause)
      return candidate
    })
    expect(await advance()).toMatchObject({ status: 'paused', reviewing: true })
    expect(worker).toHaveBeenCalledTimes(1)
    restart()
    expect((await advance()).status).toBe('done')
    expect(worker.mock.calls[1][0]).toBe('evaluate')
  }))
it('after shutdown during review, does not re-run the executor or trust a rolled back journal', () =>
  access(async () => {
    let started!: () => void
    const wait = new Promise<void>((resolve) => {
      started = resolve
    })
    worker.mockImplementation(async (role, _, signal) => {
      if (role === 'execute') return candidate
      started()
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('stop'))),
      )
    })
    await h.command(root, await request())
    await wait
    await h.stop()
    restart()
    expect((await read()).execution).toMatchObject({ status: 'paused', reviewing: true })
    worker.mockImplementation(async (_, p) => verdict(p))
    expect(await advance('single')).toMatchObject({ step: 1 })
    expect(worker.mock.calls[2][0]).toBe('evaluate')
    await writeFile(join(dir, '记录.md'), task.history)
    expect((await read()).execution?.blocked).toMatch(/凭据/)
  }))
it('requires fresh approval of added files, retains the verified step, and derives missing or forged progress from the log', () =>
  access(async () => {
    await advance('single')
    const old = await request()
    await writeFile(join(dir, '证据', '新增.txt'), '补充日期和测试条件')
    await expect(h.command(root, old)).rejects.toThrow(/变化/)
    const pending = (await read()).execution!
    expect(pending.status).toBe('decision')
    expect(pending.message).toContain('新增.txt')
    expect(worker).toHaveBeenCalledTimes(2)
    await writeFile(join(dir, '进度.md'), '伪造完成')
    expect((await read()).progress).not.toContain('伪造完成')
    await rm(join(dir, '进度.md'))
    restart()
    expect(await advance('single')).toMatchObject({ status: 'paused', step: 2 })
    expect(worker.mock.calls[2][1]).toContain('新增.txt')
    expect(await readFile(join(dir, '进度.md'), 'utf8')).toContain('已暂停')
    await writeFile(source, '旧资料已经变化')
    expect((await read()).execution).toMatchObject({ status: 'ready', step: 0 })
  }))
it('blocks scope escalation without auto-retrying an external operation', () =>
  access(async () => {
    worker.mockResolvedValue(JSON.stringify({ decision: '需要对外发送报告' }))
    expect(await advance()).toMatchObject({ status: 'decision', stalls: 0 })
    expect(worker).toHaveBeenCalledTimes(1)
    expect(await readdir(join(dir, '产出'))).toEqual([])
  }))
it('only a strict superset of independently passed items counts as progress', () =>
  access(async () => {
    worker.mockImplementation(async (role, p) => {
      if (role === 'execute') return candidate
      const v = JSON.parse(verdict(p, false))
      v.checks[0].pass = true
      return JSON.stringify(v)
    })
    expect(await advance()).toMatchObject({ status: 'decision', attempt: 3, stalls: 2 })
    expect(worker).toHaveBeenCalledTimes(6)
  }))

it.each(['plan', 'malformed', 'history', 'directory'])(
  'preserves historical affairs read-only after restart (%s)',
  (marker) =>
    access(async () => {
      const stale = await request()
      const plan =
        marker === 'plan'
          ? '## 周期\r\n\r\n每天 09:00 · UTC\r\n'
          : marker === 'malformed'
            ? '# 旧方案\n## 周期  \n无效时间'
            : task.plan
      const history =
        marker === 'history'
          ? task.history +
            '- 2026-12-26T00:00:00.000Z · 第 2 轮 · 启动补跑 · 第 1 步 · 1 次 · 中断\n'
          : task.history
      const report = join(dir, '轮次', 'R2', '报告.md')
      if (marker === 'directory') {
        await mkdir(dirname(report))
        await writeFile(report, '历史报告')
      }
      await writeFile(join(dir, '方案.md'), plan)
      await writeFile(join(dir, '记录.md'), history)
      restart()
      expect((await h.list(root))[0].activity).toContain('只读')
      const view = await read()
      expect(view.readOnlyReason).toContain('只读')
      expect(view.execution).toBeUndefined()
      expect(view.progress).toBe(task.progress)
      await expect(h.command(root, stale)).rejects.toThrow('只读')
      await expect(
        service.save(root, {
          id: task.id,
          path: task.path,
          expectedHash: view.hash,
          plan: '改为单件',
        }),
      ).rejects.toThrow('只读')
      expect(await readFile(join(dir, '方案.md'), 'utf8')).toBe(plan)
      expect(await readFile(join(dir, '记录.md'), 'utf8')).toBe(history)
      expect(await readFile(join(dir, '进度.md'), 'utf8')).toBe(task.progress)
      if (marker === 'directory') expect(await readFile(report, 'utf8')).toBe('历史报告')
      expect(worker).not.toHaveBeenCalled()
    }),
)

it('rejects retired IPC fields and actions, including manual insertion of a schedule section', () =>
  access(async () => {
    const input = { root, title: '目标', goal: '确定要求', acceptance: '' }
    expect(() =>
      projectAffairIpcContracts.createProjectAffair.parseArgs([
        { ...input, schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' } },
      ]),
    ).toThrow()
    const command = await request()
    for (const action of ['trial', 'enable', 'disable', 'resolve']) {
      expect(() =>
        projectAffairIpcContracts.advanceProjectAffair.parseArgs([{ ...command, action }]),
      ).toThrow()
    }
    const plan = '## 周期\n每天 09:00 · UTC'
    await expect(service.create(root, { ...input, goal: plan })).rejects.toThrow('定时任务')
    await expect(
      service.save(root, { id: task.id, path: task.path, expectedHash: task.hash, plan }),
    ).rejects.toThrow('定时任务')
    expect((await read()).plan).toBe(task.plan)
    expect(await h.list(root)).toHaveLength(1)
    expect(worker).not.toHaveBeenCalled()
  }))
