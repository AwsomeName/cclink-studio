import { useState } from 'react'
import { useToastStore } from '../../components/common/Toast'
import { captureActiveWorkspaceTarget } from '../../stores/workspace-store'
import { ConversationTitleEditor } from './conversation-title-editor'
import { clearSessionMarks } from './session-pins'

export interface SessionRemoval {
  label: string
  question: string
  consequence: string
  confirm: string
  done: string
  /** Keep the confirmation open after a failure, so an offline delete can be tried again. */
  retryable?: boolean
}

/** One row of the right-hand list with its tools and delete confirmation, for every kind of project. */
export function ManagedSessionRow({
  sessionId,
  segmentIds,
  hubSource,
  title,
  annotation,
  busy,
  removal,
  stopping = false,
  onStop,
  onRename,
  onArchive,
  onRestore,
  onDelete,
  children,
}: {
  title: string
  annotation?: string
  busy: boolean
  sessionId: string
  segmentIds?: readonly string[]
  hubSource?: string | null
  removal: SessionRemoval
  /** The stop was requested and the remote has not answered yet. */
  stopping?: boolean
  /** Only where the list can stop the run itself. */
  onStop?: () => unknown
  onRename?: (title: string, note: string) => unknown
  onArchive?: () => unknown
  onRestore?: () => unknown
  onDelete?: () => unknown
  children: React.ReactNode
}): React.ReactElement {
  const [editing, setEditing] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const invoke = async (action?: () => unknown) => {
    if (!action || pending || (busy && action !== onStop)) return
    setPending(true)
    try {
      const workspace = captureActiveWorkspaceTarget()
      await action()
      if (action === onArchive || action === onDelete)
        for (const id of segmentIds ?? [sessionId]) clearSessionMarks(workspace, id, hubSource)
      if (action === onDelete) useToastStore.getState().show(removal.done, 'success')
      setConfirm(false)
    } catch (error) {
      if (action !== onDelete || !removal.retryable) setConfirm(false)
      useToastStore
        .getState()
        .show(
          (action === onDelete ? removal.label + '失败：' : '会话操作失败：') +
            (error instanceof Error ? error.message : String(error)),
          'error',
        )
    } finally {
      setPending(false)
    }
  }
  const rename = async (name: string, note: string) => {
    try {
      await onRename?.(name, note)
    } catch (error) {
      useToastStore
        .getState()
        .show('会话操作失败：' + (error instanceof Error ? error.message : String(error)), 'error')
    }
  }
  if (editing)
    return (
      <ConversationTitleEditor
        title={title}
        annotation={annotation}
        onCancel={() => setEditing(false)}
        onSave={(name, note) => {
          setEditing(false)
          void rename(name, note)
        }}
      />
    )
  if (confirm)
    return (
      <div className="conversation-inline-form" role="group" aria-label={removal.label + '确认'}>
        <strong>{removal.question}</strong>
        <p>{removal.consequence}</p>
        <div>
          <button disabled={pending} onClick={() => setConfirm(false)}>
            取消
          </button>
          <button disabled={pending || busy} onClick={() => void invoke(onDelete)}>
            {removal.confirm}
          </button>
        </div>
      </div>
    )
  return (
    <div className="conversation-managed-row">
      {children}
      <div className="conversation-row-tools">
        {[
          onStop && {
            label: stopping ? '正在请求停止' : '停止运行',
            path: 'M5 5h8v8H5z',
            click: () => void invoke(onStop),
            disabled: stopping || pending,
          },
          onRename && {
            label: '编辑标题与标注',
            path: 'm4 14 3-1 8-8-2-2-8 8z',
            click: () => setEditing(true),
            disabled: false,
          },
          {
            label: onRestore ? '恢复会话' : '归档会话',
            path: onRestore ? 'M3 9h4V5 M4 9a6 6 0 1 1 1 4' : 'M2 3h14v4H2z M4 7v8h10V7 M7 10h4',
            click: () => void invoke(onRestore ?? onArchive),
            disabled: busy || pending,
            blocked: busy,
          },
          {
            label: removal.label,
            path: 'M2 5h14 M7 5V3h4v2 M4 5l1 11h8l1-11 M7 8v5 M11 8v5',
            click: () => setConfirm(true),
            disabled: busy || pending || !onDelete,
            blocked: busy,
          },
        ]
          .filter((tool) => !!tool)
          .map((tool) => (
            <button
              key={tool.label}
              type="button"
              title={tool.blocked ? '请先结束本轮任务' : tool.label}
              aria-label={tool.label}
              disabled={tool.disabled}
              onClick={tool.click}
            >
              <svg
                viewBox="0 0 18 18"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              >
                <path d={tool.path} />
              </svg>
            </button>
          ))}
      </div>
    </div>
  )
}
