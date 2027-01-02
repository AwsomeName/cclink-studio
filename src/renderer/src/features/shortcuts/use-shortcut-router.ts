import { composerHandleOf } from '../agent-composer/composer-handle'
import { AGENT_FOLLOW_UP } from '../agent-conversations/follow-up-actions'
import { useToastStore } from '../../components/common/Toast'
import type { ContextTarget } from '../context-actions/context-target'
import { useEffect, useMemo, useRef, useState } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import {
  isMacPlatform,
  keyChordFromKeyboardEvent,
  keyChordId,
  type ShortcutScope,
} from '@shared/keybindings'
import { useCommandStore } from '../../stores/command-store'
import { useResolvedOverrides } from './use-resolved-overrides'
import { useTabStore } from '../../stores/tab-store'
import {
  getActiveEditorSurface,
  getFocusedEditorSurface,
  SEND_SELECTION_COMMAND_ID,
} from '../context-actions/editor-context-surface'
import {
  readTextSelection,
  resolveConversationSelection,
} from '../context-actions/conversation-selection'
import { terminalContextTarget } from '../context-actions/terminal-context-surface'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { isElementShown } from '../markdown/markdown-navigation'
import { useAppPageStore } from '../../stores/app-page-store'
import { VOICE_INPUT_TOGGLE_COMMAND } from '../voice-input/voice-input-commands'
import {
  isAnyFloatingSurfaceOpen,
  onlyPageSurfaceOpen,
} from '../../components/common/floating-surface-registry'
import { resolveEffectiveKeybindings } from './keybinding-resolver'
import type { EffectiveKeybinding } from './keybinding-resolver'
import { menuCommandIds, type MenuKeys } from '@shared/ipc/window'
import { formatKeyChord } from '@shared/keybindings'
import { consumeShortcutCaptureEvent, isShortcutCaptureActive } from './shortcut-capture'
import { recordRendererDiagnosticLog } from '../diagnostics/renderer-diagnostic-log'
import { createCommandHoldHint } from './command-hold-hint'
import type { ShortcutHelpContext } from './ShortcutHelp'

function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'),
  )
}

function activeShortcutScopes(target: EventTarget | null): Set<ShortcutScope> {
  if (target instanceof Element && target.closest('[data-agent-landmark="composer"]'))
    return new Set(['global', 'interface', 'agent'])
  const tab = useTabStore.getState().getActiveTab()
  const web =
    tab?.type === 'browser' &&
    (!(target instanceof Element) ||
      target === document.body ||
      !!target.closest('.editor-group.focused,.browser-toolbar-shell,.browser-strip-controls'))
  const scopes = new Set<ShortcutScope>(['global', web ? 'browser' : 'interface'])
  if (!tab) return scopes
  const surface = getActiveEditorSurface()
  const inEditor = surface?.isFocused?.() ?? false
  const inManuscript =
    tab.type === 'promotion' &&
    tab.writing &&
    target instanceof Element &&
    target.closest<HTMLElement>('[data-writing-tab-id]')?.dataset.writingTabId === tab.id
  const inFind =
    target instanceof Element &&
    !!target.closest('.page-bar-find,.markdown-find-bar,.terminal-find-bar,.cm-search')
  // A background editor cannot own the Git form, a search field or a text selection elsewhere.
  if (
    isTextEditingTarget(target) &&
    !inEditor &&
    !inManuscript &&
    !inFind &&
    !(target instanceof Element && surface && target.closest('.ProseMirror')) &&
    !web &&
    tab.type !== 'terminal' &&
    tab.type !== 'scheduled-task' &&
    tab.type !== 'media-production'
  )
    return scopes
  scopes.add('workbench')
  if (inEditor) {
    scopes.add('editor')
    if (surface?.runMarkdownAction) scopes.add('markdown')
  }
  if (
    tab.type === 'terminal' &&
    tab.terminal?.sessionId &&
    target instanceof Element &&
    target.closest<HTMLElement>('[data-terminal-session-id]')?.dataset.terminalSessionId ===
      tab.terminal.sessionId
  )
    scopes.add('terminal')
  return scopes
}

const SCOPE_PRIORITY: Record<ShortcutScope, number> = {
  agent: 70,
  interface: 25,
  markdown: 60,
  terminal: 50,
  browser: 50,
  editor: 40,
  workbench: 30,
  global: 20,
}

export function selectShortcutBinding(
  bindings: EffectiveKeybinding[],
  chordId: string,
  activeScopes: ReadonlySet<string>,
  editing: boolean,
  /**
   * 可选：更具体作用域的命令当前不可用时（例如 Markdown 插入时间要求光标在编辑器里），
   * 让同一按键落到下一个可用命令，而不是被静默吞掉。都不可用时仍返回最具体的一个。
   */
  isAvailable?: (binding: EffectiveKeybinding) => boolean,
): EffectiveKeybinding | undefined {
  const candidates = bindings
    .filter(
      (candidate) =>
        keyChordId(candidate.chord) === chordId &&
        activeScopes.has(candidate.scope) &&
        (!editing || candidate.inputPolicy === 'allow') &&
        // Toolbar controls share the composer landmark but do not own input-only bindings.
        (candidate.scope !== 'agent' || !isAvailable || isAvailable(candidate)),
    )
    .sort((left, right) => SCOPE_PRIORITY[right.scope] - SCOPE_PRIORITY[left.scope])
  if (!isAvailable || candidates.length < 2) return candidates[0]
  if (candidates[0].commandId !== 'markdown.insertTime') return candidates[0]
  return candidates.find((candidate) => isAvailable(candidate)) ?? candidates[0]
}

/** 补充当前任务需要路由稍后提供的会话目标，不能提前用空目标判断。 */
export function isShortcutBindingAvailable(binding: EffectiveKeybinding): boolean {
  return (
    binding.commandId === AGENT_FOLLOW_UP.supplement.id ||
    isShortcutCommandAvailable(binding.commandId)
  )
}

function isShortcutCommandAvailable(commandId: string): boolean {
  const command = useCommandStore
    .getState()
    .commands.find((candidate) => candidate.id === commandId)
  if (!command) return false
  try {
    const context = { source: 'shortcut' as const }
    if (command.visible && !command.visible(context)) return false
    const availability = command.enabled?.(context) ?? true
    return typeof availability === 'boolean' ? availability : availability.enabled
  } catch {
    return false
  }
}

const REOPEN_TAB = 'workbench.reopenClosedTab'
const PROJECT_CYCLE_COMMANDS = ['workspace.nextProject', 'workspace.prevProject']

// 个人微信整页也会登记浮层。恢复标签、切换项目可离开该页面，但不能穿过其上的菜单或弹窗。
function blocksFloatingShortcut(commandId: string, open: boolean): boolean {
  return (
    open &&
    !(
      (commandId === REOPEN_TAB || PROJECT_CYCLE_COMMANDS.includes(commandId)) &&
      useAppPageStore.getState().page === 'wechat' &&
      onlyPageSurfaceOpen()
    )
  )
}

export function shouldSuppressShortcutForUi(input: {
  commandId: string
  paletteOpen: boolean
  contextMenuOpen: boolean
  floatingSurfaceOpen: boolean
  dialogOpen: boolean
}): boolean {
  if (input.paletteOpen && input.commandId !== 'workbench.showCommands') return true
  return (
    input.contextMenuOpen ||
    blocksFloatingShortcut(input.commandId, input.floatingSurfaceOpen) ||
    input.dialogOpen
  )
}

/** Studio 设置与记忆页里能用的快捷键：允许恢复并展示 Tab，其他隐藏 Tab 的操作仍拦截。 */
const SETTINGS_PAGE_COMMANDS = new Set([
  REOPEN_TAB,
  ...PROJECT_CYCLE_COMMANDS,
  'workbench.toggleSidebar',
  'workbench.toggleAgentPanel',
  'agent.newConversation',
  'agent.showConversations',
  VOICE_INPUT_TOGGLE_COMMAND,
])

export function isCommandBlockedBySettings(commandId: string, scope?: ShortcutScope): boolean {
  const page = useAppPageStore.getState().page
  return (
    (page === 'settings' || page === 'memory') &&
    scope !== 'agent' &&
    !(
      commandId === SEND_SELECTION_COMMAND_ID &&
      readTextSelection()?.kind === 'conversation-selection'
    ) &&
    !SETTINGS_PAGE_COMMANDS.has(commandId)
  )
}

const FOCUS_COMPOSER_COMMAND = 'agent.focusComposer'

function isBlankDocument(target: EventTarget | null): boolean {
  return target === document.body || target === document.documentElement
}

/** Plain Enter with no focused control, no open layer and a composer ready to take focus. */
function shouldEnterFocusComposer(event: KeyboardEvent): boolean {
  return (
    event.key === 'Enter' &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    isBlankDocument(event.target) &&
    (!document.activeElement || isBlankDocument(document.activeElement)) &&
    !shouldSuppressShortcutForUi({
      commandId: FOCUS_COMPOSER_COMMAND,
      paletteOpen: useCommandStore.getState().paletteOpen,
      contextMenuOpen: useContextMenuStore.getState().open,
      floatingSurfaceOpen: isAnyFloatingSurfaceOpen(),
      // Some layers stay mounted while hidden or don't register as floating surfaces.
      dialogOpen: Array.from(
        document.querySelectorAll(
          '[role="dialog"], [aria-modal="true"], dialog[open], [role="menu"], [role="alertdialog"], [popover]',
        ),
      ).some(isElementShown),
    }) &&
    isShortcutCommandAvailable(FOCUS_COMPOSER_COMMAND)
  )
}

export function composerCommandTarget(target: EventTarget | null): ContextTarget | undefined {
  const data =
    target instanceof Element
      ? target.closest<HTMLElement>('[data-agent-landmark="composer"]')?.dataset
      : undefined
  const id = data?.agentCommandConversation
  if (!id) return
  if (data.agentCommandHost === 'codexhost') {
    if (!data.agentCommandWorkspace) return
    return {
      kind: 'codexhost-thread',
      workspaceKey: data.agentCommandWorkspace,
      sessionId: id,
      turnId: data.agentCommandRun,
      epoch: data.agentCommandEpoch,
    }
  }
  return {
    kind: 'thread',
    conversationId: id,
    activeRunId: data.agentCommandRun ?? null,
    workspaceKey: data.agentCommandWorkspace ?? null,
  }
}

function shortcutHelpContext(
  target: EventTarget | null,
  nativeBrowser = false,
): ShortcutHelpContext {
  const tab = useTabStore.getState().getActiveTab()
  const scopes = activeShortcutScopes(nativeBrowser ? null : target)
  return {
    title: scopes.has('agent')
      ? 'Agent'
      : scopes.has('markdown')
        ? 'Markdown'
        : scopes.has('browser')
          ? '浏览器'
          : scopes.has('terminal')
            ? '终端'
            : 'Studio',
    tabId: tab?.id ?? null,
    scopes,
    editing: nativeBrowser || isTextEditingTarget(target),
    nativeBrowser,
    commandContext: {
      source: 'shortcut',
      target:
        tab && scopes.has('terminal') ? terminalContextTarget(tab) : composerCommandTarget(target),
    },
  }
}

export function useShortcutRouter(): ShortcutHelpContext | null {
  const [help, setHelp] = useState<ShortcutHelpContext | null>(null)
  // Outlives the listener effect: bindings can change while Enter is still held.
  const enterFocusedComposer = useRef(false)
  const commands = useCommandStore((state) => state.commands)
  const executeCommand = useCommandStore((state) => state.executeCommand)
  const overrides = useResolvedOverrides()
  const terminalOverride = overrides.some((o) => o.commandId === 'terminal.sendSelectionToAgent')
  const bindings = useMemo(
    () => resolveEffectiveKeybindings(commands, overrides),
    [commands, overrides],
  )

  useEffect(() => {
    if (!isMacPlatform(navigator.platform) || !window.cclinkStudio.window?.syncMenuKeys) return
    const keys: MenuKeys = {}
    for (const id of menuCommandIds) {
      const binding = bindings.find((b) => b.commandId === id)
      if (binding) keys[id] = formatKeyChord(binding.chord, true)
    }
    void window.cclinkStudio.window
      .syncMenuKeys(keys)
      .catch(() => recordRendererDiagnosticLog('warn', ['[Menu]', 'sync-failed']))
    return window.cclinkStudio.window.onMenuCommand((id) => {
      if (id === 'editor.selectAll' && !getFocusedEditorSurface()) {
        // Native Edit menu outside a document (search fields, Agent drafts, etc.).
        document.execCommand('selectAll')
        return
      }
      if (
        isShortcutCaptureActive() ||
        isCommandBlockedBySettings(id) ||
        useCommandStore.getState().paletteOpen ||
        useContextMenuStore.getState().open ||
        blocksFloatingShortcut(id, isAnyFloatingSurfaceOpen()) ||
        document.querySelector('[role="dialog"],[aria-modal="true"]')
      )
        return
      void executeCommand(id, { source: 'toolbar' }).then((result) => {
        if (!result.ok && result.message) useToastStore.getState().show(result.message, 'warning')
      })
    })
  }, [bindings, executeCommand])
  useEffect(() => {
    const mac = isMacPlatform(navigator.platform)
    let pendingHelp: ShortcutHelpContext | null = null
    let inputRevision = 0
    const hold = createCommandHoldHint({
      canShow: () =>
        Boolean(pendingHelp) &&
        useAppPageStore.getState().page !== 'settings' &&
        useAppPageStore.getState().page !== 'memory' &&
        (useTabStore.getState().activeTabId ?? null) === pendingHelp?.tabId &&
        !useCommandStore.getState().paletteOpen &&
        !useContextMenuStore.getState().open &&
        !isAnyFloatingSurfaceOpen() &&
        !document.querySelector('[role="dialog"], [aria-modal="true"]'),
      show: () => {
        setHelp(pendingHelp)
      },
      hide: () => setHelp(null),
    })
    const resetHold = (): void => {
      inputRevision += 1
      hold.release()
    }
    const cancelHold = (): void => {
      inputRevision += 1
      hold.cancel()
    }
    const releaseHold = (event: KeyboardEvent): void => {
      if (event.key === 'Enter') enterFocusedComposer.current = false
      if (event.key === 'Meta' || !event.metaKey) resetHold()
    }
    const releaseAllKeys = (): void => {
      enterFocusedComposer.current = false
      resetHold()
    }
    const route = (event: KeyboardEvent): void => {
      if (event.target instanceof Element && event.target.closest('[data-remote-desktop-screen]'))
        return
      if (
        event.target instanceof Element &&
        event.target.closest('[data-workspace-brief-editor]') &&
        (event.metaKey || event.ctrlKey) &&
        ['s', 'Enter'].includes(event.key)
      )
        return
      inputRevision += 1
      if (consumeShortcutCaptureEvent(event)) {
        hold.release()
        return
      }
      // Some IME keydowns lack isComposing. Keep them out of global fallback and shortcut hints.
      const composer = composerHandleOf(document.activeElement)
      if (composer?.isComposing) {
        hold.cancel()
        return
      }
      if (
        mac &&
        event.key === 'Meta' &&
        !event.repeat &&
        !event.isComposing &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.defaultPrevented
      ) {
        pendingHelp = shortcutHelpContext(event.target)
        hold.press()
      } else if (event.key !== 'Meta' || event.isComposing) {
        hold.cancel()
      }
      // The macOS Edit menu omits the native Cmd+A accelerator so Markdown
      // can expand selections in stages. Plain text fields need a single step;
      // xterm owns Cmd+A on its hidden textarea.
      const macSelectAll =
        mac &&
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        event.code === 'KeyA' &&
        !event.defaultPrevented
      if (macSelectAll && composer && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!event.repeat) composer.select()
        return
      }
      if (
        macSelectAll &&
        (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) &&
        event.target === document.activeElement &&
        !event.target.closest('.xterm')
      ) {
        if (event.isComposing || event.keyCode === 229) return
        event.preventDefault()
        event.stopImmediatePropagation()
        if (!event.repeat) event.target.select()
        return
      }
      if (
        macSelectAll &&
        event.target instanceof Element &&
        event.target.matches('.tiptap.ProseMirror[contenteditable="true"]') &&
        getFocusedEditorSurface()?.runMarkdownAction
      ) {
        event.preventDefault()
        event.stopImmediatePropagation()
        if (
          event.repeat ||
          event.isComposing ||
          event.keyCode === 229 ||
          useCommandStore.getState().paletteOpen ||
          useContextMenuStore.getState().open ||
          isAnyFloatingSurfaceOpen() ||
          document.querySelector('[role="dialog"],[aria-modal="true"]')
        )
          return
        void executeCommand('editor.selectAll', { source: 'shortcut' })
        return
      }
      if (event.key === 'Enter') {
        if (!event.repeat) enterFocusedComposer.current = false
        else if (enterFocusedComposer.current) {
          // Still the press that moved focus: it must not send, pick a candidate or add a line.
          event.preventDefault()
          event.stopImmediatePropagation()
          return
        }
      }
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat)
        return
      if (shouldEnterFocusComposer(event)) {
        event.preventDefault()
        event.stopImmediatePropagation()
        enterFocusedComposer.current = true
        void executeCommand(FOCUS_COMPOSER_COMMAND, { source: 'shortcut' })
        return
      }
      const chord = keyChordFromKeyboardEvent(event, isMacPlatform(navigator.platform))
      if (!chord) return
      const chordId = keyChordId(chord)
      const editing = isTextEditingTarget(event.target)
      const scopes = activeShortcutScopes(event.target)
      // A browser Tab can remain active while a reply is selected in the side panel.
      if (
        scopes.has('browser') &&
        event.target === document.body &&
        bindings.some(
          (b) => b.commandId === SEND_SELECTION_COMMAND_ID && keyChordId(b.chord) === chordId,
        ) &&
        readTextSelection()?.kind === 'conversation-selection'
      ) {
        scopes.delete('browser')
        scopes.add('interface')
      }
      const binding = selectShortcutBinding(
        bindings,
        chordId,
        scopes,
        editing,
        isShortcutBindingAvailable,
      )
      if (!binding || isCommandBlockedBySettings(binding.commandId, binding.scope)) return
      if (
        binding.commandId === 'window.reload' &&
        useTabStore.getState().getActiveTab()?.type === 'browser'
      )
        return
      // Source Markdown exposes only a subset of the rich editor actions. Leave unused
      // shortcuts (especially undo/redo) to the focused CodeMirror instance.
      if (binding.scope === 'markdown' && !isShortcutBindingAvailable(binding)) {
        const surface = getActiveEditorSurface()
        if (surface?.supportsMarkdownAction) return
      }
      const commandState = useCommandStore.getState()
      if (
        shouldSuppressShortcutForUi({
          commandId: binding.commandId,
          paletteOpen: commandState.paletteOpen,
          contextMenuOpen: useContextMenuStore.getState().open,
          floatingSurfaceOpen: isAnyFloatingSurfaceOpen(),
          dialogOpen: Boolean(document.querySelector('[role="dialog"], [aria-modal="true"]')),
        })
      ) {
        return
      }
      let target: ContextTarget | undefined
      if (
        binding.commandId === SEND_SELECTION_COMMAND_ID ||
        binding.commandId === 'terminal.sendSelectionToAgent'
      ) {
        const selection = resolveConversationSelection(event.target)
        if (selection === undefined) return
        if (
          selection?.kind === 'terminal' &&
          (!mac || (terminalOverride && binding.commandId === SEND_SELECTION_COMMAND_ID))
        )
          return
        if (selection === null) {
          event.preventDefault()
          event.stopImmediatePropagation()
          useToastStore.getState().show('先选中要发送到会话的内容', 'info')
          return
        }
        target = selection
      } else if (binding.scope === 'agent') target = composerCommandTarget(event.target)
      else if (binding.scope === 'terminal') {
        const tab = useTabStore.getState().getActiveTab()
        if (tab) target = terminalContextTarget(tab)
      }
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      if (binding.commandId === AGENT_FOLLOW_UP.supplement.id && !target) {
        useToastStore.getState().show('当前会话暂不支持补充当前任务，草稿已保留', 'warning')
        return
      }
      void executeCommand(binding.commandId, { source: 'shortcut', target }).then((result) => {
        if (result.ok) return
        if (result.message) useToastStore.getState().show(result.message, 'warning')
        recordRendererDiagnosticLog('warn', [
          '[ShortcutRouter]',
          binding.commandId,
          binding.scope,
          chordId,
          result.reason ?? 'failed',
        ])
      })
    }
    const removeNativeHint = window.cclinkStudio.browser.onShortcutHelpInput?.((payload) => {
      if (!mac) return
      const tab = useTabStore.getState().getActiveTab()
      if (
        tab?.id !== payload.tabId ||
        tab.type !== 'browser' ||
        !tab.workspaceRef ||
        workspaceRefKey(tab.workspaceRef) !== payload.workspaceKey
      )
        return
      const revision = ++inputRevision
      if (payload.phase !== 'start') {
        if (payload.phase === 'release') hold.release()
        else hold.cancel()
        return
      }
      void window.cclinkStudio.browser
        .getRuntimeIdentity(payload.tabId)
        .then((identity) => {
          if (
            revision !== inputRevision ||
            identity?.runtimeGeneration !== payload.runtimeGeneration ||
            identity?.workspaceKey !== payload.workspaceKey ||
            useTabStore.getState().activeTabId !== payload.tabId
          )
            return
          pendingHelp = shortcutHelpContext(null, true)
          hold.press()
        })
        .catch(() => {
          if (revision === inputRevision) hold.release()
        })
    })
    const removeTabListener = useTabStore.subscribe((state, previous) => {
      if (state.activeTabId !== previous.activeTabId) resetHold()
    })
    window.addEventListener('keydown', route, true)
    window.addEventListener('keyup', releaseHold, true)
    window.addEventListener('blur', releaseAllKeys)
    window.addEventListener('pointerdown', cancelHold, true)
    window.addEventListener('focusin', cancelHold)
    document.addEventListener('visibilitychange', releaseAllKeys)
    return () => {
      hold.release()
      inputRevision += 1
      removeNativeHint?.()
      removeTabListener()
      window.removeEventListener('keydown', route, true)
      window.removeEventListener('keyup', releaseHold, true)
      window.removeEventListener('blur', releaseAllKeys)
      window.removeEventListener('pointerdown', cancelHold, true)
      window.removeEventListener('focusin', cancelHold)
      document.removeEventListener('visibilitychange', releaseAllKeys)
    }
  }, [bindings, executeCommand, terminalOverride])
  return help
}
