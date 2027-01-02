import type { ProductRuns } from './product-runs'
import { executeProductTreeAction } from './product-tree-service'
import { runPromotionWriting } from './promotion-writing'
import { writingResultSchema } from '../../shared/promotion-writing'
import { runPromotionAssets } from './promotion-assets'
import { promotionAssetsResultSchema } from '../../shared/promotion-assets'
import type { ProductDetails } from './product-scan'
import { readProductProject } from './product-source'
import { ProjectFiles } from './project-files'
import type { ProjectFileSource } from './project-file-source'
import { sameWorkspaceIdentity, type ProjectRef } from '../../shared/workspace-ref'
import type { ProductCasesReadInput } from '../../shared/app-development'
import { executeProductDefineAction } from './product-define-service'
import { executeProductDevelopAction } from './product-develop-service'
import { executeProductCasesAction } from './product-cases-service'
import { executeProductIterateAction, previewProductRound } from './product-iterate-service'
import { productMockupProtocol } from './product-mockup-protocol'
import {
  productCasesResultSchema,
  productCasesSnapshotSchema,
  productTreeResultSchema,
  productDefineResultSchema,
  productDevelopResultSchema,
  productRoundPreviewSchema,
  productIterateResultSchema,
  productIterateSnapshotSchema,
  productScanSchema,
} from '../../shared/app-development'
import { externalOpenQueue } from './external-open-queue'
import {
  BrowserWindow,
  clipboard,
  dialog,
  shell,
  type IpcMainInvokeEvent,
  type WebContents,
} from 'electron'
import { readFileClipboard, writeFileClipboard } from './file-clipboard'
import { FileService } from './file-service'
import { SettingsService } from '../settings/settings-service'
import { randomUUID } from 'crypto'
import type { TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import { registerTrustedIpcContract } from '../ipc/trusted-renderer-guard'
import type { IpcInvokeContract } from '../../shared/ipc/contract'
import { fsIpcContracts as fsIpc } from '../../shared/ipc/fs-contract'
import { fsIpcEvents, type FsWatchDirEvent } from '../../shared/ipc/fs'
import type { LocalFileCheckMode } from '../../shared/local-open'
import type { FsRenderOptions } from '../../shared/ipc/fs'

const FILE_PRIVACY_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'

/**
 * Studio's own session files. Each save touches several of them and every page watching
 * the project would be woken. Pages read this state from its owner, never from disk.
 * A directory watched inside state still reports its own files.
 */
export function isStudioStatePath(relativePath: string): boolean {
  const parts = relativePath.split(/[\\/]/)
  return parts.some((part, i) => part === '.cclink-studio' && parts[i + 1] === 'state')
}

/**
 * 注册文件系统相关的 IPC 处理器
 */
export function registerFsIpc(
  fs: FileService,
  settingsService: SettingsService,
  trustedRendererGuard: TrustedRendererGuard,
  runs?: ProductRuns,
  projects = new ProjectFiles(fs),
): void {
  const handle = <Args extends unknown[], Result>(
    contract: IpcInvokeContract<Args, Result>,
    handler: (event: IpcMainInvokeEvent, ...args: Args) => Result | Promise<Result>,
    externalTab?: (...args: Args) => string | undefined,
  ): void =>
    registerTrustedIpcContract(contract, trustedRendererGuard, (event, ...args) => {
      const generation = trustedRendererGuard.workspaceActivation?.().generation
      const assertCurrent = () => {
        if (generation !== trustedRendererGuard.workspaceActivation?.().generation)
          throw Error('工作空间已变化，请重新确认文件操作')
      }
      const tabId = externalTab?.(...args)
      const externalSave =
        tabId && generation !== undefined ? JSON.stringify([generation, tabId]) : undefined
      return fs.withAccess({ rendererId: event.sender.id, assertCurrent, externalSave }, () =>
        handler(event, ...args),
      )
    })
  interface Projection {
    sequence: number
    details: ProductDetails
    origin: string
    binary: boolean
  }
  interface ProductView {
    source: ProjectFileSource
    published?: Projection
    candidate?: Projection
    dispose(): void
  }
  interface WatchGroup {
    product?: ProductView
    watchIds: Set<string>
    pendingCount: number
    navGeneration: number
    detach: (errors: unknown[]) => void
  }
  let ipcDisposed = false
  const senderWatchGroups = new Map<WebContents, WatchGroup>()
  const watchers = new Map<string, { stop: () => void; sender: WebContents; group: WatchGroup }>()

  function attemptCleanup(errors: unknown[], release: () => void) {
    try {
      release()
    } catch (error) {
      errors.push(error)
    }
  }
  function reportFailures(errors: unknown[]) {
    if (errors.length) console.warn('Directory watcher cleanup failed', new AggregateError(errors))
  }
  function releaseIfIdle(sender: WebContents, group: WatchGroup, errors: unknown[]) {
    if (
      !group.product &&
      group.pendingCount === 0 &&
      group.watchIds.size === 0 &&
      senderWatchGroups.get(sender) === group
    ) {
      senderWatchGroups.delete(sender)
      group.detach(errors)
    }
  }
  function stopWatcher(watchId: string, errors?: unknown[]): boolean {
    const watcher = watchers.get(watchId)
    if (!watcher) return false
    watchers.delete(watchId)
    watcher.group.watchIds.delete(watchId)
    const failures = errors ?? []
    releaseIfIdle(watcher.sender, watcher.group, failures)
    attemptCleanup(failures, watcher.stop)
    if (!errors && failures.length)
      throw new AggregateError(failures, 'Directory watcher cleanup failed')
    return true
  }
  function invalidate(group: WatchGroup, errors: unknown[]) {
    group.navGeneration++
    group.product?.dispose()
    for (const id of group.watchIds) stopWatcher(id, errors)
  }
  function watchGroup(sender: WebContents): WatchGroup {
    const current = senderWatchGroups.get(sender)
    if (current) return current
    const onReset = () => {
      const errors: unknown[] = []
      invalidate(group, errors)
      reportFailures(errors)
    }
    const group: WatchGroup = {
      watchIds: new Set(),
      pendingCount: 0,
      navGeneration: 0,
      detach: (errors) => {
        attemptCleanup(errors, () => sender.removeListener('destroyed', onReset))
        attemptCleanup(errors, () => sender.removeListener('render-process-gone', onReset))
        attemptCleanup(errors, () => sender.removeListener('did-navigate', onReset))
      },
    }
    senderWatchGroups.set(sender, group)
    sender.on('destroyed', onReset)
    sender.on('render-process-gone', onReset)
    sender.on('did-navigate', onReset)
    return group
  }

  const promotionGuard = (sender: WebContents, workspacePath: string, operation: string) => {
    const activation = trustedRendererGuard.workspaceActivation?.()
    return () => {
      if (
        sender.isDestroyed() ||
        !activation ||
        (activation.ref && activation.ref.kind !== 'local') ||
        activation.workspacePath !== workspacePath ||
        activation.generation !== trustedRendererGuard.workspaceActivation?.().generation
      )
        throw Error('请在当前本地项目中' + operation)
    }
  }

  handle(fsIpc.promotionWriting, async ({ sender }, input) => {
    const current = promotionGuard(sender, input.workspacePath, '写稿')
    return writingResultSchema.parse(await runPromotionWriting(fs, input, current))
  })

  handle(fsIpc.promotionAssets, async ({ sender }, input) => {
    const current = promotionGuard(sender, input.workspacePath, '操作素材库')
    const result = await runPromotionAssets(
      fs,
      input,
      async (relativePath) => {
        current()
        const owner = BrowserWindow.fromWebContents(sender)
        if (!owner || owner.isDestroyed()) return false
        const answer = await dialog.showMessageBox(owner, {
          type: 'warning',
          title: '删除素材',
          message: '将此素材移到系统回收站？',
          detail: relativePath,
          buttons: ['取消', '移到回收站'],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
        })
        return answer.response === 1
      },
      current,
    )
    return promotionAssetsResultSchema.parse(result)
  })

  function productSource(ref: ProjectRef): ProjectFileSource {
    const active = trustedRendererGuard.workspaceActivation?.()
    if (ref.kind === 'local') assertCurrentProductWorkspace(ref.path, '请在当前项目打开 App 开发')
    if (ref.kind === 'remote' && (!active?.ref || !sameWorkspaceIdentity(active.ref, ref)))
      throw Error('操作目标与当前项目不一致')
    return projects.open(ref)
  }
  // Pair grants and details. An unacknowledged scan can displace only another
  // candidate, never the projection the renderer is still displaying.
  function productViewFor(sender: WebContents, source: ProjectFileSource) {
    const previous = senderWatchGroups.get(sender)?.product
    if (previous?.source === source) return previous
    previous?.dispose()
    const group = watchGroup(sender)
    const unsubscribe =
      source.project.ref.kind === 'remote'
        ? source.subscribe('', () => {
            try {
              source.project.assertCurrent()
            } catch {
              view.dispose()
            }
          })
        : undefined
    const view: ProductView = {
      source,
      dispose() {
        if (group.product !== view) return
        group.product = undefined
        unsubscribe?.()
        productMockupProtocol.revoke(sender.id)
        const errors: unknown[] = []
        releaseIfIdle(sender, group, errors)
        reportFailures(errors)
      },
    }
    group.product = view
    return view
  }
  function feature(sender: WebContents, input: ProductCasesReadInput) {
    const source = productSource(input.workspaceRef)
    const view = senderWatchGroups.get(sender)?.product
    const projection =
      view?.published?.sequence === input.scanSequence ? view.published : view?.candidate
    const detail = projection?.details.get(input.featurePath)
    if (!view || view.source !== source || projection?.sequence !== input.scanSequence || !detail)
      throw Error('资料已变化或当前功能无法核验，请刷新')
    source.project.assertCurrent()
    return detail
  }
  function acceptProductScan(sender: WebContents, sequence: number) {
    const view = senderWatchGroups.get(sender)?.product
    if (!view || (view.published?.sequence !== sequence && view.candidate?.sequence !== sequence))
      return false
    try {
      view.source.project.assertCurrent()
    } catch {
      view.dispose()
      return false
    }
    if (view.published?.sequence === sequence) return true
    if (!view.candidate) return false
    view.published = view.candidate
    view.candidate = undefined
    productMockupProtocol.revoke(sender.id, view.published.origin)
    return true
  }
  handle(fsIpc.acceptProductScan, ({ sender }, sequence) => acceptProductScan(sender, sequence))
  let scanSequence = 0
  const scans = new Map<
    WebContents,
    { controller: AbortController; scanId: string; source: ProjectFileSource }
  >()
  const offWorkspaceChanged = trustedRendererGuard.onWorkspaceChanged?.(() => {
    for (const group of senderWatchGroups.values()) group.product?.dispose()
    productMockupProtocol.reset()
  })
  trustedRendererGuard.ipcRegistrations?.onDispose(() => {
    if (ipcDisposed) return
    ipcDisposed = true
    for (const scan of scans.values()) scan.controller.abort()
    productMockupProtocol.reset()
    const errors: unknown[] = []
    if (offWorkspaceChanged) attemptCleanup(errors, offWorkspaceChanged)
    for (const group of senderWatchGroups.values()) invalidate(group, errors)
    if (errors.length) throw new AggregateError(errors, 'Filesystem IPC cleanup failed')
  })
  handle(fsIpc.cancelProductScan, ({ sender }, scanId) => {
    const active = scans.get(sender)
    if (!active || active.scanId !== scanId) return false
    active.controller.abort()
    return true
  })
  handle(fsIpc.scanProduct, async ({ sender }, ref, scanId, displayedSequence?: number) => {
    const activation = trustedRendererGuard.workspaceActivation?.()
    const source = productSource(ref)
    // The previous acknowledgement may have been lost. Only pin an existing
    // projection of this renderer, source and activation, before starting I/O.
    if (
      displayedSequence !== undefined &&
      senderWatchGroups.get(sender)?.product?.source === source
    )
      acceptProductScan(sender, displayedSequence)
    const current = () =>
      !sender.isDestroyed() &&
      activation?.generation === trustedRendererGuard.workspaceActivation?.().generation &&
      (ref.kind !== 'local' || fs.getCurrentAccessRoot() === ref.path)
    scans.get(sender)?.controller.abort()
    const controller = new AbortController()
    scans.set(sender, { controller, scanId, source })
    const sequence = ++scanSequence
    const stop = () => controller.abort()
    const off = trustedRendererGuard.onWorkspaceChanged?.(stop)
    sender.once('destroyed', stop)
    try {
      const { snapshot, details, documents, canReadBinary, html } = await readProductProject(
        source,
        controller.signal,
        runs,
        (access) => {
          // Loss of authorization must invalidate cached bytes even when the
          // scan cannot complete. A transient offline notification is distinct.
          if (access?.online === false) return
          const denied = !access || !access.canList || !access.canReadText
          if (!denied && access.canReadBinary) return
          let revoked = denied
          for (const { product } of senderWatchGroups.values()) {
            if (product?.source !== source) continue
            if (denied || product.published?.binary || product.candidate?.binary) {
              product.dispose()
              revoked = true
            }
          }
          // Another window may have passed its access check before this denial.
          if (revoked)
            for (const scan of scans.values()) {
              if (scan.source === source && scan.controller !== controller) scan.controller.abort()
            }
        },
      )
      controller.signal.throwIfAborted()
      source.project.assertCurrent()
      if (!current()) throw Error('工作空间已切换')
      const result = productScanSchema.parse({
        ...snapshot,
        workspaceRef: ref,
        workspacePath: ref.path,
        documents,
        canReadBinary,
        activationGeneration: activation?.generation ?? 0,
        productRoot: 'product',
        scanSequence: sequence,
      })
      if (result.status !== 'error') {
        const view = productViewFor(sender, source)
        const published = view.published
        const reuse =
          published &&
          (await productMockupProtocol.unchanged(
            sender.id,
            published.origin,
            source,
            canReadBinary,
            html,
            controller.signal,
          ))
        controller.signal.throwIfAborted()
        source.project.assertCurrent()
        if (
          !current() ||
          view !== senderWatchGroups.get(sender)?.product ||
          published !== view.published
        )
          throw Error('原型授权已变化，请刷新')
        if (reuse) {
          result.mockupOrigin = published.origin
          productMockupProtocol.revoke(sender.id, published.origin)
        } else {
          result.mockupOrigin = productMockupProtocol.grant(
            sender.id,
            source,
            current,
            canReadBinary,
            html,
            published?.origin,
          )
        }
        view.candidate = { sequence, details, origin: result.mockupOrigin, binary: canReadBinary }
      }
      return result
    } finally {
      if (scans.get(sender)?.controller === controller) {
        scans.delete(sender)
        const view = senderWatchGroups.get(sender)?.product
        if (view?.source === source && !current()) view.dispose()
      }
      sender.removeListener('destroyed', stop)
      off?.()
    }
  })

  function assertCurrentProductWorkspace(workspacePath: string, errorMessage: string) {
    const activation = trustedRendererGuard.workspaceActivation?.()
    if (activation?.ref?.kind === 'remote') throw Error('远程项目目前仅支持查看')
    const assertCurrent = () => {
      const ok =
        workspacePath === fs.getCurrentAccessRoot() &&
        (!activation ||
          (activation.workspacePath === workspacePath &&
            (!activation.ref || activation.ref.kind === 'local') &&
            activation.generation === trustedRendererGuard.workspaceActivation?.().generation))
      if (!ok) throw Error(errorMessage)
    }
    assertCurrent()
    return assertCurrent
  }
  handle(fsIpc.productTreeAction, async (_event, input) => {
    const assertCurrent = assertCurrentProductWorkspace(
      input.workspacePath,
      '请在当前本地工作空间执行 App 开发操作',
    )
    const result = await executeProductTreeAction(input, { assertCurrent, fs, runs })
    assertCurrent()
    return productTreeResultSchema.parse(result)
  })

  handle(fsIpc.productDefineAction, async (_event, input) => {
    const assertCurrent = assertCurrentProductWorkspace(
      input.workspacePath,
      '请在当前本地工作空间执行 App 开发操作',
    )
    if (!runs && (input.action === 'redraw' || input.action === 'cancelRedraw'))
      throw Error('后台派发服务未就绪')
    const result = await executeProductDefineAction(input, { assertCurrent, runs })
    assertCurrent()
    return productDefineResultSchema.parse(result)
  })

  handle(fsIpc.productDevelopAction, async (_event, input) => {
    const assertCurrent = assertCurrentProductWorkspace(
      input.workspacePath,
      '请在当前本地工作空间执行 App 开发操作',
    )
    if (!runs && ['enqueue', 'retry', 'cancel'].includes(input.action))
      throw Error('后台派发服务未就绪')
    const result = await executeProductDevelopAction(input, { assertCurrent, runs })
    assertCurrent()
    return productDevelopResultSchema.parse(result)
  })

  handle(fsIpc.readProductCases, ({ sender }, input) =>
    productCasesSnapshotSchema.parse(feature(sender, input).cases),
  )

  handle(fsIpc.productCasesAction, async (_event, input) => {
    const assertCurrent = assertCurrentProductWorkspace(
      input.workspacePath,
      '请在当前本地工作空间执行 App 开发操作',
    )
    const result = await executeProductCasesAction(input, { assertCurrent, runs })
    assertCurrent()
    return productCasesResultSchema.parse(result)
  })

  handle(fsIpc.previewProductRound, async (_event, input) => {
    const assertCurrent = assertCurrentProductWorkspace(
      input.workspacePath,
      '请在当前本地工作空间预览下一轮迭代',
    )
    const result = await previewProductRound(input, { assertCurrent, runs })
    assertCurrent()
    return productRoundPreviewSchema.parse(result)
  })

  handle(fsIpc.readProductIterate, ({ sender }, input) =>
    productIterateSnapshotSchema.parse(feature(sender, input).iteration),
  )

  handle(fsIpc.productIterateAction, async (_event, input) => {
    const assertCurrent = assertCurrentProductWorkspace(
      input.workspacePath,
      '请在当前本地工作空间执行 App 开发操作',
    )
    if (!runs && ['dispatch', 'cancelJob'].includes(input.action)) throw Error('后台会话尚未就绪')
    const result = await executeProductIterateAction(input, { assertCurrent, runs })
    assertCurrent()
    return productIterateResultSchema.parse(result)
  })

  // 获取用户 Home 目录路径
  handle(fsIpc.getHomePath, () => {
    return fs.getCurrentAccessRoot() ?? ''
  })

  // 读取目录内容（根据设置决定是否显示隐藏文件）
  handle(fsIpc.readDir, async (_event, dirPath, namesOnly?: boolean) => {
    return fs.readDir(dirPath, {
      namesOnly,
      showHiddenFiles: settingsService.getAll().showHiddenFiles,
    })
  })

  handle(fsIpc.browseDirectory, async (_event, input) =>
    fs.browseDirectory(input.path, { showHidden: input.showHidden }),
  )
  handle(fsIpc.externalOpenStartup, async () => {
    const batch = await externalOpenQueue.startupBatch()
    let hasFiles = false
    for (const path of batch) {
      // Failures are reported once, during normal dispatch after hydration.
      const info = await fs.inspectLocalFile(path, 'availability').catch(() => null)
      if (!info) continue
      hasFiles = true
      if (info.workspacePath) return { workspacePath: info.workspacePath, hasFiles }
    }
    return { workspacePath: null, hasFiles }
  })
  handle(fsIpc.workbenchReadyForExternalOpen, () => externalOpenQueue.takeReadyBatches())
  handle(fsIpc.resolveLocalFile, (_event, path, mode?: LocalFileCheckMode) =>
    fs.inspectLocalFile(path, mode),
  )
  handle(fsIpc.releaseExternalWrite, (event, path) =>
    fs.releaseExternalWrite(event.sender.id, path),
  )
  handle(fsIpc.revealLocalPath, async (_event, path) => fs.revealLocalPath(path))
  handle(fsIpc.openFilePrivacySettings, async () => {
    if (process.platform === 'darwin') await shell.openExternal(FILE_PRIVACY_SETTINGS_URL)
  })

  handle(fsIpc.authorizeLinkedDirectory, async (event, dirPath) =>
    fs.authorizeLinkedDirectory(dirPath, async (target) => {
      const owner = BrowserWindow.fromWebContents(event.sender)
      if (!owner || owner.isDestroyed()) return false
      const result = await dialog.showMessageBox(owner, {
        type: 'question',
        title: '允许访问链接目录',
        message: '允许在此项目中访问外部目录？',
        detail: `${dirPath}\n→ ${target}\n\n允许后可浏览和编辑其中的文件，修改会作用于原目录。此授权仅用于 Studio 文件操作，不自动授予 Agent。删除链接本身不会删除原目录。`,
        buttons: ['取消', '允许访问'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      return !event.sender.isDestroyed() && result.response === 1
    }),
  )

  handle(fsIpc.searchWorkspace, async (_event, input) => fs.searchWorkspace(input))
  handle(fsIpc.beginFileRelocation, async (_event, input) => fs.beginFileRelocation(input))
  handle(fsIpc.markFileRelocationCommitted, async (_event, input) =>
    fs.markFileRelocationCommitted(input),
  )
  handle(fsIpc.completeFileRelocation, async (_event, operationId) =>
    fs.removeFileRelocation(operationId),
  )
  handle(fsIpc.listPendingFileRelocations, async (_event, workspacePath) =>
    fs.listPendingFileRelocations(workspacePath),
  )

  // 读取文件内容
  handle(fsIpc.readFile, async (_event, filePath) => {
    return fs.readFile(filePath)
  })

  handle(fsIpc.readTextDocument, async (_event, filePath, maxBytes?: number) => {
    return fs.readTextDocument(filePath, maxBytes)
  })

  // 渲染只读文件预览
  handle(fsIpc.renderFile, async (_event, filePath, options?: FsRenderOptions) => {
    return fs.renderFile(filePath, options)
  })

  handle(fsIpc.inspectKicadAssembly, (_event, path) => fs.inspectKicadAssembly(path))
  handle(fsIpc.exportKicadManufacturing, async (_event, pcbPath, version?: string) => {
    return fs.exportKicadManufacturing(pcbPath, version)
  })

  // 写入文件
  // A stale project write must never turn into a prompt to edit an external file.
  handle(fsIpc.writeFile, async (_event, filePath, content) => {
    await fs.writeFile(filePath, content)
  })

  handle(fsIpc.createFile, async (_event, filePath) => {
    await fs.createFile(filePath)
  })

  handle(
    fsIpc.saveTextDocument,
    async (_event, input) => fs.saveTextDocument(input),
    (input) => input.externalTabId,
  )

  handle(fsIpc.importDocumentAsset, async (_event, documentPath, sourcePath) => {
    return fs.importDocumentAsset(documentPath, sourcePath)
  })

  handle(fsIpc.saveDocumentAsset, async (_event, input) => fs.saveDocumentAsset(input))

  handle(fsIpc.inspectMarkdownDocument, async (_event, documentPath) => {
    return fs.inspectMarkdownDocument(documentPath)
  })

  handle(fsIpc.saveMarkdownDocumentAs, async (_event, input) => fs.saveMarkdownDocumentAs(input))

  handle(fsIpc.relocateMarkdownDocument, async (_event, input) =>
    fs.relocateMarkdownDocument(input),
  )

  handle(fsIpc.exportMarkdownDocumentZip, async (_event, input) => {
    return fs.exportMarkdownDocumentZip(input)
  })

  handle(fsIpc.trashMarkdownDocument, async (_event, input) => fs.trashMarkdownDocument(input))

  handle(fsIpc.trashPath, async (_event, input) => fs.trashPath(input))

  handle(fsIpc.revealPath, (_event, input) => fs.revealPath(input))

  // 获取文件/目录元数据
  handle(fsIpc.stat, async (_event, filePath) => {
    return fs.stat(filePath)
  })

  handle(fsIpc.isDirectory, async (_event, filePath) => {
    return fs.isDirectory(filePath)
  })

  // 创建目录
  handle(fsIpc.mkdir, async (_event, dirPath) => {
    await fs.mkdir(dirPath)
  })

  // 重命名
  handle(fsIpc.rename, async (_event, oldPath, newPath) => {
    await fs.rename(oldPath, newPath)
  })

  // 移动文件/目录（不覆盖目标中的同名项）
  handle(fsIpc.move, async (_event, oldPath, newPath) => {
    await fs.move(oldPath, newPath)
  })

  handle(fsIpc.copyFileToClipboard, async (_event, workspacePath, path) =>
    writeFileClipboard(await fs.resolveClipboardEntry(workspacePath, path)),
  )
  handle(fsIpc.writeClipboardText, (_event, text) => clipboard.writeText(text))
  handle(fsIpc.pasteFiles, async (_event, input) => {
    const source = await readFileClipboard(input.internalRevision)
    return source && fs.pasteFiles(input, source)
  })
  handle(fsIpc.copyEntry, async (_event, input) => {
    return fs.copyEntry(input)
  })

  // 删除文件
  handle(fsIpc.delete, async (_event, filePath) => {
    await fs.delete(filePath)
  })

  // 解压 zip 到同级同名目录
  handle(fsIpc.extractZip, async (_event, filePath) => {
    return fs.extractZip(filePath)
  })

  // 用系统文件管理器打开路径
  handle(fsIpc.openPath, async (_event, path) => {
    await fs.openPath(path)
  })

  handle(fsIpc.watchDirStart, async (event, dirPath) => {
    const watchId = randomUUID()
    const sender = event.sender
    if (ipcDisposed || sender.isDestroyed()) return watchId
    const group = watchGroup(sender)
    const startNavGen = group.navGeneration
    const current = () =>
      !ipcDisposed &&
      !sender.isDestroyed() &&
      senderWatchGroups.get(sender) === group &&
      group.navGeneration === startNavGen
    // Keep the group alive across navigation until all pending starts have settled.
    group.pendingCount++
    try {
      if (typeof dirPath !== 'string') {
        const source = productSource(dirPath)
        const stop = source.subscribe('', (offline, relative, invalidated) => {
          if (!current()) return
          try {
            source.project.assertCurrent()
          } catch {
            stopWatcher(watchId)
            return
          }
          if (relative && isStudioStatePath(relative)) return
          const payload: FsWatchDirEvent = {
            watchId,
            event: 'change',
            filePath: relative ? dirPath.path.replace(/\/$/, '') + '/' + relative : dirPath.path,
            ...(offline && { offline: true }),
            ...(invalidated && { invalidated: true }),
          }
          sender.send(fsIpcEvents.watchDirChanged, payload)
        })
        group.watchIds.add(watchId)
        watchers.set(watchId, { stop, sender, group })
        return watchId
      }
      const watcher = await fs.watchDir(
        dirPath,
        (changeEvent, filePath) => {
          if (!current()) {
            stopWatcher(watchId)
            return
          }
          if (!group.watchIds.has(watchId)) return
          const payload: FsWatchDirEvent = { watchId, event: changeEvent, filePath }
          sender.send(fsIpcEvents.watchDirChanged, payload)
        },
        () => {
          if (!current() || !group.watchIds.has(watchId)) return
          const payload: FsWatchDirEvent = {
            watchId,
            event: 'change',
            filePath: dirPath,
            invalidated: true,
          }
          sender.send(fsIpcEvents.watchDirChanged, payload)
        },
        isStudioStatePath,
      )
      if (!current()) watcher.stop()
      else {
        group.watchIds.add(watchId)
        watchers.set(watchId, { stop: () => watcher.stop(), sender, group })
      }
      return watchId
    } finally {
      group.pendingCount--
      const errors: unknown[] = []
      releaseIfIdle(sender, group, errors)
      reportFailures(errors)
    }
  })

  handle(fsIpc.watchDirStop, (_event, watchId) => {
    return stopWatcher(watchId)
  })
}
