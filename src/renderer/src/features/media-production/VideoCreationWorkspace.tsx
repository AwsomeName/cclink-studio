import { getWorkspaceOwnerRevision } from '../../utils/workspace-state'
import { useAgentStore } from '../../stores/agent-store'
import { belongsToProject } from '../agent-conversations/project-conversations'
import { useBoundTabAgent } from '../agent-conversations/use-bound-tab-agent'
import { setVideoRechecking, type VideoContext } from '../agent-conversations/bound-tab-context'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type LocalWorkspaceRef,
} from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'

import { VideoEditor } from './VideoEditor'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MediaProject } from '@shared/media-production/media-project-types'
import { initialNarration, type NarrationScript } from '@shared/media-production/narration-script'
import {
  CURRENT_VERSION_ID,
  defaultVideoSettings,
  resolveVersionSlice,
} from '@shared/media-production/video-versions'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { registerMediaProjectDraft } from './media-project-draft-registry'
import './video-creation.css'

export async function videoConversationId(ref: LocalWorkspaceRef, projectId: string) {
  const data = JSON.stringify([workspaceRefKey(ref), projectId])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return (
    'video-' + Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
  )
}

function normalizeProject(project: MediaProject): MediaProject & { narration: NarrationScript } {
  const video = defaultVideoSettings(project)
  return {
    ...project,
    video,
    narration:
      project.narration ??
      initialNarration(project.scenes.map((s) => ({ id: s.id, text: s.narration }))),
  }
}

export function VideoCreationWorkspace({ tab }: { tab: Tab }): React.ReactElement {
  const workspacePath = tab.workspaceRef?.kind === 'local' ? tab.workspaceRef.path : null
  const projectId = tab.mediaProject?.projectId
  const versionId = tab.mediaProject?.versionId ?? CURRENT_VERSION_ID
  const isActiveTab = useTabStore((state) => state.activeTabId === tab.id)
  const [directory, setDirectory] = useState<string | null>(null)
  const [draft, setDraft] = useState<ReturnType<typeof normalizeProject> | null>(null)
  const [missing, setMissing] = useState<string[]>([])
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [projectionWarning, setProjectionWarning] = useState<string | null>(null)
  const current = useRef<ReturnType<typeof normalizeProject> | null>(null)
  const saved = useRef<MediaProject | null>(null)
  const lock = useRef(false)
  const pendingSave = useRef(false)
  const mounted = useRef(true)
  const updateDirty = useTabStore((s) => s.updateTabDirty)
  const updateTitle = useTabStore((s) => s.updateTabTitle)
  const [failure, setFailure] = useState<string>()
  const [identity, setIdentity] = useState<{ generation: number; projectId: string; id: string }>()
  const [verified, setVerified] = useState<number>()
  const latestRead = useRef(0)
  useLayoutEffect(() => {
    if (verified === latestRead.current) setVideoRechecking(tab.id, false)
  }, [verified, tab.id])
  const [attempt, setAttempt] = useState(0)
  const generation = useWorkspaceStore((s) => s.generation)
  const reloadProject = useCallback(() => setAttempt((n) => n + 1), [])
  const context = useRef<VideoContext | undefined>(undefined)
  const reportContext = useCallback((next: VideoContext) => {
    context.current = next
  }, [])
  const slice = draft && resolveVersionSlice(draft, versionId)
  const video = useCallback(() => {
    const latest = context.current
    if (
      latest?.versionId === versionId &&
      latest.versionLabel === slice?.label &&
      latest.aspectRatio === slice?.aspectRatio
    )
      return latest
    return undefined
  }, [versionId, slice?.label, slice?.aspectRatio])
  const issue =
    failure || (slice && slice.id !== versionId ? '该视频版本已不存在，请重新选择版本' : undefined)
  const conversationId =
    identity?.generation === generation && identity.projectId === projectId
      ? identity.id
      : undefined
  useBoundTabAgent({
    ref: tab.workspaceRef,
    tabId: tab.id,
    id: conversationId,
    title: '视频 · ' + (saved.current?.title ?? ''),
    error: issue,
    reload: reloadProject,
    pending: verified === undefined,
    video,
  })

  const accept = useCallback(
    (project: MediaProject) => {
      if (!mounted.current) return
      const next = normalizeProject(project)
      saved.current = project
      current.current = next
      setDraft(next)
      setDirty(false)
      updateDirty(tab.id, false)
      const slice = resolveVersionSlice(next, versionId)
      updateTitle(tab.id, slice.label ? `${project.title} · ${slice.label}` : project.title)
    },
    [tab.id, versionId, updateDirty, updateTitle],
  )

  useEffect(() => {
    mounted.current = true
    const ref = tab.workspaceRef
    if (!workspacePath || !projectId || ref?.kind !== 'local') {
      setFailure('视频工程引用无效')
      return
    }
    let disposed = false
    const identity = videoConversationId(ref, projectId).then((id) => {
      if (!disposed) setIdentity({ generation, projectId, id })
    })
    const refresh = async (initial = false) => {
      const request = ++latestRead.current
      setVideoRechecking(tab.id, true)
      const stale = () => disposed || request !== latestRead.current
      try {
        const [result] = await Promise.all([
          window.cclinkStudio.mediaProjects.get(workspacePath, projectId),
          identity,
        ])
        if (stale()) return
        if (!result.success) throw Error(result.error.message)
        const project = result.project
        if (
          project.id !== projectId ||
          !sameWorkspaceIdentity(project.workspaceRef, ref) ||
          !result.location?.directory
        )
          throw Error('视频工程位置或工作空间不匹配')
        if (resolveVersionSlice(project, versionId).id !== versionId)
          throw Error('该视频版本已不存在，请重新选择版本')
        if (
          !lock.current &&
          (initial || !saved.current || project.revision > saved.current.revision)
        ) {
          if (!useTabStore.getState().tabs.find((t) => t.id === tab.id)?.dirty || !saved.current)
            accept(project)
        }
        setMissing(result.missingAssetIds ?? [])
        setDirectory(result.location.directory)
        setFailure(undefined)
        setVerified(request)
      } catch (e) {
        if (!stale()) setFailure(e instanceof Error ? e.message : '无法读取视频工程')
      }
    }
    setVerified(undefined)
    void refresh(true)
    const reload = () => void refresh()
    const off = window.cclinkStudio.mediaProjects.onChanged((path) => {
      if (path === workspacePath) reload()
    })
    window.addEventListener('focus', reload)
    return () => {
      disposed = true
      mounted.current = false
      off()
      window.removeEventListener('focus', reload)
    }
  }, [workspacePath, projectId, accept, attempt, generation, tab.workspaceRef, tab.id, versionId])

  const mutate = useCallback(
    (
      recipe: (project: ReturnType<typeof normalizeProject>) => ReturnType<typeof normalizeProject>,
    ) => {
      if (!current.current) return
      const next = recipe(current.current)
      current.current = next
      setDraft(next)
      setDirty(true)
      updateDirty(tab.id, true)
    },
    [tab.id, updateDirty],
  )

  const persist = useCallback(
    async (override?: MediaProject): Promise<MediaProject | null> => {
      const snapshot = override ?? current.current
      if (!workspacePath || !snapshot || !saved.current) return null
      const owner = getWorkspaceOwnerRevision()
      const previousTitle = saved.current.title
      const result = await window.cclinkStudio.mediaProjects.save({
        workspacePath,
        expectedRevision: saved.current.revision,
        project: snapshot,
      })
      if (!result.success) throw new Error(result.error.message)
      // A blur save can finish after the editor closes. Never select or create a chat here.
      const project = result.project
      const chat = conversationId && useAgentStore.getState().conversations[conversationId]
      if (
        chat &&
        chat.id === conversationId &&
        project.title !== previousTitle &&
        project.id === projectId &&
        tab.workspaceRef &&
        sameWorkspaceIdentity(project.workspaceRef, tab.workspaceRef) &&
        owner === getWorkspaceOwnerRevision() &&
        belongsToProject(chat, project.workspaceRef, undefined) &&
        chat.managedBy !== 'bot' &&
        chat.title !== '视频 · ' + project.title
      )
        useAgentStore.getState().renameConversation(chat.id, '视频 · ' + project.title)
      saved.current = result.project
      if (!pendingSave.current) {
        accept(result.project)
      }
      setMissing(result.missingAssetIds ?? [])
      setProjectionWarning(result.warnings?.join('；') || null)
      return result.project
    },
    [workspacePath, accept, conversationId, projectId, tab.workspaceRef],
  )

  const save = useCallback(
    async (override?: MediaProject): Promise<boolean> => {
      if (lock.current) {
        pendingSave.current = true
        return false
      }
      lock.current = true
      setBusy(true)
      try {
        await persist(override)
        while (pendingSave.current && mounted.current) {
          pendingSave.current = false
          await persist()
        }
        setError(null)
        return true
      } catch (reason) {
        pendingSave.current = false
        setError(reason instanceof Error ? reason.message : '保存失败，当前编辑仍保留')
        return false
      } finally {
        lock.current = false
        if (mounted.current) setBusy(false)
      }
    },
    [persist],
  )

  useEffect(() => registerMediaProjectDraft(tab.id, { save: () => save() }), [tab.id, save])

  const voiceover = async () => {
    if (!workspacePath || !projectId || !draft || lock.current || dirty) return
    lock.current = true
    setBusy(true)
    try {
      const result = await window.cclinkStudio.mediaProjects.voiceover({
        workspacePath,
        projectId,
        expectedRevision: draft.revision,
        ...(versionId !== CURRENT_VERSION_ID ? { versionId } : {}),
      })
      if (!result.success) throw Error(result.error.message)
      accept(result.project)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : '本地配音失败')
    } finally {
      lock.current = false
      if (mounted.current) setBusy(false)
    }
  }

  if (issue)
    return (
      <div className="media-production-state" role="alert">
        {issue} <button onClick={reloadProject}>重试</button>
      </div>
    )
  if (!draft || !directory) {
    return <div className="media-production-state">{error ?? '正在打开视频创作…'}</div>
  }

  return (
    <VideoEditor
      project={draft}
      reportContext={reportContext}
      versionId={versionId}
      isActiveTab={isActiveTab}
      directory={directory}
      missing={missing}
      dirty={dirty}
      busy={busy}
      error={error ?? projectionWarning}
      save={save}
      voiceover={voiceover}
      mutate={(recipe) => mutate((prev) => ({ ...recipe(prev), narration: prev.narration }))}
      update={(next, commit = true) => {
        if (!current.current) return
        const merged = { ...current.current, ...next, narration: current.current.narration }
        mutate(() => merged)
        if (commit) void save(merged)
      }}
    />
  )
}
