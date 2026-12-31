import { handleAgentWebResourceLaunch } from './use-agent-web-resource-launch-requests'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMessageParts } from '@shared/message-parts'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { parseBrowserOpenTabRequest } from '@shared/ipc/browser'
import { useAgentStore } from '../stores/agent-store'
import { createConversationRuntimeForWorkspace } from '../features/agent-conversations/view-model'
import { useTabStore } from '../stores/tab-store'
import { useBrowserStore } from '../stores/browser-store'
import { useRecentlyClosedStore } from '../features/tab-recovery/recently-closed-store'
import { reopenLastClosedTabs } from '../features/tab-recovery/tab-recovery'
import { useWorkspaceStore } from '../stores/workspace-store'
import { useOpenProjectsStore } from '../stores/open-projects-store'
import { useToastStore } from '../components/common/Toast'
import {
  adoptRequestedBrowserPopup,
  closeRuntimeBrowserTab,
  mountBrowserContextToAgent,
  openRequestedBrowserTab,
} from './use-browser-open-requests'

const workspaceOpenMocks = vi.hoisted(() => ({
  openWorkspaceRef: vi.fn(),
}))

vi.mock('../features/workspace-open/workspace-open-controller', () => ({
  openWorkspaceRef: workspaceOpenMocks.openWorkspaceRef,
}))

const workspaceRef = localWorkspaceRef('/workspace/a')

beforeEach(() => {
  const beginDraft = vi.fn().mockResolvedValue({
    success: true,
    data: { draftId: 'draft-request', browserProfileId: 'profile-request' },
  })
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: { setSection: vi.fn().mockResolvedValue({ success: true }) },
      webResources: { beginDraft, acknowledgeAgentLaunch: vi.fn() },
      browser: {
        createView: vi.fn().mockResolvedValue(undefined),
        getRuntimeIdentity: async (tabId: string) => ({
          tabId,
          workspaceKey: workspaceRef.path,
          runtimeGeneration: 1,
        }),
        beginPopupAdoption: vi.fn().mockResolvedValue(undefined),
        acceptPopup: vi.fn().mockResolvedValue(undefined),
        rejectPopup: vi.fn().mockResolvedValue(undefined),
      },
    },
  })
  useTabStore.setState(useTabStore.getInitialState(), true)
  useBrowserStore.setState(useBrowserStore.getInitialState(), true)
  useRecentlyClosedStore.getState().hydrate(null, workspaceRef.path)
  useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
  useToastStore.setState(useToastStore.getInitialState(), true)
  useWorkspaceStore.setState(
    { ...useWorkspaceStore.getInitialState(), activeWorkspaceRef: workspaceRef },
    true,
  )
  workspaceOpenMocks.openWorkspaceRef.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('openRequestedBrowserTab', () => {
  it.each([true, false])('未挂载也使用主进程签发的同站默认绑定，已保存=%s', async (saved) => {
    const input = {
      workspaceKey: workspaceRef.path,
      newTabId: 'browser-request-49b7ff30-c96a-4c2c-80fd-ababb8279c72',
      forceNew: true,
      profileId: 'profile-default',
      initialUrl: 'about:blank',
      ...(saved ? { accountId: 'account' } : { draftId: 'draft' }),
    }
    expect(parseBrowserOpenTabRequest({ ...input, accountId: 'a', draftId: 'd' })).toBeNull()
    expect(parseBrowserOpenTabRequest({ ...input, profileId: undefined, draftId: 'd' })).toBeNull()
    const request = parseBrowserOpenTabRequest(input)
    expect(request).toBeTruthy()
    await openRequestedBrowserTab(request!)
    const tab = useTabStore.getState().tabs.find((t) => t.id === input.newTabId)
    expect(tab?.browserProfile).toBe('profile-default')
    expect(tab?.webResourceRef?.accountId).toBe(saved ? 'account' : undefined)
    expect(tab?.webResourceDraftRef?.draftId).toBe(saved ? undefined : 'draft')
    expect(window.cclinkStudio.webResources.beginDraft).not.toHaveBeenCalled()
  })

  it.each([true, false])('后台派生页只继承明确来源，已保存=%s', async (saved) => {
    const ref = saved
      ? { webResourceRef: { accountId: 'account' } }
      : { webResourceDraftRef: { draftId: 'draft' } }
    const source = {
      id: 'source',
      type: 'browser' as const,
      title: '用户中心',
      icon: 'B',
      workspaceRef,
      browserProfile: 'p',
      ...ref,
    }
    useTabStore.setState({
      tabs: [
        source,
        {
          ...source,
          id: 'active',
          browserProfile: 'other',
          webResourceRef: { accountId: 'other' },
          webResourceDraftRef: undefined,
        },
      ],
      activeTabId: 'active',
    })
    const id = 'browser-request-49b7ff30-c96a-4c2c-80fd-ababb8279c72'
    const request = {
      workspaceKey: workspaceRef.path,
      initialUrl: 'https://example.test/list',
      sourceTabId: 'source',
      profileId: 'p',
      forceNew: true,
      newTabId: id,
      accountId: saved ? 'account' : undefined,
    }
    await openRequestedBrowserTab({ ...request, accountId: 'wrong' })
    expect(useTabStore.getState().tabs).toHaveLength(2)
    await openRequestedBrowserTab(request)
    expect(useTabStore.getState().tabs.at(-1)).toMatchObject({ id, browserProfile: 'p', ...ref })
    expect(useTabStore.getState().activeTabId).toBe('active')
    expect(window.cclinkStudio.webResources.beginDraft).not.toHaveBeenCalled()
  })

  it('opens a new account task without taking over the user’s tab for the same account', () => {
    const descriptor = {
      title: '账号',
      entryUrl: 'https://example.test/',
      browserProfileId: 'profile-a',
      webResourceRef: { accountId: 'account-a' },
    }
    useTabStore.setState({
      tabs: [
        {
          id: 'own',
          type: 'browser',
          icon: 'B',
          title: '原网页',
          workspaceRef,
          browserProfile: descriptor.browserProfileId,
          webResourceRef: descriptor.webResourceRef,
        },
      ],
      activeTabId: 'own',
    })
    const requestId = '49b7ff30-c96a-4c2c-80fd-ababb8279c72'
    handleAgentWebResourceLaunch({
      requestId,
      workspaceRef,
      workspaceKey: workspaceRef.path,
      descriptor,
    })
    expect(useTabStore.getState().activeTabId).toBe('own')
    expect(useTabStore.getState().tabs).toHaveLength(2)
    expect(window.cclinkStudio.webResources.acknowledgeAgentLaunch).toHaveBeenCalledWith({
      requestId,
      success: true,
      tabId: 'browser-request-' + requestId,
    })
  })

  it('opens an exact, saveable new workbench Tab for browser_new_tab', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'login-draft',
          type: 'browser',
          title: '嘉立创',
          icon: 'B',
          workspaceRef,
          browserProfile: 'web-draft-a',
          webResourceDraftRef: { draftId: 'draft-a' },
        },
      ],
      activeTabId: 'login-draft',
    })

    await openRequestedBrowserTab({
      initialUrl: 'about:blank',
      workspaceKey: '/workspace/a',
      forceNew: true,
      newTabId: 'browser-request-49b7ff30-c96a-4c2c-80fd-ababb8279c72',
    })

    const state = useTabStore.getState()
    expect(state.activeTabId).toBe('login-draft')
    const opened = state.tabs.find((tab) => tab.id !== state.activeTabId)
    expect(opened).toMatchObject({
      id: 'browser-request-49b7ff30-c96a-4c2c-80fd-ababb8279c72',
      browserProfile: 'profile-request',
      webResourceDraftRef: { draftId: 'draft-request' },
    })
    expect(window.cclinkStudio.webResources.beginDraft).toHaveBeenCalledOnce()
  })

  it.each(['publishing-control', 'account-home'])(
    'restores the bound account Tab even while %s is active',
    async (activeTabId) => {
      useTabStore.setState({
        tabs: [
          {
            id: 'account-home',
            type: 'browser',
            title: '首页',
            icon: 'B',
            workspaceRef,
            browserProfile: 'account-profile',
            webResourceRef: { accountId: 'account-a' },
          },
          {
            id: 'original-editor',
            type: 'browser',
            title: '原草稿',
            icon: 'B',
            workspaceRef,
            browserProfile: 'account-profile',
            webResourceRef: { accountId: 'account-a' },
          },
          {
            id: 'publishing-control',
            type: 'article-publishing',
            title: '发布',
            icon: 'P',
            workspaceRef,
            articlePublishing: { affairId: 'affair-a' },
          },
        ],
        activeTabId,
      })

      await openRequestedBrowserTab({
        initialUrl: 'https://mp.csdn.net/mp_blog/creation/editor/164148817',
        workspaceKey: '/workspace/a',
        profileId: 'account-profile',
        accountId: 'account-a',
        sourceTabId: 'original-editor',
      })

      expect(useTabStore.getState().activeTabId).toBe('original-editor')
    },
  )

  it('does not reuse a same-profile Tab that belongs to another account record', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'wrong-account',
          type: 'browser',
          title: '错误账号',
          icon: 'B',
          workspaceRef,
          browserProfile: 'shared-profile',
          webResourceRef: { accountId: 'account-b' },
        },
      ],
      activeTabId: 'wrong-account',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://mp.csdn.net/',
      workspaceKey: '/workspace/a',
      profileId: 'shared-profile',
      accountId: 'account-a',
    })

    expect(useTabStore.getState().tabs).toHaveLength(2)
    expect(useTabStore.getState().tabs.at(-1)).toMatchObject({
      browserProfile: 'shared-profile',
      webResourceRef: { accountId: 'account-a' },
    })
  })

  it('activates an existing browser tab in the current workspace', async () => {
    useTabStore.setState({
      tabs: [
        { id: 'file-a', type: 'editor', title: '文件', icon: 'F', workspaceRef },
        {
          id: 'browser-a',
          type: 'browser',
          title: '浏览器',
          icon: 'B',
          workspaceRef,
          browserProfile: 'draft-a',
          webResourceDraftRef: { draftId: 'draft-a' },
        },
      ],
      activeTabId: 'file-a',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://www.baidu.com/',
      workspaceKey: '/workspace/a',
    })

    expect(useTabStore.getState().activeTabId).toBe('browser-a')
    expect(useTabStore.getState().tabs).toHaveLength(2)
  })

  it('does not select an old shared session or an unrelated account for Agent navigation', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-default',
          type: 'browser',
          title: '默认环境',
          icon: 'B',
          workspaceRef,
          browserProfile: null,
        },
        {
          id: 'browser-account',
          type: 'browser',
          title: '账号环境',
          icon: 'B',
          workspaceRef,
          browserProfile: 'account-profile',
          webResourceRef: { accountId: 'account-a' },
        },
      ],
      activeTabId: 'browser-account',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://www.baidu.com/',
      workspaceKey: '/workspace/a',
    })

    expect(useTabStore.getState().getActiveTab()?.webResourceDraftRef?.draftId).toBe(
      'draft-request',
    )
    expect(useTabStore.getState().tabs).toHaveLength(3)
  })

  it('reuses the active saveable ordinary draft for Agent browsing', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-draft',
          type: 'browser',
          title: '普通浏览器',
          icon: 'B',
          workspaceRef,
          browserProfile: 'draft-profile',
          webResourceDraftRef: { draftId: 'draft-a' },
        },
      ],
      activeTabId: 'browser-draft',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://www.baidu.com/',
      workspaceKey: '/workspace/a',
    })

    expect(useTabStore.getState().activeTabId).toBe('browser-draft')
    expect(useTabStore.getState().tabs).toHaveLength(1)
  })

  it('creates an ordinary Tab when the workspace only has an account Tab', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-account',
          type: 'browser',
          title: '账号环境',
          icon: 'B',
          workspaceRef,
          browserProfile: 'account-profile',
          webResourceRef: { accountId: 'account-a' },
        },
      ],
      activeTabId: 'browser-account',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://www.baidu.com/',
      workspaceKey: '/workspace/a',
    })

    expect(useTabStore.getState().tabs).toHaveLength(2)
    expect(useTabStore.getState().tabs.at(-1)).toMatchObject({
      type: 'browser',
      browserProfile: 'profile-request',
      webResourceDraftRef: { draftId: 'draft-request' },
      initialUrl: 'https://www.baidu.com/',
    })
  })

  it('creates an ordinary browser tab when the workspace has none', async () => {
    useTabStore.setState({
      tabs: [{ id: 'file-a', type: 'editor', title: '文件', icon: 'F', workspaceRef }],
      activeTabId: 'file-a',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://www.baidu.com/',
      workspaceKey: '/workspace/a',
    })

    const state = useTabStore.getState()
    expect(state.tabs.at(-1)).toMatchObject({
      type: 'browser',
      initialUrl: 'https://www.baidu.com/',
      workspaceRef,
      browserProfile: 'profile-request',
      webResourceDraftRef: { draftId: 'draft-request' },
    })
    expect(state.activeTabId).toBe(state.tabs.at(-1)?.id)
  })

  it('switches from project B back to the detached source project A before opening the new Tab', async () => {
    const workspaceB = localWorkspaceRef('/workspace/b')
    useTabStore.setState({
      tabs: [
        { id: 'file-b', type: 'editor', title: '项目 B', icon: 'F', workspaceRef: workspaceB },
      ],
      activeTabId: 'file-b',
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: workspaceB, generation: 2 })
    useOpenProjectsStore.setState({ openProjectPaths: ['/workspace/a', '/workspace/b'] })
    workspaceOpenMocks.openWorkspaceRef.mockImplementation(async (ref) => {
      useWorkspaceStore.getState().commitActiveWorkspace(ref)
      useTabStore.setState({
        tabs: [
          {
            id: 'browser-a',
            type: 'browser',
            title: '项目 A 独立窗口来源',
            icon: 'B',
            workspaceRef,
            browserProfile: 'account-a-profile',
            webResourceRef: { accountId: 'account-a' },
          },
        ],
        activeTabId: null,
      })
      return ref
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://example.com/from-detached-a',
      workspaceKey: '/workspace/a',
      profileId: 'account-a-profile',
      sourceTabId: 'browser-a',
      forceNew: true,
    })

    expect(workspaceOpenMocks.openWorkspaceRef).toHaveBeenCalledWith(workspaceRef, {
      confirmedRemote: false,
    })
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(workspaceRef)
    expect(useTabStore.getState().tabs).toHaveLength(2)
    expect(useTabStore.getState().tabs.at(-1)).toMatchObject({
      initialUrl: 'https://example.com/from-detached-a',
      workspaceRef,
      browserProfile: 'account-a-profile',
      webResourceRef: { accountId: 'account-a' },
    })
    expect(useTabStore.getState().tabs.some((tab) => tab.workspaceRef === workspaceB)).toBe(false)
  })

  it('keeps project B unchanged when the detached source project A cannot be activated', async () => {
    const workspaceB = localWorkspaceRef('/workspace/b')
    useWorkspaceStore.setState({ activeWorkspaceRef: workspaceB, generation: 2 })
    useTabStore.setState({
      tabs: [
        { id: 'file-b', type: 'editor', title: '项目 B', icon: 'F', workspaceRef: workspaceB },
      ],
      activeTabId: 'file-b',
    })
    workspaceOpenMocks.openWorkspaceRef.mockRejectedValue(new Error('项目 A 已不存在'))

    await openRequestedBrowserTab({
      initialUrl: 'https://example.com/from-detached-a',
      workspaceKey: '/workspace/a',
      profileId: 'account-a-profile',
      sourceTabId: 'browser-a',
      forceNew: true,
    })

    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(workspaceB)
    expect(useTabStore.getState()).toMatchObject({
      tabs: [{ id: 'file-b' }],
      activeTabId: 'file-b',
    })
    expect(useToastStore.getState().message).toContain('无法切换到来源项目')
  })

  it('opens a native-menu request with the same profile and account binding', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: '浏览器',
          icon: 'B',
          workspaceRef,
          browserProfile: 'v2ex',
          webResourceRef: { accountId: 'account-v2ex' },
        },
      ],
      activeTabId: 'browser-a',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://www.v2ex.com/t/1',
      workspaceKey: '/workspace/a',
      profileId: 'v2ex',
      sourceTabId: 'browser-a',
      forceNew: true,
    })

    expect(useTabStore.getState().tabs).toHaveLength(2)
    expect(useTabStore.getState().tabs.at(-1)).toMatchObject({
      initialUrl: 'https://www.v2ex.com/t/1',
      browserProfile: 'v2ex',
      webResourceRef: { accountId: 'account-v2ex' },
      workspaceRef,
    })
  })

  it('rejects a profile-only native-menu request instead of creating a third Browser state', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: '错误来源',
          icon: 'B',
          workspaceRef,
          browserProfile: 'profile-only',
        },
      ],
      activeTabId: 'browser-a',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://example.com/next',
      workspaceKey: '/workspace/a',
      profileId: 'profile-only',
      sourceTabId: 'browser-a',
      forceNew: true,
    })

    expect(useTabStore.getState().tabs).toHaveLength(1)
    expect(useToastStore.getState().message).toContain('来源账号归属不完整')
  })

  it('rejects a native-menu source with conflicting account and draft ownership', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: '冲突来源',
          icon: 'B',
          workspaceRef,
          browserProfile: 'conflicted-profile',
          webResourceRef: { accountId: 'account-a' },
          webResourceDraftRef: { draftId: 'draft-a' },
        },
      ],
      activeTabId: 'browser-a',
    })

    await openRequestedBrowserTab({
      initialUrl: 'https://example.com/next',
      workspaceKey: '/workspace/a',
      profileId: 'conflicted-profile',
      sourceTabId: 'browser-a',
      forceNew: true,
    })

    expect(useTabStore.getState().tabs).toHaveLength(1)
    expect(useToastStore.getState().message).toContain('来源账号归属不完整')
  })
})

describe('browser context and project management', () => {
  it('inserts selections in the current draft and rejects delayed requests after switching scopes', () => {
    const store = useTabStore.getState()
    vi.stubGlobal('requestAnimationFrame', vi.fn())
    const id = useAgentStore.getState().createConversation({
      runtime: createConversationRuntimeForWorkspace(workspaceRef),
      hubSource: 'repo/one',
    })
    store.selectScope('hub:one')
    store.openTab({ type: 'browser', title: 'repo', icon: 'B', workspaceRef })
    const request = {
      tabId: store.getActiveTab()!.id,
      profileId: null,
      workspaceKey: workspaceRef.path,
      source: 'selection' as const,
      pageUrl: 'https://example.com/',
      text: 'research',
    }
    mountBrowserContextToAgent(request)
    expect(useAgentStore.getState().conversations[id].mountedResources).toEqual([])
    expect(parseMessageParts(useAgentStore.getState().conversations[id].input).refs).toMatchObject([
      { ref: { selectedText: 'research' } },
    ])
    store.selectScope()
    mountBrowserContextToAgent(request)
    expect(useToastStore.getState().message).toContain('网页目标已切换')
  })
})

describe('browser popup projection', () => {
  it('keeps a delayed popup with its originating hub tab without taking over the project', async () => {
    const store = useTabStore.getState()
    store.openTab({ type: 'editor', title: 'note', icon: '📄' })
    const original = store.getActiveTab()
    store.selectScope('hub:one')
    store.openTab({
      type: 'browser',
      title: 'repo',
      icon: 'B',
      workspaceRef,
      browserProfile: 'web-draft',
      webResourceDraftRef: { draftId: 'draft' },
    })
    const source = store.getActiveTab()!
    const pending = adoptRequestedBrowserPopup({
      tabId: 'hub-popup',
      sourceTabId: source.id,
      url: 'https://example.com/login',
      workspaceKey: workspaceRef.path,
      profileId: 'web-draft',
      disposition: 'foreground-tab',
      activate: true,
    })
    store.selectScope()
    await expect(pending).resolves.toBe(true)
    expect(store.getActiveTab()).toBe(original)
    expect(useTabStore.getState().tabs.find((tab) => tab.id === 'hub-popup')).toMatchObject({
      tabScope: 'hub:one',
      browserProfile: 'web-draft',
      webResourceDraftRef: { draftId: 'draft' },
    })
  })

  it('inherits the source account draft so saving never replaces the logged-in Profile', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: '博客园登录',
          icon: 'B',
          workspaceRef,
          browserProfile: 'web-draft-cnblogs',
          webResourceDraftRef: { draftId: 'draft-cnblogs' },
        },
      ],
      activeTabId: 'browser-a',
    })

    expect(
      await adoptRequestedBrowserPopup({
        tabId: 'browser-popup-login',
        sourceTabId: 'browser-a',
        url: 'https://account.cnblogs.com/register',
        workspaceKey: '/workspace/a',
        profileId: 'web-draft-cnblogs',
        disposition: 'foreground-tab',
        activate: true,
      }),
    ).toBe(true)

    expect(useTabStore.getState().tabs.at(-1)).toMatchObject({
      id: 'browser-popup-login',
      browserProfile: 'web-draft-cnblogs',
      webResourceDraftRef: { draftId: 'draft-cnblogs' },
    })
  })

  it('adopts a foreground popup with the runtime tabId and inherited profile', async () => {
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: '公众号',
          icon: 'B',
          workspaceRef,
          browserProfile: 'wechat',
          webResourceRef: { accountId: 'account-wechat' },
        },
      ],
      activeTabId: 'browser-a',
    })

    expect(
      await adoptRequestedBrowserPopup({
        tabId: 'browser-popup-1',
        sourceTabId: 'browser-a',
        url: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
        workspaceKey: '/workspace/a',
        profileId: 'wechat',
        disposition: 'foreground-tab',
        activate: true,
      }),
    ).toBe(true)

    expect(useTabStore.getState()).toMatchObject({
      activeTabId: 'browser-popup-1',
      tabs: [
        { id: 'browser-a' },
        {
          id: 'browser-popup-1',
          type: 'browser',
          initialUrl: 'https://mp.weixin.qq.com/cgi-bin/appmsg',
          browserProfile: 'wechat',
          webResourceRef: { accountId: 'account-wechat' },
          workspaceRef,
        },
      ],
    })
    expect(window.cclinkStudio.browser.acceptPopup).toHaveBeenCalledWith('browser-popup-1')
  })

  it('keeps the current tab active for a background popup', async () => {
    useTabStore.setState({
      tabs: [{ id: 'browser-a', type: 'browser', title: '来源', icon: 'B', workspaceRef }],
      activeTabId: 'browser-a',
    })

    await adoptRequestedBrowserPopup({
      tabId: 'browser-popup-background',
      sourceTabId: 'browser-a',
      url: 'https://example.com/background',
      workspaceKey: '/workspace/a',
      profileId: null,
      disposition: 'background-tab',
      activate: false,
    })

    expect(useTabStore.getState().activeTabId).toBe('browser-a')
    expect(useTabStore.getState().tabs.at(-1)?.id).toBe('browser-popup-background')
  })

  it.each([false, true])(
    'cannot revive an old project opening through a delayed popup (reopened=%s)',
    async (reopened) => {
      useOpenProjectsStore.setState({
        openProjectPaths: ['/workspace/b', '/workspace/a'],
        hydrated: true,
      })
      const open = workspaceOpenMocks.openWorkspaceRef
      open.mockClear()
      vi.mocked(window.cclinkStudio.browser.beginPopupAdoption).mockImplementationOnce(async () => {
        useOpenProjectsStore.getState().removeProject('/workspace/b')
        if (reopened) useOpenProjectsStore.getState().addProject('/workspace/b')
      })
      const accepted = await adoptRequestedBrowserPopup({
        tabId: 'late',
        sourceTabId: 'old',
        workspaceKey: '/workspace/b',
        activate: true,
        profileId: null,
        url: 'https://example.org',
        disposition: 'foreground-tab',
      })
      expect(accepted).toBe(false)
      expect(open).not.toHaveBeenCalled()
      expect(window.cclinkStudio.browser.rejectPopup).toHaveBeenCalledWith('late')
    },
  )

  it('rejects a popup when its source workspace cannot be activated', async () => {
    workspaceOpenMocks.openWorkspaceRef.mockRejectedValue(new Error('项目不可用'))
    expect(
      await adoptRequestedBrowserPopup({
        tabId: 'browser-popup-wrong-workspace',
        sourceTabId: 'browser-a',
        url: 'https://example.com/',
        workspaceKey: '/workspace/b',
        profileId: null,
        disposition: 'foreground-tab',
        activate: true,
      }),
    ).toBe(false)

    expect(window.cclinkStudio.browser.rejectPopup).toHaveBeenCalledWith(
      'browser-popup-wrong-workspace',
    )
    expect(useTabStore.getState().tabs).toHaveLength(0)
  })

  it('switches back to project A before adopting a popup created by its detached Browser', async () => {
    const workspaceB = localWorkspaceRef('/workspace/b')
    useWorkspaceStore.setState({ activeWorkspaceRef: workspaceB, generation: 2 })
    useTabStore.setState({
      tabs: [
        { id: 'file-b', type: 'editor', title: '项目 B', icon: 'F', workspaceRef: workspaceB },
      ],
      activeTabId: 'file-b',
    })
    workspaceOpenMocks.openWorkspaceRef.mockImplementation(async (ref) => {
      useWorkspaceStore.getState().commitActiveWorkspace(ref)
      useTabStore.setState({
        tabs: [
          {
            id: 'browser-a',
            type: 'browser',
            title: '项目 A 独立窗口来源',
            icon: 'B',
            workspaceRef,
            browserProfile: 'account-a-profile',
            webResourceRef: { accountId: 'account-a' },
          },
        ],
        activeTabId: null,
      })
      return ref
    })

    await expect(
      adoptRequestedBrowserPopup({
        tabId: 'browser-popup-project-a',
        sourceTabId: 'browser-a',
        url: 'https://example.com/popup-a',
        workspaceKey: '/workspace/a',
        profileId: 'account-a-profile',
        disposition: 'foreground-tab',
        activate: true,
      }),
    ).resolves.toBe(true)

    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(workspaceRef)
    expect(useTabStore.getState().tabs.at(-1)).toMatchObject({
      id: 'browser-popup-project-a',
      workspaceRef,
      browserProfile: 'account-a-profile',
      webResourceRef: { accountId: 'account-a' },
    })
    expect(window.cclinkStudio.browser.acceptPopup).toHaveBeenCalledWith('browser-popup-project-a')
  })

  it('claims a cross-project popup before waiting for a slow workspace switch', async () => {
    const workspaceB = localWorkspaceRef('/workspace/b')
    useWorkspaceStore.setState({ activeWorkspaceRef: workspaceB, generation: 2 })
    useTabStore.setState({
      tabs: [
        {
          id: 'browser-a',
          type: 'browser',
          title: '项目 A 独立窗口来源',
          icon: 'B',
          workspaceRef,
          browserProfile: 'account-a-profile',
          webResourceRef: { accountId: 'account-a' },
        },
        { id: 'file-b', type: 'editor', title: '项目 B', icon: 'F', workspaceRef: workspaceB },
      ],
      activeTabId: 'file-b',
    })

    let finishSwitch: (() => void) | undefined
    workspaceOpenMocks.openWorkspaceRef.mockImplementation(
      (ref) =>
        new Promise((resolve) => {
          finishSwitch = () => {
            useWorkspaceStore.getState().commitActiveWorkspace(ref)
            useTabStore.setState({
              tabs: useTabStore
                .getState()
                .tabs.filter(
                  (tab) =>
                    tab.workspaceRef?.kind === 'local' && tab.workspaceRef.path === '/workspace/a',
                ),
              activeTabId: null,
            })
            resolve(ref)
          }
        }),
    )

    const adoption = adoptRequestedBrowserPopup({
      tabId: 'browser-popup-slow-switch',
      sourceTabId: 'browser-a',
      url: 'https://example.com/slow-popup',
      workspaceKey: '/workspace/a',
      profileId: 'account-a-profile',
      disposition: 'foreground-tab',
      activate: true,
    })

    await vi.waitFor(() => {
      expect(window.cclinkStudio.browser.beginPopupAdoption).toHaveBeenCalledWith(
        'browser-popup-slow-switch',
      )
    })
    expect(workspaceOpenMocks.openWorkspaceRef).toHaveBeenCalled()
    expect(window.cclinkStudio.browser.acceptPopup).not.toHaveBeenCalled()

    finishSwitch?.()
    await expect(adoption).resolves.toBe(true)
    expect(window.cclinkStudio.browser.acceptPopup).toHaveBeenCalledWith(
      'browser-popup-slow-switch',
    )
  })

  it.each(['close-requested', 'adoption-failed'] as const)(
    'removes a popup without recording %s',
    (reason) => {
      useTabStore.getState().adoptBrowserRuntimeTab({
        id: 'browser-popup-close',
        title: 'Popup',
        initialUrl: 'https://example.com/',
        browserProfile: null,
        workspaceRef,
        activate: true,
      })

      closeRuntimeBrowserTab({ tabId: 'browser-popup-close', workspaceKey: '/workspace/a', reason })

      expect(useTabStore.getState().tabs).toHaveLength(0)
      expect(useTabStore.getState().activeTabId).toBeNull()
      expect(useRecentlyClosedStore.getState().batches).toEqual([])
    },
  )

  it('records unexpected loss once and reopens the last URL alongside a same-account tab', async () => {
    const account = {
      browserProfile: 'profile-a',
      webResourceRef: { accountId: 'account-a' },
      workspaceRef,
    }
    const resolveLaunch = vi.fn().mockResolvedValue({
      success: true,
      data: {
        webResourceRef: account.webResourceRef,
        browserProfileId: account.browserProfile,
        title: 'Source',
        entryUrl: 'https://example.test/',
      },
    })
    Object.assign(window.cclinkStudio.webResources, { resolveLaunch })
    const tabId = 'browser-popup-lost'
    const url = 'https://example.test/detail'
    useTabStore.setState({
      tabs: [{ id: 'source', type: 'browser', title: 'Source', icon: 'B', ...account }],
      activeTabId: 'source',
    })
    useTabStore.getState().adoptBrowserRuntimeTab({
      id: tabId,
      title: '浏览器',
      initialUrl: 'about:blank',
      activate: true,
      ...account,
    })
    useBrowserStore.getState().ensureTab(tabId, 'about:blank')
    useBrowserStore.getState().setUrl(tabId, url)
    useBrowserStore.getState().setPageMeta(tabId, { title: 'Detail' })
    const payload = {
      tabId,
      workspaceKey: workspaceRef.path,
      reason: 'unexpected-destroy',
    } as const
    closeRuntimeBrowserTab({ ...payload, workspaceKey: '/workspace/b' })
    expect(useTabStore.getState().tabs).toHaveLength(2)
    closeRuntimeBrowserTab(payload)
    closeRuntimeBrowserTab(payload)
    expect(useRecentlyClosedStore.getState().batches).toMatchObject([
      { entries: [{ id: tabId, url, title: 'Detail', webResourceRef: account.webResourceRef }] },
    ])
    expect(await reopenLastClosedTabs()).toMatchObject({ restored: 1, missing: 0 })
    expect(resolveLaunch).toHaveBeenCalledWith({ workspaceRef, accountId: 'account-a' })
    expect(useTabStore.getState().tabs).toHaveLength(2)
    expect(useTabStore.getState().getActiveTab()).toMatchObject({ initialUrl: url, ...account })
    expect(useRecentlyClosedStore.getState().batches).toHaveLength(0)
  })
})

it('does not switch projects for a background Agent browser request, even with a preferred account tab', async () => {
  await openRequestedBrowserTab({
    workspaceKey: '/workspace/b',
    profileId: 'profile-b',
    accountId: 'account-b',
    sourceTabId: 'tab-b',
  })
  await openRequestedBrowserTab({ workspaceKey: '/workspace/b', forceNew: true })
  expect(workspaceOpenMocks.openWorkspaceRef).not.toHaveBeenCalled()
  expect(useTabStore.getState().tabs).toEqual([])
})
