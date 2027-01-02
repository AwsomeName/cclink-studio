import { TransferRow, TransferQueue } from '../../components/common/TransferQueue'
import { spaceDetail } from './DownloadFile'
import { useEffect, useState } from 'react'
import {
  busyTransfer,
  cloudSize,
  transferPageSize,
  type TransferItem,
  type Transfer,
} from '@shared/cloud-storage'
import { useDriveStatus, useTransfers } from './cloud-storage-store'

const labels: Record<Transfer['state'], string> = {
  queued: '已排队',
  preparing: '准备中',
  running: '传输中',
  trash_pending: '正在核实废纸篓结果',
  verifying: '正在核验',
  blocked: '已阻止',
  quota_paused: '配额暂停',
  retry_wait: '等待重试',
  paused: '已暂停',
  needs_verification: '待核验',
  skipped: '已跳过',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
}
function ItemList({ job }: { job: Transfer }) {
  const [start, page] = useState<number>()
  const [items, show] = useState<TransferItem[]>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (start === undefined) return
    let active = true
    fail(false)
    void window.cclinkStudio.cloudStorage
      .query({ action: 'transfers', taskId: job.taskId, itemOffset: start })
      .then((r) => {
        if (active) {
          if (r.ok && r.entries) show(r.entries)
          else fail(true)
        }
      })
      .catch(() => {
        if (active) fail(true)
      })
    return () => {
      active = false
    }
  }, [job.taskId, start, job.state, job.items?.verified, job.items?.failed, job.items?.skipped])
  const go = (n?: number) => {
    show(undefined)
    page(n)
  }
  return (
    <div>
      <button onClick={() => go(start === undefined ? 0 : undefined)}>
        {start === undefined ? '查看目录清单' : '收起清单'}
      </button>
      {start !== undefined && (
        <>
          <button disabled={!start} onClick={() => go(start - transferPageSize)}>
            上一页
          </button>
          <button
            disabled={start + transferPageSize >= job.items!.total}
            onClick={() => go(start + transferPageSize)}
          >
            下一页
          </button>
          {failed ? (
            <small>无法读取清单，请重新打开</small>
          ) : (
            items?.map((item) => (
              <small key={item.path}>
                {
                  { verified: '已核', skipped: '跳过', failed: '失败', pending: '待处理' }[
                    item.state
                  ]
                }{' '}
                · {item.path || '.'}
                {item.directory ? '/' : ' · ' + cloudSize(item.size)}{' '}
                {item.fileId && ' · Drive ' + item.fileId}{' '}
                {item.sha256 && ' · SHA-256 ' + item.sha256}
              </small>
            ))
          )}
        </>
      )}
    </div>
  )
}
export function TransferPanel({ root }: { root: string }) {
  const status = useDriveStatus()
  const tasks = useTransfers()
  const [message, report] = useState('')
  async function control(t: Transfer, operation: 'pause' | 'resume' | 'cancel') {
    if (!status) return
    report('')
    try {
      const r = await window.cclinkStudio.cloudStorage.command({
        action: 'control',
        taskId: t.taskId,
        operation,
        workspacePath: root,
        connectionId: 'default',
        revision: status.revision,
      })
      if (!r.ok) report(r.safeMessage)
    } catch {
      report('任务已变化，请刷新')
    }
  }
  if (!tasks.length) return null
  return (
    <TransferQueue title={<>传输队列 · {status?.activeCount} 项进行中</>}>
      {message && <p role="alert">{message}</p>}
      {tasks.map((t) => (
        <TransferRow
          key={t.taskId}
          name={
            <>
              {t.direction === 'upload' ? '↑' : '↓'} {t.name}
            </>
          }
          offset={Number(t.offset)}
          total={Number(t.size)}
          status={
            <>
              {' '}
              {labels[t.state]} · {cloudSize(t.offset)} / {cloudSize(t.size)}
              {t.verified && ' · 摘要一致'}
              {t.remoteWrite && !t.verified && ' · 云端已写入'}
              {t.message ??
                (t.reason === 'user'
                  ? ''
                  : t.reason === 'connection_changed'
                    ? '连接已变化，请核对账号后续传'
                    : t.reason === 'disabled'
                      ? 'Agent 工具已停用'
                      : t.reason)}
              {t.reason === 'offline' && ' · 网络恢复后请点断点续传'}
              {t.candidates?.map((f) => (
                <small key={f.id}>
                  {f.name} · {f.id}
                </small>
              ))}
              {t.observedFreeBytes && ' · 当前可用 ' + cloudSize(t.observedFreeBytes)}
              {t.moveToTrash && t.localTrash === 'retained' && ' · 本机保留'}
              {spaceDetail(t.space)}
              {t.residue && <small>临时路径 · {t.residue}</small>}
              {t.retryAt && ' · ' + new Date(t.retryAt).toLocaleString()}
              {t.restarted && ' · 重传 ' + cloudSize(t.restarted)}
            </>
          }
          actions={
            <>
              {' '}
              {t.reason !== 'trash_uncertain' &&
                !['trash_pending', 'done', 'skipped', 'failed', 'cancelled'].includes(t.state) && (
                  <>
                    <button onClick={() => void control(t, busyTransfer(t) ? 'pause' : 'resume')}>
                      {busyTransfer(t)
                        ? '暂停'
                        : t.state === 'needs_verification'
                          ? '重新核验'
                          : '断点续传'}
                    </button>
                    <button onClick={() => void control(t, 'cancel')}>取消</button>
                  </>
                )}
            </>
          }
          detail={
            <>
              {t.localPath} · Drive {t.fileId ?? t.folderId} · {t.taskId}{' '}
              {t.sha256 && ' · SHA-256 ' + t.sha256} {t.md5 && ' · MD5 ' + t.md5}
            </>
          }
        >
          {t.items && (
            <small>
              {t.folderMode === 'archive' ? '归档' : '原目录'} · 已核 {t.items.verified} · 失败{' '}
              {t.items.failed} · 跳过 {t.items.skipped} · 待处理{' '}
              {t.items.total - t.items.verified - t.items.failed - t.items.skipped}{' '}
              {t.items.current}
            </small>
          )}
          {t.items && <ItemList job={t} />}
        </TransferRow>
      ))}
    </TransferQueue>
  )
}
