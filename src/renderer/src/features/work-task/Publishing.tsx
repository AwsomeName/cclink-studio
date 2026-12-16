import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { WebAffair } from '@shared/web-affairs/web-affair-types'
import type { WebResourceSnapshot } from '@shared/web-resources/web-resource-types'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useBrowserStore } from '../../stores/browser-store'
import { useTabStore } from '../../stores/tab-store'
import { useBrowserHostSlotStore } from '../browser/browser-host-slot'
import {
  articlePublishingPlatformLabel,
  launchArticlePublishing,
} from '../article-publishing/launch-article-publishing'

/**
 * 文章发布短工作 (W3, ADR 0035). The publishing task (WebAffair) owns every step, the page and the
 * result; this file only shows them and calls the existing publishing commands. The page itself
 * is the publishing task's browser Tab, shown in a host slot (see browser-host-slot).
 */

export type PublishingPlatform = 'csdn' | 'zhihu'

export interface PublishingDraft {
  platform: PublishingPlatform
  accountId: string
  /** 知乎：从已有草稿进入（现有发布链路的要求）。 */
  existingDraftUrl: string
  platformAccountId: string
  title: string
  summary: string
  tags: string
  category: string
}

export const EMPTY_PUBLISHING_DRAFT: PublishingDraft = {
  platform: 'csdn',
  accountId: '',
  existingDraftUrl: '',
  platformAccountId: '',
  title: '',
  summary: '',
  tags: '',
  category: '',
}

function hostnameOf(origin: string): string {
  try {
    return new URL(origin).hostname.toLowerCase()
  } catch {
    return ''
  }
}

function accountsFor(resources: WebResourceSnapshot | null, platform: PublishingPlatform) {
  if (!resources) return []
  const websites = new Map(resources.websites.map((website) => [website.id, website]))
  return resources.accounts.flatMap((account) => {
    const host = hostnameOf(websites.get(account.websiteId)?.origin ?? '')
    const domain = platform === 'csdn' ? 'csdn.net' : 'zhihu.com'
    return !account.archivedAt &&
      !account.mergedIntoAccountId &&
      (host === domain || host.endsWith(`.${domain}`))
      ? [account]
      : []
  })
}

/** The publishing part of the new-task form: platform, account and fields. */
export function PublishingFields({
  workspaceRef,
  markdownPath,
  value,
  onChange,
}: {
  workspaceRef: WorkspaceRef
  markdownPath: string | null
  value: PublishingDraft
  onChange: (next: PublishingDraft) => void
}): React.ReactElement {
  const [resources, setResources] = useState<WebResourceSnapshot | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const latest = useRef(value)
  latest.current = value

  useEffect(() => {
    void window.cclinkStudio.webResources
      .getSnapshot({ workspaceRef })
      .then((result) => setResources(result.success ? result.data : null))
      .catch(() => setResources(null))
  }, [])

  // Title and summary come from the article itself (same reading as the publishing page).
  useEffect(() => {
    if (!markdownPath) return setPreview(null)
    let cancelled = false
    void window.cclinkStudio.articlePublishing
      .inspectSource({ workspaceRef, markdownPath })
      .then((result) => {
        if (cancelled) return
        if (!result.success) return setPreview(`无法读取文章：${result.error.message}`)
        const blockers = result.data.blockers
        setPreview(
          blockers.length
            ? `不能发布：${blockers.join('；')}`
            : `${result.data.assets.length} 张图片，均已在项目内找到`,
        )
        onChange({
          ...latest.current,
          title: latest.current.title || result.data.title,
          summary: latest.current.summary || result.data.summary,
        })
      })
      .catch((error: unknown) => !cancelled && setPreview(String(error)))
    return () => {
      cancelled = true
    }
    // Only a different article is read again.
  }, [markdownPath])

  const accounts = useMemo(
    () => accountsFor(resources, value.platform),
    [resources, value.platform],
  )
  useEffect(() => {
    if (!accounts.some((account) => account.id === value.accountId))
      onChange({ ...latest.current, accountId: accounts[0]?.id ?? '' })
  }, [accounts])

  const set = (patch: Partial<PublishingDraft>): void => onChange({ ...value, ...patch })
  return (
    <fieldset className="work-task-field publishing-fields" aria-label="发布设置">
      <legend>发布设置</legend>
      {preview && <p className="muted">{preview}</p>}
      <div className="publishing-row">
        <span>平台</span>
        <select
          aria-label="发布平台"
          value={value.platform}
          onChange={(e) => set({ platform: e.target.value as PublishingPlatform, accountId: '' })}
        >
          <option value="csdn">CSDN</option>
          <option value="zhihu">知乎</option>
        </select>
      </div>
      <div className="publishing-row">
        <span>账号</span>
        {accounts.length === 0 ? (
          <span className="muted">
            Studio 里还没有{value.platform === 'csdn' ? ' CSDN ' : '知乎'}
            账号。请先在「网站与账号」里添加并登录。
          </span>
        ) : (
          <select
            aria-label="发布账号"
            value={value.accountId}
            onChange={(e) => set({ accountId: e.target.value })}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label}
              </option>
            ))}
          </select>
        )}
      </div>
      {value.platform === 'zhihu' && (
        <>
          <div className="publishing-row">
            <span>已有草稿</span>
            <input
              aria-label="知乎草稿地址"
              placeholder="https://zhuanlan.zhihu.com/p/…/edit"
              value={value.existingDraftUrl}
              onChange={(e) => set({ existingDraftUrl: e.target.value })}
            />
          </div>
          <div className="publishing-row">
            <span>账号标识</span>
            <input
              aria-label="知乎账号标识"
              placeholder="个人主页地址里的 url token"
              value={value.platformAccountId}
              onChange={(e) => set({ platformAccountId: e.target.value })}
            />
          </div>
        </>
      )}
      <div className="publishing-row">
        <span>文章标题</span>
        <input
          aria-label="文章标题"
          value={value.title}
          onChange={(e) => set({ title: e.target.value })}
        />
      </div>
      {value.platform === 'csdn' && (
        <>
          <div className="publishing-row">
            <span>摘要</span>
            <input
              aria-label="文章摘要"
              value={value.summary}
              onChange={(e) => set({ summary: e.target.value })}
            />
          </div>
          <div className="publishing-row">
            <span>标签</span>
            <input
              aria-label="文章标签"
              placeholder="用逗号分隔"
              value={value.tags}
              onChange={(e) => set({ tags: e.target.value })}
            />
          </div>
          <div className="publishing-row">
            <span>分类</span>
            <input
              aria-label="文章分类"
              value={value.category}
              onChange={(e) => set({ category: e.target.value })}
            />
          </div>
        </>
      )}
      <p className="muted">
        这件工作只做到保存草稿：主进程会拒绝任何发布动作。公开发布要在执行条里另行授权。
      </p>
    </fieldset>
  )
}

/** Creates the publishing task that holds publishing at the draft. Returns its id. */
export async function createHeldPublishingAffair(
  workspaceRef: WorkspaceRef,
  markdownPath: string,
  draft: PublishingDraft,
): Promise<string> {
  if (!draft.accountId) throw new Error('请选择一个已登录的发布账号')
  const result = await window.cclinkStudio.articlePublishing.createTask({
    workspaceRef,
    markdownPath,
    accountId: draft.accountId,
    holdPublish: true,
    ...(draft.platform === 'zhihu'
      ? {
          existingDraft: {
            url: draft.existingDraftUrl.trim(),
            platformAccountId: draft.platformAccountId.trim(),
          },
        }
      : {}),
    fields: {
      title: draft.title.trim(),
      summary: draft.platform === 'csdn' ? draft.summary.trim() : '',
      tags:
        draft.platform === 'csdn'
          ? draft.tags
              .split(/[,，]/u)
              .map((tag) => tag.trim())
              .filter(Boolean)
          : [],
      category: draft.platform === 'csdn' ? draft.category.trim() : '',
    },
  })
  if (!result.success) throw new Error(result.error.message)
  return result.data.id
}

/** The linked publishing task, read from its owner and refreshed on its change events. */
export function usePublishingAffair(
  path: string,
  workspaceRef: WorkspaceRef,
  enabled: boolean,
): { affair: WebAffair | null; affairId: string | null; error: string | null; reload: () => void } {
  const [affairId, setAffairId] = useState<string | null>(null)
  const [affair, setAffair] = useState<WebAffair | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [generation, setGeneration] = useState(0)

  const load = useCallback(async () => {
    if (!enabled) return
    const link = await window.cclinkStudio.workTask.getAffair({ path })
    if (!link.success) return setError(link.error)
    setAffairId(link.data)
    if (!link.data) {
      setAffair(null)
      setError('本机未找到关联的发布任务，发布状态待核对')
      return
    }
    const snapshot = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
    if (!snapshot.success) return setError(snapshot.error.message)
    const found = snapshot.data.affairs.find((item) => item.id === link.data) ?? null
    setAffair(found)
    setError(found ? null : '发布进度在另一台电脑上，或发布任务已被删除，这台电脑不能继续')
  }, [enabled, path, workspaceRef])

  useEffect(() => {
    void load()
    if (!enabled) return
    const unsubscribe = window.cclinkStudio.webAffairs.onChanged(() => void load())
    return unsubscribe
  }, [load, enabled, generation])

  return { affair, affairId, error, reload: () => setGeneration((n) => n + 1) }
}

function currentAttempt(affair: WebAffair | null) {
  const id = affair?.articlePublishing?.execution.currentAttemptId
  return affair?.attempts.find((attempt) => attempt.id === id) ?? null
}

/** Page bar and the slot where the publishing page is shown (top of the short work). */
export function PublishingTop({
  ownerTabId,
  affair,
  error,
}: {
  ownerTabId: string
  affair: WebAffair | null
  error: string | null
}): React.ReactElement {
  const slotRef = useRef<HTMLDivElement>(null)
  const browserTabId = currentAttempt(affair)?.tabId ?? null
  const pageUrl = useBrowserStore((state) =>
    browserTabId ? state.tabs[browserTabId]?.url : undefined,
  )
  const tabExists = useTabStore((state) => state.tabs.some((tab) => tab.id === browserTabId))
  const publishing = affair?.articlePublishing
  const humanTurn = publishing?.execution.status === 'waiting-human'

  useLayoutEffect(() => {
    const element = slotRef.current
    if (!element || !browserTabId || !tabExists) return
    useBrowserHostSlotStore.getState().setSlot({ ownerTabId, browserTabId, element })
    return () => useBrowserHostSlotStore.getState().clearSlot(element)
  }, [ownerTabId, browserTabId, tabExists])

  const accountLabel = useMemo(() => {
    if (!publishing) return ''
    return `${articlePublishingPlatformLabel(publishing.adapterId)}${
      publishing.draft?.platformAccountId ? ` · ${publishing.draft.platformAccountId}` : ''
    }`
  }, [publishing])

  return (
    <div className="publishing-top">
      <div className="publishing-pagebar">
        {publishing && <span className="work-task-chip">{accountLabel}</span>}
        <span className="publishing-url" title={pageUrl}>
          {pageUrl ?? '发布页面还没有打开'}
        </span>
        {publishing && (
          <span className={`publishing-who ${humanTurn ? 'me' : 'agent'}`}>
            {humanTurn ? '● 需要你操作' : '● Agent 在操作'}
          </span>
        )}
        {browserTabId && tabExists && (
          <button
            type="button"
            onClick={() => useTabStore.getState().activateTab(browserTabId)}
            title="切到这个网页的浏览器 Tab，全屏查看"
          >
            全屏查看
          </button>
        )}
      </div>
      {error ? (
        <p className="work-task-empty">{error}</p>
      ) : !browserTabId || !tabExists ? (
        <p className="work-task-empty">
          {affair
            ? '发布页面还没有打开。点下面的「开始」后，这里显示真实的投稿网页。'
            : '正在读取发布任务…'}
        </p>
      ) : (
        <div className="publishing-slot" ref={slotRef} data-testid="publishing-slot" />
      )}
    </div>
  )
}

const STEP_STATUS: Record<string, string> = {
  pending: 'todo',
  running: 'run',
  verifying: 'run',
  completed: 'ok',
  'waiting-human': 'wait',
  failed: 'err',
  interrupted: 'wait',
}

/** The execution strip under the page: stages, the current small step and the actions. */
export function PublishingStrip({
  affair,
  workspaceRef,
  taskStatus,
  busy,
  onFinishDraft,
}: {
  affair: WebAffair | null
  workspaceRef: WorkspaceRef
  taskStatus: string | null
  busy: boolean
  onFinishDraft: () => void
}): React.ReactElement | null {
  const [expanded, setExpanded] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const publishing = affair?.articlePublishing
  if (!affair || !publishing) return null
  const { execution } = publishing
  const current = publishing.executionProtocol.current
  const step = publishing.checkpoints.find((item) => item.stepId === execution.currentStepId)
  const heldAtDraft =
    execution.status === 'waiting-human' &&
    execution.currentStepId === 'publish' &&
    Boolean(publishing.publishHold)
  const needsHuman = execution.status === 'waiting-human' && !heldAtDraft
  const canStart = ['draft', 'interrupted', 'failed'].includes(execution.status) || needsHuman
  const open = expanded || heldAtDraft || needsHuman
  const finished = taskStatus === 'done' || taskStatus === 'dropped'

  const start = async (): Promise<void> => {
    setStarting(true)
    setError(null)
    try {
      await launchArticlePublishing(workspaceRef, affair, { revealPanel: true })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setStarting(false)
    }
  }

  return (
    <div className={`publishing-strip${open ? ' open' : ''}`} aria-label="发布执行条">
      <div className="publishing-chain" role="list">
        {publishing.checkpoints.map((checkpoint) => (
          <div
            role="listitem"
            key={checkpoint.stepId}
            className={`publishing-seg ${STEP_STATUS[checkpoint.status] ?? 'todo'}${checkpoint.stepId === execution.currentStepId ? ' current' : ''}`}
            title={checkpoint.label}
          >
            <i />
            <span>{checkpoint.label}</span>
          </div>
        ))}
      </div>
      {heldAtDraft ? (
        <div className="publishing-banner ok" role="status">
          <div>
            <b>草稿已保存并核验，等你决定</b>
            <div className="muted">
              {publishing.draft?.platformDraftId
                ? `平台草稿 ${publishing.draft.platformDraftId}；`
                : ''}
              这件工作只做到保存草稿，主进程会拒绝任何发布动作。
            </div>
          </div>
          {!finished && (
            <>
              <button type="button" className="primary" disabled={busy} onClick={onFinishDraft}>
                只保存草稿，结束
              </button>
              <button type="button" disabled title="本轮只授权到保存草稿，公开发布闭环尚未验收">
                确认发布这一篇…
              </button>
            </>
          )}
        </div>
      ) : needsHuman ? (
        <div className="publishing-banner wait" role="alert">
          <div>
            <b>需要你：{step?.error?.message ?? current?.failure?.message ?? step?.label}</b>
            <div className="muted">
              在上面的网页里处理好以后，点「处理完了，继续」。Studio
              会先核对页面和账号，再从这一步继续。
            </div>
          </div>
          <button
            type="button"
            className="primary"
            disabled={starting}
            onClick={() => void start()}
          >
            {starting ? '正在继续…' : '处理完了，继续'}
          </button>
        </div>
      ) : (
        <div className="publishing-now">
          <span className="publishing-lead">
            {execution.status === 'draft'
              ? '还没开始'
              : `正在：${current?.goalSummary ?? step?.label ?? '准备'}`}
          </span>
          {current && (
            <span className="muted">
              {current.owner === 'human' ? '你' : current.owner === 'agent' ? 'Agent' : 'Studio'}
              {current.startedAt
                ? ` · 开始于 ${new Date(current.startedAt).toLocaleTimeString()}`
                : ''}
            </span>
          )}
          <span className="sp" />
          {canStart && !finished && (
            <button
              type="button"
              className="primary"
              disabled={starting}
              onClick={() => void start()}
            >
              {starting ? '正在开始…' : execution.status === 'draft' ? '开始' : '继续'}
            </button>
          )}
          <button type="button" onClick={() => setExpanded((value) => !value)}>
            执行计划 {open ? '▾' : '▴'}
          </button>
        </div>
      )}
      {error && (
        <p className="work-task-error" role="alert">
          {error}
        </p>
      )}
      {open && (
        <div className="publishing-detail">
          <ol className="publishing-steps">
            {publishing.checkpoints.map((checkpoint) => (
              <li key={checkpoint.stepId} className={STEP_STATUS[checkpoint.status] ?? 'todo'}>
                <b>{checkpoint.label}</b>
                {checkpoint.evidence.at(-1) && (
                  <div className="muted">{checkpoint.evidence.at(-1)}</div>
                )}
                {checkpoint.error && (
                  <div className="work-task-error">{checkpoint.error.message}</div>
                )}
              </li>
            ))}
          </ol>
          {current && (
            <dl className="work-task-details">
              <dt>当前一步</dt>
              <dd>{current.goalSummary}</dd>
              <dt>执行者</dt>
              <dd>
                {current.owner === 'human' ? '你' : current.owner === 'agent' ? 'Agent' : 'Studio'}
              </dd>
              <dt>进入条件</dt>
              <dd>{current.startSummary}</dd>
              <dt>状态</dt>
              <dd>{current.status}</dd>
              {current.failure && (
                <>
                  <dt>原因</dt>
                  <dd>{current.failure.message}</dd>
                </>
              )}
            </dl>
          )}
        </div>
      )}
    </div>
  )
}
