// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { ipcRenderer } from 'electron'
import { nativeEditChannel } from '../shared/ipc/native-edit'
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
  try {
    const trigger = add.mock.calls.find(([name]) => name === 'contextmenu')![1] as EventListener
    const click = () => trigger({ target: input, isTrusted: true } as unknown as MouseEvent)
    other.focus()
    click()
    input.focus()
    input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    expect(ipcRenderer.send).not.toHaveBeenCalled()
    click()
    expect(ipcRenderer.send).toHaveBeenCalledExactlyOnceWith(nativeEditChannel, {
      sensitive: true,
      readOnly: false,
    })
    other.focus()
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(nativeEditChannel, 'cancel')
    input.focus()
    click()
    window.dispatchEvent(new Event(invalidateNativeEdit))
    expect(ipcRenderer.send).toHaveBeenCalledTimes(4)
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(nativeEditChannel, 'cancel')
  } finally {
    dispose()
    input.remove()
    other.remove()
    add.mockRestore()
  }
})
