import { useEffect, useState, useRef, useMemo, type DragEvent } from 'react'
import { cloudSize } from '@shared/cloud-storage'
import type { HostJob, ConflictPolicy } from '@shared/ipc/host-transfer'
import { TransferRow, TransferQueue } from '../../components/common/TransferQueue'
import { useHostEntries, useHostProjects, type HostEntry } from './host-entries'
import { openHostDialog, useHostsStore } from './hosts-store'
import { openHostTerminal } from './host-terminals'
import { HostDialog } from './HostDialog'
import {
  useTransfersView,
  browse,
  readFolder,
  selectFiles,
  transfer,
  parent,
  join,
  percent,
  busy,
  pending,
  type Side,
} from './transfer-view'
import './host-transfer.css'

const size = (n: number) => cloudSize(String(n))
const other = (side: Side) => (side === 'left' ? 'right' : 'left')
const labels: Record<HostJob['state'], string> = {
  blocked: '未开始',
  queued: '排队中',
  checking: '正在检查',
  running: '传输中',
  verifying: '正在核对完整性',
  done: '已完成 · 已核对一致',
  partial: '部分完成',
  conflict: '等待处理同名',
  changed: '已停止',
  interrupted: '已中断，可继续',
  cancelled: '已取消',
  cancelling: '正在取消',
  cleanup: '清理未完成',
  skipped: '已跳过',
}
function send(side: Side, names: string[], destination?: string) {
  const state = useTransfersView.getState()
  const from = state[side],
    to = state[other(side)]
  if (!from.folder || !to.folder || !names.length) return
  void transfer({
    action: 'copy',
    from: { host: from.host, path: from.folder.path },
    to: { host: to.host, path: destination ?? to.folder.path },
    names,
    targetSide: other(side),
  })
}

function Breadcrumbs({ path, go }: { path: string; go: (path: string) => void }) {
  const parts = path.split('/').filter(Boolean)
  const last = parts.pop()
  return (
    <div className="xfer-crumbs" title={path}>
      <button onClick={() => go('/')}>/</button>
      {parts.length > 0 && (
        <span>
          {parts.map((name, i) => (
            <button key={i} onClick={() => go('/' + parts.slice(0, i + 1).join('/'))}>
              {name}
              {i < parts.length - 1 ? ' /' : ''}
            </button>
          ))}
        </span>
      )}
      {last && (
        <strong>
          {parts.length ? ' / ' : ''}
          {last}
        </strong>
      )}
    </div>
  )
}
interface Drag {
  side: Side
  names: string[]
  path: string
  host: string
}
function Pane({
  side,
  hosts,
  drag,
  setDrag,
}: {
  side: Side
  hosts: HostEntry[]
  drag?: Drag
  setDrag: (d?: Drag) => void
}) {
  const pane = useTransfersView((s) => s[side])
  const target = useTransfersView((s) => s[other(side)])
  const recent = useTransfersView((s) => s.recent[pane.host])
  const { host, folder, selected, error, arrived, path } = pane
  const entry = hosts.find((e) => e.id === host)
  const ready = !!(entry?.ssh || entry?.local)
  const catalogReady = useHostsStore((s) => !!s.snapshot)
  const endpoint = entry?.ssh?.command ?? (entry?.local ? 'local' : undefined)
  const projects = useHostProjects(entry ?? { local: false })
  const [newName, create] = useState<string>()
  const [drop, hover] = useState<string>()
  const anchor = useRef(0)
  const files = useRef<HTMLDivElement>(null)
  const go = (p?: string) => browse(side, host, p)
  useEffect(() => {
    if (catalogReady && pane.endpoint && endpoint !== pane.endpoint) {
      browse(side, host)
      if (ready) void readFolder(side, undefined, endpoint)
    } else if (ready && !folder && !error && !pane.endpoint)
      void readFolder(side, undefined, endpoint)
  }, [ready, side, host, path, folder, error, endpoint, catalogReady, pane.endpoint])
  useEffect(() => {
    create(undefined)
    anchor.current = 0
    if (files.current) files.current.scrollTop = 0
    if (arrived) files.current?.querySelector('.arrived')?.scrollIntoView?.({ block: 'nearest' })
  }, [folder, arrived])
  const canDrop =
    drag && drag.side !== side && drag.host === target.host && drag.path === target.path && folder
  const dest = (event: DragEvent) =>
    (event.target as HTMLElement).closest<HTMLElement>('[data-folder]')?.dataset.folder ??
    folder?.path
  const items = useMemo(
    () =>
      folder?.entries
        .slice()
        .sort(
          (a, b) =>
            Number(b.kind === 'dir') - Number(a.kind === 'dir') || a.name.localeCompare(b.name),
        ),
    [folder],
  )
  const delivered = useMemo(() => {
    if (!arrived || !folder || !items) return
    const name = arrived.slice(arrived.lastIndexOf('/') + 1)
    if (items.some((f) => f.name === name)) return name
    return items.find((f) => f.name.normalize() === name.normalize())?.name
  }, [arrived, folder, items])
  function toggle(name: string, index: number, shift: boolean) {
    if (shift && items) {
      selectFiles(
        side,
        items
          .slice(Math.min(index, anchor.current), Math.max(index, anchor.current) + 1)
          .filter((f) => f.kind !== 'other')
          .map((f) => f.name),
      )
    } else {
      anchor.current = index
      selectFiles(
        side,
        selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name],
      )
    }
  }
  return (
    <section className={'xfer-pane' + (drop && canDrop ? ' dropping' : '')}>
      <div className="xfer-bar">
        <select
          aria-label={side === 'left' ? '左栏主机' : '右栏主机'}
          value={host}
          onChange={(e) => browse(side, e.target.value)}
        >
          <option value="" disabled>
            选择主机…
          </option>
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>
              {h.name}
              {!h.ssh && !h.local ? '（需补充 SSH 登录）' : ''}
            </option>
          ))}
        </select>
        {folder && <small>剩 {size(folder.free)}</small>}
      </div>
      {ready && path && (
        <div className="xfer-bar">
          <button
            className="hosts-icon"
            title="返回上一级"
            disabled={path === '/'}
            onClick={() => go(parent(path))}
          >
            ↑
          </button>
          <Breadcrumbs path={path} go={go} />
          <select
            aria-label="快捷目录"
            className="xfer-quick"
            value=""
            onChange={(e) => go(e.target.value === '~' ? undefined : e.target.value)}
          >
            <option disabled value="">
              快捷跳转…
            </option>
            {projects.map((p) => (
              <option key={p.path} value={p.path}>
                {p.open ? '已打开' : '最近项目'} · {p.name}
              </option>
            ))}
            {entry?.ssh && !entry.codexhost && (
              <option disabled>未关联远程项目（可到编辑主机关联）</option>
            )}
            <option value="~">主目录 (~)</option>
            {folder &&
              [
                ['Desktop', '桌面'],
                ['Documents', '文稿'],
                ['Downloads', '下载'],
              ].map(([dir, label]) => (
                <option key={dir} value={join(folder.home, dir)}>
                  {label}
                </option>
              ))}
            <option value="/Volumes">外置盘 (/Volumes)</option>
            {recent?.map((p) => (
              <option key={p} value={p}>
                最近访问 · {p}
              </option>
            ))}
          </select>
        </div>
      )}
      {folder && (
        <>
          <div className="xfer-bar">
            <button
              className="hosts-btn primary"
              disabled={!selected.length || !target.folder}
              onClick={() => send(side, selected)}
            >
              {side === 'left' ? '复制到右栏 →' : '← 复制到左栏'}
            </button>
            {!!selected.length && <small>已选 {selected.length} 项</small>}
            <button className="hosts-btn" style={{ marginLeft: 'auto' }} onClick={() => create('')}>
              + 文件夹
            </button>
            <button title="刷新" className="hosts-icon" onClick={() => go(path)}>
              ↻
            </button>
          </div>
          {newName !== undefined && (
            <form
              className="xfer-bar"
              onSubmit={(e) => {
                e.preventDefault()
                void readFolder(side, newName)
                create(undefined)
              }}
            >
              <input
                autoFocus
                placeholder="输入新文件夹名…"
                value={newName}
                onChange={(e) => create(e.target.value)}
              />
              <button className="hosts-btn primary" disabled={!newName}>
                创建
              </button>
              <button type="button" className="hosts-btn" onClick={() => create(undefined)}>
                取消
              </button>
            </form>
          )}
          <div
            className="xfer-files"
            ref={files}
            onDragOver={(e) => {
              if (!canDrop) return
              e.preventDefault()
              e.dataTransfer.dropEffect = 'copy'
              hover(dest(e))
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hover(undefined)
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (canDrop) send(drag.side, drag.names, dest(e))
              setDrag()
              hover(undefined)
            }}
          >
            {items?.length === 0 && <div className="xfer-note">空文件夹</div>}
            {items?.map((f, i) => {
              const full = join(folder.path, f.name)
              const dir = f.kind === 'dir',
                disabled = f.kind === 'other'
              const checked = selected.includes(f.name)
              return (
                <div
                  key={f.name}
                  className={
                    'xfer-file' +
                    (checked ? ' selected' : '') +
                    (delivered === f.name ? ' arrived' : '') +
                    (canDrop && drop === full ? ' over' : '')
                  }
                  data-folder={dir ? full : undefined}
                  draggable={!disabled}
                  title={disabled ? '符号链接和特殊文件不复制' : f.name}
                  onDragStart={(e) => {
                    const names = checked ? selected : [f.name]
                    e.dataTransfer.effectAllowed = 'copy'
                    e.dataTransfer.setData('application/x-studio-transfer', side)
                    setDrag({ side, names, host, path: folder.path })
                  }}
                  onDragEnd={() => setDrag()}
                  onClick={(e) => {
                    if (!disabled) toggle(f.name, i, e.shiftKey)
                  }}
                  onDoubleClick={() => {
                    if (dir) go(full)
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={'选中 ' + f.name}
                    checked={checked}
                    disabled={disabled}
                    readOnly
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && dir) go(full)
                    }}
                  />
                  <span>{dir ? '📁' : disabled ? '↗' : /\.mp4$/i.test(f.name) ? '🎬' : '📄'}</span>
                  <span className="xfer-name">{f.name}</span>
                  {delivered === f.name && <small>已送达</small>}
                  <small>{dir ? '文件夹' : disabled ? '不复制' : size(f.size)}</small>
                </div>
              )
            })}
          </div>
          {canDrop && drop && (
            <div className="xfer-drop">
              复制 {drag.names[0]} 等 {drag.names.length} 项<br />到 {entry?.name} · {drop}
            </div>
          )}
        </>
      )}
      {!folder && (
        <div className="xfer-note">
          {!host ? (
            '请选择主机'
          ) : !entry ? (
            '主机未加载或已移除'
          ) : !ready ? (
            <>
              <p>这台主机仅通过 CodexHost 配对，文件互传需要 SSH 登录。</p>
              <button
                className="hosts-btn primary"
                onClick={() =>
                  openHostDialog({
                    kind: 'add',
                    name: entry.name,
                    links: { codexhost: entry.codexhost?.machine.id },
                    transferSide: side,
                  })
                }
              >
                补充 SSH 登录
              </button>
            </>
          ) : error ? (
            <>
              <p>{error.message}</p>
              {error.code === 'auth' && (
                <button
                  className="hosts-btn"
                  onClick={() => openHostDialog({ kind: 'setup-passwordless', id: host })}
                >
                  配置免密
                </button>
              )}
              {['fingerprint', 'changedKey'].includes(error.code) && (
                <button
                  className="hosts-btn"
                  onClick={() =>
                    void openHostTerminal(host, entry.name).catch(() =>
                      useTransfersView.setState({ message: '打开 SSH 终端失败' }),
                    )
                  }
                >
                  打开 SSH 终端
                </button>
              )}
              <button className="hosts-btn primary" onClick={() => go(path)}>
                重新读取
              </button>
            </>
          ) : (
            '正在读取…'
          )}
        </div>
      )}
    </section>
  )
}

function Conflict({ job, name }: { job: HostJob; name: string }) {
  const [all, set] = useState(false)
  const conflict = job.conflict!
  const resolve = (policy: ConflictPolicy) =>
    void transfer({ action: 'resolve', id: job.id, policy, all, conflict: conflict.id })
  return (
    <HostDialog
      title="目标目录已有同名文件"
      close={() => void transfer({ action: 'cancel', id: job.id })}
      footer={
        <>
          <label style={{ marginRight: 'auto' }}>
            <input type="checkbox" checked={all} onChange={(e) => set(e.target.checked)} />{' '}
            后续同名都这样处理
          </label>
          <button className="hosts-btn" onClick={() => resolve('skip')}>
            跳过
          </button>
          <button
            className="hosts-btn"
            disabled={!conflict.canOverwrite}
            onClick={() => resolve('overwrite')}
          >
            覆盖
          </button>
          <button className="hosts-btn primary" onClick={() => resolve('keep')}>
            保留两份
          </button>
        </>
      }
    >
      <div style={{ overflowWrap: 'anywhere' }}>
        <p>
          {name} · {parent(conflict.path)}
        </p>
        <b style={{ whiteSpace: 'pre-wrap' }}>
          {conflict.path.split('/').pop()} · {size(conflict.size)}
        </b>
        <p>源文件始终保留。覆盖同名文件夹时合并目录，保留其他文件。</p>
      </div>
    </HostDialog>
  )
}
export function HostTransferPage() {
  const hosts = useHostEntries().filter(
    (h) => !h.android && !h.cloud && (h.local || h.ssh || h.codexhost),
  )
  const title = (host: string) => hosts.find((h) => h.id === host)?.name ?? '未知主机'
  const jobs = useTransfersView((s) => s.jobs)
  const message = useTransfersView((s) => s.message)
  const [drag, setDrag] = useState<Drag>()
  const conflict = jobs.find((j) => j.conflict)
  const count = jobs.filter(busy).length
  const interrupted = jobs.filter((j) => j.state === 'interrupted').length
  return (
    <main className="hosts-transfer">
      <div className="xfer-columns">
        {(['left', 'right'] as const).map((side) => (
          <Pane key={side} side={side} hosts={hosts} drag={drag} setDrag={setDrag} />
        ))}
      </div>
      <TransferQueue
        title={
          <>
            传输列表
            {count > 0
              ? ' · ' + count + ' 项进行中'
              : interrupted
                ? ' · ' + interrupted + ' 项已中断'
                : ''}
            <span>
              {count
                ? '传输经过本机，合盖或退出可能中断'
                : '适合传少量小文件，大文件或大量文件暂不建议'}
            </span>
          </>
        }
      >
        {message && <p role="alert">{message}</p>}
        {!jobs.length && (
          <div className="xfer-note">
            选中一栏的文件或文件夹，拖到另一栏即可开始复制，不删除源文件
          </div>
        )}
        {[...jobs]
          .sort((a, b) => Number(pending(b)) - Number(pending(a)))
          .map((j) => (
            <TransferRow
              key={j.id}
              name={j.name}
              total={j.total || 1}
              offset={j.total ? j.offset : percent(j) / 100}
              status={
                <>
                  <small>
                    {title(j.from)} → {title(j.to)}
                  </small>
                  <span>{labels[j.state]}</span>
                </>
              }
              actions={
                <>
                  {(j.state === 'done' || j.state === 'partial') && (
                    <button
                      className="hosts-btn primary"
                      onClick={() => browse(j.side, j.to, parent(j.destination), j.destination)}
                    >
                      定位文件
                    </button>
                  )}
                  {(j.state === 'interrupted' || j.state === 'blocked') && (
                    <button
                      className="hosts-btn primary"
                      onClick={() => void transfer({ action: 'resume', id: j.id })}
                    >
                      {j.state === 'blocked' ? '重试' : '继续'}
                    </button>
                  )}
                  {j.state === 'changed' && (
                    <button
                      className="hosts-btn primary"
                      onClick={() => void transfer({ action: 'restart', id: j.id })}
                    >
                      重新复制
                    </button>
                  )}
                  {pending(j) && j.state !== 'cancelling' && (
                    <button
                      className="hosts-btn"
                      onClick={() => void transfer({ action: 'cancel', id: j.id })}
                    >
                      {j.state === 'cleanup'
                        ? '重试清理'
                        : j.state === 'changed'
                          ? '取消并清理临时文件'
                          : '取消'}
                    </button>
                  )}
                </>
              }
            >
              <small>
                {size(j.offset)} / {size(j.total)} ({percent(j)}%)
                {j.state === 'running' && j.speed > 0 ? ' · ' + size(j.speed) + '/s' : ''}{' '}
                {j.message}
              </small>
            </TransferRow>
          ))}
      </TransferQueue>
      {conflict && (
        <Conflict key={conflict.conflict!.id} job={conflict} name={title(conflict.to)} />
      )}
    </main>
  )
}
