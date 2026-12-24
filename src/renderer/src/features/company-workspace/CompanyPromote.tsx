import { useEffect, useRef, useState } from 'react'
import type {
  CompanyResourceLink,
  CompanyWorkspaceSnapshot,
} from '@shared/company-workspace/company-workspace-types'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import type { FsDirEntry } from '@shared/ipc/fs'
import {
  PUBLICATION_LABELS,
  PUBLICATION_PLATFORM,
  publicationNeedsAttention,
} from './company-home-model'
import type { CompanyWebAccountRow } from './use-company-sources'
import { CompanyCreation } from './CompanyCreation'
import { CompanyPhone, CompanyPhoneDelivery } from './CompanyPhone'
import { CompanyOperations } from './CompanyOperations'
import {
  COMPANY_PROMOTE_MODULES,
  FINAL_DRAFT_DIR,
  articlePlatformForOrigin,
  draftLabel,
  isMarkdownPath,
  isPhoneDelivery,
  isVerifiedPublication,
  joinWorkspacePath,
  sortPublications,
  webPublishBlockedReason,
  type CompanyPromoteModule,
} from './company-promote-model'
import './company-promote.css'

type Publication = CompanyWorkspaceSnapshot['publications'][number]

/**
 * Promotion is a projection of WebAffair article-publishing tasks. Approval, execution, hand-off
 * and public-result verification all stay inside the original publishing task.
 */
export function CompanyPromote({
  workspaceRef,
  snapshot,
  accounts,
  openPublication,
  createPublication,
  publishPrefilled,
  openAccount,
  openAccountSettings,
  refreshAccounts,
}: {
  workspaceRef: LocalWorkspaceRef
  snapshot: CompanyWorkspaceSnapshot
  accounts: CompanyWebAccountRow[]
  openPublication(affairId: string, title: string): void
  createPublication(): void
  publishPrefilled(input: { markdownPath: string; platform: string; accountId: string }): void
  openAccount(accountId: string): void
  openAccountSettings(): void
  refreshAccounts(): Promise<void>
}): React.ReactElement {
  const [module, setModule] = useState<CompanyPromoteModule>('publish')
  const [created, setCreated] = useState(false)
  useEffect(() => {
    if (module === 'creation') setCreated(true)
  }, [module])
  const [focusPublicationId, setFocusPublicationId] = useState<string | undefined>()
  const [refreshing, setRefreshing] = useState(false)
  const [markdownPath, setMarkdownPath] = useState('')
  const [accountId, setAccountId] = useState('')
  const [channel, setChannel] = useState<'web' | 'phone'>('web')
  const [drafts, setDrafts] = useState<string[]>([])
  const [draftIssue, setDraftIssue] = useState<string | null>(null)
  const request = useRef(0)
  const rootPath = workspaceRef.path
  const currentRoot = useRef(rootPath)
  currentRoot.current = rootPath

  // Reset choices when the workspace changes so nothing leaks across workspaces.
  useEffect(() => {
    setMarkdownPath('')
    setAccountId('')
    setChannel('web')
  }, [rootPath])

  useEffect(() => {
    const id = ++request.current
    const dir = joinWorkspacePath(rootPath, FINAL_DRAFT_DIR)
    const collect = async (path: string, depth: number): Promise<string[]> => {
      const entries: FsDirEntry[] = await window.cclinkStudio.fs.readDir(path)
      const out: string[] = []
      for (const entry of entries) {
        if (entry.symbolicLink) continue
        if (entry.type === 'directory') {
          if (depth < 2) out.push(...(await collect(entry.path, depth + 1)))
        } else if (isMarkdownPath(entry.name)) out.push(entry.path)
      }
      return out
    }
    collect(dir, 0)
      .then((list) => {
        if (id !== request.current) return
        setDrafts(list.sort().reverse())
        setDraftIssue(null)
      })
      .catch(() => {
        if (id !== request.current) return
        setDrafts([])
        setDraftIssue(
          `工作空间下还没有 ${FINAL_DRAFT_DIR}/ 定稿，可在「创作与适配」定稿，或选择已有 Markdown。`,
        )
      })
    return () => {
      request.current++
    }
  }, [rootPath, module])

  const pickMarkdown = async (): Promise<void> => {
    const at = rootPath
    const result = await window.cclinkStudio.dialog.showOpenDialog({
      title: '选择要投递的 Markdown',
      defaultPath: at,
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    })
    if (at !== currentRoot.current || result.canceled || !result.filePaths[0]) return
    setMarkdownPath(result.filePaths[0])
  }

  const account = accounts.find((item) => item.account.id === accountId)
  const platform = account ? articlePlatformForOrigin(account.website.origin) : null
  const blocked = account ? webPublishBlockedReason(platform) : null
  const notLoggedIn = account?.status === 'not-authenticated'
  const resumePhone = (item: Publication): void => {
    if (!item.phoneDelivery) return
    setMarkdownPath(item.phoneDelivery.markdownPath)
    if (item.accountId) setAccountId(item.accountId)
    setChannel('phone')
    setModule('publish')
  }
  const publications = sortPublications(snapshot.publications)
  const verified = publications.filter(isVerifiedPublication)

  const businessOf = (id: string) => {
    const link = snapshot.links.find(
      (item: CompanyResourceLink) => item.kind === 'publishing' && item.target === id,
    )
    return snapshot.projects.find((item) => item.id === link?.businessId)?.name
  }
  const row = (item: Publication) => (
    <li key={item.id}>
      <div>
        <strong>{item.title}</strong>
        <p>
          {[
            item.phoneDelivery ? '手机 ' + item.phoneDelivery.serial : 'Web',
            item.adapterId && PUBLICATION_PLATFORM[item.adapterId],
            item.phoneDelivery
              ? item.phoneDelivery.stage
              : (PUBLICATION_LABELS[item.execution ?? item.status] ??
                item.execution ??
                item.status),
            businessOf(item.id),
            item.observedAt && '核验于 ' + item.observedAt.slice(0, 16).replace('T', ' '),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      <div className="company-actions">
        {isPhoneDelivery(item) ? (
          <button onClick={() => resumePhone(item)}>继续手机投递</button>
        ) : (
          <button onClick={() => openPublication(item.id, item.title)}>打开发布任务</button>
        )}
        {isVerifiedPublication(item) && (
          <button
            onClick={() => {
              setFocusPublicationId(item.id)
              setModule('operations')
            }}
          >
            查看运营效果
          </button>
        )}
      </div>
    </li>
  )

  const accountList = (manageLabel: string, manage: () => void) => (
    <ul className="company-publications">
      {accounts.map((item) => (
        <li key={item.account.id}>
          <div>
            <strong>
              {item.website.name} · {item.account.label}
            </strong>
            <p className={`company-account ${item.status}`}>{item.label}</p>
          </div>
          <button onClick={() => openAccount(item.account.id)}>
            {item.status === 'not-authenticated' ? '打开并登录' : '打开账号页面'}
          </button>
        </li>
      ))}
      {!accounts.length && (
        <li className="company-empty">
          还没有添加网站账号。
          <button className="company-link" onClick={manage}>
            {manageLabel}
          </button>
        </li>
      )}
    </ul>
  )

  const needsAttention = (item: Publication) =>
    item.phoneDelivery ? item.status !== 'completed' : publicationNeedsAttention(item)
  const attention = publications.filter(needsAttention)
  const rest = publications.filter((item) => !needsAttention(item))
  const webReady = Boolean(markdownPath && account && !blocked)

  return (
    <div className="company-promote">
      <nav className="company-promote-nav" aria-label="推广模块">
        {COMPANY_PROMOTE_MODULES.map((item) => (
          <button
            key={item.id}
            aria-current={module === item.id ? 'page' : undefined}
            className={module === item.id ? 'active' : ''}
            onClick={() => {
              setFocusPublicationId(undefined)
              setModule(item.id)
            }}
          >
            {item.label}
          </button>
        ))}
      </nav>
      {snapshot.sourceIssues.publications && <p>{snapshot.sourceIssues.publications}</p>}

      {module === 'accounts' && (
        <section className="company-card">
          <div className="company-section-heading">
            <h2>网站与账号</h2>
            <button className="company-link" onClick={openAccountSettings}>
              管理账号
            </button>
          </div>
          <p className="company-muted">
            账号来自 Studio 全局「网站与账号」目录，这里只引用，不另存一份。网页与手机各自登录。
          </p>
          {accountList('去添加账号', openAccountSettings)}
        </section>
      )}

      {module === 'web' && (
        <section className="company-card">
          <div className="company-section-heading">
            <h2>内置 Web</h2>
            <button
              disabled={refreshing}
              onClick={() => {
                setRefreshing(true)
                void refreshAccounts().finally(() => setRefreshing(false))
              }}
            >
              {refreshing ? '正在检查…' : '刷新登录状态'}
            </button>
          </div>
          <p className="company-muted">
            每个账号使用自己的浏览器环境。打开账号页面检查或完成登录，状态与设置页一致。
          </p>
          {accountList('去添加账号', openAccountSettings)}
        </section>
      )}

      {module === 'phone' && <CompanyPhone workspaceRef={workspaceRef} accounts={accounts} />}

      {(created || module === 'creation') && (
        <div hidden={module !== 'creation'}>
          <CompanyCreation
            workspaceRef={workspaceRef}
            onSelect={(path: string) => {
              setMarkdownPath(path)
              setModule('publish')
            }}
          />
        </div>
      )}

      {module === 'operations' && (
        <CompanyOperations
          workspaceRef={workspaceRef}
          publications={snapshot.publications}
          accounts={accounts}
          openPublication={openPublication}
          initialPublicationId={focusPublicationId}
        />
      )}

      {module === 'publish' && (
        <div className="company-distribution-layout">
          <section className="company-card company-promote-compose">
            <div className="company-section-heading">
              <h2>宣发投递</h2>
              <button className="company-link" onClick={createPublication}>
                新建文章发布
              </button>
            </div>
            <label>
              稿件
              <select
                aria-label="选择定稿"
                value={markdownPath}
                onChange={(event) => setMarkdownPath(event.target.value)}
              >
                <option value="">选择 {FINAL_DRAFT_DIR}/ 下的定稿</option>
                {markdownPath && !drafts.includes(markdownPath) && (
                  <option value={markdownPath}>{draftLabel(markdownPath, rootPath)}</option>
                )}
                {drafts.map((path) => (
                  <option key={path} value={path}>
                    {draftLabel(path, rootPath)}
                  </option>
                ))}
              </select>
            </label>
            <div className="company-actions">
              <button onClick={() => void pickMarkdown()}>选择已有 Markdown</button>
              <button onClick={() => setModule('creation')}>去创作与适配</button>
            </div>
            {draftIssue && <p className="company-muted">{draftIssue}</p>}
            <label>
              目标账号
              <select
                aria-label="选择账号"
                value={accountId}
                onChange={(event) => setAccountId(event.target.value)}
              >
                <option value="">选择全局账号</option>
                {accounts.map((item) => (
                  <option key={item.account.id} value={item.account.id}>
                    {item.website.name} · {item.account.label}（{item.label}）
                  </option>
                ))}
              </select>
            </label>
            <fieldset className="company-promote-channel">
              <legend>渠道</legend>
              <label>
                <input
                  type="radio"
                  checked={channel === 'web'}
                  onChange={() => setChannel('web')}
                />
                内置 Web
              </label>
              <label>
                <input
                  type="radio"
                  checked={channel === 'phone'}
                  onChange={() => setChannel('phone')}
                />
                Android 手机
              </label>
            </fieldset>
            {channel === 'web' ? (
              <>
                {blocked && <p className="company-muted">{blocked}</p>}
                {!blocked && notLoggedIn && (
                  <p className="company-muted">
                    该账号网页尚未登录，需先在内置 Web 维护登录。
                    <button className="company-link" onClick={() => setModule('web')}>
                      去内置 Web 登录
                    </button>
                  </p>
                )}
                <div className="company-actions">
                  <button
                    className="company-primary"
                    disabled={!webReady}
                    onClick={() =>
                      account &&
                      !blocked &&
                      platform &&
                      publishPrefilled({ markdownPath, platform, accountId: account.account.id })
                    }
                  >
                    {notLoggedIn ? '预填发布页（待登录）' : '去发布页确认投递'}
                  </button>
                </div>
                <p className="company-muted">
                  将稿件、平台和账号带到发布页。登录并确认后才能投递，平台核验后显示“已发布”。
                </p>
              </>
            ) : account && markdownPath ? (
              <CompanyPhoneDelivery
                workspaceRef={workspaceRef}
                account={account}
                markdownPath={markdownPath}
                onManage={() => setModule('phone')}
              />
            ) : (
              <p className="company-muted">选好稿件和账号后，在这里交接到手机。</p>
            )}
          </section>
          <div className="company-distribution-progress">
            <section className="company-card">
              <h2>等你处理</h2>
              {attention.length ? (
                <ul className="company-publications">{attention.map(row)}</ul>
              ) : (
                <p>没有等你处理的发布任务。</p>
              )}
            </section>
            <section className="company-card">
              <h2>投递进度</h2>
              {rest.length ? (
                <ul className="company-publications">{rest.map(row)}</ul>
              ) : (
                <p>还没有其他发布任务。</p>
              )}
              <p className="company-muted">
                已核验作品 {verified.length} 个，可在「运营效果」查看。
              </p>
            </section>
          </div>
        </div>
      )}
    </div>
  )
}
