import { ipcRenderer } from 'electron'
import { probeChannel, type ProbeAction } from '../main/voice-bar/voice-bar-probe'

// All controls stay in the isolated world. No page-facing IPC or coordinates.
window.addEventListener('DOMContentLoaded', () => {
  const grip = document.getElementById('grip')
  const button = document.querySelector('button')
  if (!grip || !button) return
  let count = 0
  button.onclick = () => {
    button.textContent = '计数 ' + ++count
  }
  const notify = (action: ProbeAction) => {
    void ipcRenderer.invoke(probeChannel, action).catch(() => undefined)
  }
  let pointer: number | undefined
  window.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || pointer !== undefined) return
    const drag = event.target === grip
    if (event.target instanceof Element) event.target.setPointerCapture(event.pointerId)
    pointer = event.pointerId
    notify(drag ? 'drag' : 'press')
  })
  const end = (event: PointerEvent) => {
    if (event.pointerId !== pointer) return
    pointer = undefined
    notify(event.type === 'pointerup' ? 'release' : 'cancel')
  }
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('lostpointercapture', end)
  window.addEventListener('blur', () => {
    if (pointer !== undefined) notify('cancel')
    pointer = undefined
  })
})
