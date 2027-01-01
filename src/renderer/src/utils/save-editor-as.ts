import { workspaceRefKey } from '@shared/workspace-ref'
import { refreshLocalHtmlPreview } from '../features/local-browse/open-local-path'
import { activateOrFocusTab } from './activate-or-focus-tab'
import type { FsTextDocumentSnapshot } from '@shared/ipc/fs'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { useToastStore } from '../components/common/Toast'
import { hasPendingEditorChanges, runEditorSaveGuard } from '../features/editor-save-guard'
import {
  useEditorStore,
  beginEditorFileRelocation,
  endEditorFileRelocation,
  editorKeyForPath,
} from '../stores/editor-store'
import { findLocalTab, localFileDraft } from '../features/local-browse/local-file-draft'
import { localFileOwnership } from '@shared/local-open'
import { captureActiveWorkspaceTarget, isWorkspaceTargetCurrent } from '../stores/workspace-store'
import { useTabStore } from '../stores/tab-store'
import { resolveDraftSavePath } from './draft-save-location'

interface SaveEditorAsInput {
  tabId: string
  /** 未命名草稿没有路径 */
  filePath?: string
  closingDraft?: { current: () => boolean; name: string }
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

function dialogFilters(filePath?: string): Array<{ name: string; extensions: string[] }> {
  if (!filePath || isMarkdownDocumentPath(filePath))
    return [{ name: 'Markdown', extensions: ['md', 'markdown'] }]
  const extension = /[^.]\.([^.]+)$/.exec(baseName(filePath))?.[1]
  return extension ? [{ name: `${extension.toUpperCase()} 文件`, extensions: [extension] }] : []
}

async function writeCopy(
  filePath: string | undefined,
  targetPath: string,
  content: string,
  externalSource: boolean,
  expectedHash?: string | null,
  saveAsId?: string,
): Promise<{ snapshot: FsTextDocumentSnapshot; copiedAssets: number; assetsSkipped?: boolean }> {
  const fs = window.cclinkStudio.fs
  if (!filePath || isMarkdownDocumentPath(filePath)) {
    if (!filePath) return fs.saveMarkdownDocumentAs({ targetPath, content, expectedHash, saveAsId })
    try {
      return await fs.saveMarkdownDocumentAs({
        saveAsId,
        sourcePath: filePath,
        targetPath,
        content,
        expectedHash,
      })
    } catch (error) {
      // 项目外原文件的授权已过期：正文还在编辑器里，仍然让用户存下来，只是读不到它旁边的图片
      if (!externalSource || !String(error).includes('OUTSIDE_WORKSPACE')) throw error
      const saved = await fs.saveMarkdownDocumentAs({ targetPath, content, expectedHash, saveAsId })
      return { ...saved, assetsSkipped: /\.assets\//.test(content) }
    }
  }
  // 写盘前仍需核对用户在选择器中看到的版本。
  const result = await fs.saveTextDocument({
    filePath: targetPath,
    content,
    expectedHash,
    saveAsId,
  })
  if (result.status !== 'saved') throw new Error('另存为时发生文件冲突')
  return { snapshot: result.snapshot, copiedAssets: 0 }
}

/** 把编辑状态接到刚写好的新文件上；写入期间又输入的内容保留为未保存修改。 */
function continueEditing(
  fileKey: string,
  targetPath: string,
  written: string,
  snapshot: FsTextDocumentSnapshot,
): void {
  useEditorStore.setState((state) => {
    const file = state.files[fileKey]
    if (!file) return state
    const dirty = file.currentContent !== written
    return {
      files: {
        ...state.files,
        [fileKey]: {
          ...file,
          savedContent: written,
          dirty,
          externalContent: undefined,
          externalHash: undefined,
        },
      },
    }
  })
  useEditorStore.getState().relocateMarkdownFile(fileKey, targetPath, snapshot)
}

/**
 * 另存为：把当前内容写到用户选的位置，标签页随后编辑新文件，原文件留在磁盘上不再改动。
 * 两种情况只写出副本、不切换：嵌在页面里的编辑器（今天、计划等）固定对应自己的文件；
 * 从项目内存到项目外时，保留原项目的编辑现场。
 * 返回是否已保存；取消和失败都返回 false，失败会提示。
 */
export async function saveEditorAs({
  tabId,
  filePath,
  closingDraft,
}: SaveEditorAsInput): Promise<boolean> {
  const toast = useToastStore.getState().show
  const workspace = captureActiveWorkspaceTarget()
  let targetLock: number | undefined
  const fileKey = filePath ?? `virtual:${tabId}`
  try {
    // 重启后还没点开过的标签页没有载入内容
    if (filePath && !useEditorStore.getState().files[fileKey])
      await useEditorStore.getState().openFile(filePath)
    await runEditorSaveGuard(fileKey)
    const opened = useEditorStore.getState().files[fileKey]
    if (filePath && (!opened || opened.loading)) throw new Error('文件还没有载入完成，请稍后再试')
    if (opened?.error && !opened.savedContent && !opened.currentContent)
      throw new Error('文件没有成功载入，无法另存为')

    if (closingDraft && (!opened || !closingDraft.current())) return false
    const result = await window.cclinkStudio.dialog.showSaveDialog({
      title: closingDraft ? '保存草稿' : '另存为',
      editorSaveAs: true,
      defaultPath: filePath ?? resolveDraftSavePath(closingDraft?.name ?? '未命名.md'),
      filters: dialogFilters(filePath),
    })
    if (result.canceled || !result.filePath || (closingDraft && !closingDraft.current()))
      return false
    if (closingDraft) await runEditorSaveGuard(fileKey)
    // The native picker returns the canonical target (also for a missing leaf).
    // Keep the exact disk spelling for the IPC and the existing editor spelling for the lock.
    const targetPath = result.filePath
    const targetKey = editorKeyForPath(targetPath)
    // A slow asset copy must not overwrite a later autosave of the destination. Reuse the
    // editor's path lock so new saves wait and check the committed version before writing.
    if (targetKey !== filePath) {
      if (useEditorStore.getState().files[targetKey]?.dirty)
        throw new Error(
          '“' + baseName(targetPath) + '”正打开着且有未保存的修改，请先保存它或换个文件名',
        )
      targetLock = await beginEditorFileRelocation(targetKey)
    }
    const source = useEditorStore.getState().files[fileKey]
    if (
      !isWorkspaceTargetCurrent(workspace) ||
      (closingDraft && !closingDraft.current()) ||
      source?.sessionId !== opened?.sessionId ||
      (opened && !source)
    )
      throw new Error('原文档已切换，请重新另存为')

    if (filePath && targetKey === filePath) {
      const status = await useEditorStore.getState().saveFile(filePath, {
        force: false,
        confirmedHash: result.markdownTargetHash,
      })
      if (status === 'conflict') throw new Error('磁盘文件已变化，请重新确认')
      if (status !== 'saved') throw new Error('文件在保存期间已移动，请在新位置重新保存')
      if (isWorkspaceTargetCurrent(workspace)) await refreshLocalHtmlPreview(targetPath)
      toast('已保存', 'success')
      return true
    }
    const findTask = (path: string) =>
      findLocalTab(useTabStore.getState().tabs, workspaceRefKey(workspace.ref), path, undefined, {
        requiredType: 'project-document',
      })
    const destination = useEditorStore.getState().files[targetKey]
    if (
      findTask(targetPath)?.dirty ||
      destination?.dirty ||
      destination?.saving ||
      destination?.externalContent !== undefined ||
      hasPendingEditorChanges(targetKey)
    )
      throw new Error(`“${baseName(targetPath)}”正打开着且有未保存的修改，请先保存它或换个文件名`)

    const content = source?.currentContent ?? ''
    const externalSource =
      useTabStore.getState().tabs.find((tab) => tab.id === tabId)?.localExternal === true
    const saved = await writeCopy(
      filePath,
      targetPath,
      content,
      externalSource,
      result.markdownTargetHash,
      result.saveAsId,
    )
    const name = baseName(targetPath)
    const assets = saved.copiedAssets > 0 ? `，并复制了 ${saved.copiedAssets} 个资源` : ''

    if (!isWorkspaceTargetCurrent(workspace)) return !closingDraft
    if (closingDraft) {
      const latest = useEditorStore.getState().files[fileKey]
      if (
        !closingDraft.current() ||
        !latest ||
        latest.sessionId !== source?.sessionId ||
        !useTabStore.getState().tabs.some((tab) => tab.id === tabId && !tab.filePath)
      )
        return false
      if (latest.currentContent !== content || hasPendingEditorChanges(fileKey)) {
        toast('已保存较早版本，草稿仍有新修改，请再次保存', 'info')
        return false
      }
      useEditorStore.getState().closeFile(fileKey)
      return true
    }
    await refreshLocalHtmlPreview(targetPath)
    // Recheck ownership after creation. A newly registered child can own a path below the current root.
    const info = await window.cclinkStudio.fs
      .resolveLocalFile(targetPath, 'identity')
      .catch(() => null)
    if (!isWorkspaceTargetCurrent(workspace)) return true
    if (!info) {
      toast(`已写入副本“${name}”，文件路径无法复核，已保留原标签`, 'info')
      return true
    }
    const ownership = localFileOwnership(
      info,
      workspace.ref.kind === 'local' ? workspace.ref.path : null,
    )
    const tabs = useTabStore.getState().tabs
    const current = useEditorStore.getState().files[fileKey]
    const sourceTab = tabs.find(
      (tab) => tab.id === tabId && tab.type === 'editor' && tab.filePath === filePath,
    )
    const ownsTab = current?.sessionId === source?.sessionId && !!sourceTab
    const external = ownership.localExternal
    if (!ownsTab || (external && filePath && !externalSource)) {
      toast(
        `已另存副本“${name}”${assets}${ownsTab ? '。它在当前项目外，这里继续编辑原文件' : ''}`,
        'success',
      )
      return true
    }
    // The target can become editable while the main process is copying assets. Never close
    // that editor or move the source over it after a new edit, save, or paste.
    const latestKey = editorKeyForPath(info.path)
    const task = findTask(info.path)
    const latest = useEditorStore.getState().files[latestKey]
    if (
      task?.dirty ||
      latest?.dirty ||
      latest?.saving ||
      latest?.externalContent !== undefined ||
      hasPendingEditorChanges(latestKey) ||
      (latest && latest.sessionId !== destination?.sessionId)
    ) {
      if (latest?.dirty && latest.versionHash) {
        await useEditorStore
          .getState()
          .checkExternalChange(latestKey)
          .catch((error: unknown) => console.warn('[SaveAs] 目标版本复查失败，已保留草稿', error))
      }
      toast(
        '已写入副本“' + name + '”，目标标签在保存期间有变化，已保留两个标签，请核对修改',
        'info',
      )
      return true
    }
    const draft =
      !external && workspace.ref.kind === 'local' ? localFileDraft(info, workspace.ref.path) : null
    if (task && draft?.type === 'project-document') {
      // Reuse the task in its existing window. A later source edit still belongs to the original.
      if (
        sourceTab.editorPresentation === 'source' ||
        current?.currentContent !== content ||
        hasPendingEditorChanges(fileKey)
      ) {
        toast('已写入任务副本，保留原文件的编辑现场', 'info')
        return true
      }
      useTabStore.getState().closeTab(tabId)
      useEditorStore.getState().closeFile(fileKey)
      await activateOrFocusTab(task.id)
      toast('已另存为“' + name + '”' + assets, 'success')
      return true
    }
    // 目标文件原来的标签页显示的是被替换前的内容
    for (const tab of tabs)
      if (
        tab.id !== tabId &&
        tab.type === 'editor' &&
        tab.filePath?.normalize('NFC') === info.path.normalize('NFC')
      )
        useTabStore.getState().closeTab(tab.id)
    useEditorStore.getState().closeFile(latestKey)
    continueEditing(fileKey, info.path, content, { ...saved.snapshot, path: info.path })
    const promote =
      draft?.type === 'project-document' &&
      sourceTab.editorPresentation !== 'source' &&
      !useEditorStore.getState().files[info.path]?.dirty &&
      !hasPendingEditorChanges(fileKey) &&
      !hasPendingEditorChanges(info.path)
    useTabStore
      .getState()
      .updateTabFilePath(
        tabId,
        info.path,
        ownership,
        promote
          ? { type: draft.type, title: draft.title, icon: draft.icon, dirty: false }
          : { type: sourceTab.type, title: baseName(info.path), icon: sourceTab.icon },
      )
    if (promote) useEditorStore.getState().closeFile(info.path)
    if (external) toast(`已保存到“${name}”。项目外首次保存需确认`, 'info')
    else if (saved.assetsSkipped)
      toast(`已另存为“${name}”，但原文件旁的图片没有一起复制，请手动移动`, 'info')
    else
      toast(
        filePath ? `已另存为“${name}”${assets}，原文件保留` : `Markdown 已保存${assets}`,
        'success',
      )
    return true
  } catch (error) {
    toast(error instanceof Error ? error.message : '另存为失败', 'error')
    return false
  } finally {
    if (targetLock !== undefined) endEditorFileRelocation(targetLock)
  }
}
