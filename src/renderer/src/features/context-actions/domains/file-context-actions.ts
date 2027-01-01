import { StaleContextTargetError } from '../context-target'
import { isFixedSpacePath } from '@shared/fixed-spaces'
import { useFixedSpacesStore } from '../../workspace-open/fixed-spaces-state'
import { selectUpload } from '../../cloud-storage/upload-command'
import { readVideoProjectId } from '../../media-production/video-project-file'
import { useUIStore } from '../../../stores/ui-store'
import { isManuscript } from '../../writing/documents'
import { openWriting } from '../../writing/open-writing'
import { confirmTrashDrafts } from '../../../utils/confirm-trash-drafts'
import { openVideo } from '../../media-production/video-navigation'
import { suggestWorkFor } from '../../history/work-modes'
import { useAgentStore } from '../../../stores/agent-store'
import { hasPendingEditorChanges } from '../../editor-save-guard'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../../stores/workspace-store'
import { useEditorStore, type EditorFileState } from '../../../stores/editor-store'
import { useFsStore } from '../../../stores/fs-store'
import { useTabStore } from '../../../stores/tab-store'
import type { Command } from '../../../stores/command-store'
import { useToastStore } from '../../../components/common/Toast'
import { openLocalFile } from '../../local-browse/open-local-path'
import { isHtmlFileExtension } from '../../../utils/html-files'
import type { CommandContext, ContextTarget } from '../context-target'
import { confirmDiaryPathChange } from '../../workspace-open/diary-files'
import type { MenuContribution } from '../menu-contribution-registry'
import { isHistoryPath } from '@shared/history/history-file'
import { captureWorkbenchIntent } from '../../../utils/workbench-intent'
import { useScheduledTaskStore } from '../../scheduled-tasks/scheduled-task-store'
import { fileTaskTab, isTaskArchive } from '../../scheduled-tasks/file-task'
import { isLongtermPath } from '@shared/history/longterm-task-file'
import { projectRelativePath } from '../../task-tabs/task-actions'
import { localResourceActions } from './tab-conversation-actions'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { usesMarkdownResources } from '@shared/markdown-paths'
import { isImageFileExtension } from '@shared/file-types'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { copyLocalImageToClipboard } from '../../../utils/image-clipboard'

let fileTaskRequest = 0

type FileTarget = Extract<ContextTarget, { kind: 'file' }>
type TabTarget = Extract<ContextTarget, { kind: 'tab' }>

interface LocalPathTarget {
  path: string
  workspacePath: string | null
}

function fileTarget(context?: CommandContext): FileTarget | null {
  return context?.target?.kind === 'file' ? context.target : null
}

function requireFileTarget(context?: CommandContext): FileTarget {
  const target = fileTarget(context)
  if (!target) throw new Error('文件目标已失效')
  const fsState = useFsStore.getState()
  if (
    fsState.workspacePath !== target.workspaceKey ||
    !treeContainsPath(fsState.tree, target.path)
  ) {
    throw new Error('文件或目录已不存在')
  }
  return target
}

const fileActions = localResourceActions(
  'file',
  '文件',
  'fileTree',
  'file.send',
  'fileTree.sendToConversation',
  (context) => {
    const target = requireFileTarget(context)
    const kind = target.fileType === 'directory' ? 'folder' : 'file'
    return {
      id: kind + ':' + target.path,
      kind,
      label: target.name,
      detail: target.path,
      ref: { type: kind, path: target.path, workspaceKey: target.workspaceKey },
    }
  },
  (ctx) => fileTarget(ctx)?.fileType === 'directory',
)

function tabTarget(context?: CommandContext): TabTarget | null {
  return context?.target?.kind === 'tab' ? context.target : null
}

function resolveLocalPathTarget(context?: CommandContext): LocalPathTarget | null {
  const file = fileTarget(context)
  if (file) {
    return { path: file.path, workspacePath: file.workspaceKey }
  }

  const target = tabTarget(context)
  if (!target) return null
  const tab = useTabStore.getState().tabs.find((item) => item.id === target.tabId)
  if (!tab?.filePath || tab.type === 'remote-file' || tab.remoteFile) return null
  return {
    path: tab.filePath,
    workspacePath: tab.workspaceRef?.kind === 'local' ? tab.workspaceRef.path : target.workspaceKey,
  }
}

function requireLocalPathTarget(context?: CommandContext): LocalPathTarget {
  if (context?.target?.kind === 'file') {
    const target = requireFileTarget(context)
    return { path: target.path, workspacePath: target.workspaceKey }
  }
  const target = resolveLocalPathTarget(context)
  if (!target) throw new Error('当前标签页没有本地文件路径')
  return target
}

function treeContainsPath(
  nodes: ReturnType<typeof useFsStore.getState>['tree'],
  path: string,
): boolean {
  return nodes.some(
    (node) => node.path === path || (node.children ? treeContainsPath(node.children, path) : false),
  )
}

function parentPath(path: string): string {
  const index = path.lastIndexOf('/')
  return index > 0 ? path.slice(0, index) : '/'
}

function toWorkspaceRelativePath(filePath: string, workspacePath: string | null): string {
  if (!workspacePath) return filePath
  const root = workspacePath.replace(/\/+$/, '')
  if (filePath === root) return '.'
  if (filePath.startsWith(root + '/')) return filePath.slice(root.length + 1)
  return filePath
}

function isMarkdown(target: FileTarget | null): boolean {
  return Boolean(
    target?.fileType === 'file' && (target.extension === '.md' || target.extension === '.markdown'),
  )
}

function isHtml(target: FileTarget | null): boolean {
  return Boolean(target?.fileType === 'file' && isHtmlFileExtension(target.extension))
}

async function copyText(text: string, successMessage: string): Promise<void> {
  try {
    await copyTextToClipboard(text)
    useToastStore.getState().show(successMessage, 'success')
  } catch (error) {
    useToastStore.getState().show(`复制失败: ${String(error)}`, 'error')
  }
}

function withinTrash(paths: string[], path: string): boolean {
  return paths.some((root) => path === root || path.startsWith(root + '/'))
}

function affectedEditors(paths: string[]) {
  return Object.entries(useEditorStore.getState().files).filter(([path]) =>
    withinTrash(paths, path),
  )
}

function busy(path: string, file: EditorFileState): boolean {
  return !!file.saving || hasPendingEditorChanges(path)
}

type DiscardedDrafts = Map<string, EditorFileState>

function canRemove(path: string, file: EditorFileState, discarded: DiscardedDrafts) {
  if (busy(path, file)) return false
  if (!file.dirty) return true
  const approved = discarded.get(path)
  return (
    !!approved &&
    approved.sessionId === file.sessionId &&
    approved.currentContent === file.currentContent
  )
}

// The trash contains the last disk version only. Resolve every affected draft first, including
// inactive children of a directory and files in an explicitly included resource folder.
async function confirmTrashedDrafts(paths: string[]): Promise<DiscardedDrafts | null> {
  const workspace = captureActiveWorkspaceTarget()
  const editors = affectedEditors(paths)
  if (editors.some(([path, file]) => busy(path, file))) {
    useToastStore.getState().show('文件正在保存或导入图片，请稍后再删除', 'info')
    return null
  }
  const dirty = editors.filter(([, file]) => file.dirty)
  const discarded: DiscardedDrafts = new Map()
  if (!dirty.length) return discarded
  const response = await confirmTrashDrafts(
    dirty.map(([path]) => path),
    true,
  )
  if (response === 'cancel') return null
  for (const [path, file] of dirty) {
    const editor = useEditorStore.getState()
    const current = editor.files[path]
    if (
      !isWorkspaceTargetCurrent(workspace) ||
      !current ||
      current.sessionId !== file.sessionId ||
      busy(path, current)
    ) {
      throw new Error('文件状态已变化，请重新确认删除')
    }
    if (response === 'discard') discarded.set(path, file)
    else if (current.dirty && (await editor.saveFile(path)) !== 'saved')
      throw new Error('未能保存 ' + path + '，已取消删除')
  }
  return discarded
}

export function removeTrashedTargets(
  trashedPaths: string[],
  discarded: DiscardedDrafts = new Map(),
): void {
  // A user may have typed while the trash IPC was in flight. Leave those buffers open for Save As.
  const keep = new Set(
    affectedEditors(trashedPaths)
      .filter(([path, file]) => !canRemove(path, file, discarded))
      .map(([path]) => path),
  )
  const isTrashed = (path: string | undefined): boolean =>
    !!path && !keep.has(path) && withinTrash(trashedPaths, path)
  const tabStore = useTabStore.getState()
  for (const tab of [...tabStore.tabs]) if (isTrashed(tab.filePath)) tabStore.closeTab(tab.id)
  const editorStore = useEditorStore.getState()
  for (const path of Object.keys(editorStore.files))
    if (isTrashed(path)) editorStore.closeFile(path)
  if (keep.size)
    useToastStore.getState().show('移到废纸篓期间出现了新修改，已保留草稿，请另存为', 'info')
  const agentStore = useAgentStore.getState()
  for (const [conversationId, conversation] of Object.entries(agentStore.conversations)) {
    for (const resource of conversation.mountedResources) {
      if (isTrashed(resource.ref.path)) {
        agentStore.removeMountedResource(resource.id, conversationId)
      }
    }
  }
}

export function createFileContextCommands(): Command[] {
  return [
    {
      id: 'fileTree.newFile',
      label: '新建文件',
      contextOnly: true,
      category: '文件',
      risk: 'local-write',
      visible: (context) => fileTarget(context)?.fileType === 'directory',
      action: (context) => {
        const target = requireFileTarget(context)
        if (!target.expanded) void useFsStore.getState().toggleDir(target.path)
        useFsStore.getState().startEditing('new-file', target.path)
      },
    },
    {
      id: 'fileTree.newFolder',
      label: '新建文件夹',
      contextOnly: true,
      category: '文件',
      risk: 'local-write',
      visible: (context) => fileTarget(context)?.fileType === 'directory',
      action: (context) => {
        const target = requireFileTarget(context)
        if (!target.expanded) void useFsStore.getState().toggleDir(target.path)
        useFsStore.getState().startEditing('new-folder', target.path)
      },
    },
    {
      id: 'fileTree.openHtmlInBrowser',
      label: '用浏览器打开',
      contextOnly: true,
      category: '文件',
      visible: (context) => isHtml(fileTarget(context)),
      action: async (context) => {
        const target = requireFileTarget(context)
        await openLocalFile(target.path, { restoreHtmlView: 'browser' })
      },
    },
    {
      id: 'fileTree.openHtmlAsText',
      label: '以文本打开',
      contextOnly: true,
      category: '文件',
      visible: (context) => isHtml(fileTarget(context)),
      action: async (context) => {
        const target = requireFileTarget(context)
        await openLocalFile(target.path, { restoreHtmlView: 'editor' })
      },
    },
    {
      id: 'fileTree.editRecording',
      label: '剪成演示视频',
      contextOnly: true,
      category: '文件',
      visible: (context) => {
        const target = fileTarget(context)
        return !!(
          target?.fileType === 'file' &&
          target.workspaceKey &&
          /\.(mp4|mov|m4v|webm)$/i.test(target.path) &&
          useFsStore.getState().workspacePath === target.workspaceKey
        )
      },
      action: async (context) => {
        const t = requireFileTarget(context)
        if (t.workspaceKey && useFsStore.getState().workspacePath === t.workspaceKey)
          await openVideo(t.workspaceKey, undefined, t.path)
      },
    },
    {
      id: 'fileTree.openVideoProject',
      label: '打开视频工程',
      contextOnly: true,
      category: '文件',
      // Shown when the tree already lists video-project.json in the folder (menus decide synchronously).
      visible: (context) => {
        const target = fileTarget(context)
        return Boolean(
          target?.fileType === 'directory' &&
          treeContainsPath(
            useFsStore.getState().tree,
            `${target.path.replace(/\/+$/, '')}/video-project.json`,
          ),
        )
      },
      action: async (context) => {
        const target = requireFileTarget(context)
        const projectId = await readVideoProjectId(target.path)
        const workspacePath = target.workspaceKey
        if (!projectId || !workspacePath) throw new Error('这个文件夹不是视频工程')
        openVideo(workspacePath, { id: projectId, title: target.name })
      },
    },
    {
      id: 'fileTree.useCapability',
      label: '对它使用能力',
      contextLabel: (context) => {
        const t = context && fileTarget(context)
        return t?.fileType === 'file' && isManuscript(t.path)
          ? '用写作能力打开'
          : t?.name === 'video-project.json'
            ? '用视频创作打开'
            : '对它使用能力'
      },
      contextOnly: true,
      category: '文件',
      visible: (context) => {
        const target = fileTarget(context)
        return Boolean(target && !isHistoryPath(target.path) && !isLongtermPath(target.path))
      },
      action: async (context) => {
        const target = requireFileTarget(context)
        const relative = target.workspaceKey
          ? projectRelativePath(target.workspaceKey, target.path)
          : null
        if (!relative) throw new Error('只能对当前项目里的文件使用能力')
        if (target.fileType === 'file' && isManuscript(target.path))
          return openWriting(target.workspaceKey!, target.path)
        if (target.fileType === 'file' && target.name === 'video-project.json') {
          const id = await readVideoProjectId(target.path.slice(0, -'/video-project.json'.length))
          if (!id) throw Error('视频工程文件无效')
          await openVideo(target.workspaceKey!, { id, title: target.name })
          return
        }
        if (target.fileType === 'file' && /\.ste?p$/i.test(target.path)) {
          const { startStepDesign } = await import('../../cad/product-design/StepEntry')
          return startStepDesign(target.path)
        }
        // A folder with model.step is a part to edit in place.
        const isPart =
          target.fileType === 'directory' &&
          (await window.cclinkStudio.fs
            .stat(`${target.path.replace(/\/+$/, '')}/model.step`)
            .then((info) => info.type === 'file')
            .catch(() => false))
        const isVideo =
          !isPart &&
          target.fileType === 'directory' &&
          Boolean(await readVideoProjectId(target.path))
        const children =
          target.fileType === 'directory'
            ? (await window.cclinkStudio.fs.readDir(target.path).catch(() => [])).map(
                (entry) => entry.name,
              )
            : []
        const suggestion = suggestWorkFor({
          relative,
          directory: target.fileType === 'directory',
          isPart,
          isVideo,
          children,
        })
        if (suggestion.mode === 'ai-video') {
          const id = await readVideoProjectId(target.path)
          if (id) await openVideo(target.workspaceKey!, { id, title: target.name })
          return
        }
        if (suggestion.mode === 'writing') {
          useUIStore.getState().showPanel('writing')
          return
        }
        if (suggestion.mode === 'board-check') {
          const { openDirectory } = await import('../../agent-conversations/directory-capability')
          openDirectory(
            target.workspaceKey!,
            target.fileType === 'directory'
              ? target.path
              : target.path.slice(0, target.path.lastIndexOf('/')),
            'production-board',
          )
          return
        }
        const { openPartDirectory } = await import('../../cad/product-design/StepEntry')
        return openPartDirectory(target.workspaceKey!, target.path)
      },
    },
    {
      id: 'fileTree.scheduledTask',
      label: '为它建定时任务…',
      contextOnly: true,
      category: '文件',
      visible: (context) => {
        const target = fileTarget(context)
        return !!target?.workspaceKey && !isHistoryPath(target.path)
      },
      contextLabel: (context) => {
        const target = fileTarget(context)
        return target && isTaskArchive(target) ? '打开对应的定时任务…' : '为它建定时任务…'
      },
      action: async (context) => {
        const target = requireFileTarget(context)
        const root = target.workspaceKey
        const relative = root && projectRelativePath(root, target.path)
        if (!root || !relative) throw Error('只能为当前项目里的文件或文件夹建定时任务')
        const intent = captureWorkbenchIntent({ kind: 'local', path: root })
        if (!intent.workspaceCurrent()) throw Error('请在原项目中操作')
        const request = ++fileTaskRequest
        // Switching away and back also supersedes an unresolved click.
        const unsubscribe = useTabStore.subscribe((next, prev) => {
          if (next.activeTabId !== prev.activeTabId && request === fileTaskRequest)
            fileTaskRequest++
        })
        try {
          const { tab, task } = await fileTaskTab(root, target, relative)
          if (request !== fileTaskRequest || !intent.current()) return
          requireFileTarget(context)
          if (task) useScheduledTaskStore.getState().upsert(root, task)
          useTabStore.getState().openTab(tab)
        } finally {
          unsubscribe()
        }
      },
    },
    ...fileActions.commands,
    {
      id: 'fileTree.rename',
      label: '重命名',
      contextOnly: true,
      category: '文件',
      risk: 'local-write',
      action: async (context) => {
        const target = requireFileTarget(context)
        const inputValue = context?.inputValue
        if (inputValue === undefined) {
          useFsStore.getState().startEditing(target.path)
          return
        }
        const destination = target.path.slice(0, target.path.lastIndexOf('/') + 1) + inputValue
        if (!confirmDiaryPathChange(target.path, destination)) {
          // My Space: the user kept the name so history and drafting still find this diary.
          useFsStore.getState().cancelEditing()
          return
        }
        const renamed = await useFsStore.getState().confirmRename(target.path, inputValue)
        if (!renamed) {
          throw new Error(useFsStore.getState().operationError ?? '文件重命名失败')
        }
      },
    },
    ...[false, true].map(
      (trash): Command => ({
        id: trash ? 'fileTree.uploadToDriveAndTrash' : 'fileTree.uploadToDrive',
        label: trash ? '上传并校验后移入废纸篓' : '上传到 Google Drive…',
        category: '文件',
        contextOnly: true,
        visible: (c) => {
          const root = fileTarget(c)?.workspaceKey
          return !!root && !isFixedSpacePath(useFixedSpacesStore.getState().spaces, root)
        },
        action: async (c) => {
          const current = () => {
            try {
              return !!requireFileTarget(c).workspaceKey
            } catch {
              return false
            }
          }
          if (!current()) throw new StaleContextTargetError('文件已变化')
          const t = requireFileTarget(c)
          if (!t.workspaceKey) throw new StaleContextTargetError('项目已变化')
          await selectUpload(t.workspaceKey, t.path, current, trash)
        },
      }),
    ),
    {
      id: 'fileTree.copyImage',
      label: '复制图片',
      contextOnly: true,
      category: '文件',
      visible: (context) => {
        const target = fileTarget(context)
        return target?.fileType === 'file' && isImageFileExtension(target.extension)
      },
      action: async (context) => {
        const target = requireFileTarget(context)
        await copyLocalImageToClipboard(target.path)
        useToastStore.getState().show('图片已复制', 'success')
      },
    },
    {
      id: 'fileTree.copyEntry',
      label: '复制',
      shortcut: '⌘C',
      contextOnly: true,
      category: '文件',
      action: async (context) => {
        const target = requireFileTarget(context)
        if (!target.workspaceKey) throw new Error('当前文件没有本地工作区归属')
        await useFsStore.getState().copyEntryToClipboard({
          workspacePath: target.workspaceKey,
          path: target.path,
          name: target.name,
          fileType: target.fileType,
        })
        useToastStore.getState().show(`已复制 ${target.name}`, 'success')
      },
    },
    {
      id: 'fileTree.pasteEntry',
      label: '粘贴',
      shortcut: '⌘V',
      contextOnly: true,
      category: '文件',
      risk: 'local-write',
      enabled: (context) => {
        const target = fileTarget(context)
        return target?.workspaceKey ? true : { enabled: false, reason: '粘贴目标已失效' }
      },
      action: async (context) => {
        const raw = fileTarget(context)
        const target =
          raw &&
          raw.fileType === 'directory' &&
          raw.path === useFsStore.getState().workspacePath &&
          raw.workspaceKey === raw.path
            ? raw
            : requireFileTarget(context)
        const result = await useFsStore.getState().pasteClipboardEntry(target.path, target.fileType)
        if (!result) {
          throw new Error(useFsStore.getState().operationError ?? '文件粘贴失败')
        }
        const message =
          result.count && result.count > 1
            ? '已粘贴 ' + result.count + ' 个文件'
            : '已粘贴为 ' + result.destinationPath.split('/').at(-1)
        useToastStore
          .getState()
          .show(
            result.errors?.length ? message + '，已跳过 ' + result.errors.join('、') : message,
            result.errors?.length ? 'warning' : 'success',
          )
      },
    },
    {
      id: 'fileTree.copyAbsolutePath',
      label: '复制绝对路径',
      contextOnly: true,
      category: '文件',
      visible: (context) => Boolean(resolveLocalPathTarget(context)),
      action: (context) => copyText(requireLocalPathTarget(context).path, '已复制绝对路径'),
    },
    {
      id: 'fileTree.copyRelativePath',
      label: '复制相对路径',
      contextOnly: true,
      category: '文件',
      visible: (context) => Boolean(resolveLocalPathTarget(context)),
      action: (context) => {
        const target = requireLocalPathTarget(context)
        const relativePath = toWorkspaceRelativePath(target.path, target.workspacePath)
        return copyText(
          relativePath,
          relativePath === target.path ? '已复制路径' : '已复制相对路径',
        )
      },
    },
    {
      id: 'fileTree.revealInFileManager',
      label: '在 Finder 中显示',
      contextOnly: true,
      category: '文件',
      action: async (context) => {
        const target = requireFileTarget(context)
        if (!target.workspaceKey) throw new Error('当前文件没有本地工作区归属')
        await window.cclinkStudio.fs.revealPath({
          workspacePath: target.workspaceKey,
          targetPath: target.path,
        })
      },
    },
    {
      id: 'fileTree.extractZip',
      label: '解压到同名文件夹',
      contextOnly: true,
      category: '文件',
      risk: 'local-write',
      visible: (context) => fileTarget(context)?.extension === '.zip',
      action: async (context) => {
        const target = requireFileTarget(context)
        try {
          const result = await window.cclinkStudio.fs.extractZip(target.path)
          await useFsStore.getState().refreshDir(parentPath(target.path))
          useToastStore.getState().show(`已解压到 ${result.targetDir}`, 'success')
        } catch (error) {
          useToastStore.getState().show(`解压失败: ${String(error)}`, 'error')
        }
      },
    },
    {
      id: 'fileTree.exportMarkdownZip',
      label: '导出 Markdown ZIP',
      contextOnly: true,
      category: '文件',
      visible: (context) => isMarkdown(fileTarget(context)),
      action: async (context) => {
        const target = requireFileTarget(context)
        const result = await window.cclinkStudio.dialog.showSaveDialog({
          title: '导出 Markdown 文档包',
          defaultPath: target.path.replace(/\.(?:md|markdown)$/i, '.zip'),
          filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
        })
        if (result.canceled || !result.filePath) return
        try {
          const exported = await window.cclinkStudio.fs.exportMarkdownDocumentZip({
            documentPath: target.path,
            targetPath: result.filePath,
          })
          await useFsStore.getState().refreshDir(parentPath(target.path))
          useToastStore
            .getState()
            .show(`已导出 ${exported.entries} 个文件到 ${exported.zipPath}`, 'success')
        } catch (error) {
          useToastStore
            .getState()
            .show(error instanceof Error ? error.message : 'Markdown ZIP 导出失败', 'error')
        }
      },
    },
    {
      id: 'fileTree.previewWechat',
      label: '预览微信格式',
      contextOnly: true,
      category: '文件',
      visible: (context) => isMarkdown(fileTarget(context)),
      action: (context) => {
        const target = requireFileTarget(context)
        useTabStore.getState().openTab({
          type: 'preview',
          title: `预览: ${target.name}`,
          icon: '👁️',
          filePath: target.path,
        })
      },
    },
    {
      id: 'fileTree.exportWechat',
      label: '导出微信格式',
      contextOnly: true,
      category: '文件',
      visible: (context) => isMarkdown(fileTarget(context)),
      action: async (context) => {
        const target = requireFileTarget(context)
        try {
          const file = await window.cclinkStudio.fs.readFile(target.path)
          const content = typeof file === 'string' ? file : file.content
          const result = await window.cclinkStudio.wechat.convert(content, target.path)
          if (result.error || !result.html) {
            useToastStore.getState().show(`转换失败: ${result.error ?? '未生成 HTML'}`, 'error')
            return
          }
          const blob = new Blob([result.html], { type: 'text/html' })
          await navigator.clipboard.write([new ClipboardItem({ 'text/html': blob })])
          const warnings = result.warnings ?? []
          useToastStore
            .getState()
            .show(
              warnings.length > 0
                ? `已复制，但有 ${warnings.length} 项图片提示`
                : `已复制${result.embeddedImages ? `，包含 ${result.embeddedImages} 张本地图片` : ''}`,
              warnings.length > 0 ? 'info' : 'success',
            )
        } catch (error) {
          useToastStore.getState().show(`导出失败: ${String(error)}`, 'error')
        }
      },
    },
    {
      id: 'fileTree.wechatUnsupported',
      label: '微信格式仅支持 Markdown 文件',
      contextOnly: true,
      category: '文件',
      visible: (context) => {
        const target = fileTarget(context)
        return Boolean(target && !isMarkdown(target) && !isHtml(target))
      },
      enabled: () => false,
      action: () => undefined,
    },
    {
      id: 'fileTree.trash',
      label: '移到废纸篓…',
      contextOnly: true,
      category: '文件',
      risk: 'destructive',
      action: async (context) => {
        const target = requireFileTarget(context)
        if (!target.workspaceKey) throw new Error('当前文件没有本地工作区归属')
        const workspace = captureActiveWorkspaceTarget()
        const markdown = isMarkdown(target)
        const inspection = markdown
          ? await window.cclinkStudio.fs.inspectMarkdownDocument(target.path)
          : null
        const hasAssets = Boolean(inspection?.assetDirectoryPresent || inspection?.legacyAssetDir)
        const confirmation = await window.cclinkStudio.dialog.showMessageBox({
          type: 'warning',
          title: '移到废纸篓',
          message: `要删除 ${target.name} 吗？`,
          detail: hasAssets
            ? '默认保留配套资源目录。一起删除前会检查工作区内其他 Markdown 文档是否使用这些资源。'
            : '文件将移到系统废纸篓，可以从废纸篓恢复。',
          buttons: hasAssets ? ['取消', '仅 Markdown', 'Markdown 和资源'] : ['取消', '移到废纸篓'],
          defaultId: 1,
          cancelId: 0,
        })
        if (confirmation.response === 0) return
        const includeAssets = hasAssets && confirmation.response === 2
        const paths = [target.path]
        if (includeAssets && inspection) {
          if (inspection.assetDirectoryPresent) paths.push(inspection.assetDir)
          if (inspection.legacyAssetDir) paths.push(inspection.legacyAssetDir)
        }
        if (!isWorkspaceTargetCurrent(workspace)) return
        const discarded = await confirmTrashedDrafts(paths)
        if (!discarded || !isWorkspaceTargetCurrent(workspace)) return
        if (affectedEditors(paths).some(([path, file]) => !canRemove(path, file, discarded)))
          throw new Error('出现了新的修改，请重新确认删除')
        if (includeAssets) {
          const resources = paths.slice(1)
          for (const [path, file] of Object.entries(useEditorStore.getState().files)) {
            if (
              file.dirty &&
              isMarkdownDocumentPath(path) &&
              !paths.some((root) => path === root || path.startsWith(root + '/')) &&
              usesMarkdownResources(path, file.currentContent, resources)
            ) {
              throw new Error('未保存的 ' + path + ' 正在使用这些资源，请选择“仅 Markdown”')
            }
          }
        }
        const result = markdown
          ? await window.cclinkStudio.fs.trashMarkdownDocument({
              workspacePath: target.workspaceKey,
              documentPath: target.path,
              includeAssets,
            })
          : {
              trashedPaths: [
                (
                  await window.cclinkStudio.fs.trashPath({
                    workspacePath: target.workspaceKey,
                    targetPath: target.path,
                  })
                ).trashedPath,
              ],
              failedPaths: [],
            }
        if (!isWorkspaceTargetCurrent(workspace)) return
        removeTrashedTargets(result.trashedPaths, discarded)
        await useFsStore.getState().refreshDir(parentPath(target.path))
        if (result.failedPaths.length > 0) {
          useToastStore
            .getState()
            .show(
              `Markdown 已移到废纸篓，但 ${result.failedPaths.length} 个资源目录未能移动`,
              'error',
            )
        } else {
          useToastStore
            .getState()
            .show(
              includeAssets ? 'Markdown 和资源已移到废纸篓' : `${target.name} 已移到废纸篓`,
              'success',
            )
        }
      },
    },
  ]
}

export const fileMenuContributions: MenuContribution[] = [
  {
    id: 'file.new-file',
    targetKinds: ['file'],
    group: '10-create',
    order: 10,
    commandId: 'fileTree.newFile',
    icon: '📄',
  },
  {
    id: 'file.new-folder',
    targetKinds: ['file'],
    group: '10-create',
    order: 20,
    commandId: 'fileTree.newFolder',
    icon: '📁',
  },
  {
    id: 'file.open-html-browser',
    targetKinds: ['file'],
    group: '20-open',
    order: 10,
    commandId: 'fileTree.openHtmlInBrowser',
    icon: '🌐',
  },
  {
    id: 'file.open-html-text',
    targetKinds: ['file'],
    group: '20-open',
    order: 20,
    commandId: 'fileTree.openHtmlAsText',
    icon: '</>',
  },
  {
    id: 'file.edit-recording',
    targetKinds: ['file'],
    group: '30-edit',
    order: 3,
    commandId: 'fileTree.editRecording',
    icon: '🎬',
  },
  {
    id: 'file.open-video-project',
    targetKinds: ['file'],
    group: '30-edit',
    order: 4,
    commandId: 'fileTree.openVideoProject',
    icon: '🎬',
  },
  {
    id: 'file.use-capability',
    targetKinds: ['file'],
    group: '30-edit',
    order: 5,
    commandId: 'fileTree.useCapability',
    icon: '◎',
  },
  {
    id: 'file.scheduled-task',
    targetKinds: ['file'],
    group: '30-edit',
    order: 6,
    commandId: 'fileTree.scheduledTask',
    icon: '◷',
  },
  ...fileActions.contributions,
  {
    id: 'file.rename',
    targetKinds: ['file'],
    group: '30-edit',
    order: 20,
    commandId: 'fileTree.rename',
    icon: '✎',
    inlineInput: {
      ariaLabel: '重命名文件或文件夹',
      initialValue: (context) => fileTarget(context)?.name ?? '',
    },
  },
  {
    id: 'file.upload-to-drive',
    targetKinds: ['file'],
    group: '35-cloud',
    order: 10,
    commandId: 'fileTree.uploadToDrive',
    icon: '☁',
  },
  {
    id: 'file.upload-to-drive-and-trash',
    targetKinds: ['file'],
    group: '35-cloud',
    order: 20,
    commandId: 'fileTree.uploadToDriveAndTrash',
    icon: '☁',
  },
  {
    id: 'file.copy-image',
    targetKinds: ['file'],
    group: '40-copy',
    order: 5,
    commandId: 'fileTree.copyImage',
  },
  {
    id: 'file.copy-entry',
    targetKinds: ['file'],
    group: '40-copy',
    order: 10,
    commandId: 'fileTree.copyEntry',
    icon: '⧉',
  },
  {
    id: 'file.paste-entry',
    targetKinds: ['file'],
    group: '40-copy',
    order: 20,
    commandId: 'fileTree.pasteEntry',
    icon: '▣',
  },
  {
    id: 'file.copy-absolute',
    targetKinds: ['file'],
    group: '40-copy',
    order: 30,
    commandId: 'fileTree.copyAbsolutePath',
    icon: '📋',
  },
  {
    id: 'file.copy-relative',
    targetKinds: ['file'],
    group: '40-copy',
    order: 40,
    commandId: 'fileTree.copyRelativePath',
    icon: '📎',
  },
  {
    id: 'file.reveal',
    targetKinds: ['file'],
    group: '40-copy',
    order: 50,
    commandId: 'fileTree.revealInFileManager',
    icon: '↗',
  },
  {
    id: 'file.extract-zip',
    targetKinds: ['file'],
    group: '50-package',
    order: 10,
    commandId: 'fileTree.extractZip',
    icon: '📦',
  },
  {
    id: 'file.export-md-zip',
    targetKinds: ['file'],
    group: '50-package',
    order: 20,
    commandId: 'fileTree.exportMarkdownZip',
    icon: '📦',
  },
  {
    id: 'file.preview-wechat',
    targetKinds: ['file'],
    group: '60-wechat',
    order: 10,
    commandId: 'fileTree.previewWechat',
    icon: '👁️',
  },
  {
    id: 'file.export-wechat',
    targetKinds: ['file'],
    group: '60-wechat',
    order: 20,
    commandId: 'fileTree.exportWechat',
    icon: '📋',
  },
  {
    id: 'file.wechat-unsupported',
    targetKinds: ['file'],
    group: '60-wechat',
    order: 30,
    commandId: 'fileTree.wechatUnsupported',
    icon: 'ⓘ',
  },
  {
    id: 'file.trash',
    targetKinds: ['file'],
    group: '90-danger',
    order: 10,
    commandId: 'fileTree.trash',
    icon: '⌫',
  },
]
