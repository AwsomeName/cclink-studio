import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import {
  resolveFloatingSurfacePosition,
  type FloatingSurfacePlacement,
  type FloatingSurfacePosition,
} from './floating-surface-position'
import { useFloatingSurfaceRegistration } from './floating-surface-registry'
import { useEscapeDismiss } from './dismissable-layer'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'

interface FloatingSurfaceProps {
  anchorRef: RefObject<HTMLElement | null>
  /** Position against a wrapping group while only its trigger owns outside clicks. */
  alignToParent?: boolean
  open: boolean
  children: ReactNode
  className?: string
  placement?: FloatingSurfacePlacement
  gap?: number
  viewportPadding?: number
  role?: string
  style?: CSSProperties
  initialFocusRef?: RefObject<HTMLElement | null>
  matchAnchorWidth?: boolean
  onEscape?: () => void
  onRequestClose: () => void
}

export function FloatingSurface({
  anchorRef,
  alignToParent = false,
  open,
  children,
  className,
  placement = 'bottom-start',
  gap = 8,
  viewportPadding = 8,
  role,
  style,
  initialFocusRef,
  matchAnchorWidth = false,
  onEscape,
  onRequestClose,
}: FloatingSurfaceProps): ReactElement | null {
  const surfaceRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<FloatingSurfacePosition | null>(null)
  const [anchorWidth, setAnchorWidth] = useState<number | null>(null)

  const updatePosition = useCallback((): void => {
    const anchor = anchorRef.current
    const surface = surfaceRef.current
    if (!anchor || !surface || !anchor.isConnected) return

    const bounds = alignToParent ? (anchor.parentElement ?? anchor) : anchor
    const anchorRect = bounds.getBoundingClientRect()
    const surfaceRect = surface.getBoundingClientRect()
    if (matchAnchorWidth) {
      setAnchorWidth((current) => (current === anchorRect.width ? current : anchorRect.width))
    }
    const next = resolveFloatingSurfacePosition({
      anchor: anchorRect,
      surface: surfaceRect,
      viewport: {
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
      },
      placement,
      gap,
      viewportPadding,
    })

    setPosition((current) =>
      current &&
      current.left === next.left &&
      current.placement === next.placement &&
      (next.bottom !== null ? current.bottom === next.bottom : current.top === next.top)
        ? current
        : next,
    )
  }, [anchorRef, alignToParent, gap, matchAnchorWidth, placement, viewportPadding])

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }

    const animationFrame = window.requestAnimationFrame(updatePosition)
    const resizeObserver = new ResizeObserver(updatePosition)
    if (anchorRef.current) resizeObserver.observe(anchorRef.current)
    if (alignToParent && anchorRef.current?.parentElement)
      resizeObserver.observe(anchorRef.current.parentElement)
    if (surfaceRef.current) resizeObserver.observe(surfaceRef.current)
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)

    return () => {
      window.cancelAnimationFrame(animationFrame)
      resizeObserver.disconnect()
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [anchorRef, alignToParent, open, updatePosition])

  const visible = open && position !== null
  useLayoutEffect(() => {
    if (visible) initialFocusRef?.current?.focus()
  }, [visible, initialFocusRef])

  useFloatingSurfaceRegistration(open)
  useEscapeDismiss(open, onEscape ?? onRequestClose)

  useEffect(() => {
    if (!open) return

    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node
      if (anchorRef.current?.contains(target) || surfaceRef.current?.contains(target)) return
      if (
        target instanceof Element &&
        target.closest('.unified-context-menu') &&
        surfaceRef.current?.contains(useContextMenuStore.getState().focusReturn)
      )
        return
      onRequestClose()
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
    }
  }, [anchorRef, onRequestClose, open])

  if (!open) return null

  return createPortal(
    <div
      ref={surfaceRef}
      className={['floating-surface', className].filter(Boolean).join(' ')}
      data-placement={position?.placement ?? placement}
      role={role}
      style={{
        ...style,
        position: 'fixed',
        top: position?.bottom != null ? 'auto' : (position?.top ?? 0),
        right: 'auto',
        bottom: position?.bottom != null ? position.bottom : 'auto',
        left: position?.left ?? 0,
        width: matchAnchorWidth && anchorWidth !== null ? anchorWidth : style?.width,
        maxWidth: style?.maxWidth ?? `calc(100vw - ${viewportPadding * 2}px)`,
        maxHeight: style?.maxHeight ?? `calc(100vh - ${viewportPadding * 2}px)`,
        zIndex: style?.zIndex ?? 10060,
        visibility: position ? 'visible' : 'hidden',
      }}
    >
      {children}
    </div>,
    document.body,
  )
}
