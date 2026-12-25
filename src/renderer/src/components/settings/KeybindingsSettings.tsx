import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyChord, KeybindingOverride, ShortcutScope } from '@shared/keybindings'
import { useResolvedOverrides } from '../../features/shortcuts/use-resolved-overrides'
import { isBrowserPageCommand } from '@shared/ipc/browser'
import {
  macShortcutProtection,
  MAX_BINDINGS_PER_COMMAND,
  formatKeyChord,
  isMacPlatform,
  keyChordId,
} from '@shared/keybindings'
import { useCommandStore } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import {
  matchShortcutQuery,
  clearKeybindingOverride,
  effectiveBindingsForCommand,
  findKeybindingConflicts,
  setKeybindingOverride,
} from '../../features/shortcuts/keybinding-resolver'
import {
  consumeExternalShortcutCapture,
  startShortcutCapture,
  stopShortcutCapture,
  type ShortcutCaptureResult,
} from '../../features/shortcuts/shortcut-capture'
import { useBrowserFindStore } from '../../features/browser/browser-find-store'
import './keybindings-settings.css'

const CAPTURE_TIMEOUT_MS = 30_000

const SCOPE_LABELS = {
  global: '全局',
  interface: '工作台界面',
  workbench: '当前内容',
  editor: '编辑器',
  markdown: 'Markdown',
  agent: 'Agent 输入框',
  terminal: '终端',
  browser: '浏览器',
} as const satisfies Record<ShortcutScope, string>

interface RecordingState {
  commandId: string
  sessionId: string
  mode: 'replace' | 'append' | 'test'
  slotIndex: number
}

interface PendingConflict {
  commandId: string
  keys: KeyChord[]
  reset: boolean
  conflictIds: string[]
}

export function KeybindingsSettings(): React.ReactElement {
  const commands = useCommandStore((state) => state.commands)
  const settings = useSettingsStore((s) => s.settings)
  const overrides = settings.keybindingOverrides
  const effective = useResolvedOverrides()
  const [confirmReset, setConfirmReset] = useState(false)
  const [layoutDetailsOpen, setLayoutDetailsOpen] = useState(false)
  const [filter, setFilter] = useState<'all' | 'changed' | 'shared' | 'free'>('all')
  const captureRevision = useRef(0)
  const [saving, setSaving] = useState(false)
  const [area, setArea] = useState('')
  const shared = useMemo(() => {
    const counts = new Map<string, number>()
    for (const c of commands)
      for (const k of effectiveBindingsForCommand(c, effective)) {
        const id = keyChordId(k)
        counts.set(id, (counts.get(id) ?? 0) + 1)
      }
    return counts
  }, [commands, effective])
  const updateSettings = useSettingsStore((state) => state.updateSettings)
  const [query, setQuery] = useState('')
  const [recording, setRecording] = useState<RecordingState | null>(null)
  const recordingRef = useRef<RecordingState | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null)
  const mac = isMacPlatform(typeof navigator === 'undefined' ? '' : navigator.platform)
  const feedback = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (message) feedback.current?.scrollIntoView?.({ block: 'nearest' })
  }, [message, pendingConflict])
  const browserShortcutSync = useBrowserFindStore((state) => state.shortcutSync)
  const retryBrowserShortcutSync = useBrowserFindStore((state) => state.retryShortcutSync)

  const configurableCommands = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return commands
      .filter((command) => command.shortcutPolicy && command.configurable !== false)
      .filter((command) => {
        const keys = effectiveBindingsForCommand(command, effective)
        if (area && command.shortcutPolicy?.scope !== area) return false
        if (filter === 'free' && keys.length) return false
        if (filter === 'changed' && !overrides.some((o) => o.commandId === command.id)) return false
        if (filter === 'shared' && !keys.some((k) => (shared.get(keyChordId(k)) ?? 0) > 1))
          return false
        return matchShortcutQuery(
          needle,
          command,
          keys,
          mac,
          SCOPE_LABELS[command.shortcutPolicy!.scope],
        )
      })
      .sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'))
  }, [commands, mac, overrides, query, area, filter, effective, shared])

  const commandGroups = useMemo(() => {
    return (Object.keys(SCOPE_LABELS) as Array<keyof typeof SCOPE_LABELS>).flatMap((scope) => {
      const groupCommands = configurableCommands.filter(
        (command) => command.shortcutPolicy?.scope === scope,
      )
      return groupCommands.length > 0 ? [[SCOPE_LABELS[scope], groupCommands] as const] : []
    })
  }, [configurableCommands])

  const orphanOverrides = useMemo(() => {
    const commandIds = new Set(commands.map((command) => command.id))
    return overrides.filter((override) => !commandIds.has(override.commandId))
  }, [commands, overrides])

  const stopRecording = useCallback(() => {
    captureRevision.current++
    const active = recordingRef.current
    stopShortcutCapture()
    recordingRef.current = null
    setRecording(null)
    if (active) {
      void window.cclinkStudio.window
        .setShortcutCaptureGuard({
          sessionId: active.sessionId,
          active: false,
          timeoutMs: CAPTURE_TIMEOUT_MS,
        })
        .catch(() => undefined)
    }
  }, [])

  const persist = useCallback(
    async (patch: Partial<typeof settings>, success: string) => {
      stopRecording()
      setSaving(true)
      setPendingConflict(null)
      setConfirmReset(false)
      try {
        const ok = await updateSettings(patch)
        setMessage(ok ? success : '保存失败，原快捷键没有改变')
      } catch {
        setMessage('保存失败，原快捷键没有改变')
      } finally {
        setSaving(false)
      }
    },
    [updateSettings, stopRecording],
  )
  const saveOverrides = useCallback(
    (next: KeybindingOverride[], success: string) =>
      persist({ keybindingOverrides: next }, success),
    [persist],
  )
  const applyLayout = (reset: boolean) => {
    void persist(
      {
        macShortcutBackup: {
          layout: settings.macShortcutLayout,
          target: settings.macNewTabTarget,
          overrides,
        },
        macShortcutLayout: 'standard',
        ...(reset ? { keybindingOverrides: [] } : { macNewTabTarget: 'terminal' as const }),
      },
      reset
        ? '已恢复新版默认快捷键，非网页新建偏好未改变'
        : '已应用新版键位，自定义和清空记录已保留',
    )
  }
  const propose = useCallback(
    (commandId: string, keys: KeyChord[], reset = false) => {
      setConfirmReset(false)
      const conflicts = [
        ...new Set(
          keys.flatMap((key) => findKeybindingConflicts(commands, overrides, commandId, key)),
        ),
      ]
      if (conflicts.length) {
        setPendingConflict({ commandId, keys, reset, conflictIds: conflicts.map((c) => c.id) })
        const dst = commands.find((c) => c.id === commandId)
        const from = conflicts
          .map((c) => c.label + '（' + SCOPE_LABELS[c.shortcutPolicy!.scope] + '）')
          .join('、')
        const web = conflicts.some(
          (c) =>
            isBrowserPageCommand(c.id) || ['workbench.find', 'workbench.newTab'].includes(c.id),
        )
        setMessage(
          keys.map((k) => formatKeyChord(k, mac)).join(' / ') +
            ' 已用于 ' +
            from +
            '。改绑给“' +
            dst?.label +
            '”只移除冲突键。' +
            (web ? '网页内的原绑定也将失效。' : '') +
            (conflicts.some((c) => c.id === 'workbench.newTab')
              ? '也可直接切换“非网页时新建”。'
              : ''),
        )
        return
      }
      const next = reset
        ? clearKeybindingOverride(overrides, commandId)
        : setKeybindingOverride(overrides, commandId, keys)
      const advisory =
        mac &&
        keys.some((k) => ['primary+shift:KeyN', 'primary+shift:KeyF'].includes(keyChordId(k)))
      void saveOverrides(
        next,
        reset
          ? '已恢复这个命令的默认快捷键'
          : advisory
            ? '已保存。该键可能与系统或其他应用的习惯冲突，可使用“试按快捷键”检查。'
            : '快捷键已保存并立即生效',
      )
    },
    [commands, mac, overrides, saveOverrides],
  )

  const handleCaptureResult = useCallback(
    (commandId: string, sessionId: string, result: ShortcutCaptureResult): void => {
      const currentRecording = recordingRef.current
      if (currentRecording?.sessionId !== sessionId) return
      if (result.kind === 'invalid') {
        setMessage(result.message)
        return
      }

      stopRecording()
      if (result.kind === 'cancel') {
        setMessage('已取消修改')
        return
      }
      if (commandId === 'test') {
        if (result.kind === 'clear') {
          setMessage('未修改任何键位')
          return
        }
        const matches = commands.filter((c) =>
          effectiveBindingsForCommand(c, effective).some(
            (k) => keyChordId(k) === keyChordId(result.chord),
          ),
        )
        setMessage(
          formatKeyChord(result.chord, mac) +
            ' · ' +
            (matches
              .map((c) => c.label + '（' + SCOPE_LABELS[c.shortcutPolicy!.scope] + '）')
              .join('、') ||
              (mac && macShortcutProtection(result.chord)) ||
              '未绑定'),
        )
        return
      }
      const command = commands.find((c) => c.id === commandId)
      if (!command) return
      const existing = effectiveBindingsForCommand(command, effective)
      if (result.kind === 'clear') {
        if (currentRecording.mode === 'replace' && currentRecording.slotIndex > 0) {
          propose(
            commandId,
            existing.filter((_, index) => index !== currentRecording.slotIndex),
          )
        } else {
          propose(commandId, [])
        }
        return
      }
      const protectedBy = mac && macShortcutProtection(result.chord, commandId)
      if (protectedBy) {
        setMessage('该键用于' + protectedBy + '，请换一个')
        return
      }
      const nextId = keyChordId(result.chord)
      if (currentRecording.mode === 'append') {
        const rest = existing.filter((k) => keyChordId(k) !== nextId)
        propose(commandId, [...rest, result.chord])
        return
      }
      const targetIndex =
        currentRecording.slotIndex >= 0 && currentRecording.slotIndex < existing.length
          ? currentRecording.slotIndex
          : 0
      const updated = existing.length > 0 ? [...existing] : [result.chord]
      updated[targetIndex] = result.chord
      const deduped: KeyChord[] = []
      const seen = new Set<string>()
      for (const binding of updated) {
        const id = keyChordId(binding)
        if (seen.has(id)) continue
        seen.add(id)
        deduped.push(binding)
      }
      propose(commandId, deduped)
    },
    [commands, effective, mac, propose, stopRecording],
  )

  const beginRecording = useCallback(
    async (commandId: string, append = false, slotIndex = 0): Promise<void> => {
      setConfirmReset(false)
      stopRecording()
      setMessage(null)
      setPendingConflict(null)
      const sessionId = `shortcut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const mode: RecordingState['mode'] =
        commandId === 'test' ? 'test' : append ? 'append' : 'replace'
      const nextRecording: RecordingState = { commandId, sessionId, mode, slotIndex }
      const revision = captureRevision.current
      try {
        const guardResult = await window.cclinkStudio.window.setShortcutCaptureGuard({
          sessionId,
          active: true,
          timeoutMs: CAPTURE_TIMEOUT_MS,
        })
        if (revision !== captureRevision.current) {
          await window.cclinkStudio.window.setShortcutCaptureGuard({
            sessionId,
            active: false,
            timeoutMs: CAPTURE_TIMEOUT_MS,
          })
          return
        }
        if (!guardResult.success) {
          setMessage('无法安全录制快捷键，请重试')
          return
        }
      } catch {
        setMessage('无法安全录制快捷键，请重试')
        return
      }
      recordingRef.current = nextRecording
      setRecording(nextRecording)
      startShortcutCapture(
        sessionId,
        (result) => handleCaptureResult(commandId, sessionId, result),
        CAPTURE_TIMEOUT_MS,
      )
    },
    [handleCaptureResult, stopRecording],
  )

  useEffect(() => {
    return window.cclinkStudio.window.onShortcutCaptureInput((event) => {
      consumeExternalShortcutCapture(event.sessionId, event.chord)
    })
  }, [])

  useEffect(() => {
    const handleBlur = (): void => {
      if (!recordingRef.current) {
        captureRevision.current++
        return
      }
      stopRecording()
      setMessage('窗口失去焦点，已取消录制')
    }
    window.addEventListener('blur', handleBlur)
    return () => {
      window.removeEventListener('blur', handleBlur)
      stopRecording()
    }
  }, [stopRecording])

  const confirmConflict = (): void => {
    if (!pendingConflict) return
    let nextOverrides = overrides
    for (const conflictId of pendingConflict.conflictIds) {
      const conflict = commands.find((command) => command.id === conflictId)
      if (!conflict) continue
      const remaining = effectiveBindingsForCommand(conflict, nextOverrides).filter(
        (binding) => !pendingConflict.keys.some((key) => keyChordId(binding) === keyChordId(key)),
      )
      nextOverrides = setKeybindingOverride(nextOverrides, conflictId, remaining)
    }
    nextOverrides = pendingConflict.reset
      ? clearKeybindingOverride(nextOverrides, pendingConflict.commandId)
      : setKeybindingOverride(nextOverrides, pendingConflict.commandId, pendingConflict.keys)
    void saveOverrides(nextOverrides, '快捷键已改绑并立即生效')
  }

  const backup = settings.macShortcutBackup
  const standard = settings.macShortcutLayout === 'standard'
  const paused = effective.filter((o) => {
    const c = commands.find((item) => item.id === o.commandId)
    return c && effectiveBindingsForCommand(c, overrides).length > o.bindings.length
  })
  const pausedIds = new Set(paused.map((o) => o.commandId))
  const modifiedCount = commands.filter(
    (c) =>
      c.shortcutPolicy && c.configurable !== false && overrides.some((o) => o.commandId === c.id),
  ).length
  const showCommandIds = query.includes('.')

  return (
    <fieldset disabled={saving} className="shortcut-settings">
      <div className="keybindings-header">
        <div className="keybindings-title-wrap">
          <h2>快捷键</h2>
          <span className="keybindings-subtitle">点击按键直接录制修改，修改后立即生效</span>
        </div>
        <div className="keybindings-header-actions">
          {mac && (
            <button
              type="button"
              className={`kb-btn${recording?.commandId === 'test' ? ' is-recording' : ''}`}
              onClick={() => {
                if (recording?.commandId === 'test') {
                  stopRecording()
                  return
                }
                void beginRecording('test')
              }}
            >
              {recording?.commandId === 'test' ? '请按下组合键…' : '试按快捷键'}
            </button>
          )}
          <button
            type="button"
            className="kb-btn kb-btn-danger-ghost"
            disabled={overrides.length === 0 && (!mac || standard)}
            onClick={() => {
              stopRecording()
              setPendingConflict(null)
              if (mac) setConfirmReset(true)
              else void saveOverrides([], '已恢复全部默认快捷键；其他设置没有改变')
            }}
          >
            全部恢复默认
          </button>
        </div>
      </div>

      <div
        className={`keybindings-sync-status is-${browserShortcutSync.status}${
          browserShortcutSync.status === 'synced' ? ' sr-only' : ''
        }`}
        role="status"
      >
        <div className="kb-banner-body">
          <span>
            浏览器网页快捷键：
            {browserShortcutSync.status === 'synced'
              ? `已同步（版本 ${browserShortcutSync.configVersion}）`
              : browserShortcutSync.status === 'pending'
                ? '同步中…'
                : `同步失败：${browserShortcutSync.message ?? '未知错误'}`}
          </span>
        </div>
        {browserShortcutSync.status === 'error' && (
          <div className="kb-banner-actions">
            <button type="button" className="kb-btn kb-btn-sm" onClick={retryBrowserShortcutSync}>
              重试
            </button>
          </div>
        )}
      </div>

      {mac && !standard && (
        <div className="keybindings-message is-info">
          <div className="kb-banner-body">
            <div className="kb-banner-title">发现新版默认键位方案（当前沿用旧键位）</div>
            <div className="kb-banner-desc">
              已取消 ⌘R 重载整个窗口，网页内用于刷新；升级后自动保留自定义键。
              <button
                type="button"
                className="kb-link-toggle"
                onClick={() => setLayoutDetailsOpen((open) => !open)}
              >
                {layoutDetailsOpen ? '收起具体变化' : '查看具体变化'}
              </button>
            </div>
            {layoutDetailsOpen && (
              <div className="kb-banner-details">
                新版将非网页新建默认改为终端，⇧⌘T 恢复标签，⌥⇧⌘T 插入时间，⇧⌘S 另存为，⇧⌘X
                删除线，⌃Tab / ⌃⇧Tab 或 ⇧⌘[ / ] 切换标签。
              </div>
            )}
          </div>
          <div className="kb-banner-actions">
            <button
              type="button"
              className="kb-btn kb-btn-primary kb-btn-sm"
              onClick={() => applyLayout(false)}
            >
              应用新版键位
            </button>
            {settings.macShortcutLayout === 'pending' && (
              <button
                type="button"
                className="kb-btn kb-btn-sm"
                onClick={() => void persist({ macShortcutLayout: 'classic' }, '已保留旧键位')}
              >
                保留旧键位
              </button>
            )}
          </div>
        </div>
      )}

      {mac && backup && (
        <div className="keybindings-message">
          <div className="kb-banner-body">
            <div className="kb-banner-title">已保留上次键位布局备份，可随时还原。</div>
          </div>
          <div className="kb-banner-actions">
            <button
              type="button"
              className="kb-btn kb-btn-sm"
              onClick={() =>
                void persist(
                  {
                    macNewTabTarget: backup.target,
                    macShortcutLayout: backup.layout,
                    keybindingOverrides: backup.overrides,
                    macShortcutBackup: null,
                  },
                  '已撤销上次布局变更',
                )
              }
            >
              撤销布局变更
            </button>
            <button
              type="button"
              className="kb-btn kb-btn-ghost kb-btn-sm"
              onClick={() => void persist({ macShortcutBackup: null }, '已清除上次键位备份')}
            >
              不再提示
            </button>
          </div>
        </div>
      )}

      {mac && paused.length > 0 && (
        <div className="keybindings-conflict">
          <div className="kb-banner-body">
            <span>
              系统保护或自定义键优先，以下冲突键已暂停：
              {paused.map((o) => commands.find((c) => c.id === o.commandId)?.label).join('、')}
            </span>
          </div>
        </div>
      )}

      {confirmReset && (
        <div className="keybindings-conflict" role="alert">
          <div className="kb-banner-body">
            <div className="kb-banner-title">确认恢复全部默认快捷键？</div>
            <div className="kb-banner-desc">
              将移除 {overrides.length} 项自定义并恢复新版出厂键。非网页新建目标与其他设置保持不变。
            </div>
          </div>
          <div className="kb-banner-actions">
            <button
              type="button"
              className="kb-btn kb-btn-primary kb-btn-sm"
              onClick={() => applyLayout(true)}
            >
              确认恢复
            </button>
            <button
              type="button"
              className="kb-btn kb-btn-sm"
              onClick={() => setConfirmReset(false)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {orphanOverrides.length > 0 && (
        <div className="keybindings-conflict" role="alert">
          <div className="kb-banner-body">
            <span>
              发现 {orphanOverrides.length} 项已不存在命令的旧配置：
              {orphanOverrides.map((override) => override.commandId).join('、')}
            </span>
          </div>
          <div className="kb-banner-actions">
            <button
              type="button"
              className="kb-btn kb-btn-sm"
              onClick={() =>
                void saveOverrides(
                  overrides.filter(
                    (override) =>
                      !orphanOverrides.some((orphan) => orphan.commandId === override.commandId),
                  ),
                  '已清理失效的快捷键配置',
                )
              }
            >
              清理失效配置
            </button>
          </div>
        </div>
      )}

      {message && !pendingConflict && (
        <div ref={feedback} className="keybindings-message" role="status">
          <div className="kb-banner-body">
            <span>{message}</span>
          </div>
          <div className="kb-banner-actions">
            <button
              type="button"
              className="kb-btn kb-btn-ghost kb-btn-sm"
              onClick={() => setMessage(null)}
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {pendingConflict && (
        <div ref={feedback} className="keybindings-conflict" role="alert">
          <div className="kb-banner-body">
            <span>{message}</span>
          </div>
          <div className="kb-banner-actions">
            <button
              type="button"
              className="kb-btn kb-btn-primary kb-btn-sm"
              onClick={confirmConflict}
            >
              确认改绑
            </button>
            <button
              type="button"
              className="kb-btn kb-btn-sm"
              onClick={() => {
                setPendingConflict(null)
                setMessage('已取消改绑，原按键保持不变')
              }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {mac && (
        <div className="keybindings-pref-strip">
          <div className="keybindings-pref-label">
            <kbd className="kb-kbd-inline">⌘T</kbd>
            <span>非网页标签页时的默认新建类型</span>
            <span className="keybindings-pref-hint">（网页内按 ⌘T 仍新建网页标签）</span>
          </div>
          <div className="kb-segmented" role="group" aria-label="非网页时新建">
            {(
              [
                ['terminal', '终端'],
                ['markdown', 'Markdown'],
              ] as const
            ).map(([target, label]) => (
              <button
                key={target}
                type="button"
                aria-pressed={settings.macNewTabTarget === target}
                onClick={() => {
                  if (settings.macNewTabTarget === target) return
                  void persist({ macNewTabTarget: target }, '已更新新建标签偏好')
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="keybindings-toolbar">
        <div className="keybindings-search-box">
          <input
            className="keybindings-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索命令名称、快捷键或命令 ID"
            aria-label="搜索快捷键"
          />
          {query && (
            <button
              type="button"
              className="keybindings-search-clear"
              aria-label="清空搜索"
              onClick={() => setQuery('')}
            >
              ×
            </button>
          )}
        </div>
        <select
          className="keybindings-scope-select"
          aria-label="按作用范围筛选"
          value={area}
          onChange={(e) => setArea(e.target.value)}
        >
          <option value="">所有范围</option>
          {Object.entries(SCOPE_LABELS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <div className="kb-segmented" role="group" aria-label="按绑定状态筛选">
          {(
            [
              ['all', '全部'],
              ['changed', '已自定义'],
              ['shared', '多处共用'],
              ['free', '未绑定'],
            ] as const
          ).map(([key, label]) => (
            <button
              type="button"
              key={key}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
              {key === 'changed' && modifiedCount > 0 && (
                <span className="kb-seg-count">{modifiedCount}</span>
              )}
            </button>
          ))}
        </div>
        <div className="keybindings-count-meta">
          <span>{configurableCommands.length} 项</span>
          <span className="keybindings-help-wrap">
            <button type="button" className="keybindings-help-trigger" aria-label="快捷键操作说明">
              ?
            </button>
            <div className="keybindings-help-popover" role="tooltip">
              <strong>操作说明</strong>
              <div>
                点击按键或“修改”替换主键，“＋”增加备用键（最多 {MAX_BINDINGS_PER_COMMAND} 个）。
              </div>
              <div>录制时按 Esc 取消，按 Delete 清空。按键未送达时请检查系统快捷键。</div>
            </div>
          </span>
        </div>
      </div>

      <div className={`settings-group keybindings-list${showCommandIds ? ' show-ids' : ''}`}>
        {commandGroups.map(([category, groupCommands]) => (
          <div className="keybindings-command-group" key={category}>
            <div className="keybindings-category">
              <span>{category}</span>
              <span>{groupCommands.length}</span>
            </div>
            {groupCommands.map((command) => {
              const policy = command.shortcutPolicy
              if (!policy) return null
              const bindings = effectiveBindingsForCommand(command, effective)
              const modified = overrides.some((override) => override.commandId === command.id)
              const isRecording = recording?.commandId === command.id
              const isShared = bindings.some((k) => (shared.get(keyChordId(k)) ?? 0) > 1)
              const canRestore = modified || pausedIds.has(command.id)
              return (
                <div
                  className={`keybindings-row${isRecording ? ' is-recording' : ''}`}
                  key={command.id}
                >
                  <div className="keybindings-command">
                    {modified && <span className="kb-dot-modified" title="已自定义" />}
                    <span className="kb-cmd-label">{command.label}</span>
                    {modified && (
                      <span className="kb-cmd-default">
                        已修改 · 默认{' '}
                        {policy.defaultBindings.map((k) => formatKeyChord(k, mac)).join(' / ') ||
                          '无'}
                      </span>
                    )}
                    {isShared && (
                      <span className="kb-tag-shared" title="与不同作用域命令按焦点共用同键">
                        多处共用
                      </span>
                    )}
                    <span className="kb-cmd-id">{command.id}</span>
                  </div>

                  <div className="keybindings-row-actions">
                    {isRecording ? (
                      <button
                        type="button"
                        className="kb-btn kb-btn-sm is-recording"
                        onClick={stopRecording}
                      >
                        录制中
                      </button>
                    ) : (
                      <>
                        {bindings.length > 0 && bindings.length < MAX_BINDINGS_PER_COMMAND && (
                          <button
                            type="button"
                            className="kb-btn kb-btn-sm kb-btn-icon"
                            aria-label={'添加备用键 ' + command.label}
                            title="添加备用键"
                            onClick={() => void beginRecording(command.id, true)}
                          >
                            ＋
                          </button>
                        )}
                        {bindings.length > 0 && (
                          <button
                            type="button"
                            className="kb-btn kb-btn-ghost kb-btn-sm"
                            onClick={() => propose(command.id, [])}
                          >
                            清空
                          </button>
                        )}
                        {canRestore && (
                          <button
                            type="button"
                            className="kb-btn kb-btn-ghost kb-btn-sm"
                            onClick={() => propose(command.id, policy.defaultBindings, true)}
                          >
                            恢复默认
                          </button>
                        )}
                        <button
                          type="button"
                          className="kb-btn kb-btn-sm"
                          onClick={() => void beginRecording(command.id)}
                        >
                          修改
                        </button>
                      </>
                    )}
                  </div>

                  <div className="keybindings-keys">
                    {isRecording ? (
                      <button
                        type="button"
                        className="keybindings-kbd-trigger is-recording"
                        onClick={stopRecording}
                      >
                        <kbd>
                          {recording?.mode === 'append' ? '按下备用组合键…' : '请按下组合键…'}
                        </kbd>
                      </button>
                    ) : bindings.length > 0 ? (
                      bindings.map((binding, index) => (
                        <button
                          key={keyChordId(binding)}
                          type="button"
                          className="keybindings-kbd-trigger"
                          title={
                            index === 0 ? '点击重新录制主键' : '点击修改此备用键（Delete 移除）'
                          }
                          onClick={() => void beginRecording(command.id, false, index)}
                        >
                          <kbd>{formatKeyChord(binding, mac)}</kbd>
                        </button>
                      ))
                    ) : (
                      <button
                        type="button"
                        className="keybindings-kbd-trigger is-empty"
                        title="点击设置快捷键"
                        onClick={() => void beginRecording(command.id)}
                      >
                        <kbd>未设置</kbd>
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        ))}
        {configurableCommands.length === 0 && (
          <div className="keybindings-empty">没有匹配的可配置命令</div>
        )}
      </div>
    </fieldset>
  )
}
