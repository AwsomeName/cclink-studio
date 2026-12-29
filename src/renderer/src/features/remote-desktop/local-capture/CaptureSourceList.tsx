import type { CaptureSource } from '@shared/ipc/local-capture'
import type { Tab } from '../../../types'
import { useToastStore } from '../../../components/common/Toast'
import { useCaptureSources } from './use-capture-sources'
import { previousSource } from './last-source'

export function CaptureSourceList({
  tab,
  modeSwitch,
  onSelect,
  toVnc,
  compact = false,
  current,
}: {
  tab: Tab
  modeSwitch?: React.ReactNode
  onSelect: (source: CaptureSource, canFocus: boolean) => void
  toVnc: () => void
  compact?: boolean
  current?: string
}) {
  const { status, sources, filtered, query, setQuery, refresh, rechecked, canFocus } =
    useCaptureSources()
  const last = previousSource(tab, sources)
  if (status === 'permission')
    return (
      <>
        {modeSwitch}
        <div className="capture-state">
          <h2>需要「屏幕录制」权限</h2>
          <p>本机预览仅查看画面，无需辅助功能权限。</p>
          <ol>
            <li>打开「系统设置 → 隐私与安全性 → 录屏与系统录音」。</li>
            <li>开启 CCLink Studio 的开关。</li>
            <li>回到这里重新检测。</li>
          </ol>
          {rechecked && <p>若已打开开关，请退出并重新打开 Studio</p>}
          <button
            className="desktop-primary"
            type="button"
            onClick={async () => {
              if (!(await window.cclinkStudio.localCapture.openSettings().catch(() => false)))
                useToastStore.getState().show('请手动打开系统设置', 'error')
            }}
          >
            打开系统设置
          </button>
          <button type="button" onClick={() => void refresh(true)}>
            重新检测
          </button>
          <button type="button" onClick={toVnc}>
            改连远程 VNC
          </button>
        </div>
      </>
    )
  return (
    <div className={'capture-picker' + (compact ? ' compact' : '')}>
      <div className="capture-tools">
        {modeSwitch}
        <input
          type="search"
          aria-label="搜索窗口名或应用"
          placeholder="搜索窗口名或应用…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" disabled={status === 'loading'} onClick={() => void refresh()}>
          刷新列表
        </button>
      </div>
      {status === 'failed' ? (
        <p role="alert">无法获取屏幕或窗口，请刷新重试。</p>
      ) : status === 'loading' ? (
        <p>正在查找屏幕和窗口…</p>
      ) : (
        <>
          {!compact && tab.desktopCapture && (
            <div className="capture-last">
              {last ? (
                <>
                  <span>上次查看：{last.title} · 不会自动录屏</span>
                  <button className="desktop-primary" onClick={() => onSelect(last, canFocus)}>
                    继续预览
                  </button>
                </>
              ) : (
                <span>上次：{tab.desktopCapture.title}（当前未找到）</span>
              )}
            </div>
          )}
          {(['display', 'window'] as const).map((kind) => {
            const rows = filtered.filter((s) => s.kind === kind)
            return (
              <section key={kind}>
                <h3>
                  {kind === 'display' ? '显示器' : '应用窗口'}（{rows.length}）
                </h3>
                {rows.length === 0 && <p>未找到匹配的来源，请尝试刷新列表。</p>}
                <div className="capture-grid">
                  {rows.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="capture-source"
                      aria-pressed={s.id === current}
                      title={s.title}
                      onClick={() => onSelect(s, canFocus)}
                    >
                      <div className="capture-thumb">
                        {s.thumbnail ? <img src={s.thumbnail} alt="" /> : '暂无预览'}
                        {s.primary && <small>主屏幕</small>}
                      </div>
                      <div className="capture-info">
                        {s.icon && <img src={s.icon} alt="" />}
                        <div>
                          <strong>{s.title}</strong>
                          <small>
                            {[s.appName, s.width && s.height ? s.width + '×' + s.height : '']
                              .filter(Boolean)
                              .join(' · ')}
                          </small>
                        </div>
                        {s.id === current && <span>✓</span>}
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )
          })}
        </>
      )}
    </div>
  )
}
