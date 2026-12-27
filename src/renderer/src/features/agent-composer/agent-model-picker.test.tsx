// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentModelCatalog, AgentRuntimeModelCatalog } from '@shared/agent-model'
import { AgentComposerToolbarView, useComposerMenu } from './AgentComposerToolbar'
import { buildLocalModelControl, type AgentComposerModelControl } from './agent-model-picker'
import { useRuntimeModelStore } from './runtime-model-store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function ToolbarHarness({ model }: { model: AgentComposerModelControl }) {
  const menu = useComposerMenu(null)
  return (
    <AgentComposerToolbarView
      menu={menu}
      runtime={{ label: '本机 agy', compactLabel: 'agy' }}
      model={model}
      loading={model.running}
      permissionMode="full"
      roles={[
        {
          roleId: 'default',
          version: 1,
          isLatest: true,
          createdAt: 0,
          contentHash: 'test-hash',
          label: '通用助手',
          description: '通用',
          icon: 'assistant',
          source: 'builtin',
          archived: false,
          goals: [],
          suitableFor: [],
          unsuitableFor: [],
          instructions: [],
          boundaries: [],
          examples: [],
          recommendedSkillRefs: [],
        },
      ]}
      roleRef={{ roleId: 'default', version: 1 }}
      sendButton={<button type="button">发送</button>}
    />
  )
}

describe('AgentModelPicker in AgentComposerToolbarView', () => {
  let container: HTMLDivElement
  let root: Root
  const listModels = vi.fn<() => Promise<AgentRuntimeModelCatalog>>()

  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn()
        disconnect = vi.fn()
      },
    )
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    useRuntimeModelStore.getState().invalidate()
    listModels.mockReset()
    ;(window as unknown as { cclinkStudio?: unknown }).cclinkStudio = {
      agent: { listModels },
    }
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('places the model button right after the role button and separates session pick from set-default', async () => {
    listModels.mockResolvedValue({
      runtimeKey: 'agy',
      status: 'ready',
      defaultModelId: 'gemini-4-neon-high',
      fetchedAt: Date.now(),
      models: [
        {
          id: 'gemini-4-neon-high',
          displayName: 'Gemini Neon (High)',
          group: 'Gemini 系列',
          pool: 'gemini',
        },
        {
          id: 'gemini-4-carbon-high',
          displayName: 'Gemini Carbon (High)',
          group: 'Gemini 系列',
          pool: 'gemini',
        },
      ],
    })
    const onSelectConversationModel = vi.fn()
    const onSetDefaultModel = vi.fn()

    await act(async () => {
      root.render(
        <ToolbarHarness
          model={buildLocalModelControl({
            runtimeKey: 'agy',
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel,
            onSetDefaultModel,
          })}
        />,
      )
    })

    const actions = Array.from(container.querySelectorAll('[data-agent-action]')).map((el) =>
      el.getAttribute('data-agent-action'),
    )
    expect(actions.indexOf('modelPicker')).toBe(actions.indexOf('role') + 1)

    const trigger = container.querySelector<HTMLButtonElement>('[data-agent-action="modelPicker"]')!
    expect(trigger.textContent).toContain('默认模型')

    await act(async () => {
      trigger.click()
    })
    expect(listModels).toHaveBeenCalledWith('agy', undefined)

    const pickCarbon = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.agent-model-picker-pick'),
    ).find((btn) => btn.textContent?.includes('Gemini Carbon (High)'))!
    expect(pickCarbon).toBeTruthy()
    await act(async () => {
      pickCarbon.click()
    })
    expect(onSelectConversationModel).toHaveBeenCalledWith('gemini-4-carbon-high')
    expect(onSetDefaultModel).not.toHaveBeenCalled()

    // Re-open and click "设为默认" on Carbon
    await act(async () => {
      trigger.click()
    })
    const carbonRow = Array.from(document.querySelectorAll('.agent-model-picker-row')).find((row) =>
      row.textContent?.includes('Gemini Carbon (High)'),
    )!
    const setDefaultBtn = carbonRow.querySelector<HTMLButtonElement>(
      '.agent-model-picker-set-default',
    )!
    await act(async () => {
      setDefaultBtn.click()
    })
    expect(onSetDefaultModel).toHaveBeenCalledWith('agy', 'gemini-4-carbon-high')
  })

  it('shows next-turn indicator when model changes while a run is active', async () => {
    useRuntimeModelStore.setState({
      catalogs: {
        agy: {
          runtimeKey: 'agy',
          status: 'ready',
          fetchedAt: Date.now(),
          models: [
            { id: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' },
            { id: 'gemini-4-carbon-high', displayName: 'Gemini Carbon (High)' },
          ],
        },
      },
    })

    await act(async () => {
      root.render(
        <ToolbarHarness
          model={buildLocalModelControl({
            runtimeKey: 'agy',
            modelOverride: 'gemini-4-carbon-high',
            defaultRuntimeModels: {},
            activeRunModelId: 'gemini-4-neon-high',
            running: true,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          })}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('[data-agent-action="modelPicker"]')!
    expect(trigger.textContent).toContain('下轮 · Carbon High')
    expect(trigger.classList.contains('is-next-turn')).toBe(true)
  })

  it('automatically retries loading when reopened after a failed probe', async () => {
    listModels
      .mockResolvedValueOnce({
        runtimeKey: 'agy',
        status: 'failed',
        models: [],
        error: '未登录',
        fetchedAt: Date.now(),
      })
      .mockResolvedValueOnce({
        runtimeKey: 'agy',
        status: 'ready',
        models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' }],
        fetchedAt: Date.now(),
      })

    await act(async () => {
      root.render(
        <ToolbarHarness
          model={buildLocalModelControl({
            runtimeKey: 'agy',
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          })}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('[data-agent-action="modelPicker"]')!
    await act(async () => trigger.click())
    expect(listModels).toHaveBeenCalledTimes(1)
    await act(async () => trigger.click()) // close
    await act(async () => trigger.click()) // reopen -> should auto-retry
    expect(listModels).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('Gemini Neon (High)')
  })

  it('displays an explicit selected row when the active model is absent from the live catalog', async () => {
    useRuntimeModelStore.setState({
      catalogs: {
        agy: {
          runtimeKey: 'agy',
          status: 'ready',
          fetchedAt: Date.now(),
          models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' }],
        },
      },
    })

    await act(async () => {
      root.render(
        <ToolbarHarness
          model={buildLocalModelControl({
            runtimeKey: 'agy',
            modelOverride: 'retired-model-v1',
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          })}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('[data-agent-action="modelPicker"]')!
    await act(async () => trigger.click())
    expect(document.body.textContent).toContain('retired-model-v1')
    expect(document.body.textContent).toContain('不在当前可用目录中')
  })

  it('preserves agy cache when switching from claude-code and only invalidates claude-code when its catalogVersion changes', async () => {
    useRuntimeModelStore.setState({
      catalogs: {
        agy: {
          runtimeKey: 'agy',
          status: 'ready',
          fetchedAt: Date.now(),
          models: [{ id: 'gemini-4-neon-high', displayName: 'Gemini Neon (High)' }],
        },
        'claude-code': {
          runtimeKey: 'claude-code',
          status: 'ready',
          fetchedAt: Date.now(),
          models: [{ id: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6' }],
        },
      },
    })

    await act(async () => {
      root.render(
        <ToolbarHarness
          model={buildLocalModelControl({
            runtimeKey: 'claude-code',
            catalogVersion: 'anthropic\0claude-sonnet-4-6\0https://api.anthropic.com',
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          })}
        />,
      )
    })

    // Switching to agy (catalogVersion: undefined) must NOT invalidate agy's cached catalog.
    await act(async () => {
      root.render(
        <ToolbarHarness
          model={buildLocalModelControl({
            runtimeKey: 'agy',
            catalogVersion: undefined,
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          })}
        />,
      )
    })
    expect(useRuntimeModelStore.getState().catalogs.agy?.status).toBe('ready')
    expect(listModels).not.toHaveBeenCalled()

    // Switching back to claude-code with a changed catalogVersion invalidates only claude-code.
    await act(async () => {
      root.render(
        <ToolbarHarness
          model={buildLocalModelControl({
            runtimeKey: 'claude-code',
            catalogVersion: 'glm\0glm-4-flash\0https://open.bigmodel.cn',
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          })}
        />,
      )
    })
    expect(useRuntimeModelStore.getState().catalogs['claude-code']).toBeUndefined()
    expect(useRuntimeModelStore.getState().catalogs.agy?.status).toBe('ready')
  })

  it('reuses the same picker for remote CodexHost runtimes without local IPC or set-default controls', async () => {
    const loadRemoteCatalog = vi.fn<() => Promise<AgentModelCatalog>>().mockResolvedValue({
      runtimeKey: 'antigravity',
      status: 'ready',
      defaultModelId: 'gemini-4-neon',
      supportsLiveSwitch: true,
      fetchedAt: Date.now(),
      models: [
        {
          id: 'gemini-4-neon',
          displayName: 'Gemini Neon (High)',
          group: 'Gemini 系列',
          pool: 'gemini',
          isDefault: true,
        },
        {
          id: 'claude-sonnet-4-6',
          displayName: 'Claude Sonnet 4.6',
          group: 'Claude / GPT 系列',
          pool: 'claude-gpt',
        },
      ],
    })
    const onSelect = vi.fn().mockResolvedValue(true)

    await act(async () => {
      root.render(
        <ToolbarHarness
          model={{
            catalogKey: 'codexhost:mac-pro:antigravity',
            runtimeLabel: '副Mac-Pro · agy',
            loadCatalog: loadRemoteCatalog,
            effectiveModelId: 'gemini-4-neon',
            effectiveModelLabel: 'Gemini Neon (High)',
            running: false,
            canFollowToolDefault: 'when-default-known',
            isExistingSession: true,
            footerNote: '不修改远端 CLI 默认配置',
            onSelectConversationModel: onSelect,
          }}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('[data-agent-action="modelPicker"]')!
    // Displays resolved remote label immediately without triggering a local agent IPC call.
    expect(trigger.textContent).toContain('Neon High')
    expect(listModels).not.toHaveBeenCalled()

    await act(async () => trigger.click())
    expect(loadRemoteCatalog).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('副Mac-Pro · agy')
    expect(document.body.textContent).toContain('仅作用于当前远端会话')
    expect(document.querySelectorAll('.agent-model-picker-set-default')).toHaveLength(0)

    const pickClaude = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.agent-model-picker-pick'),
    ).find((btn) => btn.textContent?.includes('Claude Sonnet 4.6'))!
    await act(async () => pickClaude.click())
    expect(onSelect).toHaveBeenCalledWith('claude-sonnet-4-6')
  })

  it('keeps the popover open and surfaces switch errors when remote model switching fails', async () => {
    useRuntimeModelStore.setState({
      catalogs: {
        'codexhost:mac-pro:codex': {
          runtimeKey: 'codex',
          status: 'ready',
          fetchedAt: Date.now(),
          supportsLiveSwitch: true,
          models: [{ id: 'gpt-5.4', displayName: 'GPT-5.4' }],
        },
      },
    })
    const onSelect = vi.fn().mockResolvedValue(false)

    await act(async () => {
      root.render(
        <ToolbarHarness
          model={{
            catalogKey: 'codexhost:mac-pro:codex',
            runtimeLabel: '副Mac-Pro · Codex',
            loadCatalog: vi.fn(),
            effectiveModelId: 'gpt-5.3',
            running: false,
            isExistingSession: true,
            switchError: '远端当前正在生成回复，请待本轮结束后再切换模型',
            onSelectConversationModel: onSelect,
          }}
        />,
      )
    })

    const trigger = container.querySelector<HTMLButtonElement>('[data-agent-action="modelPicker"]')!
    await act(async () => trigger.click())
    expect(document.body.textContent).toContain('远端当前正在生成回复，请待本轮结束后再切换模型')

    const pickGpt = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.agent-model-picker-pick'),
    ).find((btn) => btn.textContent?.includes('GPT-5.4'))!
    await act(async () => pickGpt.click())
    expect(onSelect).toHaveBeenCalledWith('gpt-5.4')
    // Returning false keeps the dialog open so the user sees the error banner.
    expect(document.querySelector('.agent-model-picker-surface')).not.toBeNull()
  })
})
