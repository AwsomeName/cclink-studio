// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { ipcRenderer } from 'electron'
import { nativeEditIpcEvents } from '../shared/ipc/native-edit'
import { invalidateNativeEdit } from '../shared/native-edit-target'
import { installNativeEditTarget } from './native-edit'

vi.mock('electron', () => ({ ipcRenderer: { send: vi.fn() } }))

it('binds a trusted right click to the active control without sending its contents and revokes on blur', () => {
  const add = vi.spyOn(window, 'addEventListener')
  const dispose = installNativeEditTarget()
  const input = document.body.appendChild(document.createElement('input'))
  const other = document.body.appendChild(document.createElement('input'))
  input.value = 'fixture only'
  input.setAttribute('data-studio-credential', '')
  const queryCommandEnabled = vi.fn(() => true)
  Object.defineProperty(document, 'queryCommandEnabled', {
    configurable: true,
    value: queryCommandEnabled,
  })
  try {
    const trigger = add.mock.calls.find(([name]) => name === 'contextmenu')![1] as EventListener
    const preventDefault = vi.fn()
    const click = () =>
      trigger({ target: input, isTrusted: true, preventDefault } as unknown as MouseEvent)
    other.focus()
    click()
    expect(preventDefault).toHaveBeenCalledOnce()
    input.focus()
    input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    expect(ipcRenderer.send).not.toHaveBeenCalled()
    click()
    expect(preventDefault).toHaveBeenCalledTimes(2)
    expect(ipcRenderer.send).toHaveBeenCalledExactlyOnceWith(nativeEditIpcEvents.target, {
      sensitive: true,
      readOnly: false,
      credentialMouse: {
        canUndo: true,
        canRedo: true,
        canCut: false,
        canCopy: false,
        canPaste: true,
        canDelete: true,
        canSelectAll: true,
      },
    })
    other.focus()
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(nativeEditIpcEvents.target, 'cancel')
    input.focus()
    click()
    window.dispatchEvent(new Event(invalidateNativeEdit))
    expect(ipcRenderer.send).toHaveBeenCalledTimes(4)
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(nativeEditIpcEvents.target, 'cancel')
    input.removeAttribute('data-studio-credential')
    click()
    expect(preventDefault).toHaveBeenCalledTimes(3)
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(nativeEditIpcEvents.target, {
      sensitive: false,
      readOnly: false,
    })
  } finally {
    Reflect.deleteProperty(document, 'queryCommandEnabled')
    dispose()
    input.remove()
    other.remove()
    add.mockRestore()
  }
})
