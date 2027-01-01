import { useEffect, useState } from 'react'
import {
  ignoreCompanyData,
  type CompanyGitPolicy,
  type CompanyGitStatus,
} from '@shared/company-workspace/company-git'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-state'
export function useCompanyGit(path: string, revision = 0) {
  const binding = useFixedSpacesStore((s) => s.spaces?.company)
  const [result, setResult] = useState<{
    path: string
    status?: CompanyGitStatus | null
    error?: string
  }>()
  useEffect(() => {
    if (!path) return
    let request = 0
    const read = () => {
      const id = ++request
      void window.cclinkStudio.workspaceState
        .inspectCompanyGit(path)
        .then((status) => {
          if (id === request) setResult({ path, status })
        })
        .catch((error) => {
          if (id === request) setResult({ path, error: String(error) })
        })
    }
    read()
    window.addEventListener('focus', read)
    return () => {
      request++
      window.removeEventListener('focus', read)
    }
  }, [path, binding, revision])
  return result?.path === path ? result : undefined
}

export function gitSummary(status?: CompanyGitStatus | null) {
  if (status === undefined) return '正在检查 Git…'
  if (!status) return 'Git 隔离不适用（非 Git 目录或 Git 不可用）'
  const count = Object.values(status.ignored).filter(Boolean).length
  return (
    'Git 隔离 · ' +
    (count === 3 ? '全部忽略' : count === 0 ? '未忽略' : '部分忽略') +
    (status.conflicts?.length ? ' · 存在规则冲突' : '') +
    (status.tracked ? ' · 已跟踪文件仍受 Git 管理' : '')
  )
}

export function CompanyGitSettings({ path }: { path: string }) {
  const [revision, setRevision] = useState(0)
  const git = useCompanyGit(path, revision)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const status = git?.status
  const [expanded, setExpanded] = useState(false)
  if (git?.error) return <p role="alert">{git.error}</p>
  if (!status || status.projectSyncEnabled) return null
  const policy = status.ignored
  const all = Object.values(policy).every(Boolean)
  async function onChange(choice: CompanyGitPolicy) {
    setBusy(true)
    setError('')
    try {
      const saved = await window.cclinkStudio.workspaceState.saveCompanyGit(path, choice)
      if (
        Object.keys(choice).some(
          (key) =>
            choice[key as keyof CompanyGitPolicy] !== saved.ignored[key as keyof CompanyGitPolicy],
        )
      )
        setError('Git 规则冲突，请检查 .gitignore')
      setRevision((i) => i + 1)
    } catch (e) {
      setError('隔离规则保存失败。' + String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset disabled={busy} className="company-git-options">
      <legend>{gitSummary(status)}</legend>
      <label>
        <input
          type="checkbox"
          role="switch"
          checked={all}
          onChange={(e) =>
            void onChange(
              e.target.checked
                ? ignoreCompanyData
                : { workspace: false, accounts: false, operations: false },
            )
          }
        />
        公司经营数据不进 Git
      </label>
      <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '收起' : '展开'}子目录规则
      </button>
      {error && <p role="alert">{error}</p>}
      {status?.conflicts?.length ? (
        <p role="alert">Git 规则冲突，以下路径仍被忽略：{status.conflicts.join('、')}</p>
      ) : null}
      {expanded && (
        <div>
          勾选要继续忽略的目录
          {(
            [
              ['workspace', 'company-workspace（公司资料）'],
              ['accounts', 'company-accounts（账目与原件）'],
              ['operations', '运营'],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={policy[key]}
                onChange={(e) => {
                  void onChange({ ...policy, [key]: e.target.checked })
                }}
              />
              {label}
            </label>
          ))}
        </div>
      )}
      {status?.tracked && <p role="alert">已有文件被 Git 跟踪，忽略规则不会取消跟踪。</p>}
      {status && <small>更改后立即更新 .gitignore，项目同步设置保持不变。</small>}
    </fieldset>
  )
}
