import { startPptxFrame } from './pptx-frame-session'
import { useEffect, useRef, useState, type ReactNode } from 'react'

interface PreviewProps {
  bytes: Uint8Array
  children: ReactNode
}

export function PptxPreview({ bytes, children }: PreviewProps): React.ReactElement {
  const frame = useRef<HTMLIFrameElement>(null)
  // The caller keys this instance by path and snapshot digest.
  const [initialBytes] = useState(bytes)
  const [state, setState] = useState<'loading' | 'open' | 'error'>('loading')
  const [error, setError] = useState('')
  const [failedSlides, setFailedSlides] = useState<number[]>([])
  useEffect(() => {
    return startPptxFrame(
      frame.current!,
      initialBytes,
      () => setState('open'),
      (reason) => {
        setError(reason)
        setState('error')
      },
      (index) =>
        setFailedSlides((current) =>
          current.includes(index) ? current : [...current, index].sort((a, b) => a - b),
        ),
    )
  }, [initialBytes])
  if (state === 'error')
    return (
      <>
        <div role="alert">版式预览失败，已切换到文字预览。{error} 可用系统应用打开原文件。</div>
        {children}
      </>
    )
  return (
    <>
      {state === 'loading' && <div role="status">正在加载幻灯片版式…</div>}
      {failedSlides.length > 0 && (
        <div role="status">
          第 {failedSlides.map((index) => index + 1).join('、')}{' '}
          页无法渲染，已在原位置显示占位；其余页面正常。可用系统应用查看完整内容。
        </div>
      )}
      <iframe
        ref={frame}
        title="PowerPoint 幻灯片"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ flex: 1, width: '100%', minHeight: 0, border: 0 }}
      />
    </>
  )
}
