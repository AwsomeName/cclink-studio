import { FileBarContext } from './FilePreviewBar'
import { useContext, useCallback, useEffect, useRef, useState } from 'react'
import { copyTextToClipboard } from '../../utils/clipboard'
import { FloatingSurface } from '../common/FloatingSurface'
import { useToastStore } from '../common/Toast'
import { ZOOM_SENSITIVITY_DEFAULT, ZOOM_SENSITIVITY_MAX, ZOOM_SENSITIVITY_MIN } from './altium-zoom'

const NARROW_TOOLBAR_MAX_WIDTH = 560

export interface DrawingContextSelect {
  /** Short prefix label shown on wide screens (e.g. "层" or "图页"). */
  prefixLabel: string
  /** Accessible name for the <select> (e.g. "PCB 层", "原理图图页"). */
  ariaLabel: string
  value: string
  disabled?: boolean
  options: Array<{ value: string; label: string }>
  onChange: (value: string) => void
}

export interface DrawingPrimaryAction {
  label: string
  title?: string
  variant: 'accent' | 'teal'
  icon: 'sparkle' | 'export'
  disabled?: boolean
  onClick: () => void
}

export interface DrawingZoomControls {
  scale: number
  onZoomIn: () => void
  onZoomOut: () => void
  onFit: () => void
}

export interface DrawingHiddenTextOption {
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}

export interface DrawingOverlapTextOption {
  count: number
  checked: boolean
  onChange: (checked: boolean) => void
}

export interface DrawingSensitivityOption {
  value: number
  hint: string
  onChange: (value: number) => void
}

export interface DrawingToolbarProps {
  docKind: 'pcb' | 'schematic' | 'project'
  fileName: string
  filePath: string
  /** Type prefix before " · 只读" on wide screens (e.g. "原理图", "PCB", "KiCad 原理图"). */
  badgeTypeLabel: string
  contextSelect?: DrawingContextSelect
  zoom?: DrawingZoomControls
  primaryAction?: DrawingPrimaryAction
  onReload?: () => void
  reloadDisabled?: boolean
  /** Omitted for KiCad files: they never leave Studio (ADR 0054). */
  onOpenExternal?: () => void
  openExternalLabel?: string
  hiddenTextOption?: DrawingHiddenTextOption
  overlapTextOption?: DrawingOverlapTextOption
  sensitivityOption?: DrawingSensitivityOption
  /** Shown inside the ⋯ popover when narrow width hides the bottom 24px status bar. */
  metaSummary?: string
}

export interface DrawingStatusBarProps {
  leftText: string
  statusPill?: string
  rightText: string
}

export interface DrawingViewOptionsBodyProps {
  filePath: string
  isNarrow: boolean
  primaryAction?: DrawingPrimaryAction
  onReload?: () => void
  reloadDisabled?: boolean
  onOpenExternal?: () => void
  openExternalLabel?: string
  hiddenTextOption?: DrawingHiddenTextOption
  overlapTextOption?: DrawingOverlapTextOption
  sensitivityOption?: DrawingSensitivityOption
  metaSummary?: string
  onCopyPath: () => void
  onClosePopover: () => void
}

export function DrawingViewOptionsBody({
  filePath,
  isNarrow,
  primaryAction,
  onReload,
  reloadDisabled,
  onOpenExternal,
  openExternalLabel,
  hiddenTextOption,
  overlapTextOption,
  sensitivityOption,
  metaSummary,
  onCopyPath,
  onClosePopover,
}: DrawingViewOptionsBodyProps): React.ReactElement {
  return (
    <>
      {isNarrow && (
        <div className="cv-pop-section cv-pop-actions-section">
          {primaryAction && (
            <button
              type="button"
              className="cv-pop-menu-item cv-pop-menu-primary"
              disabled={primaryAction.disabled}
              title={primaryAction.title ?? primaryAction.label}
              onClick={() => {
                onClosePopover()
                primaryAction.onClick()
              }}
            >
              <span className="cv-pop-menu-item-left">
                {primaryAction.icon === 'sparkle' ? <SparkleIcon /> : <ExportIcon />}
                <span>{primaryAction.label}</span>
              </span>
            </button>
          )}
          {onReload && (
            <button
              type="button"
              className="cv-pop-menu-item"
              disabled={reloadDisabled}
              onClick={() => {
                onClosePopover()
                onReload()
              }}
            >
              <span className="cv-pop-menu-item-left">
                <ReloadIcon />
                <span>重新加载</span>
              </span>
            </button>
          )}
          {onOpenExternal && (
            <button
              type="button"
              className="cv-pop-menu-item"
              onClick={() => {
                onClosePopover()
                onOpenExternal()
              }}
            >
              <span className="cv-pop-menu-item-left">
                <ExternalOpenIcon />
                <span>{openExternalLabel}</span>
              </span>
            </button>
          )}
        </div>
      )}

      {(hiddenTextOption || (overlapTextOption && overlapTextOption.count > 0)) && (
        <div className="cv-pop-section">
          <div className="cv-pop-heading">显示选项</div>
          {hiddenTextOption && (
            <label className="cv-pop-check">
              <span>显示隐藏文字</span>
              <input
                type="checkbox"
                aria-label="显示隐藏文字"
                checked={hiddenTextOption.checked}
                disabled={hiddenTextOption.disabled}
                onChange={(event) => hiddenTextOption.onChange(event.target.checked)}
              />
            </label>
          )}
          {overlapTextOption && overlapTextOption.count > 0 && (
            <label className="cv-pop-check" title="只标出原图里互相压住的文字，不移动任何文字">
              <span>标出重叠文字（{overlapTextOption.count} 处）</span>
              <input
                type="checkbox"
                aria-label={`标出重叠文字（${overlapTextOption.count} 处）`}
                checked={overlapTextOption.checked}
                onChange={(event) => overlapTextOption.onChange(event.target.checked)}
              />
            </label>
          )}
        </div>
      )}

      {sensitivityOption && (
        <div className="cv-pop-section">
          <div className="cv-pop-slider-head">
            <span>滚轮缩放灵敏度</span>
            <span className="cv-pop-slider-val">
              <output>{Math.round(sensitivityOption.value * 100)}%</output>
              <button
                type="button"
                className="cv-pop-reset"
                disabled={Math.round(sensitivityOption.value * 100) === 100}
                onClick={() => sensitivityOption.onChange(ZOOM_SENSITIVITY_DEFAULT)}
              >
                恢复 100%
              </button>
            </span>
          </div>
          <input
            type="range"
            className="cv-pop-range"
            aria-label="缩放灵敏度"
            min={ZOOM_SENSITIVITY_MIN}
            max={ZOOM_SENSITIVITY_MAX}
            step={0.05}
            value={sensitivityOption.value}
            onChange={(event) => sensitivityOption.onChange(Number(event.target.value))}
          />
          <div className="cv-pop-hint">{sensitivityOption.hint}</div>
        </div>
      )}

      <div className="cv-pop-section">
        <div className="cv-pop-heading">文件路径</div>
        <div className="cv-pop-path-box">{filePath}</div>
        <button type="button" className="cv-btn cv-pop-copy-btn" onClick={onCopyPath}>
          复制路径
        </button>
      </div>

      {isNarrow && metaSummary && (
        <div className="cv-pop-section">
          <div className="cv-pop-meta">
            <span>{metaSummary}</span>
            <span>只读预览，不执行电气规则或制造检查</span>
          </div>
        </div>
      )}
    </>
  )
}

export function DrawingToolbar({
  docKind,
  fileName,
  filePath,
  badgeTypeLabel,
  contextSelect,
  zoom,
  primaryAction,
  onReload,
  reloadDisabled,
  onOpenExternal,
  openExternalLabel,
  hiddenTextOption,
  overlapTextOption,
  sensitivityOption,
  metaSummary,
}: DrawingToolbarProps): React.ReactElement {
  const file = useContext(FileBarContext)
  const fileActions = file && (
    <div className="cv-file-actions">
      {!onReload && file.reload}
      {file.actions}
    </div>
  )
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [isNarrow, setIsNarrow] = useState(false)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const toggleBtnRef = useRef<HTMLButtonElement>(null)
  const popoverBodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = toolbarRef.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const syncWidth = (): void => {
      const width = element.getBoundingClientRect().width
      if (width > 0) setIsNarrow(width < NARROW_TOOLBAR_MAX_WIDTH)
    }
    syncWidth()
    const observer = new ResizeObserver(syncWidth)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!popoverOpen) return
    const frame = window.requestAnimationFrame(() => {
      const firstControl = popoverBodyRef.current?.querySelector<HTMLElement>(
        'input:not(:disabled), button:not(:disabled), select:not(:disabled)',
      )
      firstControl?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [popoverOpen])

  const handleRequestClose = useCallback((): void => {
    setPopoverOpen(false)
    toggleBtnRef.current?.focus({ preventScroll: true })
    // FloatingSurface dismisses on capture-phase pointerdown; the subsequent mousedown in the
    // same press would otherwise blur focus to body or stage unless another control was clicked.
    const restoreAfterMouseDown = (event: MouseEvent): void => {
      const target = event.target instanceof Element ? event.target : null
      if (
        target?.closest(
          'button, input, select, textarea, a, summary, [role="button"], [role="tab"], [role="treeitem"], [role="menuitem"], [role="option"], [contenteditable="true"]',
        )
      ) {
        return
      }
      event.preventDefault()
      toggleBtnRef.current?.focus({ preventScroll: true })
    }
    window.addEventListener('mousedown', restoreAfterMouseDown, { capture: false, once: true })
    window.setTimeout(() => {
      window.removeEventListener('mousedown', restoreAfterMouseDown, false)
    }, 0)
  }, [])

  const handleCopyPath = useCallback(async (): Promise<void> => {
    try {
      await copyTextToClipboard(filePath)
      useToastStore.getState().show('已复制路径', 'success')
    } catch {
      useToastStore.getState().show('复制路径失败', 'error')
    }
  }, [filePath])

  const hasActiveOption = Boolean(hiddenTextOption?.checked || overlapTextOption?.checked)
  const activeOptionLabels = [
    hiddenTextOption?.checked ? '显示隐藏文字' : null,
    overlapTextOption?.checked ? '标出重叠文字' : null,
  ].filter(Boolean)
  const viewOptionsTitle =
    activeOptionLabels.length > 0
      ? `视图选项（已开启：${activeOptionLabels.join('、')}）`
      : '视图选项'

  return (
    <div className="cv-toolbar" ref={toolbarRef} role="toolbar" aria-label="图纸工具栏">
      <div className="cv-left">
        <span className="cv-doc-icon" aria-hidden="true">
          {docKind === 'pcb' ? <PcbDocIcon /> : <SchematicDocIcon />}
        </span>
        <span className="cv-filename" title={file?.title ?? filePath}>
          {fileName}
        </span>
        <span
          className="cv-readonly-badge"
          title="只读预览，不会修改原工程，不执行电气规则或制造检查"
        >
          <LockIcon />
          <span className="cv-readonly-text-full">{badgeTypeLabel} · </span>只读
        </span>
        {contextSelect && (
          <>
            <span className="cv-divider cv-context-divider" aria-hidden="true" />
            <label className="cv-context-select-wrap">
              <span className="cv-context-label">{contextSelect.prefixLabel}</span>
              <select
                className="cv-select"
                aria-label={contextSelect.ariaLabel}
                title={contextSelect.ariaLabel}
                value={contextSelect.value}
                disabled={contextSelect.disabled}
                onChange={(event) => contextSelect.onChange(event.target.value)}
              >
                {contextSelect.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>

      {(zoom || primaryAction) && (
        <div className="cv-center">
          {zoom && (
            <>
              <div className="cv-zoom-group" role="group">
                <button
                  type="button"
                  className="cv-zoom-btn"
                  aria-label="缩小图纸"
                  title="缩小图纸 (-)"
                  onClick={zoom.onZoomOut}
                >
                  <MinusIcon />
                </button>
                <output
                  className="cv-zoom-val"
                  aria-label="图纸缩放"
                  title="点击复位适合窗口 (0)"
                  onClick={zoom.onFit}
                >
                  {Math.round(zoom.scale * 100)}%
                </output>
                <button
                  type="button"
                  className="cv-zoom-btn"
                  aria-label="放大图纸"
                  title="放大图纸 (+)"
                  onClick={zoom.onZoomIn}
                >
                  <PlusIcon />
                </button>
              </div>
              <button
                type="button"
                className="cv-btn cv-btn-fit"
                aria-label="适合窗口"
                title="适合窗口 (0)"
                onClick={zoom.onFit}
              >
                <FitWindowIcon />
                <span className="cv-fit-label">适合窗口</span>
              </button>
            </>
          )}
          {primaryAction && (
            <button
              type="button"
              className={`cv-btn ${primaryAction.variant === 'teal' ? 'cv-btn-teal' : 'cv-btn-accent'} cv-primary-inline`}
              title={primaryAction.title ?? primaryAction.label}
              disabled={primaryAction.disabled}
              onClick={primaryAction.onClick}
            >
              {primaryAction.icon === 'sparkle' ? <SparkleIcon /> : <ExportIcon />}
              {primaryAction.label}
            </button>
          )}
        </div>
      )}

      {(zoom || primaryAction) && (
        <span className="cv-divider cv-right-divider" aria-hidden="true" />
      )}

      <div className="cv-right">
        {!isNarrow && fileActions}
        {onReload && (
          <button
            type="button"
            className="cv-icon-btn cv-secondary-inline"
            aria-label="重新加载"
            title="重新加载"
            disabled={reloadDisabled}
            onClick={onReload}
          >
            <ReloadIcon />
          </button>
        )}
        {!file && onOpenExternal && (
          <button
            type="button"
            className="cv-icon-btn cv-secondary-inline"
            aria-label={openExternalLabel}
            title={openExternalLabel}
            onClick={onOpenExternal}
          >
            <ExternalOpenIcon />
          </button>
        )}
        <button
          ref={toggleBtnRef}
          type="button"
          className={`cv-icon-btn${hasActiveOption ? ' has-active-option' : ''}`}
          aria-label="视图选项"
          title={viewOptionsTitle}
          aria-haspopup="dialog"
          aria-expanded={popoverOpen}
          onClick={() => {
            if (!popoverOpen && toolbarRef.current) {
              const width = toolbarRef.current.getBoundingClientRect().width
              if (width > 0) setIsNarrow(width < NARROW_TOOLBAR_MAX_WIDTH)
            }
            setPopoverOpen((current) => !current)
          }}
        >
          <ViewOptionsIcon />
          <MoreDotsIcon />
          <span className="cv-active-dot" aria-hidden="true" />
        </button>

        <FloatingSurface
          anchorRef={toggleBtnRef}
          open={popoverOpen}
          placement="bottom-end"
          gap={6}
          className="cv-popover"
          onRequestClose={handleRequestClose}
        >
          <div ref={popoverBodyRef} className="cv-popover-body" role="dialog" aria-label="视图选项">
            {isNarrow && fileActions}
            <DrawingViewOptionsBody
              filePath={filePath}
              isNarrow={isNarrow}
              primaryAction={primaryAction}
              onReload={onReload}
              reloadDisabled={reloadDisabled}
              onOpenExternal={file ? undefined : onOpenExternal}
              openExternalLabel={openExternalLabel}
              hiddenTextOption={hiddenTextOption}
              overlapTextOption={overlapTextOption}
              sensitivityOption={sensitivityOption}
              metaSummary={metaSummary}
              onCopyPath={() => void handleCopyPath()}
              onClosePopover={() => {
                setPopoverOpen(false)
                toggleBtnRef.current?.focus({ preventScroll: true })
              }}
            />
          </div>
        </FloatingSurface>
      </div>
    </div>
  )
}

export function DrawingStatusBar({
  leftText,
  statusPill,
  rightText,
}: DrawingStatusBarProps): React.ReactElement {
  return (
    <div className="cv-statusbar" role="status">
      <div className="cv-status-left">
        <span>{leftText}</span>
        {statusPill && <span className="cv-status-pill">{statusPill}</span>}
      </div>
      <div className="cv-status-right">
        <span>{rightText}</span>
      </div>
    </div>
  )
}

function SchematicDocIcon(): React.ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <path d="M5 6h6M5 9.5h4" />
    </svg>
  )
}

function PcbDocIcon(): React.ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      aria-hidden="true"
    >
      <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
      <circle cx="5.5" cy="6.5" r="1.2" />
      <circle cx="10.5" cy="9.5" r="1.2" />
      <path d="M6.7 6.5h2l1 1.8" />
    </svg>
  )
}

function LockIcon(): React.ReactElement {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
    >
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  )
}

function MinusIcon(): React.ReactElement {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      <path d="M3.5 8h9" />
    </svg>
  )
}

function PlusIcon(): React.ReactElement {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  )
}

function FitWindowIcon(): React.ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <path d="M2.5 5.5V3a.5.5 0 0 1 .5-.5h2.5M10.5 2.5H13a.5.5 0 0 1 .5.5v2.5M13.5 10.5V13a.5.5 0 0 1-.5.5h-2.5M5.5 13.5H3a.5.5 0 0 1-.5-.5v-2.5" />
    </svg>
  )
}

function SparkleIcon(): React.ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      aria-hidden="true"
    >
      <path d="M8 1.8l1.6 3.9 4 .4-3 2.7.9 3.9L8 10.7 4.5 12.7l.9-3.9-3-2.7 4-.4z" />
    </svg>
  )
}

function ExportIcon(): React.ReactElement {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      aria-hidden="true"
    >
      <path d="M8 2.5v7.5M5.2 7.2 8 10l2.8-2.8" />
      <path d="M2.5 11.5v1.5a.8.8 0 0 0 .8.8h9.4a.8.8 0 0 0 .8-.8v-1.5" />
    </svg>
  )
}

function ReloadIcon(): React.ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      aria-hidden="true"
    >
      <path d="M13 8a5 5 0 1 1-1.35-3.42" />
      <path d="M13 2.8v2.6h-2.6" />
    </svg>
  )
}

function ExternalOpenIcon(): React.ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      aria-hidden="true"
    >
      <path d="M9.5 2.5h4v4M13.3 2.7 7.5 8.5" />
      <path d="M12.5 9.5v3a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3" />
    </svg>
  )
}

function ViewOptionsIcon(): React.ReactElement {
  return (
    <svg
      className="cv-icon-gear"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.45"
      aria-hidden="true"
    >
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
      <circle cx="6" cy="4.5" r="1.4" fill="var(--bg-toolbar, #252526)" />
      <circle cx="10.5" cy="8" r="1.4" fill="var(--bg-toolbar, #252526)" />
      <circle cx="5" cy="11.5" r="1.4" fill="var(--bg-toolbar, #252526)" />
    </svg>
  )
}

function MoreDotsIcon(): React.ReactElement {
  return (
    <svg
      className="cv-icon-more"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      <circle cx="3.5" cy="8" r="1.25" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="12.5" cy="8" r="1.25" />
    </svg>
  )
}
