import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AliasLocation, FinderAliasAdapter } from './finder-alias'
import { PersonalizationService } from './personalization-service'

const DEFAULT_NAME = 'CCLink Studio 开源版'

/** 内存版桌面：键是路径，owner 为 null 代表用户自己的文件。 */
function fakeDesktop() {
  const files = new Map<string, { owner: string | null; target: string; icon: string | null }>()
  const place = (from: string | null, candidates: string[]): string => {
    const path = candidates.find((candidate) => candidate === from || !files.has(candidate))
    if (!path) throw new Error('no free name')
    return path
  }
  let nextId = 0
  const adapter: FinderAliasAdapter = {
    create: vi.fn(async ({ app, iconPath, candidates, beforePlace }) => {
      const id = `alias-${++nextId}`
      const path = place(null, candidates)
      await beforePlace({ id, path, reference: null })
      files.set(path, { owner: id, target: app, icon: iconPath })
      return { id, path, reference: id }
    }),
    find: vi.fn(async (location: AliasLocation) => {
      if (files.get(location.path)?.owner === location.id) return location.path
      if (!location.reference) return null
      for (const [path, file] of files) if (file.owner === location.id) return path
      return null
    }),
    target: vi.fn(async (path: string) => files.get(path)?.target ?? null),
    update: vi.fn(async ({ location, app, iconPath, candidates, assertCurrent }) => {
      assertCurrent?.()
      const file = files.get(location.path)!
      files.delete(location.path)
      const path = candidates.length ? place(null, candidates) : location.path
      files.set(path, { ...file, target: app, icon: iconPath })
      return { ...location, path }
    }),
  }
  return { files, adapter }
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

describe('PersonalizationService', () => {
  let directory: string
  let settings: { workbenchName: string; workbenchIconFile: string }
  let desktop: ReturnType<typeof fakeDesktop>
  const apply = vi.fn()
  const dockTile = {
    resize: vi.fn((png: Buffer) => Buffer.from('512:' + png.toString())),
    notify: vi.fn(),
  }

  const persist = vi.fn(async (workbenchName: string, workbenchIconFile: string) => {
    settings = { workbenchName, workbenchIconFile }
  })
  const reset = async () => {
    settings = { workbenchName: '', workbenchIconFile: '' }
    return settings
  }
  const renderIcon = async (path: string): Promise<Buffer> => Buffer.from(`png:${path}`)
  const create = (app: string | null = '/Applications/Studio.app', render = renderIcon) =>
    new PersonalizationService({
      settings: {
        getAll: () => settings,
        saveWorkbenchAppearance: persist,
      },
      directory,
      desktopDirectory: '/Desktop',
      defaultName: DEFAULT_NAME,
      appBundlePath: app,
      aliasUnsupportedReason: app ? null : '不支持',
      alias: desktop.adapter,
      dockTile: app ? dockTile : undefined,
      renderIcon: render,
      toDataUrl: (png) => {
        if (!png.length) throw new Error('damaged')
        return `data:${png.toString()}`
      },
      apply,
    })
  const names = (): string[] => [...desktop.files.keys()].map((path) => basename(path))

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'cclink-personalization-'))
    settings = { workbenchName: '', workbenchIconFile: '' }
    desktop = fakeDesktop()
    apply.mockClear()
    dockTile.notify.mockClear()
    dockTile.resize.mockClear()
  })
  afterEach(() => rm(directory, { recursive: true, force: true }))

  it('keeps the default appearance and creates nothing when unconfigured', async () => {
    const service = create()
    await service.load()
    await service.repairDesktopAlias()
    expect(service.getAppearance()).toEqual({
      defaultName: DEFAULT_NAME,
      resetRevision: 0,
      name: '',
      iconDataUrl: null,
    })
    expect(await service.getDesktopAlias()).toEqual({ supported: true, status: 'none' })
    expect(names()).toEqual([])
  })

  it('persists the name and icon across restarts without needing the source picture', async () => {
    const service = create()
    const { draftId } = await service.prepareIcon('/pictures/a.png')
    expect(service.getAppearance().iconDataUrl).toBeNull()
    await service.save({ name: '  我的 \n 工作台 ', icon: { kind: 'draft', draftId } })

    const restarted = create()
    await restarted.load()
    expect(restarted.getAppearance()).toEqual({
      defaultName: DEFAULT_NAME,
      resetRevision: 0,
      name: '我的 工作台',
      iconDataUrl: 'data:png:/pictures/a.png',
    })
  })

  it('projects only the saved icon into the pinned Dock and repairs it at startup', async () => {
    const service = create()
    const path = join(directory, 'dock.png')
    const { draftId } = await service.prepareIcon('/blue.png')
    expect(dockTile.notify).not.toHaveBeenCalled()
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await service.save({ name: '开物', icon: { kind: 'draft', draftId } })
    expect(await readFile(path, 'utf8')).toBe('512:png:/blue.png')
    await service.prepareIcon('/unsaved.png')
    await service.save({ name: '甲', icon: { kind: 'draft', draftId: 'expired' } })
    expect(dockTile.notify).toHaveBeenCalledTimes(1)
    await writeFile(path, 'bad')
    const restarted = create()
    await restarted.load()
    expect(await readFile(path, 'utf8')).toBe('512:png:/blue.png')
    await restarted.handleSettingsReset(reset)
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(dockTile.notify).toHaveBeenCalledTimes(3)
  })

  it('removes stale Dock data and keeps the saved appearance and alias if resizing fails', async () => {
    const service = create()
    const path = join(directory, 'dock.png')
    await writeFile(path, 'old')
    const { draftId, previewDataUrl } = await service.prepareIcon('/blue.png')
    dockTile.resize.mockReturnValueOnce(Buffer.alloc(2 * 1024 * 1024 + 1))
    const result = await service.save({
      name: '开物',
      icon: { kind: 'draft', draftId },
      aliasAction: 'create',
    })
    expect(result.success).toBe(true)
    expect(result.warning).toContain('固定在 Dock')
    expect(result.appearance?.iconDataUrl).toBe(previewDataUrl)
    expect(result.alias).toMatchObject({ status: 'synced' })
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(dockTile.notify).toHaveBeenCalledOnce()
  })

  it('does not publish to the packaged Dock from development or other platforms', async () => {
    const service = create(null)
    const { draftId } = await service.prepareIcon('/blue.png')
    await service.save({ name: '开发', icon: { kind: 'draft', draftId } })
    await expect(readFile(join(directory, 'dock.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(dockTile.notify).not.toHaveBeenCalled()
  })

  it('creates from the committed draft and updates the same file on repeated creation', async () => {
    const service = create()
    const { draftId } = await service.prepareIcon('/blue.png')
    const result = await service.save({
      name: ' 开物 ',
      icon: { kind: 'draft', draftId },
      aliasAction: 'create',
    })
    expect(result.appearance).toMatchObject({ name: '开物', iconDataUrl: 'data:png:/blue.png' })
    expect(result.alias).toMatchObject({ status: 'synced', fileName: '开物' })
    expect(desktop.files.get('/Desktop/开物')?.icon).toBe(
      join(directory, settings.workbenchIconFile),
    )
    await service.save({ name: '开物二', icon: { kind: 'keep' }, aliasAction: 'create' })
    expect(names()).toEqual(['开物二'])
    expect(desktop.adapter.create).toHaveBeenCalledTimes(1)
    expect(desktop.adapter.update).toHaveBeenCalledTimes(1)
  })

  it('does not create with stale settings if the icon draft expired', async () => {
    const service = create()
    const result = await service.save({
      name: '开物',
      icon: { kind: 'draft', draftId: 'expired' },
      aliasAction: 'create',
    })
    expect(result.success).toBe(false)
    expect(desktop.adapter.create).not.toHaveBeenCalled()
    expect(settings.workbenchName).toBe('')
  })

  it('recovers the numbered alias after placement was interrupted before the final record write', async () => {
    desktop.files.set('/Desktop/开物', { owner: null, target: 'user', icon: null })
    const place = vi.mocked(desktop.adapter.create).getMockImplementation()!
    vi.mocked(desktop.adapter.create).mockImplementationOnce(async (input) => {
      await place(input)
      throw new Error('lost placement response')
    })
    const result = await create().save({
      name: '开物',
      icon: { kind: 'keep' },
      aliasAction: 'create',
    })
    expect(result.warning).toContain('未完成同步')
    expect(result.alias).toMatchObject({ status: 'outdated', fileName: '开物 2' })
    expect(names()).toEqual(['开物', '开物 2'])
    const restarted = create()
    await restarted.load()
    await restarted.repairDesktopAlias()
    expect(await restarted.getDesktopAlias()).toMatchObject({
      status: 'synced',
      fileName: '开物 2',
    })
    const retry = await restarted.createDesktopAlias('create')
    expect(retry.alias).toMatchObject({ status: 'synced', fileName: '开物 2' })
    expect(desktop.adapter.create).toHaveBeenCalledTimes(1)
    expect(names()).toEqual(['开物', '开物 2'])
  })

  it('does not claim a colliding file or report a deletion after interrupted preparation', async () => {
    const service = create()
    vi.mocked(desktop.adapter.create).mockImplementationOnce(
      async ({ candidates, beforePlace }) => {
        await beforePlace({ id: 'pending', path: candidates[0], reference: null })
        desktop.files.set(candidates[0], { owner: null, target: 'user', icon: null })
        throw new Error('placement interrupted')
      },
    )
    const result = await service.save({
      name: '开物',
      icon: { kind: 'keep' },
      aliasAction: 'create',
    })
    expect(result.alias?.status).toBe('none')
    expect(result.warning).toContain('未创建')
    await service.repairDesktopAlias()
    expect(desktop.adapter.update).not.toHaveBeenCalled()
    const retry = await service.createDesktopAlias('create')
    expect(retry.alias?.fileName).toBe('开物 2')
    expect(desktop.files.get('/Desktop/开物')?.target).toBe('user')
  })

  it('retries a denied creation without having to save or select the picture again', async () => {
    const service = create()
    vi.mocked(desktop.adapter.create).mockRejectedValueOnce(
      Object.assign(new Error('denied'), { code: 'EACCES' }),
    )
    const { draftId } = await service.prepareIcon('/blue.png')
    const result = await service.save({
      name: '开物',
      icon: { kind: 'draft', draftId },
      aliasAction: 'create',
    })
    expect(result).toMatchObject({ success: true, alias: { status: 'none' } })
    expect(result.warning).toContain('隐私与安全性')
    expect(names()).toEqual([])
    const retry = await service.createDesktopAlias('create')
    expect(retry.alias).toMatchObject({ status: 'synced', fileName: '开物' })
    expect(desktop.files.get('/Desktop/开物')?.icon).toBe(
      join(directory, settings.workbenchIconFile),
    )
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('does not recreate a deleted alias during save-and-update or update retry', async () => {
    const service = create()
    await service.createDesktopAlias()
    desktop.files.clear()
    const result = await service.save({
      name: '开物',
      icon: { kind: 'keep' },
      aliasAction: 'update',
    })
    expect(result).toMatchObject({ success: true, alias: { status: 'missing' } })
    expect(result.warning).toContain('没有找到原替身')
    expect((await service.createDesktopAlias('update')).success).toBe(false)
    expect(names()).toEqual([])
    expect(desktop.adapter.create).toHaveBeenCalledTimes(1)
  })

  it('updates the existing alias instead of creating another one', async () => {
    const service = create()
    await service.save({ name: '甲', icon: { kind: 'keep' } })
    await service.createDesktopAlias()
    await service.createDesktopAlias()
    const { draftId } = await service.prepareIcon('/b.png')
    const result = await service.save({ name: '乙', icon: { kind: 'draft', draftId } })
    expect(names()).toEqual(['乙'])
    expect(result.alias).toEqual({
      supported: true,
      status: 'synced',
      fileName: '乙',
      appliedName: '乙',
    })
    expect(desktop.adapter.create).toHaveBeenCalledTimes(1)
  })

  it('never takes over a user file that has the same name', async () => {
    const own = { owner: null, target: 'user', icon: null }
    desktop.files.set('/Desktop/甲', own)
    desktop.files.set('/Desktop/乙', own)
    const service = create()
    await service.save({ name: '甲', icon: { kind: 'keep' } })
    await service.createDesktopAlias()
    expect(names()).toEqual(['甲', '乙', '甲 2'])
    await service.save({ name: '乙', icon: { kind: 'keep' } })
    expect(names()).toEqual(['甲', '乙', '乙 2'])
    expect(desktop.files.get('/Desktop/乙')).toBe(own)
  })

  it('restores the default name and icon on the alias too', async () => {
    const service = create()
    const { draftId } = await service.prepareIcon('/a.png')
    await service.save({ name: '甲', icon: { kind: 'draft', draftId } })
    await service.createDesktopAlias()
    await service.save({ name: '', icon: { kind: 'default' } })
    expect(desktop.files.get(`/Desktop/${DEFAULT_NAME}`)?.icon).toBeNull()
    expect(settings).toEqual({ workbenchName: '', workbenchIconFile: '' })
    expect((await readdir(directory)).filter((file) => file.endsWith('.png'))).toEqual([])
    expect(apply).toHaveBeenLastCalledWith({ name: '', iconPng: null })
  })

  it('keeps a name the user gave the alias in Finder until the Studio name changes', async () => {
    const service = create()
    await service.save({ name: '甲', icon: { kind: 'keep' } })
    await service.createDesktopAlias()
    const file = desktop.files.get('/Desktop/甲')!
    desktop.files.delete('/Desktop/甲')
    desktop.files.set('/Desktop/用户改名', file)
    const { draftId } = await service.prepareIcon('/a.png')
    await service.save({ name: '甲', icon: { kind: 'draft', draftId } })
    expect(names()).toEqual(['用户改名'])
    await service.save({ name: '乙', icon: { kind: 'keep' } })
    expect(names()).toEqual(['乙'])
  })

  it('does not bring back an alias the user deleted', async () => {
    const service = create()
    await service.createDesktopAlias()
    desktop.files.clear()
    const result = await service.save({ name: '甲', icon: { kind: 'keep' } })
    await service.repairDesktopAlias()
    expect(result).toMatchObject({ success: true, alias: { status: 'missing' } })
    expect(names()).toEqual([])
    await service.createDesktopAlias()
    expect(names()).toEqual(['甲'])
  })

  it('points the alias at the app again after the app moved', async () => {
    await create('/Downloads/Studio.app').createDesktopAlias()
    const moved = create('/Applications/Studio.app')
    expect((await moved.getDesktopAlias()).status).toBe('outdated')
    await moved.repairDesktopAlias()
    expect([...desktop.files.values()][0].target).toBe('/Applications/Studio.app')
    expect((await moved.getDesktopAlias()).status).toBe('synced')
  })

  it('still creates from the saved preview if the native appearance fails to refresh', async () => {
    const service = create()
    const { draftId, previewDataUrl } = await service.prepareIcon('/blue.png')
    apply.mockImplementationOnce(() => {
      throw new Error('Dock unavailable')
    })
    const result = await service.save({
      name: '开物',
      icon: { kind: 'draft', draftId },
      aliasAction: 'create',
    })
    expect(result.success).toBe(true)
    expect(result.warning).toContain('Dock')
    expect(result.appearance).toMatchObject({ name: '开物', iconDataUrl: previewDataUrl })
    expect(result.alias).toMatchObject({ status: 'synced', fileName: '开物' })
    expect(names()).toEqual(['开物'])
  })

  it('reports an alias failure without losing the saved settings', async () => {
    const service = create()
    await service.createDesktopAlias()
    vi.mocked(desktop.adapter.update).mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'EPERM' }),
    )
    const result = await service.save({ name: '甲', icon: { kind: 'keep' } })
    expect(result.success).toBe(true)
    expect(result.warning).toContain('隐私与安全性')
    expect(result.alias?.status).toBe('outdated')
    expect(settings.workbenchName).toBe('甲')
  })

  it('preserves the alias retry reason alongside a native refresh warning', async () => {
    const service = create()
    apply.mockImplementationOnce(() => {
      throw new Error('Dock unavailable')
    })
    vi.mocked(desktop.adapter.create).mockRejectedValueOnce(
      Object.assign(new Error('denied'), { code: 'EACCES' }),
    )
    const result = await service.save({
      name: '开物',
      icon: { kind: 'keep' },
      aliasAction: 'create',
    })
    expect(result).toMatchObject({ success: true, alias: { status: 'none' } })
    expect(result.warning).toContain('隐私与安全性')
    expect(result.warning).toContain('Dock')
    expect((await service.createDesktopAlias('create')).alias?.fileName).toBe('开物')
    expect(names()).toEqual(['开物'])
  })

  it('applies the saved name while macOS is still asking for Desktop access', async () => {
    const service = create()
    await service.createDesktopAlias()
    let answer = (): void => undefined
    vi.mocked(desktop.adapter.find).mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(null))),
    )
    const checking = service.getDesktopAlias()
    const saving = service.save({ name: '甲', icon: { kind: 'keep' } })
    await vi.waitFor(() => expect(apply).toHaveBeenCalledWith({ name: '甲', iconPng: null }))
    expect(settings.workbenchName).toBe('甲')
    answer()
    expect((await checking).status).toBe('missing')
    expect((await saving).alias).toMatchObject({ status: 'synced', fileName: '甲' })
  })

  it('does not call the alias deleted when Desktop access is denied', async () => {
    const service = create()
    await service.createDesktopAlias()
    vi.mocked(desktop.adapter.find).mockRejectedValue(
      Object.assign(new Error('denied'), { code: 'EPERM' }),
    )
    expect((await service.getDesktopAlias()).status).toBe('outdated')
    expect((await service.createDesktopAlias()).error).toContain('隐私与安全性')
    expect(desktop.adapter.create).toHaveBeenCalledTimes(1)
  })

  it('serializes the persisted reset behind a slow save and rejects queued pre-reset edits', async () => {
    const service = create()
    const { draftId } = await service.prepareIcon('/before.png')
    const entered = deferred()
    const gate = deferred()
    persist.mockImplementationOnce(async (workbenchName, workbenchIconFile) => {
      entered.resolve()
      await gate.promise
      settings = { workbenchName, workbenchIconFile }
    })
    const saving = service.save({ name: '旧', icon: { kind: 'draft', draftId } })
    await entered.promise
    const resetting = service.handleSettingsReset(reset)
    const stale = service.save({ name: '旧草稿', icon: { kind: 'keep' }, resetRevision: 0 })
    gate.resolve()
    await Promise.all([saving, resetting])
    const outdated = await stale
    await service.getDesktopAlias()
    expect(outdated.success).toBe(false)
    expect(settings).toEqual({ workbenchName: '', workbenchIconFile: '' })
    expect(service.getAppearance()).toMatchObject({ resetRevision: 1, name: '', iconDataUrl: null })
    await expect(readFile(join(directory, 'dock.png'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(
      (await service.save({ name: '新', icon: { kind: 'keep' }, resetRevision: 1 })).success,
    ).toBe(true)
  })

  it('keeps the draft and appearance if the global reset cannot be persisted', async () => {
    const service = create()
    await service.save({ name: '原名', icon: { kind: 'keep' } })
    const { draftId } = await service.prepareIcon('/draft.png')
    await expect(
      service.handleSettingsReset(async () => {
        throw new Error('disk full')
      }),
    ).rejects.toThrow('disk full')
    expect(service.getAppearance()).toMatchObject({ resetRevision: 0, name: '原名' })
    expect((await service.save({ name: '新', icon: { kind: 'draft', draftId } })).success).toBe(
      true,
    )
  })

  it.each(['create', 'save and create'])(
    'cancels %s if Desktop access is granted only after a reset',
    async (action) => {
      const service = create()
      const entered = deferred()
      const gate = deferred()
      const place = vi.mocked(desktop.adapter.create).getMockImplementation()!
      vi.mocked(desktop.adapter.create).mockImplementationOnce(async (input) => {
        entered.resolve()
        await gate.promise
        return place(input)
      })
      const pending =
        action === 'create'
          ? service.createDesktopAlias()
          : service.save({ name: '旧', icon: { kind: 'keep' }, aliasAction: 'create' })
      await entered.promise
      await service.handleSettingsReset(reset)
      gate.resolve()
      expect((await pending).success).toBe(false)
      const state = await service.getDesktopAlias()
      expect(names()).toEqual([])
      expect(state.status).toBe('none')
      await expect(readFile(join(directory, 'desktop-alias.json'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      expect((await service.createDesktopAlias()).success).toBe(true)
      expect(names()).toEqual([DEFAULT_NAME])
    },
  )

  it('does not recreate a deleted alias if the lookup finishes after a reset', async () => {
    const service = create()
    await service.createDesktopAlias()
    desktop.files.clear()
    const entered = deferred()
    const gate = deferred()
    vi.mocked(desktop.adapter.find).mockImplementationOnce(async () => {
      entered.resolve()
      await gate.promise
      return null
    })
    const pending = service.createDesktopAlias()
    await entered.promise
    await service.handleSettingsReset(reset)
    gate.resolve()
    expect((await pending).success).toBe(false)
    expect((await service.getDesktopAlias()).status).toBe('missing')
    expect(desktop.adapter.create).toHaveBeenCalledTimes(1)
    expect(names()).toEqual([])
  })

  it.each(['target', 'update'] as const)(
    'preserves a Finder rename if %s is delayed past reset',
    async (step) => {
      const service = create()
      await service.createDesktopAlias()
      const [file] = desktop.files.values()
      desktop.files.clear()
      desktop.files.set('/Desktop/用户改名', file)
      const entered = deferred()
      const gate = deferred()
      const wait = async () => {
        entered.resolve()
        await gate.promise
      }
      if (step === 'target') {
        vi.mocked(desktop.adapter.target).mockImplementationOnce(async () => {
          await wait()
          return file.target
        })
      } else {
        const update = vi.mocked(desktop.adapter.update).getMockImplementation()!
        vi.mocked(desktop.adapter.update).mockImplementationOnce(async (input) => {
          await wait()
          return update(input)
        })
      }
      const pending = service.save({ name: '旧', icon: { kind: 'keep' } })
      await entered.promise
      await service.handleSettingsReset(reset)
      gate.resolve()
      expect((await pending).success).toBe(false)
      expect((await service.getDesktopAlias()).status).toBe('synced')
      expect(names()).toEqual(['用户改名'])
      expect(desktop.adapter.update).toHaveBeenCalledTimes(step === 'target' ? 1 : 2)
    },
  )

  it('does not return an old snapshot when Finder finishes after a reset', async () => {
    const service = create()
    await service.createDesktopAlias()
    const { draftId } = await service.prepareIcon('/before.png')
    const entered = deferred()
    const gate = deferred()
    vi.mocked(desktop.adapter.find)
      .mockImplementationOnce(async (record) => record.path)
      .mockImplementationOnce(async (record) => {
        entered.resolve()
        await gate.promise
        return record.path
      })
    const pending = service.save({ name: '旧', icon: { kind: 'draft', draftId } })
    await entered.promise
    await service.handleSettingsReset(reset)
    gate.resolve()
    const result = await pending
    const currentAlias = await service.getDesktopAlias()
    expect(result.appearance).toEqual(service.getAppearance())
    expect(result.alias).toBeUndefined()
    expect(currentAlias).toMatchObject({ status: 'synced', fileName: DEFAULT_NAME })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'warns when a read-only folder retains the old Dock icon and repairs it on restart',
    async () => {
      const service = create()
      const { draftId } = await service.prepareIcon('/private.png')
      await service.save({ name: '旧', icon: { kind: 'draft', draftId } })
      const path = join(directory, 'dock.png')
      await chmod(directory, 0o555)
      try {
        const result = await service.handleSettingsReset(reset)
        await service.getDesktopAlias()
        expect(await readFile(path, 'utf8')).toBe('512:png:/private.png')
        expect(result.warning).toContain('Dock')
        expect(service.getAppearance().iconDataUrl).toBeNull()
      } finally {
        await chmod(directory, 0o700)
      }
      await create().load()
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )

  it('invalidates an unsaved icon on global reset before any alias can use it', async () => {
    const service = create()
    const { draftId } = await service.prepareIcon('/unsaved.png')
    expect(service.getAppearance().resetRevision).toBe(0)
    await service.handleSettingsReset(reset)
    expect(service.getAppearance().resetRevision).toBe(1)
    const result = await service.save({
      name: '过期预览',
      resetRevision: service.getAppearance().resetRevision,
      icon: { kind: 'draft', draftId },
      aliasAction: 'create',
    })
    expect(result.success).toBe(false)
    expect(result.error).toContain('所选图片已失效')
    expect(settings).toEqual({ workbenchName: '', workbenchIconFile: '' })
    expect(desktop.adapter.create).not.toHaveBeenCalled()
  })

  it('does not let a delayed image from before reset replace a newer selection', async () => {
    let finish = (): void => undefined
    const oldPicture = new Promise<Buffer>((resolve) => {
      finish = () => resolve(Buffer.from('old'))
    })
    const service = create(undefined, (path) =>
      path === '/old.png' ? oldPicture : renderIcon(path),
    )
    const pending = service.prepareIcon('/old.png')
    await service.handleSettingsReset(reset)
    const fresh = await service.prepareIcon('/new.png')
    finish()
    await expect(pending).rejects.toThrow('已恢复默认')
    const result = await service.save({
      name: '开物',
      resetRevision: service.getAppearance().resetRevision,
      icon: { kind: 'draft', draftId: fresh.draftId },
    })
    expect(result.appearance?.iconDataUrl).toBe(fresh.previewDataUrl)
  })

  it('finishes a settings reset while macOS is still asking for Desktop access', async () => {
    const service = create()
    await service.save({ name: '甲', icon: { kind: 'keep' } })
    await service.createDesktopAlias()
    let answer = (): void => undefined
    const path = [...desktop.files.keys()][0]
    vi.mocked(desktop.adapter.find).mockClear()
    vi.mocked(desktop.adapter.find).mockImplementationOnce(
      () => new Promise((resolve) => (answer = () => resolve(path))),
    )
    await service.handleSettingsReset(reset)
    expect(apply).toHaveBeenLastCalledWith({ name: '', iconPng: null })
    expect(names()).toEqual(['甲'])
    await vi.waitFor(() => expect(desktop.adapter.find).toHaveBeenCalled())
    answer()
    expect((await service.getDesktopAlias()).status).toBe('synced')
    expect(names()).not.toContain('甲')
  })

  it('starts with the default icon when the stored one is damaged', async () => {
    settings = { workbenchName: '甲', workbenchIconFile: 'icon-0123456789abcdef.png' }
    await writeFile(join(directory, settings.workbenchIconFile), '')
    const service = create()
    await service.load()
    expect(service.getAppearance()).toEqual({
      defaultName: DEFAULT_NAME,
      resetRevision: 0,
      name: '甲',
      iconDataUrl: null,
    })
  })

  it('rejects an expired picture and falls back when the stored icon is gone', async () => {
    const service = create()
    expect(
      await service.save({ name: '甲', icon: { kind: 'draft', draftId: 'old' } }),
    ).toMatchObject({ success: false })
    settings = { workbenchName: '甲', workbenchIconFile: 'icon-0123456789abcdef.png' }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await service.load()
    warn.mockRestore()
    expect(service.getAppearance()).toEqual({
      defaultName: DEFAULT_NAME,
      resetRevision: 0,
      name: '甲',
      iconDataUrl: null,
    })
  })

  it('does not overwrite an unreadable record or create a duplicate while saving', async () => {
    const service = create()
    const path = join(directory, 'desktop-alias.json')
    await service.createDesktopAlias()
    const original = await readFile(path, 'utf8')
    await writeFile(path, '{broken')
    const state = await service.getDesktopAlias()
    expect(state.supported).toBe(false)
    expect(state.reason).toContain('替身记录')
    const result = await service.save({
      name: '开物',
      icon: { kind: 'keep' },
      aliasAction: 'create',
    })
    expect(result.success).toBe(true)
    expect(result.warning).toContain('替身记录')
    expect(settings.workbenchName).toBe('开物')
    expect((await service.createDesktopAlias()).success).toBe(false)
    expect(await readFile(path, 'utf8')).toBe('{broken')
    expect(names()).toEqual([DEFAULT_NAME])
    await writeFile(path, original)
    await service.repairDesktopAlias()
    expect(names()).toEqual(['开物'])
    expect(desktop.adapter.create).toHaveBeenCalledTimes(1)
  })

  it('explains why aliases are unavailable in development', async () => {
    expect(await create(null).createDesktopAlias()).toEqual({ success: false, error: '不支持' })
  })
})
