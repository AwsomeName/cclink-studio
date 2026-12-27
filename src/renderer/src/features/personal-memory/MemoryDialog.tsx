import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'

export function MemoryDialog({
  close,
  children,
  error,
}: {
  close: () => void
  children: ReactNode
  error: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const alert = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (error) alert.current?.focus()
  }, [error])
  return (
    <dialog aria-labelledby="pm-dialog-title" className="pm pm-modal" ref={ref} onCancel={close}>
      {children}
      {error && (
        <p ref={alert} tabIndex={-1} role="alert">
          {error}
        </p>
      )}
    </dialog>
  )
}

export function DialogHeader({
  title,
  close,
  back,
  background,
}: {
  title: string
  close: () => void
  back?: () => void
  background?: boolean
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  // Each view mounts a new heading. Progress updates and input changes must not steal focus.
  useEffect(() => {
    const el = heading.current!
    const dialog = el.closest('dialog')
    if (dialog) dialog.scrollTop = 0
    el.focus({ preventScroll: true })
  }, [])
  return (
    <div className="pm-dialog-head">
      {back && <button onClick={back}>← 返回</button>}
      <h3 ref={heading} tabIndex={-1} id="pm-dialog-title">
        {title}
      </h3>
      <button className="pm-close" onClick={close}>
        {background ? '关闭并在后台继续' : '关闭'}
      </button>
    </div>
  )
}
