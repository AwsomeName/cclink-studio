import { useRef, useState } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { IconCheck, IconChevronDown, IconFitWidth, IconZoomIn } from '../../components/common/Icons'
import { PageBar } from '../../components/workbench/PageBar'
import type { Tab } from '../../types'
import {
  combinedSize,
  displayOptions,
  displayRole,
  layoutBoxes,
  type DisplayOption,
} from './desktop-displays'
import {
  desktopStatusLabel,
  getDesktopController,
  isDesktopSessionLive,
  useDesktopSessionStore,
  type DesktopSessionView,
} from './desktop-session-store'
import './remote-desktop.css'

export const DESKTOP_FULLSCREEN_SHORTCUT = '⌃⌥⌘F'

export function dotState(view: DesktopSessionView): string {
  if (view.phase === 'connected') return 'connected'
  if (isDesktopSessionLive(view)) return 'pending'
  return view.interrupted ? 'interrupted' : 'idle'
}

const MAP_WIDTH = 200
const MAP_HEIGHT = 46

/** Name of the display being shown, for labels; null when there is nothing to choose. */
export function shownDisplayLabel(view: DesktopSessionView): string | null {
  const options = displayOptions(view.displays)
  if (options.length === 0) return null
  if (view.shownDisplay === null) return '全部显示器'
  return options.find((option) => option.id === view.shownDisplay)?.label ?? null
}

/** Display choice for a Mac with several displays: an arrangement map and a radio list. */
function DisplayItems({
  tabId,
  view,
  close,
}: {
  tabId: string
  view: DesktopSessionView
  close(): void
}): React.ReactElement | null {
  const options = displayOptions(view.displays)
  if (options.length === 0) return null
  const controller = getDesktopController(tabId)
  const connected = view.phase === 'connected'
  const choose = (option: DisplayOption | null): void => {
    close()
    const role = option ? displayRole(view.displays, option.id) : null
    controller?.setDisplay(role ?? 'all')
  }
  const combined = combinedSize(view.displays)
  const boxes = layoutBoxes(view.displays, MAP_WIDTH, MAP_HEIGHT)
  return (
    <div role="group" aria-label="显示器">
      <div className="remote-desktop-menu-label">显示器</div>
      {/* Pointer shortcut for the list below, which carries the accessible choice. */}
      <div className="remote-desktop-display-map" aria-hidden="true">
        {boxes.map((box) => {
          const option = options.find((o) => o.id === box.id)
          if (!option) return null
          return (
            <button
              key={box.id}
              type="button"
              tabIndex={-1}
              disabled={!connected}
              className={view.shownDisplay === box.id ? 'shown' : undefined}
              style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
              title={`${option.label} · ${option.width}×${option.height}`}
              aria-label={`${option.label} · ${option.width}×${option.height}`}
              onClick={() => choose(option)}
            >
              {option.mark}
            </button>
          )
        })}
      </div>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="menuitemradio"
          aria-checked={view.shownDisplay === option.id}
          title={`${option.label} · ${option.width}×${option.height}`}
          aria-label={`${option.label} · ${option.width}×${option.height}`}
          disabled={!connected}
          onClick={() => choose(option)}
        >
          <span className="remote-desktop-menu-check">
            {view.shownDisplay === option.id && <IconCheck size={11} />}
          </span>
          <span>{option.label}</span>
          <span className="remote-desktop-menu-meta">
            {option.width}×{option.height}
          </span>
        </button>
      ))}
      <button
        type="button"
        role="menuitemradio"
        aria-checked={view.shownDisplay === null}
        title={`全部显示器 · ${combined.width}×${combined.height}`}
        aria-label={`全部显示器 · ${combined.width}×${combined.height}`}
        disabled={!connected}
        onClick={() => choose(null)}
      >
        <span className="remote-desktop-menu-check">
          {view.shownDisplay === null && <IconCheck size={11} />}
        </span>
        <span>全部显示器</span>
        <span className="remote-desktop-menu-meta">
          {combined.width}×{combined.height}
        </span>
      </button>
      <div className="remote-desktop-menu-sep" role="separator" />
    </div>
  )
}

function ViewItems({
  tab,
  view,
  close,
}: {
  tab: Tab
  view: DesktopSessionView
  close(): void
}): React.ReactElement {
  const controller = getDesktopController(tab.id)
  const current = tab.desktopView ?? 'fit'
  const connected = view.phase === 'connected'
  const item = (label: string, checked: boolean, run: () => void, hint?: string) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      title={hint ? `${label}（${hint}）` : label}
      aria-label={label}
      disabled={!connected}
      onClick={() => {
        close()
        run()
      }}
    >
      <span className="remote-desktop-menu-check">{checked && <IconCheck size={11} />}</span>
      <span>{label}</span>
      {hint && <kbd>{hint}</kbd>}
    </button>
  )
  return (
    <>
      <DisplayItems tabId={tab.id} view={view} close={close} />
      {item('适应窗口', current === 'fit' && !view.fullscreen, () => {
        controller?.setFullscreen(false)
        controller?.setView('fit')
      })}
      {item('原始大小', current === 'original' && !view.fullscreen, () => {
        controller?.setFullscreen(false)
        controller?.setView('original')
      })}
      {item(
        '全屏',
        view.fullscreen,
        () => controller?.setFullscreen(true),
        DESKTOP_FULLSCREEN_SHORTCUT,
      )}
      <div className="remote-desktop-menu-sep" role="separator" />
      <div role="group" aria-label="鼠标大小">
        {item('原始指针', view.pointerSize === 'remote', () =>
          controller?.setPointerSize('remote'),
        )}
        {item('大箭头', view.pointerSize === 'large', () => controller?.setPointerSize('large'))}
        {item('超大箭头', view.pointerSize === 'extra-large', () =>
          controller?.setPointerSize('extra-large'),
        )}
      </div>
    </>
  )
}

function DisconnectItem({
  tabId,
  connected,
  close,
}: {
  tabId: string
  connected: boolean
  close(): void
}): React.ReactElement {
  const label = connected ? '断开远程桌面' : '取消连接'
  return (
    <button
      type="button"
      role="menuitem"
      className="danger"
      title={label}
      aria-label={label}
      onClick={() => {
        close()
        getDesktopController(tabId)?.disconnect()
      }}
    >
      <span className="remote-desktop-menu-check" />
      {label}
    </button>
  )
}

/** Status dot rendered inside a remote desktop workbench tab. */
export function RemoteDesktopTabControls({ tab }: { tab: Tab }): React.ReactElement | null {
  const view = useDesktopSessionStore((state) => state.sessions[tab.id])
  if (!view || view.phase === 'idle') return null
  const label = desktopStatusLabel(view)
  return (
    <span className={`remote-desktop-dot ${dotState(view)}`} aria-label={label} title={label} />
  )
}

/** 远程桌面本页栏：会话存在且非 idle、非全屏时显示在画面上方。 */
export function RemoteDesktopPageBar({ tab }: { tab: Tab }): React.ReactElement | null {
  const view = useDesktopSessionStore((state) => state.sessions[tab.id])
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  if (!view || view.phase === 'idle' || view.fullscreen) return null

  const controller = getDesktopController(tab.id)
  const live = isDesktopSessionLive(view)
  const statusLabel = desktopStatusLabel(view)
  const display = view.phase === 'connected' ? shownDisplayLabel(view) : null
  const statusText = display ? `${statusLabel} · ${display}` : statusLabel
  const mode = tab.desktopView ?? 'fit'
  const modeLabel = mode === 'fit' ? '适应窗口' : '原始大小'
  const modeTitle = `显示方式：${modeLabel}${display ? ` · ${display}` : ''}`
  const actionLabel = live ? (view.phase === 'connected' ? '断开' : '取消连接') : '重新连接'
  const actionTitle = live
    ? view.phase === 'connected'
      ? '断开远程桌面'
      : '取消连接'
    : '重新连接远程桌面'

  return (
    <PageBar
      className="remote-desktop-page-bar"
      title={`${view.deviceName} · ${view.endpoint} · ${statusText}`}
      right={
        <>
          <button
            ref={anchorRef}
            type="button"
            className="page-bar-button collapsible"
            aria-haspopup="menu"
            aria-expanded={open}
            title={modeTitle}
            aria-label={modeTitle}
            onClick={() => setOpen((current) => !current)}
          >
            {mode === 'fit' ? <IconFitWidth size={14} /> : <IconZoomIn size={14} />}
            <span className="page-bar-label">{modeLabel}</span>
            <IconChevronDown size={11} />
          </button>
          <FloatingSurface
            anchorRef={anchorRef}
            open={open}
            placement="bottom-end"
            role="menu"
            className="remote-desktop-menu"
            onRequestClose={() => setOpen(false)}
          >
            <div
              className="remote-desktop-menu-body"
              onContextMenu={(event) => event.stopPropagation()}
            >
              <ViewItems tab={tab} view={view} close={() => setOpen(false)} />
            </div>
          </FloatingSurface>
          <button
            type="button"
            className={`page-bar-button ${
              !live && view.interrupted
                ? 'primary'
                : view.phase === 'connected'
                  ? 'bordered danger'
                  : 'bordered'
            }`}
            title={actionTitle}
            aria-label={actionTitle}
            onClick={() => {
              if (live) controller?.disconnect()
              else controller?.reconnect()
            }}
          >
            {actionLabel}
          </button>
        </>
      }
    >
      <span className={`remote-desktop-dot ${dotState(view)}`} aria-hidden="true" />
      <span className="page-bar-text">{view.deviceName}</span>
      <span className={`page-bar-status${view.interrupted && !live ? ' error' : ''}`}>
        {statusText}
      </span>
    </PageBar>
  )
}

/** Status bar item for the active remote desktop tab; all connection actions live in its menu. */
export function RemoteDesktopStatusItem({ tab }: { tab: Tab }): React.ReactElement | null {
  const view = useDesktopSessionStore((state) => state.sessions[tab.id])
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  // Shown while connecting/connected, and after an unexpected drop so reconnect is one click away.
  if (!view || (!isDesktopSessionLive(view) && !view.interrupted)) return null
  const controller = getDesktopController(tab.id)
  const label = desktopStatusLabel(view)
  const live = isDesktopSessionLive(view)
  const display = view.phase === 'connected' ? shownDisplayLabel(view) : null
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`status-bar-item remote-desktop-status ${dotState(view)}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${view.deviceName} · ${view.endpoint}`}
        data-overflow={`远程桌面 ${view.deviceName} · ${label}`}
        aria-label={`远程桌面 ${view.deviceName} · ${label}`}
        onClick={() => setOpen(!open)}
      >
        <span className={`remote-desktop-dot ${dotState(view)}`} aria-hidden="true" />
        <span className="status-bar-text">
          {view.deviceName} · {label}
          {display ? ` · ${display}` : ''}
          {view.interrupted && !live ? ' · 重新连接' : ''}
        </span>
      </button>
      <FloatingSurface
        anchorRef={anchorRef}
        open={open}
        placement="top-start"
        role="menu"
        className="remote-desktop-menu"
        onRequestClose={() => setOpen(false)}
      >
        <div className="remote-desktop-menu-title">
          {view.deviceName} · {view.endpoint}
        </div>
        <ViewItems tab={tab} view={view} close={() => setOpen(false)} />
        <div className="remote-desktop-menu-sep" role="separator" />
        <button
          type="button"
          role="menuitem"
          title="重新连接"
          aria-label="重新连接"
          onClick={() => {
            setOpen(false)
            controller?.reconnect()
          }}
        >
          <span className="remote-desktop-menu-check" />
          <span>重新连接</span>
        </button>
        {live && (
          <DisconnectItem
            tabId={tab.id}
            connected={view.phase === 'connected'}
            close={() => setOpen(false)}
          />
        )}
      </FloatingSurface>
    </>
  )
}
