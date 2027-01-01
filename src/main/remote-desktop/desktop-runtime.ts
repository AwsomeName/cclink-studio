import { app, clipboard, nativeImage, type Input } from 'electron'
import { createHash } from 'node:crypto'
import { createConnection, type Socket } from 'node:net'
import { join } from 'node:path'
import { desktopHostKeys } from '../../shared/hosts'
import { remoteHostFromKey, remoteHostKeyFromWorkspaceKey } from '../../shared/workspace-ref'
import { desktopHostCandidates } from './host-candidates'
import { desktopIpc, type RemoteDesktopDevice } from '../../shared/ipc/remote-desktop'
import {
  registerTrustedIpcContract,
  TrustedIpcRegistrationScope,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { packClipboardImage, packClipboardText } from './apple-image-clipboard'
import { RemoteDesktopDeviceStore, type StoredDesktopDevice } from './device-store'

import { pasteboardRevision } from '../fs/file-clipboard'

function optionalSource<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    // Independent, optional local snapshots. Never refresh a missing provider.
    return undefined
  }
}

function fingerprint(type: string, data: string | Buffer): string {
  const hash = createHash('sha256')
  if (typeof data === 'string') hash.update(data, 'utf16le')
  else hash.update(data)
  return type + ':' + hash.digest('hex')
}

function clipboardSnapshot() {
  const formats = clipboard.availableFormats()
  if (formats.some((f) => f.startsWith('image/') || f === 'public.png' || f === 'public.tiff')) {
    const png = clipboard.readBuffer('public.png')
    if (png.length) return { fingerprint: fingerprint('png', png), data: png }
    const tiff = clipboard.readBuffer('public.tiff')
    // Electron cannot decode TIFF via createFromBuffer. Only a changed TIFF
    // needs a native pasteboard image, captured synchronously before awaiting.
    if (tiff.length) return { fingerprint: fingerprint('tiff', tiff), tiff: true as const }
    const image = clipboard.readImage()
    return { fingerprint: fingerprint('png', image.toPNG()), data: image }
  }
  const files = ['public.file-url', 'text/uri-list', 'NSFilenamesPboardType']
  const text = [
    'text/plain',
    'text/plain;charset=utf-8',
    'public.utf8-plain-text',
    'public.utf16-plain-text',
    'public.plain-text',
    'NSStringPboardType',
  ]
  const data =
    !formats.some((f) => files.includes(f)) && formats.some((f) => text.includes(f))
      ? clipboard.readText()
      : ''
  return { fingerprint: fingerprint('text', data), data }
}

interface Session {
  hostKey?: string
  manual?: boolean
  scoped: boolean
  active?: boolean
  remoteCopy?: {
    sequence: number
    expires: number
    baseline: Promise<number | null>
    fingerprint: string
  }

  socket: Socket
  chunks: AsyncIterator<Buffer>
  workspaceKey: string | null
  ownerKey: string | null
  appleViewer: boolean
  sendingClipboard: boolean
  pendingClipboardBytes: number
  tabId: string
  deviceId: string
  verified: boolean
  reading: boolean
  senderId: number
  savedCredentialUsed: boolean
}

export const remoteDesktopCredentialId = (deviceId: string): string => `remote-desktop:${deviceId}`

export function createDesktopRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  const sessions = new Map<string, Session>()
  let store: RemoteDesktopDeviceStore | undefined
  let dispose: (() => void) | undefined
  const close = (id: string, drain = false): void => {
    const session = sessions.get(id)
    if (!session) return
    session.remoteCopy = undefined
    sessions.delete(id)
    const { socket } = session
    if (socket.destroyed) return
    if (!drain) {
      socket.destroy()
      return
    }
    // Active disconnect queues key releases just before close. Bound the drain if the peer stalls.
    const deadline = setTimeout(() => socket.destroy(), 1000)
    deadline.unref()
    socket.once('close', () => clearTimeout(deadline))
    socket.end(() => socket.destroy())
  }
  const clear = (): void => {
    for (const id of sessions.keys()) close(id)
  }
  const credentials = () => {
    const service = runtime.credentialService
    return service && service.getStatus().status === 'ready' ? service : null
  }
  const project = (device: StoredDesktopDevice): RemoteDesktopDevice => {
    let savedCredential = false
    try {
      savedCredential = Boolean(
        credentials()?.resolveCredential(remoteDesktopCredentialId(device.id))?.password,
      )
    } catch {
      /* credential file unavailable: report as not saved */
    }
    return {
      id: device.id,
      name: device.name,
      host: device.host,
      port: device.port,
      savedCredential,
      updatedAt: device.updatedAt,
    }
  }
  return {
    name: 'remote-desktop',
    start() {
      const trusted = runtime.trustedRendererGuard
      const wc = runtime.mainWindow?.webContents
      if (!trusted || !wc) return
      const devices = (store ??= new RemoteDesktopDeviceStore(
        join(app.getPath('userData'), 'remote-desktop'),
      ))
      const registrations = new TrustedIpcRegistrationScope()
      const guard = {
        assert: trusted.assert.bind(trusted),
        isTrusted: trusted.isTrusted.bind(trusted),
        ipcRegistrations: registrations,
      }
      let generation = 0
      // Renderer code alone cannot trigger a read of the system pasteboard.
      let pasteGestureUntil = 0
      let copyGestureUntil = 0
      let focusRevision = 0
      const invalidateGesture = (): void => {
        pasteGestureUntil = 0
        copyGestureUntil = 0
        focusRevision++
      }
      const beforeInput = (_event: Electron.Event, input: Input): void => {
        if (input.type !== 'keyDown' || input.isAutoRepeat) return
        copyGestureUntil =
          (input.code === 'KeyC' || input.code === 'KeyX') &&
          input.meta &&
          !input.shift &&
          !input.alt &&
          !input.control
            ? Date.now() + 1000
            : 0
        pasteGestureUntil =
          input.code === 'KeyV' && input.meta && !input.shift && !input.alt && !input.control
            ? Date.now() + 1000
            : 0
      }
      wc.on('before-input-event', beforeInput)
      wc.on('blur', invalidateGesture)
      const reset = (): void => {
        invalidateGesture()
        generation++
        clear()
      }
      wc.on('did-start-loading', reset)
      wc.on('render-process-gone', reset)
      wc.on('destroyed', reset)
      dispose = () => {
        reset()
        wc.removeListener('before-input-event', beforeInput)
        wc.removeListener('blur', invalidateGesture)
        wc.removeListener('did-start-loading', reset)
        wc.removeListener('render-process-gone', reset)
        wc.removeListener('destroyed', reset)
        registrations.dispose()
      }
      const sshHosts = () => optionalSource(() => runtime.hostService?.list().hosts) ?? []
      const knownHost = (key: string) => {
        const remote = remoteHostFromKey(key)
        if (!remote) return sshHosts().some((item) => 'ssh:' + item.id === key)
        return optionalSource(() =>
          remote.transport === 'codexhost'
            ? runtime.codexHostConnections
                ?.listPersisted()
                .some((item) => item.id === remote.endpointId)
            : runtime.cclinkRemoteService?.hasCachedServer(remote.endpointId),
        )
      }
      const isSessionActive = async (session: Session) => {
        if (session.scoped) return session.active === true
        const projection = await runtime.workbenchTabModel?.getProjection(
          session.workspaceKey,
          session.ownerKey,
        )
        return projection?.activeTabId === session.tabId
      }
      registerTrustedIpcContract(desktopIpc.setActive, guard, (event, id, active) => {
        const session = sessions.get(id)
        if (!session?.scoped || session.senderId !== event.sender.id) return false
        session.active = active
        if (!active) session.remoteCopy = undefined
        return true
      })
      registerTrustedIpcContract(desktopIpc.hostTarget, guard, async (_event, key) => {
        const hosts = sshHosts()
        const hostKeys = desktopHostKeys(hosts, key)
        const device = await devices.boundDevice(hostKeys)
        const connections = runtime.codexHostConnections
        const remote = hostKeys.flatMap((item) => remoteHostFromKey(item) ?? [])
        const machines = remote.filter((item) => item.transport === 'codexhost')
        return {
          hostKeys,
          device: device ? project(device) : null,
          ...desktopHostCandidates({
            addresses: machines.flatMap(
              ({ endpointId }) => optionalSource(() => connections?.addresses(endpointId)) ?? [],
            ),
            loopback: machines.some(({ endpointId }) =>
              optionalSource(() =>
                connections
                  ?.listPersisted()
                  .some((row) => row.id === endpointId && row.originKind === 'loopback'),
              ),
            ),
            sshAddresses: hosts
              .filter((host) => hostKeys.includes('ssh:' + host.id))
              .map((host) => host.address),
            hostname: remote
              .filter((item) => item.transport === 'cclink')
              .flatMap(
                ({ endpointId }) =>
                  optionalSource(() => runtime.cclinkRemoteService?.cachedHostname(endpointId)) ??
                  [],
              ),
          }),
        }
      })
      registerTrustedIpcContract(desktopIpc.bindHost, guard, async (event, id) => {
        const session = sessions.get(id)
        if (!session?.verified || session.senderId !== event.sender.id) return false
        if (session.manual) return false
        const key = session.hostKey ?? remoteHostKeyFromWorkspaceKey(session.workspaceKey)
        if (!key) return false
        return devices.bindHost(desktopHostKeys(sshHosts(), key), session.deviceId)
      })
      registerTrustedIpcContract(desktopIpc.listDevices, guard, async () =>
        (await devices.list()).sort((a, b) => b.updatedAt - a.updatedAt).map(project),
      )
      registerTrustedIpcContract(desktopIpc.saveDevice, guard, async (_event, input) =>
        project(await devices.save(input)),
      )
      registerTrustedIpcContract(desktopIpc.forgetCredential, guard, async (_event, deviceId) => {
        const device = await devices.get(deviceId)
        if (!device) return null
        await credentials()?.removeCredential(remoteDesktopCredentialId(deviceId))
        return project(device)
      })
      registerTrustedIpcContract(desktopIpc.open, guard, async (event, input) => {
        const revision = generation
        const hostKey =
          input.hostKey &&
          input.workspaceKey &&
          input.workspaceKey ===
            optionalSource(
              () => runtime.workspaceStateService?.getFixedSpaces().hosts?.workspacePath,
            )
            ? input.hostKey
            : undefined
        // Scoped tabs are not part of the persisted project projection. Only the main
        // workbench in a registered fixed space may open a standalone scoped connection.
        let manual = !!input.manualSpace
        if (input.manualSpace) {
          const space = input.manualSpace
          const path = optionalSource(
            () => runtime.workspaceStateService?.getFixedSpaces()[space]?.workspacePath,
          )
          if (event.sender.id !== wc.id || input.hostKey || !path || path !== input.workspaceKey)
            return { ok: false, reason: 'tab-mismatch' } as const
        } else if (hostKey) {
          if (event.sender.id !== wc.id || !knownHost(hostKey))
            return { ok: false, reason: 'tab-mismatch' } as const
        } else {
          const projection = await runtime.workbenchTabModel?.getProjection(
            input.workspaceKey,
            input.ownerKey,
          )
          const tab = projection?.tabs.find(
            (t) => t.id === input.tabId && t.type === 'remote-desktop',
          )
          const target = tab?.desktopTarget
          if (
            generation !== revision ||
            projection?.activeTabId !== input.tabId ||
            !target ||
            typeof target !== 'object' ||
            Array.isArray(target) ||
            target.deviceId !== input.deviceId
          )
            return { ok: false, reason: 'tab-mismatch' } as const
          manual = !target.hostKey
        }
        const device = await devices.get(input.deviceId)
        if (!device) return { ok: false, reason: 'device-missing' } as const
        // Recheck after device I/O, immediately before opening the socket.
        if (
          input.manualSpace &&
          runtime.workspaceStateService?.getActiveLocalWorkspace().workspacePath !==
            input.workspaceKey
        )
          return { ok: false, reason: 'tab-mismatch' } as const
        if (
          generation !== revision ||
          sessions.has(input.sessionId) ||
          sessions.size >= 8 ||
          [...sessions.values()].some((s) => s.tabId === input.tabId)
        )
          return { ok: false, reason: 'busy' } as const
        const socket = createConnection({ host: device.host, port: device.port })
        socket.setNoDelay(true)
        socket.setTimeout(12000, () => socket.destroy())
        socket.on('error', () => socket.destroy())
        const session: Session = {
          socket,
          hostKey,
          manual,
          scoped: !!(hostKey || input.manualSpace),
          chunks: socket[Symbol.asyncIterator](),
          workspaceKey: input.workspaceKey,
          ownerKey: input.ownerKey,
          appleViewer: false,
          sendingClipboard: false,
          pendingClipboardBytes: 0,
          tabId: input.tabId,
          deviceId: device.id,
          verified: false,
          reading: false,
          senderId: event.sender.id,
          savedCredentialUsed: false,
        }
        socket.once('close', () => {
          if (sessions.get(input.sessionId) === session) close(input.sessionId)
        })
        sessions.set(input.sessionId, session)
        return { ok: true, host: device.host, port: device.port } as const
      })
      registerTrustedIpcContract(desktopIpc.savedCredential, guard, (event, id) => {
        const session = sessions.get(id)
        // Only for an open RFB session of this sender, and only once: a failed autofill falls
        // back to manual entry instead of retrying the same password.
        if (!session?.verified || session.senderId !== event.sender.id) return null
        if (session.savedCredentialUsed) return null
        session.savedCredentialUsed = true
        try {
          const fields = credentials()?.resolveCredential(
            remoteDesktopCredentialId(session.deviceId),
          )
          return fields?.username && fields.password
            ? { username: fields.username, password: fields.password }
            : null
        } catch {
          return null
        }
      })
      registerTrustedIpcContract(desktopIpc.rememberCredential, guard, async (event, id, input) => {
        const session = sessions.get(id)
        const service = credentials()
        if (!session?.verified || session.senderId !== event.sender.id || !service) return false
        await service.setCredential({
          id: remoteDesktopCredentialId(session.deviceId),
          kind: 'basic',
          fields: { username: input.username, password: input.password },
        })
        return true
      })
      registerTrustedIpcContract(desktopIpc.read, guard, async (event, id) => {
        const session = sessions.get(id)
        if (!session || session.senderId !== event.sender.id || session.reading) return null
        session.reading = true
        try {
          let chunk = await session.chunks.next()
          if (!session.verified && !chunk.done) {
            let banner = chunk.value
            while (banner.length < 12) {
              chunk = await session.chunks.next()
              if (chunk.done) {
                close(id)
                return null
              }
              banner = Buffer.concat([banner, chunk.value])
            }
            if (!/^RFB \d{3}\.\d{3}\n$/.test(banner.subarray(0, 12).toString('ascii'))) {
              close(id)
              return null
            }
            session.appleViewer = banner.subarray(0, 12).toString('ascii') === 'RFB 003.889\n'
            session.verified = true
            session.socket.setTimeout(0)
            return new Uint8Array(banner)
          }
          if (!chunk.done) return new Uint8Array(chunk.value)
        } catch {
          /* socket ended or was closed by the Tab */
        } finally {
          session.reading = false
        }
        close(id)
        return null
      })
      registerTrustedIpcContract(desktopIpc.copyText, guard, async (event, id, sequence, text) => {
        const s = sessions.get(id)
        if (!s?.appleViewer || !s.verified || s.senderId !== event.sender.id) return false
        if (text === null) {
          if (Date.now() > copyGestureUntil || !wc.isFocused()) return false
          copyGestureUntil = 0
          if (!(await isSessionActive(s)) || sessions.get(id) !== s || !wc.isFocused()) return false
          s.remoteCopy = {
            sequence,
            expires: Date.now() + 8000,
            baseline: pasteboardRevision(),
            fingerprint: clipboardSnapshot().fingerprint,
          }
          return true
        }
        const copy = s.remoteCopy
        if (!copy || copy.sequence !== sequence || Date.now() > copy.expires) return false
        copy.expires = 0 // consume this gesture before awaiting validation
        const original = await copy.baseline
        if (original === null) return false
        const revision = await pasteboardRevision()
        const current = await isSessionActive(s)
        if (s.remoteCopy !== copy || sessions.get(id) !== s || !current || original !== revision)
          return false
        clipboard.writeText(text)
        s.remoteCopy = { ...copy, fingerprint: clipboardSnapshot().fingerprint }
        return true
      })
      registerTrustedIpcContract(desktopIpc.pasteImage, guard, async (event, id, supported) => {
        const s = sessions.get(id)
        if (
          !s?.appleViewer ||
          s.senderId !== event.sender.id ||
          s.sendingClipboard ||
          Date.now() > pasteGestureUntil
        )
          return 'cancelled'
        pasteGestureUntil = 0
        const revision = focusRevision
        const isCurrent = async (): Promise<boolean> => {
          const active = await isSessionActive(s)
          return (
            sessions.get(id) === s &&
            !s.socket.destroyed &&
            wc.isFocused() &&
            focusRevision === revision &&
            active
          )
        }
        s.sendingClipboard = true
        try {
          if (s.socket.destroyed || !wc.isFocused()) return 'cancelled'
          const snapshot = clipboardSnapshot()
          const copy = s.remoteCopy
          const remoteOnly = snapshot.fingerprint === copy?.fingerprint
          const data =
            snapshot.tiff && !remoteOnly && supported ? clipboard.readImage() : snapshot.data
          if (!(await isCurrent())) return 'cancelled'
          if (remoteOnly || data === '') return 'no-image'
          if (!supported) return 'unsupported'
          if (!data) return 'failed'
          const source = Buffer.isBuffer(data) ? nativeImage.createFromBuffer(data) : data
          const image = typeof source !== 'string'
          if (image && source.isEmpty()) return 'failed'
          const content = image ? await packClipboardImage(source) : await packClipboardText(source)
          if (!content) return 'failed'
          if (typeof content === 'string') return content
          if (!(await isCurrent()) || s.remoteCopy !== copy) return 'cancelled'
          // One socket write keeps input packets out of the compressed body.
          s.pendingClipboardBytes = content.packet.length
          await new Promise<void>((resolve, reject) =>
            s.socket.write(content.packet, (error) => (error ? reject(error) : resolve())),
          )
          return image ? (content.scaled ? 'sent-scaled' : 'sent') : 'sent-text'
        } catch {
          return 'failed'
        } finally {
          s.pendingClipboardBytes = 0
          s.sendingClipboard = false
        }
      })
      registerTrustedIpcContract(desktopIpc.write, guard, (event, id, bytes) => {
        const s = sessions.get(id)
        if (!s?.verified || s.senderId !== event.sender.id || s.socket.destroyed) return false
        if (s.socket.writableLength > s.pendingClipboardBytes + 1024 * 1024) {
          close(id)
          return false
        }
        s.socket.write(bytes)
        return true
      })
      registerTrustedIpcContract(desktopIpc.close, guard, (event, id) => {
        if (sessions.get(id)?.senderId === event.sender.id) close(id, true)
      })
    },
    stop() {
      dispose?.()
      dispose = undefined
    },
  }
}
