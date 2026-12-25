import { useSessionPins } from '../agent-conversations/session-pins'
import { filterSessionGroups, projectSessions } from '../agent-conversations/session-groups'
import {
  SessionGroupView,
  SessionListRow,
  type SessionRowSlots,
} from '../agent-conversations/session-group-view'
import { sessionRowActions } from '../agent-conversations/local-session-sidebar'
import { useState } from 'react'
import { type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { CclinkRemoteSession } from '@shared/cclink'
import { useCclinkStore, useCommandStore } from '../../stores'
import { IconSearch, IconPin } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { writeRemoteConversationDragData } from '../agent-conversations/conversation-workbench'
import {
  remoteSessionBadge,
  remoteThreadTargetFor,
  useRemoteSessionRows,
} from './remote-session-rows'
import { deleteConfirmedRemoteThread } from '../context-actions/domains/remote-thread-context-actions'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import './remote-sessions-sidebar.css'

export function RemoteSessionsSidebar({
  workspaceRef,
  onOpened,
}: {
  workspaceRef: RemoteWorkspaceRef
  /** Called after a conversation opened, so a list shown in place can return to the chat. */
  onOpened?: () => void
}): React.ReactElement {
  const { rows, error, loading } = useRemoteSessionRows(workspaceRef)
  const [query, setQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const pins = useSessionPins(workspaceRef)
  const listed = projectSessions(
    rows.map((row) => ({ ...row, pinOrder: row.archived ? 0 : pins.order(row) })),
  ).groups.filter((group) => group.root.archived === showArchived)
  const visible = query.trim()
    ? filterSessionGroups(listed, (session) => session.segments.some((row) => row.matches(query)))
    : listed
  return (
    <div className="sidebar-section remote-sessions-sidebar">
      <label className="session-sidebar-search">
        <IconSearch size={13} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索远程会话"
          aria-label="搜索远程会话"
        />
      </label>
      <button
        type="button"
        className="remote-sessions-filter"
        aria-pressed={showArchived}
        onClick={() => setShowArchived((value) => !value)}
      >
        {showArchived ? '返回当前会话' : '查看已归档会话'}
      </button>
      {error && (
        <div role="alert" className="remote-sessions-error">
          {error}
        </div>
      )}
      {visible.length === 0 ? (
        error ? null : (
          <div className="project-panel-empty">
            {loading
              ? '正在加载会话…'
              : query.trim()
                ? '没有匹配的会话'
                : showArchived
                  ? '暂无已归档会话'
                  : '当前远程项目暂无会话'}
          </div>
        )
      ) : (
        visible.map((group) => (
          <SessionGroupView
            key={group.root.key}
            group={group}
            render={({ row: { session, stopping, badge }, active, pinOrder }, slots) => (
              <SessionListRow key={session.id} slots={slots}>
                <RemoteSessionRow
                  slots={slots}
                  pinned={!!pinOrder}
                  session={session}
                  workspaceRef={workspaceRef}
                  active={active}
                  stopping={stopping}
                  badge={badge}
                  onOpened={onOpened}
                />
              </SessionListRow>
            )}
          />
        ))
      )}
    </div>
  )
}

function RemoteSessionRow({
  slots,
  pinned,
  session,
  workspaceRef,
  active,
  stopping,
  badge,
  onOpened,
}: {
  slots: SessionRowSlots
  pinned: boolean
  session: CclinkRemoteSession
  workspaceRef: RemoteWorkspaceRef
  onOpened?: () => void
  active: boolean
  stopping: boolean
  badge: ReturnType<typeof remoteSessionBadge>
}): React.ReactElement {
  const [pending, setPending] = useState<'open' | 'stop' | 'delete' | 'archive' | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const target = remoteThreadTargetFor(workspaceRef, session.id)
  const context = { source: 'toolbar' as const, target }
  const busy = !!badge
  // Only a run the remote reports can be stopped; the badge also covers one still being handed over.
  const running = session.status === 'active'
  const archived = session.status === 'archived'
  const open = async (): Promise<void> => {
    if (pending) return
    setPending('open')
    try {
      const workspace = captureActiveWorkspaceTarget()
      const result = await useCommandStore
        .getState()
        .executeCommand('remoteAgent.openConversation', context)
      if (!result.ok) useToastStore.getState().show(result.message || '打开会话失败', 'error')
      else if (
        isWorkspaceTargetCurrent(workspace) &&
        useCclinkStore.getState().selectedSessionId === session.id
      )
        onOpened?.()
    } finally {
      setPending(null)
    }
  }
  const act = async (action: 'stop' | 'delete' | 'archive'): Promise<void> => {
    if (pending) return
    setPending(action)
    try {
      if (action === 'delete') await deleteConfirmedRemoteThread(context)
      else if (action === 'archive' && archived) {
        if (!(await useCclinkStore.getState().setSessionArchived(session.id, false)))
          throw new Error(useCclinkStore.getState().error || '恢复失败')
      } else {
        const result = await useCommandStore
          .getState()
          .executeCommand(
            action === 'stop' ? 'remoteAgent.stopConversation' : 'remoteAgent.archiveConversation',
            context,
          )
        if (!result.ok) throw new Error(result.message || '会话操作失败')
      }
      setConfirmDelete(false)
    } catch (error) {
      useToastStore
        .getState()
        .show(error instanceof Error ? error.message : '会话操作失败', 'error')
    } finally {
      setPending(null)
    }
  }
  return (
    <div className={`remote-session-row ${active ? 'active' : ''}`} data-session-id={session.id}>
      <button
        type="button"
        {...sessionRowActions(target).rowProps}
        className="remote-session-open"
        data-conversation-id={session.id}
        title={session.name}
        aria-current={active ? 'true' : undefined}
        disabled={Boolean(pending)}
        draggable={!archived && !pending}
        onDragStart={(event) => {
          writeRemoteConversationDragData(event.dataTransfer, session.id, workspaceRef)
        }}
        onClick={() => void open()}
      >
        <span
          className={`session-sidebar-status ${busy ? 'running' : archived ? 'closed' : 'idle'}`}
        />
        <span className="remote-session-title">
          {pinned && <IconPin size={13} className="dock-pin" />}
          {slots.tag}
          {session.name}
          {slots.via}
        </span>
      </button>
      <div className="remote-session-footer">
        <span className="remote-session-meta">
          {badge ?? (archived ? '已归档' : '空闲')} · {session.messageCount} 条
        </span>
        <div className="remote-session-actions" aria-label="会话操作">
          {running && (
            <button
              type="button"
              disabled={Boolean(pending) || stopping}
              onClick={() => void act('stop')}
              title="停止远端任务"
            >
              {stopping ? '请求中…' : '停止'}
            </button>
          )}
          <button
            type="button"
            disabled={Boolean(pending) || busy}
            title={busy ? '请先停止任务后再归档' : archived ? '恢复会话' : '归档会话'}
            onClick={() => void act('archive')}
          >
            {archived ? '恢复' : '归档'}
          </button>
          <button
            type="button"
            className="danger"
            disabled={Boolean(pending) || busy}
            title={busy ? '请先停止任务后再删除' : '删除远端会话及本地历史'}
            onClick={() => setConfirmDelete(true)}
          >
            删除
          </button>
        </div>
      </div>
      {confirmDelete && (
        <div className="remote-session-confirm" role="alertdialog" aria-label="删除远程会话">
          <p>删除“{session.name}”？远端会话及本地历史将移除，关联终端会关闭，无法撤销。</p>
          <div className="remote-session-actions">
            <button
              type="button"
              disabled={Boolean(pending)}
              onClick={() => setConfirmDelete(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={Boolean(pending) || busy}
              onClick={() => void act('delete')}
            >
              {pending === 'delete' ? '正在删除…' : '确认删除'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
