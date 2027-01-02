import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AdoptedVersion } from '@shared/cad/product-design/design-data'
import type { BambuResult } from '@shared/cad/speaker-fit'

export function BambuOpen({
  root,
  path,
  title,
  file,
  version,
  saved,
  missing,
  invalidate,
}: {
  root: string
  path: string
  title: string
  file?: string
  version?: AdoptedVersion
  saved?: string
  missing: boolean
  invalidate: () => void
}) {
  const [reason, setReason] = useState('正在检测 Bambu Studio…')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<BambuResult>()
  const [finderError, setFinderError] = useState('')
  const live = useRef(false)
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (!file) return
    let stale = false
    void window.cclinkStudio.runtimeComponents
      .checkExternalTool('bambu-studio')
      .then((status) => {
        if (!stale)
          setReason(
            status.state === 'ready' ? '' : status.detail || '请检查 Bambu Studio 安装后重新选择。',
          )
      })
      .catch(() => {
        if (!stale) setReason('检测失败，请重新选中该版本重试。')
      })
    return () => {
      stale = true
    }
  }, [file])
  const dir = path.slice(0, -'design.json'.length)
  const label = dir.split('/').at(-2) + '/' + file
  const open = async () => {
    if (!version || busy || reason) return
    setBusy(true)
    setFeedback(undefined)
    setFinderError('')
    try {
      const { file, hash, revision } = version
      const res = await window.cclinkStudio.cad.designStep({
        kind: 'openBambu',
        path,
        version: { file, hash, revision },
      })
      if (!live.current) return
      if (!res.success) throw Error(res.error)
      if (res.data.kind !== 'openBambu') throw Error('打开请求未取得结果')
      if (res.data.state === 'invalid') invalidate()
      else if (res.data.state === 'unavailable') setReason(res.data.message)
      else setFeedback(res.data)
    } catch (e) {
      if (live.current)
        setFeedback({
          kind: 'openBambu',
          state: 'failed',
          message: '未能打开 ' + label + '，请重试。' + (e instanceof Error ? e.message : ''),
        })
    } finally {
      if (live.current) setBusy(false)
    }
  }
  const reveal = async () => {
    try {
      await window.cclinkStudio.fs.revealPath({ workspacePath: root, targetPath: dir + file })
    } catch (e) {
      if (live.current) setFinderError(e instanceof Error ? e.message : '无法在 Finder 中显示文件')
    }
  }
  let hint = reason || (busy ? '正在请求打开…' : feedback ? '' : '将用 Bambu Studio 打开 ' + label)
  if (!file)
    hint = saved
      ? '当前内容已采纳为 ' + saved + '。请点选上方「' + saved + ' · 已锁定」后打开。'
      : '工作副本还没锁定。请选择已有锁定版本，或先核验几何并采纳。'
  else if (missing)
    hint = '找不到 ' + label + ' 或文件已变化，无法打开。请切换版本，或恢复文件后重新选择。'
  else if (!version) hint = '正在核对 ' + label + '…'
  return (
    <>
      <div className="bambu-open-bar">
        <span
          className="bambu-target"
          data-status={!file ? 'working' : missing ? 'missing' : 'locked'}
        >
          {title} · <code>{file || 'model.step'}</code>{' '}
          {!file ? '工作副本 · 未锁定' : missing ? '文件缺失或已变化' : '已锁定'}
        </span>
        <button
          type="button"
          className="primary"
          disabled={!version || !!reason || busy}
          onClick={() => void open()}
        >
          在 Bambu Studio 中打开
        </button>
        <span role="status">{hint}</span>
      </div>
      {version && feedback && (
        <aside className="bambu-feedback" data-state={feedback.state} role="alert">
          {feedback.message}
          {feedback.state === 'failed' && (
            <>
              {' '}
              也可
              <button type="button" onClick={() => void reveal()}>
                在 Finder 中显示
              </button>
              后拖入 Bambu Studio。{finderError}
            </>
          )}
        </aside>
      )}
    </>
  )
}
