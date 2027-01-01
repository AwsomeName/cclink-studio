import { createHash } from 'node:crypto'
import type { MediaProject } from '../../shared/media-production/media-project-types'
import {
  sceneChanges,
  type SceneChange,
  type StoryReview,
} from '../../shared/media-production/storyboard-review'

type Turn = {
  runId: string
  before?: MediaProject
  after?: MediaProject
  latest?: MediaProject
  prior?: StoryReview
  segments?: Map<string, SceneChange>
}
function collectChanges(turn: Turn, before: MediaProject, after: MediaProject) {
  const changes = turn.segments ?? new Map<string, SceneChange>()
  for (const change of sceneChanges(before, after)) {
    const previous = changes.get(change.sceneId)
    if (previous) change.parts = [...previous.parts, ...change.parts]
    changes.set(change.sceneId, change)
  }
  return changes
}
type Preview = { controller: AbortController; review: StoryReview }
function conversation(project: MediaProject) {
  return (
    'video-' +
    createHash('sha256')
      .update(JSON.stringify([project.workspaceRef.path, project.id]))
      .digest('hex')
  )
}
// Only saves attributed to the bound tool conversation can start an automatic preview.
export class StoryTurns {
  private turns = new Map<string, Turn>()
  private active = new Map<string, Preview>()
  constructor(
    private start: (
      project: MediaProject,
      review: StoryReview,
      signal: AbortSignal,
    ) => Promise<void>,
  ) {}
  begin(id: string, runId: string) {
    this.turns.set(id, { runId })
  }
  saved(before: MediaProject, after: MediaProject, owner?: string) {
    const id = conversation(after)
    const turn = this.turns.get(id)
    const active = this.active.get(id)
    if (!turn && !active) return
    const changed = sceneChanges(before, after).length > 0
    if (active) {
      this.active.delete(id)
      active.controller.abort()
    }
    if (turn && owner === id && changed) {
      // A manual save between tool calls ends the previous Agent-only diff.
      // Start the next one at the actual input to this save.
      if (turn.before && turn.after && sceneChanges(turn.after, before).length) {
        turn.segments = collectChanges(turn, turn.before, turn.after)
        turn.before = before
      }
      turn.before ??= before
      turn.after = after
      turn.latest = after
      turn.prior ??= active?.review
    } else if (turn?.after) turn.latest = after
    else if (active)
      void this.render(after, { ...active.review, manual: active.review.manual || changed })
  }
  finish(runId: string) {
    for (const [id, t] of this.turns) {
      if (t.runId !== runId) continue
      this.turns.delete(id)
      if (!t.before || !t.after || !t.latest) return
      const changes = [...collectChanges(t, t.before, t.after).values()]
      const review = changes.length
        ? {
            changes,
            runId,
            revision: t.after.revision,
            manual: !!t.segments || sceneChanges(t.after, t.latest).length > 0,
          }
        : t.prior
      if (review) return this.render(t.latest, review)
    }
  }
  retry(project: MediaProject, review: StoryReview) {
    return this.render(project, review)
  }
  private async render(project: MediaProject, review: StoryReview) {
    const id = conversation(project)
    const controller = new AbortController()
    this.active.get(id)?.controller.abort()
    this.active.set(id, { controller, review })
    try {
      await this.start(project, review, controller.signal)
    } catch (e) {
      if (!controller.signal.aborted) console.warn('自动预览失败', e)
    } finally {
      if (this.active.get(id)?.controller === controller) this.active.delete(id)
    }
  }
  dispose() {
    for (const p of this.active.values()) p.controller.abort()
    this.active.clear()
    this.turns.clear()
  }
}
