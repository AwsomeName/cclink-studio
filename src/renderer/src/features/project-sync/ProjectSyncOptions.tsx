import { useEffect, useState } from 'react'
import {
  PROJECT_SYNC_SCHEDULE_LABELS,
  TEXT_CONFLICT_LABELS,
  parseExtraExcludes,
  parseGitHubHttpsRepository,
  type GitSyncPrefs,
  type ProjectSyncSchedule,
} from '@shared/git'
import { saveGitSyncPrefs, useGitRemoteState } from './git-remote-updates'
import {
  changeProjectRepository,
  loadProjectSyncPreview,
  useProjectSync,
} from './project-sync-view-state'

/**
 * 项目同步的本机设置（切片 3）：何时同步、额外不上传、单文件上限、大量删除暂停线、文本冲突
 * 处理方式。全部只存在这台电脑，在 ADR 0026 的安全上限之内；主进程再次校验并夹紧。
 */
export function ProjectSyncOptionsPanel({
  path,
  showSchedule = true,
  collapsible = false,
}: {
  path: string
  showSchedule?: boolean
  collapsible?: boolean
}): React.ReactElement {
  const { prefs } = useGitRemoteState(path)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Only a change to the saved rules replaces the draft; saving another option keeps typing.
  const savedRules = prefs.extraExcludes.join('\n')
  const [draft, setDraft] = useState(savedRules)
  useEffect(() => setDraft(savedRules), [savedRules])
  const parsed = parseExtraExcludes(draft)
  const changed = parsed.rules.join('\n') !== savedRules
  const save = async (next: Partial<GitSyncPrefs>, message: string, refresh = false) => {
    setError('')
    setNotice('')
    try {
      await saveGitSyncPrefs(path, next)
      if (refresh) await loadProjectSyncPreview(path)
      setNotice(message)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  const title = '同步设置（即时保存，只在这台电脑）'
  const problems = parsed.problems.length > 0 && (
    <p role="alert">不能使用：{parsed.problems.slice(0, 5).join('；')}</p>
  )
  const failure = error && <p role="alert">{error}</p>
  const fields = (
    <div className="git-sync-block" aria-label={collapsible ? undefined : '项目同步设置'}>
      {!collapsible && <h4>{title}</h4>}
      {showSchedule && (
        <label>
          什么时候同步
          <select
            aria-label="什么时候同步"
            value={prefs.syncSchedule}
            onChange={(e) =>
              void save({ syncSchedule: e.target.value as ProjectSyncSchedule }, '同步时机已保存。')
            }
          >
            {Object.entries(PROJECT_SYNC_SCHEDULE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        额外不上传（每行一条，例如 exports/ 或 *.mov）
        <textarea
          aria-label="额外不上传"
          rows={3}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <small>
          只能让更多内容不上传，不能用 !
          加回已排除的内容。已经同步过的文件仍留在仓库里，需要时请先移出项目。
        </small>
      </label>
      {!collapsible && problems}
      <footer>
        <button
          disabled={!changed || parsed.problems.length > 0}
          onClick={() =>
            void save({ extraExcludes: parsed.rules }, '已应用，同步范围已按新规则刷新。', true)
          }
        >
          应用并刷新同步范围
        </button>
      </footer>
      <label>
        单个文件上限
        <select
          aria-label="单个文件上限"
          value={prefs.maxFileMB}
          onChange={(e) =>
            void save(
              { maxFileMB: Number(e.target.value) as GitSyncPrefs['maxFileMB'] },
              '单个文件上限已保存。',
              true,
            )
          }
        >
          {[10, 25, 50].map((mb) => (
            <option key={mb} value={mb}>
              {mb} MB{mb === 50 ? '（最高）' : ''}
            </option>
          ))}
        </select>
      </label>
      <label>
        另一端删除多少个文件时先暂停问我
        <select
          aria-label="大量删除暂停线"
          value={prefs.deletionLimit}
          onChange={(e) =>
            void save(
              { deletionLimit: Number(e.target.value) as GitSyncPrefs['deletionLimit'] },
              '大量删除暂停线已保存。',
            )
          }
        >
          {[5, 10, 20, 50].map((n) => (
            <option key={n} value={n}>
              超过 {n} 个
            </option>
          ))}
        </select>
        <small>这项保护不能关闭。</small>
      </label>
      <label>
        两边改了同一个文本文件时
        <select
          aria-label="文本冲突处理"
          value={prefs.textConflict}
          onChange={(e) =>
            void save(
              { textConflict: e.target.value as GitSyncPrefs['textConflict'] },
              '冲突处理方式已保存。',
            )
          }
        >
          {Object.entries(TEXT_CONFLICT_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <small>两种方式都会先暂停等你决定，不会覆盖任何一份；公司记录始终由你逐项选择。</small>
      </label>
      {!collapsible && failure}
      {notice && <p role="status">{notice}</p>}
    </div>
  )
  if (!collapsible) return fields
  return (
    <div className="project-sync-options" aria-label="项目同步设置">
      <details className="workspace-settings-disclosure">
        <summary>
          <span className="workspace-settings-disclosure-left">
            <strong className="workspace-settings-disclosure-title">{title}</strong>
          </span>
        </summary>
        {fields}
      </details>
      {problems}
      {failure}
    </div>
  )
}

/** 更换私有仓库地址：同样只接受 GitHub 私有仓库，换完立即同步一轮。 */
export function ChangeRepository({
  path,
  confirmingStop,
}: {
  path: string
  confirmingStop: boolean
}): React.ReactElement {
  const state = useProjectSync(path)
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const parsed = parseGitHubHttpsRepository(url)
  if (!open)
    return (
      <button
        className="project-sync-change"
        aria-expanded={false}
        disabled={state.busy || confirmingStop}
        onClick={() => setOpen(true)}
      >
        <span className="workspace-settings-disclosure-left workspace-settings-disclosure-title">
          更换私有仓库地址…
        </span>
      </button>
    )
  return (
    <div className="git-sync-block" aria-label="更换私有仓库地址">
      <label>
        新的 GitHub 私有仓库地址
        <input
          aria-label="新的仓库地址"
          value={url}
          placeholder="https://github.com/你的账号/仓库.git"
          onChange={(e) => setUrl(e.target.value)}
        />
        <small>
          只接受空的 GitHub
          私有仓库（或与这个项目同源的仓库）。换完立即同步一轮：项目文件上传到新仓库，原仓库保持不变、不再同步。
        </small>
      </label>
      {url.trim() && !parsed && <p role="alert">请填写 https://github.com/账号/仓库 形式的地址</p>}
      {error && <p role="alert">未更换：{error}</p>}
      <footer>
        <button
          className="primary"
          disabled={!parsed || state.busy || confirmingStop}
          onClick={async () => {
            setError('')
            const failed = await changeProjectRepository(path, parsed!.url)
            if (failed) setError(failed)
            else {
              setOpen(false)
              setUrl('')
            }
          }}
        >
          {state.busy && !confirmingStop ? '正在同步…' : '更换并同步'}
        </button>
        <button disabled={state.busy} onClick={() => setOpen(false)}>
          取消
        </button>
      </footer>
    </div>
  )
}
