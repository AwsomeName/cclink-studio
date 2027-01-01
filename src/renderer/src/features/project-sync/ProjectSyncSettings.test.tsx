// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_GIT_SYNC_PREFS, PROJECT_SYNC_SECTION, type GitSyncEvent } from '@shared/git'
import { SyncRecords } from './GitSyncSections'
import { ProjectSyncSettings } from './ProjectSyncSettings'
import {
  loadProjectSync,
  runProjectSync,
  useProjectSyncDraft,
  useProjectSyncFocus,
} from './project-sync-view-state'

const path = '/example'
let generation = 5
let currentPath = path
const openTab = vi.fn()
vi.mock('../../stores/workspace-store', () => ({
  captureActiveWorkspaceTarget: () => ({ ref: { kind: 'local', path: currentPath }, generation }),
  isWorkspaceTargetCurrent: (target: { ref: { path: string }; generation: number }) =>
    target.ref.path === currentPath && target.generation === generation,
  useWorkspaceStore: (select: (s: unknown) => unknown) => select({ generation }),
}))
const gitStore = {
  workspacePath: path,
  remoteRef: null as unknown,
  snapshot: {
    workspacePath: path,
    availability: 'available',
    branch: 'main',
    changes: [],
    githubRepository: null as string | null | undefined,
  },
}
const { openBrowser, copyDiagnostic, copyText } = vi.hoisted(() => ({
  openBrowser: vi.fn(async () => ({})),
  copyDiagnostic: vi.fn(),
  copyText: vi.fn(),
}))
vi.mock('../../stores/git-store', () => ({
  useGitStore: (select: (s: unknown) => unknown) => select(gitStore),
}))
vi.mock('../web-resources/open-default-browser-tab', () => ({ openDefaultBrowserTab: openBrowser }))
vi.mock('../../components/common/Toast', () => ({
  useToastStore: { getState: () => ({ show: vi.fn() }) },
}))
vi.mock('../../utils/clipboard', () => ({ copyTextToClipboard: copyText }))
vi.mock('../workspace-open/workspace-home-navigation', () => ({}))
vi.mock('../workspace-open/open-diary-sync', () => ({}))
vi.mock('../workspace-open/project-tools', () => ({ currentLocalRoot: () => currentPath }))
vi.mock('../diagnostics/git-sync-diagnostic-report', () => ({
  copyGitSyncDiagnostic: copyDiagnostic,
}))
vi.mock('../workspace-open/diary-sync-state', () => ({}))
vi.mock('../../stores/tab-store', () => ({
  currentTabWorkspace: () => 'target',
  useTabStore: { getState: () => ({ tabs: [], openTab }) },
}))
vi.mock('../../stores/fs-store', () => ({}))
vi.mock('../../stores/app-page-store', () => ({ useAppPageStore: () => 'settings' }))
vi.mock('./SyncRepository', async (load) => ({
  ...(await load<typeof import('./SyncRepository')>()),
  SyncRepositoryReview: () => <div>核对地址</div>,
}))

let node: HTMLDivElement
let root: ReturnType<typeof createRoot>
const events = vi.fn(async (): Promise<GitSyncEvent[]> => [])
const save = vi.fn(async (_path: string, prefs: typeof DEFAULT_GIT_SYNC_PREFS) => prefs)
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  events.mockReset()
  gitStore.workspacePath = path
  gitStore.remoteRef = null
  gitStore.snapshot.workspacePath = path
  gitStore.snapshot.githubRepository = null
  openBrowser.mockClear()
  copyText.mockClear()
  copyDiagnostic.mockClear()
  generation = 5
  currentPath = path
  useProjectSyncFocus.setState({ request: 0 })
  useProjectSyncDraft.setState({ path: null, choice: undefined })
  vi.stubGlobal('cclinkStudio', {
    workspaceState: { get: async () => ({ sections: {} }) },
    git: {
      listSyncEvents: events,
      getSnapshot: async () => ({ ...gitStore.snapshot, githubRepository: null }),
      previewProjectSync: async () => ({ workspacePath: path, gitManaged: true }),
      getSyncPrefs: async () => DEFAULT_GIT_SYNC_PREFS,
      setSyncPrefs: save,
    },
  })
  node = document.createElement('div')
  root = createRoot(node)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
it('honors manual toggles, opening again only for new failures or a new pause', async () => {
  const render = (revision: string, defaultOpen = false) =>
    act(async () =>
      root.render(<SyncRecords path={path} revision={revision} defaultOpen={defaultOpen} />),
    )
  await render('1')
  const details = node.querySelector('details')!
  const toggle = () => act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(false)
  await toggle()
  await render('2')
  expect(details.open).toBe(true)
  await toggle()
  await render('3', true)
  expect(details.open).toBe(true)
  await toggle()
  await render('4', true)
  expect(details.open).toBe(false)
  const event: GitSyncEvent = {
    id: 'a',
    at: new Date().toISOString(),
    workspace: 'example',
    mode: 'project-sync',
    action: 'sync',
    durationMs: 1,
    outcome: 'failed',
  }
  events.mockResolvedValue([event])
  await render('5', true)
  expect(details.open).toBe(true)
  await toggle()
  await render('6', true)
  expect(details.open).toBe(false)
  events.mockResolvedValue([{ ...event, id: 'b', outcome: 'paused' }])
  await render('7', true)
  expect(details.open).toBe(true)
  await toggle()
  events.mockRejectedValueOnce(Error('读取失败'))
  await render('8')
  expect(details.open).toBe(true)
  expect(details.querySelector('[role=alert]')).not.toBeNull()
})
it('honors focus in this generation and persists both Git-managed preferences', async () => {
  await loadProjectSync(path)
  await act(async () => root.render(<ProjectSyncSettings path={path} />))
  const panel = node.querySelector<HTMLElement>('#project-sync')!
  panel.scrollIntoView = vi.fn()
  await act(async () => useProjectSyncFocus.setState({ generation: 4, request: 1 }))
  expect(panel.scrollIntoView).not.toHaveBeenCalled()
  for (const request of [2, 3])
    await act(async () => useProjectSyncFocus.setState({ generation: 5, request }))
  expect(panel.scrollIntoView).toHaveBeenCalledTimes(2)
  expect(panel.textContent).not.toContain('打开 Git 同步')
  for (const [label, value] of [
    ['自动检查远端更新', '15m'],
    ['提交前大改动提醒', '1000-50'],
  ]) {
    const select = panel.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
    await act(async () => {
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  expect(save).toHaveBeenLastCalledWith(path, {
    ...DEFAULT_GIT_SYNC_PREFS,
    fetchInterval: '15m',
    commitWarning: '1000-50',
  })
})

const remoteUrl = 'https://github.com/example/old.git'
const nextUrl = 'https://github.com/example/new.git'
const button = (name: string) =>
  [...node.querySelectorAll('button')].find((b) => b.textContent === name)!
const click = (name: string) => act(async () => button(name).click())
const input = (element: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(
      element,
      value,
    )
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
function fixture(project: string) {
  currentPath = project
  const preview = {
    workspacePath: project,
    files: 3,
    bytes: 2048,
    groups: [],
    generated: [],
    skipped: [],
  }
  const previewProjectSync = vi.fn().mockResolvedValue(preview)
  const transfer = vi.fn()
  const setSection = vi.fn().mockResolvedValue({ success: true })
  const get = vi.fn()
  vi.stubGlobal('cclinkStudio', {
    workspaceState: { get, setSection },
    gitBackup: { getAccountStatus: async () => ({ username: '', tokenConfigured: false }) },
    git: {
      previewProjectSync,
      transfer,
      listSyncEvents: events,
      getSyncPrefs: async () => DEFAULT_GIT_SYNC_PREFS,
    },
  })
  const render = async (snapshot: object | null = { remoteUrl }) => {
    get.mockResolvedValue({ sections: { [PROJECT_SYNC_SECTION]: snapshot } })
    await act(async () => {
      await loadProjectSync(project)
      root.render(<ProjectSyncSettings path={project} />)
    })
  }
  return { render, transfer, setSection, preview, previewProjectSync, get }
}

it('opens only the current local Git repository and distinguishes missing and unreadable addresses', async () => {
  gitStore.snapshot.githubRepository = 'org/demo'
  await loadProjectSync(path)
  const render = () => act(async () => root.render(<ProjectSyncSettings path={path} />))
  await render()
  expect(node.textContent).toContain('手动 Git 仓库')
  await click('https://github.com/org/demo')
  expect(openBrowser).toHaveBeenCalledWith(
    'target',
    expect.objectContaining({ initialUrl: 'https://github.com/org/demo' }),
  )
  gitStore.snapshot.githubRepository = null
  await render()
  expect(node.textContent).toContain('未设置 GitHub 仓库')
  gitStore.snapshot.githubRepository = undefined
  await render()
  expect(node.textContent).toContain('未读取到 GitHub 地址')
  gitStore.snapshot.githubRepository = 'org/other'
  gitStore.workspacePath = '/other'
  await render()
  expect(node.textContent).not.toContain('org/other')
  gitStore.workspacePath = path
  gitStore.remoteRef = { kind: 'remote' }
  await render()
  expect(node.textContent).not.toContain('org/other')
})

it('ignores mismatched local snapshots and late fallback results after switching to remote', async () => {
  gitStore.snapshot.workspacePath = '/previous'
  gitStore.snapshot.githubRepository = 'org/previous'
  let resolve!: (value: object) => void
  const fallback = vi.fn().mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  window.cclinkStudio.git.getSnapshot = fallback
  await loadProjectSync(path)
  const render = () => act(async () => root.render(<ProjectSyncSettings path={path} />))
  await render()
  expect(node.textContent).not.toContain('org/previous')
  expect(fallback).toHaveBeenCalledWith(path)
  gitStore.remoteRef = { kind: 'remote' }
  await render()
  await act(async () =>
    resolve({ ...gitStore.snapshot, workspacePath: path, githubRepository: 'org/late' }),
  )
  expect(node.textContent).not.toContain('org/late')
  expect(button('打开 Git 面板').disabled).toBe(true)
  gitStore.remoteRef = null
  fallback.mockResolvedValueOnce({ ...gitStore.snapshot, githubRepository: 'org/wrong' })
  await render()
  expect(node.textContent).not.toContain('org/wrong')
  expect(node.textContent).toContain('未能读取当前项目的 Git 状态')
})

it('refreshes a failed company preview after the first successful retry', async () => {
  const { render, previewProjectSync, preview, transfer } = fixture('/repair')
  previewProjectSync.mockResolvedValueOnce({ ...preview, companyIssue: '缺表' })
  await render()
  expect(node.textContent).toContain('缺表')
  previewProjectSync.mockResolvedValue({ ...preview, company: [{ label: '客户与售后', count: 3 }] })
  transfer.mockResolvedValueOnce({
    success: true,
    snapshot: { remoteUrl, checkedAt: new Date().toISOString() },
  })
  await click('立即同步')
  expect(node.textContent).not.toContain('缺表')
  expect(node.querySelector('.project-sync-company')?.textContent).toContain('客户与售后3')
})

it('keeps an inaccessible repository distinct from a public one and restores the current pause on a rejected switch', async () => {
  const { render, transfer } = fixture('/visibility')
  await render({ remoteUrl, checkedAt: new Date().toISOString() })
  transfer.mockResolvedValueOnce({
    success: false,
    error: { code: 'INVALID_REPOSITORY', message: '无权访问' },
  })
  await click('立即同步')
  expect(node.textContent).not.toContain('Visibility')
  expect(node.querySelector('.project-sync-kv .workspace-settings-badge')).toBeNull()
  transfer.mockResolvedValueOnce({
    success: false,
    error: { code: 'REPOSITORY_NOT_PRIVATE', message: '公开仓库' },
  })
  await click('重试同步')
  await click('更换私有仓库地址…')
  await input(node.querySelector<HTMLInputElement>('[aria-label="新的仓库地址"]')!, nextUrl)
  transfer.mockResolvedValueOnce({
    success: false,
    error: { code: 'NETWORK_ERROR', message: '断网' },
  })
  await click('更换并同步')
  expect(node.textContent).toContain('未更换：断网')
  expect(button('已改回私有，重新检查')).toBeDefined()
  expect(node.querySelector('.project-sync-kv .workspace-settings-badge')).toBeNull()
})

it('opens and copies the one configured repository and links to account settings', async () => {
  const { render } = fixture('/repo')
  await render({ remoteUrl, repository: 'old' })
  expect(node.textContent?.split('github.com/example/old')).toHaveLength(2)
  await click('https://github.com/example/old')
  expect(openBrowser).toHaveBeenCalledExactlyOnceWith('target', {
    initialUrl: 'https://github.com/example/old',
    title: 'example/old · GitHub',
  })
  await click('复制地址')
  expect(copyText).toHaveBeenCalledExactlyOnceWith(remoteUrl)
  await click('检查账号')
  expect(openTab).toHaveBeenCalledWith(
    expect.objectContaining({ settingsSection: 'connections:github' }),
  )
})

it('does not copy a cached address when reloading fails or a different generation takes over', async () => {
  const { render, get, previewProjectSync, preview } = fixture('/copy-review')
  await render()
  get.mockRejectedValueOnce(Error('读取失败'))
  await click('复制地址')
  expect(copyText).not.toHaveBeenCalled()
  expect(button('地址已变化，请重新核对')).toBeDefined()
  previewProjectSync.mockImplementationOnce(async () => {
    generation++
    return preview
  })
  await click('地址已变化，请重新核对')
  expect(copyText).not.toHaveBeenCalled()
})

it('warns about an incomplete first round and offers company diagnostics and retry', async () => {
  const { render, transfer } = fixture('/company-error')
  await render()
  expect(node.textContent).toContain('仓库已保存，尚未完成首次同步')
  const badge = node.querySelector('.workspace-settings-badge')!
  expect(badge.classList.contains('ok')).toBe(false)
  expect(badge.classList.contains('warn')).toBe(true)
  transfer.mockResolvedValueOnce({
    success: false,
    error: { code: 'COMPANY_DATA_ERROR', message: 'no such table: customer_cases' },
  })
  await click('立即同步')
  expect(node.querySelector('h4')!.textContent).toBe('公司数据异常')
  expect(node.textContent).toContain('不需要更换仓库地址')
  expect(node.textContent).not.toContain('Git 操作失败')
  expect(button('重试同步').disabled).toBe(false)
  await click('复制同步诊断')
  expect(copyDiagnostic).toHaveBeenCalledExactlyOnceWith('/company-error')
  transfer.mockResolvedValueOnce({
    success: true,
    snapshot: { remoteUrl, checkedAt: new Date().toISOString() },
  })
  await click('重试同步')
  expect(node.querySelector('.workspace-settings-badge')?.textContent).toContain('已同步 ·')
  expect(node.textContent).not.toContain('尚未完成首次同步')
})

it('keeps the company scope visible when counts fail', async () => {
  const { render, preview, previewProjectSync } = fixture('/company-preview')
  previewProjectSync.mockResolvedValue({ ...preview, companyIssue: '缺表' })
  await render(null)
  expect(node.querySelector('.project-sync-company')?.textContent).toContain('公司记录与账目')
  expect(node.querySelector('.project-sync-company [role=alert]')?.textContent).toContain(
    '公司数据异常，暂时无法统计：缺表',
  )
})

it('keeps the anchor, core and stop prompt visible and preserves disclosure drafts', async () => {
  const { render, transfer, setSection } = fixture('/prompt')
  await render()
  const panel = node.querySelector('#project-sync')!
  expect(panel.closest('details')).toBeNull()
  expect(button('复制地址').closest('details')).toBeNull()
  const [scope, options, history] = node.querySelectorAll('details')
  expect([scope.open, options.open, history.open]).toEqual([false, false, false])
  expect(scope.querySelector('summary')!.textContent).toContain('3 个 · 2 KB')
  const toggle = () => act(async () => options.querySelector('summary')!.click())
  await toggle()
  await input(options.querySelector('textarea')!, 'exports/')
  await toggle()
  await toggle()
  expect(options.querySelector('textarea')!.value).toBe('exports/')
  await click('更换私有仓库地址…')
  await input(node.querySelector('input[aria-label="新的仓库地址"]')!, nextUrl)
  expect(button('更换并同步').disabled).toBe(false)
  await click('停止同步')
  expect(button('立即同步').disabled).toBe(true)
  expect(button('更换并同步').disabled).toBe(true)
  expect(button('停止同步').disabled).toBe(true)
  await click('取消')
  expect(button('确认停止')).toBeUndefined()
  expect(button('更换并同步').disabled).toBe(false)
  expect(transfer).not.toHaveBeenCalled()
  expect(setSection).not.toHaveBeenCalled()
})

it('retries rejected and failed stops in place and submits a double click only once', async () => {
  const { render, transfer, setSection } = fixture('/retry')
  await render()
  await click('停止同步')
  transfer
    .mockRejectedValueOnce(Error('连接中断'))
    .mockResolvedValueOnce({ success: false, error: { message: '写入失败' } })
  for (const message of ['连接中断', '写入失败']) {
    await click('确认停止')
    expect(node.querySelector('.project-sync-confirm [role=alert]')!.textContent).toBe(message)
    expect(button('确认停止').disabled).toBe(false)
  }
  let finish!: () => void
  transfer.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ success: true })
      }),
  )
  const confirm = button('确认停止')
  await act(async () => {
    confirm.click()
    confirm.click()
  })
  expect(transfer).toHaveBeenCalledTimes(3)
  expect(button('取消').disabled).toBe(true)
  expect(button('正在停止同步…').disabled).toBe(true)
  expect(button('正在同步…')).toBeUndefined()
  await act(async () => finish())
  expect(setSection).toHaveBeenCalledOnce()
  expect(node.textContent).toContain('设置同步')
  expect(button('停止同步')).toBeUndefined()
})

it('invalidates the old address, generation and pending feedback after A → B → A', async () => {
  const a = fixture('/a')
  await a.render()
  await click('停止同步')
  await a.render({ remoteUrl: nextUrl })
  expect(button('确认停止')).toBeUndefined()
  await click('停止同步')
  generation++
  await click('确认停止')
  expect(a.transfer).not.toHaveBeenCalled()
  await a.render()
  let reject!: (reason: Error) => void
  a.transfer.mockImplementation(
    () =>
      new Promise((_, fail) => {
        reject = fail
      }),
  )
  await click('停止同步')
  await click('确认停止')
  generation++
  await fixture('/b').render()
  expect(button('立即同步').disabled).toBe(false)
  generation++
  await fixture('/a').render()
  expect(button('停止同步').disabled).toBe(true)
  await act(async () => reject(Error('过期反馈')))
  expect(button('停止同步').disabled).toBe(false)
  expect(button('确认停止')).toBeUndefined()
  expect(node.textContent).not.toContain('过期反馈')
})

it('prioritizes pending location, late origin review, deletions and conflicts above details', async () => {
  const { render, preview, previewProjectSync } = fixture('/blockers')
  let resolve!: (value: object) => void
  previewProjectSync.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  const conflict = { remoteUrl, conflict: '双方修改' }
  const deletion = { ...conflict, pendingDeletions: ['a'] }
  await render(deletion)
  expect(button('照做，删除这些文件').closest('details')).toBeNull()
  await act(async () =>
    resolve({ ...preview, originIssue: { kind: 'missing', message: '地址已移除' } }),
  )
  expect(node.textContent).toContain('地址已移除')
  expect(button('照做，删除这些文件')).toBeUndefined()
  await render({ ...deletion, pendingRemoteUrl: nextUrl })
  expect(button('核对并继续同步').closest('details')).toBeNull()
  expect(node.textContent).not.toContain('地址已移除')
  await act(async () => root.render(null))
  await render(conflict)
  expect(button('继续同步').closest('details')).toBeNull()
  expect(button('立即同步')).toBeUndefined()
})

it.each(['REPOSITORY_NOT_PRIVATE', 'AUTHENTICATION_FAILED', 'ACCOUNT_NOT_CONFIGURED'])(
  'surfaces %s outside details',
  async (code) => {
    const { render, transfer } = fixture('/' + code)
    await render()
    transfer.mockResolvedValueOnce({ success: false, error: { code, message: '同步出错' } })
    await click('立即同步')
    expect(node.querySelector('[role=alert]')!.closest('details')).toBeNull()
    if (code === 'REPOSITORY_NOT_PRIVATE') {
      expect(button('已改回私有，重新检查')).toBeDefined()
      expect(node.querySelector('.project-sync-kv .workspace-settings-badge')).toBeNull()
    } else {
      await click('去设置')
      expect(openTab).toHaveBeenCalledWith(
        expect.objectContaining({ settingsSection: 'connections:github' }),
      )
    }
  },
)

it.each(['/home', '/other'])('only consumes a matching home choice from %s', async (draftPath) => {
  const { render } = fixture('/home')
  useProjectSyncDraft.setState({ path: draftPath, choice: { mode: 'url', name: '', url: nextUrl } })
  await render(null)
  expect(node.querySelector<HTMLInputElement>('[aria-label="Git 项目地址"]')?.value).toBe(
    draftPath === '/home' ? nextUrl : undefined,
  )
  expect(node.querySelector('.project-sync-scope')!.closest('details')).toBeNull()
})

it('preserves unapplied exclusions across repository changes but invalidates the stop prompt', async () => {
  const { render, transfer } = fixture('/switch-repository')
  await render()
  const rules = () => node.querySelector<HTMLTextAreaElement>('[aria-label="额外不上传"]')!
  await act(async () => rules().closest('details')!.querySelector('summary')!.click())
  await input(rules(), 'exports/')
  await click('更换私有仓库地址…')
  await input(node.querySelector('input[aria-label="新的仓库地址"]')!, nextUrl)
  transfer.mockResolvedValueOnce({ success: true, snapshot: { remoteUrl: nextUrl } })
  await click('更换并同步')
  expect(transfer).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ changeRepository: true, url: nextUrl }),
  )
  expect(rules().value).toBe('exports/')
  expect(rules().closest('details')!.open).toBe(true)
  await click('停止同步')
  await render({ remoteUrl })
  await render({ remoteUrl: nextUrl })
  expect(button('确认停止')).toBeUndefined()
  expect(rules().value).toBe('exports/')
})

it('shows the existing sync badge and button labels during a manual sync', async () => {
  const { render, transfer } = fixture('/manual-sync')
  let finish!: () => void
  transfer.mockImplementationOnce(
    () =>
      new Promise((done) => {
        finish = () => done({ success: true, snapshot: { remoteUrl } })
      }),
  )
  await render()
  await click('立即同步')
  expect(node.querySelector('.workspace-settings-badge')!.textContent).toBe('同步中…')
  expect(button('正在同步…').disabled).toBe(true)
  await act(async () => finish())
  expect(button('立即同步').disabled).toBe(false)
})

it('keeps the stop lock on return and while saving the choice', async () => {
  const project = '/return-to-stop'
  const { render, transfer, setSection } = fixture(project)
  let stopped!: () => void
  let deferred!: () => void
  transfer.mockImplementationOnce(
    () =>
      new Promise((done) => {
        stopped = () => done({ success: true })
      }),
  )
  setSection.mockImplementationOnce(
    () =>
      new Promise((done) => {
        deferred = () => done({ success: true })
      }),
  )
  await render()
  await click('停止同步')
  await click('确认停止')
  expect(node.querySelector('.workspace-settings-badge')!.textContent).toBe('正在停止同步…')
  for (const next of ['/other-project', project]) {
    generation++
    currentPath = next
    await act(async () => root.render(<ProjectSyncSettings path={next} />))
  }
  const primary = () => node.querySelector<HTMLButtonElement>('#project-sync footer .primary')!
  expect(primary().disabled).toBe(true)
  expect(button('停止同步').disabled).toBe(true)
  expect(await runProjectSync(project, true)).toBe(false)
  await act(async () => stopped())
  expect(primary().disabled).toBe(true)
  await act(async () => deferred())
  expect(transfer).toHaveBeenCalledExactlyOnceWith({
    action: 'project-sync',
    workspacePath: project,
    stop: true,
  })
})

it('shows a failed company import on opening a downloaded project and clears it on retry', async () => {
  const { render, transfer } = fixture('/failed-import')
  await render({ remoteUrl, companyImportError: 'COMPANY_DATA_ERROR' })
  expect(node.querySelector('h4')!.textContent).toBe('公司数据异常')
  transfer.mockResolvedValueOnce({
    success: true,
    snapshot: { remoteUrl, checkedAt: new Date().toISOString() },
  })
  await click('重试同步')
  expect(node.querySelector('.workspace-settings-badge')?.textContent).toContain('已同步 ·')
})
