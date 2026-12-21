import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from 'react'
import type { BoardDrawnItem } from '@shared/eda/kicad-pcb-render'
import type { KicadDocumentSnapshot } from '@shared/ipc/eda'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { hostRecordingControl } from '../../components/status-bar/recording-slot'
import { BoardItemView } from './BoardPrimitives'
import { useBoardActivity } from './board-activity'
import './board-live-view.css'

type Items = Map<string, BoardDrawnItem>
type Motion = { item: BoardDrawnItem; dx: number; dy: number }
const duration = 760
// The incremental reader keeps the same drawing for unchanged items. Hold only the
// immediate previous drawing until a new revision arrives, never a copy of board text.
export function boardMotion(before: Items, after: Items): Motion[] {
  const changes: Motion[] = []
  for (const [uuid, item] of after) {
    const old = before.get(uuid)
    if (!uuid || old === item || item.kind === 'zone') continue
    if (changes.length >= 100 || item.primitives.length > 1000) return []
    changes.push({
      item,
      dx: old ? old.bounds.minX - item.bounds.minX : 0,
      dy: old ? old.bounds.minY - item.bounds.minY : 0,
    })
  }
  return changes
}

export function useBoardLiveView(
  root: RefObject<HTMLDivElement | null>,
  snapshot: KicadDocumentSnapshot | null,
  items: Items | undefined,
) {
  const workspaceKey = useWorkspaceStore((s) => workspaceRefKey(s.activeWorkspaceRef))
  const entry = useBoardActivity((s) =>
    s.entries.find((e) => e.workspaceKey === workspaceKey && e.path === snapshot?.path),
  )
  const activity = entry?.board
  const recordingSlot = useRef<HTMLDivElement>(null)
  const [focus, setFocus] = useState(false)
  const [follow, setFollow] = useState(true)
  const [issue, setIssue] = useState('')
  const [motion, setMotion] = useState<{
    revision: number
    changes: Motion[]
    hidden: Set<string>
  } | null>(null)
  const previous = useRef<{ items: Items; revision: number } | null>(null)
  const revision = snapshot?.revision
  const current = activity?.revision === revision ? activity : undefined
  const waiting = activity?.phase === 'waiting' ? activity.ticket : undefined
  const pendingApproval = useAgentStore(
    (s) => !!entry && s.pendingConfirmations.some((p) => p.conversationId === entry.conversationId),
  )
  const active = useAgentStore(
    (s) => entry && s.conversations[entry.conversationId]?.activeRunId === entry.board.runId,
  )
  const exit = () => {
    const el = root.current
    if (el?.matches(':popover-open')) el.hidePopover()
    el?.removeAttribute('popover')
    setFocus(false)
  }
  const enter = () => {
    const el = root.current
    if (!el) return
    el.setAttribute('popover', 'manual')
    el.showPopover()
    el.focus()
    setFocus(true)
    setFollow(true)
  }
  useEffect(() => setIssue(''), [activity])
  const reply = async (action: 'start' | 'cancel') => {
    if (!waiting) return
    const ok = await window.cclinkStudio.eda.respondBoardView(waiting, action).catch(() => false)
    if (!ok) setIssue('本次等待已结束，请返回会话查看')
  }
  useEscapeDismiss(focus, exit)
  useLayoutEffect(() => {
    if (focus && recordingSlot.current) return hostRecordingControl(recordingSlot.current, exit)
  }, [focus])
  useEffect(() => {
    if (!focus || !waiting) return
    const key = (e: KeyboardEvent) => {
      if (e.code === 'Space' && waiting && !e.repeat && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault()
        e.stopPropagation()
        void reply('start')
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [focus, waiting])

  useLayoutEffect(() => {
    const last = previous.current
    if (revision === undefined || !items) return
    previous.current = { items, revision }
    if (!last || last.revision + 1 !== revision || snapshot?.review?.origin !== 'agent') return
    const changes = boardMotion(last.items, items)
    if (!changes.length) return
    setMotion({ revision, changes, hidden: new Set(changes.map((c) => c.item.uuid)) })
    const timer = window.setTimeout(() => setMotion(null), duration)
    return () => {
      window.clearTimeout(timer)
      setMotion(null)
    }
  }, [items, revision, snapshot?.review?.origin])
  useEffect(() => {
    const ticket = current?.ticket
    if (!ticket || current.phase !== 'applied' || !items) return
    let frame = 0
    let retry = 0
    let stopped = false
    const warn = window.setTimeout(() => setIssue('等待画布显示当前修改，已暂停后续绘制'), 2400)
    const check = () => {
      if (stopped) return
      const el = root.current
      const visible =
        document.visibilityState === 'visible' && el?.checkVisibility() && el.clientWidth
      if (
        visible &&
        el?.querySelector('canvas.pcb-base')?.getAttribute('data-painted-revision') !==
          String(current.revision)
      ) {
        retry = window.setTimeout(check, 100)
        return
      }
      window.clearTimeout(warn)
      setIssue('')
      void window.cclinkStudio.eda
        .respondBoardView(ticket, visible ? 'painted' : 'background')
        .catch(() => false)
    }
    const timer = window.setTimeout(() => {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(check)
      })
    }, duration + 100)
    return () => {
      stopped = true
      window.clearTimeout(warn)
      window.clearTimeout(retry)
      window.clearTimeout(timer)
      cancelAnimationFrame(frame)
    }
  }, [current, items, root])
  const label =
    issue ||
    (snapshot?.externalChange
      ? '外部修改冲突，请退出专注后处理'
      : pendingApproval
        ? '有操作需要确认，请退出专注返回会话'
        : waiting
          ? activity?.revision !== revision
            ? '电路板已变化，请取消后重新读取'
            : '等待你确认开始绘制'
          : (current?.label ??
            (snapshot?.review?.origin === 'external' ? '已载入外部修改' : snapshot?.fileName)))
  const bar =
    focus || waiting || issue ? (
      <div className="board-live-bar" data-testid="board-live-bar">
        <div className="board-live-caption">
          <small>
            {snapshot?.fileName}　·　版本 {revision}
            {snapshot?.dirty ? '　·　未保存' : ''}
            {active
              ? '　·　Agent 运行中'
              : current?.phase === 'applied' && snapshot?.dirty
                ? '　·　待审阅'
                : ''}
          </small>
          <strong title={label}>{label}</strong>
        </div>
        {waiting && (
          <>
            <button
              type="button"
              className="start"
              data-testid="board-start"
              disabled={!!snapshot?.externalChange || activity?.revision !== revision}
              onClick={() => void reply('start')}
            >
              开始绘制
            </button>
            <button type="button" onClick={() => void reply('cancel')}>
              取消
            </button>
          </>
        )}
        {focus && (
          <>
            {!follow && (
              <button type="button" onClick={() => setFollow(true)}>
                恢复跟随
              </button>
            )}
            <div className="recording-slot" ref={recordingSlot} />
            <button type="button" onClick={exit}>
              退出专注 Esc
            </button>
          </>
        )}
      </div>
    ) : null
  return {
    focus,
    enter,
    exit,
    follow,
    setFollow,
    bar,
    activity: current,
    motion: current?.phase === 'applied' && motion?.revision === revision ? motion : null,
  }
}

export function BoardLiveDelta({
  changes,
  visible,
}: {
  changes: Motion[]
  visible: (layer: string) => boolean
}) {
  const tracks = changes.filter((c) => c.item.kind === 'track')
  return (
    <g className="pcb-live-delta" pointerEvents="none">
      {changes.map((c) => {
        const { item, dx, dy } = c
        const track = tracks.indexOf(c)
        const slide = item.kind === 'footprint' && (dx || dy)
        return (
          <g
            key={item.uuid}
            className={slide ? 'pcb-slide' : undefined}
            style={
              slide
                ? ({ '--from-x': dx + 'px', '--from-y': dy + 'px' } as CSSProperties)
                : undefined
            }
          >
            {track >= 0
              ? item.primitives.map(({ layer, primitive: p }, i) =>
                  visible(layer) && p.kind === 'line' ? (
                    <polyline
                      key={i}
                      points={p.points.map((v) => v.x + ',' + v.y).join(' ')}
                      pathLength="1"
                      strokeDasharray="1"
                      fill="none"
                      stroke="#81e6ff"
                      strokeLinecap="round"
                      strokeWidth={p.width}
                      style={{
                        animationDuration: Math.max(75, 660 / tracks.length) + 'ms',
                        animationDelay: (560 * track) / tracks.length + 'ms',
                      }}
                    />
                  ) : null,
                )
              : null}
            {track < 0 || item.primitives.some((p) => p.primitive.kind !== 'line') ? (
              <BoardItemView item={item} visible={visible} />
            ) : null}
          </g>
        )
      })}
    </g>
  )
}
