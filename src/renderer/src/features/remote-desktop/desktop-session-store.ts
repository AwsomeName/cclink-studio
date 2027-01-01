import type { CaptureSource } from '@shared/ipc/local-capture'
import type { RemoteDesktopDevice } from '@shared/ipc/remote-desktop'
import { create } from 'zustand'
import type { DisplayPreference, RemoteDisplay } from './desktop-displays'

export type DesktopPhase = 'idle' | 'connecting' | 'credentials' | 'connected' | 'ended'

/**
 * Read-only projection of the mounted VNC or local capture session. The Tab component is the
 * single writer; the status bar and tab bar only read it and send commands through the Tab's
 * registered controller. Nothing here is persisted.
 */
export type PointerSize = 'remote' | 'large' | 'extra-large'

export interface DesktopSessionView {
  mode: 'vnc' | 'local-capture'
  capture?: { kind: 'display' | 'window'; canFocus: boolean; focusing: boolean }
  phase: DesktopPhase
  deviceName: string
  endpoint: string
  /** The last connection ended unexpectedly (not by the user). */
  interrupted: boolean
  fullscreen: boolean
  pointerSize: PointerSize
  /** Displays of a multi-display Mac in this session; empty when there is nothing to choose. */
  displays: RemoteDisplay[]
  /** The display the Mac is sending, or null for all displays combined. */
  shownDisplay: number | null
}

export interface DesktopSessionController {
  setView(view: 'fit' | 'original'): void
  setFullscreen(fullscreen: boolean): void
  currentSourceId?(): string | undefined
  currentSessionId?(): string | undefined
  focusSource?(): void
  openPicker?(): void
  startCapture?(source: CaptureSource): void
  switchToVnc?(): void
  setPointerSize?(size: PointerSize): void
  setDisplay?(display: DisplayPreference): void
  hostLookupFailed?(): void
  reconnect(): void
  disconnect(): void
}

interface DesktopSessionState {
  sessions: Record<string, DesktopSessionView>
  connectRequests: Record<string, RemoteDesktopDevice>
  requestConnect(tabId: string, device: RemoteDesktopDevice): void
  takeRequest(tabId: string): RemoteDesktopDevice | undefined
  publish(tabId: string, view: DesktopSessionView | null): void
}

export const useDesktopSessionStore = create<DesktopSessionState>((set, get) => ({
  sessions: {},
  connectRequests: {},
  requestConnect: (tabId, device) =>
    set((state) => ({ connectRequests: { ...state.connectRequests, [tabId]: device } })),
  takeRequest: (tabId) => {
    const connectRequests = { ...get().connectRequests }
    const device = connectRequests[tabId]
    if (device) {
      delete connectRequests[tabId]
      set({ connectRequests })
    }
    return device
  },
  publish: (tabId, view) =>
    set((state) => {
      if (!view) {
        if (!(tabId in state.sessions) && !(tabId in state.connectRequests)) return state
        const connectRequests = { ...state.connectRequests }
        delete connectRequests[tabId]
        const next = { ...state.sessions }
        delete next[tabId]
        return { sessions: next, connectRequests }
      }
      const current = state.sessions[tabId]
      if (
        current &&
        current.mode === view.mode &&
        current.capture?.kind === view.capture?.kind &&
        current.capture?.canFocus === view.capture?.canFocus &&
        current.capture?.focusing === view.capture?.focusing &&
        current.phase === view.phase &&
        current.deviceName === view.deviceName &&
        current.endpoint === view.endpoint &&
        current.interrupted === view.interrupted &&
        current.fullscreen === view.fullscreen &&
        current.pointerSize === view.pointerSize &&
        current.displays === view.displays &&
        current.shownDisplay === view.shownDisplay
      )
        return state
      return { sessions: { ...state.sessions, [tabId]: view } }
    }),
}))

const controllers = new Map<string, DesktopSessionController>()

export function registerDesktopController(
  tabId: string,
  controller: DesktopSessionController,
): () => void {
  controllers.set(tabId, controller)
  return () => {
    if (controllers.get(tabId) === controller) controllers.delete(tabId)
  }
}

export function getDesktopController(tabId: string): DesktopSessionController | undefined {
  return controllers.get(tabId)
}

/** Live = has an active or in-progress connection, which earns the wider tab treatment. */
export function isDesktopSessionLive(view: DesktopSessionView | undefined): boolean {
  return !!view && view.phase !== 'idle' && view.phase !== 'ended'
}

export function desktopStatusLabel(view: DesktopSessionView): string {
  if (view.mode === 'local-capture')
    return view.phase === 'connected'
      ? '预览中'
      : view.phase === 'connecting'
        ? '正在打开'
        : view.interrupted
          ? '已中断'
          : '已停止'
  switch (view.phase) {
    case 'connected':
      return '已连接'
    case 'credentials':
      return '等待认证'
    case 'connecting':
      return '正在连接'
    default:
      return view.interrupted ? '已中断' : '已断开'
  }
}
