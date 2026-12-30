import { MAX_AGENT_IMAGES, MAX_AGENT_SOURCE_IMAGE_MB } from '@shared/agent-image-limits'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import React, { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { IconClose } from '../../components/common/Icons'
import type { AgentMountedResource } from '../../types'
import { AgentImagePreview } from './agent-image-preview'
import { imageAttachmentDataUrl } from './image-attachments'
import { pastedTextName, type PastedTextFile } from '@shared/message-parts'
import { PastedTextCard } from './pasted-text-cards'
import type { ImagePreparation } from './use-image-import'
import './composer-attachments.css'

export interface ComposerPastedTextAttachments {
  key: string
  files: PastedTextFile[]
  onRemove?: (id: number) => void
  onRestore?: (id: number) => void
}

export interface ComposerImageAttachments {
  items: AgentImageAttachment[]
  onRemove: (imageId: string) => void
  preparation?: ImagePreparation
}

export interface ComposerAttachmentsProps {
  files?: AgentMountedResource[]
  onOpenFile?: (resource: AgentMountedResource) => void
  onRemoveFile?: (id: string) => void
  pastedText?: ComposerPastedTextAttachments
  images?: ComposerImageAttachments
}

function fileBadgeMeta(label: string): { text: string; tone: 'pdf' | 'sheet' | 'doc' | 'default' } {
  const match = /\.([a-z0-9]{1,5})$/i.exec(label.trim())
  const ext = (match?.[1] ?? '').toUpperCase()
  if (!ext) return { text: 'FILE', tone: 'default' }
  const text = ext.slice(0, 4)
  if (ext === 'PDF') return { text, tone: 'pdf' }
  if (ext === 'CSV' || ext === 'XLS' || ext === 'XLSX' || ext === 'TSV') {
    return { text, tone: 'sheet' }
  }
  if (ext === 'MD' || ext === 'DOC' || ext === 'DOCX' || ext === 'TXT' || ext === 'RTF') {
    return { text, tone: 'doc' }
  }
  return { text, tone: 'default' }
}

/** Shared file-reference attachment card for both the draft tray and sent user messages. */
export function FileAttachmentCard({
  file,
  subtitle = '本机原件 · 仅本条消息',
  onOpen,
  onRemove,
  variant = 'composer',
}: {
  file: AgentMountedResource
  subtitle?: string
  onOpen?: (resource: AgentMountedResource) => void
  onRemove?: (id: string) => void
  variant?: 'composer' | 'sent'
}): React.ReactElement {
  const badge = fileBadgeMeta(file.label)
  if (variant === 'sent') {
    return (
      <button
        type="button"
        className="sent-file-attachment-card"
        title={file.detail}
        onClick={() => onOpen?.(file)}
      >
        <span className="composer-att-badge" data-tone={badge.tone} aria-hidden="true">
          {badge.text}
        </span>
        <span className="composer-att-info">
          <strong>{file.label}</strong>
          <small>{subtitle}</small>
        </span>
      </button>
    )
  }

  return (
    <div className="composer-att-file" title={file.detail}>
      <button
        type="button"
        className="composer-att-open"
        title={file.detail}
        onClick={() => onOpen?.(file)}
      >
        <span className="composer-att-badge" data-tone={badge.tone} aria-hidden="true">
          {badge.text}
        </span>
        <span className="composer-att-info">
          <strong>{file.label}</strong>
          <small>{subtitle}</small>
        </span>
      </button>
      {onRemove && (
        <button
          type="button"
          className="composer-att-remove"
          aria-label={'移除 ' + file.label}
          title={'移除 ' + file.label}
          onClick={() => onRemove(file.id)}
        >
          <IconClose size={10} />
        </button>
      )}
    </div>
  )
}

/**
 * Unified message-scoped attachment tray shared by all local and remote project composers:
 * message file references, pasted long-text cards, and image thumbnails align at 56px height.
 */
export function ComposerAttachments({
  files = [],
  onOpenFile,
  onRemoveFile,
  pastedText,
  images,
}: ComposerAttachmentsProps): React.ReactElement | null {
  const anchorRef = useRef<HTMLDivElement>(null)
  const trayRef = useRef<HTMLDivElement>(null)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [overflowing, setOverflowing] = useState(false)

  const textFiles = pastedText?.files ?? []
  const imageItems = images?.items ?? []
  const preparation = images?.preparation
  const scopeKey = preparation?.scope ?? pastedText?.key ?? ''
  const totalCount = files.length + textFiles.length + imageItems.length
  const hasPreparation = Boolean(preparation?.busy || preparation?.error)
  const preview = imageItems.find((image) => image.id === previewId)

  useEffect(() => {
    setPreviewId(null)
  }, [scopeKey])

  useLayoutEffect(() => {
    const el = trayRef.current
    if (!el || totalCount === 0) {
      setOverflowing(false)
      return
    }
    const update = (): void => {
      setOverflowing(el.scrollHeight > el.clientHeight + 2)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [files.length, textFiles.length, imageItems.length, totalCount])

  if (totalCount === 0 && !hasPreparation) return null

  return (
    <div ref={anchorRef} className="composer-attachments-shell">
      {hasPreparation && preparation && (
        <div className="agent-image-preparation" role={preparation.error ? 'alert' : 'status'}>
          <span>
            {[
              preparation.send
                ? '图片处理完成后将自动发送，修改草稿可取消自动发送'
                : preparation.busy &&
                  `正在处理图片…（单张原图最多 ${MAX_AGENT_SOURCE_IMAGE_MB}MB，每次 ${MAX_AGENT_IMAGES} 张）`,
              preparation.error,
            ]
              .filter(Boolean)
              .join('\n')}
          </span>
          <button type="button" onClick={preparation.cancel}>
            {preparation.busy ? '取消处理' : imageItems.length ? '保留已添加图片' : '知道了'}
          </button>
        </div>
      )}
      {totalCount > 0 && (
        <div
          ref={trayRef}
          className="composer-attachments"
          role="group"
          aria-label="本条消息的待发送附件"
        >
          {files.map((file) => (
            <FileAttachmentCard
              key={file.id}
              file={file}
              onOpen={onOpenFile}
              onRemove={onRemoveFile}
            />
          ))}
          {pastedText && textFiles.length > 0 && (
            <Fragment key={pastedText.key}>
              {textFiles.map((file) => (
                <PastedTextCard
                  key={file.id}
                  name={pastedTextName(file.id)}
                  text={file.text}
                  onRemove={pastedText.onRemove && (() => pastedText.onRemove?.(file.id))}
                  onRestore={pastedText.onRestore && (() => pastedText.onRestore?.(file.id))}
                />
              ))}
            </Fragment>
          )}
          {images &&
            imageItems.map((image) => (
              <div key={image.id} className="agent-image-attachment" title={image.name}>
                <button
                  className="agent-image-preview-button"
                  type="button"
                  aria-label={`预览发送图片 ${image.name}`}
                  onClick={() => setPreviewId(image.id)}
                >
                  <img src={imageAttachmentDataUrl(image)} alt={image.name} draggable={false} />
                  {image.preparation && (
                    <span className="agent-image-label">
                      {image.preparation.firstFrameOnly ? '仅首帧' : '已优化'}
                    </span>
                  )}
                </button>
                <button
                  className="agent-image-remove"
                  type="button"
                  title={`移除 ${image.name}`}
                  aria-label={`移除 ${image.name}`}
                  onClick={() => {
                    if (previewId === image.id) setPreviewId(null)
                    images.onRemove(image.id)
                  }}
                >
                  <IconClose size={10} />
                </button>
              </div>
            ))}
        </div>
      )}
      {overflowing && (
        <div className="composer-attachments-overflow" aria-hidden="true">
          <span>共 {totalCount} 项本条附件 · 可上下滚动查看</span>
        </div>
      )}
      {preview && (
        <AgentImagePreview
          key={preview.id}
          anchorRef={anchorRef}
          source={imageAttachmentDataUrl(preview)}
          name={preview.name}
          heading="实际发送图片"
          onClose={() => setPreviewId(null)}
        >
          <div>预览为 Studio 提交给运行时的版本；运行时或模型服务仍可能再次缩放。</div>
          <div>
            {preview.name} · {(preview.size / 1024 / 1024).toFixed(2)} MB
            {preview.preparation &&
              ` · ${preview.preparation.width} × ${preview.preparation.height}（原图 ${(preview.preparation.originalSize / 1024 / 1024).toFixed(2)} MB）`}
          </div>
          {preview.preparation?.firstFrameOnly && <p>动图仅发送首帧。</p>}
        </AgentImagePreview>
      )}
    </div>
  )
}
