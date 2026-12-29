import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { CapabilityDetailDto, CapabilitySnapshotDto } from '@shared/ipc/custom-capability'
import type { Tab } from '../../types'
import { useTabStore, useUIStore } from '../../stores'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useCapabilitySlot } from './use-capability-slot'
import {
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
  const enabled = view?.main === 'ready' && (detail?.status === 'ready' || !!detail?.designRunning)
  const ref = useCapabilitySlot(id, 'main', enabled)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!root || tab.workspaceRef?.kind !== 'local' || tab.workspaceRef.path !== root)
    return <p>自定义能力仅限本地项目</p>
  if (!detail)
    return (
      <div className="cc-panel">
        {notice || '正在读取能力…'}
        {notice && <button onClick={() => void refresh(id)}>重新加载</button>}
      </div>
    )
  const input = { workspacePath: root, id, expectedHash: detail.hash }
  const handle = async (action: 'trust' | 'restore') => {
    const current = captureWorkbenchIntent()
    setBusy(true)
    setError('')
    try {
      await window.cclinkStudio.customCapability[action](input)
      if (current.workspaceCurrent()) await refresh(id)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const fault = view?.error
  const blocked = detail.status !== 'ready' && !enabled
  const trustable = ['changed', 'untrusted'].includes(detail.status)
  const restore = (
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
          {detail.designRunning ? '定制中…' : detail.status === 'ready' ? '已信任' : '未运行'}
        </small>
        <button onClick={() => showDialog(id, 'snapshots')}>快照 v{detail.version} · 回滚</button>
        <button onClick={() => showDialog(id, 'source')}>查看源码</button>
        {!fault && detail.status === 'ready' && (
          <button onClick={() => showDialog(id, 'data')}>查看原始数据</button>
        )}
      </header>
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
        <div className="cc-trust">
          <h3>
            {detail.status === 'changed'
              ? '能力文件已变化'
              : trustable
                ? '信任此项目中的能力？'
                : detail.reason || '定义不可用'}
          </h3>
          <p>项目 · {root}</p>
          <p>
            {detail.name} · {detail.hasSidebar ? '自定义左栏' : '默认左栏'}
          </p>
          <p>确认前不会执行页面脚本。请检查来源、数据范围和变更内容。</p>
          <details>
            <summary>全部文件（{detail.files.length}）</summary>
            {detail.files.map((path) => (
              <div key={path}>{path}</div>
            ))}
          </details>
          <h4>数据范围</h4>
          {detail.data.map((rule) => (
            <div key={rule.path}>
              {rule.access === 'read' ? '只读' : '读写'} · {rule.path}
            </div>
          ))}
          {!detail.data.length && '未声明数据文件'}
          <h4>文件变化</h4>
          {detail.changes?.map((change) => (
            <div key={change.path}>
              {{ added: '新增', changed: '修改', removed: '移除' }[change.kind]} · {change.path}
            </div>
          ))}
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
                信任并运行此版本
              </button>
            )}
          </div>
        </div>
      ) : enabled ? (
        <div ref={ref} className="cc-slot" />
      ) : (
        <p>{fault ? '页面已停止' : '正在加载隔离页面…'}</p>
      )}
    </section>
  )
}

export function CapabilityDialog() {
  const { root, dialog } = useCapabilities()
  if (!root || !dialog) return null
  return <Dialog key={dialog.id + dialog.action} root={root} {...dialog} />
}
function Dialog({ root, id, action }: { root: string; id: string; action: DialogAction }) {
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
    const input = { workspacePath: root, id }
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
    const input = { workspacePath: root, id, expectedHash: detail.hash }
    setBusy(true)
    try {
      if (action === 'rename') await api.rename({ ...input, name })
      if (action === 'remove') await api.remove(input)
      if (action === 'snapshots') await api.restore({ ...input, snapshotId })
      if (!intent.workspaceCurrent()) return
      if (action === 'remove') {
        const tabs = useTabStore.getState()
        const tab = tabs.tabs.find(
          (t) =>
            t.capabilityId === id &&
            t.workspaceRef?.kind === 'local' &&
            t.workspaceRef.path === root,
        )
        if (tab) tabs.closeTab(tab.id)
        useUIStore.getState().pinCapability(detail.identity, false)
      }
      closeDialog()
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
          <p>将「{detail?.name}」的定义目录移到废纸篓。业务数据和会话保留。</p>
        )}
        {action === 'snapshots' && (
          <>
            <small>恢复前会备份当前定义。只恢复界面和说明，不改业务文件。</small>
            {snapshots.map((s) => (
              <button
                key={s.snapshotId}
                disabled={busy || detail?.designRunning || detail?.hash === s.hash}
                onClick={() => void submit(s.snapshotId)}
              >
                恢复 v{s.version} · {new Date(s.time).toLocaleString()} ·{' '}
                {{ ready: '可运行', unknown: '未验证', error: '出错' }[s.health]}
              </button>
            ))}
            {!snapshots.length && '暂无快照'}
          </>
        )}
        {files.map((path) => (
          <button
            key={path}
            onClick={() => {
              closeDialog()
              useTabStore.getState().openTab({
                type: 'editor',
                title: path.split('/').pop()!,
                filePath: root + '/' + path,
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
