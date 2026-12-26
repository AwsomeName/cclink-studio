import { useEffect, useRef, useState } from 'react'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { observeNativeSlot } from '../../components/workbench/native-slot'

export type HtmlRecoveryCheck = (nextText: string) => Promise<boolean>

export function RemoteHtmlPreview({
  workspace,
  path,
  text,
  onSource,
  needsReload,
}: {
  workspace: RemoteWorkspaceRef
  path: string
  text: string
  onSource: () => void
  needsReload?: React.RefObject<HtmlRecoveryCheck | null>
}) {
  const slot = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const [missing, setMissing] = useState<string[]>([])
  useEffect(() => {
    let active = true
    let stop: (() => void) | undefined
    let timer: number | undefined
    const id = crypto.randomUUID()
    const preview = window.cclinkStudio.remote.documentPreview
    setReady(false)
    setError('')
    setMissing([])
    function close() {
      if (!active) return
      active = false
      clearTimeout(timer)
      stop?.()
      void preview({ action: 'close', id }).catch(() => {})
    }
    function fail(message: string) {
      if (active) {
        setError(message)
        close()
      }
    }
    async function check() {
      if (!active) return
      try {
        const result = await preview({ action: 'check', id })
        if (!result.ok) return fail(result.message)
        if (active) timer = window.setTimeout(check, 5000)
      } catch {
        fail('连接中断，请重新读取')
      }
    }
    const opened = preview({ action: 'open', id, ref: workspace, path, text })
      .then((result) => {
        if (!active) return
        if (!result.ok) return fail(result.message)
        setReady(true)
        setMissing(result.missing ?? [])
        stop = observeNativeSlot(slot.current!, (rect) => preview({ action: 'bounds', id, rect }))
        timer = window.setTimeout(check, 5000)
      })
      .catch(() => fail('隔离网页预览不可用，请检查文件大小和连接'))
    // Text changes already replace the guest through this effect. A closed guest
    // (including a failed open) must be retried even when the text is identical.
    if (needsReload) {
      needsReload.current = async (nextText) => {
        if (nextText !== text) return false
        await opened
        if (!active) return true
        const result = await preview({ action: 'check', id, assets: true })
        if (!active || !result.ok) return true
        if (result.assets === 'unavailable') throw Error('网页引用文件核对失败')
        return result.assets === 'changed'
      }
    }
    return () => {
      if (needsReload) needsReload.current = null
      close()
    }
  }, [workspace, path, text, needsReload])
  return (
    <>
      {error ? (
        <div role="alert">
          {error} <button onClick={onSource}>查看源码</button>
        </div>
      ) : !ready ? (
        <div role="status">正在核验网页和引用文件…</div>
      ) : missing.length > 0 ? (
        <div className="document-preview-missing" role="status">
          未加载 {missing.join('、')}
        </div>
      ) : null}
      <div className="document-preview-slot" ref={slot} aria-label="隔离网页预览" />
    </>
  )
}
