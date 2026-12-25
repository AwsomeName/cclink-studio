import {
  requestWorkCleanup,
  useCleanupStore,
  wasHandled,
} from '../../features/running-work/work-cleanup'
import { useEffect, useRef, useState } from 'react'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useAgentStore } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { openWorkspaceRef } from '../../features/workspace-open/workspace-open-controller'
import { workspaceRefKey } from '@shared/workspace-ref'
import { visitConversation } from '../../features/agent-conversations/visit-conversation'
import { visitScheduledTask } from '../../features/scheduled-tasks/visit-scheduled-task'
import { runningAffairTab } from '../../features/running-work/workspace-work'
import {
  classifyWork,
  labels,
  rememberFailure,
  type Group,
  type WorkRow,
} from '../../features/running-work/background-work'
import { useProjectWork } from '../../features/running-work/use-project-work'
import { useOwnerAttention, visitOwnerAffair } from '../../features/owner/owner-attention'
import { useAffairSelection } from '../../features/owner/use-affair-selection'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { FloatingSurface } from '../common/FloatingSurface'
import { IconChevronDown, IconChevronRight } from '../common/Icons'
import './running-work.css'

const preference = 'cclink.background-work.ignored.v1'
function readIgnored(): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(preference) ?? '[]')
    return Array.isArray(data) ? data.filter((id) => typeof id === 'string').slice(-200) : []
  } catch {
    return []
  }
}
const paths = {
  pending: 'M3 4H21V17H10L5 21V17H3ZM12 7V11M12 14H12.1',
  failed: 'M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M9 9L15 15M15 9L9 15',
  running: 'M12 2A10 10 0 1 1 2 12M3 8L4 6M7 4L8 3',
  paused: 'M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M9 8V16M15 8V16',
  waiting: 'M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12M12 5V12L16 14',
  idle: 'M22 12A10 10 0 1 1 2 12A10 10 0 1 1 22 12',
  unknown: 'M12 2L23 21H1ZM12 9V14M12 17H12.1',
  warning: 'M12 3L23 21H1ZM12 9V14M12 17H12.1',
  empty: 'M2 7L12 2L22 7L12 12ZM2 12L12 17L22 12M2 17L12 22L22 17',
}
function Mark({ kind, size = 16 }: { kind: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className={'work-' + kind}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[kind]} />
    </svg>
  )
}
const folder = (path: string) => path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path
async function visit({ target, path }: WorkRow) {
  if ('owner' in target) return visitOwnerAffair(target.owner)
  if ('conversation' in target) {
    const {
      id,
      createdAt,
      lastRunId,
      runtime: { workspaceRef: ref },
    } = target.conversation
    return visitConversation(id, {
      workspaceKey: ref ? workspaceRefKey(ref) : null,
      ref,
      createdAt,
      runId: lastRunId,
    })
  }
  if ('task' in target) return visitScheduledTask(path, target.task)
  const ref = await openWorkspaceRef({ kind: 'local', path })
  if ('web' in target) useTabStore.getState().openTab(runningAffairTab(ref, target.web))
}

export function RunningWork({
  contextProps,
}: {
  contextProps?: React.HTMLAttributes<HTMLElement>
}) {
  const [open, setOpen] = useState(false)
  const [details, setDetails] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [ignored, setIgnored] = useState(readIgnored)
  const anchor = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [accountWaits, setAccountWaits] = useState(() => new Set<string>())
  useEffect(
    () =>
      window.cclinkStudio.browser?.onAccountWait?.((event) => {
        const key = JSON.stringify([event.workspaceKey, event.conversationId, event.agentRunId])
        setAccountWaits((previous) => {
          const next = new Set(previous)
          if (event.waiting) next.add(key)
          else next.delete(key)
          return next
        })
      }),
    [],
  )
  const browserTasks = useBrowserTaskStore((s) => s.tasks)
  const conversations = useAgentStore((s) => s.conversations)
  const generation = useWorkspaceStore((s) => s.generation)
  const { owners, bots, workspace } = useOwnerAttention()
  const { projects, loading, unavailable } = useProjectWork(open, workspace)
  const handled = useCleanupStore((s) => s.handled)
  const rows = classifyWork(
    {
      owners,
      bots,
      browserTasks: Object.values(browserTasks),
      accountWaits,
      conversations: Object.values(conversations).filter((c) => !wasHandled(c, handled)),
      projects,
    },
    ignored,
  )
  const unread = projects.filter((p) => p.reason)
  const selection = useAffairSelection(
    open ? rows.flatMap((r) => ('owner' in r.target ? [r.target.owner] : [])) : [],
    'attention',
  )
  const counts = (Object.keys(labels) as Group[])
    .map((group) => ({ group, count: rows.filter((r) => r.group === group).length }))
    .filter((v) => v.count)
  const label = ['后台工作', ...counts.map(({ group, count }) => count + ' ' + labels[group])].join(
    ' · ',
  )
  useEffect(() => setOpen(false), [generation])
  async function navigate(action: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await action()
      setOpen(false)
    } catch {
      setError('暂时无法打开，请检查项目位置和访问权限后重试')
    } finally {
      setBusy(false)
    }
  }
  function ignore(key: string) {
    const next = rememberFailure(ignored, key)
    setIgnored(next)
    try {
      localStorage.setItem(preference, JSON.stringify(next))
    } catch {
      setError('无法保存忽略记录，本次窗口内有效')
    }
    requestAnimationFrame(() =>
      (
        panel.current?.querySelector<HTMLButtonElement>('.work-ignore') ??
        panel.current?.querySelector('button') ??
        panel.current
      )?.focus(),
    )
  }
  function renderRow(row: WorkRow) {
    const { target, group, path, title, bot, failure } = row
    const owner = 'owner' in target ? target.owner : undefined
    const name = folder(path) + (bot ? ' · ' + bot : '')
    return (
      <div key={row.key} className="work-row" {...(owner ? selection.row(owner.id) : {})}>
        <button
          className="work-visit"
          disabled={busy}
          data-attention-affair={owner?.id}
          aria-label={labels[group] + ' ' + title + ' ' + name}
          title={title}
          onClick={() => {
            if ('repair' in target) {
              setError('请恢复项目目录 ' + path + '，或从顶栏打开移动后的原项目。')
              return
            }
            void navigate(() => visit(row))
          }}
        >
          <Mark kind={group} />
          <span>{title}</span>
          <small title={path}>{name}</small>
        </button>
        {failure && (
          <button
            className="work-ignore"
            aria-label={'忽略' + title}
            onClick={() => ignore(failure)}
          >
            忽略
          </button>
        )}
      </div>
    )
  }
  const attention = rows.filter((r) => r.group === 'pending' || r.group === 'failed')
  const sections = counts.filter((c) => c.group !== 'pending' && c.group !== 'failed')
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="status-bar-item status-bar-running-work"
        {...contextProps}
        onClick={() => {
          setError('')
          setDetails(false)
          setOpen(!open)
        }}
        title={label}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        {counts.length ? (
          counts.map(({ group, count }) => (
            <span className={`work-count work-pill-${group}`} key={group}>
              <span className={`work-dot work-${group}`} aria-hidden="true" />
              <span className="work-num">{count}</span>
              <span className="status-bar-text">{labels[group]}</span>
            </span>
          ))
        ) : (
          <>
            <Mark kind="empty" size={13} />
            <span className="status-bar-text">后台</span>
          </>
        )}
      </button>
      <FloatingSurface
        anchorRef={anchor}
        initialFocusRef={panel}
        open={open}
        onRequestClose={() => {
          if (!useContextMenuStore.getState().open) {
            setOpen(false)
            anchor.current?.focus()
          }
        }}
        placement="top-start"
        gap={5}
        role="dialog"
        className="background-work"
        style={{ maxHeight: '70vh', zIndex: 10080 }}
      >
        <div ref={panel} tabIndex={-1} role="region" aria-label="后台工作">
          {attention.length > 0 && (
            <section>
              <h3>需要你处理</h3>
              {attention.map(renderRow)}
            </section>
          )}
          {sections.map(({ group }) => (
            <section key={group}>
              <h3>{labels[group]}</h3>
              {rows.filter((r) => r.group === group).map(renderRow)}
            </section>
          ))}
          {!rows.length && !unavailable && !unread.length && (
            <div className="work-note">
              {loading && !projects.length ? '正在读取…' : '没有需要处理的事'}
            </div>
          )}
          {unavailable && (
            <div className="work-note" role="status">
              暂时读不到项目列表
            </div>
          )}
          {unread.length > 0 && (
            <>
              <button
                className="work-unread"
                aria-expanded={details}
                onClick={() => setDetails(!details)}
              >
                <Mark kind="warning" />
                {unread.length} 个项目读不到<span>{details ? '收起' : '查看'}</span>
                {details ? <IconChevronDown /> : <IconChevronRight />}
              </button>
              {details &&
                unread.map(({ path, reason }) => (
                  <div className="work-reason" key={path}>
                    <strong title={path}>{folder(path)}</strong>
                    {reason}
                    <button
                      disabled={busy}
                      onClick={() => void navigate(() => openWorkspaceRef({ kind: 'local', path }))}
                    >
                      打开项目
                    </button>
                  </div>
                ))}
            </>
          )}
          <button
            className="work-unread work-manage"
            onClick={() => {
              setOpen(false)
              void requestWorkCleanup()
            }}
          >
            管理已关闭项目
            <IconChevronRight />
          </button>
          {error && (
            <div role="alert" className="work-note">
              {error}
            </div>
          )}
        </div>
      </FloatingSurface>
    </>
  )
}
