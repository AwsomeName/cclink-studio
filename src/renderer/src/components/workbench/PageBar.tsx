import type { ReactNode } from 'react'
import './page-bar.css'

/** 本页栏：切页栏下方固定 36px 的一行，只操作当前这一页。左 = 导航，中 = 主体，右 = 操作。 */
export function PageBar({
  left,
  children,
  right,
  title,
  className = '',
}: {
  left?: ReactNode
  /** 主体：网址、路径、页码或查找条，占满剩余宽度。 */
  children: ReactNode
  right?: ReactNode
  /** 主体的悬停提示，例如完整路径。 */
  title?: string
  className?: string
}): React.ReactElement {
  return (
    <div className="page-bar-shell">
      <div className={`page-bar ${className}`.trim()} role="toolbar" aria-label="本页栏">
        {left && <div className="page-bar-left">{left}</div>}
        <div className="page-bar-main" title={title}>
          {children}
        </div>
        {right && <div className="page-bar-right">{right}</div>}
      </div>
    </div>
  )
}
