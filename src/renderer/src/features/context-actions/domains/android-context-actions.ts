import { IconPin, IconSend } from '../../../components/common/Icons'
import {
  importAgentImageFiles,
  MAX_AGENT_IMAGES,
} from '../../agent-conversations/image-attachments'
import { useAndroidStore } from '../../../stores/android-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useUIStore } from '../../../stores/ui-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { revealAgentChatAndFocus } from '../../agent-conversations/project-conversations'
import { mountCurrentResource } from '../../agent-conversations/mount-file'
import { currentConversationReason } from './tab-conversation-actions'
import { useToastStore } from '../../../components/common/Toast'
import type { Command } from '../../../stores/command-store'
import { useTabStore } from '../../../stores/tab-store'
import type { CommandContext } from '../context-target'
import { getAndroidContextSurface } from '../android-context-surface'
import type { MenuContribution } from '../menu-contribution-registry'

function androidTarget(context?: CommandContext) {
  const target = context?.target
  if (target?.kind === 'tab' && target.tabType === 'android') {
    return {
      ...target,
      kind: 'android' as const,
      serial: target.androidSerial,
      available: useAndroidStore.getState().deviceMode === 'physical',
      connected: useAndroidStore.getState().mirrorConnected,
      unavailableReason: undefined,
    }
  }
  return target?.kind === 'android' ? target : null
}

function resolveAndroid(context?: CommandContext) {
  const target = androidTarget(context)
  const tab = target ? useTabStore.getState().tabs.find((item) => item.id === target.tabId) : null
  const surface = target ? getAndroidContextSurface(target.tabId) : null
  if (
    !target ||
    !tab ||
    !surface ||
    useTabStore.getState().activeTabId !== tab.id ||
    surface.serial !== target.serial ||
    target.serial !== useAndroidStore.getState().activeSerial ||
    workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) !== target.workspaceKey
  )
    return null
  return { target, surface }
}

function attachmentReason(context?: CommandContext) {
  if (useWorkspaceStore.getState().activeWorkspaceRef.kind === 'remote')
    return '远程会话仅支持终端和选区'
  const resolved = resolveAndroid(context)
  if (!resolved?.target.available || !resolved.target.serial) return '未连接真机'
  return currentConversationReason()
}

async function attach(context: CommandContext | undefined, capture: boolean) {
  const resolved = resolveAndroid(context)
  const reason = attachmentReason(context)
  if (!resolved || reason) throw Error(reason || '设备已变化')
  const id = useAgentStore.getState().activeConversationId
  const frame = capture ? await window.cclinkStudio.android.screenshot() : undefined
  const images = frame
    ? await importAgentImageFiles([
        new File([Uint8Array.from(atob(frame.image), (c) => c.charCodeAt(0))], 'Android.png', {
          type: frame.mimeType,
        }),
      ])
    : undefined
  const store = useAgentStore.getState()
  if (
    id !== store.activeConversationId ||
    attachmentReason(context) ||
    resolveAndroid(context)?.surface !== resolved.surface
  )
    throw Error('设备或会话已切换，请重新挂载')
  if (images) {
    if (!images.attachments.length) throw Error(images.errors[0] || '未取得真机截图')
    if ((store.conversations[id].pendingImages?.length ?? 0) >= MAX_AGENT_IMAGES)
      throw Error('当前会话图片已满，请先移除一张')
    store.addPendingImages(images.attachments, id)
  } else {
    const { tabId, serial } = resolved.target
    await mountCurrentResource(
      {
        id: 'android:' + tabId,
        kind: 'android',
        label: 'Android 真机 · ' + serial,
        detail: '当前真机',
        ref: { type: 'android', tabId },
      },
      () => useAgentStore.getState().activeConversationId === id && !!resolveAndroid(context),
      id,
    )
  }
  useUIStore.getState().setAgentPanelMode('right', 'user')
  revealAgentChatAndFocus({ conversationId: id })
}

export function createAndroidContextCommands(): Command[] {
  return [
    ...[true, false].map(
      (capture): Command => ({
        id: capture ? 'android.captureFrame' : 'android.attachDevice',
        label: capture ? '抓当前真机帧发送到会话' : '挂载到会话',
        category: 'Android',
        contextOnly: true,
        enabled: (context) => {
          const reason = attachmentReason(context)
          return { enabled: !reason, reason }
        },
        action: (context) => attach(context, capture),
      }),
    ),
    {
      id: 'android.connectDisplay',
      label: '连接设备画面',
      category: 'Android',
      contextOnly: true,
      enabled: (context) => {
        const target = androidTarget(context)
        const resolved = resolveAndroid(context)
        return {
          enabled: Boolean(resolved && target?.available && !target.connected),
          reason: target?.connected
            ? '设备画面已连接'
            : target?.unavailableReason || 'Android 能力不可用',
        }
      },
      action: async (context) => {
        const resolved = resolveAndroid(context)
        if (!resolved?.target.available)
          throw new Error(resolved?.target.unavailableReason || 'Android 能力不可用')
        await resolved.surface.connect()
      },
    },
    {
      id: 'android.disconnectDisplay',
      label: '断开设备画面',
      category: 'Android',
      contextOnly: true,
      enabled: (context) => ({
        enabled: Boolean(resolveAndroid(context)?.target.connected),
        reason: '设备画面未连接',
      }),
      action: async (context) => {
        const resolved = resolveAndroid(context)
        if (!resolved?.target.connected) throw new Error('设备画面未连接')
        await resolved.surface.disconnect()
      },
    },
    {
      id: 'android.copyStatus',
      label: '复制设备状态',
      category: 'Android',
      contextOnly: true,
      risk: 'read',
      action: async (context) => {
        const target = androidTarget(context)
        if (!target) throw new Error('Android 目标已失效')
        const status = target.connected
          ? 'Android 真机画面已连接'
          : target.available
            ? 'Android 真机已连接，画面未连接'
            : target.unavailableReason || 'Android 能力不可用'
        await navigator.clipboard.writeText(status)
        useToastStore.getState().show('设备状态已复制', 'success')
      },
    },
    {
      id: 'android.openCapabilitySettings',
      label: '打开设备能力设置',
      category: 'Android',
      contextOnly: true,
      action: () =>
        useTabStore.getState().openTab({
          type: 'settings',
          title: 'Agent 能力',
          icon: '⚙️',
          settingsSection: 'agent-capabilities',
        }),
    },
  ]
}

export const androidMenuContributions: MenuContribution[] = [
  {
    id: 'android.frame',
    menuIcon: IconSend,
    targetKinds: ['android', 'tab'],
    when: (ctx) => !!androidTarget(ctx),
    hint: '仅本条消息',
    group: '00.session',
    order: 20,
    commandId: 'android.captureFrame',
  },
  {
    id: 'android.device',
    menuIcon: IconPin,
    targetKinds: ['android', 'tab'],
    when: (ctx) => !!androidTarget(ctx),
    hint: '每条消息都带',
    group: '00.session',
    order: 10,
    commandId: 'android.attachDevice',
  },
  {
    id: 'android.connect',
    targetKinds: ['android'],
    group: '10.connection',
    order: 10,
    commandId: 'android.connectDisplay',
  },
  {
    id: 'android.disconnect',
    targetKinds: ['android'],
    group: '10.connection',
    order: 20,
    commandId: 'android.disconnectDisplay',
  },
  {
    id: 'android.copy-status',
    targetKinds: ['android'],
    group: '20.diagnostics',
    order: 10,
    commandId: 'android.copyStatus',
  },
  {
    id: 'android.open-settings',
    targetKinds: ['android'],
    group: '20.diagnostics',
    order: 20,
    commandId: 'android.openCapabilitySettings',
  },
]
