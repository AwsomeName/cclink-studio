import { CapabilityMore } from './CapabilityHome'
import { chooseHome } from './custom-capability-store'
import { useChangeView } from '../remote-session/project-change'
import { sameWorkspaceIdentity, type ProjectRef } from '@shared/workspace-ref'
import { openRemoteFile } from '../cclink-remote/remote-file-navigation'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CapabilityDetailDto, CapabilitySnapshotDto } from '@shared/ipc/custom-capability'
import type { Tab } from '../../types'
import { useTabStore, useUIStore } from '../../stores'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useCapabilitySlot } from './use-capability-slot'
import {
  runCapabilityAction,
  refreshCapabilityList,
  previewSnapshot,
  closeDialog,
  dismiss,
  refresh,
  showDialog,
  showMode,
  useCapabilities,
  type DialogAction,
} from './custom-capability-store'
import './custom-capability.css'

export function CapabilityMain({ tab }: { tab: Tab }) {
  const id = tab.capabilityId ?? ''
  const root = useCapabilities((s) => s.root)
  const page = useCapabilities((s) => s.pages[id])
  const { detail, view, notice } = page ?? {}
  const canUseAgent = useCapabilities((s) => s.canUseAgent)
  const remote = root?.kind === 'remote'
  const enabled =
    view?.main === 'ready' &&
    (remote ||
      detail?.status === 'ready' ||
      detail?.status === 'changed' ||
      !!detail?.designRunning)
  const focused = useTabStore((s) => s.activeTabId === tab.id)
  const ref = useCapabilitySlot(id, 'main', enabled && focused)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!root || !tab.workspaceRef || !sameWorkspaceIdentity(tab.workspaceRef, root))
    return <p>请先打开对应项目</p>
  if (!detail)
    return (
      <div className="cc-panel">
        {notice || '正在读取能力…'}
        {notice && <button onClick={() => void refresh(id)}>重新加载</button>}
      </div>
    )
  const input = { workspaceRef: root, id, expectedHash: detail.hash }
  const handle = async (action: 'trust' | 'restore') => {
    const current = captureWorkbenchIntent()
    setBusy(true)
    setError('')
    try {
      await window.cclinkStudio.customCapability[action](input)
      if (current.workspaceCurrent() && view?.preview) await previewSnapshot(id)
      if (current.workspaceCurrent()) await refresh(id)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const fault = view?.error
  const blocked = detail.status !== 'ready' && (remote || !enabled || !detail.designRunning)
  const trustable = ['changed', 'untrusted'].includes(detail.status)
  const recover = async (snapshotId: string) => {
    if (root.kind !== 'remote') return
    try {
      await runCapabilityAction(root, {
        type: 'restore',
        id,
        snapshotId,
        expectedHash: detail.hash,
      })
    } catch (e) {
      setError(String(e))
    }
  }
  const restore = remote ? (
    <button onClick={() => showDialog(id, 'snapshots')}>查看快照</button>
  ) : (
    <button
      disabled={detail.designRunning || busy}
      onClick={() => (detail.canRestore ? void handle('restore') : showDialog(id, 'snapshots'))}
    >
      {detail.canRestore ? '一键恢复上一版' : '选择恢复快照'}
    </button>
  )
  return (
    <section className="cc-main cc-panel">
      <header className="cc-row">
        <strong>{detail.name}</strong>
        <small>
          {detail.designRunning
            ? '定制中…'
            : detail.status === 'ready'
              ? '已信任'
              : enabled
                ? '旧版运行中'
                : '未运行'}
        </small>
        {remote ? (
          <>
            <small>页面只读</small>
            <button onClick={() => showDialog(id, 'snapshots')}>快照与恢复</button>
            <button
              disabled={!canUseAgent || !!view?.preview}
              onClick={() => showDialog(id, 'rename')}
            >
              改名
            </button>
            <button
              disabled={!canUseAgent || !!view?.preview}
              onClick={() => showDialog(id, 'remove')}
            >
              删除能力
            </button>
            <button onClick={() => void refresh(id)}>刷新</button>
          </>
        ) : (
          <button onClick={() => showDialog(id, 'snapshots')}>快照 v{detail.version} · 回滚</button>
        )}
        <button onClick={() => showDialog(id, 'source')}>查看源码</button>
        {!fault && detail.status === 'ready' && (
          <button onClick={() => showDialog(id, 'data')}>查看原始数据</button>
        )}
        <CapabilityMore id={id} surface="page" />
      </header>
      {view?.preview && (
        <div className="cc-notice">
          仅本机预览，远端未改变
          <button onClick={() => void previewSnapshot(id).catch((e) => setError(String(e)))}>
            返回当前版
          </button>
          <button disabled={!canUseAgent} onClick={() => void recover(view.preview!)}>
            恢复远端
          </button>
        </div>
      )}
      {view?.offlineAsOf && (
        <div className="cc-notice">
          离线，内容截至 {new Date(view.offlineAsOf).toLocaleString()}
        </div>
      )}
      {(notice || error) && (
        <div role="alert" className="cc-notice">
          {error || notice}
          <button
            onClick={() => {
              setError('')
              dismiss(id)
            }}
          >
            关闭
          </button>
        </div>
      )}
      {fault && (
        <div className="cc-notice" role="alert">
          <b>{fault.slot === 'main' ? '中栏' : '左栏'}页面出错</b>
          <p>{fault.message}</p>
          {restore}
          <button
            onClick={() =>
              void showMode(id, 'design', {
                draft:
                  '请修复以下能力页面错误（项目资料）：\n' +
                  [fault.slot, fault.message, fault.stack].filter(Boolean).join('\n'),
              })
            }
          >
            发给定制 Agent 修复
          </button>
          <button onClick={() => showDialog(id, 'data')}>查看原始数据</button>
        </div>
      )}
      {blocked ? (
        <div
          className="cc-trust"
          style={enabled ? { maxHeight: '45%', margin: '0 auto' } : undefined}
        >
          <TrustScope root={root} detail={detail} enabled={enabled} />
          <div className="cc-actions">
            <button onClick={() => showDialog(id, 'source')}>查看源码</button>
            <button onClick={() => useTabStore.getState().closeTab(tab.id)}>暂不运行</button>
            {detail.canRestore && restore}
            {trustable && (
              <button
                className="cc-primary"
                disabled={busy || detail.designRunning}
                onClick={() => void handle('trust')}
              >
                {enabled ? '信任并更新' : '信任并运行此版本'}
              </button>
            )}
          </div>
        </div>
      ) : null}
      {enabled ? (
        <div ref={ref} className="cc-slot" />
      ) : blocked ? null : (
        <p>{fault ? '页面已停止' : '正在加载隔离页面…'}</p>
      )}
    </section>
  )
}

function TrustScope({
  root,
  detail,
  enabled,
}: {
  root: ProjectRef
  detail: CapabilityDetailDto
  enabled: boolean
}) {
  const remote = root.kind === 'remote'
  const trustable = ['untrusted', 'changed'].includes(detail.status)
  return (
    <>
      {' '}
      <h3>
        {detail.status === 'changed'
          ? '能力文件已变化'
          : trustable
            ? '信任此项目中的能力？'
            : detail.reason || '定义不可用'}
      </h3>
      <p>项目 · {root.path}</p>
      <p>
        {detail.name} · {detail.hasSidebar ? '自定义左栏' : '默认左栏'}
      </p>
      <p>
        {enabled ? '当前继续显示已信任的旧版，确认后才运行新版。' : '确认前不会执行页面脚本。'}
        请检查来源、数据范围和变更内容。
      </p>
      <details>
        <summary>全部文件（{detail.files.length}）</summary>
        {detail.files.map((path) => (
          <div key={path}>{path}</div>
        ))}
      </details>
      <h4>数据范围</h4>
      {detail.data.map((rule) => (
        <div key={rule.path}>
          {remote || rule.access === 'read' ? '只读' : '读写'} · {rule.path}
        </div>
      ))}
      {!detail.data.length && '未声明数据文件'}
      <h4>文件变化</h4>
      {detail.changes?.map((change) => (
        <div key={change.path}>
          {{ added: '新增', changed: '修改', removed: '移除' }[change.kind]} · {change.path}
        </div>
      ))}
      <p>可打开项目文件（新标签{remote ? '，只读' : ''}）</p>
    </>
  )
}

function HomeTrust({
  root,
  detail,
  stay,
}: {
  root: ProjectRef
  detail: CapabilityDetailDto
  stay: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const busy = useCapabilities((s) => s.savingHome)
  const cancel = () => {
    if (!busy) useCapabilities.setState({ choosing: undefined })
  }
  useFloatingSurfaceRegistration(true)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return createPortal(
    <dialog
      className="cap-create cc-dialog cc-panel"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        cancel()
      }}
    >
      <div className="cc-trust">
        <TrustScope root={root} detail={detail} enabled={false} />
        <div className="cc-actions">
          <button onClick={() => showDialog(detail.id, 'source')}>查看源码</button>
          <button disabled={busy} onClick={cancel}>
            取消
          </button>
          <button
            disabled={busy}
            className="cc-primary"
            onClick={() => void chooseHome(detail.id, stay, detail)}
          >
            信任并设为首页
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  )
}

export function CapabilityDialog() {
  const { root, dialog, choosing } = useCapabilities()
  const { view, resume, end, reveal } = useChangeView(
    root?.kind === 'remote' ? root : undefined,
    'capability',
    refreshCapabilityList,
  )
  if (!root) return null
  if (!dialog && choosing) return <HomeTrust root={root} {...choosing} />
  if (!dialog)
    return view ? (
      <div className="cc-operation cc-panel" role="status">
        {view.message}
        {reveal && <button onClick={reveal}>查看会话</button>}
        {!view.busy && view.marker && <button onClick={() => void resume()}>重新核对</button>}
        {!view.busy && (
          <button onClick={() => void end()}>{view.marker ? '结束核对' : '关闭'}</button>
        )}
      </div>
    ) : null
  return <Dialog key={dialog.id + dialog.action} root={root} {...dialog} />
}
function Dialog({ root, id, action }: { root: ProjectRef; id: string; action: DialogAction }) {
  const isHome = useCapabilities((s) => s.homeId === id)
  const api = window.cclinkStudio.customCapability
  const ref = useRef<HTMLDialogElement>(null)
  const [detail, setDetail] = useState<CapabilityDetailDto>()
  const [name, setName] = useState('')
  const [files, setFiles] = useState<string[]>([])
  const [snapshots, setSnapshots] = useState<CapabilitySnapshotDto[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useFloatingSurfaceRegistration(true)
  useEffect(() => {
    let live = true
    const dlg = ref.current!
    dlg.showModal()
    const input = { workspaceRef: root, id }
    void api
      .open(input)
      .then(async (item) => {
        if (!live) return
        setDetail(item)
        setName(item.name)
        if (action === 'snapshots') setSnapshots(await api.snapshots(input))
        if (action === 'source')
          setFiles(item.files.map((path) => item.definitionPath + '/' + path))
        if (action === 'data') setFiles((await api.dataFiles(input)).map((file) => file.path))
      })
      .catch((e) => setError(String(e)))
    return () => {
      live = false
      dlg.close()
    }
  }, [root, id, action, api])
  async function submit(snapshotId?: string) {
    if (busy || !detail) return
    const intent = captureWorkbenchIntent()
    const input = { workspaceRef: root, id, expectedHash: detail.hash }
    setBusy(true)
    try {
      if (root.kind === 'remote') {
        const base = { id, expectedHash: detail.hash }
        await runCapabilityAction(
          root,
          action === 'rename'
            ? { type: 'rename', ...base, name }
            : action === 'remove'
              ? { type: 'remove', ...base }
              : { type: 'restore', ...base, snapshotId: snapshotId! },
          closeDialog,
        )
      } else if (action === 'rename') await api.rename({ ...input, name })
      else if (action === 'remove') await api.remove(input)
      else if (action === 'snapshots') await api.restore({ ...input, snapshotId })
      if (!intent.workspaceCurrent()) return
      if (action === 'remove') {
        const tabs = useTabStore.getState()
        const tab = tabs.tabs.find(
          (t) =>
            t.capabilityId === id &&
            !!t.workspaceRef &&
            sameWorkspaceIdentity(t.workspaceRef, root),
        )
        if (tab) tabs.closeTab(tab.id)
        useUIStore.getState().pinCapability(detail.identity, false)
      }
      if (root.kind === 'local') closeDialog()
    } catch (e) {
      setBusy(false)
      setError(String(e))
    }
  }
  return createPortal(
    <dialog
      className="cap-create cc-dialog"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) closeDialog()
      }}
    >
      <header>
        <strong>
          {
            {
              rename: '重命名能力',
              remove: '删除能力',
              snapshots: '恢复快照',
              source: '能力源码',
              data: '原始数据',
            }[action]
          }
        </strong>
        <button disabled={busy} onClick={closeDialog}>
          关闭
        </button>
      </header>
      <div className="cap-fields">
        {action === 'rename' && (
          <label>
            能力名称
            <input
              autoFocus
              maxLength={40}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        {action === 'remove' && (
          <p>
            {root.kind === 'remote' ? (
              '由远端定制会话删除能力定义目录，保留业务数据。'
            ) : (
              <>将「{detail?.name}」的定义目录移到废纸篓。业务数据和会话保留。</>
            )}
            {isHome && <strong>此能力是当前项目首页，删除后将清除首页设置并恢复默认首页。</strong>}
          </p>
        )}
        {action === 'snapshots' && (
          <>
            <small>恢复前会备份当前定义。只恢复界面和说明，不改业务文件。</small>
            {snapshots.map((s) => (
              <div key={s.snapshotId}>
                {root.kind === 'remote' && s.health === 'ready' && detail?.hash !== s.hash && (
                  <button
                    onClick={() =>
                      void previewSnapshot(id, s.snapshotId)
                        .then(closeDialog)
                        .catch((e) => setError(String(e)))
                    }
                  >
                    在本机查看上一版 · v{s.version}
                  </button>
                )}
                <button
                  disabled={
                    busy ||
                    detail?.designRunning ||
                    detail?.hash === s.hash ||
                    (root.kind === 'remote' && s.health !== 'ready')
                  }
                  onClick={() => void submit(s.snapshotId)}
                >
                  {root.kind === 'remote' ? '恢复远端' : '恢复'} v{s.version} ·{' '}
                  {new Date(s.time).toLocaleString()} ·{' '}
                  {{ ready: '可运行', unknown: '未验证', error: '出错' }[s.health]}
                </button>
              </div>
            ))}
            {!snapshots.length && '暂无快照'}
          </>
        )}
        {files.map((path) => (
          <button
            key={path}
            onClick={() => {
              if (root.kind === 'remote') {
                if (openRemoteFile(root, path)) closeDialog()
                else setError('远程文件不可用')
                return
              }
              closeDialog()
              useTabStore.getState().openTab({
                type: 'editor',
                title: path.split('/').pop()!,
                filePath: root.path + '/' + path,
                icon: '◇',
              })
            }}
          >
            {path}
          </button>
        ))}
        {action === 'data' && !files.length && !error && '暂无数据文件'}
        {error && <div role="alert">{error}</div>}
      </div>
      {(action === 'rename' || action === 'remove') && (
        <footer>
          <button onClick={closeDialog} disabled={busy}>
            取消
          </button>
          <button
            type="submit"
            disabled={busy || !name.trim() || detail?.designRunning}
            onClick={() => void submit()}
          >
            {action === 'remove' ? '确认删除' : '保存'}
          </button>
        </footer>
      )}
    </dialog>,
    document.body,
  )
}
