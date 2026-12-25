import { useCallback, useEffect, useState } from 'react'
import type { MediaProjectSummary } from '@shared/media-production/media-project-types'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { createQuickVideoProject, openVideo, VideoResourceSlot } from './video-navigation'
import './video-studio.css'

export function PromotionalVideoSidebar({
  workspacePath,
}: {
  workspacePath: string
  workspaceRef: LocalWorkspaceRef
}): React.ReactElement {
  const [projects, setProjects] = useState<MediaProjectSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [moving, setMoving] = useState<string | null>(null)
  const tabs = useTabStore((state) => state.tabs)
  const activeTabId = useTabStore((state) => state.activeTabId)
  const showToast = useToastStore((state) => state.show)
  const activeTab = tabs.find((tab) => tab.id === activeTabId)

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true)
    const result = await window.cclinkStudio.mediaProjects.list(workspacePath)
    if (result.success) {
      setProjects(result.projects)
      setError(null)
    } else {
      setProjects([])
      setError(result.error.message)
    }
    setLoading(false)
  }, [workspacePath])

  useEffect(() => {
    void refresh()
    return window.cclinkStudio.mediaProjects.onChanged((changedWorkspacePath) => {
      if (changedWorkspacePath === workspacePath) void refresh()
    })
  }, [refresh, workspacePath])

  const currentProjectId =
    activeTab?.type === 'media-production' ? activeTab.mediaProject?.projectId : undefined

  const handleQuickCreate = async (): Promise<void> => {
    if (creating) return
    setCreating(true)
    try {
      await createQuickVideoProject(workspacePath)
      void refresh()
    } finally {
      setCreating(false)
    }
  }

  const moveProject = async (project: MediaProjectSummary): Promise<void> => {
    if (
      !window.confirm(
        `把「${project.title}」移到项目「视频/${project.title}」文件夹？\n移动后它出现在文件树里、可以进 Git；原隐藏工程保留为 project.json.moved，不会删除。`,
      )
    )
      return
    setMoving(project.id)
    try {
      const result = await window.cclinkStudio.mediaProjects.moveToWorkspace({
        workspacePath,
        projectId: project.id,
      })
      if (!result.success) {
        showToast(result.error.message, 'error')
        return
      }
      showToast(`已移到 ${result.location?.relativeDirectory ?? '项目目录'}`, 'success')
      void refresh()
    } finally {
      setMoving(null)
    }
  }

  return (
    <div className="sidebar-section promotional-video-sidebar">
      <div className="video-switcher">
        <select
          aria-label="切换视频工程"
          value={currentProjectId ?? ''}
          onChange={(e) => {
            const target = projects.find((item) => item.id === e.target.value)
            if (target) void openVideo(workspacePath, target)
          }}
        >
          <option value="" disabled>
            {projects.length ? '选择视频工程' : '暂无视频工程'}
          </option>
          {projects.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
              {item.location?.relativeDirectory ? ` · ${item.location.relativeDirectory}` : ''}
            </option>
          ))}
        </select>
        <button type="button" disabled={creating} onClick={() => void handleQuickCreate()}>
          {creating ? '创建中…' : '＋ 新建'}
        </button>
      </div>
      {loading && !projects.length && <small className="video-rail-empty">正在读取视频工程…</small>}
      {error && <div className="promotional-video-error">{error}</div>}
      {!loading && !projects.length && !currentProjectId && (
        <div className="video-rail-empty-box">
          <p>点击右上「＋ 新建」即可在默认目录初始化工程文件夹并直接开始剪辑或编排大纲。</p>
        </div>
      )}
      {!currentProjectId && projects.length > 0 && (
        <div className="video-rail-section">
          <div className="video-rail-head">
            <h4>已有视频工程 ({projects.length})</h4>
          </div>
          <div className="video-project-quick-list">
            {projects.map((item) => (
              <button
                key={item.id}
                type="button"
                className="video-project-quick-item"
                onClick={() => void openVideo(workspacePath, item)}
              >
                <span>{item.title}</span>
                <small>{item.location?.relativeDirectory ?? `${item.sceneCount} 段`}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      <VideoResourceSlot root={workspacePath} projects={projects} />
      {projects
        .filter((item) => item.location?.legacy)
        .map((item) => (
          <div key={item.id} className="promotional-video-legacy">
            <span>{item.title} · 旧版隐藏工程</span>
            <button type="button" disabled={!!moving} onClick={() => void moveProject(item)}>
              移到项目目录…
            </button>
          </div>
        ))}
    </div>
  )
}
