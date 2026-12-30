import { segments } from '../agent-composer/composer-document'
import { ReferencePill } from './reference-pill'
import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useToastStore } from '../../components/common/Toast'
import { locateProductTarget } from '../app-development/product-locate'
import { copyTextToClipboard } from '../../utils/clipboard'
import {
  referenceAnchor,
  isLongPaste,
  parseMessageParts,
  parseProductMessage,
  pastedTextName,
  pastedTextStats,
  productTargetLabel,
  type PastedTextFile,
} from '@shared/message-parts'
import './pasted-text-cards.css'

const LONG_MESSAGE_NAME = '长消息.txt'
const EXCERPT_LINES = 4
const EXCERPT_CHARS = 240

function statsLabel(text: string): string {
  const { chars, lines } = pastedTextStats(text)
  return `${chars.toLocaleString('zh-CN')} 字符 · ${lines.toLocaleString('zh-CN')} 行`
}

/** Saves through the native picker; its one-shot grant is redeemed by the text-document IPC. */
async function saveTextFile(name: string, text: string): Promise<boolean> {
  const target = await window.cclinkStudio.dialog.showSaveDialog({
    title: '另存为文本文件',
    editorSaveAs: true,
    defaultPath: name,
    filters: [{ name: '文本文件', extensions: ['txt'] }],
  })
  if (target.canceled || !target.filePath) return false
  // Other extensions may be rewritten by their document pipeline, e.g. Markdown metadata.
  if (!/\.txt$/i.test(target.filePath)) throw new Error('请使用 .txt 文件名')
  const result = await window.cclinkStudio.fs.saveTextDocument({
    filePath: target.filePath,
    content: text,
    expectedHash: target.markdownTargetHash,
    saveAsId: target.saveAsId,
  })
  if (result.status !== 'saved') throw new Error('目标文件已变化，请重新保存')
  return true
}

function TextFileIcon(): React.ReactElement {
  return (
    <span className="pasted-text-icon" aria-hidden="true">
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor">
        <path
          d="M4 2.2h5.2l3.3 3.3v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1Z"
          strokeWidth="1.25"
          strokeLinejoin="round"
        />
        <path d="M9 2.4v3.3h3.3M5.4 8.2h5.2M5.4 10.6h3.8" strokeWidth="1.2" strokeLinecap="round" />
      </svg>
    </span>
  )
}

function PastedTextPreview({
  name,
  text,
  onClose,
  onRestore,
}: {
  name: string
  text: string
  onClose: () => void
  onRestore?: () => void
}): React.ReactElement {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const savingRef = useRef(false)
  const [status, setStatus] = useState<{ text: string; failed?: boolean } | null>(null)
  const stats = useMemo(() => statsLabel(text), [text])
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, onClose)
  useEffect(() => closeRef.current?.focus(), [])

  const copy = async (): Promise<void> => {
    try {
      await copyTextToClipboard(text)
      setStatus({ text: '已复制全文' })
    } catch {
      setStatus({ text: '复制失败，请重试', failed: true })
    }
  }
  const save = async (): Promise<void> => {
    if (savingRef.current) return
    savingRef.current = true
    setStatus(null)
    try {
      if (await saveTextFile(name, text)) setStatus({ text: '已保存' })
    } catch (error) {
      setStatus({
        text: `保存失败：${error instanceof Error ? error.message : String(error)}`,
        failed: true,
      })
    } finally {
      savingRef.current = false
    }
  }
  const trapTab = (event: React.KeyboardEvent): void => {
    if (event.key !== 'Tab') return
    const items = dialogRef.current?.querySelectorAll<HTMLElement>('button, pre')
    if (!items?.length) return
    const edge = event.shiftKey ? items[0] : items[items.length - 1]
    if (document.activeElement !== edge) return
    event.preventDefault()
    ;(event.shiftKey ? items[items.length - 1] : items[0]).focus()
  }

  // React events cross the portal: keep them away from the composer and the message's own menu.
  return createPortal(
    <div
      className="pasted-text-overlay"
      onMouseDown={(event) => {
        event.stopPropagation()
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        onClose()
      }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onPaste={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        // Escape belongs to the shared dismiss stack, which listens on the window.
        if (event.key !== 'Escape') event.stopPropagation()
        trapTab(event)
      }}
    >
      <div
        ref={dialogRef}
        className="pasted-text-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header>
          <TextFileIcon />
          <span className="pasted-text-info">
            <strong id={titleId}>{name}</strong>
            <small>{stats}</small>
          </span>
          <button type="button" aria-label="关闭预览" onClick={onClose}>
            ×
          </button>
        </header>
        <pre tabIndex={0} aria-label={`${name} 全文`}>
          {text}
        </pre>
        <footer>
          {onRestore && (
            <button type="button" onClick={onRestore}>
              还原为正文
            </button>
          )}
          <span
            className={`pasted-text-status${status?.failed ? ' failed' : ''}`}
            role="status"
            title={status?.text}
          >
            {status?.text}
          </span>
          <button type="button" onClick={() => void copy()}>
            复制
          </button>
          <button type="button" onClick={() => void save()}>
            另存为 .txt
          </button>
          <button ref={closeRef} type="button" className="primary" onClick={onClose}>
            关闭
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}

export function PastedTextCard({
  name,
  text,
  onRemove,
  onRestore,
}: {
  name: string
  text: string
  onRemove?: () => void
  onRestore?: () => void
}): React.ReactElement {
  const openRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const stats = useMemo(() => statsLabel(text), [text])
  return (
    <div className="pasted-text-card">
      <button
        ref={openRef}
        type="button"
        className="pasted-text-open"
        aria-haspopup="dialog"
        aria-label={`预览 ${name}，${stats}`}
        title={`预览 ${name}`}
        onClick={() => setOpen(true)}
      >
        <TextFileIcon />
        <span className="pasted-text-info">
          <strong>{name}</strong>
          <small>{stats}</small>
        </span>
      </button>
      {onRemove && (
        <button
          type="button"
          className="pasted-text-remove"
          aria-label={`移除 ${name}`}
          title="移除附件"
          onClick={onRemove}
        >
          ×
        </button>
      )}
      {open && (
        <PastedTextPreview
          name={name}
          text={text}
          onClose={() => {
            setOpen(false)
            openRef.current?.focus({ preventScroll: true })
          }}
          onRestore={
            onRestore &&
            (() => {
              setOpen(false)
              onRestore()
            })
          }
        />
      )}
    </div>
  )
}

/** Text attachments of a draft (removable, restorable) or of a sent message (read-only). */
export function PastedTextCards({
  files,
  onRemove,
  onRestore,
}: {
  files: PastedTextFile[]
  onRemove?: (id: number) => void
  onRestore?: (id: number) => void
}): React.ReactElement | null {
  if (files.length === 0) return null
  return (
    <div className="pasted-text-cards" role="group" aria-label="粘贴文本附件">
      {files.map((file) => (
        <PastedTextCard
          key={file.id}
          name={pastedTextName(file.id)}
          text={file.text}
          onRemove={onRemove && (() => onRemove(file.id))}
          onRestore={onRestore && (() => onRestore(file.id))}
        />
      ))}
    </div>
  )
}

function excerpt(text: string): string {
  // Bound the work first: a pasted log can be a single very long line.
  const head = text.trimStart().slice(0, EXCERPT_CHARS * 2)
  const lines = head.split(/\r\n|\r|\n/).slice(0, EXCERPT_LINES)
  return `${Array.from(lines.join('\n')).slice(0, EXCERPT_CHARS).join('').trimEnd()}…`
}

/** A sent user text: attachments as cards; long text without boundaries starts collapsed. */
export function UserMessageText({
  text: value,
  foldLong,
  leadingAttachments,
}: {
  text: string
  foldLong?: boolean
  leadingAttachments?: React.ReactNode
}): React.ReactElement {
  const { text, target } = useMemo(() => parseProductMessage(value), [value])
  if (!target) {
    return <UserText text={value} foldLong={foldLong} leadingAttachments={leadingAttachments} />
  }
  return (
    <div className="pasted-text-message">
      <button
        type="button"
        className="message-product-target"
        title={'定位 ' + target.path}
        onClick={() => {
          if (!locateProductTarget(target.target))
            useToastStore.getState().show('当前目录中找不到这个对象，请核对功能目录', 'info')
        }}
      >
        {productTargetLabel(target)}
      </button>
      {text ? (
        <UserText text={text} foldLong={foldLong} leadingAttachments={leadingAttachments} />
      ) : (
        leadingAttachments && (
          <div className="pasted-text-cards" role="group" aria-label="本条消息附件">
            {leadingAttachments}
          </div>
        )
      )}
    </div>
  )
}

function UserText({
  text,
  foldLong = true,
  leadingAttachments,
}: {
  text: string
  foldLong?: boolean
  leadingAttachments?: React.ReactNode
}): React.ReactElement {
  const [expanded, setExpanded] = useState(false)
  const { body, refs, files } = useMemo(() => parseMessageParts(text), [text])
  const long = useMemo(
    () => foldLong && files.length === 0 && isLongPaste(body),
    [foldLong, files, body],
  )
  const collapsed = long && !expanded
  const visible = collapsed ? excerpt(body) : body
  // Only include whole references in a collapsed excerpt. Ordinary bracketed
  // text (including something that looks like a partial anchor) stays literal.
  let remaining = visible.length - 1
  const content = refs.length
    ? segments({ body: collapsed ? body.trimStart() : body, refs }).flatMap(
        (s, index): React.ReactNode[] => {
          if (!collapsed)
            return [typeof s === 'string' ? s : <ReferencePill key={index} item={s} />]
          const size = typeof s === 'string' ? s.length : referenceAnchor(s).length
          const available = remaining
          remaining -= size
          if (available <= 0) return []
          if (typeof s === 'string') return [s.slice(0, available)]
          return available < size ? [] : [<ReferencePill key={index} item={s} />]
        },
      )
    : visible
  if (Array.isArray(content) && collapsed) content.push('…')
  if (long)
    return (
      <div className="pasted-text-message">
        {leadingAttachments ? (
          <div className="pasted-text-cards" role="group" aria-label="本条消息附件">
            <PastedTextCard name={LONG_MESSAGE_NAME} text={body} />
            {leadingAttachments}
          </div>
        ) : (
          <PastedTextCard name={LONG_MESSAGE_NAME} text={body} />
        )}
        <div className="content-text">{content}</div>
        <button
          type="button"
          className="pasted-text-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起' : '展开全文'}
        </button>
      </div>
    )
  if (files.length === 0) {
    if (!leadingAttachments) return <div className="content-text">{content}</div>
    return (
      <div className="pasted-text-message">
        <div className="pasted-text-cards" role="group" aria-label="本条消息附件">
          {leadingAttachments}
        </div>
        {body.trim() && <div className="content-text">{content}</div>}
      </div>
    )
  }
  return (
    <div className="pasted-text-message">
      {leadingAttachments ? (
        <div className="pasted-text-cards" role="group" aria-label="本条消息附件">
          {files.map((file) => (
            <PastedTextCard key={file.id} name={pastedTextName(file.id)} text={file.text} />
          ))}
          {leadingAttachments}
        </div>
      ) : (
        <PastedTextCards files={files} />
      )}
      {body.trim() && <div className="content-text">{content}</div>}
    </div>
  )
}
