// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceStateSetSectionResult } from '@shared/ipc/workspace-state'
import { globalWorkspaceRef, localWorkspaceRef } from '@shared/workspace-ref'
import {
  resetAgentConversationSaveThrottleForTests,
  resetAgentWorkspaceActiveConversationMemoryForTests,
  useAgentStore,
} from '../../stores/agent-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  flushPendingWorkspaceStateWrites,
  setWorkspaceStateOwnerKey,
  setWorkspaceStatePath,
  useWorkspacePersistenceStore,
} from '../../utils/workspace-state'
import {
  ConversationSaveFailureBanner,
  formatConversationSaveFailureMessage,
} from './conversation-save-failure-banner'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('ConversationSaveFailureBanner', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('React', React)
    resetAgentWorkspaceActiveConversationMemoryForTests()
    resetAgentConversationSaveThrottleForTests()
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    useWorkspaceStore.setState({
      activeWorkspaceRef: globalWorkspaceRef(),
      generation: 0,
      settingsSnapshot: null,
    })
    useOpenProjectsStore.setState({
      pinnedWorkspaceKeys: [],
      openProjectPaths: [],
      openRemoteWorkspaceRefs: [],
      recentWorkspaceRefs: [],
      hydrated: true,
    })
    useWorkspacePersistenceStore.setState({ ownerKey: null, sections: {} })
    setWorkspaceStatePath(null)
    setWorkspaceStateOwnerKey(null)

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    delete (window as { cclinkStudio?: unknown }).cclinkStudio
    vi.unstubAllGlobals()
  })

  it('按会话数量格式化简短中文提示文案', () => {
    expect(formatConversationSaveFailureMessage(['标题1'])).toBe(
      '有会话没存上：《标题1》。现在退出或更新会丢失最新内容。',
    )
    expect(formatConversationSaveFailureMessage(['标题1', '标题2'])).toBe(
      '有会话没存上：《标题1》、《标题2》。现在退出或更新会丢失最新内容。',
    )
    expect(formatConversationSaveFailureMessage(['标题1', '标题2', '标题3'])).toBe(
      '有会话没存上：《标题1》、《标题2》等 3 个。现在退出或更新会丢失最新内容。',
    )
  })

  it('没有保存失败时不渲染，且无关会话更新不会引起无限渲染', async () => {
    const setSection = vi.fn().mockResolvedValue({ success: true })
    Object.assign(window, { cclinkStudio: { workspaceState: { setSection } } })

    let renderCount = 0
    function Probe(): React.ReactElement {
      renderCount += 1
      return <ConversationSaveFailureBanner />
    }

    await act(async () => {
      root.render(<Probe />)
    })

    expect(container.innerHTML).toBe('')
    const initialRenders = renderCount

    await act(async () => {
      useAgentStore.getState().addUserMessage('正常保存的消息')
      await flushPendingWorkspaceStateWrites()
    })

    expect(container.innerHTML).toBe('')
    expect(renderCount).toBe(initialRenders)
  })

  it('当前工作空间或已打开工作空间有会话没存上时显示提示，重试中禁用按钮，重试成功后自动消失', async () => {
    const setSection = vi.fn(() =>
      Promise.resolve<WorkspaceStateSetSectionResult>({
        success: false,
        errorCode: 'agent_conversations_too_large',
        error: '单批过大',
      }),
    )
    Object.assign(window, { cclinkStudio: { workspaceState: { setSection } } })

    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/workspace/current') })
    useOpenProjectsStore.setState({ openProjectPaths: ['/workspace/current', '/workspace/open'] })

    await act(async () => {
      root.render(<ConversationSaveFailureBanner />)
    })
    expect(container.querySelector('[role="alert"]')).toBeNull()

    await act(async () => {
      const c1 = useAgentStore.getState().createConversation({
        runtime: {
          location: 'local',
          transport: 'local',
          workspaceRef: localWorkspaceRef('/workspace/current'),
        },
      })
      useAgentStore.getState().renameConversation(c1, '标题1')
      const c2 = useAgentStore.getState().createConversation({
        runtime: {
          location: 'local',
          transport: 'local',
          workspaceRef: localWorkspaceRef('/workspace/open'),
        },
      })
      useAgentStore.getState().renameConversation(c2, '标题2')
      const c3 = useAgentStore.getState().createConversation({
        runtime: {
          location: 'local',
          transport: 'local',
          workspaceRef: localWorkspaceRef('/workspace/open'),
        },
      })
      useAgentStore.getState().renameConversation(c3, '标题3')
      const closed = useAgentStore.getState().createConversation({
        activate: false,
        runtime: {
          location: 'local',
          transport: 'local',
          workspaceRef: localWorkspaceRef('/workspace/closed'),
        },
      })
      useAgentStore.getState().renameConversation(closed, '已关闭项目会话')
      await flushPendingWorkspaceStateWrites().catch(() => {})
    })

    const alert = container.querySelector('[role="alert"]')
    expect(alert).not.toBeNull()
    expect(alert?.textContent).toContain(
      '有会话没存上：《标题1》、《标题2》等 3 个。现在退出或更新会丢失最新内容。',
    )
    expect(alert?.textContent).not.toContain('已关闭项目会话')

    const button = container.querySelector('button') as HTMLButtonElement
    expect(button.textContent).toBe('重试保存')
    expect(button.disabled).toBe(false)

    // 点击重试保存：挂起期间按钮禁用，完成后提示自动消失
    const pendingResolvers: Array<(value: WorkspaceStateSetSectionResult) => void> = []
    setSection.mockImplementation(
      () =>
        new Promise<WorkspaceStateSetSectionResult>((resolve) => {
          pendingResolvers.push(resolve)
        }),
    )

    await act(async () => {
      button.click()
    })
    expect(button.disabled).toBe(true)

    await act(async () => {
      for (const resolve of pendingResolvers.splice(0)) {
        resolve({ success: true })
      }
      await flushPendingWorkspaceStateWrites()
    })

    expect(container.querySelector('[role="alert"]')).toBeNull()
  })
})
