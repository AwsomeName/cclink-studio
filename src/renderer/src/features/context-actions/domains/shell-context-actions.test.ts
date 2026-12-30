import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixedSpaces } from '@shared/ipc/workspace-state'
import { useFsStore } from '../../../stores/fs-store'
import { useUIStore } from '../../../stores/ui-store'
import { useTabStore } from '../../../stores/tab-store'
import { useAppPageStore } from '../../../stores/app-page-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { createShellContextCommands } from './shell-context-actions'

const companyPath = '/workspace/fixed-company'

afterEach(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  useUIStore.setState(useUIStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/workspace/activity-test'))
})

describe('shell context commands', () => {
  it.each([
    'company-workspace',
    'files',
    'terminal',
    'operations',
    'data-sources',
    'company-accounts',
    'cclink',
    'promotion-assets',
    'promotion-topics',
    'promotion-writing',
    'promotion-publish',
    'scheduled-tasks',
    'video-creation',
    'production',
  ])('opens the valid %s activity idempotently', async (activityId) => {
    const isCompanyActivity =
      activityId === 'company-accounts' || activityId === 'company-workspace'
    if (isCompanyActivity) {
      const spaces: FixedSpaces = {
        version: 1,
        personal: null,
        company: { projectId: 'company-id', workspacePath: companyPath },
        legacyDefaultPath: '/workspace/legacy-default',
      }
      vi.stubGlobal('window', {
        cclinkStudio: {
          workspaceState: {
            getFixedSpaces: async () => spaces,
            resolveFixedSpace: async () => ({ success: true, workspacePath: companyPath }),
          },
        },
      })
    }
    const command = createShellContextCommands().find((item) => item.id === 'activity.open')!
    const context = {
      source: 'context-menu' as const,
      target: { kind: 'activity' as const, activityId },
    }
    const { openRecentWorkspace: originalOpen, workspacePath } = useFsStore.getState()
    if (isCompanyActivity) {
      useFsStore.setState({
        openRecentWorkspace: async (path) => {
          useFsStore.setState({ workspacePath: path })
          useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef(path))
          return true
        },
      })
    }
    if (activityId === 'promotion-assets')
      useUIStore.setState({ agentPanelMode: 'hidden', agentContentMode: 'list' })
    try {
      await command.action(context)
      await command.action(context)
    } finally {
      useFsStore.setState({ openRecentWorkspace: originalOpen, workspacePath })
    }
    if (activityId === 'promotion-assets') {
      expect(useTabStore.getState().tabs).toHaveLength(1)
      expect(useTabStore.getState().getActiveTab()?.promotionStage).toBe('assets')
      expect(useUIStore.getState()).toMatchObject({
        agentPanelMode: 'right',
        agentContentMode: 'chat',
      })
    }
    // 会话列表只在左侧（2026-12-04）：「会话」和其他入口一样打开左侧侧栏。
    expect(useUIStore.getState()).toMatchObject({
      activePanel: isCompanyActivity ? 'company-workspace' : activityId,
      sidebarVisible: true,
    })
    if (isCompanyActivity) {
      expect(useTabStore.getState().getActiveTab()).toMatchObject({
        type: activityId,
        workspaceRef: localWorkspaceRef(companyPath),
      })
      expect(useTabStore.getState().tabs.filter((tab) => tab.type === activityId)).toHaveLength(1)
    }
  })

  it.each([
    ['handoffs', '打开交办'],
    ['project-bot', '打开项目 Bot'],
  ])('names the %s entry as the sidebar does', (activityId, label) => {
    const command = createShellContextCommands().find((item) => item.id === 'activity.open')!
    expect(
      command.contextLabel?.({ source: 'context-menu', target: { kind: 'activity', activityId } }),
    ).toBe(label)
  })

  it('opens settings without adding an activity and rejects unknown and inherited keys', async () => {
    const command = createShellContextCommands().find((item) => item.id === 'activity.open')!
    await command.action({
      source: 'context-menu',
      target: { kind: 'activity', activityId: 'settings' },
    })
    expect(useAppPageStore.getState().page).toBe('settings')
    expect(useTabStore.getState().tabs.some((tab) => tab.type === 'settings')).toBe(false)
    expect(useUIStore.getState()).toMatchObject({
      activePanel: 'workspace-home',
      sidebarVisible: false,
    })
    for (const activityId of ['unknown', 'toString'])
      expect(() =>
        command.action({ source: 'context-menu', target: { kind: 'activity', activityId } }),
      ).toThrow('活动入口不可用')
  })
  it('opens an activity without toggling an already hidden sidebar back off', async () => {
    useUIStore.setState({ activePanel: 'files', sidebarVisible: false })
    const command = createShellContextCommands().find((item) => item.id === 'activity.open')!

    await command.action({
      source: 'context-menu',
      target: { kind: 'activity', activityId: 'browser' },
    })

    expect(useUIStore.getState()).toMatchObject({
      activePanel: 'browser',
      sidebarVisible: true,
    })
  })

  it.each([
    ['video-creation', 'video-creation'],
    ['production', 'production'],
  ] as const)('opens the separated %s activity', async (activityId, activePanel) => {
    const command = createShellContextCommands().find((item) => item.id === 'activity.open')!

    await command.action({
      source: 'context-menu',
      target: { kind: 'activity', activityId },
    })

    expect(useUIStore.getState()).toMatchObject({ activePanel, sidebarVisible: true })
  })

  it.each([
    ['general', false, 400],
    ['electronics', false, 400],
    ['general', true, 250],
    ['company', false, 250],
    ['diary', false, 250],
  ] as const)(
    'resets sidebar for %s (custom homepage %s) without touching the Agent width',
    async (type, customSpace, expected) => {
      useWorkspaceStore.setState({
        settingsSnapshot: {
          workspacePath: '/workspace/activity-test',
          settings: { version: 1, name: '测试', type },
          customSpace,
          revision: null,
          status: 'saved',
        },
      })
      useAppPageStore.getState().showWorkbench()
      useUIStore.setState({ sidebarWidth: 420, agentPanelWidth: 520, sidebarVisible: true })
      const commands = createShellContextCommands()
      const reset = commands.find((item) => item.id === 'layout.resetSize')!
      const hide = commands.find((item) => item.id === 'layout.hideRegion')!
      const context = {
        source: 'context-menu' as const,
        target: { kind: 'layout' as const, workspaceKey: null, area: 'sidebar' as const },
      }

      await reset.action(context)
      await hide.action(context)

      expect(useUIStore.getState()).toMatchObject({
        sidebarWidth: expected,
        agentPanelWidth: 520,
        sidebarVisible: false,
      })
    },
  )
})

it('toggles the browser panel while preserving an open page', async () => {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  useTabStore.getState().openTab({ type: 'browser', title: '网页', icon: '', workspaceRef: ref })
  const original = useTabStore.getState().activeTabId
  const command = createShellContextCommands().find((item) => item.id === 'activity.open')!
  const context = {
    source: 'context-menu' as const,
    target: { kind: 'activity' as const, activityId: 'browser' },
  }
  await command.action(context)
  expect(useUIStore.getState()).toMatchObject({ activePanel: 'browser', agentPanelMode: 'right' })
  await command.action(context)
  expect(useUIStore.getState().activePanel).toBe('workspace-home')
  expect(useTabStore.getState().activeTabId).toBe(original)
})

it('opens one webpage across repeated clicks while the first profile is pending', async () => {
  let release!: () => void
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  const beginDraft = vi.fn(async () => {
    await pending
    return { success: true, data: { draftId: 'pending', browserProfileId: 'profile' } }
  })
  vi.stubGlobal('window', { cclinkStudio: { webResources: { beginDraft } } })
  const command = createShellContextCommands().find((item) => item.id === 'activity.open')!
  const context = {
    source: 'context-menu' as const,
    target: { kind: 'activity' as const, activityId: 'browser' },
  }
  const first = command.action(context)
  await command.action(context)
  expect(useUIStore.getState().activePanel).toBe('workspace-home')
  await command.action(context)
  expect(useUIStore.getState().activePanel).toBe('browser')
  release()
  await first
  expect(beginDraft).toHaveBeenCalledTimes(1)
  expect(useTabStore.getState().tabs.filter((tab) => tab.type === 'browser')).toHaveLength(1)
})
