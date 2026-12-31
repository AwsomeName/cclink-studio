import { useState, useRef, useEffect } from 'react'
import type { ProjectAffairSnapshot } from '@shared/project-affair/project-affair'
export function ProjectDiff({
  task,
  disabled,
  refresh,
}: {
  task: ProjectAffairSnapshot
  disabled: boolean
  refresh: () => Promise<void>
}) {
  const run = task.execution
  const code = run?.code
  const pane = useRef<HTMLPreElement>(null)
  const [end, setEnd] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const measure = () => {
    const el = pane.current
    if (el && el.clientHeight > 0 && el.scrollHeight - el.scrollTop <= el.clientHeight + 2)
      setEnd(true)
  }
  useEffect(() => {
    const el = pane.current
    if (!el) return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [code?.diff])
  if (!code?.diff || !run) return <small>还没有可审阅的差异。</small>
  const mark = async () => {
    setBusy(true)
    try {
      const result = await window.cclinkStudio.projectAffair.advanceProjectAffair({
        id: task.id,
        path: task.path,
        revision: run.revision,
        action: 'reviewed',
      })
      if (!result.success) setError(result.error)
      await refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div>
        Git 基线　<code>{code.base}</code>
      </div>
      {code.sensitive && (
        <strong role="alert">本版涉及测试或配置，请核对是否降低了验收要求。</strong>
      )}
      {code.gates?.map((g) => (
        <div key={g.name}>
          {g.name}　exit {g.exitCode}{' '}
          {g.detail && (
            <details>
              <summary>失败摘要</summary>
              <pre>{g.detail}</pre>
            </details>
          )}
        </div>
      ))}
      <pre className="affair-patch" ref={pane} onScroll={measure}>
        {code.diff.split('\n').map((line, i) => (
          <span
            key={i}
            className={
              line.startsWith('+')
                ? 'add'
                : line.startsWith('-')
                  ? 'del'
                  : line.startsWith('@@')
                    ? 'hunk'
                    : ''
            }
          >
            {line + '\n'}
          </span>
        ))}
      </pre>
      {run.status === 'approval' && (
        <div className="project-affair-tools">
          <button
            className="primary"
            disabled={busy || disabled || code.reviewed || !end}
            onClick={() => void mark()}
          >
            {code.reviewed ? '已审阅差异 ✓' : '我已审阅全部差异'}
          </button>
          <small>
            {code.reviewed
              ? '请在右栏确认合入或退回。'
              : end
                ? '请核对变更与两项退出码。'
                : '请滚动至差异末尾。'}
          </small>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}
