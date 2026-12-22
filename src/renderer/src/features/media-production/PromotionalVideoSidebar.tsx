import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  MediaAspectRatio,
  MediaProjectPlatform,
  MediaProjectSummary,
} from '@shared/media-production/media-project-types'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { IconPlus } from '../../components/common/Icons'
import { openVideo, NEW_VIDEO, VideoResourceSlot } from './video-navigation'
import './video-studio.css'

const PLATFORM_LABELS: Record<MediaProjectPlatform, string> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  'wechat-video': '视频号',
  bilibili: 'B 站',
  web: '官网',
}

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
  const [platform, setPlatform] = useState<MediaProjectPlatform>('douyin')
  const [aspectRatio, setAspectRatio] = useState<MediaAspectRatio>('9:16')
  const [targetDurationSeconds, setTargetDurationSeconds] = useState(30)
  /** Workspace-relative folder; empty means 稿件旁的 `视频/<标题>/`. */
  const [folder, setFolder] = useState('')
  const [moving, setMoving] = useState<string | null>(null)
  const tabs = useTabStore((state) => state.tabs)
  const activeTabId = useTabStore((state) => state.activeTabId)
  const showToast = useToastStore((state) => state.show)
  const activeTab = tabs.find((tab) => tab.id === activeTabId)
  const currentMarkdownPath = useMemo(() => {
    if (activeTab?.type !== 'editor' || !activeTab.filePath) return null
    return /\.(?:md|markdown)$/i.test(activeTab.filePath) ? activeTab.filePath : null
  }, [activeTab])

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

  const openProject = (project: Pick<MediaProjectSummary, 'id' | 'title'>) =>
    openVideo(workspacePath, project)
  const current = activeTab?.mediaProject?.projectId
  const chooseSource = async (): Promise<string | null> => {
    if (currentMarkdownPath) return currentMarkdownPath
    const selected = await window.cclinkStudio.dialog.showOpenDialog({
      title: '选择工作空间中的宣发稿件',
      filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }],
    })
    return selected.canceled ? null : (selected.filePaths[0] ?? null)
  }

  const root = workspacePath.replace(/\/+$/, '')
  const chooseFolder = async (): Promise<void> => {
    const selected = await window.cclinkStudio.dialog.showOpenDialog({
      title: '选择视频工程的保存位置（项目里的文件夹）',
      defaultPath: folder ? `${root}/${folder}` : root,
      selectDirectory: true,
    })
    const path = selected.canceled ? null : selected.filePaths[0]
    if (!path) return
    if (path !== root && !path.startsWith(`${root}/`)) {
      showToast('只能选当前项目里的文件夹', 'error')
      return
    }
    setFolder(path.slice(root.length + 1))
  }

  const moveProject = async (project: MediaProjectSummary): Promise<void> => {
    if (
      !window.confirm(
        `把「${project.title}」移到稿件旁的「视频/${project.title}」文件夹？\n移动后它出现在文件树里、可以进 Git；原隐藏工程保留为 project.json.moved，不会删除。`,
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

  const createProject = async (): Promise<void> => {
    const sourcePath = await chooseSource()
    if (!sourcePath) return
    setCreating(true)
    try {
      const result = await window.cclinkStudio.mediaProjects.create({
        workspacePath,
        sourcePath,
        platform,
        aspectRatio,
        targetDurationSeconds,
        ...(folder.trim() ? { folder: folder.trim() } : {}),
      })
      if (!result.success) {
        setError(result.error.message)
        showToast(result.error.message, 'error')
        return
      }
      setError(null)
      setFolder('')
      openProject({ id: result.project.id, title: result.project.title })
      showToast(
        `视频工程已创建在 ${result.location?.relativeDirectory ?? '项目目录'}，从口播稿开始`,
        'success',
      )
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="sidebar-section promotional-video-sidebar">
      <div className="video-switcher">
        <select
          aria-label="切换视频工程"
          value={current ?? ''}
          onChange={(e) =>
            openVideo(
              workspacePath,
              projects.find((item) => item.id === e.target.value),
            )
          }
        >
          <option value="" disabled>
            选择视频工程
          </option>
          <option value={NEW_VIDEO}>新建视频工程 · 草稿</option>
          {projects.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title} · {item.location?.relativeDirectory}
            </option>
          ))}
        </select>
        <button onClick={() => openVideo(workspacePath)}>＋ 新建</button>
      </div>
      {loading && !projects.length && <small>正在读取视频工程…</small>}
      {error && <div className="promotional-video-error">{error}</div>}
      <VideoResourceSlot root={workspacePath} projects={projects} />
      {projects
        .filter((item) => item.location?.legacy)
        .map((item) => (
          <div key={item.id} className="promotional-video-legacy">
            <span>{item.title} · 旧版隐藏工程</span>
            <button disabled={!!moving} onClick={() => void moveProject(item)}>
              移到项目目录…
            </button>
          </div>
        ))}
      <details className="video-md-entry" open={!!currentMarkdownPath}>
        <summary>从 Markdown 稿件创建</summary>
        <div className="promotional-video-create-form">
          <label>
            发布平台
            <select
              value={platform}
              onChange={(event) => setPlatform(event.target.value as MediaProjectPlatform)}
            >
              {Object.entries(PLATFORM_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            画幅
            <select
              value={aspectRatio}
              onChange={(event) => setAspectRatio(event.target.value as MediaAspectRatio)}
            >
              <option value="9:16">9:16 竖屏</option>
              <option value="16:9">16:9 横屏</option>
              <option value="1:1">1:1 方形</option>
            </select>
          </label>
          <label>
            时长
            <select
              value={targetDurationSeconds}
              onChange={(event) => setTargetDurationSeconds(Number(event.target.value))}
            >
              <option value={30}>30 秒</option>
              <option value={45}>45 秒</option>
              <option value={60}>60 秒</option>
            </select>
          </label>
          <label className="promotional-video-folder">
            保存到
            <span>
              <input
                aria-label="保存到"
                value={folder}
                placeholder="稿件旁的 视频/<标题>/"
                onChange={(event) => setFolder(event.target.value)}
              />
              <button type="button" onClick={() => void chooseFolder()}>
                选择…
              </button>
            </span>
          </label>
        </div>
        <button
          className="project-panel-quick-action promotional-video-create-button"
          type="button"
          disabled={creating}
          onClick={() => void createProject()}
        >
          <IconPlus size={14} />
          {creating
            ? '创建中…'
            : currentMarkdownPath
              ? '从当前 Markdown 创建'
              : '选择 Markdown 创建'}
        </button>
      </details>
      {current !== NEW_VIDEO &&
        projects
          .filter((item) => item.id === current)
          .map((item) => (
            <small key={item.id} className="promotional-video-project-item">
              {item.location?.relativeDirectory}
            </small>
          ))}
    </div>
  )
}
