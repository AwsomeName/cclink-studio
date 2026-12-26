import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  compactRuntimeModelLabel,
  LOCAL_MODEL_RUNTIME_LABELS,
  resolveEffectiveRuntimeModel,
  type AgentRuntimeModelOption,
  type DefaultRuntimeModels,
  type LocalModelRuntimeKey,
} from '@shared/agent-model'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { IconCheck, IconChevronDown, IconRefresh } from '../../components/common/Icons'
import { useRuntimeQuotaStore } from '../runtime-quota/runtime-quota-store'
import { agyPoolSummary } from '../runtime-quota/quota-view'
import { useRuntimeModelStore } from './runtime-model-store'
import './model-picker.css'

export interface AgentComposerModelControl {
  runtimeKey: LocalModelRuntimeKey
  /** undefined = inherit defaultRuntimeModels[runtimeKey]; null = explicitly follow tool default; string = explicit model ID. */
  modelOverride?: string | null
  defaultRuntimeModels: DefaultRuntimeModels
  /** Optional fingerprint (e.g. Studio Key provider/model) whose change invalidates cached models. */
  catalogVersion?: string
  /** Effective model currently running in this conversation, when active. */
  activeRunModelId?: string | null
  running: boolean
  disabled?: boolean
  disabledReason?: string
  onSelectConversationModel(modelId: string | null): void
  onSetDefaultModel(runtimeKey: LocalModelRuntimeKey, modelId: string | null): void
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
    runtimeKey,
    modelOverride,
    defaultRuntimeModels,
    catalogVersion,
    activeRunModelId,
    running,
    disabled,
    disabledReason,
    onSelectConversationModel,
    onSetDefaultModel,
  } = control
  const anchorRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [search, setSearch] = useState('')

  const catalog = useRuntimeModelStore((state) => state.catalogs[runtimeKey])
  const loading = useRuntimeModelStore((state) => Boolean(state.loading[runtimeKey]))
  const loadCatalog = useRuntimeModelStore((state) => state.load)
  const invalidateCatalog = useRuntimeModelStore((state) => state.invalidate)
  const quotaBoard = useRuntimeQuotaStore((state) => state.board)

  const prevCatalogVersionRef = useRef<string | undefined>(catalogVersion)
  useEffect(() => {
    if (prevCatalogVersionRef.current !== catalogVersion) {
      prevCatalogVersionRef.current = catalogVersion
      invalidateCatalog(runtimeKey)
    }
  }, [catalogVersion, invalidateCatalog, runtimeKey])

  const defaultModelId = defaultRuntimeModels[runtimeKey] ?? null
  const effectiveModelId = resolveEffectiveRuntimeModel(
    modelOverride,
    defaultRuntimeModels,
    runtimeKey,
  )

  const prevActiveKeyRef = useRef<LocalModelRuntimeKey | null>(null)
  // Fetch lazily when menu opens (or runtime changes while open), auto-retrying after earlier failures.
  useEffect(() => {
    const activeKey = open ? runtimeKey : null
    const justEntered = activeKey !== null && prevActiveKeyRef.current !== activeKey
    prevActiveKeyRef.current = activeKey
    if (justEntered && catalog?.status !== 'ready' && !loading) {
      void loadCatalog(runtimeKey)
      return
    }
    if ((open || effectiveModelId) && !catalog && !loading) {
      void loadCatalog(runtimeKey)
    }
  }, [open, effectiveModelId, catalog, loading, loadCatalog, runtimeKey])

  useEffect(() => {
    if (!open) setSearch('')
  }, [open])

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

  const agyPools = useMemo(
    () => (runtimeKey === 'agy' ? agyPoolSummary(quotaBoard, Date.now()) : null),
    [runtimeKey, quotaBoard],
  )

  const isPendingNextTurn = running && (activeRunModelId ?? null) !== effectiveModelId
  const shortLabel = effectiveModelId
    ? compactRuntimeModelLabel(selectedOption ?? effectiveModelId)
    : '默认模型'
  const buttonLabel = isPendingNextTurn ? `下轮 · ${shortLabel}` : shortLabel
  const matchesDefault = Boolean(effectiveModelId && effectiveModelId === defaultModelId)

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

  const runtimeLabel = LOCAL_MODEL_RUNTIME_LABELS[runtimeKey]
  const poolBadge = (pool?: 'gemini' | 'claude-gpt'): { text: string; tone: string } | null => {
    if (!agyPools || !pool) return null
    const info = pool === 'gemini' ? agyPools.gemini : agyPools.claudeGpt
    if (!info) return null
    return {
      text: info.text,
      tone: info.level,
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
          !effectiveModelId ? 'is-follow-default' : '',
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
          `模型：${selectedOption?.displayName ?? effectiveModelId ?? '跟随工具默认'}${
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
        onRequestClose={() => {
          onOpenChange(false)
          triggerRef.current?.focus({ preventScroll: true })
        }}
      >
        <div className="agent-model-picker-surface">
          <header className="agent-model-picker-header">
            <strong>模型</strong>
            <small className="agent-model-picker-slot">{runtimeLabel}</small>
            <button
              type="button"
              className="agent-model-picker-refresh"
              disabled={loading}
              onClick={() => void loadCatalog(runtimeKey, true)}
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

          {running ? (
            <div className="agent-model-picker-banner warn">
              当前正在生成回复，切换模型将在下一轮发送时生效，不打断本轮。
            </div>
          ) : null}

          {catalog && catalog.status !== 'ready' && catalog.error ? (
            <div className="agent-model-picker-banner error">{catalog.error}</div>
          ) : null}

          <div className="agent-model-picker-body">
            <div
              className={`agent-model-picker-row${effectiveModelId === null ? ' selected' : ''}`}
            >
              <button
                type="button"
                className="agent-model-picker-pick"
                onClick={() => {
                  onSelectConversationModel(null)
                  onOpenChange(false)
                }}
              >
                <span className="agent-model-picker-check">
                  {effectiveModelId === null ? <IconCheck size={12} /> : null}
                </span>
                <span className="agent-model-picker-text">
                  <span className="agent-model-picker-name-line">
                    <strong>跟随工具默认</strong>
                    {defaultModelId === null ? (
                      <span className="agent-model-picker-badge">默认</span>
                    ) : null}
                  </span>
                  <em>
                    {toolDefaultOption
                      ? `工具默认：${toolDefaultOption.displayName}`
                      : `由 ${runtimeLabel} 自身决定`}
                  </em>
                </span>
              </button>
              {defaultModelId !== null ? (
                <button
                  type="button"
                  className="agent-model-picker-set-default"
                  onClick={() => onSetDefaultModel(runtimeKey, null)}
                >
                  设为默认
                </button>
              ) : null}
            </div>

            {effectiveModelId && catalog?.status === 'ready' && !selectedOption ? (
              <div className="agent-model-picker-row selected">
                <button
                  type="button"
                  className="agent-model-picker-pick"
                  onClick={() => onOpenChange(false)}
                >
                  <span className="agent-model-picker-check">
                    <IconCheck size={12} />
                  </span>
                  <span className="agent-model-picker-text">
                    <span className="agent-model-picker-name-line">
                      <strong>{effectiveModelId}</strong>
                      {defaultModelId === effectiveModelId ? (
                        <span className="agent-model-picker-badge">默认</span>
                      ) : null}
                    </span>
                    <em>不在当前可用目录中，建议改选下方模型或恢复“跟随工具默认”</em>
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
                    const selected = effectiveModelId === item.id
                    const isDefault = defaultModelId === item.id
                    return (
                      <div
                        key={item.id}
                        className={`agent-model-picker-row${selected ? ' selected' : ''}`}
                      >
                        <button
                          type="button"
                          className="agent-model-picker-pick"
                          onClick={() => {
                            onSelectConversationModel(item.id)
                            onOpenChange(false)
                          }}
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
                        <button
                          type="button"
                          className={`agent-model-picker-set-default${isDefault ? ' pinned' : ''}`}
                          disabled={isDefault}
                          onClick={() => onSetDefaultModel(runtimeKey, item.id)}
                        >
                          {isDefault ? '已默认' : '设为默认'}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )
            })}
          </div>

          <footer className="agent-model-picker-footer">
            <span>
              新会话默认：
              <strong>
                {defaultModelId
                  ? compactRuntimeModelLabel(defaultOption ?? defaultModelId)
                  : '跟随工具默认'}
              </strong>
            </span>
            <span>不修改 CLI 自身配置</span>
          </footer>
        </div>
      </FloatingSurface>
    </div>
  )
}
