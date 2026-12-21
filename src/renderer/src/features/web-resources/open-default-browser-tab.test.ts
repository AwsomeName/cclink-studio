import { useAppPageStore } from '../../stores/app-page-store'
import { visit } from '../project-hub/navigation'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { globalWorkspaceRef, localWorkspaceRef } from '@shared/workspace-ref'
import { useBrowserStore } from '../../stores/browser-store'
import { useTabStore, workspaceSelection } from '../../stores/tab-store'
import {
  ensureBrowserTabBinding,
  openDefaultBrowserTab,
  openWebAccountDraftTab,
} from './open-default-browser-tab'

const workspaceRef = localWorkspaceRef('/workspace/current')
const beginDraft = vi.fn()
const resolveSiteLogin = vi.fn()

beforeEach(() => {
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  resolveSiteLogin.mockReset().mockResolvedValue({
    success: true,
    data: { kind: 'draft', draftId: 'ordinary-draft', browserProfileId: 'ordinary-profile' },
  })
  beginDraft.mockReset()
  beginDraft.mockResolvedValue({
    success: true,
    data: { draftId: 'ordinary-draft', browserProfileId: 'ordinary-profile' },
  })
  vi.stubGlobal('window', {
    cclinkStudio: {
      webResources: { beginDraft, resolveSiteLogin },
      workspaceState: { setSection: vi.fn().mockResolvedValue({ success: true }) },
    },
  })
  useTabStore.setState(useTabStore.getInitialState(), true)
  useAppPageStore.getState().showWorkbench()
  useBrowserStore.setState({ tabs: {} })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('openDefaultBrowserTab', () => {
  it('opens ordinary browsing in a saveable Profile that is kept when the account is saved', async () => {
    const result = await openDefaultBrowserTab(workspaceRef)

    expect(beginDraft).toHaveBeenCalledWith({ workspaceRef })
    expect(result.saveable).toBe(true)
    expect(useTabStore.getState().tabs).toEqual([
      expect.objectContaining({
        id: result.tabId,
        type: 'browser',
        title: '浏览器',
        browserProfile: 'ordinary-profile',
        webResourceRef: undefined,
        webResourceDraftRef: { draftId: 'ordinary-draft' },
        workspaceRef,
        initialUrl: 'about:blank',
      }),
    ])
  })

  it('loads ordinary web targets without switching away from their saveable Profile', async () => {
    await openDefaultBrowserTab(workspaceRef, {
      initialUrl: 'https://www.oschina.net/',
      title: '开源中国',
    })

    expect(useTabStore.getState().tabs[0]).toMatchObject({
      title: '开源中国',
      initialUrl: 'https://www.oschina.net/',
      browserProfile: 'ordinary-profile',
      webResourceDraftRef: { draftId: 'ordinary-draft' },
    })
  })

  it('allocates the same saveable browser outside a local project', async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(globalWorkspaceRef())
    const result = await openDefaultBrowserTab(globalWorkspaceRef())

    expect(beginDraft).toHaveBeenCalledWith({ workspaceRef: globalWorkspaceRef() })
    expect(result.tabId).toBeTruthy()
    expect(result.saveable).toBe(true)
    expect(useTabStore.getState().tabs[0].webResourceDraftRef?.draftId).toBe('ordinary-draft')
  })

  it('keeps browser access available when the account service is degraded', async () => {
    beginDraft.mockResolvedValue({
      success: false,
      error: { code: 'SERVICE_UNAVAILABLE', message: '网站与账号服务尚未就绪' },
    })

    const result = await openDefaultBrowserTab(workspaceRef)

    expect(result).toMatchObject({ saveable: false, error: '网站与账号服务尚未就绪' })
    expect(useTabStore.getState().tabs[0]).toMatchObject({
      browserProfile: null,
      browserSaveError: '网站与账号服务尚未就绪',
    })
  })
})

describe('openWebAccountDraftTab', () => {
  it('discards a pending application connection when the user returns home', async () => {
    const cancelDraft = vi.fn().mockResolvedValue({ success: true })
    Object.assign(window.cclinkStudio.webResources, { cancelDraft })
    useTabStore.setState({ activeTabId: 'apps' })
    const pending = openWebAccountDraftTab(workspaceRef, { sourceTabId: 'apps' })
    useTabStore.setState({ activeTabId: 'home' })

    expect((await pending).success).toBe(false)
    expect(useTabStore.getState().activeTabId).toBe('home')
    expect(useTabStore.getState().tabs).toHaveLength(0)
    expect(cancelDraft).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRef, draftId: 'ordinary-draft' }),
    )
  })

  it('uses the same saveable browsing model from the account-management entry', async () => {
    beginDraft.mockResolvedValue({
      success: true,
      data: { draftId: 'draft-id', browserProfileId: 'web-draft-profile' },
    })

    const result = await openWebAccountDraftTab(workspaceRef)

    expect(beginDraft).toHaveBeenCalledWith({ workspaceRef, isolated: true })
    expect(result.success).toBe(true)
    expect(useTabStore.getState().tabs[0]).toMatchObject({
      id: result.tabId,
      browserProfile: 'web-draft-profile',
      webResourceDraftRef: { draftId: 'draft-id' },
    })
  })

  it('does not silently fall back to ordinary browsing when draft creation fails', async () => {
    beginDraft.mockResolvedValue({
      success: false,
      error: { code: 'SERVICE_UNAVAILABLE', message: '网站与账号服务尚未就绪' },
    })

    await expect(openWebAccountDraftTab(workspaceRef)).resolves.toMatchObject({
      success: false,
      error: '网站与账号服务尚未就绪',
    })
    expect(useTabStore.getState().tabs).toEqual([])
  })

  it('keeps remote workspace browser sessions local and saveable', async () => {
    const remote = {
      kind: 'remote' as const,
      transport: 'codexhost' as const,
      endpointId: 'host',
      workspaceId: 'project',
      path: '/workspace',
    }
    useWorkspaceStore.getState().commitActiveWorkspace(remote)
    await expect(openWebAccountDraftTab(remote)).resolves.toMatchObject({ success: true })
    expect(beginDraft).toHaveBeenCalledWith({ workspaceRef: remote, isolated: true })
  })
})

describe('same-site login reuse', () => {
  const url = 'https://dysms.console.aliyun.com/sign?private=1'
  const saved = {
    success: true,
    data: { kind: 'account', browserProfileId: 'saved-profile', accountId: 'saved-id' },
  }
  it('uses the main-process account on every ordinary open without sending URL parameters', async () => {
    resolveSiteLogin.mockResolvedValue(saved)
    await openDefaultBrowserTab(workspaceRef, { initialUrl: url })
    await openDefaultBrowserTab(workspaceRef, { initialUrl: url, reuseSiteLogin: true })
    expect(beginDraft).not.toHaveBeenCalled()
    expect(resolveSiteLogin).toHaveBeenCalledWith({
      workspaceRef,
      origin: 'https://dysms.console.aliyun.com',
    })
    expect(useTabStore.getState().tabs).toHaveLength(2)
    for (const t of useTabStore.getState().tabs)
      expect(t).toMatchObject({
        initialUrl: url,
        browserProfile: 'saved-profile',
        webResourceRef: { accountId: 'saved-id' },
        webResourceDraftRef: undefined,
      })
  })
  it('keeps project management links in the current strip while sharing the site account', async () => {
    resolveSiteLogin.mockResolvedValue(saved)
    const original = await openDefaultBrowserTab(workspaceRef, { initialUrl: url })
    const store = useTabStore.getState()
    useAppPageStore.getState().openProjectHub()
    store.selectScope('hub:one')
    const home = store.getActiveTab()!
    store.openTab({
      type: 'project-hub',
      title: '详情',
      icon: '⌂',
      hubPath: ['home', 'project:demo'],
    })
    const detail = store.getActiveTab()!
    await visit(url, '仓库')
    const web = store.getActiveTab()!
    expect(web).toMatchObject({
      type: 'browser',
      tabScope: 'hub:one',
      workspaceRef,
      browserProfile: 'saved-profile',
      webResourceRef: { accountId: 'saved-id' },
    })
    expect(useAppPageStore.getState().page).toBe('project-hub')
    expect(workspaceSelection(useTabStore.getState())).toBe(original.tabId)
    store.activateTab(original.tabId)
    expect(store.getActiveTab()).toBe(web)
    store.selectScope('hub:two')
    expect(store.getActiveTab()?.id).not.toBe(home.id)
    store.selectScope('hub:one')
    expect(store.getActiveTab()).toBe(web)
    store.closeTab(web.id)
    expect(store.getActiveTab()).toBe(detail)
    store.closeTab(detail.id)
    expect(store.getActiveTab()).toBe(home)
    store.selectScope()
    expect(store.getActiveTab()?.id).toBe(original.tabId)
    expect(beginDraft).not.toHaveBeenCalled()
  })
  it('discards late site choices after returning from project management', async () => {
    const store = useTabStore.getState()
    store.selectScope('hub:one')
    const showMessageBox = vi.fn().mockImplementation(async () => {
      store.selectScope()
      return { response: 0 }
    })
    Object.assign(window.cclinkStudio, { dialog: { showMessageBox } })
    resolveSiteLogin
      .mockResolvedValueOnce({
        success: true,
        data: {
          kind: 'choose',
          accounts: [{ id: 'saved-id', label: '主账号', origin: 'https://aliyun.com' }],
        },
      })
      .mockResolvedValueOnce(saved)
    await visit(url, '仓库')
    expect(showMessageBox).toHaveBeenCalledOnce()
    expect(resolveSiteLogin).toHaveBeenCalledOnce()
    expect(store.getActiveTab()).toBeUndefined()
    expect(useTabStore.getState().tabs.some((t) => t.type === 'browser')).toBe(false)
  })
  it('does not automatically select a saved account for Agent requests or Add account', async () => {
    await openDefaultBrowserTab(workspaceRef, { initialUrl: url, newTabId: 'request' })
    await openWebAccountDraftTab(workspaceRef, { initialUrl: url })
    expect(resolveSiteLogin).not.toHaveBeenCalled()
    expect(beginDraft).toHaveBeenCalledTimes(2)
    expect(beginDraft).toHaveBeenCalledWith({ workspaceRef, isolated: true })
  })
  it('keeps the original blank tab when main reserves its own draft', async () => {
    const { tabId } = await openDefaultBrowserTab(workspaceRef)
    expect(
      (await openDefaultBrowserTab(workspaceRef, { blankTabId: tabId, initialUrl: url })).tabId,
    ).toBe(tabId)
    expect(resolveSiteLogin).toHaveBeenCalledWith(
      expect.objectContaining({ blankDraftId: 'ordinary-draft' }),
    )
    expect(useTabStore.getState().tabs).toHaveLength(1)
  })
  it('asks once when necessary, honors cancellation and checks a choice in main', async () => {
    const choose = {
      success: true,
      data: {
        kind: 'choose',
        accounts: [{ id: 'saved-id', label: '主账号', origin: 'https://aliyun.com' }],
      },
    }
    const showMessageBox = vi
      .fn()
      .mockResolvedValueOnce({ response: 1 })
      .mockResolvedValueOnce({ response: 0 })
    Object.assign(window.cclinkStudio, { dialog: { showMessageBox } })
    resolveSiteLogin
      .mockResolvedValueOnce(choose)
      .mockResolvedValueOnce(choose)
      .mockResolvedValueOnce(saved)
    expect((await openDefaultBrowserTab(workspaceRef, { initialUrl: url })).tabId).toBe('')
    expect(useTabStore.getState().tabs).toHaveLength(0)
    await openDefaultBrowserTab(workspaceRef, { initialUrl: url })
    expect(resolveSiteLogin).toHaveBeenLastCalledWith(
      expect.objectContaining({ selectedAccountId: 'saved-id' }),
    )
    expect(useTabStore.getState().getActiveTab()?.webResourceRef?.accountId).toBe('saved-id')
  })
})

it('does not activate or report an unrelated tab when a login draft arrives late', async () => {
  const cancelDraft = vi.fn().mockResolvedValue({ success: true })
  Object.assign(window.cclinkStudio.webResources, { cancelDraft })
  const opening = openDefaultBrowserTab(workspaceRef)
  useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/other'))
  useTabStore.getState().openTab({ type: 'editor', title: 'keep', icon: 'F' })
  expect((await opening).tabId).toBe('')
  expect(useTabStore.getState().getActiveTab()?.title).toBe('keep')
  expect(cancelDraft).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceRef, draftId: 'ordinary-draft' }),
  )
})

it('repairs legacy sessionless tabs once before View creation and keeps the original tab id', async () => {
  useTabStore.getState().openTab({
    type: 'browser',
    title: 'GitHub',
    icon: 'B',
    initialUrl: 'https://github.com/',
    workspaceRef,
  })
  const tabId = useTabStore.getState().activeTabId!
  await Promise.all([
    ensureBrowserTabBinding(tabId, workspaceRef),
    ensureBrowserTabBinding(tabId, workspaceRef),
  ])
  expect(beginDraft).toHaveBeenCalledOnce()
  expect(useTabStore.getState().getActiveTab()).toMatchObject({
    id: tabId,
    browserProfile: 'ordinary-profile',
    webResourceDraftRef: { draftId: 'ordinary-draft' },
  })
})

it('releases a pending allocation if the restored tab closes before it arrives', async () => {
  const cancelDraft = vi.fn().mockResolvedValue({ success: true })
  Object.assign(window.cclinkStudio.webResources, { cancelDraft })
  useTabStore.getState().openTab({ type: 'browser', title: 'GitHub', icon: 'B', workspaceRef })
  const tabId = useTabStore.getState().activeTabId!
  const opening = ensureBrowserTabBinding(tabId, workspaceRef)
  useTabStore.setState({ tabs: [], activeTabId: null })
  await opening
  expect(cancelDraft).toHaveBeenCalledWith(
    expect.objectContaining({ workspaceRef, draftId: 'ordinary-draft' }),
  )
})

it.each(['PROJECT_REQUIRED', 'STORAGE_UNAVAILABLE', 'SERVICE_UNAVAILABLE'])(
  'keeps ordinary URLs accessible when resolution fails with %s',
  async (code) => {
    resolveSiteLogin.mockResolvedValue({ success: false, error: { code, message: '无法加载账号' } })
    const initialUrl = 'https://example.org/path'
    const opened = await openDefaultBrowserTab(workspaceRef, { initialUrl })
    expect(opened.tabId).toBeTruthy()
    expect(opened.saveable).toBe(false)
    expect(useTabStore.getState().getActiveTab()).toMatchObject({
      initialUrl,
      browserProfile: null,
      browserSaveError: '无法加载账号',
      webResourceRef: undefined,
      webResourceDraftRef: undefined,
    })
  },
)

it('never falls back to another account or a degraded tab after explicit selection', async () => {
  const choose = {
    success: true,
    data: {
      kind: 'choose',
      accounts: [{ id: 'selected', label: '已选账号', origin: 'https://example.org' }],
    },
  }
  Object.assign(window.cclinkStudio, {
    dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
  })
  for (const reply of [
    { success: true, data: { kind: 'account', accountId: 'other', browserProfileId: 'wrong' } },
    { success: false, error: { code: 'PROJECT_REQUIRED', message: '无法读取项目身份' } },
  ]) {
    resolveSiteLogin.mockResolvedValueOnce(choose).mockResolvedValueOnce(reply)
    expect(
      (await openDefaultBrowserTab(workspaceRef, { initialUrl: 'https://example.org' })).tabId,
    ).toBe('')
    expect(useTabStore.getState().tabs).toHaveLength(0)
  }
})
