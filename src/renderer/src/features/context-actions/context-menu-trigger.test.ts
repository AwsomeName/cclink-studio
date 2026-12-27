// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
  isNativeEditableInputTarget,
} from './context-menu-trigger'
import { useContextMenuStore } from './context-menu-store'
import { allowNativeEditableInputMenu } from './use-register-context-actions'

describe('context menu keyboard trigger', () => {
  it('accepts the platform menu key and Shift+F10 only', () => {
    expect(isContextMenuKeyboardEvent({ key: 'ContextMenu', shiftKey: false })).toBe(true)
    expect(isContextMenuKeyboardEvent({ key: 'F10', shiftKey: true })).toBe(true)
    expect(isContextMenuKeyboardEvent({ key: 'F10', shiftKey: false })).toBe(false)
  })

  it('anchors keyboard menus inside the focused target', () => {
    const element = {
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 80, height: 30 }),
    } as HTMLElement
    const target = { kind: 'activity' as const, activityId: 'files' }

    expect(buildKeyboardContextMenuInput(target, element)).toEqual({
      target,
      x: 124,
      y: 74,
      focusReturn: element,
    })
  })
})

describe('isNativeEditableInputTarget', () => {
  it('matches standard text inputs, password inputs, and textareas', () => {
    const textarea = document.createElement('textarea')
    const textInput = document.createElement('input')
    textInput.type = 'text'
    const searchInput = document.createElement('input')
    searchInput.type = 'search'
    const passwordInput = document.createElement('input')
    passwordInput.type = 'password'
    const readonlyTextarea = document.createElement('textarea')
    readonlyTextarea.readOnly = true

    expect(isNativeEditableInputTarget(textarea)).toBe(true)
    expect(isNativeEditableInputTarget(textInput)).toBe(true)
    expect(isNativeEditableInputTarget(searchInput)).toBe(true)
    expect(isNativeEditableInputTarget(passwordInput)).toBe(true)
    expect(isNativeEditableInputTarget(readonlyTextarea)).toBe(true)
  })

  it('rejects non-text controls, disabled controls, contenteditable, and custom menu editors', () => {
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    const buttonInput = document.createElement('input')
    buttonInput.type = 'button'
    const disabledTextarea = document.createElement('textarea')
    disabledTextarea.disabled = true
    const contentEditable = document.createElement('div')
    contentEditable.setAttribute('contenteditable', 'true')
    const sourceEditor = document.createElement('textarea')
    sourceEditor.setAttribute('data-studio-custom-context-menu', 'true')
    const xtermHelper = document.createElement('textarea')
    xtermHelper.className = 'xterm-helper-textarea'
    const xtermContainer = document.createElement('div')
    xtermContainer.className = 'xterm'
    const nestedXtermTextarea = document.createElement('textarea')
    xtermContainer.appendChild(nestedXtermTextarea)

    expect(isNativeEditableInputTarget(checkbox)).toBe(false)
    expect(isNativeEditableInputTarget(buttonInput)).toBe(false)
    expect(isNativeEditableInputTarget(disabledTextarea)).toBe(false)
    expect(isNativeEditableInputTarget(contentEditable)).toBe(false)
    expect(isNativeEditableInputTarget(sourceEditor)).toBe(false)
    expect(isNativeEditableInputTarget(xtermHelper)).toBe(false)
    expect(isNativeEditableInputTarget(nestedXtermTextarea)).toBe(false)
  })

  it('lets standard inputs bypass ancestor contextmenu handlers without preventing native menu', () => {
    const ancestor = document.createElement('div')
    const input = document.createElement('input')
    const plain = document.createElement('span')
    const customEditor = document.createElement('textarea')
    customEditor.setAttribute('data-studio-custom-context-menu', 'true')
    ancestor.append(input, plain, customEditor)
    document.body.appendChild(ancestor)

    const ancestorMenu = vi.fn((event: MouseEvent) => event.preventDefault())
    ancestor.addEventListener('contextmenu', ancestorMenu)
    document.addEventListener('contextmenu', allowNativeEditableInputMenu, true)

    try {
      const inputEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      input.dispatchEvent(inputEvent)
      expect(ancestorMenu).not.toHaveBeenCalled()
      expect(inputEvent.defaultPrevented).toBe(false)

      const plainEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      plain.dispatchEvent(plainEvent)
      expect(ancestorMenu).toHaveBeenCalledTimes(1)
      expect(plainEvent.defaultPrevented).toBe(true)

      const editorEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      customEditor.dispatchEvent(editorEvent)
      expect(ancestorMenu).toHaveBeenCalledTimes(2)
      expect(editorEvent.defaultPrevented).toBe(true)
    } finally {
      document.removeEventListener('contextmenu', allowNativeEditableInputMenu, true)
      ancestor.remove()
    }
  })

  it('closes an external React context menu without destroying an inline rename input inside it', () => {
    const host = document.createElement('div')
    host.className = 'unified-context-menu'
    const inlineRenameInput = document.createElement('input')
    host.appendChild(inlineRenameInput)
    const outsideTextarea = document.createElement('textarea')
    document.body.append(host, outsideTextarea)
    document.addEventListener('contextmenu', allowNativeEditableInputMenu, true)

    try {
      useContextMenuStore.getState().show({
        target: { kind: 'activity', activityId: 'files' },
        x: 10,
        y: 10,
      })
      useContextMenuStore.getState().beginInlineEdit('rename', 'old-name')

      const insideEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      inlineRenameInput.dispatchEvent(insideEvent)
      expect(useContextMenuStore.getState().open).toBe(true)
      expect(useContextMenuStore.getState().editingContributionId).toBe('rename')
      expect(insideEvent.defaultPrevented).toBe(false)

      const outsideEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      outsideTextarea.dispatchEvent(outsideEvent)
      expect(useContextMenuStore.getState().open).toBe(false)
      expect(outsideEvent.defaultPrevented).toBe(false)
    } finally {
      useContextMenuStore.getState().hide('escape')
      document.removeEventListener('contextmenu', allowNativeEditableInputMenu, true)
      host.remove()
      outsideTextarea.remove()
    }
  })
})

it('distinguishes disabled fieldsets, date pickers and terminal find from the xterm helper', () => {
  const root = document.createElement('div')
  root.innerHTML =
    '<fieldset disabled><input></fieldset><input type="date"><input type="search"><div class="xterm"><textarea></textarea></div>'
  expect(Array.from(root.querySelectorAll('input,textarea'), isNativeEditableInputTarget)).toEqual([
    false,
    false,
    true,
    false,
  ])
})

it('keeps Menu and Shift+F10 off ancestor actions while allowing typing and editor commands', () => {
  const parent = document.createElement('div')
  const input = document.createElement('input')
  parent.append(input)
  document.body.append(parent)
  const key = vi.fn()
  parent.addEventListener('keydown', key)
  document.addEventListener('keydown', allowNativeEditableInputMenu, true)
  try {
    for (const name of ['ContextMenu', 'F10', 'v']) {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: name, shiftKey: name === 'F10', bubbles: true }),
      )
    }
    expect(key).toHaveBeenCalledOnce()
    input.setAttribute('data-studio-custom-context-menu', 'true')
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }))
    expect(key).toHaveBeenCalledTimes(2)
  } finally {
    document.removeEventListener('keydown', allowNativeEditableInputMenu, true)
    parent.remove()
  }
})
