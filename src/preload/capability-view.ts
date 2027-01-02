import { contextBridge, ipcRenderer } from 'electron'
import {
  capabilityInvoke,
  capabilityViewIpcEvents,
  type BridgeEvent,
  type BridgeResponse,
  type StudioCapability,
} from '../shared/custom-capability/capability-bridge'

async function invoke<T>(request: unknown): Promise<T> {
  const result: BridgeResponse<T> = await ipcRenderer.invoke(capabilityInvoke, request)
  if (!result.ok)
    throw Object.assign(new Error(result.code + ': ' + result.message), { code: result.code })
  return result.value
}
function subscribe(callback: (event: BridgeEvent) => void) {
  const listener = (_event: Electron.IpcRendererEvent, event: BridgeEvent) => callback(event)
  ipcRenderer.on(capabilityViewIpcEvents.event, listener)
  return () => {
    ipcRenderer.removeListener(capabilityViewIpcEvents.event, listener)
  }
}
function truncate(value: unknown, max: number) {
  const bytes = new TextEncoder().encode(String(value).slice(0, max))
  return new TextDecoder('utf8', { fatal: false })
    .decode(bytes.subarray(0, max))
    .replace(/\uFFFD$/, '')
}
const reportError: StudioCapability['reportError'] = ({ message, stack }) => {
  void invoke({
    type: 'reportError',
    message: truncate(message, 2048),
    stack: stack ? truncate(stack, 8192) : undefined,
  }).catch(() => {})
}
const api: StudioCapability = {
  version: 1,
  slot: location.pathname === '/sidebar.html' ? 'sidebar' : 'main',
  getInfo: () => invoke({ type: 'getInfo' }),
  getState: () => invoke({ type: 'getState' }),
  setState: (patch) => invoke({ type: 'setState', patch }),
  onStateChange: (cb) =>
    subscribe((event) => {
      if (event.type === 'state-changed') cb(event.payload)
    }),
  openFile: (path) =>
    navigator.userActivation.isActive
      ? invoke<void>({ type: 'openFile', path })
      : Promise.reject(new Error('denied: 请操作页面以打开文件')),
  readFile: (path) => invoke({ type: 'readFile', path }),
  writeFile: (path, content, { expectedHash }) =>
    invoke({ type: 'writeFile', path, content, expectedHash }),
  listFiles: (pattern) => invoke({ type: 'listFiles', pattern }),
  onFilesChange: (cb) =>
    subscribe((event) => {
      if (event.type === 'files-changed') cb(event.payload)
    }),
  sendToWorkAgent: ({ message, selection, submit }) =>
    invoke({
      type: 'sendToWorkAgent',
      message,
      selection,
      submit: submit === true && navigator.userActivation.isActive,
    }),
  reportError,
}
if (process.isMainFrame && location.protocol === 'studio-capability:') {
  contextBridge.exposeInMainWorld('studioCapability', api)
  // Runtime exceptions and rejected promises belong to the page's JS world.
  // Only pass strings through the already exposed API, never Electron objects.
  contextBridge.executeInMainWorld({
    func: () => {
      const { reportError } = (
        window as Window & typeof globalThis & { studioCapability: StudioCapability }
      ).studioCapability
      window.addEventListener('error', (event) =>
        reportError({ message: event.message, stack: event.error?.stack }),
      )
      window.addEventListener('unhandledrejection', (event) =>
        reportError({
          message: String(event.reason?.message ?? event.reason),
          stack: event.reason?.stack,
        }),
      )
    },
  })
  window.addEventListener(
    'DOMContentLoaded',
    () => {
      void invoke({ type: 'ready' }).catch(() => {})
    },
    { once: true },
  )
}
