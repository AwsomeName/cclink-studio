import { useEffect, useMemo, useRef } from 'react'
import { isBrowserPageCommand } from '@shared/ipc/browser'
import { useAppPageStore } from '../../stores/app-page-store'
import { isAnyFloatingSurfaceOpen } from '../../components/common/floating-surface-registry'
import { useToastStore } from '../../components/common/Toast'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { isShortcutCaptureActive } from '../shortcuts/shortcut-capture'
import { macKeyboard, keyChordId } from '@shared/keybindings'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useCommandStore } from '../../stores/command-store'
import { useResolvedOverrides } from '../../features/shortcuts/use-resolved-overrides'
import { useTabStore } from '../../stores/tab-store'
import { effectiveBindingsForCommand } from '../shortcuts/keybinding-resolver'
import { useBrowserFindStore } from './browser-find-store'
import { recordRendererDiagnosticLog } from '../diagnostics/renderer-diagnostic-log'

let nextShortcutConfigVersion = Date.now()

export function useBrowserFindBridge(): void {
  const commands = useCommandStore((state) => state.commands)
  const overrides = useResolvedOverrides()
  const syncRevision = useBrowserFindStore((state) => state.shortcutSyncRevision)
  const findCommand = commands.find((command) => command.id === 'workbench.find')
  const bindings = useMemo(
    () => (findCommand ? effectiveBindingsForCommand(findCommand, overrides) : []),
    [findCommand, overrides],
  )
  const newTabCommand = commands.find((command) => command.id === 'workbench.newTab')
  const newTabBindings = useMemo(
    () => (newTabCommand ? effectiveBindingsForCommand(newTabCommand, overrides) : []),
    [newTabCommand, overrides],
  )
  const pageBindings = useMemo(
    () =>
      macKeyboard()
        ? commands.flatMap((command) =>
            isBrowserPageCommand(command.id)
              ? [
                  {
                    commandId: command.id,
                    bindings: effectiveBindingsForCommand(command, overrides),
                  },
                ]
              : [],
          )
        : [],
    [commands, overrides],
  )
  const bindingKey =
    JSON.stringify(pageBindings) +
    [bindings, newTabBindings].map((chords) => chords.map(keyChordId).join('|')).join(';')
  const appliedConfigVersionRef = useRef<number | null>(null)

  useEffect(() => {
    if (!findCommand) return
    const configVersion = ++nextShortcutConfigVersion
    appliedConfigVersionRef.current = null
    let cancelled = false
    useBrowserFindStore.getState().setShortcutSync({
      status: 'pending',
      configVersion,
      message: null,
    })
    void window.cclinkStudio.browser
      .syncFindShortcut({ configVersion, bindings, newTabBindings, pageBindings })
      .then((result) => {
        if (cancelled) return
        if (result.appliedConfigVersion !== configVersion) {
          throw new Error('主进程未确认当前快捷键版本')
        }
        appliedConfigVersionRef.current = configVersion
        useBrowserFindStore.getState().setShortcutSync({
          status: 'synced',
          configVersion,
          message: null,
        })
      })
      .catch((error) => {
        if (cancelled) return
        recordRendererDiagnosticLog('warn', [
          '[BrowserShortcut]',
          'workbench.find',
          'browser-sync-failed',
          configVersion,
        ])
        useBrowserFindStore.getState().setShortcutSync({
          status: 'error',
          configVersion,
          message: error instanceof Error ? error.message : '浏览器快捷键同步失败',
        })
      })
    return () => {
      appliedConfigVersionRef.current = null
      cancelled = true
    }
  }, [bindingKey, findCommand, syncRevision])

  useEffect(() => {
    let sequence = 0
    let revision = 0
    const invalidate = () => {
      revision++
    }
    window.addEventListener('focus', invalidate)
    window.addEventListener('focusin', invalidate)
    window.addEventListener('pointerdown', invalidate, true)
    const off = useTabStore.subscribe((next, prev) => {
      if (next.activeTabId !== prev.activeTabId) revision++
    })
    const remove = window.cclinkStudio.browser.onFindShortcutTriggered((payload) => {
      const stamp = revision
      const current = () => {
        const tab = useTabStore.getState().getActiveTab()
        return (
          stamp === revision &&
          appliedConfigVersionRef.current === payload.configVersion &&
          tab?.id === payload.tabId &&
          tab.type === 'browser' &&
          tab.workspaceRef &&
          workspaceRefKey(tab.workspaceRef) === payload.workspaceKey &&
          !isShortcutCaptureActive() &&
          !useCommandStore.getState().paletteOpen &&
          !useContextMenuStore.getState().open &&
          !isAnyFloatingSurfaceOpen() &&
          useAppPageStore.getState().page !== 'settings' &&
          useAppPageStore.getState().page !== 'memory' &&
          !document.querySelector('[role="dialog"],[aria-modal="true"]')
        )
      }
      if (!current() || payload.triggerSequence <= sequence) return
      sequence = payload.triggerSequence
      void window.cclinkStudio.browser
        .getRuntimeIdentity(payload.tabId)
        .then((identity) => {
          if (
            !current() ||
            payload.triggerSequence !== sequence ||
            identity?.runtimeGeneration !== payload.runtimeGeneration ||
            identity.workspaceKey !== payload.workspaceKey
          )
            return
          // Never re-evaluate a page-originated new-tab request as a shell command.
          const id = payload.commandId === 'workbench.newTab' ? 'browser.newTab' : payload.commandId
          return useCommandStore
            .getState()
            .executeCommand(id, { source: 'shortcut' })
            .then((result) => {
              if (!result.ok && result.message)
                useToastStore.getState().show(result.message, 'warning')
            })
        })
        .catch(() =>
          recordRendererDiagnosticLog('warn', [
            '[BrowserShortcut]',
            payload.commandId,
            'stale-surface',
          ]),
        )
    })
    return () => {
      revision++
      window.removeEventListener('focus', invalidate)
      window.removeEventListener('focusin', invalidate)
      window.removeEventListener('pointerdown', invalidate, true)
      off()
      remove()
    }
  }, [])

  useEffect(() => {
    return window.cclinkStudio.browser.onFindResult((payload) => {
      const state = useTabStore.getState()
      const tab = state.tabs.find((candidate) => candidate.id === payload.tabId)
      if (
        state.activeTabId !== payload.tabId ||
        tab?.type !== 'browser' ||
        !tab.workspaceRef ||
        workspaceRefKey(tab.workspaceRef) !== payload.workspaceKey
      ) {
        return
      }
      useBrowserFindStore.getState().applyResult(payload.tabId, payload)
    })
  }, [])
}
