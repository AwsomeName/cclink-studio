import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  MediaAspectRatio,
  MediaProjectPlatform,
  MediaProjectSummary,
} from '@shared/media-production/media-project-types'
import type { LocalWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { IconChevronDown, IconChevronRight, IconPlus } from '../../components/common/Icons'

const PLATFORM_LABELS: Record<MediaProjectPlatform, string> = {
  douyin: '抖音',
  xiaohongshu: '小红书',
  'wechat-video': '视频号',
  bilibili: 'B 站',
  web: '官网',
}

export function PromotionalVideoSidebar({
  workspacePath,
  workspaceRef,
}: {
  workspacePath: string
  workspaceRef: LocalWorkspaceRef
}): React.ReactElement {
  const [expanded, setExpanded] = useState(true)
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
  const openTab = useTabStore((state) => state.openTab)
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

  const openProject = useCallback(
    (project: Pick<MediaProjectSummary, 'id' | 'title'>): void => {
      openTab({
        type: 'media-production',
        title: project.title,
        icon: '🎬',
        workspaceRef,
        mediaProject: { projectId: project.id },
      })
    },
    [openTab, workspaceRef],
  )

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
      <button
        className={`sidebar-section-header sidebar-section-header-button ${expanded ? 'expanded' : ''}`}
        type="button"
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? <IconChevronDown size={10} /> : <IconChevronRight size={10} />}
        视频创作
      </button>

      {expanded && (
        <>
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

          {error && <div className="project-panel-empty promotional-video-error">{error}</div>}
          {loading ? (
            <div className="project-panel-empty compact">正在读取视频工程…</div>
          ) : projects.length === 0 ? (
            <div className="project-panel-empty compact">还没有宣发视频工程</div>
          ) : (
            <div className="promotional-video-project-list">
              {projects.map((project) => (
                <div className="promotional-video-project-item" key={project.id}>
                  <button
                    className="project-panel-row project-panel-row-compact"
                    type="button"
                    title={project.location?.relativeDirectory}
                    onClick={() => openProject(project)}
                  >
                    <span className="promotional-video-project-icon">🎬</span>
                    <span className="project-panel-row-main">
                      <span className="project-panel-row-title">{project.title}</span>
                      <span className="project-panel-row-meta">
                        {project.aspectRatio} · {project.targetDurationSeconds}s ·{' '}
                        {project.narrationSegmentCount === undefined
                          ? `${project.sceneCount} 个旧版场景`
                          : `${project.narrationSegmentCount} 段口播`}
                        {project.location && !project.location.legacy
                          ? ` · ${project.location.relativeDirectory}`
                          : ''}
                      </span>
                    </span>
                  </button>
                  {project.location?.legacy && (
                    <div className="promotional-video-legacy" role="note">
                      <span>在隐藏目录，不在文件树里，也不进 Git</span>
                      <button
                        type="button"
                        disabled={moving !== null}
                        onClick={() => void moveProject(project)}
                      >
                        {moving === project.id ? '移动中…' : '移到项目目录…'}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
