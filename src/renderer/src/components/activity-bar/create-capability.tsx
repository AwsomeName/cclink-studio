import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'
import { IconClose } from '../common/Icons'
import type { ProjectRef } from '@shared/workspace-ref'
import {
  chooseHome,
  runCapabilityAction,
  openCapability,
  useCapabilities,
} from '../../features/custom-capability/custom-capability-store'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { useUIStore } from '../../stores/ui-store'
export function CreateCapability({
  root,
  initial,
  asHome,
  names,
  close,
}: {
  root: ProjectRef
  asHome?: boolean
  initial: string
  names: string[]
  close: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(initial)
  const [description, setDescription] = useState('')
  const creating = useRef(false)
  const [busy, setBusy] = useState(false)
  const [pin, setPin] = useState(true)
  const [error, setError] = useState('')
  useFloatingSurfaceRegistration(true)
  useEffect(() => {
    const dlg = ref.current!
    dlg.showModal()
    return () => dlg.close()
  }, [])
  const clean = name.trim().replace(/\s+/g, ' ')

  const problem = names.some((n) => n.toLowerCase() === clean.toLowerCase())
    ? '已存在同名能力，请换一个名称'
    : ''
  async function create() {
    if (!clean || problem || creating.current) return
    const intent = captureWorkbenchIntent()
    creating.current = true
    setBusy(true)
    try {
      const input = { name: clean, description: description.trim() }
      const detail =
        root.kind === 'remote'
          ? await runCapabilityAction(root, { type: 'create', ...input }, close)
          : await window.cclinkStudio.customCapability.create({ workspaceRef: root, ...input })
      if (!detail) return
      if (!intent.workspaceCurrent()) return
      useUIStore.getState().pinCapability(detail.identity, pin)
      if (root.kind === 'local') close()
      if (asHome) {
        await chooseHome(detail.id, true)
        // Without a request there is nothing to customize yet. Stay in settings.
        if (!input.description || useCapabilities.getState().homeId !== detail.id) return
      }
      if (intent.current()) openCapability(root, detail, true)
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败，请重试')
      creating.current = false
      setBusy(false)
    }
  }
  return createPortal(
    <dialog
      className="cap-create"
      ref={ref}
      aria-label="新建能力"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void create()
        }}
      >
        <header>
          <strong>新建能力</strong>
          <button disabled={busy} type="button" aria-label="关闭" onClick={close}>
            <IconClose size={14} />
          </button>
        </header>
        <div className="cap-fields">
          <label>
            能力名称
            <input
              autoFocus
              required
              disabled={busy}
              maxLength={40}
              value={name}
              placeholder="输入名称"
              onChange={(e) => {
                setName(e.target.value)
                setError('')
              }}
            />
          </label>
          <label className="cc-desc">
            需求描述（可选）
            <textarea
              rows={5}
              disabled={busy}
              maxLength={500}
              value={description}
              placeholder="描述你想看到的页面、数据和操作"
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          <small>
            {asHome
              ? '创建后设为首页。填写的需求会发送给定制 Agent，留空则停在项目设置。'
              : '创建后进入定制模式。填写的需求会发送给定制 Agent。'}
          </small>
          <label>
            <input
              type="checkbox"
              disabled={busy}
              checked={pin}
              onChange={(e) => setPin(e.target.checked)}
            />
            固定到常用
          </label>
          {(problem || error) && <span role="alert">{problem || error}</span>}
        </div>
        <footer>
          <button disabled={busy} type="button" onClick={close}>
            取消
          </button>
          <button disabled={!clean || !!problem || busy} type="submit">
            {busy ? '正在创建…' : '创建能力'}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
