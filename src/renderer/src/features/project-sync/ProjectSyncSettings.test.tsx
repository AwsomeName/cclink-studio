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
vi.mock('../../stores/git-store', () => ({
  useGitStore: (select: (s: unknown) => unknown) =>
    select({
      workspacePath: '/example',
      snapshot: { availability: 'available', branch: 'main', changes: [] },
    }),
}))
vi.mock('../workspace-open/workspace-home-navigation', () => ({}))
vi.mock('../workspace-open/open-diary-sync', () => ({}))
vi.mock('../workspace-open/project-tools', () => ({}))
vi.mock('../diagnostics/git-sync-diagnostic-report', () => ({}))
vi.mock('../workspace-open/diary-sync-state', () => ({}))
vi.mock('../../stores/tab-store', () => ({
  useTabStore: { getState: () => ({ tabs: [], openTab }) },
}))
vi.mock('../../stores/fs-store', () => ({}))
vi.mock('../../stores/app-page-store', () => ({ useAppPageStore: () => 'settings' }))
vi.mock('./SyncRepository', () => ({
  CopyRepository: () => <button>复制地址</button>,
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
  generation = 5
  currentPath = path
  useProjectSyncFocus.setState({ request: 0 })
  useProjectSyncDraft.setState({ path: null, choice: undefined })
  vi.stubGlobal('cclinkStudio', {
    workspaceState: { get: async () => ({ sections: {} }) },
    git: {
      listSyncEvents: events,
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
  return { render, transfer, setSection, preview, previewProjectSync }
}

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
    if (code === 'REPOSITORY_NOT_PRIVATE') expect(button('已改回私有，重新检查')).toBeDefined()
    else {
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
