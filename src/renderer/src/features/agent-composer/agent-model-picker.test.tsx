// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentModelCatalog, AgentRuntimeModelCatalog } from '@shared/agent-model'
import { AgentComposerToolbarView, useComposerMenu } from './AgentComposerToolbar'
import { buildLocalModelControl, type AgentComposerModelControl } from './agent-model-picker'
import { useSettingsStore } from '../../stores/settings-store'
import {
  saveLocalModelDefault,
  codexHostModelCatalogKey,
  invalidateCodexHostModels,
  useRuntimeModelStore,
} from './runtime-model-store'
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

  const ready = (id: string): AgentModelCatalog => ({
    runtimeKey: 'codex',
    status: 'ready',
    fetchedAt: 1,
    defaultModelId: id,
    models: [{ id, displayName: id }],
  })
  const trigger = () =>
    container.querySelector<HTMLButtonElement>('[data-agent-action="modelPicker"]')!
  const picks = () => [...document.querySelectorAll<HTMLButtonElement>('.agent-model-picker-pick')]
  const control = (patch: Partial<AgentComposerModelControl> = {}): AgentComposerModelControl => ({
    catalogKey: 'remote',
    runtimeLabel: 'Mac · Codex',
    effectiveModelId: 'x',
    running: false,
    isExistingSession: true,
    canFollowToolDefault: 'when-default-known',
    loadCatalog: async () => ready('x'),
    onSelectConversationModel: vi.fn(),
    ...patch,
  })

  it('serializes local defaults across runtimes and recovers after a failed write', async () => {
    const initial = useSettingsStore.getState()
    const update = vi
      .fn<typeof initial.updateSettings>()
      .mockResolvedValueOnce(false)
      .mockImplementation(async (patch) => {
        useSettingsStore.setState({ settings: { ...initial.settings, ...patch } })
        return true
      })
    try {
      useSettingsStore.setState({ updateSettings: update })
      expect(await saveLocalModelDefault('codex', 'bad')).toBe(false)
      await Promise.all([saveLocalModelDefault('codex', 'x'), saveLocalModelDefault('agy', 'y')])
      expect(useSettingsStore.getState().settings.defaultRuntimeModels).toEqual({
        codex: 'x',
        agy: 'y',
      })
      await saveLocalModelDefault('codex', null)
      expect(useSettingsStore.getState().settings.defaultRuntimeModels).toEqual({ agy: 'y' })
    } finally {
      useSettingsStore.setState(initial, true)
    }
  })

  it('joins forced refreshes, discards superseded results and fences pending versions', async () => {
    const state = useRuntimeModelStore.getState
    const { load, syncCatalogVersion } = state()
    let done!: (result: AgentModelCatalog) => void
    const slow = vi.fn(
      () =>
        new Promise<AgentModelCatalog>((resolve) => {
          done = resolve
        }),
    )
    const fast = vi.fn(async () => ready('fresh'))
    syncCatalogVersion('k', '1')
    const old = load('k', slow)
    const same = load('k', slow)
    const fresh = load('k', fast, true)
    const forced = load('k', fast, true)
    await Promise.all([fresh, forced])
    done(ready('old'))
    expect(await Promise.all([old, same])).toEqual([null, null])
    expect(slow).toHaveBeenCalledTimes(1)
    expect(fast).toHaveBeenCalledTimes(1)
    expect(state().catalogs.k).toEqual(ready('fresh'))
    const pending = load('k', slow, true)
    const reader = load('k', fast)
    await Promise.resolve()
    syncCatalogVersion('k', '2')
    done(ready('expired'))
    expect(await Promise.all([pending, reader])).toEqual([null, null])
    expect(state().catalogs.k).toBeUndefined()
    expect(state().loading.k).toBeUndefined()
    await load('k', fast)
    syncCatalogVersion('k', undefined)
    expect(state().catalogs.k).toBeUndefined()
  })

  it('isolates Host cwd and invalidates ready and pending entries only on that machine', async () => {
    const ref = {
      kind: 'remote',
      transport: 'codexhost',
      workspaceId: 'w',
      endpointId: 'mac',
      path: '/a',
    } as const
    const first = codexHostModelCatalogKey(ref, 'codex')
    const second = codexHostModelCatalogKey({ ...ref, path: '/b' }, 'codex')
    const other = codexHostModelCatalogKey({ ...ref, endpointId: 'mac2' }, 'codex')
    expect(first).not.toBe(second)
    const { load } = useRuntimeModelStore.getState()
    await load(first, async () => ready('a'))
    await load(other, async () => ready('other'))
    const pending = load(second, async () => ready('b'))
    invalidateCodexHostModels('mac')
    await pending
    expect(useRuntimeModelStore.getState().catalogs).toEqual({ [other]: ready('other') })
  })

  it('settles a null refresh without spinning, then retries when reopened', async () => {
    const loadCatalog = vi
      .fn<() => Promise<AgentModelCatalog | null>>()
      .mockResolvedValueOnce(ready('old'))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(ready('new'))
    await act(async () => root.render(<ToolbarHarness model={control({ loadCatalog })} />))
    await act(async () => trigger().click())
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.agent-model-picker-refresh')!.click(),
    )
    expect(loadCatalog).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('目录暂不可用')
    expect(picks()).toHaveLength(0)
    await act(async () => trigger().click())
    await act(async () => trigger().click())
    expect(loadCatalog).toHaveBeenCalledTimes(3)
    expect(picks().at(-1)?.textContent).toContain('new')
  })

  it('checks only the known default, selects its concrete ID and restores keyboard focus', async () => {
    const select = vi.fn()
    await act(async () =>
      root.render(
        <ToolbarHarness
          model={control({
            onSelectConversationModel: select,
            running: true,
            runtimeLabel: 'Mac'.repeat(100),
          })}
        />,
      ),
    )
    await act(async () => trigger().click())
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
    expect(document.activeElement).toBe(document.querySelector('.agent-model-picker-surface'))
    expect(document.querySelector('.agent-model-picker-slot')?.getAttribute('title')).toBe(
      'Mac'.repeat(100),
    )
    expect(document.querySelectorAll('.agent-model-picker-row.selected')).toHaveLength(1)
    expect(picks()[0].closest('.selected')).toBeTruthy()
    expect(document.body.textContent).toContain('若主机拒绝切换')
    await act(async () => picks()[0].click())
    expect(select).toHaveBeenCalledWith('x')
    expect(document.activeElement).toBe(trigger())
  })

  it('disables existing-session switches only and never treats an unknown model as default', async () => {
    const model = control({
      effectiveModelId: null,
      loadCatalog: async () => ({ ...ready('x'), supportsLiveSwitch: false }),
    })
    await act(async () => root.render(<ToolbarHarness model={model} />))
    expect(trigger().textContent).toContain('模型未知')
    await act(async () => trigger().click())
    expect(picks()).toHaveLength(2)
    expect(picks().every((button) => button.disabled)).toBe(true)
    expect(document.querySelector('.agent-model-picker-row.selected')).toBeNull()
    await act(async () =>
      root.render(
        <ToolbarHarness
          model={{ ...model, isExistingSession: false, canFollowToolDefault: true }}
        />,
      ),
    )
    await act(async () => picks()[0].click())
    expect(model.onSelectConversationModel).toHaveBeenCalledWith(null)
  })

  it('guards double clicks, late receipts and errors across targets and menu lifetimes', async () => {
    let finish!: () => void
    const select = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve
          }),
      )
      .mockRejectedValueOnce(new Error('拒绝切换'))
      .mockReturnValueOnce(false)
    const render = (targetKey: string, disabled = false) =>
      act(async () =>
        root.render(
          <ToolbarHarness
            model={control({ targetKey, disabled, onSelectConversationModel: select })}
          />,
        ),
      )
    await render('a')
    await act(async () => trigger().click())
    await act(async () => {
      picks()[1].click()
      picks()[0].click()
    })
    expect(select).toHaveBeenCalledTimes(1)
    await render('b')
    expect(picks()).toHaveLength(0)
    await act(async () => trigger().click())
    await act(async () => finish())
    expect(picks()).toHaveLength(2)
    await act(async () => picks()[1].click())
    expect(document.querySelector('[role=alert]')?.textContent).toBe('拒绝切换')
    await act(async () => trigger().click())
    await act(async () => trigger().click())
    expect(document.querySelector('[role=alert]')).toBeNull()
    await act(async () => picks()[1].click())
    expect(picks()).toHaveLength(2)
    await render('b', true)
    expect(picks()).toHaveLength(0)
  })
})
