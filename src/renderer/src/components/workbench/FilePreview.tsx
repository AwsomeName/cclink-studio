import type { AltiumDrawingPreview, AltiumRenderOptions } from '@shared/altium-preview'
import type { RemoteFilePreview } from '@shared/remote-protocol'
import { GerberGeometryView } from './GerberLayerPreview'
import { ModelViewer } from './ModelViewer'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { FsOfficePreviewBlock, FsRenderResult } from '@shared/ipc/fs'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../common/Toast'
import { IconClipboard, IconFile, IconFolder, IconLink } from '../common/Icons'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { registerImagePreviewContextSurface } from '../../features/context-actions/image-preview-context-surface'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import { copyTextToClipboard } from '../../utils/clipboard'
import { copyBase64ImageToClipboard } from '../../utils/image-clipboard'
import { PptxPreview } from './PptxPreview'
import { FilePreviewBar } from './FilePreviewBar'
import { PdfPreview } from './PdfPreview'
import { AltiumPreview } from './AltiumPreview'
import { KicadPreview } from './KicadPreview'
import { KicadSchematicEditor } from '../../features/eda/KicadSchematicEditor'
import { KicadBoardEditor } from '../../features/eda/KicadBoardEditor'
import { recallAltiumView } from './altium-view-memory'
import { cancelPendingAltiumLocateIntent } from '../../features/altium/altium-part-navigation'
import { SpreadsheetPreview } from './SpreadsheetPreview'

interface FilePreviewProps {
  localPreviewReason?: string
  localExternal?: boolean
  filePath: string
  tabId: string
  workspaceKey: string | null
}

type FilePreviewState =
  | { status: 'loading' }
  | { status: 'ready'; result: FsRenderResult; loadMs?: number }
  | { status: 'error'; message: string }

export function FilePreview(props: FilePreviewProps): React.ReactElement {
  if (props.localPreviewReason) {
    return (
      <FilePreviewSurface
        {...props}
        result={{
          kind: 'unsupported',
          reason: props.localPreviewReason,
          path: props.filePath,
          fileName: props.filePath,
        }}
        openExternal={() => void window.cclinkStudio.fs.openPath(props.filePath)}
      />
    )
  }
  if (props.localExternal) return <FilePreviewContent {...props} />
  // KiCad schematics open in Studio's own editor (ADR 0054); KiCad's picture is the fallback.
  if (props.filePath.toLowerCase().endsWith('.kicad_pcb')) {
    return (
      <KicadBoardEditor
        filePath={props.filePath}
        tabId={props.tabId}
        fallback={(reason) => <FilePreviewContent {...props} notice={reason} />}
      />
    )
  }
  if (props.filePath.toLowerCase().endsWith('.kicad_sch')) {
    return (
      <KicadSchematicEditor
        filePath={props.filePath}
        tabId={props.tabId}
        fallback={(reason) => <FilePreviewContent {...props} notice={reason} />}
      />
    )
  }
  return <FilePreviewContent {...props} />
}

function FilePreviewContent({
  filePath,
  tabId,
  workspaceKey,
  notice,
}: FilePreviewProps & { notice?: string }): React.ReactElement {
  // An Altium drawing coming back into view shows what it showed before, without re-parsing.
  const [state, setState] = useState<FilePreviewState>(() => {
    const remembered = recallAltiumView(tabId, filePath)
    return remembered ? { status: 'ready', result: remembered.drawing } : { status: 'loading' }
  })
  const restoredPath = useRef(state.status === 'ready' ? filePath : null)
  const [reloadGeneration, setReloadGeneration] = useState(0)
  useEffect(() => {
    if (reloadGeneration === 0 && restoredPath.current === filePath) return
    restoredPath.current = null
    let cancelled = false
    setState((previous) =>
      previous.status === 'ready' &&
      previous.result.kind === 'presentation' &&
      previous.result.path === filePath
        ? previous
        : { status: 'loading' },
    )
    const startedAt = performance.now()
    window.cclinkStudio.fs
      .renderFile(filePath)
      .then((result) => {
        if (!cancelled) setState({ status: 'ready', result, loadMs: performance.now() - startedAt })
      })
      .catch((error) => {
        if (!cancelled) {
          cancelPendingAltiumLocateIntent({ filePath })
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : String(error),
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [filePath, reloadGeneration])

  const openExternal = (): void => {
    void window.cclinkStudio.fs.openPath(filePath)
  }

  if (state.status === 'loading') {
    return (
      <div className="file-preview">
        <div className="file-preview-empty">加载预览中...</div>
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="file-preview">
        <div className="file-preview-message">
          <div className="file-preview-message-title">无法预览文件</div>
          <div className="file-preview-message-detail">{state.message}</div>
          <button
            type="button"
            title="重新加载"
            aria-label="重新加载"
            onClick={() => setReloadGeneration((value) => value + 1)}
          >
            重新加载
          </button>
          <button
            type="button"
            title="用系统应用打开"
            aria-label="用系统应用打开"
            onClick={openExternal}
          >
            用系统应用打开
          </button>
        </div>
      </div>
    )
  }

  return (
    <FilePreviewSurface
      {...{ filePath, tabId, workspaceKey, notice, openExternal }}
      result={state.result}
      loadMs={state.loadMs}
    />
  )
}

export type FilePresentation =
  | FsRenderResult
  | { kind: 'model' }
  | Exclude<RemoteFilePreview, { kind: 'text' }>
interface RemotePreviewActions {
  openDocument(path: string): void
  renderDrawing(options: AltiumRenderOptions): Promise<AltiumDrawingPreview>
}

export function FilePreviewSurface({
  filePath,
  tabId,
  workspaceKey,
  notice,
  result,
  loadMs,
  openExternal,
  remote,
}: FilePreviewProps & {
  notice?: string
  result: FilePresentation
  openExternal: () => void
  remote?: RemotePreviewActions
  loadMs?: number
}) {
  const imageResult = result.kind === 'image' ? result : null
  const [zoom, setZoom] = useState(0)
  const [invalid, setInvalid] = useState(false)
  const isRemote = Boolean(remote)
  const executeCommand = useCommandStore((store) => store.executeCommand)
  const showToast = useToastStore((store) => store.show)
  const showContextMenu = useContextMenuStore((store) => store.show)
  useEffect(() => {
    if (!imageResult) return
    return registerImagePreviewContextSurface(tabId, {
      copyPath: async () => {
        const path = isRemote
          ? filePath
          : (await window.cclinkStudio.fs.stat(imageResult.path)).path
        await copyTextToClipboard(path)
      },
      reveal: isRemote
        ? undefined
        : async () => {
            if (!workspaceKey) throw new Error('当前图片没有本地工作空间')
            await window.cclinkStudio.fs.revealPath({
              workspacePath: workspaceKey,
              targetPath: imageResult.path,
            })
          },
      copyImage: () => copyBase64ImageToClipboard(imageResult.content, imageResult.mimeType),
    })
  }, [imageResult, tabId, workspaceKey, isRemote, filePath])

  const imageTarget = useCallback(
    () => ({
      kind: 'image-preview' as const,
      workspaceKey,
      tabId,
      filePath,
    }),
    [filePath, tabId, workspaceKey],
  )

  const imageAction = useCallback(
    async (
      action: 'copyImage' | 'copyPath' | 'reveal',
      source: 'toolbar' | 'shortcut' = 'toolbar',
    ): Promise<void> => {
      const result = await executeCommand('imagePreview.' + action, {
        source,
        target: imageTarget(),
      })
      if (!result.ok) showToast(result.message ?? '图片操作失败', 'error')
    },
    [executeCommand, imageTarget, showToast],
  )

  if (result.kind === 'model') {
    const data = 'content' in result ? result : undefined
    if (!data && remote)
      return (
        <>
          <FilePreviewBar />
          <div role="alert">远程模型缺少数据</div>
        </>
      )
    return (
      <ModelViewer
        filePath={filePath}
        loadContent={data ? async () => data.content : undefined}
        contentExtension={data?.extension}
      />
    )
  }
  if (result.kind === 'gerber')
    return (
      <>
        <FilePreviewBar title={filePath} fileName={result.geometry.entry} />
        <GerberGeometryView geometry={result.geometry} />
      </>
    )

  if (result.kind === 'altium-drawing' || result.kind === 'altium-project') {
    return (
      <AltiumPreview
        key={filePath}
        result={result}
        onOpenExternal={openExternal}
        remoteRender={remote?.renderDrawing}
        openDocument={remote?.openDocument}
        menu={remote ? undefined : { tabId, workspaceKey }}
      />
    )
  }

  if (result.kind === 'kicad-drawing' || result.kind === 'kicad-project') {
    return (
      <>
        {notice && <div className="file-preview-notice">{notice}</div>}
        <KicadPreview key={filePath} result={result} />
      </>
    )
  }

  const openExternalButton = remote ? null : (
    <button
      type="button"
      className="page-bar-button collapsible"
      title="系统打开"
      aria-label="系统打开"
      onClick={openExternal}
    >
      <IconFile size={13} />
      <span className="page-bar-label">系统打开</span>
    </button>
  )

  const fileBar = (
    <FilePreviewBar
      title={filePath}
      fileName={'fileName' in result ? result.fileName : undefined}
      right={openExternalButton}
    />
  )

  if (result.kind === 'spreadsheet-preview') {
    return <SpreadsheetPreview key={filePath} result={result} toolbar={fileBar} />
  }

  if (result.kind === 'image') {
    return (
      <div className="file-preview image">
        <FilePreviewBar
          title={result.path}
          fileName={result.fileName}
          right={
            <>
              <button
                className="page-bar-button"
                title="缩小"
                onClick={() => setZoom(Math.max(25, (zoom || 100) - 25))}
              >
                −
              </button>
              <button className="page-bar-button" title="适应窗口" onClick={() => setZoom(0)}>
                {zoom ? zoom + '%' : '适应窗口'}
              </button>
              <button
                className="page-bar-button"
                title="放大"
                onClick={() => setZoom(Math.min(500, (zoom || 100) + 25))}
              >
                ＋
              </button>
              <button
                type="button"
                className="page-bar-button collapsible"
                title="复制图片"
                aria-label="复制图片"
                onClick={() => void imageAction('copyImage')}
              >
                <IconClipboard size={13} />
                <span className="page-bar-label">复制图片</span>
              </button>
              <button
                type="button"
                className="page-bar-button collapsible collapsible-early"
                title="复制路径"
                aria-label="复制路径"
                onClick={() => void imageAction('copyPath')}
              >
                <IconLink size={13} />
                <span className="page-bar-label">复制路径</span>
              </button>
              {!remote && (
                <button
                  type="button"
                  className="page-bar-button collapsible collapsible-early"
                  title="在 Finder 中显示"
                  aria-label="在 Finder 中显示"
                  onClick={() => void imageAction('reveal')}
                >
                  <IconFolder size={13} />
                  <span className="page-bar-label">在 Finder 中显示</span>
                </button>
              )}
              {openExternalButton}
            </>
          }
        />
        <div
          className="file-preview-image-stage"
          tabIndex={0}
          aria-label={`图片预览：${result.fileName}`}
          onPointerDown={(event) => event.currentTarget.focus({ preventScroll: true })}
          onCopy={(event) => {
            event.preventDefault()
            void imageAction('copyImage', 'shortcut')
          }}
          onContextMenu={(event) => {
            event.preventDefault()
            event.currentTarget.focus({ preventScroll: true })
            showContextMenu({
              target: imageTarget(),
              x: event.clientX,
              y: event.clientY,
              focusReturn: event.currentTarget,
            })
          }}
          onKeyDown={(event) => {
            if (
              (event.metaKey || event.ctrlKey) &&
              event.altKey &&
              !event.shiftKey &&
              event.code === 'KeyC'
            ) {
              event.preventDefault()
              void imageAction('copyPath', 'shortcut')
              return
            }
            if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
            event.preventDefault()
            showContextMenu(buildKeyboardContextMenuInput(imageTarget(), event.currentTarget))
          }}
        >
          {invalid ? (
            <span role="alert">图片损坏或当前解码器不支持此格式</span>
          ) : (
            <img
              onError={() => setInvalid(true)}
              style={
                zoom
                  ? {
                      maxWidth: 'none',
                      maxHeight: 'none',
                      zoom: zoom / 100,
                      margin: 'auto',
                      flexShrink: 0,
                    }
                  : undefined
              }
              src={`data:${result.mimeType};base64,${result.content}`}
              alt={result.fileName}
            />
          )}
        </div>
      </div>
    )
  }

  if (result.kind === 'pdf') {
    return (
      <div className="file-preview pdf">
        <PdfPreview
          content={result.content}
          fileName={result.fileName}
          filePath={remote ? undefined : result.path}
          loadMs={loadMs}
          externalAction={openExternalButton}
          onOpenExternal={remote ? undefined : openExternal}
        />
      </div>
    )
  }

  if (result.kind === 'media' || result.kind === 'stream') {
    const src =
      result.kind === 'stream'
        ? result.url
        : result.playable && result.content && result.mimeType
          ? 'data:' + result.mimeType + ';base64,' + result.content
          : undefined
    return (
      <div className="file-preview media">
        {fileBar}
        {src && !invalid ? (
          <div className="file-preview-media-stage">
            {result.mediaKind === 'video' ? (
              <video controls preload="metadata" src={src} onError={() => setInvalid(true)} />
            ) : (
              <audio controls preload="metadata" src={src} onError={() => setInvalid(true)} />
            )}
          </div>
        ) : (
          <div className="file-preview-message">
            <div className="file-preview-message-title">已识别媒体素材</div>
            <div className="file-preview-message-detail">
              {(result.kind === 'media' && result.reason) ||
                '无法播放此媒体，请重新读取或使用其他播放器。'}
            </div>
            {!remote && (
              <button type="button" onClick={openExternal}>
                用系统应用打开
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  if (result.kind === 'office-preview' || result.kind === 'presentation') {
    const fallback = (
      <div className="file-preview-office-stage">
        <div className="file-preview-office-document">
          <div className="file-preview-office-kicker">
            {result.kind === 'office-preview' && result.officeKind === 'word'
              ? 'Word 只读预览'
              : 'PowerPoint 只读预览'}
          </div>
          {result.warning && <div className="file-preview-office-warning">{result.warning}</div>}
          {result.blocks.length === 0 ? (
            <div className="file-preview-office-empty">未抽取到可预览文本内容。</div>
          ) : (
            result.blocks.map((block, index) => renderOfficePreviewBlock(block, index))
          )}
          {result.truncated && (
            <div className="file-preview-office-warning">内容较长，预览已截断。</div>
          )}
        </div>
      </div>
    )
    return (
      <div
        className={`file-preview office ${result.kind === 'presentation' ? 'presentation' : result.officeKind}`}
      >
        {fileBar}
        {result.kind === 'presentation' ? (
          <PptxPreview key={JSON.stringify([result.path, result.digest])} bytes={result.bytes}>
            {fallback}
          </PptxPreview>
        ) : (
          fallback
        )}
      </div>
    )
  }

  return (
    <div className="file-preview">
      {remote && fileBar}
      <div className="file-preview-message">
        <div className="file-preview-message-title">暂无内置预览器</div>
        <div className="file-preview-message-detail">{getPreviewFallbackReason(result)}</div>
        {!remote && (
          <>
            <div className="file-preview-message-detail">{filePath}</div>
            <button
              type="button"
              onClick={() => void window.cclinkStudio.fs.revealLocalPath(filePath)}
            >
              在 Finder 中显示
            </button>
            <button type="button" onClick={openExternal}>
              用系统默认应用打开
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function getPreviewFallbackReason(result: FsRenderResult): string {
  if ('reason' in result && result.reason) return result.reason
  if (result.kind === 'media') return '此媒体文件暂不支持内嵌播放，请用系统应用打开。'
  return '此文件类型暂无内置预览器。'
}

function renderOfficePreviewBlock(block: FsOfficePreviewBlock, index: number): React.ReactElement {
  if (block.type === 'heading') {
    switch (Math.min(Math.max(block.level ?? 2, 1), 6)) {
      case 1:
        return (
          <h1 className="file-preview-office-heading" key={index}>
            {block.text}
          </h1>
        )
      case 2:
        return (
          <h2 className="file-preview-office-heading" key={index}>
            {block.text}
          </h2>
        )
      case 3:
        return (
          <h3 className="file-preview-office-heading" key={index}>
            {block.text}
          </h3>
        )
      case 4:
        return (
          <h4 className="file-preview-office-heading" key={index}>
            {block.text}
          </h4>
        )
      case 5:
        return (
          <h5 className="file-preview-office-heading" key={index}>
            {block.text}
          </h5>
        )
      default:
        return (
          <h6 className="file-preview-office-heading" key={index}>
            {block.text}
          </h6>
        )
    }
  }

  if (block.type === 'list-item') {
    return (
      <div className="file-preview-office-list-item" key={index}>
        {block.text}
      </div>
    )
  }

  if (block.type === 'table') {
    return (
      <div className="file-preview-office-table-wrap" key={index}>
        <table className="file-preview-office-table">
          <tbody>
            {block.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  if (block.type === 'slide') {
    return (
      <section className="file-preview-office-slide" key={index}>
        <div className="file-preview-office-slide-number">幻灯片 {block.index}</div>
        <h2>{block.title}</h2>
        {block.lines.length > 0 && (
          <ul>
            {block.lines.map((line, lineIndex) => (
              <li key={lineIndex}>{line}</li>
            ))}
          </ul>
        )}
      </section>
    )
  }

  return (
    <p className="file-preview-office-paragraph" key={index}>
      {block.text}
    </p>
  )
}
