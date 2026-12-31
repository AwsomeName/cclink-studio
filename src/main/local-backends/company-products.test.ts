import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  companyProductInput,
  localToolInput,
  type LocalRequest,
} from '../../shared/ipc/local-backends'
import { backendDraft } from '../../shared/local-backends'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { fixture } from './fixture.test-support'
import { LocalBackendService } from './service'

it('拒绝通过 IPC 或工具参数注入工程路径、已有服务或目录凭据', () => {
  const token = crypto.randomUUID()
  expect(
    companyProductInput.safeParse({ action: 'chooseSource', company: false, path: '/other' })
      .success,
  ).toBe(false)
  expect(
    companyProductInput.safeParse({
      action: 'link',
      token,
      fields: { name: 'a', id: token, path: '/other' },
    }).success,
  ).toBe(false)
  expect(localToolInput.safeParse({ action: 'start', id: token, token }).success).toBe(false)
  expect(localToolInput.safeParse({ action: 'chooseSource', company: false }).success).toBe(false)
})
it.skipIf(process.platform !== 'darwin')(
  '仅持有明确关联的服务，最后一个持有者释放、改绑及退出时停止',
  async () => {
    const f = await fixture()
    const company = join(f.root, 'company')
    const source = join(f.root, 'source')
    const other = join(f.root, 'other')
    const opened = new Set<string>()
    let changed: (e: { opened: string[]; closed: string[] }) => void = () => {}
    let rebound = () => {}
    let bound = company
    const service = new LocalBackendService(
      f.root,
      {
        hostingIdentity: async (path) => path,
        companyHostingIdentity: async (path) => path,
        getFixedSpaces: () => ({
          version: 1,
          personal: null,
          company: { workspacePath: bound, projectId: bound },
          legacyDefaultPath: '',
        }),
        isLocalProjectOpen: (p) => opened.has(p),
        listOpenLocalProjects: () => [],
        onFixedSpacesChanged: (fn) => {
          rebound = fn
          return () => {}
        },
        onLocalProjectsChanged: (fn) => {
          changed = fn
          return () => {}
        },
      },
      () => true,
      () => null,
      () => {},
    )
    try {
      for (const path of [company, source, other]) await mkdir(path)
      await writeFile(join(source, 'server.js'), 'setInterval(()=>{},500)')
      service.start()
      const scope = (root: string) => ({
        ...f.scope,
        root,
        directory: workspaceDirectoryIdentity(root)!,
      })
      const send = (root: string, input: LocalRequest) =>
        service.workspace(scope(root), input, true, undefined, async () => source)
      async function call(root: string, input: LocalRequest) {
        const r = await send(root, input)
        if (!r.ok) throw Error(r.error)
        return r.value
      }
      const register = async (root: string) =>
        (await call(root, { action: 'configure', draft: backendDraft.strip().parse(f.config) }))
          .savedId!
      const id = await register(source),
        unrelated = await register(source),
        foreign = await register(other)
      // 公司目录仅因当前激活而被记作打开，取消关联后不应留下后台进程。
      opened.add(company)
      await writeFile(join(company, 'server.js'), 'setInterval(()=>{},500)')
      const ownId = await register(company)
      const own = await call(company, { action: 'chooseSource', company: true })
      await call(company, {
        action: 'link',
        token: own.source!.token,
        fields: { id: ownId, name: '公司目录' },
      })
      expect((await call(company, { action: 'start', id: ownId })).items[0].pid).toBeTruthy()
      await call(company, { action: 'unlink', id: ownId })
      expect((await call(company, { action: 'list' })).items[0].state).toBe('stopped')
      await call(company, { action: 'remove', id: ownId })
      opened.clear()
      const selected = await call(company, { action: 'chooseSource', company: false })
      const token = selected.source!.token
      const link = { action: 'link', token, fields: { id, name: 'test' } } as const
      expect((await send(company, { ...link, token: crypto.randomUUID() })).ok).toBe(false)
      expect((await send(company, { ...link, fields: { ...link.fields, id: foreign } })).ok).toBe(
        false,
      )
      expect((await send(other, link)).ok).toBe(false)
      await call(company, link)
      const status = async (root = company) => (await call(root, { action: 'list' })).items
      expect((await status()).map((i) => i.id)).toEqual([id])
      expect((await send(company, { action: 'start', id: unrelated })).ok).toBe(false)
      const start = async () => (await call(company, { action: 'start', id })).items[0].pid!
      const first = await start()
      expect(first).toBeTruthy()
      opened.add(source)
      changed({ opened: [source], closed: [] })
      await call(source, { action: 'start', id: unrelated })
      opened.delete(source)
      changed({ closed: [source], opened: [] })
      await vi.waitFor(async () => expect((await status(source))[1].state).toBe('stopped'), {
        timeout: 5000,
      })
      expect((await status())[0].pid).toBe(first)
      const unlink = { action: 'unlink', id } as const
      await call(company, unlink)
      expect((await status(source))[0].pid).toBeUndefined()
      await call(company, link)
      opened.add(source)
      const second = await start()
      await call(company, unlink)
      expect((await status(source))[0].pid).toBe(second)
      opened.clear()
      changed({ closed: [source], opened: [] })
      await vi.waitFor(async () => expect((await status(source))[0].state).toBe('stopped'), {
        timeout: 5000,
      })
      await call(company, link)
      await rename(source, source + '-moved')
      await mkdir(source)
      expect(await send(company, { action: 'start', id })).toMatchObject({
        ok: false,
        code: 'PROJECT_MOVED',
      })
      await rename(source, source + '-empty')
      await rename(source + '-moved', source)
      await start()
      bound = other
      rebound()
      await vi.waitFor(async () => expect((await status(source))[0].state).toBe('stopped'), {
        timeout: 5000,
      })
      expect((await send(other, { action: 'start', id })).ok).toBe(false)
      bound = company
      rebound()
      const last = await start()
      await service.stop()
      expect(() => process.kill(last, 0)).toThrow()
    } finally {
      await service.stop()
      await f.clean()
    }
  },
  30000,
)

it.skipIf(process.platform !== 'darwin')(
  '只识别宿主选择的来源，识别失败可手填，旧令牌的在途结果失效',
  async () => {
    const f = await fixture()
    const company = join(f.root, 'company')
    const source = join(f.root, 'source')
    const { nodeAdapter } = await import('./runtimes/node')
    const detect = vi.spyOn(nodeAdapter, 'detect')
    const service = new LocalBackendService(
      f.root,
      {
        hostingIdentity: async (path) => path,
        companyHostingIdentity: async (path) => path,
        getFixedSpaces: () => ({
          version: 1,
          personal: null,
          company: { workspacePath: company, projectId: company },
          legacyDefaultPath: '',
        }),
        isLocalProjectOpen: () => false,
        listOpenLocalProjects: () => [],
        onLocalProjectsChanged: () => () => {},
      },
      () => true,
      () => null,
      () => {},
    )
    try {
      await mkdir(company)
      await mkdir(source)
      service.start()
      const scope = { ...f.scope, root: company, directory: workspaceDirectoryIdentity(company)! }
      const choose = (own = false) =>
        service.workspace(
          scope,
          { action: 'chooseSource', company: own },
          false,
          undefined,
          async () => source,
        )
      const blank = await choose()
      expect(blank).toMatchObject({
        ok: true,
        value: { drafts: [], notice: expect.stringContaining('未发现') },
      })
      expect(detect).toHaveBeenCalledWith(source, { manifestsOnly: true })
      detect.mockRejectedValueOnce(Error('fixture read error'))
      const failed = await choose()
      expect(failed).toMatchObject({
        ok: true,
        value: {
          drafts: [],
          notice: expect.stringContaining('手动填写'),
          source: { path: source },
        },
      })
      let complete!: () => void
      detect.mockReturnValueOnce(
        new Promise((resolve) => {
          complete = () => resolve([])
        }),
      )
      const old = choose()
      await vi.waitFor(() => expect(detect).toHaveBeenCalledTimes(3))
      await choose(true)
      complete()
      expect(await old).toMatchObject({ ok: false, error: expect.stringContaining('选择已过期') })
      if (!failed.ok) throw Error(failed.error)
      expect(
        await service.workspace(scope, {
          action: 'sourceConfig',
          token: failed.value.source!.token,
          config: {
            action: 'configure',
            draft: backendDraft.strip().parse(f.config),
            preview: true,
          },
        }),
      ).toMatchObject({ ok: false, error: expect.stringContaining('选择已过期') })
    } finally {
      detect.mockRestore()
      await service.stop()
      await f.clean()
    }
  },
)
