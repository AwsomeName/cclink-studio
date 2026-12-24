import { useLayoutEffect, useRef, useState } from 'react'
import { useEscapeDismiss } from '../common/dismissable-layer'

interface UnsavedChangesDialogProps {
  /** 继续编辑：关闭对话框，留在当前页。 */
  onCancel: () => void
  onDiscard: () => void
  /** 保存失败时由调用方关闭对话框，留在原页并保留错误。 */
  onSaveAndLeave: () => Promise<void>
}

/** 设置页离开守卫的确认框；颜色全部来自主题变量。 */
export function UnsavedChangesDialog({
  onCancel,
  onDiscard,
  onSaveAndLeave,
}: UnsavedChangesDialogProps): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)
  const [saving, setSaving] = useState(false)

  useEscapeDismiss(true, () => {
    if (!saving) onCancel()
  })
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  const saveAndLeave = async (): Promise<void> => {
    setSaving(true)
    try {
      await onSaveAndLeave()
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="settings-unsaved-dialog"
      role="alertdialog"
      aria-labelledby="settings-unsaved-title"
      aria-describedby="settings-unsaved-body"
      onCancel={(event) => {
        event.preventDefault()
        if (!saving) onCancel()
      }}
    >
      <h2 id="settings-unsaved-title">有未保存的工作台个性化更改</h2>
      <p id="settings-unsaved-body">工作台名称或图标尚未保存。离开前要保存这些更改吗？</p>
      <div className="settings-unsaved-actions">
        <button type="button" disabled={saving} onClick={onCancel}>
          继续编辑
        </button>
        <button type="button" disabled={saving} onClick={onDiscard}>
          放弃更改
        </button>
        <button
          type="button"
          className="primary"
          disabled={saving}
          onClick={() => void saveAndLeave()}
        >
          {saving ? '正在保存…' : '保存并离开'}
        </button>
      </div>
    </dialog>
  )
}
