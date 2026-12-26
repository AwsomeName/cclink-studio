// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentRuntimeModelCatalog } from '@shared/agent-model'
import { AgentComposerToolbarView, useComposerMenu } from './AgentComposerToolbar'
import type { AgentComposerModelControl } from './agent-model-picker'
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
          model={{
            runtimeKey: 'agy',
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel,
            onSetDefaultModel,
          }}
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
          model={{
            runtimeKey: 'agy',
            modelOverride: 'gemini-4-carbon-high',
            defaultRuntimeModels: {},
            activeRunModelId: 'gemini-4-neon-high',
            running: true,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          }}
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
          model={{
            runtimeKey: 'agy',
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          }}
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
          model={{
            runtimeKey: 'agy',
            modelOverride: 'retired-model-v1',
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          }}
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
          model={{
            runtimeKey: 'claude-code',
            catalogVersion: 'anthropic\0claude-sonnet-4-6\0https://api.anthropic.com',
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          }}
        />,
      )
    })

    // Switching to agy (catalogVersion: undefined) must NOT invalidate agy's cached catalog.
    await act(async () => {
      root.render(
        <ToolbarHarness
          model={{
            runtimeKey: 'agy',
            catalogVersion: undefined,
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          }}
        />,
      )
    })
    expect(useRuntimeModelStore.getState().catalogs.agy?.status).toBe('ready')
    expect(listModels).not.toHaveBeenCalled()

    // Switching back to claude-code with a changed catalogVersion invalidates only claude-code.
    await act(async () => {
      root.render(
        <ToolbarHarness
          model={{
            runtimeKey: 'claude-code',
            catalogVersion: 'glm\0glm-4-flash\0https://open.bigmodel.cn',
            modelOverride: undefined,
            defaultRuntimeModels: {},
            running: false,
            onSelectConversationModel: vi.fn(),
            onSetDefaultModel: vi.fn(),
          }}
        />,
      )
    })
    expect(useRuntimeModelStore.getState().catalogs['claude-code']).toBeUndefined()
    expect(useRuntimeModelStore.getState().catalogs.agy?.status).toBe('ready')
  })
})
