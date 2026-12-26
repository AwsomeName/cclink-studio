// @vitest-environment jsdom
import React, { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryReply, MemoryRequest, MemoryView } from '@shared/personal-memory'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { isCommandBlockedBySettings } from '../shortcuts/use-shortcut-router'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { PersonalMemoryPanel } from './PersonalMemoryPanel'
import { refreshMemoryPendingBadge, useMemoryLink } from './MemoryProposal'

function sampleView(overrides: Partial<MemoryView> = {}): MemoryView {
  const folderId = '11111111-1111-4111-8111-111111111111'
  const noteId = '22222222-2222-4222-8222-222222222222'
  return {
    format: 1,
    revision: 3,
    folders: [{ id: folderId, name: '未分类', search: false, github: false, cloudflare: false }],
    entries: [
      {
        id: noteId,
        folder: folderId,
        title: '周报先写结论',
        text: '先给结论再列阻塞项',
        enabled: true,
        inject: false,
        workspace: null,
        agent: null,
        version: 1,
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
        source: '手写',
      },
    ],
    uses: [],
    github: { copies: [], pending: [], attempts: [] },
    cloudflare: { copies: [], pending: [], attempts: [] },
    branch: 'studio-memory-0123456789abcdef',
    running: [],
    workspaces: [],
    ...overrides,
  }
}

describe('PersonalMemoryPanel standalone entry', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null
  const memoryMock = vi.fn<(input: MemoryRequest) => Promise<MemoryReply>>()

  beforeEach(() => {
    vi.stubGlobal('React', React)
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '')
    }
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open')
    }
    memoryMock.mockReset()
    memoryMock.mockResolvedValue({ view: sampleView() })
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      personalApp: { memory: memoryMock },
    }
    useAppPageStore.setState(useAppPageStore.getInitialState(), true)
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
    useFixedSpacesStore.setState(useFixedSpacesStore.getInitialState(), true)
    useMemoryLink.setState({ id: undefined, pendingCount: 0 })

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    vi.unstubAllGlobals()
    container?.remove()
    container = null
  })

  it('opens symmetrically without personal space, configures independent GitHub repo, and closes on Escape', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/work/air-app') })
    useAppPageStore.getState().openMemory()
    expect(useAppPageStore.getState().page).toBe('memory')

    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })

    expect(container!.textContent).toContain('个人记忆 / 全部记忆')
    expect(container!.textContent).toContain('← 返回 air-app')
    expect(container!.textContent).toContain('周报先写结论')

    // Open sync management modal and save an independent GitHub repository
    const syncBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('同步管理'),
    )!
    await act(async () => syncBtn.click())

    const repoInput = container!.querySelector<HTMLInputElement>(
      'input[aria-label="GitHub 私有仓库"]',
    )!
    expect(repoInput).toBeTruthy()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(repoInput, 'alice/private-memory')
      repoInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const saveRepoBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('保存仓库'),
    )!
    await act(async () => saveRepoBtn.click())

    expect(memoryMock).toHaveBeenCalledWith({
      op: 'githubRepo',
      revision: 3,
      repository: 'alice/private-memory',
    })

    // While dialog is open, Escape must NOT close the whole memory view
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(useAppPageStore.getState().page).toBe('memory')

    // Close dialog, then Escape returns to workbench
    const closeBtn = container!.querySelector<HTMLButtonElement>('dialog .pm-close')!
    await act(async () => closeBtn.click())
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(useAppPageStore.getState().page).toBe('workbench')

    // Pending badge helper updates immediately when a folder has unsynced items
    const pendingView = sampleView({
      folders: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: '未分类',
          search: false,
          github: true,
          cloudflare: false,
        },
      ],
    })
    memoryMock.mockResolvedValueOnce({ view: pendingView })
    await act(async () => {
      refreshMemoryPendingBadge()
      await Promise.resolve()
    })
    expect(useMemoryLink.getState().pendingCount).toBe(1)
  })

  it('hides stale github destination when unconfigured and routes to GitHub connection settings', async () => {
    memoryMock.mockResolvedValue({
      view: sampleView({
        repository: undefined,
        github: { destination: 'alice/stale-repo', copies: [], pending: [], attempts: [] },
      }),
    })
    useAppPageStore.getState().openMemory()

    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })

    expect(container!.textContent).not.toContain('alice/stale-repo')

    const syncBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('同步管理'),
    )!
    await act(async () => syncBtn.click())

    const connectBtn = Array.from(container!.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('配置 GitHub 连接'),
    )!
    await act(async () => connectBtn.click())

    expect(useAppPageStore.getState().page).toBe('settings')
    expect(useAppPageStore.getState().settingsSection).toBe('connections:github')
  })

  it('ignores Escape during IME composition or inside the right-side agent chat shell', async () => {
    useAppPageStore.getState().openMemory()
    await act(async () => {
      root!.render(createElement(PersonalMemoryPanel, { sidebarVisible: true, sidebarWidth: 240 }))
    })

    // IME composition Escape must not close memory view
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }),
      )
    })
    expect(useAppPageStore.getState().page).toBe('memory')

    // Escape dispatched inside right-side agent chat shell must not close memory view
    const chatShell = document.createElement('div')
    chatShell.className = 'agent-side-shell'
    const chatInput = document.createElement('textarea')
    chatShell.appendChild(chatInput)
    document.body.appendChild(chatShell)
    try {
      await act(async () => {
        chatInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(useAppPageStore.getState().page).toBe('memory')
      // Hidden workbench tab shortcuts are blocked in memory view while right-side chat shortcuts stay active
      expect(isCommandBlockedBySettings('workbench.closeTab')).toBe(true)
      expect(isCommandBlockedBySettings('workbench.toggleSidebar')).toBe(false)
      expect(isCommandBlockedBySettings('workbench.toggleAgentPanel')).toBe(false)
      expect(isCommandBlockedBySettings('agent.supplement', 'agent')).toBe(false)
    } finally {
      chatShell.remove()
    }
  })
})
