import { useState } from 'react'
import type { GitTransferInput, SyncOriginIssue, DiaryRepositoryPreview } from '@shared/git'
import { copyTextToClipboard } from '../../utils/clipboard'
import { temporaryAuth } from '../workspace-open/DiaryRepositoryForm'
import { syncLocation } from '../workspace-open/diary-sync-state'

export function CopyRepository({
  address,
  verify,
}: {
  address: string
  verify?: () => Promise<boolean>
}) {
  const [hint, setHint] = useState('')
  const copy = async () => {
    try {
      if (verify && !(await verify())) {
        setHint('地址已变化，请重新核对')
        return
      }
      await copyTextToClipboard(address)
      setHint('已复制')
    } catch {
      setHint('复制失败，请核对地址')
    }
  }
  return (
    <button
      type="button"
      className="ds-link project-sync-link"
      title={address}
      disabled={!address}
      onClick={() => void copy()}
      onBlur={() => setHint('')}
    >
      {hint || '复制地址'}
    </button>
  )
}

export type OriginDecision = Required<Pick<GitTransferInput, 'url' | 'confirmOrigin'>> &
  Pick<GitTransferInput, 'diaryPreview' | 'sshKeyPath' | 'token'>

/** A decision is only valid for the exact pair on screen. Never select a new destination by default. */
export function SyncRepositoryReview({
  issue,
  previous,
  busy,
  personal = false,
  blocked = false,
  onConfirm,
  onRefresh,
}: {
  issue: SyncOriginIssue
  previous: string
  busy: boolean
  personal?: boolean
  blocked?: boolean
  onConfirm: (input: OriginDecision) => Promise<void>
  onRefresh: () => void
}) {
  const [choice, setChoice] = useState('')
  const [checking, setChecking] = useState(false)
  const [preview, setPreview] = useState<DiaryRepositoryPreview>()
  const [error, setError] = useState('')
  const [credential, setCredential] = useState('')
  const reset = () => {
    setChoice('')
    setPreview(undefined)
    setCredential('')
    setError('')
  }
  const current = issue.kind === 'changed' ? syncLocation(issue.current).address : ''
  const old = syncLocation(previous).address
  const canChange = !!current && (personal || syncLocation(current).service === 'GitHub')
  const confirm = async () => {
    if (!choice || ![old, current].includes(choice)) return
    if (busy || checking) return
    const auth = personal ? temporaryAuth(credential) : {}
    if (personal && !preview) {
      setChecking(true)
      try {
        setPreview(await window.cclinkStudio.git.previewDiaryRepository({ url: choice, ...auth }))
        setError('')
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
      } finally {
        setChecking(false)
      }
      return
    }
    reset()
    await onConfirm({
      url: choice,
      confirmOrigin: { previous, current },
      ...auth,
      ...(preview ? { diaryPreview: { ref: preview.ref, target: preview.target } } : {}),
    })
  }
  return (
    <div className="ds-form" style={{ overflowWrap: 'anywhere' }}>
      <p>上次同步位置　{old}</p>
      {current && <p>Git 当前地址　{current}</p>}
      {blocked && current && <p>请先恢复原地址并处理待同步的内容，再更换仓库。</p>}
      {choice ? (
        <>
          {personal && !preview ? (
            <>
              <p>先只读检查 {choice} 的内容，检查期间不会上传文件或更改设置。</p>
              <details open={!!error || /^(ssh:|git@)/.test(choice)}>
                <summary>仅本次使用其他凭证</summary>
                <label>
                  HTTPS Token 或 SSH 私钥路径
                  <input
                    type="password"
                    disabled={checking}
                    value={credential}
                    onChange={(e) => setCredential(e.target.value)}
                  />
                </label>
              </details>
            </>
          ) : (
            <>
              {preview && (
                <p>
                  {preview.target
                    ? '已检查 ' +
                      preview.ref.slice(11) +
                      ' 分支，共 ' +
                      preview.fileCount +
                      ' 个文件。'
                    : '仓库为空，首次同步会上传本机内容。'}
                </p>
              )}
              <p>
                确认后，{personal ? '日记、计划、共享定时任务和空间设置' : '同步范围内的项目文件'}
                将与 <b>{choice}</b> 双向同步。仓库中的改动也会写入这台电脑。
              </p>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <div className="ds-actions">
            <button disabled={busy || checking} onClick={reset}>
              取消
            </button>
            <button disabled={busy || checking} className="primary" onClick={() => void confirm()}>
              {checking ? '检查中…' : personal && !preview ? '检查仓库' : '确认并同步'}
            </button>
          </div>
        </>
      ) : (
        <div className="ds-actions">
          {issue.kind !== 'unsupported' && old && (
            <button disabled={busy} onClick={() => setChoice(old)}>
              恢复原地址…
            </button>
          )}
          {canChange && (
            <button disabled={busy || blocked} onClick={() => setChoice(current)}>
              使用当前地址…
            </button>
          )}
          <button disabled={busy} onClick={onRefresh}>
            重新检查
          </button>
        </div>
      )}
    </div>
  )
}
