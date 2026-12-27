import { useEffect } from 'react'
import { useCommandStore } from '../../stores/command-store'
import { useMenuContributionRegistry } from './menu-contribution-registry'
import {
  contextActionCommands,
  contextActionContributions,
  contextActionExternalCommandIds,
} from './context-action-catalog'
import { validateContextActionCatalog } from './context-action-catalog-validation'
import { useContextActionDiagnosticsStore } from './context-action-diagnostics'
import { useContextMenuStore } from './context-menu-store'
import {
  invalidateNativeEdit,
  isContextMenuKeyboardEvent,
  isNativeEditableInputTarget,
} from '@shared/native-edit-target'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'

// Standard text inputs inside Sidebar/SettingsRow/FileTree must reach Electron's native
// editing menu instead of being swallowed by ancestor business context menus.
export function allowNativeEditableInputMenu(event: MouseEvent | KeyboardEvent): void {
  if (event instanceof KeyboardEvent && !isContextMenuKeyboardEvent(event)) return
  if (!isNativeEditableInputTarget(event.target)) return
  const targetElement =
    event.target instanceof Element
      ? event.target
      : event.target instanceof Node
        ? event.target.parentElement
        : null
  const menuState = useContextMenuStore.getState()
  // Dismiss any open React menu outside the target so keyboard/assistive contextmenu
  // triggers never leave two menus open, while preserving inline rename inputs inside the host.
  if (menuState.open && !targetElement?.closest('.unified-context-menu')) {
    menuState.hide('native-browser-menu')
  }
  event.stopPropagation()
}

// Existing editor, file preview and image card menus take precedence. Pick up images
// without a dedicated surface, including attachment previews, screenshots and remote files.
function showUnhandledImageMenu(event: MouseEvent): void {
  if (event.defaultPrevented || !(event.target instanceof Element)) return
  const image =
    event.target instanceof HTMLImageElement
      ? event.target
      : event.target.closest('[data-image-stage]')?.querySelector('img')
  if (!image?.naturalWidth) return
  event.preventDefault()
  useContextMenuStore.getState().show({
    target: {
      kind: 'rendered-image',
      workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
      imageSrc: image.currentSrc,
    },
    x: event.clientX,
    y: event.clientY,
    focusReturn: image,
  })
}

export function useRegisterContextActions(): void {
  const registerCommands = useCommandStore((state) => state.registerCommands)
  const unregisterCommand = useCommandStore((state) => state.unregisterCommand)
  const registerContributions = useMenuContributionRegistry((state) => state.registerContributions)
  const unregisterContributions = useMenuContributionRegistry(
    (state) => state.unregisterContributions,
  )

  useEffect(() => {
    const issues = validateContextActionCatalog({
      commands: contextActionCommands,
      contributions: contextActionContributions,
      externalCommandIds: contextActionExternalCommandIds,
    })
    issues.forEach((issue) => {
      useContextActionDiagnosticsStore.getState().record({
        kind: 'menu-build-failed',
        contributionId: issue.id,
        message: `${issue.code}: ${issue.message}`,
      })
    })
    if (issues.length > 0) console.error('[ContextActions] Catalog 校验失败', issues)
    registerCommands(contextActionCommands)
    registerContributions(contextActionContributions)
    const cancelNativeEdit = () => window.dispatchEvent(new Event(invalidateNativeEdit))
    const unsubscribe = useWorkspaceStore.subscribe((state, previous) => {
      if (state.generation !== previous.generation) cancelNativeEdit()
    })
    const unsubscribeMenu = useContextMenuStore.subscribe((state, previous) => {
      if (state.menuId !== previous.menuId) cancelNativeEdit()
    })
    document.addEventListener('keydown', allowNativeEditableInputMenu, true)
    document.addEventListener('contextmenu', allowNativeEditableInputMenu, true)
    document.addEventListener('contextmenu', showUnhandledImageMenu)
    return () => {
      unsubscribe()
      unsubscribeMenu()
      cancelNativeEdit()
      document.removeEventListener('keydown', allowNativeEditableInputMenu, true)
      document.removeEventListener('contextmenu', allowNativeEditableInputMenu, true)
      document.removeEventListener('contextmenu', showUnhandledImageMenu)
      contextActionCommands.forEach((command) => unregisterCommand(command.id))
      unregisterContributions(contextActionContributions.map((item) => item.id))
    }
  }, [registerCommands, registerContributions, unregisterCommand, unregisterContributions])
}
