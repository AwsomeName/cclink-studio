import { useRef, useState } from 'react'
import { IconGlobe, IconHistory } from '../common/Icons'
import { FloatingSurface } from '../common/FloatingSurface'
import { useBrowserHistory } from '../../features/browser/use-browser-history'

interface BrowserHistoryMenuProps {
  showLabel?: boolean
  onOpenUrl: (url: string) => void
}

export function BrowserHistoryMenu({
  onOpenUrl,
  showLabel = false,
}: BrowserHistoryMenuProps): React.ReactElement {
  const [open, setOpen] = useState(false)
  const { history, loading, error, clear, clearState } = useBrowserHistory(20, open)
  const wrapRef = useRef<HTMLDivElement>(null)

  return (
    <div className="browser-history-menu" ref={wrapRef}>
      <button onClick={() => setOpen(!open)} title="浏览历史" aria-label="浏览历史">
        <IconHistory size={showLabel ? 15 : 16} />
        {showLabel && <span>历史</span>}
      </button>
      <FloatingSurface
        anchorRef={wrapRef}
        open={open}
        placement="bottom-start"
        gap={6}
        className="browser-history-popover"
        style={{ maxHeight: 'min(420px, calc(100vh - 16px))' }}
        onRequestClose={() => setOpen(false)}
      >
        <div className="browser-history-section">
          <div className="browser-history-header">
            <span>浏览历史</span>
            {history.length > 0 && (
              <button disabled={loading || clearState === 'clearing'} onClick={() => void clear()}>
                清空
              </button>
            )}
          </div>
          {clearState === 'failed' && (
            <div className="browser-history-empty" role="alert">
              清空失败，请重试。
            </div>
          )}
          {history.length === 0 ? (
            <div className="browser-history-empty">
              {loading ? '正在加载…' : (error ?? '暂无记录')}
            </div>
          ) : (
            history.map((item) => (
              <button
                key={item.id}
                className="browser-history-item"
                onClick={() => {
                  onOpenUrl(item.url)
                  setOpen(false)
                }}
                title={item.url}
              >
                <IconGlobe size={12} />
                <span>{item.title || formatHistoryUrl(item.url)}</span>
              </button>
            ))
          )}
        </div>
      </FloatingSurface>
    </div>
  )
}

function formatHistoryUrl(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname)
  } catch {
    return url
  }
}
