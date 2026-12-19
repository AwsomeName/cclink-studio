import { ToolbarMore } from './ToolbarMore'
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { PageBar } from './PageBar'

// The active document supplies file operations. Each viewer owns its only toolbar,
// including during loading and error states, and keeps its own navigation controls.
export const FileBarContext = createContext<{
  title: string
  heading: ReactNode
  left: ReactNode
  reload: ReactNode
  actions: ReactNode
  writable?: boolean
} | null>(null)

function FileActions({ children, writable }: { children: ReactNode; writable?: boolean }) {
  const slot = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const bar = slot.current?.closest('.page-bar')
    if (!bar || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const width = bar.clientWidth
      const narrow = width > 0 && width < (writable ? 520 : 400)
      setCompact(narrow)
      if (!narrow) setOpen(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [writable])
  return (
    <div ref={slot} className="file-bar-actions">
      {compact ? (
        <ToolbarMore label="更多文件操作" open={open} onOpenChange={setOpen}>
          <div className="file-bar-menu">{children}</div>
        </ToolbarMore>
      ) : (
        children
      )}
    </div>
  )
}

export function FilePreviewBar({
  fileName,
  details,
  title,
  left,
  right,
  className = '',
  children,
}: Partial<ComponentProps<typeof PageBar>> & { fileName?: ReactNode; details?: ReactNode }) {
  const file = useContext(FileBarContext)
  const heading = file?.heading ?? (fileName && <span className="page-bar-text">{fileName}</span>)
  return (
    <PageBar
      className={file ? 'remote-file-header ' + className : className}
      title={file?.title ?? title}
      left={
        file ? (
          <>
            {file.left}
            {left}
          </>
        ) : (
          left
        )
      }
      right={
        file ? (
          <>
            {right}
            <FileActions writable={file.writable}>
              {file.reload}
              {file.actions}
            </FileActions>
          </>
        ) : (
          right
        )
      }
    >
      {children}
      {heading}
      {details}
    </PageBar>
  )
}
