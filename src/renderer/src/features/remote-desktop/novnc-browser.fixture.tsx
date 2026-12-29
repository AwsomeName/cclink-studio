import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import RFB from '@novnc/novnc'
import type { DesktopImagePasteResult } from '@shared/ipc/remote-desktop'
import type { Tab } from '../../types'
import { setWorkspaceStateKey } from '../../utils/workspace-state'
import { RemoteDesktopTab } from './RemoteDesktopTab'
import { DesktopChannel } from './desktop-channel'
import { createDesktopDiagnostics } from './desktop-diagnostics'
import { getDesktopController } from './desktop-session-store'
import {
  mountedDesktopTabs,
  parkLiveDesktopTabs,
  unparkDesktopTabs,
  useDesktopKeepAliveStore,
} from './desktop-keep-alive'

const device = { id: 'fixture', host: 'desktop.invalid', port: 5900, name: 'fixture' }
const tab: Tab = {
  id: 'tab',
  title: device.name,
  icon: '',
  type: 'remote-desktop',
  desktopTarget: device,
}
const root = createRoot(document.querySelector('main')!)
const frames: number[][] = []
const pending: ((result: DesktopImagePasteResult) => void)[] = []
let failPaste = false
let finishRead: () => void
let openedWorkspace: string | null = null
let opens = 0
let replies: Uint8Array[]

// RFB 3.889, None security, success and ServerInit with command 31 enabled.
function handshake() {
  const init = new Uint8Array(24 + 22)
  init.set([1, 0, 1, 0]) // 256 x 256
  init.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8], 4)
  init[23] = 22 // Apple command header in place of the desktop name
  init[24 + 9] = 1
  return [
    new TextEncoder().encode('RFB 003.889\n'),
    new Uint8Array([1, 1]),
    new Uint8Array(4),
    init,
  ]
}

Object.assign(window, {
  cclinkStudio: {
    window: { onFullscreenExit: () => () => {} },
    remoteDesktop: {
      listDevices: async () => [device],
      saveDevice: async () => device,
      open: async ({ workspaceKey }: { workspaceKey: string | null }) => {
        openedWorkspace = workspaceKey
        opens++
        replies = handshake()
        return { ok: true }
      },
      read: async () => {
        if (replies.length) return replies.shift()
        return new Promise((resolve) => {
          finishRead = () => resolve(null)
        })
      },
      write: async (_id: string, bytes: Uint8Array) => {
        frames.push([...bytes])
        return true
      },
      close: async () => finishRead?.(),
      copyText: async () => true,
      pasteImage: (_id: string, supported: boolean) => {
        if (failPaste) return Promise.reject(Error('CLIPBOARD_SENTINEL'))
        if (!supported) throw Error('missing command 31')
        return new Promise<DesktopImagePasteResult>((resolve) => pending.push(resolve))
      },
    },
  },
})

export function show(mode: 'active' | 'tab' | 'project') {
  setWorkspaceStateKey(mode === 'project' ? '/other' : '/first')
  if (mode === 'project') parkLiveDesktopTabs([tab])
  else unparkDesktopTabs([tab.id])
  const tabs = mountedDesktopTabs(
    mode === 'project' ? [] : [tab],
    useDesktopKeepAliveStore.getState().parked,
  )
  flushSync(() =>
    root.render(
      tabs.map((t) => <RemoteDesktopTab key={t.id} tab={t} active={mode === 'active'} />),
    ),
  )
}
export function connect() {
  getDesktopController(tab.id)!.reconnect()
}
export async function parkDuringConnect() {
  flushSync(() => connect())
  // Let saveDevice resolve, then park while connect awaits Viewer and Tab writes.
  await Promise.resolve()
  show('project')
}
export function rejectPaste() {
  failPaste = true
}
export function drop() {
  finishRead()
}
export function unmount() {
  root.unmount()
}
export function result(outcome: DesktopImagePasteResult) {
  pending.shift()!(outcome)
}
export function state() {
  return { frames, opens, openedWorkspace, pending: pending.length }
}

// Exercise the same diagnostic wrapper with explicit calls that cannot come
// from a grabbed keyboard while the component is read-only.
export async function probe() {
  const screen = document.createElement('div')
  document.body.append(screen)
  const channel = new DesktopChannel({
    sessionId: 'test',
    tabId: 'test',
    deviceId: device.id,
    ownerKey: null,
    workspaceKey: null,
  })
  const viewer = new RFB(screen, channel, { shared: true, appleClipboard: true })
  const diag = createDesktopDiagnostics('ENDPOINT_SENTINEL')
  const cleanup = diag.watchInput(screen, () => true, viewer, channel)
  const connected = new Promise((resolve) => viewer.addEventListener('connect', resolve))
  void channel.start()
  await connected
  viewer.focus()
  const canvas = screen.querySelector('canvas')!
  canvas.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'KEY_SENTINEL', code: 'CODE_SENTINEL', bubbles: true }),
  )
  viewer.sendKey(0x101f98a, 'CODE_SENTINEL', true)
  viewer.sendKey(0x101f98a, 'CODE_SENTINEL', false)
  viewer.sendKey(0, 'CODE_SENTINEL', true)
  viewer.viewOnly = true
  viewer.sendKey(0x101f98a, 'CODE_SENTINEL', true)
  cleanup()
  diag.summary()
  viewer.disconnect()
}
