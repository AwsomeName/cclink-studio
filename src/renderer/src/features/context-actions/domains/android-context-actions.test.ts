import { afterEach, it, expect, vi } from 'vitest'
import { useAgentStore } from '../../../stores/agent-store'
import { useAndroidStore } from '../../../stores/android-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useTabStore } from '../../../stores/tab-store'
import { createConversationRuntimeForWorkspace } from '../../agent-conversations/view-model'
import { registerAndroidContextSurface } from '../android-context-surface'
import { resolveContextMenu } from '../resolve-context-menu'
import { androidMenuContributions, createAndroidContextCommands } from './android-context-actions'

vi.mock('../../agent-conversations/image-attachments', () => ({
  MAX_AGENT_IMAGES: 5,
  importAgentImageFiles: async ([file]: File[]) => ({
    attachments: [
      {
        id: 'frame',
        name: file.name,
        mediaType: file.type,
        size: file.size,
        data: Buffer.from(await file.arrayBuffer()).toString('base64'),
      },
    ],
  }),
}))
afterEach(() => {
  vi.unstubAllGlobals()
})
it.each(['android', 'app-development'] as const)(
  '%s 复用抓帧与挂载，拒绝失效的真机目标',
  async (type) => {
    vi.stubGlobal('requestAnimationFrame', vi.fn())
    const screenshot = vi.fn(async () => ({ image: 'AQID', mimeType: 'image/png' }))
    vi.stubGlobal('window', { cclinkStudio: { android: { screenshot } } })
    const ws = { kind: 'local' as const, path: '/test' }
    useWorkspaceStore.setState({ activeWorkspaceRef: ws })
    useTabStore.setState({
      activeTabId: 't',
      tabs: [{ id: 't', title: 'test', type, icon: '', workspaceRef: ws }],
    })
    useAndroidStore.setState({ activeSerial: 'usb', deviceMode: 'physical' })
    useAgentStore.setState(useAgentStore.getInitialState(), true)
    const id = useAgentStore
      .getState()
      .createConversation({ runtime: createConversationRuntimeForWorkspace(ws) })
    const remove = registerAndroidContextSurface('t', {
      serial: 'usb',
      connect: vi.fn(),
      disconnect: vi.fn(),
    })
    const commands = createAndroidContextCommands()
    const context = {
      source: 'context-menu' as const,
      target: {
        kind: 'android' as const,
        tabId: 't',
        workspaceKey: ws.path,
        serial: 'usb',
        connected: true,
        available: true,
      },
    }
    const menu = resolveContextMenu({ commands, contributions: androidMenuContributions, context })
    expect(menu.items.filter((i) => i.enabled).map((i) => i.label)).toEqual(
      expect.arrayContaining(['抓当前真机帧发送到会话', '挂载到会话']),
    )
    const capture = commands.find((c) => c.id === 'android.captureFrame')!
    const tabContext = {
      ...context,
      target: {
        kind: 'tab' as const,
        workspaceKey: ws.path,
        tabId: 't',
        tabType: type,
        androidSerial: 'usb',
      },
    }
    if (type === 'android') {
      expect(
        resolveContextMenu({
          commands,
          contributions: androidMenuContributions,
          context: tabContext,
        }).items.map((i) => i.label),
      ).toEqual(['挂载到会话', '抓当前真机帧发送到会话'])
    }
    await capture.action(type === 'android' ? tabContext : context)
    await commands.find((c) => c.id === 'android.attachDevice')!.action(context)
    const current = useAgentStore.getState().conversations[id]
    expect(current.pendingImages).toMatchObject([{ data: 'AQID', mediaType: 'image/png' }])
    expect(current.mountedResources).toMatchObject([{ ref: { type: 'android', tabId: 't' } }])
    useAndroidStore.setState({ activeSerial: 'other' })
    await expect(capture.action(context)).rejects.toThrow()
    expect(screenshot).toHaveBeenCalledOnce()
    remove()
  },
)
