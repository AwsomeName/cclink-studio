import { useRepositoryPreview } from './use-repository-preview'
import type { useGithubAccount } from '../use-github-account'
import { useEffect, useState, useRef, type ReactNode } from 'react'

import { useMemoryLink } from './MemoryProposal'
import {
  memoryRepositoryName,
  isLegacyRepository,
  isPersonalRepository,
  hasLegacySelection,
  githubVerified,
  migrationProjection,
  projectionLimit,
  type Note,
  sameRepository,
  type MemoryView,
  type RepositoryChange,
  type RepositoryProgress,
} from '@shared/personal-memory'
import { useAppPageStore } from '../../stores/app-page-store'
import type { Run } from './DeploymentPanel'

type Mode = 'create' | 'existing'
export type RepoDraft = { account?: string; mode: Mode; name?: string; existing: string }
export const emptyRepoDraft: RepoDraft = { mode: 'create', existing: '' }
export function EntryPreview({
  entries,
  expanded = false,
  folder,
}: {
  entries: Note[]
  expanded?: boolean
  folder?: string
}) {
  return (
    <details open={expanded}>
      <summary aria-label={folder ? `查看「${folder}」的 ${entries.length} 条记忆` : undefined}>
        {folder ? '查看条目' : `影响 ${entries.length} 条记忆`}
      </summary>
      {entries.map((e) => (
        <details key={e.id}>
          <summary>
            {e.title} · v{e.version}
            {!e.enabled && ' · 已停用'}
          </summary>
          <pre>{e.text}</pre>
        </details>
      ))}
    </details>
  )
}
type Preview = {
  protection?: 'checking' | 'default' | 'unknown' | 'normal'
  keep?: boolean
  account?: string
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
    <div role="status" aria-live="polite" aria-atomic="true">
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
              <span className={step.stage > i + 1 ? 'good' : 'pm-step-state'}>
                {step.stage > i + 1 ? '✓ 已完成' : step.stage === i + 1 ? '进行中' : '等待'}
              </span>{' '}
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
      {preview.protection === 'checking' && <p>正在核实默认分支，可直接保留原分支。</p>}
      {preview.protection === 'default' && (
        <p className="warn">
          这是 GitHub 默认分支，暂不能删除。可直接保留，或先在 GitHub
          创建或选择其他默认分支，再重新预览。
        </p>
      )}
      {preview.protection === 'unknown' && (
        <p className="warn">暂时无法核实默认分支。建议保留，删除前将再次核实权限与分支。</p>
      )}
      <label className="pm-repo-choice">
        <input
          type="radio"
          name="cleanup"
          disabled={preview.protection === 'checking' || preview.protection === 'default'}
          checked={preview.deleteBranch}
          onChange={() => update({ ...preview, deleteBranch: true })}
        />
        <span>
          <b>
            {unbind && '同时'}删除原仓库的本机记忆分支 <code>{branch}</code>
            {preview.protection === 'normal' && '（推荐）'}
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
          checked={!preview.deleteBranch && (preview.protection !== 'checking' || !!preview.keep)}
          onChange={() => update({ ...preview, deleteBranch: false, keep: true })}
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
    (target && !githubVerified(data)) ||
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

function RepositoryHeader({
  title,
  back,
  close,
  background,
}: {
  title: string
  back?: () => void
  close?: () => void
  background?: boolean
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!background) heading.current?.focus({ preventScroll: true })
  }, [])
  return (
    <div className="pm-dialog-head">
      {back && <button onClick={back}>← 返回</button>}
      <h3 tabIndex={-1} ref={heading}>
        {title}
      </h3>
      {background && <button onClick={close}>返回记忆库并在后台继续</button>}
    </div>
  )
}
export function GithubPanel({
  draft,
  setDraft,
  data,
  run,
  close,
  notify,
  progress,
  status,
  summary,
  children,
}: {
  draft: RepoDraft
  setDraft: (draft: RepoDraft) => void
  data: MemoryView
  run: Run
  close: () => void
  notify: (text: string) => void
  progress?: RepositoryProgress
  status: ReturnType<typeof useGithubAccount>
  summary: ReactNode
  children: ReactNode
}) {
  const account = status ? (status.token ? status.username : '') : undefined
  const { mode, existing } = draft
  const defaultName = sameRepository(data.repository, account + '/my-memory')
    ? 'my-memory-2'
    : 'my-memory'
  const name = draft.name ?? defaultName
  const [preview, setPreview] = useState<Preview>()
  const [cleaning, setCleaning] = useState(false)
  const [cleaned, setCleaned] = useState<{ repository: string; action: 'retry' | 'ignore' }>()
  const [completed, setCompleted] = useState<RepositoryChange>()
  const { branch } = data
  const repository = data.repository ?? null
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
  const picking = !unbind && (!!preview || (!repository && !missingDestination))
  const unavailable = (candidate: string) => {
    if (sameRepository(candidate, repository ?? undefined) && (create || !!data.github.identity))
      return '新目标仓库与当前仓库相同，请更换其他仓库名或目标'
    if (isPersonalRepository(candidate, data)) return '请选择独立于「我的空间」的私有仓库'
    if (data.pendingCleanup?.some((item) => sameRepository(item.repository, candidate)))
      return '该仓库仍待清理，请先重试或忽略清理'
  }
  const invalid = fullName
    ? unavailable(fullName)
    : target.repository && account
      ? create
        ? '请输入有效的仓库名（仅字母、数字、点、横线或下划线，不能以 .git 结尾）'
        : '请输入或选择有效的 GitHub 私有仓库（owner/repo 或 HTTPS 地址）'
      : undefined
  const { repos, listState, verified, error, refresh } = useRepositoryPreview(
    picking ? account : undefined,
    preview?.revision ?? data.revision,
    create,
    invalid ? undefined : fullName,
    status?.generation,
  )
  const candidates = repos.filter((repo) => !unavailable(repo.fullName))
  const ready = !!account && !!fullName && !invalid && !!verified
  const inspecting = preview?.protection === 'checking'
  useEffect(() => {
    if (!inspecting || !preview) return
    let live = true
    const finish = (protection: Preview['protection']) => {
      if (live)
        setPreview(
          (p) => p && { ...p, protection, deleteBranch: protection === 'normal' && !p.keep },
        )
    }
    void window.cclinkStudio.personalApp
      .memory({ op: 'githubInspect', revision: preview.revision })
      .then((result) =>
        finish(
          'defaultBranch' in result ? (result.defaultBranch ? 'default' : 'normal') : 'unknown',
        ),
      )
      .catch(() => finish('unknown'))
    return () => {
      live = false
    }
  }, [inspecting, preview?.revision])
  const reset = () => {
    setPreview(undefined)
    setCleaned(undefined)
    setCompleted(undefined)
    notify('')
  }
  const open = (choice: Mode | 'unbind') => {
    if (!repository && !missingDestination) return
    reset()
    if (choice !== 'unbind') setDraft({ ...draft, mode: choice })
    const canInspect =
      !!repository &&
      !missingDestination &&
      !!data.github.identity &&
      account === data.github.identity.account
    setPreview({
      unbind: choice === 'unbind',
      previous: missingDestination ? null : repository,
      revision: data.revision,
      deleteBranch: false,
      account,
      protection: canInspect ? 'checking' : undefined,
      folders: data.folders.filter((f) => f.github).map((f) => f.id),
    })
  }
  useEffect(() => {
    if (!account) return
    const saved = useMemoryLink.getState().settingsReturnDraft
    if (!saved) return
    useMemoryLink.setState({ settingsReturnDraft: undefined })
    if (saved.account === account) setDraft(saved.draft)
  }, [account, setDraft])
  const settings = () => {
    // Carry only repository fields back from Settings, never credentials or prior verification.
    if (account) {
      const validAddress = memoryRepositoryName({ account, kind: 'existing', repository: existing })
      const validName = memoryRepositoryName({ account, kind: 'create', repository: name })
      useMemoryLink.setState({
        settingsReturnDraft: {
          account,
          draft: {
            mode,
            name: validName ? draft.name : undefined,
            existing: validAddress ? existing : '',
          },
        },
      })
    }
    setDraft(emptyRepoDraft)
    useAppPageStore.getState().openSettings('connections:github')
  }
  const submit = async () => {
    if (busy || (!unbind && !ready)) return
    const request: RepositoryChange = {
      ...(!unbind && verified ? { previewId: verified.id } : {}),
      op: 'githubRepo',
      revision: preview?.revision ?? data.revision,
      previous: preview?.previous ?? null,
      target: unbind ? null : target,
      folders: unbind ? [] : (preview?.folders ?? []),
      deleteBranch: preview?.deleteBranch ?? false,
    }
    notify('')
    if (!(await run(request))) return
    reset()
    setDraft(emptyRepoDraft)
    setCompleted(request)
  }
  const cleanup = async (repo: string, action: 'retry' | 'ignore') => {
    setCleaning(true)
    setCleaned(undefined)
    setCompleted(undefined)
    notify('')
    if (await run({ op: 'githubCleanup', repository: repo, revision: data.revision, action }))
      setCleaned({ repository: repo, action })
    setCleaning(false)
  }
  const result = completed
    ? changeNotice(data, completed)
    : cleaned &&
        !data.pendingCleanup?.some((item) => sameRepository(item.repository, cleaned.repository))
      ? cleaned.action === 'retry'
        ? `已核实原仓 ${cleaned.repository} 的本机记忆分支 ${branch} 已移除。`
        : `已忽略清理提示，可在 GitHub 的 ${cleaned.repository} 中手动删除分支 ${branch}。`
      : undefined
  if (progress)
    return (
      <>
        <RepositoryHeader
          key="progress"
          title={progress.target ? '正在切换记忆仓库…' : '正在解绑记忆仓库…'}
          close={close}
          background
        />
        <Progress step={progress} branch={branch} />
      </>
    )
  const tooLarge =
    preview &&
    !unbind &&
    new TextEncoder().encode(JSON.stringify(migrationProjection(data, preview.folders)))
      .byteLength > projectionLimit
  const blocked =
    !unbind &&
    (status?.gitAvailable === false
      ? 'Git 不可用，请先安装或恢复 Git'
      : data.personalUnavailable
        ? '暂时无法核实日记仓库，请检查「我的空间」目录'
        : tooLarge
          ? '单个目标超过 1.5 MB，请减少勾选范围'
          : undefined)
  const changeInput = (value: string) => {
    notify('')
    setDraft({ ...draft, [create ? 'name' : 'existing']: value })
  }
  const picker = (
    <>
      <div className="pm-repo-tabs">
        <button
          aria-pressed={create}
          onClick={() => {
            setDraft({ ...draft, mode: 'create' })
            notify('')
          }}
        >
          <b>一键新建私有仓库（推荐）</b>
          <small>在 {account} 下新建专属私有仓，同名防覆盖</small>
        </button>
        <button
          aria-pressed={!create}
          onClick={() => {
            setDraft({ ...draft, mode: 'existing' })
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
        {!create &&
          (candidates.length ? (
            <select
              aria-label="从已有私有仓库中选择"
              value={
                candidates.find((repo) => sameRepository(repo.fullName, fullName))?.fullName ?? ''
              }
              onChange={(e) => changeInput(e.target.value)}
            >
              <option value="">选择私有仓库或在下方手动输入</option>
              {candidates.map((repo) => (
                <option value={repo.fullName} key={repo.repositoryId}>
                  {repo.fullName}
                </option>
              ))}
            </select>
          ) : (
            <small role="status">
              {listState === 'failed'
                ? '未能获取仓库列表，可手动输入仓库地址。'
                : listState === 'loaded'
                  ? '没有可选的私有仓库，可手动输入仓库地址。'
                  : !error && '正在读取私有仓库列表…'}
            </small>
          ))}
        <div className="pm-row pm-github-repo">
          <input
            id="pm-repo-name"
            maxLength={create ? 100 : 200}
            aria-invalid={!!invalid || !!error}
            aria-describedby="pm-repo-hint"
            spellCheck={false}
            autoComplete="off"
            placeholder={create ? 'my-memory' : 'owner/repo 或 https://github.com/owner/repo'}
            value={create ? name : existing}
            onChange={(e) => changeInput(e.target.value)}
          />
          {!preview && (
            <button
              className="primary"
              disabled={busy || !!blocked || !ready}
              onClick={() => void submit()}
            >
              {create ? '一键新建并绑定' : '校验并绑定'}
            </button>
          )}
        </div>
        <div id="pm-repo-hint">
          {invalid ? (
            <p role="alert">{invalid}</p>
          ) : error ? (
            <p role="alert">
              {error} <button onClick={refresh}>重新核对</button>
            </p>
          ) : fullName && !verified ? (
            <small>正在核实 GitHub 账号和目标…</small>
          ) : (
            ready &&
            verified && (
              <small>
                已核实账号 ID {verified.accountId}
                {verified.repositoryId && ' · 仓库 ID ' + verified.repositoryId}{' '}
                <button
                  onClick={() => {
                    notify('')
                    refresh()
                  }}
                >
                  重新核对
                </button>
              </small>
            )
          )}
          <small>
            {create ? (
              <>
                {fullName && !invalid && (
                  <>
                    将创建私有仓库 <b>{fullName}</b> ·{' '}
                  </>
                )}
                同名已存在时不会自动复用或覆盖
              </>
            ) : (
              <>
                {ready ? '已核验' : '将核验'}
                {fullName && !invalid && <b> {fullName} </b>}仓库私有性与写入权限，公开仓库将被拒绝
              </>
            )}
            {preview && (
              <>
                {' '}
                · 写入分支 <code>{branch}</code>
              </>
            )}
            。仓库读者可见。{preview && '空仓首次推送将自动设为默认分支。'}
            {!create && '重新绑定保留分支会按本次范围更新，未选内容将从当前快照移除。'}
          </small>
        </div>
      </div>
    </>
  )
  if (preview) {
    const stale =
      ((!unbind || preview.deleteBranch) && preview.account !== account) ||
      preview.revision !== data.revision ||
      preview.previous !== (missingDestination ? null : repository)
    const options = preview.protection ? (
      <CleanupOptions branch={branch} preview={preview} update={setPreview} />
    ) : (
      <p className="warn">
        原目标或授权账号未核实，仅停止同步。原分支可能仍可见，请自行在 GitHub 核对。
      </p>
    )
    const confirm = preview.deleteBranch
      ? create
        ? '确认新建并剥离迁移'
        : '确认切换并剥离迁移'
      : create
        ? '确认新建并切换'
        : '确认切换仓库'
    const title = unbind
      ? '解绑 GitHub 记忆仓库'
      : legacy && (preview.deleteBranch || (inspecting && !preview.keep))
        ? create
          ? '一键剥离并新建独立仓库'
          : '剥离并绑定已有私有仓库'
        : create
          ? '更换并新建独立私有仓库'
          : '更换为已有私有仓库'
    return (
      <>
        <RepositoryHeader key="preview" title={title} back={reset} />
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
                {data.personalRepository && (
                  <>
                    请核对「我的空间」仓库 <code>{data.personalRepository}</code> 是否为原仓库。
                  </>
                )}
              </p>
            ) : (
              <p>
                当前原仓库 <code>{preview.previous}</code>（原 Git 仓库本体及日记内容
                <b>不会被删除</b>）
              </p>
            )}
            <b>1. 目标新仓库</b>
            {picker}
            <div className="pm-repo-card">
              <div className="pm-row">
                <b>2. 保留并迁移到新仓库的文件夹（已选 {preview.folders.length} 个）</b>
                <span className="spacer" />
                <small>无需先取消再重选</small>
              </div>
              {data.folders.map((f) => {
                const entries = data.entries.filter((e) => e.folder === f.id)
                return (
                  <div className="pm-migration-folder" key={f.id}>
                    <label className="pm-repo-folder">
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
                        {entries.length} 条{f.github && ' · 原已勾选'}
                      </small>
                    </label>
                    {entries.length > 0 && <EntryPreview entries={entries} folder={f.name} />}
                  </div>
                )
              })}
              <small>新仓库核验通过后，按以上范围重新同步并核实，不沿用原仓库的旧成功记录。</small>
            </div>
            {preview.previous && (
              <div className="pm-repo-card">
                <b>
                  3. 原仓库 <code>{preview.previous}</code> 处理方式
                </b>
                {options}
              </div>
            )}
          </>
        )}
        {blocked && <p role="alert">{blocked}</p>}
        {stale && <p role="alert">账号或记忆已变化，请返回后重新预览。</p>}
        <div className="pm-row">
          {!unbind && (
            <small>
              {inspecting && !preview.keep
                ? '正在核实原仓库默认分支'
                : preview.deleteBranch
                  ? '先建仓或校验并核实同步，再清理原仓分支'
                  : preview.previous
                    ? '绑定新仓库并核实同步，保留原仓分支'
                    : '绑定新仓库并核实同步'}
            </small>
          )}
          <span className="spacer" />
          <button onClick={reset}>取消</button>
          <button
            className={unbind ? 'pm-danger' : 'primary'}
            disabled={
              busy ||
              (inspecting && !preview.keep) ||
              stale ||
              !!blocked ||
              (!unbind && (!ready || !account))
            }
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
      <RepositoryHeader key="main" title="GitHub 私有备份" />
      {(repository || missingDestination) && summary}
      {blocked && <p role="alert">{blocked}</p>}
      {account !== undefined &&
        data.github.identity &&
        data.github.identity.account !== account && (
          <p className="warn">
            原授权账号为 {data.github.identity.account}，请切回并重新核对。也可仅解绑并保留原分支。
          </p>
        )}
      {data.github.origin === 'independent' && isPersonalRepository(data.repository, data) && (
        <p className="warn">与日记仓库重合，已暂停上传，请更换记忆仓库。</p>
      )}
      {data.pendingCleanup?.map((item) => (
        <div key={item.repository} className="pm-repo-card pm-repo-warning">
          <b>{item.waitingFor ? '新仓库尚未核实，原仓分支已保留' : '原仓库记忆分支未清理成功'}</b>
          <p>
            {data.repository
              ? item.waitingFor
                ? `已绑定 ${data.repository}，同步尚未核实。`
                : githubVerified(data)
                  ? `当前仓库 ${data.repository} 已生效，清理失败不会回滚新仓库。`
                  : `当前已绑定 ${data.repository}，清理失败不会回滚新仓库，请核对同步状态。`
              : '已停止同步。'}
            {item.identity && <>原授权账号 {item.identity.account}。</>}原仓库{' '}
            <code>{item.repository}</code> 的分支 <code>{branch}</code> 可能仍可见。
            {item.waitingFor
              ? `请先核实 ${item.waitingFor} 的同步结果。`
              : (item.error ??
                '请检查网络、写入权限和分支状态。若为默认分支，需先在 GitHub 更改默认分支。')}
          </p>
          <div className="pm-row">
            <button
              className="primary"
              disabled={
                busy ||
                item.manual ||
                !!item.waitingFor ||
                !account ||
                (!!item.identity && item.identity.account !== account)
              }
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
            {status?.error && <p role="alert">{status.error}</p>}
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
              记忆仍在「我的空间」仓库的专用分支，已暂停上传。可一步新建独立私有仓库（默认{' '}
              <code>{defaultName}</code>），保留已选文件夹并自动迁移。
              <b>不删除原仓库，不改动日记。</b>
              {data.github.identity ? (
                <>
                  可单独清理本机记忆分支 <code>{branch}</code>。
                </>
              ) : (
                '历史授权无法核实，原分支将保留，请自行核对。'
              )}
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
        {account && repository && !legacy && !data.github.identity && (
          <button
            disabled={busy}
            onClick={() => {
              open('existing')
              setDraft({ ...draft, mode: 'existing', existing: repository })
            }}
          >
            重新核对并绑定
          </button>
        )}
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
