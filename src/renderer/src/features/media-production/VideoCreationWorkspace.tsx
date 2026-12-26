import { VideoEditor } from './VideoEditor'
import { useCallback, useEffect, useRef, useState } from 'react'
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
    let cancelled = false
    if (!workspacePath || !projectId) {
      setError('视频工程引用无效')
      return
    }
    void window.cclinkStudio.mediaProjects
      .get(workspacePath, projectId)
      .then((result) => {
        if (cancelled) return
        if (result.success) {
          accept(result.project)
          setMissing(result.missingAssetIds ?? [])
          setDirectory(result.location?.directory ?? null)
        } else {
          setError(result.error.message)
        }
      })
      .catch(() => {
        if (!cancelled) setError('无法读取视频工程，请关闭后重开')
      })
    return () => {
      cancelled = true
      mounted.current = false
    }
  }, [workspacePath, projectId, accept])

  useEffect(() => {
    if (!draft || !workspacePath || !projectId) return
    let disposed = false
    const reload = async () => {
      if (dirty || lock.current) return
      const result = await window.cclinkStudio.mediaProjects
        .get(workspacePath, projectId)
        .catch(() => null)
      if (disposed || lock.current || dirty) return
      if (!result?.success) {
        setError(result?.error.message ?? '无法刷新工程，请检查项目目录')
        return
      }
      setMissing(result.missingAssetIds ?? [])
      if (result.project.revision > (saved.current?.revision ?? 0)) accept(result.project)
    }
    const off = window.cclinkStudio.mediaProjects.onChanged((path) => {
      if (path === workspacePath) void reload()
    })
    window.addEventListener('focus', reload)
    return () => {
      disposed = true
      off()
      window.removeEventListener('focus', reload)
    }
  }, [workspacePath, projectId, dirty, draft, accept])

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
      const result = await window.cclinkStudio.mediaProjects.save({
        workspacePath,
        expectedRevision: saved.current.revision,
        project: snapshot,
      })
      if (!result.success) throw new Error(result.error.message)
      saved.current = result.project
      if (!pendingSave.current) {
        accept(result.project)
      }
      setMissing(result.missingAssetIds ?? [])
      setProjectionWarning(result.warnings?.join('；') || null)
      return result.project
    },
    [workspacePath, accept],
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

  if (!draft || !directory) {
    return <div className="media-production-state">{error ?? '正在打开视频创作…'}</div>
  }

  return (
    <VideoEditor
      project={draft}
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
