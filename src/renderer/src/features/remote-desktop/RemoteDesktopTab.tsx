import { hostIdFromScope } from '@shared/hosts'
import { useId, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import type RFB from '@novnc/novnc'
import type {
  DesktopHostReason,
  DesktopCredential,
  RemoteDesktopDevice,
} from '@shared/ipc/remote-desktop'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { getWorkspaceStateKey, getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { flushPendingWorkbenchTabWrites } from '../../utils/workbench-tab-model'
import { DesktopChannel } from './desktop-channel'
import { installMacCopyText } from './mac-copy-text'
import { installMacImagePaste } from './mac-image-paste'
import { applyMacServerModifiers, releaseDesktopKeys } from './mac-keys'
import { installMacWheel } from './mac-scroll'
import { installNoVncProbe } from './novnc-probe'
import { createDesktopDiagnostics, type DesktopDiagnostics } from './desktop-diagnostics'
import {
  displayRole,
  mainDisplay,
  normalizeDisplayPreference,
  resolveDisplay,
  sameDisplays,
  sanitizeDisplays,
  type DisplayPreference,
  type RemoteDisplay,
} from './desktop-displays'
import {
  getDesktopController,
  registerDesktopController,
  useDesktopSessionStore,
  type DesktopPhase,
  type PointerSize,
  type DesktopSessionController,
} from './desktop-session-store'
import './remote-desktop.css'

const lookupFailure = '未能读取主机信息，请手动填写地址。'
const reasonText: Record<DesktopHostReason, string> = {
  'ssh-public':
    '这是 SSH 登记的地址。VNC 通常不加密，请确认使用可信网络，或改填局域网或 Tailscale 地址。',
  relay: '当前主机通过中转连接，无法直达 VNC 5900。可手动填写该主机的局域网或 Tailscale 地址。',
  public: '当前主机通过公网地址连接，不会自动用于 VNC。可手动填写该主机的局域网或 Tailscale 地址。',
  loopback: '当前主机使用本机回环地址，可能是本机或隧道。请手动填写目标主机地址。',
  unknown: '未找到这台主机的直连地址，请手动填写局域网或 Tailscale 地址。',
}

type Phase = DesktopPhase
const NEW_DEVICE = ''
const NO_DISPLAYS: RemoteDisplay[] = []
const api = (): typeof window.cclinkStudio.remoteDesktop => window.cclinkStudio.remoteDesktop

export function RemoteDesktopTab({
  tab,
  active,
}: {
  tab: Tab
  active: boolean
}): React.ReactElement {
  const hostKey = tab.desktopTarget?.hostKey
  const hostName =
    tab.workspaceRef?.kind === 'remote'
      ? tab.workspaceRef.endpointName || tab.workspaceRef.endpointId
      : (tab.desktopTarget?.hostName ?? '')
  const scoped = hostIdFromScope(tab.tabScope) !== undefined
  const edited = useRef(false)
  const listId = useId()
  const [candidates, setCandidates] = useState<string[]>([])
  const [hostHint, setHostHint] = useState('')
  const request = useDesktopSessionStore((state) => state.connectRequests[tab.id])
  const [devices, setDevices] = useState<RemoteDesktopDevice[] | null>(null)
  const [deviceId, setDeviceId] = useState(tab.desktopTarget?.deviceId ?? NEW_DEVICE)
  const [name, setName] = useState(
    hostKey && !tab.desktopTarget?.deviceId
      ? hostName.slice(0, 80)
      : tab.title === '远程桌面'
        ? ''
        : tab.title,
  )
  const [host, setHost] = useState(tab.desktopTarget?.host ?? '')
  const [port, setPort] = useState(tab.desktopTarget?.port ?? 5900)
  const [phase, setPhase] = useState<Phase>('idle')
  const [message, setMessage] = useState('')
  const [pasteNotice, setPasteNotice] = useState('')
  const [usernameRequired, setUsernameRequired] = useState(false)
  const fit = (tab.desktopView ?? 'fit') === 'fit'
  const [fullscreen, setFullscreen] = useState(false)
  const [pointerSize, setPointerSize] = useState<PointerSize>('large')
  const [interrupted, setInterrupted] = useState(false)
  const [displays, setDisplays] = useState<RemoteDisplay[]>(NO_DISPLAYS)
  const [shownDisplay, setShownDisplay] = useState<number | null>(null)
  const [displayNotice, setDisplayNotice] = useState('')
  const displayPreference = normalizeDisplayPreference(tab.desktopDisplay)
  const preferenceRef = useRef(displayPreference)
  preferenceRef.current = displayPreference
  /** The Mac's latest display list in this session, and a switch it has not yet made. */
  const displayState = useRef<{
    displays: RemoteDisplay[]
    shown: number | null
    pending?: number | null
  } | null>(null)
  const diagRef = useRef<DesktopDiagnostics | null>(null)
  /** Resolves to the native window fullscreen state before we entered; null when not entered. */
  const windowWasFullscreen = useRef<Promise<boolean | null> | null>(null)
  const target = useRef<HTMLDivElement>(null)
  const client = useRef<RFB | null>(null)
  const pendingClipboardSubscription = useRef<DesktopChannel | null>(null)
  const submitCredentials = useRef<
    ((credentials: { username?: string; password: string }) => void) | null
  >(null)
  const generation = useRef(0)
  const handshakeTimer = useRef<number | undefined>(undefined)
  const releaseDiagnostics = useRef<(() => void) | undefined>(undefined)
  const sessionRef = useRef<string | null>(null)
  /** Credentials typed with "remember" ticked; saved only after the RFB session connects. */
  const pendingRemember = useRef<DesktopCredential | null>(null)
  /** Devices whose saved password was rejected; skip autofill until the user saves a new one. */
  const rejectedSaved = useRef(new Set<string>())
  const activeRef = useRef(active)
  activeRef.current = active
  const focused = useTabStore((state) => state.activeTabId === tab.id)
  const reportActive = () => {
    if (scoped && sessionRef.current)
      void api()
        .setActive(
          sessionRef.current,
          activeRef.current && useTabStore.getState().activeTabId === tab.id,
        )
        .catch(() => {})
  }
  useLayoutEffect(reportActive, [active, focused, scoped])
  const selected = devices?.find((device) => device.id === deviceId)

  const stop = (): void => {
    generation.current++
    window.clearTimeout(handshakeTimer.current)
    submitCredentials.current = null
    releaseDiagnostics.current?.()
    releaseDiagnostics.current = undefined
    pendingRemember.current = null
    sessionRef.current = null
    pendingClipboardSubscription.current = null
    displayState.current = null
    diagRef.current = null
    setDisplays(NO_DISPLAYS)
    setShownDisplay(null)
    setDisplayNotice('')
    const rfb = client.current
    client.current = null
    rfb?.disconnect()
  }
  useEffect(() => stop, [])

  const fillFrom = (device: RemoteDesktopDevice): void => {
    setDeviceId(device.id)
    setName(device.name)
    setHost(device.host)
    setPort(device.port)
  }

  // Load the Studio-local catalog; migrate a legacy Tab that still stores host/port.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        let list = await api().listDevices()
        if (cancelled) return
        const legacy = tab.desktopTarget
        if (!legacy?.deviceId && legacy?.host) {
          try {
            const migrated = await api().saveDevice({
              id: null,
              name: tab.title.trim() || legacy.host,
              host: legacy.host,
              port: legacy.port ?? 5900,
            })
            useTabStore.getState().setDesktopTarget(tab.id, migrated.name, {
              deviceId: migrated.id,
              ...(hostKey ? { hostKey } : {}),
            })
            list = await api().listDevices()
            if (!cancelled && !edited.current) fillFrom(migrated)
          } catch (error) {
            // Keep the legacy address in the form so the user can correct it and connect.
            console.warn('[RemoteDesktop] 旧标签地址迁移失败', String(error))
          }
        } else if (legacy?.deviceId) {
          const known = list.find((device) => device.id === legacy.deviceId)
          if (known && !edited.current) fillFrom(known)
          else if (!known && !edited.current) {
            setDeviceId(NEW_DEVICE)
            setMessage('本机未配置这台设备，请填写地址后连接。')
          }
        }
        if (!cancelled) setDevices(list)
        if (!cancelled && hostKey) {
          try {
            const info = await api().hostTarget(hostKey)
            if (cancelled) return
            setCandidates(info.candidates)
            setHostHint(info.reason ? reasonText[info.reason] : '')
            if (edited.current || legacy?.host || list.some((item) => item.id === legacy?.deviceId))
              return
            const match =
              info.device ??
              info.candidates
                .map((address) => list.find((item) => item.host === address))
                .find(Boolean)
            if (match) fillFrom(match)
            else {
              setName(hostName.slice(0, 80))
              setHost(info.candidates[0] ?? '')
            }
          } catch {
            if (!cancelled) setHostHint(lookupFailure)
          }
        }
      } catch (error) {
        console.warn('[RemoteDesktop] 读取远程设备列表失败', String(error))
        if (!cancelled) {
          setDevices([])
          if (hostKey) setHostHint(lookupFailure)
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // Runs once per Tab; later changes go through this component.
  }, [tab.id])

  useLayoutEffect(() => {
    const rfb = client.current
    if (rfb) {
      if (!active) {
        releaseDesktopKeys(rfb)
        rfb.blur()
      }
      rfb.viewOnly = !active
      if (active && pendingClipboardSubscription.current) {
        // noVNC skips Apple command 21 during a view-only ServerInit and only
        // grabs the keyboard on resume. Subscribe once, before the first copy.
        pendingClipboardSubscription.current.send(new Uint8Array([21, 0, 0, 1, 0, 0, 0, 0]))
        pendingClipboardSubscription.current = null
      }
      // Keys only reach the remote when the canvas has focus; take it on connect/return.
      if (active && phase === 'connected') rfb.focus({ preventScroll: true })
      // Fullscreen always scales the remote screen to the display.
      rfb.scaleViewport = fit || fullscreen
    }
  }, [active, fit, fullscreen, phase])

  const refreshDevices = async (): Promise<void> => {
    try {
      setDevices(await api().listDevices())
    } catch {
      /* keep the previous list */
    }
  }

  const forgetSaved = async (): Promise<void> => {
    if (!selected) return
    await api().forgetCredential(selected.id)
    rejectedSaved.current.delete(selected.id)
    await refreshDevices()
    setMessage('已删除本机保存的密码。')
  }

  /** Ask the Mac for the display the Tab wants, once per pending switch. */
  const applyDisplay = (): void => {
    const state = displayState.current
    const rfb = client.current
    if (!state || !rfb) return
    const choice = resolveDisplay(state.displays, preferenceRef.current)
    if (choice.fellBack) {
      const main = mainDisplay(state.displays)
      const fallback: DisplayPreference = main
        ? (displayRole(state.displays, main.id) ?? 'all')
        : 'all'
      diagRef.current?.stage('chosen display gone; showing the main display')
      setDisplayNotice('选中的显示器已不可用，已切回主屏')
      useTabStore.getState().setDesktopDisplay(tab.id, fallback)
    }
    if (choice.id === state.shown) {
      state.pending = undefined
      return
    }
    if (state.pending === choice.id) return
    if (rfb.selectAppleDisplay(choice.id)) {
      state.pending = choice.id
      diagRef.current?.stage(`display select ${choice.id ?? 'all'}`)
    }
  }

  const connect = async (event?: FormEvent, bound?: RemoteDesktopDevice): Promise<void> => {
    event?.preventDefault()
    if (!bound && !host.trim()) {
      setMessage('请填写主机名或 IP。')
      return
    }
    edited.current = true
    stop()
    const attempt = generation.current
    setInterrupted(false)
    setPhase('connecting')
    setPasteNotice('')
    setMessage('')
    const fail = (explanation: string): void => {
      if (generation.current !== attempt) return
      stop()
      setInterrupted(true)
      setMessage(explanation)
      setPhase('ended')
    }
    let device: RemoteDesktopDevice
    try {
      device =
        bound ??
        (await api().saveDevice({
          id: deviceId || null,
          name: name.trim() || host.trim(),
          host: host.trim(),
          port,
        }))
    } catch {
      fail('设备地址无效，请检查主机名、IP 和端口。')
      return
    }
    if (generation.current !== attempt) return
    fillFrom(device)
    void refreshDevices()
    useTabStore.getState().setDesktopTarget(tab.id, device.name, {
      deviceId: device.id,
      ...(hostKey ? { hostKey } : {}),
    })
    const sessionId = crypto.randomUUID()
    const input = {
      sessionId,
      tabId: tab.id,
      ...(scoped ? { hostKey } : {}),
      workspaceKey: getWorkspaceStateKey(),
      ownerKey: getWorkspaceStateOwnerKey(),
      deviceId: device.id,
    }
    try {
      const [{ default: Viewer }] = await Promise.all([
        import('@novnc/novnc'),
        flushPendingWorkbenchTabWrites(),
      ])
      if (generation.current !== attempt || !target.current) return
      sessionRef.current = sessionId
      const channel = new DesktopChannel(input)
      const rfb = new Viewer(target.current, channel, { shared: true, appleClipboard: true })
      client.current = rfb
      const diag = createDesktopDiagnostics(`${device.host}:${device.port}`)
      diagRef.current = diag
      diag.stage('connecting')
      const uncopy = installMacCopyText(
        rfb,
        target.current,
        () => activeRef.current && generation.current === attempt && !rfb.viewOnly,
        (sequence, text) => api().copyText(sessionId, sequence, text),
        setPasteNotice,
      )
      const unpaste = installMacImagePaste(
        rfb,
        target.current,
        () => activeRef.current && generation.current === attempt && !rfb.viewOnly,
        (supported) => api().pasteImage(sessionId, supported),
        setPasteNotice,
        diag.paste,
      )
      const unwatch = diag.watchInput(target.current, () => activeRef.current, rfb, channel)
      const unwheel = installMacWheel(
        rfb,
        target.current,
        (emit) => channel.batchPointerInput(emit),
        diag.wheelSteps,
      )
      if (!unwheel) console.warn('[RemoteDesktop] 无法校正触控板滚动步长')
      const unprobe = installNoVncProbe(rfb, diag)
      if (!unprobe) console.warn('[RemoteDesktop] 无法安装画面性能探针')
      // macOS hides the pointer while typing and then sends a transparent cursor shape.
      rfb.showDotCursor = true
      releaseDiagnostics.current = () => {
        uncopy()
        unpaste()
        unwatch()
        unwheel?.()
        unprobe?.()
        diag.summary()
      }
      if (!applyMacServerModifiers(rfb)) {
        console.warn('[RemoteDesktop] 无法校正 Mac 修饰键映射')
      }
      rfb.scaleViewport = fit
      rfb.viewOnly = !activeRef.current
      const on = (name: string, fn: (e: Event) => void): void => {
        rfb.addEventListener(name, (e) => {
          if (generation.current === attempt) fn(e)
        })
      }
      let disconnectMessage = '未能建立桌面连接，请检查地址、屏幕共享设置和认证方式。'
      channel.onrefused = (reason) => {
        diag.stage(`open refused: ${reason}`)
        disconnectMessage =
          reason === 'device-missing'
            ? '本机未找到这台设备，请重新填写地址。'
            : '当前标签无法连接，请切回该标签后重试。'
      }
      handshakeTimer.current = window.setTimeout(
        () => fail('握手超时，请检查远端是否在线并已开启 VNC 屏幕共享。'),
        20000,
      )

      let usedSaved = false
      let credentialsHandled = false
      let passwordOnly = false
      on('credentialsrequired', (e) => {
        // noVNC re-emits this while waiting for more bytes; handle it once per attempt.
        if (credentialsHandled) return
        credentialsHandled = true
        window.clearTimeout(handshakeTimer.current)
        const fields = (e as CustomEvent<{ types: string[] }>).detail.types
        diag.stage(`credentials required: ${fields.join(',')}`)
        if (fields.some((field) => !['username', 'password'].includes(field))) {
          fail('此屏幕共享认证方式暂不支持。')
          return
        }
        // macOS Screen Sharing drops an unanswered auth challenge after a few minutes.
        disconnectMessage = '等待认证期间远端已关闭连接，请重新连接后再输入凭据。'
        passwordOnly = fields.length === 1 && fields[0] === 'password'
        setUsernameRequired(fields.includes('username'))
        submitCredentials.current = (credentials) => {
          disconnectMessage = '提交凭据后远端关闭了连接，未返回认证结果。'
          armAuthTimeout()
          rfb.sendCredentials(credentials)
        }
        const showForm = (): void => {
          if (generation.current === attempt) setPhase('credentials')
        }
        if (!device.savedCredential || rejectedSaved.current.has(device.id)) {
          showForm()
          return
        }
        void api()
          .savedCredential(sessionId)
          .then((saved) => {
            if (generation.current !== attempt) return
            if (!saved) {
              diag.stage('saved credential unavailable; asking user')
              showForm()
              return
            }
            usedSaved = true
            diag.stage('using saved credential')
            submitCredentials.current?.(
              fields.includes('username') ? saved : { password: saved.password },
            )
          })
          .catch(showForm)
      })
      on('securityfailure', (e) => {
        const detail = (e as CustomEvent<{ status?: number; reason?: string }>).detail
        const reason = detail?.reason?.trim().slice(0, 200)
        diag.stage(`security failure status=${detail?.status} reason=${reason ?? ''}`)
        if (usedSaved) {
          rejectedSaved.current.add(device.id)
          disconnectMessage = '已保存的密码未通过认证，请重新连接并手动输入。'
        } else if (passwordOnly) {
          disconnectMessage = 'VNC 认证失败，请核对远端 VNC 服务配置的访问密码。'
        } else {
          disconnectMessage = '屏幕共享认证失败，请检查账号、密码和共享权限。'
        }
        if (reason) disconnectMessage += ` 远端返回：${reason}`
      })
      on('appledisplays', (e) => {
        const detail = (e as CustomEvent<{ shown?: unknown; displays?: unknown }>).detail
        const list = sanitizeDisplays(detail?.displays)
        const shown = typeof detail?.shown === 'number' ? detail.shown : null
        const previous = displayState.current
        const changed = !previous || !sameDisplays(previous.displays, list)
        if (changed || previous?.shown !== shown) {
          const summary = list
            .map((d) => `${d.id}${d.main ? ' main' : ''} ${d.width}x${d.height}`)
            .join(', ')
          diag.stage(`displays n=${list.length} shown=${shown ?? 'all'} [${summary}]`)
        }
        const kept = previous && !changed ? previous.displays : list
        displayState.current = { displays: kept, shown, pending: previous?.pending }
        setDisplays(kept.length > 1 ? kept : NO_DISPLAYS)
        setShownDisplay(shown)
        applyDisplay()
      })
      on('serververification', () => {
        diag.stage('server verification requested')
        fail('该服务器要求额外的身份验证，本次连接已结束。')
      })
      on('connect', () => {
        if (rfb.viewOnly && rfb.capabilities.appleImageClipboard !== undefined)
          pendingClipboardSubscription.current = channel
        window.clearTimeout(handshakeTimer.current)
        disconnectMessage = '与远端桌面的连接已中断。'
        const canvas = target.current?.querySelector('canvas')
        diag.stage(
          `connected appleImageClipboard=${rfb.capabilities.appleImageClipboard ?? 'unavailable'} framebuffer=${canvas?.width}x${canvas?.height} viewOnly=${rfb.viewOnly}`,
        )
        if (hostKey) {
          void api()
            .bindHost(sessionId)
            .then((ok) => {
              if (!ok) diag.stage('host binding declined')
            })
            .catch(() => diag.stage('host binding failed'))
        }
        const remember = pendingRemember.current
        pendingRemember.current = null
        if (remember) {
          void api()
            .rememberCredential(sessionId, remember)
            .then((ok) => {
              diag.stage(ok ? 'credential saved on this Mac' : 'credential not saved')
              if (ok) rejectedSaved.current.delete(device.id)
              return refreshDevices()
            })
            .catch(() => diag.stage('credential save failed'))
        }
        setPhase('connected')
      })
      on('disconnect', (e) => {
        diag.stage(`disconnect clean=${(e as CustomEvent<{ clean?: boolean }>).detail?.clean}`)
        client.current = null
        fail(disconnectMessage)
      })
      void channel.start(reportActive)
    } catch {
      fail('无法启动远程桌面，请重新连接。')
    }
  }

  useEffect(() => {
    if (!request || devices === null) return
    const device = useDesktopSessionStore.getState().takeRequest(tab.id)
    if (
      device &&
      active &&
      useTabStore.getState().activeTabId === tab.id &&
      (phase === 'idle' || phase === 'ended')
    )
      void connect(undefined, device)
  }, [request, devices, active, tab.id, phase])

  function armAuthTimeout(): void {
    window.clearTimeout(handshakeTimer.current)
    handshakeTimer.current = window.setTimeout(() => {
      stop()
      setInterrupted(true)
      setPhase('ended')
      setMessage('认证响应超时，请重新连接。')
    }, 20000)
  }

  function authenticate(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    const password = String(fields.get('password') ?? '')
    const username = String(fields.get('username') ?? '')
    const credentials = usernameRequired ? { username, password } : { password }
    pendingRemember.current =
      fields.get('remember') === 'on' && username && password ? { username, password } : null
    form.reset()
    setPhase('connecting')
    submitCredentials.current?.(credentials)
  }

  function disconnect(): void {
    stop()
    setInterrupted(false)
    setMessage('已断开，远端应用仍在运行。')
    setPhase('ended')
  }

  function enterFullscreen(): void {
    if (phase !== 'connected' || fullscreen) return
    setFullscreen(true)
    windowWasFullscreen.current = window.cclinkStudio.window
      .setFullscreen(true)
      .then((result) => result.previous ?? null)
      .catch(() => null)
  }

  function exitFullscreen(): void {
    setFullscreen(false)
    restoreWindow()
  }

  /** Undo our native fullscreen, unless the user already had the window fullscreen before. */
  function restoreWindow(): void {
    const pending = windowWasFullscreen.current
    windowWasFullscreen.current = null
    // Awaiting the enter request also covers an exit that races ahead of it.
    void pending?.then((previous) => {
      if (previous === false) void window.cclinkStudio.window.setFullscreen(false)
    })
  }
  const restoreWindowRef = useRef(restoreWindow)
  restoreWindowRef.current = restoreWindow
  // Closing the Tab or switching workspace while fullscreen must not strand the window.
  useEffect(() => () => restoreWindowRef.current(), [])

  // Controller for the status bar and tab bar; refreshed every render so it sees current state.
  const controllerImpl = useRef<DesktopSessionController | null>(null)
  controllerImpl.current = {
    setView: (view) => useTabStore.getState().setDesktopView(tab.id, view),
    setFullscreen: (on) => (on ? enterFullscreen() : exitFullscreen()),
    setPointerSize: (size) => {
      setPointerSize(size)
      if (active && phase === 'connected') client.current?.focus({ preventScroll: true })
    },
    setDisplay: (display) => {
      setDisplayNotice('')
      useTabStore.getState().setDesktopDisplay(tab.id, display)
      if (active && phase === 'connected') client.current?.focus({ preventScroll: true })
    },
    reconnect: () => void connect(),
    disconnect,
  }
  useEffect(
    () =>
      registerDesktopController(tab.id, {
        setView: (view) => controllerImpl.current?.setView(view),
        setFullscreen: (on) => controllerImpl.current?.setFullscreen(on),
        setPointerSize: (size) => controllerImpl.current?.setPointerSize(size),
        setDisplay: (display) => controllerImpl.current?.setDisplay(display),
        hostLookupFailed: () => setHostHint(lookupFailure),
        reconnect: () => controllerImpl.current?.reconnect(),
        disconnect: () => controllerImpl.current?.disconnect(),
      }),
    [tab.id],
  )

  const publish = useDesktopSessionStore((state) => state.publish)
  useEffect(() => {
    publish(tab.id, {
      phase,
      deviceName: name.trim() || host.trim() || '远程桌面',
      endpoint: `${host.trim()}:${port}`,
      interrupted,
      fullscreen,
      pointerSize,
      displays,
      shownDisplay,
    })
  }, [
    publish,
    tab.id,
    phase,
    name,
    host,
    port,
    interrupted,
    fullscreen,
    pointerSize,
    displays,
    shownDisplay,
  ])

  // A new choice from the menu, or a choice restored with the Tab.
  const preferenceKey = JSON.stringify(displayPreference ?? null)
  useEffect(() => {
    if (phase === 'connected') applyDisplay()
    // applyDisplay reads the latest state through refs.
  }, [preferenceKey, phase])

  useEffect(() => {
    if (!displayNotice) return
    const timer = window.setTimeout(() => setDisplayNotice(''), 5000)
    return () => window.clearTimeout(timer)
  }, [displayNotice])
  // StrictMode immediately re-registers the controller on its simulated remount.
  useEffect(
    () => () =>
      queueMicrotask(() => {
        if (!getDesktopController(tab.id)) publish(tab.id, null)
      }),
    [publish, tab.id],
  )

  // Leave fullscreen whenever the session is no longer usable or the Tab is hidden.
  useEffect(() => {
    if (fullscreen && (phase !== 'connected' || !active)) exitFullscreen()
    // exitFullscreen only touches refs and state setters.
  }, [fullscreen, phase, active])

  const fullscreenRef = useRef(fullscreen)
  fullscreenRef.current = fullscreen
  // Keep the local fullscreen shortcuts out of noVNC, including repeats after the mode changes.
  useEffect(() => {
    const screen = target.current
    if (!screen) return
    let consumedCode: string | undefined
    const onKey = (event: KeyboardEvent): void => {
      if (!activeRef.current) return
      if (event.code === consumedCode && (event.type === 'keyup' || event.repeat)) {
        event.preventDefault()
        event.stopPropagation()
        if (event.type === 'keyup') consumedCode = undefined
        return
      }
      if (event.type !== 'keydown' || event.repeat) return
      if (event.code === consumedCode) consumedCode = undefined
      if (
        !fullscreenRef.current &&
        !(event.target instanceof Node && screen.contains(event.target))
      ) {
        return
      }
      const exit =
        fullscreenRef.current &&
        event.code === 'Escape' &&
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      const toggle = event.ctrlKey && event.altKey && event.metaKey && event.code === 'KeyF'
      if (!exit && !toggle) return
      consumedCode = event.code
      event.preventDefault()
      event.stopPropagation()
      controllerImpl.current?.setFullscreen(!fullscreenRef.current)
    }
    const unsubscribe = window.cclinkStudio.window.onFullscreenExit(() => {
      if (activeRef.current && fullscreenRef.current) controllerImpl.current?.setFullscreen(false)
    })
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      unsubscribe()
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
  }, [])
  const busy = phase !== 'idle' && phase !== 'ended'
  return (
    <section
      className={`remote-desktop ${fullscreen ? 'fullscreen' : ''}`}
      hidden={!active}
      aria-label="远程桌面"
    >
      {phase === 'connecting' && (
        <div className="remote-desktop-form" role="status">
          <h2>正在连接 {name.trim() || host}</h2>
          <p>
            {host}:{port}
          </p>
          <button type="button" onClick={disconnect}>
            取消
          </button>
        </div>
      )}
      {fullscreen && (
        <div className="remote-desktop-fullscreen-bar">
          <span className="remote-desktop-dot connected" aria-hidden="true" />
          <span className="remote-desktop-fullscreen-device">{name.trim() || host} · 已连接</span>
          <button type="button" onClick={exitFullscreen} aria-keyshortcuts="Meta+Escape">
            退出全屏 <kbd>⌘ Esc</kbd>
          </button>
          <button type="button" className="danger" onClick={disconnect}>
            断开
          </button>
        </div>
      )}
      {phase === 'connected' && pasteNotice && (
        <div role="status" className="remote-desktop-paste-notice">
          {pasteNotice}
        </div>
      )}
      {phase === 'connected' && displayNotice && (
        <div role="status" className="remote-desktop-paste-notice remote-desktop-display-notice">
          <span>{displayNotice}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setDisplayNotice('')}>
            ✕
          </button>
        </div>
      )}
      <div
        className="remote-desktop-screen"
        data-remote-desktop-screen
        data-pointer-size={pointerSize}
        ref={target}
        hidden={phase !== 'connected'}
      />
      {!busy && (
        <form
          className="remote-desktop-form"
          onChange={() => {
            edited.current = true
          }}
          onSubmit={(event) => void connect(event)}
        >
          <h2>连接 VNC 桌面</h2>
          <p>
            在远端开启 VNC 服务，通过可信网络连接。Mac 可在「系统设置 → 通用 →
            共享」中开启屏幕共享。
          </p>
          {devices && devices.length > 0 && (
            <label>
              本机设备
              <select
                value={deviceId}
                onChange={(e) => {
                  const next = devices.find((device) => device.id === e.target.value)
                  if (next) fillFrom(next)
                  else {
                    setDeviceId(NEW_DEVICE)
                    setName('')
                    setHost('')
                    setPort(5900)
                  }
                }}
              >
                {devices.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.name} · {device.host}
                  </option>
                ))}
                <option value={NEW_DEVICE}>新设备…</option>
              </select>
            </label>
          )}
          <label>
            设备名称
            <input
              value={name}
              placeholder="美国 Mac"
              maxLength={80}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            主机名或 IP
            <input
              required
              list={candidates.length ? listId : undefined}
              value={host}
              placeholder="mac-mini.local"
              maxLength={253}
              onChange={(e) => setHost(e.target.value)}
            />
          </label>
          {candidates.length > 0 && (
            <datalist id={listId}>
              {candidates
                .filter((value) => value !== host)
                .map((value) => (
                  <option key={value} value={value} />
                ))}
            </datalist>
          )}
          <details>
            <summary>端口 · {port}</summary>
            <input
              aria-label="屏幕共享端口"
              type="number"
              min={5900}
              max={5999}
              required
              value={port}
              onChange={(e) => setPort(Number(e.target.value))}
            />
          </details>
          {selected?.savedCredential && (
            <p className="remote-desktop-saved">
              本机已保存这台设备的密码，连接时自动使用。
              <button type="button" onClick={() => void forgetSaved()}>
                删除已保存的密码
              </button>
            </p>
          )}
          {message && <p role="status">{message}</p>}
          {hostKey && hostHint && <p>{hostHint}</p>}
          {hostKey && (
            <p>
              连接成功后，会记为『{hostName}
              』的远程桌面，主机页和同主机的项目共用。选择其他设备并连接成功后会替换原绑定。
            </p>
          )}
          <button className="desktop-primary">{phase === 'ended' ? '重新连接' : '连接'}</button>
        </form>
      )}
      {phase === 'credentials' && (
        <form className="remote-desktop-form" onSubmit={authenticate} autoComplete="off">
          <h2>屏幕共享认证</h2>
          <p>
            {name.trim() || host} ·{' '}
            {usernameRequired
              ? '输入远端屏幕共享账号和密码。'
              : '此服务仅要求密码。请输入远端 VNC 服务配置的访问密码。'}
          </p>
          {usernameRequired && (
            <label>
              用户名
              <input name="username" required autoComplete="off" />
            </label>
          )}
          <label>
            {usernameRequired ? '密码' : 'VNC 访问密码'}
            <input name="password" required type="password" autoComplete="off" />
          </label>
          {usernameRequired && (
            <label className="remote-desktop-check">
              <input type="checkbox" name="remember" />
              在本机记住密码（连接成功后保存到 Studio 本地凭证文件，不进入项目）
            </label>
          )}
          <div className="remote-desktop-actions">
            <button type="button" onClick={disconnect}>
              取消
            </button>
            <button className="desktop-primary">确认连接</button>
          </div>
        </form>
      )}
    </section>
  )
}
