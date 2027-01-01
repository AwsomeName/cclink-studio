import { useLayoutEffect, useState } from 'react'
import { create } from 'zustand'
import type { MediaRenderTask } from '@shared/media-production/media-render-types'
import type { MediaProjectScene } from '@shared/media-production/media-project-types'
import { openVideoFile, outputTarget } from './video-file-actions'
import { useBoundTab } from '../agent-conversations/bound-tab-context'

const useReviewLink = create<{
  root: string
  projectId: string
  count: number
  open: () => void
} | null>(() => null)
export function StoryReviewLink({ id }: { id: string }) {
  const link = useReviewLink()
  const binding = useBoundTab()
  if (
    !link ||
    binding?.conversationId !== id ||
    binding.workspacePath !== link.root ||
    binding.video?.()?.projectId !== link.projectId
  )
    return null
  return (
    <button className="story-review-link" onClick={link.open}>
      本轮改动 · {link.count} 个镜头 ›
    </button>
  )
}
export function StoryboardReview({
  tasks,
  scenes,
  pick,
  retry,
  dirty,
  active,
}: {
  tasks: MediaRenderTask[]
  scenes: MediaProjectScene[]
  pick: (i: number) => void
  retry: (task: MediaRenderTask) => void
  dirty: boolean
  active: boolean
}) {
  const task = tasks.find((t) => t.review && !t.superseded)
  const review = task?.review
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    if (!task || !review || !active) return
    const link = {
      root: task.workspacePath,
      projectId: task.projectId,
      count: review.changes.length,
      open: () => setOpen(true),
    }
    useReviewLink.setState(link, true)
    return () => {
      if (useReviewLink.getState() === link) useReviewLink.setState(null, true)
    }
  }, [task, review, active])
  if (!task || !review) return null
  const playable = tasks.find((t) => t.review && !t.superseded && t.status === 'succeeded')
  const unavailable = task.runtimeUnavailable
  return (
    <section className="story-review">
      <div>
        <span role="status">
          {task.status === 'failed'
            ? (unavailable ? '仅保存分镜 · ' : '渲染失败 · ') + task.errorMessage
            : task.status === 'succeeded'
              ? '预览已完成'
              : '渲染中 ' + task.progress + '%'}
        </span>
        {task.status === 'failed' && (
          <button disabled={dirty} onClick={() => retry(task)}>
            重试
          </button>
        )}
        {playable && (
          <button
            onClick={() =>
              void openVideoFile(outputTarget(playable.workspacePath, playable.outputPath))
            }
          >
            {playable === task ? '播放预览' : '播放上一版'}
          </button>
        )}
        <button aria-expanded={open} onClick={() => setOpen(!open)}>
          本轮改动 · {review.changes.length} {open ? '▴' : '▾'}
        </button>
      </div>
      {open && (
        <div className="story-review-list">
          {(dirty || review.manual) && <strong>之后有手动修改 · 下方只展示 Agent 的改动</strong>}
          {review.changes.map((c) => {
            const i = scenes.findIndex((s) => s.id === c.sceneId)
            return (
              <button
                key={c.sceneId}
                onClick={() => {
                  pick(i < 0 ? Math.min(c.index, scenes.length - 1) : i)
                  setOpen(false)
                }}
              >
                <b>
                  镜头 {c.index + 1} · {c.title}
                </b>
                {c.parts.map((p, index) => (
                  <span key={index}>{p}</span>
                ))}
              </button>
            )
          })}
        </div>
      )}
    </section>
  )
}
