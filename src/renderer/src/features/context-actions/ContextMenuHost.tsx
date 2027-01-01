import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useCommandStore } from '../../stores/command-store'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../stores/workspace-store'
import { IconCheck } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useContextMenuStore } from './context-menu-store'
import { useMenuContributionRegistry } from './menu-contribution-registry'
import { findBoundaryEnabledIndex, findNextEnabledIndex, fitMenuPosition } from './menu-position'
import { targetMatchesWorkspace, type CommandContext } from './context-target'
import { resolveContextMenu, type ResolvedContextMenuItem } from './resolve-context-menu'
import { useContextActionDiagnosticsStore } from './context-action-diagnostics'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'

type MenuRow = ResolvedContextMenuItem & {
  key?: string
  icon?: string
  /** Set on a second-level row. */
  choice?: string
  back?: boolean
}

function MenuShortcut({ commandId }: { commandId: string }) {
  const label = useCommandShortcutLabel(commandId)
  return label ? <span className="context-menu-key">{label}</span> : null
}

export function ContextMenuHost(): React.ReactElement | null {
  const open = useContextMenuStore((state) => state.open)
  const menuId = useContextMenuStore((state) => state.menuId)
  const x = useContextMenuStore((state) => state.x)
  const y = useContextMenuStore((state) => state.y)
  const rowAnchor = useContextMenuStore((state) => state.rowAnchor)
  const target = useContextMenuStore((state) => state.target)
  const editingContributionId = useContextMenuStore((state) => state.editingContributionId)
  const choosingContributionId = useContextMenuStore((state) => state.choosingContributionId)
  const setChoosing = useContextMenuStore((state) => state.setChoosing)
  const inputValue = useContextMenuStore((state) => state.inputValue)
  const workspaceTarget = useContextMenuStore((s) => s.workspaceTarget)
  const generationAtOpen = workspaceTarget?.generation
  const generation = useWorkspaceStore((state) => state.generation)
  const workspaceKeyAtOpen = useContextMenuStore((state) => state.workspaceKeyAtOpen)
  const hide = useContextMenuStore((state) => state.hide)
  const beginInlineEdit = useContextMenuStore((state) => state.beginInlineEdit)
  const setInputValue = useContextMenuStore((state) => state.setInputValue)
  const cancelInlineEdit = useContextMenuStore((state) => state.cancelInlineEdit)
  const commands = useCommandStore((state) => state.commands)
  const executeCommand = useCommandStore((state) => state.executeCommand)
  const contributions = useMenuContributionRegistry((state) => state.contributions)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const menuRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })
  const [selectedIndex, setSelectedIndex] = useState(0)

  useEscapeDismiss(open, () => {
    if (editingContributionId) {
      cancelInlineEdit()
      requestAnimationFrame(() => {
        menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]')[selectedIndex]?.focus()
      })
      return
    }
    if (choosingContributionId) {
      setChoosing(null)
      return
    }
    hide('escape')
  })

  const context = useMemo<CommandContext | null>(
    () => (target ? { source: 'context-menu', target } : null),
    [target],
  )

  const resolution = useMemo(() => {
    if (!context) return { items: [], failures: [] }
    return resolveContextMenu({ contributions, commands, context })
  }, [commands, context, contributions])
  // A second-level list reuses the same rows, so focus and keyboard handling stay identical.
  const items = useMemo<MenuRow[]>(() => {
    const parent = resolution.items.find((item) => item.contribution.id === choosingContributionId)
    const choices = parent && context ? parent.contribution.choices?.(context) : null
    if (!parent || !choices?.length) return resolution.items
    return [
      { ...parent, key: `${parent.contribution.id}:back`, label: '返回', icon: '‹', back: true },
      ...choices.map((choice) => ({
        ...parent,
        key: `${parent.contribution.id}:${choice.value}`,
        label: choice.label,
        icon: '',
        choice: choice.value,
      })),
    ]
  }, [choosingContributionId, context, resolution.items])

  useEffect(() => {
    if (!open || !target) return
    resolution.failures.forEach((failure) => {
      useContextActionDiagnosticsStore.getState().record({
        kind: 'menu-build-failed',
        commandId: failure.commandId,
        contributionId: failure.contributionId,
        targetKind: target.kind,
        message: failure.message,
      })
    })
  }, [menuId, open, resolution.failures, target])

  useLayoutEffect(() => {
    if (!open || !menuRef.current) return
    const row = rowAnchor?.element.getBoundingClientRect()
    menuRef.current.style.width = row ? Math.min(row.width, row.width < 228 ? 184 : 192) + 'px' : ''
    const rect = menuRef.current.getBoundingClientRect()
    setPosition(
      fitMenuPosition({
        x: row ? row.right - rect.width : x,
        y: row
          ? row.bottom + rect.height + 10 <= window.innerHeight
            ? row.bottom + 2
            : row.top - rect.height - 2
          : y,
        margin: row ? 3 : undefined,
        menuWidth: rect.width,
        menuHeight: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }),
    )
  }, [editingContributionId, items.length, menuId, open, x, y, rowAnchor])

  useEffect(() => {
    if (!rowAnchor) return
    const dismiss = (event: Event) => {
      if (
        event.type === 'resize' ||
        (event.target instanceof Node && event.target.contains(rowAnchor.element))
      )
        hide('target-invalidated')
    }
    document.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
    }
  }, [rowAnchor, hide])

  useLayoutEffect(() => {
    if (!open || editingContributionId) return
    // The first row can be Stop. Enter should open the conversation by default.
    const firstEnabled = items.findIndex(
      (item) => item.enabled && (!rowAnchor || item.risk !== 'destructive'),
    )
    setSelectedIndex(firstEnabled >= 0 ? firstEnabled : 0)
    const focusFirstEnabled = (): void => {
      menuRef.current
        ?.querySelectorAll<HTMLElement>('[role^="menuitem"]')
        [Math.max(0, firstEnabled)]?.focus()
    }
    focusFirstEnabled()
    const frame = requestAnimationFrame(() => {
      if (!menuRef.current?.contains(document.activeElement)) focusFirstEnabled()
    })
    return () => cancelAnimationFrame(frame)
  }, [editingContributionId, items, menuId, open, rowAnchor])

  useEffect(() => {
    if (!open) return
    const currentWorkspaceKey = workspaceRefKey(activeWorkspaceRef)
    if (
      generation !== generationAtOpen ||
      currentWorkspaceKey !== workspaceKeyAtOpen ||
      (target && !targetMatchesWorkspace(target, currentWorkspaceKey))
    ) {
      hide('workspace-switch')
      return
    }
  }, [activeWorkspaceRef, hide, open, target, workspaceKeyAtOpen, generation, generationAtOpen])

  useLayoutEffect(() => {
    if (!editingContributionId || !inputRef.current) return
    inputRef.current.focus()
    inputRef.current.select()
  }, [editingContributionId])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent): void => {
      if (!menuRef.current?.contains(event.target as Node)) hide('outside')
    }
    const handleBlur = (): void => hide('blur')
    document.addEventListener('mousedown', handlePointerDown)
    window.addEventListener('blur', handleBlur)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      window.removeEventListener('blur', handleBlur)
    }
  }, [hide, open])

  if (!open || !context || !target || items.length === 0) return null

  const execute = async (item: ResolvedContextMenuItem, value?: string): Promise<void> => {
    if (!item.enabled) return
    hide('execute')
    const result = await executeCommand(item.commandId, {
      ...context,
      workspaceTarget,
      inputValue: value,
    })
    if (!workspaceTarget || !isWorkspaceTargetCurrent(workspaceTarget)) return
    if (result.ok) rowAnchor?.onExecuted(item.commandId)
    else {
      useToastStore.getState().show(result.message ?? '操作无法完成', 'error')
    }
  }

  const activate = (item: MenuRow): void => {
    if (!item.enabled) return
    if (item.back) setChoosing(null)
    else if (item.choice !== undefined) void execute(item, item.choice)
    else if (item.contribution.inlineInput && rowAnchor?.beginRename) {
      hide('execute')
      rowAnchor.beginRename()
    } else if (item.contribution.inlineInput)
      beginInlineEdit(item.contribution.id, item.contribution.inlineInput.initialValue(context))
    else if (item.contribution.choices?.(context)?.length) setChoosing(item.contribution.id)
    else void execute(item)
  }

  const moveSelection = (direction: 1 | -1): void => {
    const menuItems = menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]')
    const focusedIndex = menuItems
      ? Array.from(menuItems).indexOf(document.activeElement as HTMLElement)
      : -1
    const next = findNextEnabledIndex(
      items.map((item) => item.enabled),
      focusedIndex >= 0 ? focusedIndex : selectedIndex,
      direction,
    )
    if (next < 0) return
    setSelectedIndex(next)
    menuItems?.[next]?.focus()
  }

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if (editingContributionId) {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        cancelInlineEdit()
        requestAnimationFrame(() => {
          menuRef.current
            ?.querySelectorAll<HTMLElement>('[role^="menuitem"]')
            [selectedIndex]?.focus()
        })
      }
      return
    }
    if (rowAnchor?.beginRename && event.key === 'F2') {
      const rename = items.find((item) => item.contribution.inlineInput)
      if (rename) {
        event.preventDefault()
        activate(rename)
      }
      return
    }
    switch (event.key) {
      case 'Escape':
        event.preventDefault()
        hide('escape')
        break
      case 'ArrowDown':
        event.preventDefault()
        moveSelection(1)
        break
      case 'ArrowUp':
        event.preventDefault()
        moveSelection(-1)
        break
      case 'Tab':
        event.preventDefault()
        moveSelection(event.shiftKey ? -1 : 1)
        break
      case 'Home': {
        event.preventDefault()
        const index = findBoundaryEnabledIndex(
          items.map((item) => item.enabled),
          'start',
        )
        if (index >= 0) {
          setSelectedIndex(index)
          menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]')[index]?.focus()
        }
        break
      }
      case 'End': {
        event.preventDefault()
        const index = findBoundaryEnabledIndex(
          items.map((item) => item.enabled),
          'end',
        )
        if (index >= 0) {
          setSelectedIndex(index)
          menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]')[index]?.focus()
        }
        break
      }
      case 'Enter': {
        event.preventDefault()
        const item = items[selectedIndex]
        if (item) activate(item)
        break
      }
      case ' ': {
        event.preventDefault()
        const item = items[selectedIndex]
        if (item) activate(item)
        break
      }
    }
  }

  let previousGroup: string | null = null
  return (
    <div
      ref={menuRef}
      className={`context-menu unified-context-menu ${rowAnchor ? 'row-context-menu' : ''} ${editingContributionId ? 'renaming' : ''}`}
      role="menu"
      aria-label="上下文菜单"
      style={{ position: 'fixed', left: position.left, top: position.top, zIndex: 10100 }}
      onKeyDown={handleKeyDown}
    >
      <div className="context-menu-items">
        {items.map((item, index) => {
          const heading = item.contribution.heading?.(context)
          const separator = previousGroup !== null && previousGroup !== item.contribution.group
          previousGroup = item.contribution.group
          const RowIcon =
            (!item.key && item.contribution.menuIcon) || (rowAnchor && item.contribution.rowIcon)
          const rowRename = rowAnchor?.beginRename && item.contribution.inlineInput
          const editing = editingContributionId === item.contribution.id
          return (
            <div key={item.key ?? item.contribution.id}>
              {separator && <div className="context-menu-separator" role="separator" />}
              {heading && <div className="context-menu-heading">{heading}</div>}
              {editing ? (
                <form
                  className="tab-context-rename"
                  onSubmit={(event) => {
                    event.preventDefault()
                    if (inputValue.trim()) void execute(item, inputValue)
                  }}
                >
                  <input
                    ref={inputRef}
                    value={inputValue}
                    onChange={(event) => setInputValue(event.target.value)}
                    aria-label={item.contribution.inlineInput?.ariaLabel}
                  />
                  <button type="submit" title="确认重命名" disabled={!inputValue.trim()}>
                    <IconCheck size={14} />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                  aria-checked={item.checked}
                  aria-disabled={!item.enabled}
                  aria-keyshortcuts={rowRename ? 'F2' : item.shortcut}
                  aria-label={
                    !item.enabled && item.disabledReason
                      ? `${item.label}，不可用：${item.disabledReason}`
                      : item.label
                  }
                  data-context-action={item.key ?? item.contribution.id}
                  className={`context-menu-item ${index === selectedIndex ? 'selected' : ''} ${item.risk === 'destructive' ? 'danger' : ''}`}
                  disabled={!item.enabled}
                  title={item.disabledReason}
                  onFocus={() => setSelectedIndex(index)}
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => activate(item)}
                >
                  {RowIcon ? (
                    <span className="context-menu-icon">
                      <RowIcon size={15} />
                    </span>
                  ) : (
                    (item.icon ?? item.contribution.icon) !== undefined && (
                      <span className="context-menu-icon">
                        {item.icon ?? item.contribution.icon}
                      </span>
                    )
                  )}
                  <span className="context-menu-label">
                    <span>{item.label}</span>
                    {item.enabled && !item.key && item.contribution.hint && (
                      <span className="context-menu-hint">{item.contribution.hint}</span>
                    )}
                    {!item.enabled && item.disabledReason && (
                      <span className="context-menu-disabled-reason">{item.disabledReason}</span>
                    )}
                  </span>
                  {item.contribution.showShortcut && <MenuShortcut commandId={item.commandId} />}
                  {rowRename && <span className="context-menu-key">F2</span>}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
