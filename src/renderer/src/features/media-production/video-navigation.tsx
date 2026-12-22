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
import { useAgentStore } from '../../stores/agent-store'
import { mountFileResource } from '../agent-conversations/mount-file'
import { useToastStore } from '../../components/common/Toast'

export const NEW_VIDEO = 'new-video'
export async function openVideo(root: string, project?: Pick<MediaProjectSummary, 'title' | 'id'>) {
  const { tabs, activeTabId } = useTabStore.getState()
  const active = tabs.find((t) => t.id === activeTabId)
  if (active?.type === 'media-production' && active.dirty) {
    const saved = await getMediaProjectDraft(active.id)?.save()
    if (!saved)
      return useToastStore.getState().show('当前视频尚未保存，请检查后再切换工程', 'error')
    if (useTabStore.getState().activeTabId !== active.id) return
  }
  useUIStore.getState().showPanel('video-creation')
  useTabStore.getState().openTab({
    type: 'media-production',
    workspaceRef: { kind: 'local', path: root },
    title: project?.title ?? '视频创作',
    icon: '🎬',
    mediaProject: { projectId: project?.id ?? NEW_VIDEO },
  })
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
const destinations = [
  ['bilibili', 'B 站', '16:9'],
  ['douyin', '抖音', '9:16'],
  ['wechat-video', '视频号', '9:16'],
] as const
type Options = { platforms: MediaProjectPlatform[]; mutedCopy: boolean }
export function VideoTargets({
  options,
  update,
}: {
  options: Options
  update: (next: Options) => void
}) {
  return (
    <section>
      <h4>发布平台</h4>
      <div className="video-targets">
        {destinations.map(([id, name, ratio]) => {
          const checked = options.platforms.includes(id)
          return (
            <button
              key={id}
              aria-pressed={checked}
              disabled={checked && options.platforms.length === 1}
              onClick={() =>
                update({
                  ...options,
                  platforms: checked
                    ? options.platforms.filter((p) => p !== id)
                    : [...options.platforms, id],
                })
              }
            >
              {name}
              <small>{ratio}</small>
            </button>
          )
        })}
      </div>
      <label>
        <input
          type="checkbox"
          checked={options.mutedCopy}
          onChange={(e) => update({ ...options, mutedCopy: e.target.checked })}
        />{' '}
        附带无声版
      </label>
    </section>
  )
}

export function shortPath(root: string, path: string) {
  return path.startsWith(root + '/') ? path.slice(root.length + 1) : path.split('/').pop() || path
}
export async function chooseMaterial(root: string, videoOnly = false) {
  const result = await window.cclinkStudio.dialog.showOpenDialog({
    title: videoOnly ? '选择原始视频' : '添加素材',
    defaultPath: root,
    filters: [
      {
        name: videoOnly ? '视频' : '图片、视频和声音',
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
export async function citeFile(root: string, path: string) {
  const conversationId = useAgentStore.getState().activeConversationId
  if (!useAgentStore.getState().conversations[conversationId])
    return useToastStore.getState().show('请在右侧开启会话后再引用', 'info')
  await mountFileResource(
    {
      id: 'file:' + path,
      kind: 'file',
      label: path.split('/').pop()!,
      detail: path,
      ref: { type: 'file', path },
    },
    conversationId,
    root,
  )
  useUIStore.getState().setAgentPanelMode('right', 'user')
  useToastStore.getState().show('已添加到当前会话资源栏', 'success')
}
