import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { FileService } from '../fs/file-service'
import { ProjectAffairFiles } from '../project-affair/project-affair-files'
import { ProjectAffairHarness } from '../project-affair/project-affair-harness'
import type { GenerateAffair } from '../project-affair/project-research'
import { BotAffairBridge } from './bot-affair-bridge'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => home.path }, shell: {} }))
const step = {
  id: 's1',
  kind: 'affair' as const,
  mode: 'research' as const,
  attempts: 0,
  description: '核实参数',
  target: '',
  done: false,
}
const generate = vi.fn<GenerateAffair>()
let root: string, files: FileService, harness: ProjectAffairHarness, bridge: BotAffairBridge
const withRoot = <T>(path: string, run: () => Promise<T>) =>
  files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: path } }, run)
beforeEach(async () => {
  root = home.path = await realpath(await mkdtemp(join(tmpdir(), 'bot-affair-')))
  files = new FileService({ getActiveWorkspace: () => root })
  const service = new ProjectAffairFiles(files)
  generate.mockReset()
  harness = new ProjectAffairHarness(service, join(root, '.receipts'), generate, (r) =>
    bridge.changed(r),
  )
  bridge = new BotAffairBridge(service, harness, { withRoot })
})
afterEach(async () => {
  await harness.stop()
  await rm(root, { force: true, recursive: true })
})
it('creates through ProjectAffairFiles, preserves the evidence gate and follows the one harness job through completion', async () => {
  const signal = new AbortController().signal
  const bind = vi.fn()
  const first = await bridge.dispatch(root, step, '核验镜片参数', bind, signal)
  expect(first.ok).toBe(false)
  expect(first.summary).toContain('证据')
  expect(generate).not.toHaveBeenCalled()
  const target = bind.mock.calls[0][0] as string
  const path = join(root, target)
  const quote = '可见光透过率为百分之九十'
  await writeFile(join(dirname(path), '证据', '报告.md'), quote)
  let resume!: () => void
  const delay = new Promise<void>((resolve) => {
    resume = resolve
  })
  generate.mockImplementation(async (role, prompt) => {
    await delay
    return JSON.stringify(
      role === 'execute'
        ? { paragraphs: [{ text: '透过率 90%', source: '报告.md', quote }] }
        : {
            checks: JSON.parse(prompt.split('\n').at(-1)!).checks.map(
              (_: unknown, index: number) => ({ index, pass: true, reason: '可定位' }),
            ),
          },
    )
  })
  const result = bridge.dispatch(root, { ...step, target }, '继续', bind, signal)
  try {
    await vi.waitFor(() => expect(generate).toHaveBeenCalled(), { timeout: 6000 })
    await withRoot(root, async () => {
      const manual = await harness.read(root, path)
      expect(manual.execution?.status).toBe('running')
      await expect(
        harness.command(root, {
          path,
          id: manual.id,
          action: 'auto',
          revision: manual.execution!.revision,
        }),
      ).rejects.toThrow('正在运行')
    })
  } finally {
    resume()
  }
  expect(await result).toMatchObject({ ok: true })
  await withRoot(root, async () => {
    expect(await harness.list(root)).toHaveLength(1)
    expect((await harness.read(root, path)).execution?.status).toBe('done')
  })
})
it('refuses an implicit code or period grant', async () => {
  for (const mode of ['period', 'code'] as const)
    await expect(
      bridge.dispatch(root, { ...step, mode }, 'do it', vi.fn(), new AbortController().signal),
    ).rejects.toThrow('确认')
  expect(generate).not.toHaveBeenCalled()
})

it('resumes a manually paused affair through the Bot and reuses its accepted report', async () => {
  const signal = new AbortController().signal
  const bind = vi.fn()
  await bridge.dispatch(root, step, '核实参数', bind, signal)
  const target = bind.mock.calls[0][0] as string
  const path = join(root, target)
  const quote = '可见光透过率为百分之九十'
  await writeFile(join(dirname(path), '证据', '报告.md'), quote)
  generate.mockImplementation(async (role, prompt) =>
    JSON.stringify(
      role === 'execute'
        ? { paragraphs: [{ text: '透过率 90%', source: '报告.md', quote }] }
        : {
            checks: JSON.parse(prompt.split('\n').at(-1)!).checks.map(
              (_: unknown, index: number) => ({ index, pass: true, reason: '可定位' }),
            ),
          },
    ),
  )
  await withRoot(root, async () => {
    const task = await harness.read(root, path)
    await harness.command(root, {
      path,
      id: task.id,
      revision: task.execution!.revision,
      action: 'single',
    })
    await harness.settled(root, task.id)
    expect((await harness.read(root, path)).execution).toMatchObject({ status: 'paused', step: 1 })
  })
  const resume = () => bridge.dispatch(root, { ...step, target }, '继续', bind, signal)
  expect((await resume()).ok).toBe(true)
  expect(await resume()).toMatchObject({ ok: true, summary: expect.stringContaining('报告.md') })
  expect(generate.mock.calls.map(([role]) => role)).toEqual([
    'execute',
    'evaluate',
    'execute',
    'evaluate',
    'execute',
    'evaluate',
  ])
  expect(await withRoot(root, () => harness.list(root))).toHaveLength(1)
})
