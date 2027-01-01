import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const paths = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({
  app: {
    // The background recovery log lives under Documents, separate from the home space root.
    getPath: (name: string) => (name === 'documents' ? join(paths.root, 'Documents') : paths.root),
  },
}))
import { WorkspaceStateService } from './workspace-state-service'
import { CompanyWorkspaceService } from '../company-workspace/company-workspace-service'
let service: WorkspaceStateService
let company: CompanyWorkspaceService
beforeEach(async () => {
  paths.root = await realpath(await mkdtemp(join(tmpdir(), 'fixed-spaces-')))
  service = new WorkspaceStateService()
  await service.loadState()
  company = new CompanyWorkspaceService({
    finance: () => null,
    conversations: async () => [],
    publications: () => null,
  })
})
afterEach(async () => {
  await service.flush()
  await company.dispose()
  // The recovery log copy may still be written in the background.
  await rm(paths.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})
async function original(name = '旧公司'): Promise<string> {
  const path = join(paths.root, name)
  await mkdir(path)
  await service.getSnapshot(path)
  await company.configure(
    { workspacePath: path, workspaceId: (await service.getLocalProjectId(path))! },
    { workspaceRef: { kind: 'local', path }, name, enabled: true, month: '2026-11' },
  )
  await writeFile(join(path, 'personal-note.md'), '原个人内容也留在原目录')
  return path
}
const configure = async (
  target: { workspacePath: string; workspaceId: string },
  name: string,
): Promise<void> => {
  await company.configure(target, {
    workspaceRef: { kind: 'local', path: target.workspacePath },
    name,
    enabled: true,
    month: '2026-11',
  })
}

async function connect(
  input: { workspacePath?: string; initializeName?: string },
  init: typeof configure,
  authorize?: (path: string) => void,
) {
  const previous = service.getFixedSpaces().company?.workspacePath ?? null
  const target = await service.prepareCompanySpace(
    { ...input, expectedCompany: previous },
    init,
    authorize,
  )
  await service.setActiveLocalWorkspace(
    target.workspacePath,
    false,
    {
      requestId: crypto.randomUUID(),
      expected: service.getActivation(),
      companySwitch: { previous, projectId: target.projectId },
    },
    () => true,
  )
  return service.getFixedSpaces()
}
describe('fixed spaces preserve original data', () => {
  it('lazily binds one independent Hub, persists its identity and never repairs a missing root', async () => {
    const fixed = await service.ensurePersonalSpace()
    expect(fixed.hub).toBeUndefined()
    const [path, second] = await Promise.all([
      service.resolveFixedSpace('hub'),
      service.resolveFixedSpace('hub'),
    ])
    expect(path).toBe(join(paths.root, 'CCLink Studio', '项目管理'))
    expect(second).toBe(path)
    const bound = service.getFixedSpaces()
    expect(bound.personal).toEqual(fixed.personal)
    expect(bound.company).toBeNull()
    expect(bound.hub?.projectId).not.toEqual(fixed.personal!.projectId)
    expect(bound.hubDirectory).toBeUndefined()
    await expect(connect({ workspacePath: path }, configure)).rejects.toThrow('独立目录')
    await expect(service.hubOverview(path)).rejects.toThrow('独立目录')
    await service.flush()
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    expect(await restarted.resolveFixedSpace('hub')).toBe(path)
    expect(restarted.getFixedSpaces().hub).toEqual(bound.hub)
    await rename(path, path + '-moved')
    await expect(restarted.resolveFixedSpace('hub')).rejects.toThrow()
    await expect(readdir(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await symlink(path + '-moved', path, 'dir')
    await expect(restarted.resolveFixedSpace('hub')).rejects.toThrow('目录指向')
    expect((await restarted.resolveLocalWorkspace(path)).valid).toBe(false)
    await restarted.flush()
  })

  it('binds the hosts workspace once, apart from the other fixed spaces, and never repairs it', async () => {
    const fixed = await service.ensurePersonalSpace()
    expect(fixed.hosts).toBeUndefined()
    const [hub, path, second] = await Promise.all([
      service.resolveFixedSpace('hub'),
      service.resolveFixedSpace('hosts'),
      service.resolveFixedSpace('hosts'),
    ])
    expect(path).toBe(join(paths.root, 'CCLink Studio', '主机'))
    expect(second).toBe(path)
    const bound = service.getFixedSpaces()
    expect(bound.hub?.workspacePath).toBe(hub)
    expect(bound.hosts?.projectId).not.toBe(bound.hub?.projectId)
    await expect(connect({ workspacePath: path }, configure)).rejects.toThrow('独立目录')
    await service.flush()
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    expect(restarted.getFixedSpaces()).toEqual(bound)
    await rename(path, path + '-moved')
    await expect(restarted.resolveFixedSpace('hosts')).rejects.toThrow()
    await expect(readdir(path)).rejects.toMatchObject({ code: 'ENOENT' })
    await restarted.flush()
  })

  it('never adopts an existing folder or writes identity into a Hub source', async () => {
    const path = join(paths.root, 'CCLink Studio', '项目管理')
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'notes.md'), '保留')
    await expect(service.resolveFixedSpace('hub')).rejects.toThrow('已被占用')
    expect(await readdir(path)).toEqual(['notes.md'])
    expect(service.getFixedSpaces().hub).toBeUndefined()
  })

  it('restores a project app only for its original identity and keeps legacy choices', async () => {
    const path = join(paths.root, '项目')
    await mkdir(path)
    await service.getSnapshot(path)
    const id = await service.getLocalProjectId(path)
    const custom = async (choice: object) => {
      await service.customChoices.set(path, JSON.stringify(choice))
      return (await service.getWorkspaceSettings(path)).customSpace
    }
    expect(await custom({ project: true, id: 'replaced', enabled: true })).toBeFalsy()
    expect(await custom({ project: true, id, enabled: false })).toBeFalsy()
    expect(await custom({ project: true, id, enabled: true })).toBe(true)
    expect(await custom({ id, enabled: false })).toBe(true)
    const personal = (await service.ensurePersonalSpace()).personal!
    await service.customChoices.set(
      personal.workspacePath,
      JSON.stringify({ project: true, id: personal.projectId, enabled: true }),
    )
    expect((await service.getWorkspaceSettings(personal.workspacePath)).customSpace).toBeFalsy()
  })
  it('creates nothing before first-use confirmation, then binds only the fixed folder', async () => {
    const unbound = await service.ensurePersonalSpace('', { createDefault: false })
    expect(unbound.personal).toBeNull()
    const described = await service.describeDefaultPersonalSpace()
    expect(described).toEqual({
      path: join(paths.root, 'CCLink Studio', '我的空间'),
      exists: false,
    })
    await expect(readdir(described.path)).rejects.toMatchObject({ code: 'ENOENT' })
    const fixed = await service.initializePersonalSpace()
    expect(fixed.personal).toMatchObject({
      workspacePath: described.path,
      diaryRootConfirmed: true,
    })
    expect((await service.getWorkspaceSettings(described.path)).settings).toMatchObject({
      name: '我的空间',
      type: 'diary',
      diary: { directory: '个人计划' },
    })
    await expect(service.initializePersonalSpace()).rejects.toThrow('已设置')
  })

  it('takes over an existing fixed folder left by an earlier install, refusing other project types', async () => {
    const fixedDir = join(paths.root, 'CCLink Studio', '我的空间')
    await mkdir(join(fixedDir, '个人计划', '2026', '11'), { recursive: true })
    await writeFile(join(fixedDir, '个人计划', '2026', '11', '1119_周四.md'), '旧')
    const fixed = await service.initializePersonalSpace()
    expect(fixed.personal?.workspacePath).toBe(fixedDir)
    expect(await readFile(join(fixedDir, '个人计划', '2026', '11', '1119_周四.md'), 'utf8')).toBe(
      '旧',
    )
  })

  it('creates and reads a diary after the project settings saved a plan folder', async () => {
    const project = join(paths.root, '日记项目')
    await mkdir(join(project, '个人计划'), { recursive: true })
    await service.getSnapshot(project)
    await service.saveWorkspaceSettings({
      workspacePath: project,
      revision: null,
      settings: {
        version: 1,
        name: '日记项目',
        type: 'diary',
        diary: {
          directory: '个人计划',
          planDirectory: '计划',
          timezone: 'Asia/Shanghai',
          taskIds: [],
        },
      },
    })
    const prepared = await service.diaryDocument({ action: 'prepare', workspacePath: project })
    expect(prepared.created).toBe(true)
    const path = prepared.path.slice(project.length + 1)
    await expect(
      service.diaryDocument({ action: 'read', workspacePath: project, path }),
    ).resolves.toMatchObject({ path: prepared.path })
  })

  it('drops an old binding to another project folder without touching that folder', async () => {
    const project = join(paths.root, '旧项目')
    await mkdir(project)
    await service.getSnapshot(project)
    await service.saveWorkspaceSettings({
      workspacePath: project,
      revision: null,
      settings: { version: 1, name: '旧项目', type: 'general' },
    })
    const projectId = (await service.getLocalProjectId(project))!
    // An older version bound My Space straight to this project's folder.
    await (
      service as unknown as { commitFixedSpaces: (v: unknown) => Promise<unknown> }
    ).commitFixedSpaces({
      ...service.getFixedSpaces(),
      personal: { workspacePath: project, projectId, diaryRootConfirmed: true },
    })
    const settingsBefore = await readFile(
      join(project, '.cclink-studio/workspace-settings.json'),
      'utf8',
    )
    const fixed = await service.ensurePersonalSpace('', { createDefault: false })
    expect(fixed.personal).toBeNull()
    expect(fixed.importSuggestion).toBe(project)
    expect(await readFile(join(project, '.cclink-studio/workspace-settings.json'), 'utf8')).toBe(
      settingsBefore,
    )
    const bound = await service.initializePersonalSpace()
    expect(bound.personal?.workspacePath).toBe(join(paths.root, 'CCLink Studio', '我的空间'))
    expect(bound.importSuggestion).toBeUndefined()
    expect((await service.getWorkspaceSettings(project)).settings.type).toBe('general')
  })

  it('rechecks the reviewed import even when file counts have not changed', async () => {
    const history = join(paths.root, '备份')
    await mkdir(join(history, '2026/11'), { recursive: true })
    const first = join(history, '2026/11/1120_周五.md')
    const next = join(history, '2026/11/1121_周六.md')
    await writeFile(first, '周五')
    const initial = await service.inspectDiaryImport(history)
    await service.initializePersonalSpace()
    await rename(first, next)
    await expect(service.importDiaryHistory(initial)).rejects.toThrow('重新核对')
    const target = join(paths.root, 'CCLink Studio/我的空间/个人计划/2026/11/1121_周六.md')
    await expect(readFile(target)).rejects.toThrow()
    const changed = await service.inspectDiaryImport(history)
    await writeFile(next, '周六增加了新内容')
    await expect(service.importDiaryHistory(changed)).rejects.toThrow('重新核对')
    const reviewed = await service.inspectDiaryImport(history)
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, '本机已经有新文件')
    await expect(service.importDiaryHistory(reviewed)).rejects.toThrow('重新核对')
    expect(await readFile(target, 'utf8')).toBe('本机已经有新文件')
  })

  it('imports history by copying only, never overwriting or touching the source', async () => {
    await service.initializePersonalSpace()
    const history = join(paths.root, '旧电脑', '000-个人计划')
    await mkdir(join(history, '2026', '11'), { recursive: true })
    await writeFile(join(history, '2026', '11', '1120_周五.md'), '旧周五')
    await writeFile(join(history, '2026', '11', '1121_周六.md'), '旧周六')
    await mkdir(join(history, '2026', '周计划'), { recursive: true })
    await writeFile(join(history, '2026', '周计划', '第47周.md'), '计划')
    await writeFile(join(history, '.DS_Store'), 'x')
    const target = join(paths.root, 'CCLink Studio', '我的空间', '个人计划')
    await mkdir(join(target, '2026', '11'), { recursive: true })
    await writeFile(join(target, '2026', '11', '1121_周六.md'), '我的空间里已有')
    const preview = await service.inspectDiaryImport(join(paths.root, '旧电脑'))
    expect(preview).toMatchObject({
      sourcePath: history,
      diaryCount: 2,
      fileCount: 3,
      skipCount: 1,
      skipped: ['2026/11/1121_周六.md'],
    })
    expect(await service.importDiaryHistory(preview)).toEqual({ copied: 2, skipped: 1 })
    expect(await readFile(join(target, '2026', '11', '1120_周五.md'), 'utf8')).toBe('旧周五')
    expect(await readFile(join(target, '2026', '11', '1121_周六.md'), 'utf8')).toBe(
      '我的空间里已有',
    )
    expect(await readFile(join(history, '2026', '11', '1121_周六.md'), 'utf8')).toBe('旧周六')
    await expect(readFile(join(target, '.DS_Store'))).rejects.toThrow()
    await expect(
      service.inspectDiaryImport(join(paths.root, 'CCLink Studio', '我的空间')),
    ).rejects.toThrow('我的空间以外')
    const empty = join(paths.root, '空目录')
    await mkdir(empty)
    await expect(service.inspectDiaryImport(empty)).rejects.toThrow('没有找到日记')
  })

  it('opens bound spaces without waiting behind queued workspace saves', async () => {
    const fixed = await service.ensurePersonalSpace()
    const hub = await service.resolveFixedSpace('hub')
    await service.flush()
    let release!: () => void
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const queue = service as unknown as {
      commitCentralChange(change: () => Promise<void>): Promise<void>
    }
    const save = queue.commitCentralChange(() => blocked)
    let settled = false
    const opened = Promise.all([
      service.ensurePersonalSpace('', { createDefault: false }),
      service.resolveFixedSpace('hub'),
    ]).finally(() => (settled = true))
    try {
      await vi.waitFor(() => expect(settled).toBe(true))
    } finally {
      release()
      await save
    }
    const [personal, path] = await opened
    expect(personal.personal).toEqual(fixed.personal)
    expect(path).toBe(hub)
  })

  it('initializes once, keeps company lazy and survives restart', async () => {
    const [a, b] = await Promise.all([service.ensurePersonalSpace(), service.ensurePersonalSpace()])
    expect(a).toEqual(b)
    expect(a.company).toBeNull()
    await expect(
      readFile(join(paths.root, 'CCLink Studio/我的公司/.cclink-studio/project.json')),
    ).rejects.toThrow()
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    expect(await restarted.ensurePersonalSpace()).toEqual(a)
  })
  it('probes and binds mixed old company without changing any business or identity bytes', async () => {
    const path = await original()
    const files = [
      '.cclink-studio/project.json',
      '.cclink-studio/company-workspace/company.sqlite',
      'personal-note.md',
    ]
    const before = await Promise.all(files.map((file) => readFile(join(path, file))))
    const personal = await service.ensurePersonalSpace(path)
    expect(personal.personal?.workspacePath).not.toBe(path)
    const candidates = [await service.inspectCompanySpace(path)]
    expect(candidates).toEqual([
      expect.objectContaining({ workspacePath: path, name: '旧公司', state: 'company' }),
    ])
    const noWrite = vi.fn(configure)
    const connected = await connect({ workspacePath: path }, noWrite)
    expect(noWrite).not.toHaveBeenCalled()
    expect(connected.company?.workspacePath).toBe(path)
    expect(await Promise.all(files.map((file) => readFile(join(path, file))))).toEqual(before)
  })
  it('does not guess among companies or treat broken company data as empty', async () => {
    const a = await original('公司甲'),
      b = await original('公司乙')
    await writeFile(join(b, '.cclink-studio/company-workspace/company.sqlite'), 'broken')
    await service.ensurePersonalSpace(b)
    expect(service.getFixedSpaces().company).toBeNull()
    expect(await Promise.all([a, b].map((path) => service.inspectCompanySpace(path)))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ workspacePath: a, state: 'company' }),
        expect.objectContaining({ workspacePath: b, state: 'unavailable' }),
      ]),
    )
    await expect(
      connect({ workspacePath: b, initializeName: 'replacement' }, configure),
    ).rejects.toThrow()
    expect(await readFile(join(b, '.cclink-studio/company-workspace/company.sqlite'), 'utf8')).toBe(
      'broken',
    )
  })
  it('never turns the My Space folder into the company', async () => {
    const personal = await service.ensurePersonalSpace()
    const path = personal.personal!.workspacePath
    await expect(
      connect({ workspacePath: path, initializeName: '新公司' }, configure),
    ).rejects.toThrow('我的空间的目录')
    expect(service.getFixedSpaces()).toEqual(personal)
  })
  it('rejects copied identities, aliases and nested roots without rewriting identity', async () => {
    const fixed = await service.ensurePersonalSpace()
    const path = await original()
    const copy = join(paths.root, 'copy')
    await cp(path, copy, { recursive: true })
    const manifest = await readFile(join(copy, '.cclink-studio/project.json'), 'utf8')
    await expect(connect({ workspacePath: copy }, configure)).rejects.toThrow('身份冲突')
    expect(await readFile(join(copy, '.cclink-studio/project.json'), 'utf8')).toBe(manifest)
    const alias = join(paths.root, 'alias')
    await symlink(fixed.personal!.workspacePath, alias)
    await expect(
      connect({ workspacePath: alias, initializeName: 'alias' }, configure),
    ).rejects.toThrow('我的空间的目录')
    const nested = join(fixed.personal!.workspacePath, 'nested')
    await mkdir(nested)
    await service.getSnapshot(nested)
    await expect(
      connect({ workspacePath: nested, initializeName: 'nested' }, configure),
    ).rejects.toThrow('独立目录')
  })
  it('keeps a missing binding and resolves a relocated original without creating replacement', async () => {
    await service.ensurePersonalSpace()
    const path = await original()
    const fixed = await connect({ workspacePath: path }, configure)
    await rename(path, path + '-moved')
    await expect(service.resolveFixedSpace('company')).rejects.toThrow()
    await expect(connect({ initializeName: 'empty' }, configure)).rejects.toThrow('原目录')
    expect(service.getFixedSpaces()).toEqual(fixed)
    const recovered = await connect({ workspacePath: path + '-moved' }, configure)
    expect(recovered.company?.projectId).toBe(fixed.company?.projectId)
    await expect(readFile(join(path, '.cclink-studio/project.json'))).rejects.toThrow()
  })
  it('never reinitializes a bound company whose database is missing', async () => {
    await service.ensurePersonalSpace()
    const path = await original()
    const fixed = await connect({ workspacePath: path }, configure)
    const database = join(path, '.cclink-studio/company-workspace/company.sqlite')
    const before = await readFile(database)
    await rename(database, database + '.saved')
    expect(await service.inspectCompanySpace(path)).toMatchObject({ state: 'unavailable' })
    const noWrite = vi.fn(configure)
    await expect(
      connect({ workspacePath: path, initializeName: '空公司' }, noWrite),
    ).rejects.toThrow('原公司数据库不可用')
    expect(noWrite).not.toHaveBeenCalled()
    expect(service.getFixedSpaces()).toEqual(fixed)
    await expect(readFile(database)).rejects.toThrow()
    expect(await readFile(database + '.saved')).toEqual(before)
    await rename(database + '.saved', database)
    await expect(service.resolveFixedSpace('company')).resolves.toBe(path)
  })
  it('rolls back bindings after a failed atomic write, and reuses initialized personal data', async () => {
    const fixed = await service.ensurePersonalSpace()
    const path = await original()
    const renameTarget = join(paths.root, 'workspace-state.json')
    await rename(renameTarget, renameTarget + '.saved')
    await mkdir(renameTarget)
    await expect(connect({ workspacePath: path }, configure)).rejects.toThrow()
    expect(service.getFixedSpaces()).toEqual(fixed)
    await rm(renameTarget, { recursive: true })
    await rename(renameTarget + '.saved', renameTarget)
    expect((await connect({ workspacePath: path }, configure)).personal).toEqual(fixed.personal)
  })

  it('keeps the lazy memory identity independent and private conversation data in userData across restarts', async () => {
    await service.ensurePersonalSpace('', { createDefault: false })
    await expect(readdir(join(paths.root, 'CCLink Studio'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    const [path, again] = await Promise.all([
      service.resolveFixedSpace('memory'),
      service.resolveFixedSpace('memory'),
    ])
    expect(path).toBe(join(paths.root, 'CCLink Studio', '记忆'))
    expect(again).toBe(path)
    await service.resolveFixedSpace('settings')
    const fixed = service.getFixedSpaces()
    expect(fixed.personal).toBeNull()
    expect(fixed.memory!.projectId).not.toBe(fixed.settings!.projectId)
    await expect(connect({ workspacePath: path }, configure)).rejects.toThrow('独立目录')
    const section = {
      conversations: {
        chat: {
          id: 'chat',
          createdAt: 1,
          input: '私人草稿',
          messages: [{ id: 'm', rawText: '私人正文' }],
        },
      },
      conversationOrder: ['chat'],
      activeConversationId: 'chat',
    }
    await service.setSection(path, 'agentConversations', section)
    await service.setSection(path, 'layout', { activePanel: 'files' })
    await service.flush()
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    expect(await restarted.resolveFixedSpace('memory')).toBe(path)
    expect((await restarted.getSnapshot(path)).sections).toMatchObject({
      agentConversations: section,
      layout: { activePanel: 'files' },
    })
    for (const name of await readdir(path, { recursive: true })) {
      const bytes = await readFile(join(path, name), 'utf8').catch(() => '')
      expect(bytes).not.toMatch(/私人正文|私人草稿/)
      expect(name).not.toContain('personal-memory.json')
    }
    await rename(path, path + '-moved')
    await expect(restarted.resolveFixedSpace('memory')).rejects.toThrow()
    await symlink(path + '-moved', path, 'dir')
    await expect(restarted.resolveFixedSpace('memory')).rejects.toThrow()
    await restarted.flush()
  })

  it.each(['old', 'occupied', 'link'])(
    'checks a retained memory identity after profile reset (%s)',
    async (mode) => {
      const path = join(paths.root, 'CCLink Studio', '记忆')
      const original = join(paths.root, 'original')
      await mkdir(original)
      const other = new WorkspaceStateService()
      await other.loadState()
      await other.getSnapshot(original)
      await other.flush()
      await mkdir(join(paths.root, 'CCLink Studio'), { recursive: true })
      if (mode === 'link') await symlink(original, path, 'dir')
      else await cp(original, path, { recursive: true })
      const file = join(path, '.cclink-studio', 'project.json')
      const bytes = await readFile(file)
      if (mode === 'occupied') await writeFile(join(path, 'keep.md'), 'keep')
      if (mode === 'old') await expect(service.resolveFixedSpace('memory')).resolves.toBe(path)
      else await expect(service.resolveFixedSpace('memory')).rejects.toThrow(/占用|符号链接/)
      expect(await readFile(file)).toEqual(bytes)
    },
  )
  it('does not adopt a preexisting memory folder', async () => {
    const path = join(paths.root, 'CCLink Studio', '记忆')
    await mkdir(path, { recursive: true })
    await expect(service.resolveFixedSpace('memory')).rejects.toThrow('占用')
    expect(await readdir(path)).toEqual([])
  })

  it('binds the settings fixed workspace on demand after identity verification and notifies the sync listener', async () => {
    const fixed = await service.ensurePersonalSpace()
    expect(fixed.settings).toBeUndefined()
    const readyPaths: string[] = []
    service.setSettingsWorkspaceReadyListener(async (resolvedPath) => {
      // At the moment the listener fires, fixedSpaces.settings must already be persisted and valid.
      expect(service.getFixedSpaces().settings?.workspacePath).toBe(resolvedPath)
      readyPaths.push(resolvedPath)
    })

    const [first, second] = await Promise.all([
      service.resolveFixedSpace('settings'),
      service.resolveFixedSpace('settings'),
    ])
    const expectedPath = join(paths.root, 'CCLink Studio', '设置')
    expect(first).toBe(expectedPath)
    expect(second).toBe(expectedPath)
    expect(readyPaths).toEqual([expectedPath, expectedPath])

    const bound = service.getFixedSpaces()
    expect(bound.settings?.projectId).not.toBe(fixed.personal!.projectId)
    await expect(connect({ workspacePath: expectedPath }, configure)).rejects.toThrow('独立目录')

    await service.flush()
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    expect(await restarted.resolveFixedSpace('settings')).toBe(expectedPath)
    await rename(expectedPath, expectedPath + '-moved')
    await expect(restarted.resolveFixedSpace('settings')).rejects.toThrow()
    await restarted.flush()
  })
})

it('inspects an unregistered Git folder read-only and initializes only on explicit binding', async () => {
  const path = join(paths.root, 'new-repo')
  await mkdir(path)
  const { execFileSync } = await import('node:child_process')
  execFileSync('git', ['init', '-q'], { cwd: path })
  expect(await service.inspectCompanySpace(path)).toMatchObject({ state: 'empty', projectId: null })
  expect(await readdir(path)).toEqual(['.git'])
  const bound = await connect(
    {
      workspacePath: path,
      initializeName: '公司',
    },
    (target, name) => company.enableForBinding(target, name),
  )
  expect(bound.company?.workspacePath).toBe(path)
  const { inspectCompanyGit } = await import('../company-workspace/company-git')
  expect((await inspectCompanyGit(path))?.ignored).toEqual({
    workspace: true,
    accounts: true,
    operations: true,
  })
  const chosen = { workspace: true, accounts: false, operations: false }
  await service.updateCompanyGit(path, chosen, () => {})
  await connect({ workspacePath: path }, configure)
  expect((await inspectCompanyGit(path))?.ignored).toEqual(chosen)
  expect(await service.resolveFixedSpace('company')).toBe(path)
})

it('R1 checks the canonical grant before initializing a fresh company', async () => {
  const real = join(paths.root, 'outside')
  const alias = join(paths.root, 'allowed')
  await mkdir(real)
  await symlink(real, alias)
  const authorize = (root: string) => {
    if (root !== alias) throw Error('未授权根目录')
  }
  await expect(
    connect(
      { workspacePath: alias, initializeName: '公司' },
      (target, name) => company.enableForBinding(target, name),
      authorize,
    ),
  ).rejects.toThrow('未授权根目录')
  expect(await readdir(real)).toEqual([])
  expect(service.getFixedSpaces().company).toBeNull()
})

it('R1 reads project sync without changing the shared scope', async () => {
  const path = await original()
  const { execFileSync } = await import('node:child_process')
  execFileSync('git', ['init', '-q'], { cwd: path })
  const { markProjectSyncRepository } = await import('../git/project-sync-scope')
  await markProjectSyncRepository(path)
  expect((await service.inspectCompanyGit(path))?.projectSyncEnabled).toBe(false)
  await service.setSection(path, 'project-sync', { remoteUrl: 'https://example.org/private.git' })
  expect((await service.inspectCompanyGit(path))?.projectSyncEnabled).toBe(true)
  await connect({ workspacePath: path }, configure)
  await expect(readFile(join(path, '.gitignore'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await service.inspectCompanyGit(path))?.projectSyncEnabled).toBe(true)
  const manual = '# BEGIN CCLink Studio company data\n'
  await writeFile(join(path, '.gitignore'), manual)
  await connect({ workspacePath: path }, configure)
  expect(await readFile(join(path, '.gitignore'), 'utf8')).toBe(manual)
})

it('fails closed before creating data when Git isolation cannot be written', async () => {
  const path = join(paths.root, 'retry')
  await mkdir(path)
  const { execFileSync } = await import('node:child_process')
  execFileSync('git', ['init', '-q'], { cwd: path })
  await writeFile(join(path, '.gitignore'), '# BEGIN CCLink Studio company data\n')
  const init = vi.fn(configure)
  await expect(connect({ workspacePath: path, initializeName: '公司' }, init)).rejects.toThrow(
    '隔离未生效',
  )
  expect(init).not.toHaveBeenCalled()
  expect(service.getFixedSpaces().company).toBeNull()
})
it('checks the old folder and activates only after the central commit', async () => {
  const path = await original()
  const next = await original('新位置')
  await connect({ workspacePath: path }, configure)
  const expected = service.getActivation()
  await service.setSection(null, 'projectStrip', {
    openProjectPaths: [path],
    pinnedWorkspaceKeys: [path],
  })
  const ref = await service.prepareCompanySpace(
    { workspacePath: next, expectedCompany: path },
    configure,
  )
  const request = {
    requestId: crypto.randomUUID(),
    expected,
    companySwitch: { previous: path, projectId: ref.projectId },
  }
  await expect(service.setActiveLocalWorkspace(next, false, request, () => false)).rejects.toThrow()
  expect(service.getActivation()).toEqual(expected)
  expect(service.getFixedSpaces().company?.workspacePath).toBe(path)
  expect(service.isPersistedProjectStripPath(path)).toBe(true)
  await service.setActiveLocalWorkspace(next, false, request, () => true)
  expect(service.isPersistedProjectStripPath(path)).toBe(false)
  expect((await service.getSnapshot(null)).sections.projectStrip).toMatchObject({
    pinnedWorkspaceKeys: [],
  })
})
it('distinguishes missing folders, occupied folders, manuscripts, identity and database damage', async () => {
  const path = join(paths.root, 'target')
  expect((await service.inspectCompanySpace(path)).error).toContain('找不到')
  const personal = await service.ensurePersonalSpace()
  expect((await service.inspectCompanySpace(personal.personal!.workspacePath)).error).toContain(
    '占用',
  )
  await mkdir(join(path, '运营/原稿'), { recursive: true })
  const denied = await service.inspectCompanySpace(path, () => {
    throw Object.assign(Error('denied'), { code: 'EACCES' })
  })
  expect(denied).toMatchObject({ state: 'unavailable', error: expect.stringContaining('权限') })
  expect(await service.inspectCompanySpace(path)).toMatchObject({
    hasFiles: true,
    relatedData: 'manuscripts',
  })
  await mkdir(join(path, '.cclink-studio'))
  expect((await service.inspectCompanySpace(path)).error).toContain('身份')
  const broken = await original()
  await writeFile(join(broken, '.cclink-studio/company-workspace/company.sqlite'), 'broken')
  expect((await service.inspectCompanySpace(broken)).error).toContain('数据库')
})

it('公司选择工程只读取身份，拒绝固定空间重叠、目录别名和工作空间范围外的路径', async () => {
  const path = await original()
  await connect({ workspacePath: path }, configure)
  const project = join(paths.root, 'external')
  await mkdir(project)
  expect(await service.companyHostingIdentity(project, path)).toMatch(/^directory:/)
  expect(await readdir(project)).toEqual([])
  expect(await service.companyHostingIdentity(path, path)).toBe(
    await service.getLocalProjectId(path),
  )
  const alias = project + '-alias'
  await symlink(project, alias)
  for (const target of [alias, paths.root, join(path, '.cclink-studio'), tmpdir()]) {
    await expect(service.companyHostingIdentity(target, path)).rejects.toThrow()
  }
  await expect(service.companyHostingIdentity(project, '/wrong')).rejects.toThrow()
})

it('never offers initialization on reselecting a failed company import', async () => {
  const path = await original()
  await service.setSection(path, 'project-sync', {
    remoteUrl: 'https://github.com/me/library.git',
    companyImportError: 'COMPANY_DATA_ERROR',
  })
  expect(await service.inspectCompanySpace(path)).toMatchObject({
    state: 'unavailable',
    error: expect.stringContaining('导入失败'),
  })
})
