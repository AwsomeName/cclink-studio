import { useRef, useState } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { IconCheck, IconChevronDown, IconFitWidth, IconZoomIn } from '../../components/common/Icons'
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

function dotState(view: DesktopSessionView): string {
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
  return (
    <button
      type="button"
      role="menuitem"
      className="danger"
      onClick={() => {
        close()
        getDesktopController(tabId)?.disconnect()
      }}
    >
      <span className="remote-desktop-menu-check" />
      {connected ? '断开远程桌面' : '取消连接'}
    </button>
  )
}

/** Status dot and view-mode button rendered inside a remote desktop workbench tab. */
export function RemoteDesktopTabControls({ tab }: { tab: Tab }): React.ReactElement | null {
  const view = useDesktopSessionStore((state) => state.sessions[tab.id])
  const anchorRef = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  if (!view || view.phase === 'idle') return null
  const state = dotState(view)
  const mode = tab.desktopView ?? 'fit'
  const display = shownDisplayLabel(view)
  return (
    <>
      <span
        className={`remote-desktop-dot ${state}`}
        aria-label={desktopStatusLabel(view)}
        title={desktopStatusLabel(view)}
      />
      {view.phase === 'connected' && (
        <span ref={anchorRef} className="remote-desktop-tab-mode-wrap">
          <button
            type="button"
            className="remote-desktop-tab-mode"
            aria-haspopup="menu"
            aria-expanded={open}
            title={`显示方式：${mode === 'fit' ? '适应窗口' : '原始大小'}${display ? ` · ${display}` : ''}`}
            onPointerDown={(event) => event.stopPropagation()}
            // The tab handles Enter/Space/arrows itself and would swallow the button's activation.
            onKeyDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation()
              setOpen(!open)
            }}
          >
            {mode === 'fit' ? <IconFitWidth size={12} /> : <IconZoomIn size={12} />}
            <IconChevronDown size={10} />
          </button>
          <FloatingSurface
            anchorRef={anchorRef}
            open={open}
            placement="bottom-start"
            role="menu"
            className="remote-desktop-menu"
            onRequestClose={() => setOpen(false)}
          >
            {/* Portaled, but React still bubbles to the tab's drag, click and arrow-key handlers. */}
            <div
              className="remote-desktop-menu-body"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
              onContextMenu={(event) => event.stopPropagation()}
            >
              <ViewItems tab={tab} view={view} close={() => setOpen(false)} />
              <div className="remote-desktop-menu-sep" role="separator" />
              <DisconnectItem tabId={tab.id} connected close={() => setOpen(false)} />
            </div>
          </FloatingSurface>
        </span>
      )}
    </>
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
