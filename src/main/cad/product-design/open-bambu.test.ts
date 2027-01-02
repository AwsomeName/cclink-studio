import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { designAction } from '../../../shared/cad/speaker-fit'
import type { ExternalToolStatus } from '../../../shared/external-tools'
import { FileService } from '../../fs/file-service'
import { fileHash } from '../../fs/project-file-source'
import { ProjectFiles } from '../../fs/project-files'
import { CadToolModule } from '../../mcp/modules/cad'
import { PermissionManager } from '../../mcp/permission'
import { McpToolHost } from '../../mcp/tool-host'
import { BambuOpenService } from './open-bambu'
import { ProductDesignService } from './product-design-service'
import { designStep } from './step-design'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, shell: {} }))
const partDir = '产品设计/底座 (小)'
const name = 'cad_open_in_bambu_studio'
const version = { file: 'V1.step', revision: randomUUID(), hash: fileHash('one') }
const document = {
  title: '底座',
  format: 'cclink-design/1',
  source: { path: '底座.step', hash: version.hash },
  versions: [version, { file: 'V2.step', revision: randomUUID(), hash: fileHash('two') }],
  trials: [],
  notes: [],
}
const ready: ExternalToolStatus = {
  id: 'bambu-studio',
  state: 'ready',
  path: '/Applications/BambuStudio.app',
  version: null,
  detail: null,
  checkedAt: 1,
}
const origin = vi.fn(async (_root: string) => {})
const check = vi.fn(async (): Promise<ExternalToolStatus> => ready)
const launch = vi.fn(async (_bundle: string, _path: string, _signal: AbortSignal) => {})
let root: string,
  path: string,
  step: string,
  files: FileService,
  service: BambuOpenService,
  projects: ProjectFiles
beforeEach(async () => {
  vi.clearAllMocks()
  root = await realpath(await mkdtemp(join(tmpdir(), 'studio-bambu-')))
  files = new FileService({ getActiveWorkspace: () => root, assertWorkspaceOrigin: origin })
  service = new BambuOpenService(files, { check }, launch)
  projects = new ProjectFiles(files)
  path = join(root, partDir, 'design.json')
  step = join(root, partDir, version.file)
  await mkdir(join(root, partDir), { recursive: true })
  await writeFile(path, JSON.stringify(document))
  await writeFile(step, 'one')
  await writeFile(join(root, partDir, 'V2.step'), 'two')
})
afterEach(async () => {
  projects.dispose()
  await rm(root, { recursive: true, force: true })
})
const open = (target = version) =>
  designStep(
    files,
    new ProductDesignService(files, service),
    root,
    designAction.parse({ kind: 'openBambu', path, version: target }),
    new AbortController().signal,
    undefined,
    projects.open({ kind: 'local', path: root }),
  )

describe('打开锁定的 STEP', () => {
  it('仅提交指定版本，系统受理不等于完成导入，失败可以重试', async () => {
    check.mockResolvedValueOnce({ ...ready, state: 'missing', path: null })
    expect(await open()).toMatchObject({ state: 'unavailable' })
    expect(launch).not.toHaveBeenCalled()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    launch
      .mockRejectedValueOnce({
        code: 1,
        stderr: 'cannot be opened, error=Error Domain=NSCocoaErrorDomain Code=260 "no such file."',
      })
      .mockRejectedValueOnce({ killed: true })
    expect(await open()).toMatchObject({
      state: 'failed',
      message: expect.stringContaining('错误 1（no such file.）'),
    })
    expect(warn).toHaveBeenLastCalledWith(
      '[BambuOpen]',
      expect.objectContaining({ state: 'failed', code: 1, app: ready.path }),
    )
    const late = await open()
    expect(late).toMatchObject({
      state: 'failed',
      message: expect.stringContaining('超时，无法确认是否已打开'),
    })
    expect(JSON.stringify(late)).not.toContain('未能打开')
    warn.mockRestore()
    const result = await open()
    expect(result).toMatchObject({
      state: 'accepted',
      message: expect.stringContaining('系统已受理'),
    })
    expect(JSON.stringify(result)).not.toContain('已导入')
    expect(launch).toHaveBeenCalledWith(ready.path, step, expect.any(AbortSignal))
    expect(check).toHaveBeenCalledTimes(4)
    expect(await readFile(path, 'utf8')).toBe(JSON.stringify(document))
  })
  it('拒绝工作副本、未登记版本、陈旧身份、丢失、替换和链接', async () => {
    expect(() => open({ ...version, file: 'model.step' })).toThrow()
    for (const alternate of [
      { file: 'V3.step' },
      { hash: fileHash('two') },
      { revision: randomUUID() },
    ])
      expect(await open({ ...version, ...alternate })).toMatchObject({ state: 'invalid' })
    await writeFile(step, 'two')
    expect(await open()).toMatchObject({ state: 'invalid' })
    await rm(step)
    expect(await open()).toMatchObject({ state: 'invalid' })
    const other = join(root, 'one.step')
    await writeFile(other, 'one')
    await symlink(other, step)
    expect(await open()).toMatchObject({ state: 'invalid' })
    await rm(step)
    await mkdir(step)
    expect(await open()).toMatchObject({ state: 'invalid' })
    expect(launch).not.toHaveBeenCalled()
  })
  it('项目登记在探测期间失效时拒绝打开', async () => {
    check.mockImplementationOnce(async () => {
      origin.mockRejectedValueOnce(Error('登记已失效'))
      return ready
    })
    expect(await open()).toMatchObject({ state: 'invalid' })
    expect(origin).toHaveBeenCalledWith(root)
    expect(launch).not.toHaveBeenCalled()
  })
  it('应用探测期间改动清单、切换工作区或替换目录都不能打开', async () => {
    check.mockImplementationOnce(async () => {
      await writeFile(
        path,
        JSON.stringify({ ...document, versions: [{ ...version, revision: randomUUID() }] }),
      )
      return ready
    })
    await expect(service.openForAgent(root, partDir, version.file)).rejects.toThrow(
      /锁定版本已变化/,
    )
    await writeFile(path, JSON.stringify(document))
    check.mockImplementationOnce(async () => {
      projects.reset()
      return ready
    })
    await expect(open()).rejects.toThrow()
    const moved = root + '-old'
    check.mockImplementationOnce(async () => {
      await rename(root, moved)
      await mkdir(root)
      return ready
    })
    try {
      await expect(open()).rejects.toThrow()
    } finally {
      await rm(moved, { recursive: true, force: true })
    }
    expect(launch).not.toHaveBeenCalled()
  })
})

it('真实 CAD 工具经统一授权执行，按轮切档，越界与停用均拒绝', async () => {
  const permission = new PermissionManager({} as never)
  const confirm = vi.fn(async () => false)
  const host = new McpToolHost({
    getMode: () => permission.getMode(),
    needsConfirmation: (tool, annotations, options) =>
      permission.needsConfirmation(tool, annotations, options),
    requestConfirmation: confirm,
  })
  host.registerModule(new CadToolModule({} as never, {} as never, files, service))
  try {
    const port = await host.start()
    const turn = (mode: 'auto' | 'strict' | 'full') => {
      permission.setMode(mode)
      return host.createToolSession({
        conversationId: 'bambu',
        agentRunId: randomUUID(),
        trustedWorkspace: { kind: 'local', rootPath: root, workspaceKey: root },
      })
    }
    const call = async (token: string, dir = partDir, versionFile = version.file) => {
      const response = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: { partDir: dir, versionFile } },
        }),
      })
      const body = (await response.json()) as {
        result: { isError?: boolean; content: { text: string }[] }
      }
      return body.result
    }
    const full = turn('full')
    expect(host.getToolSessionTools(full).map((t) => t.name)).toContain(name)
    expect((await call(full)).content[0].text).toContain('系统已受理')
    expect(launch).toHaveBeenCalledWith(ready.path, step, expect.any(AbortSignal))
    expect((await call(turn('auto'))).content[0].text).toContain('系统已受理')
    expect(confirm).not.toHaveBeenCalled()
    const strict = turn('strict')
    expect((await call(strict)).isError).toBe(true)
    expect(launch).toHaveBeenCalledTimes(2)
    confirm.mockResolvedValueOnce(true)
    expect((await call(strict)).content[0].text).toContain('系统已受理')
    const next = turn('full')
    expect((await call(next)).content[0].text).toContain('系统已受理')
    expect(confirm).toHaveBeenCalledTimes(2)
    expect((await call(next, '../' + partDir)).isError).toBe(true)
    expect((await call(next, partDir, '../V1.step')).isError).toBe(true)
    host.setModuleEnabled('cad', false)
    expect(host.getToolSessionTools(next).map((t) => t.name)).not.toContain(name)
    expect((await call(next)).isError).toBe(true)
    expect(launch).toHaveBeenCalledTimes(4)
  } finally {
    await host.stop()
  }
})
