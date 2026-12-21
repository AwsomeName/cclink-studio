import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ToolbarMore } from '../../components/workbench/ToolbarMore'
import { IconChevronDown } from '../../components/common/Icons'

interface Props {
  fileName: string
  path: string
  dirty: boolean
  saving: boolean
  onSave: () => void
  scale?: number
  extra?: ReactNode
  search: ReactNode
  children: ReactNode
}

/** The same controls live either in the one-row strip or in the expanded tool palette.
 * Keep search and save mounted so opening a tool never resets a search or a pending save. */
export function KicadToolbar({
  fileName,
  path,
  dirty,
  saving,
  onSave,
  scale,
  extra,
  search,
  children,
}: Props) {
  const strip = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [open, setOpen] = useState(false)

  useLayoutEffect(() => {
    if (open) return
    const viewport = strip.current
    const list = viewport?.firstElementChild
    if (!viewport || !list || typeof ResizeObserver === 'undefined') return
    const measure = () => setOverflow(list.clientHeight > viewport.clientHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    observer.observe(list)
    return () => observer.disconnect()
  }, [open])

  return (
    <div className="sch-toolbar" role="toolbar" aria-label="KiCad 编辑工具" title={path}>
      <span className="sch-title">{fileName}</span>
      {dirty && (
        <span className="sch-dirty" title="有未保存的修改">
          ●
        </span>
      )}
      <div className="sch-tool-strip" ref={strip}>
        {open ? (
          <span className="sch-open-label">{fileName}</span>
        ) : (
          <div className="sch-tool-list">{children}</div>
        )}
      </div>
      {(overflow || open) && (
        <ToolbarMore
          label="更多工具"
          open={open}
          onOpenChange={setOpen}
          buttonClass="sch-more"
          surfaceClass="sch-tool-palette"
          trigger={
            <>
              <span>更多</span>
              <IconChevronDown size={14} />
            </>
          }
        >
          <div className="sch-tool-list">{children}</div>
        </ToolbarMore>
      )}
      {extra}
      {search}
      <button
        type="button"
        className="primary"
        onClick={onSave}
        disabled={saving || !dirty}
        title="保存（⌘S），保存前 KiCad 会校验文件"
      >
        {saving ? '保存中…' : '保存'}
      </button>
      <span className="sch-zoom">{scale ? Math.round((scale / 3.78) * 100) + '%' : ''}</span>
    </div>
  )
}
