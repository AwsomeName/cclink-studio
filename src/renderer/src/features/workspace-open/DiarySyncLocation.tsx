import { useEffect, useRef, useState } from 'react'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { syncLocation } from './diary-sync-state'
import { syncDiarySpace, useDiaryState, useDiaryDirtyTab } from './diary-sync-controller'
import {
  DiaryLocalSummary,
  DiaryConnectionChoices,
  DiaryRepositoryForm,
  type DiaryConnection,
} from './DiaryRepositoryForm'
import {
  clearDiaryRepositoryDraft,
  getDiaryRepositoryDraft,
  patchDiaryRepositoryDraft,
  type DiaryRepositoryDraftMode,
} from './diary-repository-draft-store'

export function DiarySyncLocation({ path, close }: { path: string; close?: () => void }) {
  const state = useDiaryState(path)
  const dirty = useDiaryDirtyTab(path)
  const status = state.status
  const current = status?.snapshot?.remoteUrl
  const draftScope = close ? undefined : path
  const [mode, setModeState] = useState<'create' | 'url' | undefined>(
    () => getDiaryRepositoryDraft(draftScope)?.mode,
  )
  const setMode = (nextMode: DiaryRepositoryDraftMode | undefined) => {
    setModeState(nextMode)
    if (nextMode === undefined) clearDiaryRepositoryDraft(draftScope)
    else patchDiaryRepositoryDraft(draftScope, { mode: nextMode })
  }
  const [disconnect, setDisconnect] = useState(false)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const blocked = !!(
    dirty ||
    status?.pendingFiles ||
    status?.paused ||
    status?.unavailable ||
    state.readError
  )
  const [submitting, setSubmitting] = useState(false)
  const busy = submitting || !!state.busy
  useFloatingSurfaceRegistration(!!close)
  useEscapeDismiss(!!close, () => {
    if (!busy) close?.()
  })
  useEffect(() => {
    const el = dialog.current
    if (!el) return
    el.showModal()
    return () => el.close()
  }, [])
  const connect = async (input: DiaryConnection) => {
    const failure = await syncDiarySpace(path, true, input)
    if (failure) throw Error(failure)
    clearDiaryRepositoryDraft(draftScope)
    close?.()
  }
  const stop = async () => {
    if (!current) return
    const failure = await syncDiarySpace(path, true, { url: current, stop: true })
    if (failure) setError(failure)
    else close?.()
  }
  const form = mode && (
    <DiaryRepositoryForm
      mode={mode}
      draftScope={draftScope}
      current={current}
      connect={connect}
      back={() => {
        if (close) close()
        else setMode(undefined)
      }}
      onBusy={setSubmitting}
      beforeSettings={close}
      disabled={busy || blocked}
    />
  )
  const warning = blocked && <p role="alert">请先保存编辑、完成待上传的同步或处理当前问题。</p>
  if (!close)
    return (
      <section className="ds-page de-entry" aria-label="我的空间同步">
        {mode ? (
          form
        ) : (
          <>
            <DiaryLocalSummary />
            <DiaryConnectionChoices choose={setMode} />
            {state.error && <p role="alert">{state.error}</p>}
          </>
        )}
        {warning}
      </section>
    )
  return (
    <dialog
      ref={dialog}
      className="ds-dialog de-entry"
      aria-label="同步位置"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      {mode ? (
        <>
          {form}
          {warning}
        </>
      ) : (
        <>
          <h3>同步位置</h3>
          <p>{current && syncLocation(current).address}</p>
          {disconnect ? (
            <>
              <p>断开后停止自动收发。本机和仓库里的文件都会保留，尚未上传的修改只保存在本机。</p>
              <div className="de-actions">
                <button disabled={busy} onClick={() => setDisconnect(false)}>
                  取消
                </button>
                <button disabled={busy} onClick={() => void stop()}>
                  确认断开
                </button>
              </div>
            </>
          ) : (
            <>
              {warning}
              <div className="de-actions">
                <button disabled={busy} onClick={close}>
                  关闭
                </button>
                <button disabled={busy || status?.paused} onClick={() => setDisconnect(true)}>
                  断开仓库连接
                </button>
                <button disabled={busy || blocked} onClick={() => setMode('create')}>
                  新建私有仓库
                </button>
                <button
                  className="primary"
                  disabled={busy || blocked}
                  onClick={() => setMode('url')}
                >
                  更换仓库
                </button>
              </div>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </dialog>
  )
}
