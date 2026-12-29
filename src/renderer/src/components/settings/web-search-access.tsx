import { useCommandStore, type Command } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import type { AppSettingKey } from './SettingsRow'
import { useLayoutEffect, useCallback, useEffect, useRef, useState } from 'react'
import {
  webSearchBackendEnabled,
  type WebSearchBackendAccess,
  type WebSearchStatus,
} from '@shared/web-search/web-search-types'
import { Toggle } from '../common/Toggle'

const ROWS: Array<{ key: keyof WebSearchBackendAccess; label: string; note: string }> = [
  { key: 'codex', label: 'Codex', note: '默认 Agent。Codex 自带搜索保持关闭，改用这两个工具。' },
  {
    key: 'claudeCode',
    label: 'Claude Code',
    note: '使用 DeepSeek 模型时 Claude Code 已有内置搜索，默认不重复提供。',
  },
  { key: 'opencode', label: 'OpenCode', note: '使用相同的 Studio 搜索服务和额度。' },
  { key: 'agy', label: 'agy', note: 'agy 自带搜索不受此开关影响，这里只控制 Studio 搜索服务。' },
]

// Stable callback ref: typing or updating unrelated controls must not move the viewport.
export function revealInline(el: HTMLElement | null) {
  el?.scrollIntoView?.({ block: 'nearest' })
}

// One action and one inline slot per settings surface. A generation owns both
// the lock and completion, including across StrictMode remounts.
export function useInlineAction<P = never>() {
  const generation = useRef(0)
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [slot, setSlot] = useState<
    { prompt: P } | { area: string; text: string; failed: boolean } | null
  >(null)
  useEffect(
    () => () => {
      generation.current++
      lock.current = false
    },
    [],
  )
  const show = useCallback((prompt: P | null, interrupt = false) => {
    if (interrupt || !lock.current) setSlot(prompt === null ? null : { prompt })
  }, [])
  const run = useCallback(
    async (
      area: string,
      operation: (current: () => boolean) => Promise<string | void>,
      replace = false,
    ) => {
      if (lock.current && !replace) return
      const id = ++generation.current
      const current = () => generation.current === id
      lock.current = true
      setBusy(true)
      setSlot(null)
      try {
        const text = await operation(current)
        if (current() && text)
          setSlot((prev) => (prev && 'prompt' in prev ? prev : { area, text, failed: false }))
      } catch (e) {
        if (current())
          setSlot((prev) =>
            prev && 'prompt' in prev
              ? prev
              : { area, text: e instanceof Error ? e.message : String(e), failed: true },
          )
      } finally {
        if (current()) {
          lock.current = false
          setBusy(false)
        }
      }
    },
    [],
  )
  const discardSuccess = useCallback(() => {
    setSlot((prev) => (prev && 'failed' in prev && !prev.failed ? null : prev))
  }, [])
  const reveal = useCallback((el: HTMLElement | null) => revealInline(el), [slot])
  const feedback = (area: string) =>
    slot && 'area' in slot && slot.area === area ? (
      <div ref={reveal} className="st-feedback" role={slot.failed ? 'alert' : 'status'}>
        {slot.text}
      </div>
    ) : null
  return {
    run,
    busy,
    show,
    discardSuccess,
    failure: !!(slot && 'failed' in slot && slot.failed),
    prompt: slot && 'prompt' in slot ? slot.prompt : null,
    feedback,
  }
}

// SettingsRow dispatches settings.resetCurrent through the shared context menu.
// Route only the active row on this surface through its normal save lock.
export function useRowReset(
  surface: string,
  run: ReturnType<typeof useInlineAction>['run'],
  busy: boolean,
  area: (key: AppSettingKey) => string,
  blocked?: () => boolean,
) {
  const target = useContextMenuStore((s) =>
    s.open && s.target?.kind === 'setting' && s.focusReturn?.closest(surface) ? s.target : null,
  )
  const reset = useCallback(
    (key: AppSettingKey) => {
      if (busy || blocked?.()) return
      return run(area(key), async () => {
        const store = useSettingsStore.getState()
        if (!(await store.resetSetting(key))) {
          const { error, clearError } = useSettingsStore.getState()
          clearError()
          throw Error(error ?? '恢复默认值失败')
        }
        return '已恢复默认值'
      })
    },
    [area, busy, blocked, run],
  )
  useLayoutEffect(() => {
    if (!target) return
    const store = useCommandStore.getState()
    const original = store.commands.find((c) => c.id === 'settings.resetCurrent')
    if (!original) return
    const scoped: Command = {
      ...original,
      enabled: (context) =>
        context.target === target && (busy || blocked?.())
          ? { enabled: false, reason: '当前操作结束后可恢复默认值' }
          : (original.enabled?.(context) ?? true),
      action: (context) =>
        context?.target === target
          ? reset(target.settingKey as AppSettingKey)
          : original.action(context),
    }
    store.registerCommand(scoped)
    return () => {
      if (useCommandStore.getState().commands.includes(scoped)) store.registerCommand(original)
    }
  }, [target, reset, busy, blocked])
  return reset
}

export function WebSearchAccess({
  onChanged,
  run,
  busy,
}: {
  onChanged: (current: () => boolean) => Promise<void>
  run: ReturnType<typeof useInlineAction>['run']
  busy: boolean
}): React.ReactElement {
  const [status, setStatus] = useState<WebSearchStatus | null>(null)
  const mounted = useRef(false)
  const read = useCallback(
    () =>
      run('web', async (current) => {
        const result = await window.cclinkStudio.webSearch.getStatus()
        if (!result.success) throw Error(result.error)
        if (current() && mounted.current) setStatus(result.data)
      }),
    [run],
  )
  useEffect(() => {
    mounted.current = true
    void read()
    return () => {
      mounted.current = false
    }
  }, [read])
  if (!status)
    return (
      <button disabled={busy} onClick={() => void read()}>
        {busy ? '正在读取联网搜索设置…' : '重试读取联网搜索设置'}
      </button>
    )
  const toggle = (key: keyof WebSearchBackendAccess, value: boolean) =>
    run('web', async (current) => {
      // This IPC writes the whole backend list. Never replay the copy from expansion time.
      const latest = await window.cclinkStudio.webSearch.getStatus()
      if (!current() || !mounted.current) return
      if (!latest.success) throw Error(latest.error)
      const { enabled, keySource, monthlyLimit, resultCount, backends } = latest.data
      const result = await window.cclinkStudio.webSearch.saveSettings({
        enabled,
        keySource,
        monthlyLimit,
        resultCount,
        backends: { ...backends, [key]: value },
      })
      if (!result.success) throw Error(result.error)
      if (current() && mounted.current) {
        setStatus(result.data)
        await onChanged(current)
      }
    })
  return (
    <div className="web-search-access">
      <strong>谁可以用</strong>
      <div className="web-search-access-grid">
        {ROWS.map((row) => (
          <div key={row.key}>
            <div>
              <span>{row.label}</span>
              <Toggle
                checked={webSearchBackendEnabled(status.backends, row.key)}
                aria-label={row.label}
                disabled={busy}
                onChange={(value) => void toggle(row.key, value)}
              />
            </div>
            <small>{row.note}</small>
          </div>
        ))}
      </div>
      <p className="agent-capabilities-note">
        绑定可视浏览器 Tab
        的任务里，这两个工具不提供；搜索在可视浏览器完成。只读调用不弹确认，每次调用都显示在会话里。
        {status.state !== 'ready' && ` 当前未生效：${status.reason ?? '联网搜索未启用'}。`}
      </p>
    </div>
  )
}
