import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  compactRuntimeModelLabel,
  LOCAL_MODEL_RUNTIME_LABELS,
  resolveEffectiveRuntimeModel,
  type AgentModelCatalog,
  type AgentRuntimeModelOption,
  type DefaultRuntimeModels,
  type LocalModelRuntimeKey,
} from '@shared/agent-model'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { IconCheck, IconChevronDown, IconRefresh } from '../../components/common/Icons'
import { agyPoolSummary } from '../runtime-quota/quota-view'
import type { ComputeSlotBoard } from '@shared/compute-slots'
import {
  loadLocalRuntimeModels,
  localModelCatalogKey,
  useRuntimeModelStore,
} from './runtime-model-store'
import './model-picker.css'

export interface AgentModelPoolBadges {
  gemini?: { text: string; tone: string } | null
  claudeGpt?: { text: string; tone: string } | null
}

/**
 * Transport-agnostic model control contract shared by local and remote Agent composers.
 * Callers only supply their own catalog loader, current effective model, and selection handler.
 */
export interface AgentComposerModelControl {
  /** Cache key for the shared model catalog store (e.g. `agy`, `codexhost:<machine>:<harness>`). */
  catalogKey: string
  /** Menu lifetime, independent of the shared catalog cache. */
  targetKey?: string
  /** Display label for the current runtime/slot shown in the popover header. */
  runtimeLabel: string
  /** Loads the real model catalog from the underlying runtime (local IPC or remote host). */
  loadCatalog(force?: boolean): Promise<AgentModelCatalog | null>
  /** Currently effective model ID for this conversation (`null` = follow tool default). */
  effectiveModelId: string | null
  /** Optional resolved label from backend before/without catalog matching. */
  effectiveModelLabel?: string | null
  /** Optional persisted Studio default model ID for new conversations (when defaults are supported). */
  defaultModelId?: string | null
  /** Optional fingerprint (e.g. Studio Key provider/model) whose change invalidates cached models. */
  catalogVersion?: string
  /** Effective model currently running in this conversation, when active. */
  activeRunModelId?: string | null
  /** Optional quota pool badges for grouped runtimes (e.g. agy). */
  poolBadges?: AgentModelPoolBadges | null
  running: boolean
  /** Whether selecting "跟随工具默认" is supported (`when-default-known` shows it once catalog reports defaultModelId). Defaults to true. */
  canFollowToolDefault?: boolean | 'when-default-known'
  /** When true, picking a model in an existing session requires `catalog.supportsLiveSwitch !== false`. */
  isExistingSession?: boolean
  /** Optional transient switching state (e.g. remote host round-trip). */
  switching?: boolean
  /** Optional error returned by a recent model switch attempt. */
  switchError?: string | null
  disabled?: boolean
  disabledReason?: string
  /** Footer note explaining scope (defaults to `不修改 CLI 自身配置`). */
  footerNote?: string
  onSelectConversationModel(modelId: string | null): void | boolean | Promise<void | boolean>
  /** When provided, enables "设为默认" controls for new conversations. */
  onSetDefaultModel?: (modelId: string | null) => void
}

/** Builds the shared AgentComposerModelControl for a local Studio runtime. */
export function buildLocalModelControl(params: {
  runtimeKey: LocalModelRuntimeKey
  targetKey?: string
  modelOverride?: string | null
  defaultRuntimeModels: DefaultRuntimeModels
  catalogVersion?: string
  activeRunModelId?: string | null
  running: boolean
  disabled?: boolean
  disabledReason?: string
  quotaBoard?: ComputeSlotBoard | null
  onSelectConversationModel(modelId: string | null): void
  onSetDefaultModel(runtimeKey: LocalModelRuntimeKey, modelId: string | null): void
}): AgentComposerModelControl {
  const {
    runtimeKey,
    modelOverride,
    defaultRuntimeModels,
    catalogVersion,
    activeRunModelId,
    running,
    disabled,
    disabledReason,
    quotaBoard,
    onSelectConversationModel,
    onSetDefaultModel,
  } = params
  const defaultModelId = defaultRuntimeModels[runtimeKey] ?? null
  const effectiveModelId = resolveEffectiveRuntimeModel(
    modelOverride,
    defaultRuntimeModels,
    runtimeKey,
  )
  const agyPools =
    runtimeKey === 'agy' && quotaBoard ? agyPoolSummary(quotaBoard, Date.now()) : null
  const poolBadges: AgentModelPoolBadges | null = agyPools
    ? {
        gemini: agyPools.gemini
          ? { text: agyPools.gemini.text, tone: agyPools.gemini.level }
          : null,
        claudeGpt: agyPools.claudeGpt
          ? { text: agyPools.claudeGpt.text, tone: agyPools.claudeGpt.level }
          : null,
      }
    : null

  return {
    catalogKey: localModelCatalogKey(runtimeKey),
    targetKey: params.targetKey,
    runtimeLabel: LOCAL_MODEL_RUNTIME_LABELS[runtimeKey],
    loadCatalog: (force) => loadLocalRuntimeModels(runtimeKey, force),
    effectiveModelId,
    defaultModelId,
    catalogVersion,
    activeRunModelId,
    poolBadges,
    running,
    canFollowToolDefault: true,
    disabled,
    disabledReason,
    footerNote: '不修改 CLI 自身配置',
    onSelectConversationModel,
    onSetDefaultModel: (modelId) => onSetDefaultModel(runtimeKey, modelId),
  }
}

export function AgentModelPicker({
  control,
  open,
  onOpenChange,
}: {
  control: AgentComposerModelControl
  open: boolean
  onOpenChange: (open: boolean) => void
}): ReactElement {
  const {
    catalogKey,
    targetKey,
    runtimeLabel,
    loadCatalog: fetchCatalog,
    effectiveModelId,
    effectiveModelLabel,
    defaultModelId,
    catalogVersion,
    activeRunModelId,
    poolBadges,
    running,
    canFollowToolDefault = true,
    isExistingSession = false,
    switching = false,
    switchError,
    disabled,
    disabledReason,
    footerNote = '不修改 CLI 自身配置',
    onSelectConversationModel,
    onSetDefaultModel,
  } = control
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const [search, setSearch] = useState('')
  const [selectionError, setSelectionError] = useState<string | null>(null)
  const selection = useRef<symbol | null>(null)
  const scope = JSON.stringify([catalogKey, targetKey, catalogVersion])
  const previousScope = useRef(scope)
  useLayoutEffect(() => {
    if (open && (disabled || previousScope.current !== scope)) onOpenChange(false)
    previousScope.current = scope
  }, [disabled, onOpenChange, open, scope])

  useLayoutEffect(() => {
    setSearch('')
    setSelectionError(null)
    return () => {
      selection.current = null
    }
  }, [open, scope])

  const catalog = useRuntimeModelStore((state) => state.catalogs[catalogKey])
  const loading = useRuntimeModelStore((state) => Boolean(state.loading[catalogKey]))
  const loadCatalog = useRuntimeModelStore((state) => state.load)
  const syncCatalogVersion = useRuntimeModelStore((state) => state.syncCatalogVersion)

  useEffect(() => {
    syncCatalogVersion(catalogKey, catalogVersion)
  }, [catalogKey, catalogVersion, syncCatalogVersion])

  const prevActiveKeyRef = useRef<string | null>(null)
  // Fetch lazily when menu opens (or runtime changes while open), auto-retrying after earlier failures.
  useEffect(() => {
    if (disabled) {
      prevActiveKeyRef.current = null
      return
    }
    const activeKey = open ? catalogKey : null
    const justEntered = activeKey !== null && prevActiveKeyRef.current !== activeKey
    prevActiveKeyRef.current = activeKey
    if (justEntered && catalog?.status !== 'ready' && !loading) {
      void loadCatalog(catalogKey, fetchCatalog)
      return
    }
    if ((open || (effectiveModelId && !effectiveModelLabel)) && !catalog && !loading) {
      void loadCatalog(catalogKey, fetchCatalog)
    }
  }, [
    open,
    disabled,
    effectiveModelId,
    effectiveModelLabel,
    catalog,
    loading,
    loadCatalog,
    catalogKey,
    fetchCatalog,
  ])

  const selectedOption = useMemo(
    () => catalog?.models.find((item) => item.id === effectiveModelId) ?? null,
    [catalog, effectiveModelId],
  )
  const defaultOption = useMemo(
    () => catalog?.models.find((item) => item.id === defaultModelId) ?? null,
    [catalog, defaultModelId],
  )
  const toolDefaultOption = useMemo(
    () =>
      catalog?.models.find((item) => item.isDefault || item.id === catalog.defaultModelId) ?? null,
    [catalog],
  )

  const liveSwitchUnsupported = isExistingSession && catalog?.supportsLiveSwitch === false
  const showFollowToolDefault =
    canFollowToolDefault === 'when-default-known'
      ? Boolean(catalog?.defaultModelId)
      : canFollowToolDefault
  const useKnownDefault = canFollowToolDefault === 'when-default-known'
  const followSelected = useKnownDefault
    ? Boolean(effectiveModelId && effectiveModelId === catalog?.defaultModelId)
    : effectiveModelId === null
  const supportsDefaults = Boolean(onSetDefaultModel)
  const isPendingNextTurn =
    running && activeRunModelId !== undefined && (activeRunModelId ?? null) !== effectiveModelId
  const displaySource = selectedOption ?? (effectiveModelLabel || effectiveModelId)
  const shortLabel = displaySource
    ? compactRuntimeModelLabel(displaySource)
    : isExistingSession
      ? '模型未知'
      : '默认模型'
  const buttonLabel = switching
    ? `切换中…`
    : isPendingNextTurn
      ? `下轮 · ${shortLabel}`
      : shortLabel
  const matchesDefault = Boolean(
    supportsDefaults && effectiveModelId && effectiveModelId === defaultModelId,
  )

  const groups = useMemo(() => {
    const models = catalog?.models ?? []
    const query = search.trim().toLowerCase()
    const filtered = query
      ? models.filter(
          (item) =>
            item.displayName.toLowerCase().includes(query) ||
            item.id.toLowerCase().includes(query) ||
            (item.description?.toLowerCase().includes(query) ?? false),
        )
      : models
    const grouped = new Map<
      string,
      { title: string; pool?: 'gemini' | 'claude-gpt'; items: AgentRuntimeModelOption[] }
    >()
    for (const item of filtered) {
      const title = item.group ?? '可用模型'
      const bucket = grouped.get(title)
      if (bucket) bucket.items.push(item)
      else grouped.set(title, { title, pool: item.pool, items: [item] })
    }
    return [...grouped.values()]
  }, [catalog, search])

  const poolBadge = (pool?: 'gemini' | 'claude-gpt'): { text: string; tone: string } | null => {
    if (!poolBadges || !pool) return null
    return (pool === 'gemini' ? poolBadges.gemini : poolBadges.claudeGpt) ?? null
  }

  const closeAndFocus = () => {
    onOpenChange(false)
    triggerRef.current?.focus({ preventScroll: true })
  }
  const pickModel = async (modelId: string | null) => {
    if (disabled || switching || liveSwitchUnsupported || selection.current) return
    const request = Symbol()
    selection.current = request
    setSelectionError(null)
    try {
      const result = await onSelectConversationModel(modelId)
      if (selection.current === request && result !== false) closeAndFocus()
    } catch (error) {
      if (selection.current === request)
        setSelectionError(error instanceof Error ? error.message : String(error))
    } finally {
      if (selection.current === request) selection.current = null
    }
  }

  return (
    <div className="agent-composer-menu-wrap" ref={anchorRef}>
      <button
        ref={triggerRef}
        type="button"
        className={[
          'agent-mode-btn',
          'agent-model-picker-btn',
          followSelected && showFollowToolDefault ? 'is-follow-default' : '',
          isPendingNextTurn ? 'is-next-turn' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        data-agent-action="modelPicker"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        title={
          disabledReason ??
          `模型：${selectedOption?.displayName ?? effectiveModelLabel ?? effectiveModelId ?? (isExistingSession ? '模型未知' : '跟随工具默认')}${
            isPendingNextTurn ? '（将在下一轮发送时生效）' : ''
          }`
        }
        onClick={() => onOpenChange(!open)}
      >
        <span className="agent-model-picker-dot" aria-hidden="true" />
        <span className="agent-model-picker-label">{buttonLabel}</span>
        {matchesDefault && !isPendingNextTurn ? (
          <span className="agent-model-picker-default-pill">默认</span>
        ) : null}
        <IconChevronDown size={12} />
      </button>

      <FloatingSurface
        anchorRef={anchorRef}
        open={open}
        placement="top-start"
        className="agent-composer-menu agent-model-picker-menu"
        role="dialog"
        initialFocusRef={surfaceRef}
        onRequestClose={closeAndFocus}
      >
        <div className="agent-model-picker-surface" ref={surfaceRef} tabIndex={-1}>
          <header className="agent-model-picker-header">
            <strong>模型</strong>
            <small className="agent-model-picker-slot" title={runtimeLabel}>
              {runtimeLabel}
            </small>
            <button
              type="button"
              className="agent-model-picker-refresh"
              disabled={loading || switching}
              onClick={() => void loadCatalog(catalogKey, fetchCatalog, true)}
              title="重新从算力位拉取真实模型列表"
            >
              <IconRefresh size={12} />
              <span>{loading ? '刷新中…' : '刷新'}</span>
            </button>
          </header>

          {catalog && catalog.models.length > 6 ? (
            <div className="agent-model-picker-search">
              <input
                type="text"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="筛选模型名称或标识…"
                aria-label="筛选模型"
              />
            </div>
          ) : null}

          {running && !liveSwitchUnsupported ? (
            <div className="agent-model-picker-banner warn">
              {isExistingSession
                ? '远端正在生成回复，若主机拒绝切换，请在本轮结束后重试。'
                : '当前正在生成回复，切换模型将在下一轮发送时生效，不打断本轮。'}
            </div>
          ) : null}

          {liveSwitchUnsupported ? (
            <div className="agent-model-picker-banner warn">
              该算力位暂不支持在已有会话中切换模型，可在新建会话时选择。
            </div>
          ) : null}

          {selectionError || switchError ? (
            <div role="alert" className="agent-model-picker-banner error">
              {selectionError || switchError}
            </div>
          ) : null}

          {catalog && catalog.status !== 'ready' && catalog.error ? (
            <div className="agent-model-picker-banner error">{catalog.error}</div>
          ) : null}

          <div className="agent-model-picker-body">
            {showFollowToolDefault ? (
              <div className={`agent-model-picker-row${followSelected ? ' selected' : ''}`}>
                <button
                  type="button"
                  className="agent-model-picker-pick"
                  disabled={switching || liveSwitchUnsupported}
                  onClick={() =>
                    void pickModel(useKnownDefault ? (catalog?.defaultModelId ?? null) : null)
                  }
                >
                  <span className="agent-model-picker-check">
                    {followSelected ? <IconCheck size={12} /> : null}
                  </span>
                  <span className="agent-model-picker-text">
                    <span className="agent-model-picker-name-line">
                      <strong>跟随工具默认</strong>
                      {supportsDefaults && defaultModelId === null ? (
                        <span className="agent-model-picker-badge">默认</span>
                      ) : null}
                    </span>
                    <em>
                      {useKnownDefault
                        ? `使用当前默认模型：${toolDefaultOption?.displayName ?? catalog?.defaultModelId}`
                        : toolDefaultOption
                          ? `工具默认：${toolDefaultOption.displayName}`
                          : `由 ${runtimeLabel} 自身决定`}
                    </em>
                  </span>
                </button>
                {supportsDefaults && defaultModelId !== null ? (
                  <button
                    type="button"
                    className="agent-model-picker-set-default"
                    onClick={() => onSetDefaultModel?.(null)}
                  >
                    设为默认
                  </button>
                ) : null}
              </div>
            ) : null}

            {effectiveModelId &&
            !followSelected &&
            catalog?.status === 'ready' &&
            !selectedOption ? (
              <div className="agent-model-picker-row selected">
                <button type="button" className="agent-model-picker-pick" onClick={closeAndFocus}>
                  <span className="agent-model-picker-check">
                    <IconCheck size={12} />
                  </span>
                  <span className="agent-model-picker-text">
                    <span className="agent-model-picker-name-line">
                      <strong>{effectiveModelLabel || effectiveModelId}</strong>
                      {supportsDefaults && defaultModelId === effectiveModelId ? (
                        <span className="agent-model-picker-badge">默认</span>
                      ) : null}
                    </span>
                    <em>不在当前可用目录中，建议改选下方模型</em>
                  </span>
                </button>
              </div>
            ) : null}

            {loading && !catalog?.models.length ? (
              <div className="agent-model-picker-empty">正在读取 {runtimeLabel} 可用模型…</div>
            ) : null}

            {!loading && catalog?.status === 'ready' && groups.length === 0 ? (
              <div className="agent-model-picker-empty">没有匹配的模型</div>
            ) : null}

            {groups.map((group) => {
              const badge = poolBadge(group.pool)
              return (
                <div key={group.title} className="agent-model-picker-group">
                  <div className="agent-model-picker-group-title">
                    <span>{group.title}</span>
                    {badge ? (
                      <span className={`agent-model-picker-pool rq-level-${badge.tone}`}>
                        {badge.text}
                      </span>
                    ) : null}
                  </div>
                  {group.items.map((item) => {
                    const selected = !followSelected && effectiveModelId === item.id
                    const isDefault = supportsDefaults && defaultModelId === item.id
                    return (
                      <div
                        key={item.id}
                        className={`agent-model-picker-row${selected ? ' selected' : ''}`}
                      >
                        <button
                          type="button"
                          className="agent-model-picker-pick"
                          disabled={switching || liveSwitchUnsupported}
                          onClick={() => void pickModel(item.id)}
                        >
                          <span className="agent-model-picker-check">
                            {selected ? <IconCheck size={12} /> : null}
                          </span>
                          <span className="agent-model-picker-text">
                            <span className="agent-model-picker-name-line">
                              <strong>{item.displayName}</strong>
                              {isDefault ? (
                                <span className="agent-model-picker-badge">默认</span>
                              ) : null}
                            </span>
                            <em>{item.description || item.id}</em>
                          </span>
                        </button>
                        {supportsDefaults ? (
                          <button
                            type="button"
                            className={`agent-model-picker-set-default${isDefault ? ' pinned' : ''}`}
                            disabled={isDefault}
                            onClick={() => onSetDefaultModel?.(item.id)}
                          >
                            {isDefault ? '已默认' : '设为默认'}
                          </button>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>

          <footer className="agent-model-picker-footer">
            {supportsDefaults ? (
              <span>
                新会话默认：
                <strong>
                  {defaultModelId
                    ? compactRuntimeModelLabel(defaultOption ?? defaultModelId)
                    : '跟随工具默认'}
                </strong>
              </span>
            ) : (
              <span>{isExistingSession ? '仅作用于当前远端会话' : '将在新建远端会话时生效'}</span>
            )}
            <span>{footerNote}</span>
          </footer>
        </div>
      </FloatingSurface>
    </div>
  )
}
