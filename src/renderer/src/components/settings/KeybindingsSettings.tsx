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
  const [filter, setFilter] = useState<'all' | 'changed' | 'shared' | 'free'>('all')
  const adding = useRef(false)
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
      const ok = await updateSettings(patch)
      setSaving(false)
      setMessage(ok ? success : '保存失败，原快捷键没有改变')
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
      if (recordingRef.current?.sessionId !== sessionId) return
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
      if (result.kind === 'clear') {
        propose(commandId, [])
        return
      }
      const protectedBy = mac && macShortcutProtection(result.chord, commandId)
      if (protectedBy) {
        setMessage('该键用于' + protectedBy + '，请换一个')
        return
      }
      const command = commands.find((c) => c.id === commandId)
      if (!command) return
      const existing = effectiveBindingsForCommand(command, effective)
      const keys = adding.current ? existing : existing.slice(1)
      const rest = keys.filter((k) => keyChordId(k) !== keyChordId(result.chord))
      propose(commandId, adding.current ? [...rest, result.chord] : [result.chord, ...rest])
    },
    [commands, effective, mac, propose, stopRecording],
  )

  const beginRecording = useCallback(
    async (commandId: string, append = false): Promise<void> => {
      adding.current = append
      setConfirmReset(false)
      stopRecording()
      setMessage(null)
      setPendingConflict(null)
      const sessionId = `shortcut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
      const nextRecording = { commandId, sessionId }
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
  return (
    <fieldset disabled={saving} className="shortcut-settings">
      {mac && (
        <>
          <div className="keybindings-toolbar">
            <label>
              非网页时新建　
              <select
                className="settings-select"
                value={settings.macNewTabTarget}
                onChange={(e) =>
                  void persist(
                    { macNewTabTarget: e.target.value === 'terminal' ? 'terminal' : 'markdown' },
                    '已更新新建标签偏好',
                  )
                }
              >
                <option value="terminal">终端</option>
                <option value="markdown">Markdown</option>
              </select>
            </label>
            <button type="button" onClick={() => void beginRecording('test')}>
              {recording?.commandId === 'test' ? '请按下组合键…' : '试按快捷键'}
            </button>
            {backup && (
              <button
                type="button"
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
            )}
          </div>
          {!standard && (
            <div className="keybindings-message">
              当前沿用旧键位。已取消 ⌘R 重载整个窗口，网页内用于刷新。
              <p>
                新版将非网页新建默认改为终端，⇧⌘T 恢复标签，⌥⇧⌘T 插入时间，⇧⌘S 另存为，⇧⌘X
                删除线，⌃Tab / ⌃⇧Tab 或 ⇧⌘[ / ] 切换标签。保留自定义键。
              </p>
              <button type="button" onClick={() => applyLayout(false)}>
                应用新版键位
              </button>
              {settings.macShortcutLayout === 'pending' && (
                <button
                  type="button"
                  onClick={() => void persist({ macShortcutLayout: 'classic' }, '已保留旧键位')}
                >
                  保留旧键位
                </button>
              )}
            </div>
          )}
          {paused.length > 0 && (
            <div className="keybindings-conflict">
              系统保护或自定义键优先，以下冲突键已暂停：
              {paused.map((o) => commands.find((c) => c.id === o.commandId)?.label).join('、')}
            </div>
          )}
        </>
      )}
      <div className="keybindings-toolbar">
        <input
          className="settings-select keybindings-search"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索命令或快捷键"
          aria-label="搜索快捷键"
        />
        <button
          type="button"
          disabled={overrides.length === 0 && (!mac || standard)}
          onClick={() => {
            setPendingConflict(null)
            if (mac) setConfirmReset(true)
            else void saveOverrides([], '已恢复全部默认快捷键；其他设置没有改变')
          }}
        >
          全部恢复默认
        </button>
      </div>
      {confirmReset && (
        <div className="keybindings-conflict">
          <span>
            将移除 {overrides.length} 项自定义并恢复新版出厂键。非网页新建目标与其他设置保持不变。
          </span>
          <button type="button" onClick={() => applyLayout(true)}>
            确认恢复
          </button>
          <button type="button" onClick={() => setConfirmReset(false)}>
            取消
          </button>
        </div>
      )}
      <div className="keybindings-toolbar">
        <select
          className="settings-select"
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
        {(['all', 'changed', 'shared', 'free'] as const).map((key, i) => (
          <button
            type="button"
            key={key}
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            {['全部', '自定义', '按焦点复用', '未绑定'][i]}
          </button>
        ))}
        <small>{configurableCommands.length} 项</small>
      </div>
      <p className="settings-description keybindings-help">
        “修改”替换主键，“＋”增加备用键，最多四个。Esc 取消，Delete
        清空。按键未送达时请检查系统快捷键。
      </p>
      <div className={`keybindings-sync-status is-${browserShortcutSync.status}`} role="status">
        <span>
          浏览器网页快捷键：
          {browserShortcutSync.status === 'synced'
            ? `已同步（版本 ${browserShortcutSync.configVersion}）`
            : browserShortcutSync.status === 'pending'
              ? '同步中…'
              : `同步失败：${browserShortcutSync.message ?? '未知错误'}`}
        </span>
        {browserShortcutSync.status === 'error' && (
          <button type="button" onClick={retryBrowserShortcutSync}>
            重试
          </button>
        )}
      </div>
      {orphanOverrides.length > 0 && (
        <div className="keybindings-conflict" role="alert">
          <span>
            发现 {orphanOverrides.length} 项已不存在命令的旧配置：
            {orphanOverrides.map((override) => override.commandId).join('、')}
          </span>
          <button
            type="button"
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
      )}
      {message && !pendingConflict && (
        <div ref={feedback} className="keybindings-message" role="status">
          {message}
        </div>
      )}
      {pendingConflict && (
        <div ref={feedback} className="keybindings-conflict" role="alert">
          <span>{message}</span>
          <button type="button" onClick={confirmConflict}>
            确认改绑
          </button>
          <button
            type="button"
            onClick={() => {
              setPendingConflict(null)
              setMessage('已取消改绑，原按键保持不变')
            }}
          >
            取消
          </button>
        </div>
      )}
      <div className="settings-group keybindings-list">
        {commandGroups.map(([category, groupCommands]) => (
          <div className="keybindings-command-group" key={category}>
            <div className="keybindings-category">{category}</div>
            {groupCommands.map((command) => {
              const policy = command.shortcutPolicy
              if (!policy) return null
              const bindings = effectiveBindingsForCommand(command, effective)
              const modified = overrides.some((override) => override.commandId === command.id)
              const isRecording = recording?.commandId === command.id
              return (
                <div className="settings-row keybindings-row" key={command.id}>
                  <div className="settings-label keybindings-command">
                    <span>{command.label}</span>
                    <span className="settings-description">
                      {command.id} · {SCOPE_LABELS[policy.scope]}
                      {modified ? ' · 已修改' : ' · 默认'}
                      {modified &&
                        ' · 默认键 ' +
                          (policy.defaultBindings.map((k) => formatKeyChord(k, mac)).join(' / ') ||
                            '无')}
                    </span>
                  </div>
                  <div className="settings-control keybindings-actions">
                    <kbd>
                      {isRecording
                        ? '请按下组合键…'
                        : bindings.length > 0
                          ? bindings.map((binding) => formatKeyChord(binding, mac)).join(' / ')
                          : '未设置'}
                    </kbd>
                    <button type="button" onClick={() => void beginRecording(command.id)}>
                      {isRecording ? '录制中' : '修改'}
                    </button>
                    <button
                      type="button"
                      aria-label={'添加备用键 ' + command.label}
                      disabled={!bindings.length || bindings.length >= MAX_BINDINGS_PER_COMMAND}
                      onClick={() => void beginRecording(command.id, true)}
                    >
                      ＋
                    </button>
                    <button
                      type="button"
                      disabled={!bindings.length}
                      onClick={() => propose(command.id, [])}
                    >
                      清空
                    </button>
                    <button
                      type="button"
                      disabled={!modified && !paused.some((o) => o.commandId === command.id)}
                      onClick={() => propose(command.id, policy.defaultBindings, true)}
                    >
                      恢复默认
                    </button>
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
