import { useWorkspaceStore } from '../../stores/workspace-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { globalWorkspaceRef, localWorkspaceRef } from '@shared/workspace-ref'
import { useBrowserStore } from '../../stores/browser-store'
import { useTabStore } from '../../stores/tab-store'
import {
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

  it('keeps ordinary browsing available outside a local project', async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(globalWorkspaceRef())
    const result = await openDefaultBrowserTab(globalWorkspaceRef())

    expect(beginDraft).not.toHaveBeenCalled()
    expect(result.tabId).toBeTruthy()
    expect(result.saveable).toBe(false)
    expect(useTabStore.getState().tabs[0]).toEqual(
      expect.objectContaining({ initialUrl: 'about:blank', browserProfile: null }),
    )
  })

  it('keeps browser access available when the account service is degraded', async () => {
    beginDraft.mockResolvedValue({
      success: false,
      error: { code: 'SERVICE_UNAVAILABLE', message: '网站与账号服务尚未就绪' },
    })

    const result = await openDefaultBrowserTab(workspaceRef)

    expect(result).toMatchObject({ saveable: false, error: '网站与账号服务尚未就绪' })
    expect(useTabStore.getState().tabs[0]).toMatchObject({ browserProfile: null })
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

  it('does not open a tab when account creation has no local project', async () => {
    await expect(openWebAccountDraftTab(globalWorkspaceRef())).resolves.toEqual({
      tabId: '',
      success: false,
      error: '请先打开一个本地项目',
    })
    expect(beginDraft).not.toHaveBeenCalled()
    expect(useTabStore.getState().tabs).toEqual([])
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
