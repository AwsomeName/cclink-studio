import { useEffect, useRef, useState } from 'react'
import type { InlineReference } from '@shared/message-parts'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { useToastStore } from '../../components/common/Toast'
import { formatCompactResourceChip, resourceIcon } from './mounted-resource-bar'
import { openMountedResource } from './open-mounted-resource'
import { checkReference, referenceStatus, changedSource } from './reference-source'
import { useEditorStore } from '../../stores/editor-store'
import { useTabStore } from '../../stores/tab-store'

export function ReferencePill({ item, remove }: { item: InlineReference; remove?: () => void }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [preview, setPreview] = useState(false)
  const [issue, setIssue] = useState<string>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const { name, rangeBadge } = formatCompactResourceChip(item)
  const r = item.ref
  const current = useEditorStore((state) =>
    r.path ? state.files[r.path]?.currentContent : undefined,
  )
  const tab = useTabStore((state) => state.tabs.find((t) => t.id === r.tabId))
  useEffect(() => {
    setIssue(referenceStatus(item))
    return () => clearTimeout(timer.current)
  }, [item, current, tab])
  const show = () => {
    setPreview(true)
    void checkReference(item).then(setIssue)
  }
  const hide = () => {
    clearTimeout(timer.current)
    setPreview(false)
  }
  const open = async () => {
    hide()
    const reason = await checkReference(item)
    if (!anchor.current?.isConnected) return
    setIssue(reason)
    if (reason) {
      useToastStore.getState().show(reason, 'warning')
      return
    }
    openMountedResource(item)
  }
  return (
    <span
      ref={anchor}
      className="reference-pill"
      data-kind={item.kind}
      data-selection={!!r.selectedText}
      data-reference-id={item.id}
      data-status={issue === changedSource ? 'changed' : issue ? 'unavailable' : 'ready'}
      onMouseDown={(e) => e.preventDefault()}
      onMouseEnter={() => {
        timer.current = setTimeout(show, 250)
      }}
      onMouseLeave={hide}
    >
      <button
        type="button"
        className="reference-link"
        onClick={() => void open()}
        onFocus={show}
        onBlur={hide}
        aria-label={item.label + (issue ? ' · ' + issue : '')}
      >
        {resourceIcon(item.kind)}
        <span>{name}</span>
        {item.kind === 'file-range' && rangeBadge && <code>{rangeBadge}</code>}
        {issue && (
          <strong>
            {issue.includes('需重新选择')
              ? '需重新选择'
              : issue === changedSource
                ? '已变化'
                : '失效'}
          </strong>
        )}
      </button>
      {remove && (
        <button type="button" aria-label={'移除引用 ' + item.label} onClick={remove}>
          ×
        </button>
      )}
      {preview && (
        <FloatingSurface
          open
          anchorRef={anchor}
          role="tooltip"
          placement="top-start"
          className="reference-preview"
          onRequestClose={hide}
        >
          <b>
            引用{item.number} · {r.path ?? item.label}{' '}
            {item.kind === 'file-range' ? rangeBadge : ''}
          </b>
          {r.dirty && <span> · 选取时未保存</span>}
          {r.selectedText ? (
            <pre>{r.selectedText.split(/\r?\n/).slice(0, 6).join('\n')}</pre>
          ) : (
            <div>{item.detail}</div>
          )}
          <div>{issue ?? (remove ? '仅本轮 · 点击定位来源' : '点击定位来源')}</div>
        </FloatingSurface>
      )}
    </span>
  )
}
