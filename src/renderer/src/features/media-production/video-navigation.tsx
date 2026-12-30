import { useBoundTab } from '../agent-conversations/bound-tab-context'
import { getMediaProjectDraft } from './media-project-draft-registry'
import { create } from 'zustand'
import { createPortal } from 'react-dom'
import { useCallback, type ReactNode } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import type {
  MediaProjectPlatform,
  MediaProjectSummary,
} from '@shared/media-production/media-project-types'
import { CURRENT_VERSION_ID, VIDEO_PLATFORMS } from '@shared/media-production/video-versions'
import { useAgentStore } from '../../stores/agent-store'
import { mountFileResource } from '../agent-conversations/mount-file'
import { parseMessageParts, withMessageParts } from '@shared/message-parts'
import { useToastStore } from '../../components/common/Toast'

export const NEW_VIDEO = 'new-video'

export async function createQuickVideoProject(root: string, source?: string) {
  const toast = useToastStore.getState().show
  const baseName = source
    ? (source.split(/[\\/]/).at(-1) ?? '新建视频').replace(/\.[^.]+$/, '').slice(0, 60) ||
      '新建视频'
    : '新建视频'
  const result = await window.cclinkStudio.mediaProjects.create({
    workspacePath: root,
    title: baseName,
    parent: '视频',
    platforms: ['bilibili'],
    mutedCopy: true,
    materials: [],
    start: source ? { kind: 'footage', path: source } : { kind: 'empty' },
  })
  if (!result.success) {
    toast(result.error.message, 'error')
    return null
  }
  useUIStore.getState().showPanel('video-creation')
  useUIStore.getState().setAgentPanelMode('right', 'user')
  const tabTitle = `${result.project.title} · v1`
  useTabStore.getState().openTab({
    type: 'media-production',
    workspaceRef: { kind: 'local', path: root },
    title: tabTitle,
    icon: '🎬',
    mediaProject: {
      projectId: result.project.id,
      versionId: CURRENT_VERSION_ID,
      versionLabel: 'v1 · 初版',
    },
  })
  toast(`已初始化工程目录：${result.location?.relativeDirectory ?? '视频/' + baseName}`, 'success')
  return result.project
}

export async function prepareVideoNavigation(projectId?: string, versionId = CURRENT_VERSION_ID) {
  const { tabs, activeTabId } = useTabStore.getState()
  const active = tabs.find((t) => t.id === activeTabId)
  if (active?.type !== 'media-production' || !active.dirty) return true
  if (
    projectId &&
    active.mediaProject?.projectId === projectId &&
    (active.mediaProject.versionId ?? CURRENT_VERSION_ID) === versionId
  )
    return true

  const saved = await getMediaProjectDraft(active.id)
    ?.save()
    .catch(() => false)
  if (!saved) {
    useToastStore.getState().show('当前视频尚未保存，请检查后再切换标签页', 'error')
    return false
  }
  return useTabStore.getState().activeTabId === active.id
}

export async function openVideo(
  root: string,
  project?: Pick<MediaProjectSummary, 'title' | 'id'>,
  source?: string,
  version?: { id: string; label: string },
) {
  if (!(await prepareVideoNavigation(project?.id, version?.id))) return

  if (source) {
    await createQuickVideoProject(root, source)
    return
  }

  if (!project) {
    const listed = await window.cclinkStudio.mediaProjects.list(root)
    if (listed.success && listed.projects.length > 0) {
      const latest = listed.projects[0]
      await openVideo(root, { id: latest.id, title: latest.title })
      return
    }
    await createQuickVideoProject(root)
    return
  }

  useUIStore.getState().showPanel('video-creation')
  const versionId = version?.id ?? CURRENT_VERSION_ID
  const label = version?.label
  useTabStore.getState().openTab({
    type: 'media-production',
    workspaceRef: { kind: 'local', path: root },
    title: label ? `${label}` : project.title,
    icon: '🎬',
    mediaProject: {
      projectId: project.id,
      versionId,
      ...(label ? { versionLabel: label } : {}),
    },
  })
}

export function closeVersionTabs(root: string, projectId: string, versionId: string) {
  const { tabs, closeTab } = useTabStore.getState()
  for (const tab of tabs) {
    if (
      tab.type === 'media-production' &&
      tab.workspaceRef?.kind === 'local' &&
      tab.workspaceRef.path === root &&
      tab.mediaProject?.projectId === projectId &&
      (tab.mediaProject.versionId ?? CURRENT_VERSION_ID) === versionId
    ) {
      closeTab(tab.id)
    }
  }
}

export function rebindPromotedVersionTab(
  root: string,
  projectId: string,
  promotedVersionId: string,
  nextLabel: string,
): boolean {
  const { tabs } = useTabStore.getState()
  const target = tabs.find(
    (tab) =>
      tab.type === 'media-production' &&
      tab.workspaceRef?.kind === 'local' &&
      tab.workspaceRef.path === root &&
      tab.mediaProject?.projectId === projectId &&
      tab.mediaProject.versionId === promotedVersionId,
  )
  if (!target) return false
  useTabStore.setState((state) => ({
    activeTabId: target.id,
    tabs: state.tabs.map((tab) =>
      tab.id === target.id && tab.mediaProject
        ? {
            ...tab,
            title: nextLabel,
            mediaProject: {
              ...tab.mediaProject,
              versionId: CURRENT_VERSION_ID,
              versionLabel: nextLabel,
            },
          }
        : tab,
    ),
  }))
  return true
}

type Slot = { root: string; node: HTMLDivElement; projects: MediaProjectSummary[] }
const useSlot = create<{ target: Slot | null }>(() => ({ target: null }))
export function VideoResourceSlot({
  root,
  projects,
}: {
  root: string
  projects: MediaProjectSummary[]
}) {
  const attach = useCallback(
    (node: HTMLDivElement | null) =>
      useSlot.setState({ target: node ? { root, node, projects } : null }),
    [root, projects],
  )
  return <div ref={attach} className="video-rail-slot" />
}
export function useVideoRail(root: string) {
  const target = useSlot((s) => s.target)
  const here = target?.root === root ? target : null
  return {
    projects: here?.projects,
    rail: (children: ReactNode) =>
      here ? createPortal(<div className="video-rail">{children}</div>, here.node) : null,
  }
}

/** 单行单选发布平台与画幅（v2 极简规范：一次只选一个，支持一键派生平台 Tab） */
export function VideoPlatformRow({
  platform,
  onSelect,
  onCreatePlatformTab,
  disabled,
}: {
  platform: MediaProjectPlatform
  onSelect: (next: MediaProjectPlatform) => void
  onCreatePlatformTab?: () => void
  disabled?: boolean
}) {
  return (
    <section className="video-rail-section">
      <div className="video-rail-head">
        <h4>发布平台与画幅</h4>
        {onCreatePlatformTab && (
          <button
            type="button"
            className="video-mini-btn"
            disabled={disabled}
            title="基于当前版本派生一个新平台 Tab"
            onClick={onCreatePlatformTab}
          >
            ＋ 平台Tab
          </button>
        )}
      </div>
      <div className="video-platform-row" role="radiogroup" aria-label="发布平台与画幅">
        {VIDEO_PLATFORMS.map((item) => {
          const active = platform === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={active}
              className={active ? 'active' : ''}
              disabled={disabled}
              onClick={() => onSelect(item.id)}
            >
              {item.label}
            </button>
          )
        })}
      </div>
    </section>
  )
}

export function shortPath(root: string, path: string) {
  return path.startsWith(root + '/') ? path.slice(root.length + 1) : path.split('/').pop() || path
}

export async function chooseMaterial(
  root: string,
  videoOnly = false,
  target?: 'logo' | 'music' | 'narration',
) {
  const result = await window.cclinkStudio.dialog.showOpenDialog({
    title: videoOnly ? '选择原始视频' : '添加素材',
    defaultPath: root,
    filters: target
      ? target === 'logo'
        ? [{ name: '品牌图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }]
        : [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac'] }]
      : [
          {
            name: videoOnly ? '视频' : '图片、视频、声音与文稿',
            extensions: [
              'mp4',
              'mov',
              'm4v',
              'webm',
              ...(videoOnly
                ? []
                : ['jpg', 'jpeg', 'png', 'webp', 'wav', 'mp3', 'm4a', 'aac', 'ogg', 'flac']),
            ],
          },
        ],
  })
  return result.canceled ? undefined : result.filePaths[0]
}

function videoTarget(root: string, projectId: string, versionId: string) {
  const binding = useBoundTab.getState()
  const video = binding?.video?.()
  const id = binding?.conversationId
  const current = () =>
    useBoundTab.getState() === binding &&
    !!binding?.current() &&
    binding.phase === 'ready' &&
    useAgentStore.getState().activeConversationId === id
  if (
    !id ||
    !current() ||
    binding?.workspacePath !== root ||
    video?.projectId !== projectId ||
    video.versionId !== versionId
  ) {
    useToastStore.getState().show('请先核对当前视频工程专属会话', 'info')
    return
  }
  return { id, current }
}

export async function askVideoAgent(options: {
  projectId: string
  versionId: string
  root: string
  directory: string
  versionLabel: string
  viewMode: 'video' | 'outline'
  focusHint?: string
  intent: string
}) {
  const target = videoTarget(options.root, options.projectId, options.versionId)
  if (!target) return
  const { id, current } = target
  const store = useAgentStore.getState()
  const conversation = store.conversations[id]
  if (!conversation) return
  await mountFileResource(
    {
      id: 'file:' + options.directory + '/video-project.json',
      kind: 'file',
      label: shortPath(options.root, options.directory) + '/video-project.json',
      detail: options.directory + '/video-project.json',
      ref: { type: 'file', path: options.directory + '/video-project.json' },
    },
    id,
    options.root,
    current,
  )
  if (!current() || useAgentStore.getState().conversations[id]?.input !== conversation.input) return

  const draft = parseMessageParts(conversation.input)
  const header = `[预填时版本 ${options.versionLabel} · ${options.viewMode === 'outline' ? '大纲' : '视频'}${
    options.focusHint ? ' · ' + options.focusHint : ''
  }，发送前请核对当前版本]`
  const text = [
    header,
    draft.body.trim() || options.intent,
    `工程目录：${shortPath(options.root, options.directory)}`,
  ].join('\n')
  store.setInput(withMessageParts({ ...draft, body: text }), id)
  useUIStore.getState().setAgentPanelMode('right', 'user')
  useToastStore.getState().show('已将当前版本上下文填至右侧会话，确认后发送即可。', 'info')
}

export async function suggestRecordingCut(
  root: string,
  directory: string,
  shorten: boolean,
  context: { projectId: string; versionId: string; versionLabel?: string; focusHint?: string },
) {
  await askVideoAgent({
    projectId: context.projectId,
    versionId: context.versionId,
    root,
    directory,
    versionLabel: context?.versionLabel ?? '当前版本',
    viewMode: 'video',
    focusHint: context?.focusHint,
    intent: shorten
      ? '请将当前版本再压缩精简一些，保留锁定段与关键操作，剪掉等待和重复，核对画面数字后派生新版本。'
      : '请分析工程里的录屏素材，剪掉等待和无关切换，保留关键操作与检查结果，配上简短准确字幕并生成新版本。',
  })
}

export async function citeFile(root: string, path: string, projectId: string, versionId: string) {
  const target = videoTarget(root, projectId, versionId)
  if (!target) return
  await mountFileResource(
    {
      id: 'file:' + path,
      kind: 'file',
      label: path.split('/').pop()!,
      detail: path,
      ref: { type: 'file', path },
    },
    target.id,
    root,
    target.current,
  )
  if (!target.current()) return
  useUIStore.getState().setAgentPanelMode('right', 'user')
  useToastStore.getState().show('已添加到当前会话资源栏', 'success')
}
