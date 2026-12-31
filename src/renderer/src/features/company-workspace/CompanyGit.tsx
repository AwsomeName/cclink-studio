import { useEffect, useState } from 'react'
import {
  ignoreCompanyData,
  type CompanyGitPolicy,
  type CompanyGitStatus,
} from '@shared/company-workspace/company-git'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-state'
import { beginWorkspaceRuntimeTransition } from '../../utils/workspace-transition'

export function openBindingSettings() {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  useFixedSpacesStore.setState({
    setup: {
      section: 'overview',
      generation: beginWorkspaceRuntimeTransition(),
      preferredPath: ref.kind === 'local' ? ref.path : undefined,
    },
  })
}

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

export function CompanyGitOptions({
  status,
  policy,
  onChange,
  disabled,
}: {
  status?: CompanyGitStatus | null
  policy?: CompanyGitPolicy
  onChange: (value?: CompanyGitPolicy) => void
  disabled: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const all = !!policy && Object.values(policy).every(Boolean)
  return (
    <fieldset disabled={disabled || status === null} className="company-git-options">
      <legend>{gitSummary(status)}</legend>
      <label>
        <input
          type="checkbox"
          role="switch"
          checked={all && !expanded}
          onChange={(e) => {
            // Expanding directory choices must not release any data. A synced
            // project's unsaved opt-in can still be withdrawn without writing rules.
            setExpanded(!e.target.checked)
            if (e.target.checked) onChange(ignoreCompanyData)
            else if (status?.projectSyncEnabled && !status.managed) onChange(undefined)
          }}
        />
        公司经营数据不进 Git
      </label>
      {status?.projectSyncEnabled && (
        <p>此目录已启用项目同步。开启后新增共享记录将不再随 Git 同步。</p>
      )}
      {status?.conflicts?.length ? (
        <p role="alert">Git 规则冲突，以下路径仍被忽略：{status.conflicts.join('、')}</p>
      ) : null}
      {policy && (expanded || !all) && (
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
                  setExpanded(false)
                  onChange({ ...policy, [key]: e.target.checked })
                }}
              />
              {label}
            </label>
          ))}
        </div>
      )}
      {status?.tracked && <p role="alert">已有文件被 Git 跟踪，忽略规则不会取消跟踪。</p>}
      {status && <small>保存时按选择更新 .gitignore，项目同步设置保持不变。</small>}
    </fieldset>
  )
}
