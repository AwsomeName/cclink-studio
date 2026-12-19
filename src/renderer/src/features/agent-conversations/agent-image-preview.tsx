import { useRef, useState, type ReactNode, type RefObject } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'

interface AgentImagePreviewProps {
  anchorRef: RefObject<HTMLElement | null>
  source: string
  name: string
  heading: string
  children?: ReactNode
  onClose: () => void
}

export function AgentImagePreview({
  anchorRef,
  source,
  name,
  heading,
  children,
  onClose,
}: AgentImagePreviewProps): React.ReactElement {
  const [actualSize, setActualSize] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)

  return (
    <FloatingSurface
      anchorRef={anchorRef}
      open
      role="dialog"
      className="agent-image-preview"
      placement="top-start"
      initialFocusRef={closeRef}
      onRequestClose={onClose}
    >
      <div className="agent-image-preview-heading">
        <strong>{heading}</strong>
        <button ref={closeRef} type="button" onClick={onClose} aria-label="关闭图片预览">
          关闭
        </button>
      </div>
      {children}
      <button type="button" onClick={() => setActualSize(!actualSize)}>
        {actualSize ? '适应预览' : '查看原尺寸'}
      </button>
      <div className="agent-image-preview-scroll">
        <img
          className={actualSize ? 'actual-size' : ''}
          src={source}
          alt={name}
          draggable={false}
          referrerPolicy="no-referrer"
        />
      </div>
    </FloatingSurface>
  )
}
