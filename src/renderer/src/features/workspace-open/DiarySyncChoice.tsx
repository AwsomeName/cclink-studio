import { useEffect, useRef, useState } from 'react'
import { gitHubRepositoryNameSchema } from '@shared/ipc/git-backup-schema'
import { useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'

export type DiarySyncChoiceValue = { mode: 'none' | 'create' | 'url'; name: string; url: string }

export const defaultDiarySyncChoice: DiarySyncChoiceValue = {
  mode: 'none',
  name: 'my-space',
  url: '',
}

/** The chosen choice is complete enough to continue. */
export function diarySyncChoiceReady(value: DiarySyncChoiceValue): boolean {
  if (value.mode === 'create') return gitHubRepositoryNameSchema.safeParse(value.name).success
  if (value.mode === 'url') return Boolean(value.url.trim())
  return true
}

/**
 * Turns the choice into a Git address. 「在 GitHub 新建私有仓库」 creates (or reuses a writable
 * private) repository with the saved account; failures throw so nothing else is written.
 */
export async function resolveDiarySyncUrl(
  value: DiarySyncChoiceValue,
  expectedAccount?: string,
): Promise<string | null> {
  if (value.mode === 'url') return value.url.trim() || null
  if (value.mode !== 'create') return null
  const result = await window.cclinkStudio.gitBackup.createPrivateRepository(
    value.name.trim(),
    !!expectedAccount,
    expectedAccount,
  )
  if (!result.success || !result.cloneUrl) {
    if (!expectedAccount && result.errorCode === 'REMOTE_CONFLICT')
      throw Error(
        `GitHub 上已有公开仓库 ${value.name.trim()}，不能用作日记同步。请换一个仓库名，或改用已有私有仓库的地址。`,
      )
    throw Error(result.error || 'GitHub 新建仓库失败')
  }
  return result.cloneUrl
}

export function useDiaryGitHubAccount() {
  const page = useAppPageStore((s) => s.page)
  const [account, setAccount] = useState<{ username: string; token: boolean } | null>(null)
  useEffect(() => {
    let disposed = false
    // Re-read when the window comes back, e.g. after saving the token in Settings.
    const load = (): void =>
      void window.cclinkStudio.gitBackup
        .getAccountStatus()
        .then((status) => {
          if (disposed) return
          const ready = status.tokenConfigured && Boolean(status.username.trim())
          setAccount({ username: status.username.trim(), token: ready })
        })
        .catch(() => !disposed && setAccount({ username: '', token: false }))
    load()
    window.addEventListener('focus', load)
    return () => {
      disposed = true
      window.removeEventListener('focus', load)
    }
  }, [page])
  return account
}

/** Sync section of mockup docs/design/github-new-repo-2026-11-24. */
export function DiarySyncChoice({
  value,
  onChange,
  allowNone = true,
  disabled,
  noneLabel = '不同步',
  noneHint,
  onDefaultSettled,
}: {
  value: DiarySyncChoiceValue
  onChange: (value: DiarySyncChoiceValue) => void
  allowNone?: boolean
  disabled?: boolean
  noneLabel?: string
  noneHint?: string
  /** Told once the saved GitHub account has been read and the default option is final. */
  onDefaultSettled?: () => void
}): React.ReactElement {
  const account = useDiaryGitHubAccount()
  // With a saved GitHub account, creating a private repository is the default.
  const [defaultedFor, setDefaultedFor] = useState<boolean | null>(null)
  // Once the user has picked an option, a late account read never changes it back.
  const touched = useRef(false)
  useEffect(() => {
    if (!account || defaultedFor === account.token || touched.current) return
    setDefaultedFor(account.token)
    if (account.token && value.mode === (allowNone ? 'none' : 'url') && !value.url)
      onChange({ ...value, mode: 'create' })
    else if (!account.token && value.mode === 'create')
      onChange({ ...value, mode: allowNone ? 'none' : 'url' })
  }, [account, defaultedFor, value, onChange, allowNone])
  const settledRef = useRef(onDefaultSettled)
  settledRef.current = onDefaultSettled
  useEffect(() => {
    if (account) settledRef.current?.()
  }, [account])
  const set = (patch: Partial<DiarySyncChoiceValue>): void => {
    touched.current = true
    onChange({ ...value, ...patch })
  }
  const canCreate = Boolean(account?.token)
  return (
    <div className="diary-sync-choice" role="radiogroup" aria-label="同步方式">
      {allowNone && (
        <label className={`diary-option ${value.mode === 'none' ? 'on' : ''}`}>
          <input
            type="radio"
            checked={value.mode === 'none'}
            disabled={disabled}
            onChange={() => set({ mode: 'none' })}
          />
          <span>
            <b>{noneLabel}</b>
            {noneHint && <span className="muted">{noneHint}</span>}
          </span>
        </label>
      )}
      <label
        className={`diary-option ${value.mode === 'create' ? 'on' : ''} ${canCreate ? '' : 'off'}`}
      >
        <input
          type="radio"
          checked={value.mode === 'create'}
          disabled={disabled || !canCreate}
          onChange={() => set({ mode: 'create' })}
        />
        <span>
          <b>在 GitHub 新建私有仓库</b>
          {!account ? (
            <span className="muted">正在读取已保存的 GitHub 账号…</span>
          ) : canCreate ? (
            <span className="muted">使用已保存的 GitHub 账号</span>
          ) : (
            <span className="muted">
              需要先保存 GitHub 账号和 Token ·{' '}
              <button
                type="button"
                className="diary-link"
                onClick={() =>
                  useTabStore.getState().openTab({
                    type: 'settings',
                    title: '设置',
                    icon: '⚙️',
                    settingsSection: 'connections:github',
                  })
                }
              >
                去设置
              </button>
            </span>
          )}
          {value.mode === 'create' && (
            <span className="diary-sync-repo">
              {account?.username} /
              <input
                aria-label="GitHub 仓库名"
                value={value.name}
                disabled={disabled}
                onChange={(e) => set({ name: e.target.value })}
              />
            </span>
          )}
        </span>
      </label>
      <label className={`diary-option ${value.mode === 'url' ? 'on' : ''}`}>
        <input
          type="radio"
          checked={value.mode === 'url'}
          disabled={disabled}
          onChange={() => set({ mode: 'url' })}
        />
        <span>
          <b>使用已有仓库地址</b>
          {value.mode === 'url' && (
            <input
              aria-label="Git 项目地址"
              placeholder="https://github.com/你的账号/my-diary.git"
              value={value.url}
              disabled={disabled}
              onChange={(e) => set({ url: e.target.value })}
            />
          )}
        </span>
      </label>
    </div>
  )
}
