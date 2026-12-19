import type { Command } from '../../../stores/command-store'
import { useToastStore } from '../../../components/common/Toast'
import type { CommandContext, ContextTarget } from '../context-target'
import { getImagePreviewContextSurface } from '../image-preview-context-surface'
import type { MenuContribution } from '../menu-contribution-registry'

type ImagePreviewTarget = Extract<ContextTarget, { kind: 'image-preview' }>

function imagePreviewTarget(context?: CommandContext): ImagePreviewTarget | null {
  return context?.target?.kind === 'image-preview' ? context.target : null
}

export function createImagePreviewContextCommands(): Command[] {
  return previewActions.map(({ id, label, shortcut }) => ({
    id: 'imagePreview.' + id,
    label,
    shortcut,
    contextOnly: true,
    category: '图片',
    visible: (context) => {
      const target = imagePreviewTarget(context)
      return Boolean(
        target && (id === 'copyImage' || getImagePreviewContextSurface(target.tabId)?.[id]),
      )
    },
    enabled: (context) => {
      const target = imagePreviewTarget(context)
      return target && getImagePreviewContextSurface(target.tabId)
        ? true
        : { enabled: false, reason: '图片预览尚未就绪' }
    },
    action: async (context) => {
      const target = imagePreviewTarget(context)
      const surface = target && getImagePreviewContextSurface(target.tabId)
      const run = surface?.[id]
      if (!run) throw new Error('图片预览尚未就绪')
      await run()
      if (id !== 'reveal')
        useToastStore
          .getState()
          .show(id === 'copyImage' ? '图片已复制' : '已复制文件路径', 'success')
    },
  }))
}

const previewActions = [
  { id: 'copyImage', label: '复制图片', shortcut: 'Cmd/Ctrl+C' },
  { id: 'copyPath', label: '复制路径', shortcut: '⌥⌘C' },
  { id: 'reveal', label: '在 Finder 中显示', shortcut: undefined },
] as const

export const imagePreviewMenuContributions: MenuContribution[] = previewActions.map(
  ({ id }, order) => ({
    id: 'image-preview.' + id,
    targetKinds: ['image-preview'],
    group: '40-copy',
    order,
    commandId: 'imagePreview.' + id,
  }),
)
