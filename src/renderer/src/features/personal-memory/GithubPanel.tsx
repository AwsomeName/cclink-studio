import { useEffect, useState, type ReactNode } from 'react'
import {
  memoryRepositoryName,
  repositoryProgress,
  isLegacyRepository,
  isPersonalRepository,
  hasLegacySelection,
  previewRepository,
  needsGithubVerification,
  sameRepository,
  type MemoryView,
  type RepositoryChange,
  type RepositoryProgress,
} from '@shared/personal-memory'
import { useAppPageStore } from '../../stores/app-page-store'
import type { Run } from './DeploymentPanel'

type Mode = 'create' | 'existing'
type Preview = {
  unbind: boolean
  revision: number
  previous: string | null
  folders: string[]
  deleteBranch: boolean
}

function Progress({ step, branch }: { step: RepositoryProgress; branch: string }) {
  const steps = [
    step.target && (step.create ? '新建并校验私有仓库 ' : '校验私有仓库和写入权限 ') + step.target,
    !step.target
      ? '解绑仓库并取消所有文件夹的 GitHub 勾选'
      : step.previous
        ? `绑定新仓库并同步核实 ${step.folders} 个已选文件夹（${step.entries} 条）`
        : '绑定独立仓库并准备分支 ' + branch,
    step.previous &&
      (step.deleteBranch
        ? `删除原仓 ${step.previous} 的本机记忆分支 ${branch}（不删除原仓库）`
        : `停止向原仓 ${step.previous} 写入，保留原分支快照`),
  ]
  return (
    <div role="status">
      <h3>{step.target ? '正在切换记忆仓库…' : '正在解绑记忆仓库…'}</h3>
      {step.previous && step.target && (
        <p>先确保新仓库就绪，再处理原仓库本机分支，不会删除原仓库。</p>
      )}
      {steps.map(
        (text, i) =>
          text && (
            <div
              className="pm-repo-card"
              key={i}
              aria-current={step.stage === i + 1 ? 'step' : undefined}
            >
              {step.stage > i + 1 ? '✓' : step.stage === i + 1 ? '◌' : '·'}{' '}
              {step.previous && step.target && `阶段 ${i + 1}/3 · `}
              {text}
            </div>
          ),
      )}
    </div>
  )
}

function CleanupOptions({
  branch,
  preview,
  update,
}: {
  branch: string
  preview: Preview
  update: (next: Preview) => void
}) {
  const { unbind } = preview
  return (
    <>
      <label className="pm-repo-choice">
        <input
          type="radio"
          name="cleanup"
          checked={preview.deleteBranch}
          onChange={() => update({ ...preview, deleteBranch: true })}
        />
        <span>
          <b>
            {unbind && '同时'}删除原仓库的本机记忆分支 <code>{branch}</code>（推荐）
          </b>
          <small>
            仅删除本机专用分支，不删除原仓库，不改动 main、日记、计划和其他设备分支。Git
            历史仍可能保留旧提交。其他设备需各自切换。
          </small>
        </span>
      </label>
      <label className="pm-repo-choice">
        <input
          type="radio"
          name="cleanup"
          checked={!preview.deleteBranch}
          onChange={() => update({ ...preview, deleteBranch: false })}
        />
        <span>
          <b>{unbind ? '仅解绑，保留远端分支快照' : '仅切换新仓库，保留原仓分支不动'}</b>
          <small>停止向原仓库写入，原仓已有记忆快照仍对仓库读者可见。</small>
        </span>
      </label>
    </>
  )
}

function changeNotice(data: MemoryView, request: RepositoryChange) {
  const { previous, target, deleteBranch } = request
  if (target ? !sameRepository(data.repository, memoryRepositoryName(target)) : data.repository)
    return
  if (
    data.github.error ||
    needsGithubVerification(data) ||
    data.pendingCleanup?.some((item) => item.repository === previous)
  )
    return
  if (!previous)
    return target
      ? `已绑定独立私有仓库 ${data.repository}，可在下方调整同步范围。`
      : '已取消 GitHub 同步勾选。'
  const cleanup = deleteBranch ? '已清理本机记忆分支' : '已保留原仓分支快照'
  return target
    ? `已切换至独立仓库 ${data.repository}，停止向 ${previous} 写入，${cleanup}。其他设备需分别切换目标。`
    : `已解绑 ${previous}，${cleanup}。本机记忆和文件夹已保留。`
}

export function GithubPanel({
  data,
  run,
  close,
  notify,
  header,
  summary,
  children,
}: {
  data: MemoryView
  run: Run
  close: () => void
  notify: (text: string) => void
  header: ReactNode
  summary: ReactNode
  children: ReactNode
}) {
  const [account, setAccount] = useState<string>()
  const [repos, setRepos] = useState<string[]>([])
  const [preview, setPreview] = useState<Preview>()
  const [mode, setMode] = useState<Mode>('create')
  const [name, setName] = useState('my-memory')
  const [existing, setExisting] = useState('')
  const [submitting, setSubmitting] = useState<RepositoryProgress>()
  const [cleaning, setCleaning] = useState(false)
  const [message, setMessage] = useState('')
  const [completed, setCompleted] = useState<RepositoryChange>()
  const { branch } = data
  const repository = data.repository ?? previewRepository(data, data) ?? null
  const missingDestination = hasLegacySelection(data)
  const legacy = isLegacyRepository(data)
  const busy = cleaning || data.running.includes('github')
  const create = mode === 'create'
  const unbind = preview?.unbind
  const target = {
    kind: mode,
    account: account ?? '',
    repository: (create ? name : existing).trim(),
  }
  const fullName = memoryRepositoryName(target)
  useEffect(() => {
    let live = true
    void window.cclinkStudio.gitBackup
      .getAccountStatus()
      .then((status) => {
        if (live) setAccount(status.tokenConfigured ? status.username : '')
      })
      .catch(() => {
        if (live) setAccount('')
      })
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    if (!account || create) return
    let live = true
    void window.cclinkStudio.gitBackup
      .listPrivateRepositories()
      .then((result) => {
        if (live && result.success && result.username?.toLowerCase() === account.toLowerCase())
          setRepos(result.repositories?.map((r) => r.fullName) ?? [])
      })
      .catch(() => {
        /* The input still accepts a full repository address. */
      })
    return () => {
      live = false
    }
  }, [account, create])
  const reset = () => {
    setPreview(undefined)
    setMode('create')
    setName('my-memory')
    setExisting('')
    setMessage('')
    setCompleted(undefined)
    notify('')
  }
  const open = (choice: Mode | 'unbind') => {
    if (!repository && !missingDestination) return
    reset()
    if (choice !== 'unbind') setMode(choice)
    setPreview({
      unbind: choice === 'unbind',
      previous: repository,
      revision: data.revision,
      deleteBranch: !!repository && !missingDestination,
      folders: data.folders.filter((f) => f.github).map((f) => f.id),
    })
  }
  const settings = () => {
    close()
    useAppPageStore.getState().openSettings('connections:github')
  }
  const submit = async () => {
    if (!unbind) {
      if (!fullName)
        return notify(
          create
            ? '请输入有效的仓库名（仅字母、数字、点、横线或下划线）'
            : '请输入或选择有效的 GitHub 私有仓库（owner/repo 或 HTTPS 地址）',
        )
      if (sameRepository(fullName, repository ?? undefined))
        return notify('新目标仓库与当前仓库相同，请更换其他仓库名或目标')
      if (isPersonalRepository(fullName, data)) return notify('请选择独立于「我的空间」的私有仓库')
    }
    const request: RepositoryChange = {
      op: 'githubRepo',
      revision: preview?.revision ?? data.revision,
      previous: preview?.previous ?? null,
      target: unbind ? null : target,
      folders: unbind ? [] : (preview?.folders ?? []),
      deleteBranch: preview?.deleteBranch ?? false,
    }
    notify('')
    setSubmitting(repositoryProgress(data, request))
    const ok = await run(request)
    setSubmitting(undefined)
    if (!ok) return
    reset()
    setCompleted(request)
  }
  const cleanup = async (repo: string, action: 'retry' | 'ignore') => {
    setCleaning(true)
    setMessage('')
    setCompleted(undefined)
    if (await run({ op: 'githubCleanup', repository: repo, revision: data.revision, action }))
      setMessage(
        action === 'retry'
          ? `已核实原仓 ${repo} 的本机记忆分支 ${branch} 已移除。`
          : `已忽略清理提示，可在 GitHub 的 ${repo} 中手动删除分支 ${branch}。`,
      )
    setCleaning(false)
  }
  const result = completed ? changeNotice(data, completed) : message
  const progress = data.githubProgress ?? submitting
  if (progress) return <Progress step={progress} branch={branch} />
  const picker = (
    <>
      <div className="pm-repo-tabs">
        <button
          aria-pressed={create}
          onClick={() => {
            setMode('create')
            notify('')
          }}
        >
          <b>一键新建私有仓库（推荐）</b>
          <small>在 {account} 下新建专属私有仓，同名防覆盖</small>
        </button>
        <button
          aria-pressed={!create}
          onClick={() => {
            setMode('existing')
            notify('')
          }}
        >
          <b>绑定已有私有仓库</b>
          <small>选择或输入已有的 GitHub 私有仓</small>
        </button>
      </div>
      <div className={preview ? '' : 'pm-repo-card'}>
        <small>
          <label htmlFor="pm-repo-name">
            {create
              ? preview
                ? '新独立仓库名'
                : '新私有仓库名'
              : '选择或输入已有 GitHub 私有仓库'}
          </label>
        </small>
        <div className="pm-row pm-github-repo">
          <input
            id="pm-repo-name"
            maxLength={create ? 100 : 200}
            list={create ? undefined : 'pm-private-repos'}
            placeholder={create ? 'my-memory' : 'owner/repo 或 https://github.com/owner/repo'}
            value={create ? name : existing}
            onChange={(e) => {
              notify('')
              if (create) setName(e.target.value)
              else setExisting(e.target.value)
            }}
          />
          {!create && (
            <datalist id="pm-private-repos">
              {repos
                .filter(
                  (repo) =>
                    !isPersonalRepository(repo, data) &&
                    !sameRepository(repo, repository ?? undefined),
                )
                .map((repo) => (
                  <option value={repo} key={repo} />
                ))}
            </datalist>
          )}
          {!preview && (
            <button
              className="primary"
              disabled={busy || !target.repository}
              onClick={() => void submit()}
            >
              {create ? '一键新建并绑定' : '校验并绑定'}
            </button>
          )}
        </div>
        <small>
          {create ? (
            <>
              将创建私有仓库{' '}
              <b>
                {account}/{name.trim()}
              </b>{' '}
              · 同名已存在时不会自动复用
            </>
          ) : (
            <>将核验{fullName && <b> {fullName} </b>}仓库私有性与写入权限，公开仓库将被拒绝</>
          )}
          {preview && (
            <>
              {' '}
              · 写入分支 <code>{branch}</code>
            </>
          )}
          。仓库读者可见。
        </small>
      </div>
    </>
  )
  if (preview) {
    const stale = preview.revision !== data.revision || preview.previous !== repository
    const options = preview.previous && (
      <CleanupOptions branch={branch} preview={preview} update={setPreview} />
    )
    const confirm = preview.deleteBranch
      ? create
        ? '确认新建并剥离迁移'
        : '确认切换并剥离迁移'
      : create
        ? '确认新建并切换'
        : '确认切换仓库'
    return (
      <>
        <button className="pm-close" onClick={reset}>
          关闭
        </button>
        <div className="pm-row">
          <button onClick={reset}>← 返回</button>
          <h3>
            {unbind
              ? '解绑 GitHub 记忆仓库'
              : legacy
                ? create
                  ? '一键剥离并新建独立仓库'
                  : '剥离并绑定已有私有仓库'
                : create
                  ? '更换并新建独立私有仓库'
                  : '更换并绑定已有私有仓库'}
          </h3>
        </div>
        {unbind ? (
          <>
            <p>
              解绑后将停止后续上传，并取消所有文件夹的 GitHub 同步勾选。本机记忆原文与 Agent
              搜索范围不受影响。
              {preview.previous && (
                <>
                  原仓库 <code>{preview.previous}</code>。
                </>
              )}
            </p>
            {options}
          </>
        ) : (
          <>
            {missingDestination ? (
              <p>
                原同步目标缺失，已暂停上传。
                {repository && (
                  <>
                    请核对「我的空间」仓库 <code>{repository}</code> 是否为原仓库。
                  </>
                )}
              </p>
            ) : (
              <p>
                当前原仓库 <code>{preview.previous}</code>（原 Git 仓库本体及日记内容
                <b>不会被删除</b>）
              </p>
            )}
            {picker}
            <div className="pm-repo-card">
              <div className="pm-row">
                <b>1. 保留并迁移到新仓库的文件夹（已选 {preview.folders.length} 个）</b>
                <span className="spacer" />
                <small>无需先取消再重选</small>
              </div>
              {data.folders.map((f) => (
                <label key={f.id} className="pm-repo-folder">
                  <input
                    type="checkbox"
                    checked={preview.folders.includes(f.id)}
                    onChange={(e) =>
                      setPreview({
                        ...preview,
                        folders: e.target.checked
                          ? [...preview.folders, f.id]
                          : preview.folders.filter((id) => id !== f.id),
                      })
                    }
                  />
                  <b>{f.name}</b>
                  <small>
                    {data.entries.filter((e) => e.folder === f.id).length} 条
                    {f.github && ' · 原已勾选'}
                  </small>
                </label>
              ))}
              <small>新仓库核验通过后，按以上范围重新同步并核实，不沿用原仓库的旧成功记录。</small>
            </div>
            {preview.previous && (
              <div className="pm-repo-card">
                <b>
                  2. 原仓库 <code>{preview.previous}</code> 处理方式
                </b>
                {options}
              </div>
            )}
          </>
        )}
        {stale && <p role="alert">记忆已变化，请返回后重新预览。</p>}
        <div className="pm-row">
          {!unbind && (
            <small>
              {preview.deleteBranch
                ? '先建仓或校验并核实同步，再清理原仓分支'
                : '绑定新仓库并核实同步，保留原仓分支'}
            </small>
          )}
          <span className="spacer" />
          <button onClick={reset}>取消</button>
          <button
            className={unbind ? 'pm-danger' : 'primary'}
            disabled={busy || stale || (!unbind && !target.repository)}
            onClick={() => void submit()}
          >
            {unbind ? '确认解绑' : confirm}
          </button>
        </div>
      </>
    )
  }
  return (
    <>
      <button className="pm-close" onClick={close}>
        关闭
      </button>
      {header}
      {(repository || missingDestination) && summary}
      {data.pendingCleanup?.map((item) => (
        <div key={item.repository} className="pm-repo-card pm-repo-warning">
          <b>{item.waitingFor ? '新仓库尚未核实，原仓分支已保留' : '原仓库记忆分支未清理成功'}</b>
          <p>
            {data.repository ? `当前仓库 ${data.repository} 已生效。` : '已停止同步。'}
            原仓库 <code>{item.repository}</code> 的分支 <code>{branch}</code> 可能仍可见。
            {item.waitingFor
              ? `请先核实 ${item.waitingFor} 的同步结果。`
              : (item.error ??
                '请检查网络、写入权限和分支状态。若为默认分支，需先在 GitHub 更改默认分支。')}
          </p>
          <div className="pm-row">
            <button
              className="primary"
              disabled={busy || !!item.waitingFor || !account}
              onClick={() => void cleanup(item.repository, 'retry')}
            >
              重试删除原仓分支
            </button>
            <button disabled={busy} onClick={() => void cleanup(item.repository, 'ignore')}>
              忽略，我自行在 GitHub 处理
            </button>
          </div>
        </div>
      ))}
      {account === undefined ? (
        <p>正在检查 GitHub 连接…</p>
      ) : !account ? (
        <>
          <div className="pm-repo-card">
            <b>先连接 GitHub 账号</b> <span className="pm-repo-badge">未连接账号</span>
            <p>
              个人记忆使用独立的 GitHub 私有仓库单向备份，不复用「我的空间」仓库。配置 GitHub Token
              后即可一键新建私有仓库。
            </p>
            <button className="primary" onClick={settings}>
              配置 GitHub 连接
            </button>
          </div>
        </>
      ) : !repository && !missingDestination ? (
        <>
          <div className="pm-row">
            <b>GitHub</b>
            <span className="pm-repo-badge">未绑定独立仓库</span>
            <small>账号 · {account}</small>
          </div>
          <p>
            绑定独立的 GitHub 私有仓库，单向备份至本机专用分支 <code>{branch}</code>
            （空仓首次推送将自动设为默认分支）。不与「我的空间」共用仓库。
          </p>
          {picker}
        </>
      ) : legacy ? (
        <div className="pm-repo-card pm-repo-warning">
          <b>建议剥离为独立记忆仓库</b>
          {missingDestination ? (
            <p>
              保留了历史文件夹勾选，但缺少原同步目标。请重新核对仓库和同步范围，确认前不会上传。
            </p>
          ) : (
            <p>
              当前记忆仍寄存在「我的空间」仓库的专用分支里。可一步新建独立私有仓库（默认{' '}
              <code>my-memory</code>），保留已选文件夹并自动迁移。原仓库<b>不会被删除</b>
              ，仅摘除本机记忆分支 <code>{branch}</code>。
            </p>
          )}
          <div className="pm-row">
            <button className="primary" disabled={busy} onClick={() => open('create')}>
              一键剥离并新建独立仓库
            </button>
            <button disabled={busy} onClick={() => open('existing')}>
              剥离并绑定已有仓库
            </button>
          </div>
        </div>
      ) : (
        <p>单向备份至独立私有仓库的本机专用分支。仓库读者可见，移除后 Git 历史仍可能保留。</p>
      )}
      <div className="pm-row">
        {account && repository && !legacy && (
          <button className="primary" disabled={busy} onClick={() => open('create')}>
            更换仓库（可一键新建）
          </button>
        )}
        {account && <button onClick={settings}>配置 GitHub 连接</button>}
        {(repository || missingDestination) && (
          <button disabled={busy} onClick={() => open('unbind')}>
            {legacy ? '解绑并剥离' : '解绑仓库'}
          </button>
        )}
      </div>
      {result && (
        <div className="pm-repo-card good" role="status">
          {result}
        </div>
      )}
      {children}
    </>
  )
}
