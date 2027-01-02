import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  githubVerified,
  isLegacyRepository,
  type MemoryView,
  type RepositoryProgress,
} from '@shared/personal-memory'
import type { CloudChecks, CloudSnapshot } from '@shared/ipc/cloud-services'
import {
  CloudflareConnectionForm,
  CloudChecksRow,
  connectionName,
  connectionChecks,
} from '../../components/settings/CloudflareSettings'
import { useGithubAccount } from '../use-github-account'
import { GithubPanel, emptyRepoDraft, type RepoDraft } from './GithubPanel'
import { DeploymentPanel } from './DeploymentPanel'
import { KnowledgePanel } from './KnowledgePanel'
import { FolderMatrix } from './FolderMatrix'
import type { EditorRun } from './use-folder-draft'
import { MemoryDialog, DialogHeader } from './MemoryDialog'

const tabs = {
  knowledge: ['1. Agent 知识库', 'Cloudflare AI Search · 中文混合检索'],
  github: ['2. GitHub 私有备份', '独立私有仓库 · 本机专用分支'],
  cloudflare: ['3. 手机只读阅读页', '可选 · Access 本人邮箱验证'],
}
export type Capability = keyof typeof tabs

function ConnectionDialog({
  requested,
  snapshot,
  saved,
  rechecked,
  close: dismiss,
}: {
  requested: string
  snapshot?: CloudSnapshot
  saved: (value: CloudSnapshot, account: string) => void
  rechecked: (checks: CloudChecks, verified?: string) => void
  close: (busy: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const close = () => dismiss(busy)
  const [writable, setWritable] = useState(false)
  useEffect(() => {
    void window.cclinkStudio.credentials
      ?.getStatus()
      .then((s) => setWritable(s.status === 'ready'))
      .catch(() => setWritable(false))
  }, [])
  return (
    <MemoryDialog close={close} error="">
      <DialogHeader title="Cloudflare 统一连接" close={close} />
      <CloudflareConnectionForm
        busy={busy}
        setBusy={setBusy}
        writable={writable}
        setDirty={ignore}
        refresh={refresh}
        memory={{ requested, snapshot, saved, rechecked }}
      />
    </MemoryDialog>
  )
}
const ignore = () => {}
const refresh = async () => {}

export function MemoryCloudPanel({
  data,
  run,
  cap,
  manage,
  summary,
  draft,
  setDraft,
  progress,
  notify,
}: {
  data: MemoryView
  run: EditorRun
  cap: Capability
  manage: (cap?: Capability) => void
  summary: ReactNode
  draft: RepoDraft
  setDraft: (draft: RepoDraft) => void
  progress?: RepositoryProgress
  notify: (text: string) => void
}) {
  const status = useGithubAccount()
  const githubAccount = status?.token ? status.username : undefined
  useEffect(() => {
    if (githubAccount && draft.account && draft.account !== githubAccount) setDraft(emptyRepoDraft)
  }, [draft.account, githubAccount, setDraft])
  const [cloud, setCloud] = useState<CloudSnapshot>()
  const [error, setError] = useState(false)
  const [dialog, setDialog] = useState<{ account: string; ticket: number }>()
  const [selected, choose] = useState<string>()
  const selection = useRef(0)
  const configure = (account?: string) => {
    const ticket = ++selection.current
    setDialog(account === undefined ? undefined : { account, ticket })
  }
  const request = useRef(0)
  const load = useCallback(async () => {
    const ticket = ++request.current
    try {
      const r = await window.cclinkStudio.cloudServices.settings({ action: 'list' })
      if (ticket !== request.current) return
      if (!r.ok) throw Error()
      setError(false)
      setCloud((old) => ({
        ...r.value,
        checks: connectionChecks(
          old,
          r.value.accounts.find((a) => a.account === old?.checks?.account),
        ),
      }))
    } catch {
      if (ticket === request.current) {
        setError(true)
        setCloud(undefined)
      }
    }
  }, [])
  useEffect(() => {
    void load()
    window.addEventListener('focus', load)
    return () => {
      request.current++
      window.removeEventListener('focus', load)
    }
  }, [load])
  const accounts = cloud?.accounts ?? []
  const k = data.knowledge,
    d = data.deploy
  const valid = accounts.filter((a) => a.configured && a.verified)
  const bound = [...new Set([k.account, d?.account].filter((id): id is string => !!id))]
  const preferred =
    selected !== undefined && (selected === '' || valid.some((a) => a.account === selected))
      ? selected
      : bound.length === 1 && valid.some((a) => a.account === bound[0])
        ? bound[0]
        : valid.length === 1
          ? valid[0].account
          : ''

  const primary = (cap === 'cloudflare' ? d?.account : k.account) ?? preferred
  const ids = [...new Set([...bound, preferred].filter(Boolean))]
  if (!ids.length) ids.push(accounts.length === 1 ? accounts[0].account : '')
  const verified =
    githubVerified(data) && !!status?.token && status.username === data.github.identity?.account
  const badges = {
    knowledge: k.ready
      ? '已就绪 · 索引 ' + k.indexed + ' 条'
      : k.instance
        ? '启用未完成'
        : '待启用',
    github: verified
      ? '已核实 ' + data.github.copies.length + ' 条'
      : isLegacyRepository(data)
        ? '历史共仓 · 已暂停'
        : data.repository
          ? '待核实'
          : '未绑定',
    cloudflare: d?.error
      ? '部署失败'
      : d?.step === 5
        ? '已部署'
        : d?.challenge
          ? '等待本人登录'
          : d
            ? '部署未完成'
            : '未开启（可选）',
  }
  const props = { data, run, accounts, configure }
  const matrix = (
    <FolderMatrix key={cap} data={data} run={run} purpose={cap} githubAccount={githubAccount} />
  )
  return (
    <div className="pm-cloud" role="tabpanel" aria-label="云同步与知识库">
      <div className="pm-connections">
        <div className="pm-card">
          <div className="pm-row">
            <b className="pm-logo">CF</b>
            <strong>Cloudflare 统一连接</strong>
            <span className="spacer" />
            {error
              ? '读取失败'
              : !cloud
                ? '读取中…'
                : !accounts.length && !bound.length
                  ? '未连接'
                  : null}
          </div>
          {ids.map((id) => {
            const a = accounts.find((v) => v.account === id)
            const checks = cloud?.checks?.account === id ? cloud.checks : undefined
            return (
              <div key={id}>
                <div className="pm-row">
                  <small>
                    {[k.account === id && '知识库', d?.account === id && '阅读页']
                      .filter(Boolean)
                      .join(' / ')}{' '}
                    {a
                      ? connectionName(a)
                      : id
                        ? '…' + id.slice(-6)
                        : accounts.length
                          ? '请选择连接'
                          : '同账号共用一个 Token'}
                  </small>
                  {cloud && id && (
                    <small className={a?.verified ? 'good' : 'warn'}>
                      {a?.verified && a.configured
                        ? '已验证 · ' + new Date(a.verified).toLocaleString()
                        : a?.configured
                          ? '已保存待验证'
                          : '已断开'}
                    </small>
                  )}
                  <span className="spacer" />
                  <button onClick={() => configure(id)}>
                    {!id && !accounts.length
                      ? '连接 Cloudflare'
                      : id && !a?.configured
                        ? '补充 Token'
                        : '管理连接'}
                  </button>
                </div>
                {a && <CloudChecksRow account={a} checks={checks} />}
              </div>
            )
          })}
          {(valid.length > 1 || (valid.length === 1 && !preferred)) &&
            (!k.account || !d?.account) && (
              <label>
                新能力默认连接
                <select
                  value={preferred}
                  onChange={(e) => {
                    selection.current++
                    choose(e.target.value)
                  }}
                >
                  <option value="">请选择账号</option>
                  {valid.map((a) => (
                    <option key={a.account} value={a.account}>
                      {connectionName(a)}
                    </option>
                  ))}
                </select>
              </label>
            )}
        </div>
        <div className="pm-card">
          <div className="pm-row">
            <b className="pm-logo gh">GH</b>
            <strong>GitHub 私有仓库</strong>
            <span className="spacer" />
            <button onClick={() => manage('github')}>管理</button>
          </div>
          <div className={verified ? 'good' : ''}>
            {badges.github} ·{' '}
            {status?.error ?? (!status ? '读取中…' : status.token ? status.username : '未连接')}
          </div>
          <p>
            {data.repository
              ? data.repository + ' / ' + data.branch
              : '记忆单独备份，不混用日记仓库。'}
          </p>
          {data.github.error && <small className="warn">{data.github.error}</small>}
        </div>
      </div>
      <div className="pm-tabs" role="tablist" aria-label="云能力">
        {(Object.keys(tabs) as Capability[]).map((t) => (
          <button
            key={t}
            role="tab"
            aria-label={tabs[t][0]}
            aria-selected={cap === t}
            onClick={() => manage(t)}
          >
            <strong>{tabs[t][0]}</strong>{' '}
            <span
              className={
                'pm-repo-badge' +
                (t === 'knowledge' && k.ready
                  ? ' good'
                  : t === 'cloudflare' && d?.error
                    ? ' warn'
                    : '')
              }
            >
              {badges[t]}
            </span>
            <small>{tabs[t][1]}</small>
          </button>
        ))}
      </div>
      <div className="pm-card pm-cap" role="tabpanel" aria-label={tabs[cap][0]}>
        {cap === 'github' ? (
          <GithubPanel
            {...{ data, run, progress, notify, summary, status }}
            draft={draft.account === githubAccount ? draft : emptyRepoDraft}
            setDraft={(next) => setDraft({ ...next, account: githubAccount })}
            close={() => manage()}
          >
            {matrix}
          </GithubPanel>
        ) : (
          <CloudCapability key={cap} {...props} cap={cap} primary={primary} summary={summary}>
            {matrix}
          </CloudCapability>
        )}
      </div>
      {dialog !== undefined && (
        <ConnectionDialog
          requested={dialog.account}
          snapshot={cloud}
          close={(busy) => {
            // Keep the current default even if a late save changes the number of valid accounts.
            if (busy) choose(preferred)
            configure(undefined)
          }}
          rechecked={(checks, verified) => {
            if (selection.current !== dialog.ticket) return
            setCloud((old) =>
              old?.accounts.some(
                (a) => a.account === checks.account && a.configured && a.verified === verified,
              )
                ? { ...old, checks }
                : old,
            )
          }}
          saved={(value, account) => {
            if (selection.current !== dialog.ticket) {
              void load()
              return
            }
            request.current++
            setError(false)
            setCloud(value)
            choose(account)
          }}
        />
      )}
    </div>
  )
}
function CloudCapability({
  primary,
  cap,
  summary,
  children,
  ...props
}: Omit<import('./DeploymentPanel').ConnectionProps, 'account' | 'choose'> & {
  primary: string
  cap: Capability
  summary: ReactNode
  children: ReactNode
}) {
  const [override, choose] = useState<string>()
  const account = override ?? primary
  return cap === 'knowledge' ? (
    <KnowledgePanel {...props} account={account} choose={choose}>
      {children}
    </KnowledgePanel>
  ) : (
    <>
      {summary}
      <DeploymentPanel {...props} account={account} choose={choose} />
      {children}
    </>
  )
}
