import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { FsDirEntry } from '@shared/ipc/fs'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useToastStore } from '../../components/common/Toast'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { fitMenuPosition } from '../context-actions/menu-position'
import { ipcMessage } from './DiaryImport'
import { planDisplayName } from '../space-views/diary-long-term-plan'
import {
  appendRecordToPlanFile,
  createLongTermPlanFile,
  formatDiaryRecordCapturedToast,
  listLongTermPlanFiles,
  useDiaryRecordCaptureStore,
} from './diary-record-capture'
import '../space-views/diary-long-term-home.css'

export function DiaryPlanCapturePopover(): React.ReactElement | null {
  const capture = useDiaryRecordCaptureStore((state) => state.capture)
  const closeCapture = useDiaryRecordCaptureStore((state) => state.closeCapture)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)

  const popoverRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [plans, setPlans] = useState<FsDirEntry[] | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  const isOpen = capture !== null
  useFloatingSurfaceRegistration(isOpen)
  useEscapeDismiss(isOpen, () => {
    if (capture) closeCapture({ capture, restoreFocus: true })
  })

  // Auto-dismiss if the active workspace switches while the popover is open.
  useEffect(() => {
    if (!capture) return
    if (activeWorkspaceRef.kind !== 'local' || activeWorkspaceRef.path !== capture.workspacePath) {
      closeCapture({ capture, restoreFocus: false })
    }
  }, [activeWorkspaceRef, capture, closeCapture])

  useEffect(() => {
    if (!capture) {
      setPlans(null)
      setActiveIndex(0)
      setCreating(false)
      setNewName('')
      setBusy(false)
      setError('')
      setPosition(null)
      return
    }

    const targetCapture = capture
    let alive = true
    setPlans(null)
    setActiveIndex(0)
    setCreating(false)
    setNewName('')
    setBusy(false)
    setError('')

    const dirPath = `${targetCapture.workspacePath}/${targetCapture.planDirectory}/长期`
    void listLongTermPlanFiles(dirPath)
      .then((loaded) => {
        if (!alive) return
        setPlans(loaded)
        setActiveIndex(0)
        setCreating(loaded.length === 0)
      })
      .catch((loadError) => {
        if (!alive) return
        useToastStore.getState().show(`无法读取长期计划目录：${ipcMessage(loadError)}`, 'error')
        closeCapture({ capture: targetCapture, restoreFocus: true })
      })

    return () => {
      alive = false
    }
  }, [capture, closeCapture])

  useLayoutEffect(() => {
    if (!capture) return
    const rect = popoverRef.current?.getBoundingClientRect()
    const menuWidth = rect?.width || 236
    const menuHeight = rect?.height || 180
    setPosition(
      fitMenuPosition({
        x: capture.anchor.x,
        y: capture.anchor.y,
        menuWidth,
        menuHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        margin: 8,
      }),
    )
  }, [capture, plans, creating, error])

  // Take focus before paint so the first ↓/Enter always reaches the picker.
  useLayoutEffect(() => {
    if (!capture) return
    if (creating) inputRef.current?.focus()
    else popoverRef.current?.focus()
  }, [capture, plans, creating])

  useEffect(() => {
    if (!capture) return
    const targetCapture = capture
    const handleOutsidePointerDown = (event: PointerEvent): void => {
      const node = popoverRef.current
      if (!node) return
      if (event.target instanceof Node && node.contains(event.target)) return
      closeCapture({ capture: targetCapture, restoreFocus: false })
    }
    document.addEventListener('pointerdown', handleOutsidePointerDown, true)
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown, true)
  }, [capture, closeCapture])

  if (!capture || typeof document === 'undefined') return null

  const list = plans ?? []
  const totalOptions = list.length + 1

  // The picker opens under a resting pointer; only a real move may change the highlighted plan,
  // otherwise ↓/Enter would file the record into the wrong one.
  const pointAt = (event: React.MouseEvent, index: number): void => {
    if (event.movementX !== 0 || event.movementY !== 0) setActiveIndex(index)
  }

  const handleSelectExisting = async (plan: FsDirEntry): Promise<void> => {
    if (busy) return
    const targetCapture = capture
    setBusy(true)
    setError('')
    try {
      const result = await appendRecordToPlanFile({
        workspacePath: targetCapture.workspacePath,
        planPath: plan.path,
        diaryDate: targetCapture.diaryDate,
        diaryFilePath: targetCapture.diaryFilePath,
        selectedText: targetCapture.selectedText,
      })
      useToastStore.getState().show(
        formatDiaryRecordCapturedToast({
          planName: result.planName,
          capturedWorkspacePath: targetCapture.workspacePath,
          capturedWorkspaceName: targetCapture.workspaceName,
        }),
        'success',
      )
      closeCapture({ capture: targetCapture, restoreFocus: true })
    } catch (appendError) {
      useToastStore.getState().show(ipcMessage(appendError), 'error')
      closeCapture({ capture: targetCapture, restoreFocus: true })
    }
  }

  const handleCreateAndRecord = async (): Promise<void> => {
    if (busy) return
    const targetCapture = capture
    setBusy(true)
    setError('')
    try {
      const created = await createLongTermPlanFile({
        workspacePath: targetCapture.workspacePath,
        planDirectory: targetCapture.planDirectory,
        rawName: newName,
        existingFileNames: list.map((item) => item.name),
        initialRecord: {
          diaryDate: targetCapture.diaryDate,
          diaryFilePath: targetCapture.diaryFilePath,
          selectedText: targetCapture.selectedText,
        },
      })
      useToastStore.getState().show(
        formatDiaryRecordCapturedToast({
          planName: created.title,
          capturedWorkspacePath: targetCapture.workspacePath,
          capturedWorkspaceName: targetCapture.workspaceName,
        }),
        'success',
      )
      closeCapture({ capture: targetCapture, restoreFocus: true })
    } catch (createError) {
      if (useDiaryRecordCaptureStore.getState().capture !== targetCapture) {
        useToastStore.getState().show(ipcMessage(createError), 'error')
        return
      }
      setBusy(false)
      setError(ipcMessage(createError))
      window.requestAnimationFrame(() => {
        if (useDiaryRecordCaptureStore.getState().capture === targetCapture) {
          inputRef.current?.focus()
        }
      })
    }
  }

  const coords =
    position ??
    fitMenuPosition({
      x: capture.anchor.x,
      y: capture.anchor.y,
      menuWidth: 236,
      menuHeight: 180,
      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 800,
      margin: 8,
    })

  return createPortal(
    <div
      ref={popoverRef}
      className="floating-plan-picker"
      role={creating ? 'dialog' : 'listbox'}
      aria-label="记到哪份长期计划"
      tabIndex={-1}
      style={{ left: `${coords.left}px`, top: `${coords.top}px` }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          closeCapture({ capture, restoreFocus: true })
          return
        }
        if (creating || plans === null) return
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          setActiveIndex((prev) => (prev + 1) % totalOptions)
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          setActiveIndex((prev) => (prev - 1 + totalOptions) % totalOptions)
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          if (activeIndex < list.length) {
            void handleSelectExisting(list[activeIndex])
          } else {
            setCreating(true)
            setError('')
          }
        }
      }}
    >
      <div className="picker-head">
        <span>{creating ? '新建长期计划并记入' : '记到哪份长期计划'}</span>
        <span>{creating ? '↵' : '↑↓ · ↵'}</span>
      </div>

      {plans === null ? (
        <div className="picker-create-form">
          <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>正在读取…</span>
        </div>
      ) : creating ? (
        <form
          className="picker-create-form"
          onSubmit={(event) => {
            event.preventDefault()
            void handleCreateAndRecord()
          }}
        >
          <input
            ref={inputRef}
            className="picker-create-input"
            type="text"
            aria-label="新建长期计划名称"
            value={newName}
            disabled={busy}
            placeholder="如：商业计划、工作计划"
            onChange={(event) => {
              setNewName(event.target.value)
              if (error) setError('')
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Enter') {
                event.preventDefault()
                event.stopPropagation()
                void handleCreateAndRecord()
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closeCapture({ capture, restoreFocus: true })
              }
            }}
          />
          {error && (
            <p role="alert" className="picker-error">
              {error}
            </p>
          )}
          <div className="picker-create-actions">
            {list.length > 0 && (
              <button
                type="button"
                className="picker-create-btn"
                disabled={busy}
                onClick={() => {
                  setCreating(false)
                  setError('')
                }}
              >
                返回列表
              </button>
            )}
            <button
              type="button"
              className="picker-create-btn"
              disabled={busy}
              onClick={() => closeCapture({ capture, restoreFocus: true })}
            >
              取消
            </button>
            <button type="submit" className="picker-create-btn primary" disabled={busy}>
              创建并记入
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="picker-list">
            {list.map((plan, index) => {
              const title = planDisplayName(plan.name)
              const active = activeIndex === index
              return (
                <button
                  key={plan.path}
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={busy}
                  className={`picker-item${active ? ' active' : ''}`}
                  onMouseMove={(event) => pointAt(event, index)}
                  onClick={() => void handleSelectExisting(plan)}
                >
                  <span>{title}</span>
                  {active && <small>↵</small>}
                </button>
              )
            })}
          </div>
          <div className="picker-sep" role="separator" />
          <button
            type="button"
            role="option"
            aria-selected={activeIndex === list.length}
            disabled={busy}
            className={`picker-item${activeIndex === list.length ? ' active' : ''}`}
            onMouseMove={(event) => pointAt(event, list.length)}
            onClick={() => {
              setCreating(true)
              setError('')
            }}
          >
            <span>＋ 新建长期计划</span>
            {activeIndex === list.length && <small>↵</small>}
          </button>
        </>
      )}
    </div>,
    document.body,
  )
}
