import { useWorkspaceStore } from '../../stores/workspace-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { globalWorkspaceRef, localWorkspaceRef } from '@shared/workspace-ref'
import { useBrowserStore } from '../../stores/browser-store'
import { useTabStore } from '../../stores/tab-store'
import {
  ensureBrowserTabBinding,
  findReusableDraftBinding,
  openDefaultBrowserTab,
  openWebAccountDraftTab,
} from './open-default-browser-tab'

const workspaceRef = localWorkspaceRef('/workspace/current')
const beginDraft = vi.fn()

beforeEach(() => {
  useWorkspaceStore.getState().commitActiveWorkspace(workspaceRef)
  beginDraft.mockReset()
  beginDraft.mockResolvedValue({
    success: true,
    data: { draftId: 'ordinary-draft', browserProfileId: 'ordinary-profile' },
  })
  vi.stubGlobal('window', {
    cclinkStudio: {
      webResources: { beginDraft },
      workspaceState: { setSection: vi.fn().mockResolvedValue({ success: true }) },
    },
  })
  useTabStore.setState({ tabs: [], activeTabId: null })
  useBrowserStore.setState({ tabs: {} })
})

function seedDraftTab(id: string, draftId: string, url: string, ref = workspaceRef): void {
  useTabStore.setState((state) => ({
    tabs: [
      ...state.tabs,
      {
        id,
        type: 'browser',
        title: id,
        icon: '🌐',
        browserProfile: `profile-${draftId}`,
        webResourceDraftRef: { draftId },
        workspaceRef: ref,
        initialUrl: 'about:blank',
      },
    ],
  }))
  useBrowserStore.setState((state) => ({
    tabs: { ...state.tabs, [id]: { ...(state.tabs[id] ?? {}), url } as never },
  }))
}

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
  it('uses the same saveable browsing model from the account-management entry', async () => {
    beginDraft.mockResolvedValue({
      success: true,
      data: { draftId: 'draft-id', browserProfileId: 'web-draft-profile' },
    })

    const result = await openWebAccountDraftTab(workspaceRef)

    expect(beginDraft).toHaveBeenCalledWith({ workspaceRef })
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
    expect(beginDraft).toHaveBeenCalledWith({ workspaceRef: remote })
  })
})

describe('same-site login reuse', () => {
  it('opens a user-initiated tab in the existing login environment of the same site', async () => {
    seedDraftTab('jlc-home', 'draft-jlc', 'https://www.jlc.com/newOrder/')

    const result = await openDefaultBrowserTab(workspaceRef, {
      initialUrl: 'https://member.jlc.com/',
      reuseSiteLogin: true,
    })

    expect(beginDraft).not.toHaveBeenCalled()
    expect(result.saveable).toBe(true)
    expect(useTabStore.getState().tabs.find((tab) => tab.id === result.tabId)).toMatchObject({
      browserProfile: 'profile-draft-jlc',
      webResourceDraftRef: { draftId: 'draft-jlc' },
    })
  })

  it('keeps Agent or unmarked opens in a fresh environment', async () => {
    seedDraftTab('jlc-home', 'draft-jlc', 'https://www.jlc.com/')

    await openDefaultBrowserTab(workspaceRef, { initialUrl: 'https://www.jlc.com/' })

    expect(beginDraft).toHaveBeenCalledTimes(1)
  })

  it('does not guess when the same site has two different login environments', () => {
    seedDraftTab('jlc-a', 'draft-a', 'https://www.jlc.com/')
    seedDraftTab('jlc-b', 'draft-b', 'https://member.jlc.com/')

    expect(findReusableDraftBinding(workspaceRef, 'https://www.jlc.com/')).toBeNull()
  })

  it('never reuses another project, another site or a saved account', () => {
    seedDraftTab('other-project', 'draft-x', 'https://www.jlc.com/', localWorkspaceRef('/other'))
    seedDraftTab('other-site', 'draft-y', 'https://www.jlc-smt.com/order')
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          id: 'saved',
          type: 'browser',
          title: 'saved',
          icon: '🌐',
          browserProfile: 'saved-profile',
          webResourceRef: { accountId: 'account-1' },
          workspaceRef,
          initialUrl: 'https://www.jlc.com/',
        },
      ],
    }))

    expect(findReusableDraftBinding(workspaceRef, 'https://www.jlc.com/')).toBeNull()
    expect(findReusableDraftBinding(workspaceRef, 'about:blank')).toBeNull()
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
