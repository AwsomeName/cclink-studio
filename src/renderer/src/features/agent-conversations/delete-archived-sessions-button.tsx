import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { archiveRetentionMs, type ArchivedConversationInfo } from '@shared/ipc/workspace-state'
import { useShallow } from 'zustand/react/shallow'
import { resolveLocalWorkspaceDisplayName } from '../workspace-open/fixed-spaces-state'
import { sameWorkspaceIdentity, type WorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspacePersistenceStore } from '../../utils/workspace-state'
import { useSessionBatchBusy } from './session-batch'
import {
  archivePreview,
  archivedIds,
  captureArchiveScope,
  deleteArchivedSessions,
  inspectArchives,
  type ArchiveScope,
  type ArchiveItem,
  type DeleteOutcome,
} from './delete-archived-sessions'
import './codex-recovery-dialog.css'
import './delete-archived-sessions.css'

const day = 86_400_000
function size(bytes: number | null) {
  if (bytes === null) return '未知'
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 ** 2).toFixed(1) + ' MB'
}

export function DeleteArchivedSessionsButton({
  workspace,
  source,
}: {
  workspace: WorkspaceRef
  source?: string
}) {
  const owner = useWorkspacePersistenceStore((s) => s.ownerKey)
  const generation = useWorkspaceStore((s) => s.generation)
  const committing = useWorkspaceStore((s) => s.committing)
  const page = useAppPageStore((s) => s.page)
  const hub = useAppPageStore((s) => s.hubSource)
  const scope = useMemo(() => captureArchiveScope(), [owner, generation, committing, page, hub])
  if (
    !scope ||
    !sameWorkspaceIdentity(workspace, scope.ref) ||
    (scope.hubScope ?? undefined) !== source
  )
    return null
  return <ArchiveEntry key={JSON.stringify([generation, owner, page, source])} scope={scope} />
}

const ArchiveEntry = memo(function ArchiveEntry({ scope }: { scope: ArchiveScope }) {
  const busy = useSessionBatchBusy()
  const ids = useAgentStore(useShallow(() => archivedIds(scope)))
  // Streaming tokens in unrelated open sessions do not affect archive eligibility.
  useAgentStore(useShallow((s) => ids.map((id) => s.conversations[id])))
  useAgentStore(
    useShallow((s) =>
      Object.values(s.conversations).flatMap((chat) =>
        chat.delegationParentId && !chat.archivedAt ? [chat.delegationParentId] : [],
      ),
    ),
  )
  useAgentStore((s) => s.pendingConfirmations)
  useTabStore((s) => s.tabs)
  useUIStore((s) => s.sessionPins)
  const [verified, setVerified] = useState(new Map<string, ArchivedConversationInfo>())
  const [error, setError] = useState(false)
  const [preview, setPreview] = useState<ArchiveItem[]>()
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (busy || preview || !ids.length) return
    let cancelled = false
    const refresh = () => setTick((t) => t + 1)
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    void inspectArchives(scope, ids).then(
      (rows) => {
        if (cancelled) return
        setError(false)
        setVerified(rows)
      },
      () => {
        if (!cancelled) setError(true)
      },
    )
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [ids, scope, busy, preview, tick])
  const rows = preview ?? archivePreview(scope, verified)
  const count = rows.filter((r) => !r.reason).length
  const wait = Math.max(
    1,
    Math.ceil((Math.min(...rows.map((r) => r.archivedAt)) + archiveRetentionMs - Date.now()) / day),
  )
  const title = error
    ? '暂时无法核验项目会话，请稍后重试'
    : count
      ? '仅删除本项目归档超过 30 天的本地会话'
      : rows.some((r) => Date.now() - r.archivedAt > archiveRetentionMs)
        ? '超期会话均受保护，' + [...new Set(rows.map((r) => r.reason))].join('、')
        : `最早一条还差 ${wait} 天，归档超过 30 天后可删除`
  return (
    <>
      {(rows.length > 0 || (error && ids.length > 0)) && (
        <div className="archive-delete-strip" title={title}>
          <button type="button" disabled={busy || error || !count} onClick={() => setPreview(rows)}>
            删除 30 天前归档（{error ? '—' : count}）
          </button>
        </div>
      )}
      {preview && <DeleteDialog scope={scope} rows={preview} close={() => setPreview(undefined)} />}
    </>
  )
})

function DeleteDialog({
  scope,
  rows,
  close,
}: {
  scope: ArchiveScope
  rows: ArchiveItem[]
  close: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current!
    element.showModal?.()
    return () => element.close?.()
  }, [])
  const available = rows.filter((r) => !r.reason)
  const blocked = rows.filter((r) => r.reason)
  const [selected, setSelected] = useState(
    () => new Set(available.filter((r) => !r.open).map((r) => r.id)),
  )
  const [results, setResults] = useState<DeleteOutcome[]>()
  const [progress, setProgress] = useState<string>()
  const [error, setError] = useState<string>()
  const chosen = available.filter((r) => selected.has(r.id))
  const bytes = chosen.some((r) => r.bytes === null)
    ? null
    : chosen.reduce((sum, r) => sum + (r.bytes ?? 0), 0)
  const failed = results?.filter((r) => r.status === 'failed') ?? []
  const busy = progress !== undefined
  async function run(items: ArchiveItem[]) {
    if (!items.length || busy) return
    const update = (done: number) => setProgress(`正在删除 ${done} / ${items.length}…`)
    update(0)
    setError(undefined)
    try {
      const batch = await deleteArchivedSessions(scope, items, update)
      if (batch.stopped) return close()
      const previous = results?.filter((r) => r.status !== 'failed') ?? []
      const next = [...previous, ...batch.results]
      if (!previous.length && next.every((r) => r.status === 'deleted')) return close()
      setResults(next)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setProgress(undefined)
    }
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="codex-recovery-dialog archive-delete-dialog"
      aria-labelledby="archive-delete-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <h3 id="archive-delete-title">{results ? '会话删除结果' : '永久删除归档超过 30 天的会话'}</h3>
      <p>
        当前项目 <strong>{resolveLocalWorkspaceDisplayName(scope.ref.path)}</strong> ·
        仅本地会话，恢复后再次归档重新计时
      </p>
      {results ? (
        <>
          <p role="status">
            已删除 {results.filter((r) => r.status === 'deleted').length} · 已跳过{' '}
            {results.filter((r) => r.status === 'skipped').length} · 失败 {failed.length}
          </p>
          <ul>
            {results.map(({ item, status, reason }) => (
              <li key={item.id} className={status === 'failed' ? 'codex-recovery-failed' : ''}>
                <span>{item.title}</span>
                <small>
                  {status === 'deleted' ? '已删除' : status === 'failed' ? '失败' : '已跳过'}{' '}
                  {reason}
                </small>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <div className="archive-delete-summary">
            <span>
              已选 {chosen.length} / {available.length} 个会话 · 占用 {size(bytes)}（含 .bak 备份）
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                setSelected(
                  new Set(selected.size === available.length ? [] : available.map((r) => r.id)),
                )
              }
            >
              {selected.size === available.length ? '取消全选' : '全选'}
            </button>
          </div>
          <ul>
            {available.map((r) => (
              <li key={r.id}>
                <label>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={selected.has(r.id)}
                    onChange={() => {
                      const next = new Set(selected)
                      if (next.has(r.id)) next.delete(r.id)
                      else next.add(r.id)
                      setSelected(next)
                    }}
                  />
                  <span className="codex-recovery-title" title={r.title}>
                    {r.title}
                  </span>
                  <span className="codex-recovery-meta">{size(r.bytes)}</span>
                  <small>
                    归档于 {Math.floor((Date.now() - r.archivedAt) / day)} 天前 ·{' '}
                    {new Date(r.archivedAt).toLocaleDateString('sv-SE')} · {r.messages} 条消息
                    {r.open && ' · 标签页打开中'}
                  </small>
                </label>
              </li>
            ))}
          </ul>
          {!!blocked.length && (
            <details>
              <summary>已排除 {blocked.length} 个会话</summary>
              {blocked.map((r) => (
                <p key={r.id}>
                  {r.title} · {r.reason}
                </p>
              ))}
            </details>
          )}
          <p>
            <strong>此操作不可撤销。</strong>所选会话在 Studio
            内的消息和标注将永久删除，项目文件不受影响。关联的独立工作目录有未提交改动时会保留，未合并的分支也会保留。
          </p>
          <p>本机 Codex / Claude 自行保存的原始记录不会删除，之后仍可能在「导入会话」中看到。</p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="codex-recovery-actions">
        <button type="button" disabled={busy} onClick={close}>
          {results ? '关闭' : '取消'}
        </button>
        {(!results || !!failed.length) && (
          <button
            type="button"
            className="archive-delete-confirm"
            disabled={busy || !chosen.length}
            onClick={() => void run(results ? failed.map((r) => r.item) : chosen)}
          >
            {progress ?? (results ? '重试失败项' : `永久删除 ${chosen.length} 个会话`)}
          </button>
        )}
      </div>
    </dialog>,
    document.body,
  )
}
