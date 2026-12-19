import { useEffect, useRef, useState, type RefObject } from 'react'
import type { ScreenshotPreview, ScreenshotScope, ScreenshotOutput } from '@shared/ipc/browser'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../common/Toast'
import { FloatingSurface } from '../common/FloatingSurface'
import { registerImagePreviewContextSurface } from '../../features/context-actions/image-preview-context-surface'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { workspaceRefKey } from '@shared/workspace-ref'

export function usePageScreenshot(
  tabId: string,
  url: string | undefined,
  anchorRef: RefObject<HTMLButtonElement | null>,
) {
  const [preview, setPreview] = useState<ScreenshotPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const active = useTabStore((state) => state.activeTabId === tabId)
  const generation = useRef(0)
  const notify = useToastStore((state) => state.show)
  useEffect(() => {
    setPreview(null)
    return () => {
      generation.current++
    }
  }, [active, tabId, url])
  useEffect(() => {
    if (!preview) return
    return () => {
      void window.cclinkStudio.browser
        .outputScreenshot(tabId, preview.token, 'discard')
        .catch(() => undefined)
    }
  }, [preview, tabId])
  const capture = async (scope: ScreenshotScope) => {
    if (busy) return
    const api = window.cclinkStudio.browser
    const start = generation.current
    setBusy(true)
    try {
      // FloatingSurface hides native views. Wait for this tab to actually be attached again.
      for (let i = 0; i < 60; i++) {
        await new Promise(requestAnimationFrame)
        if (generation.current !== start) return
        if ((await api.getActiveViewId()) === tabId) break
      }
      if (start !== generation.current) return
      const result = await api.previewScreenshot(tabId, scope)
      if (start !== generation.current) await api.outputScreenshot(tabId, result.token, 'discard')
      else setPreview(result)
    } catch (error) {
      if (start === generation.current)
        notify(error instanceof Error ? error.message : '截图失败', 'error')
    } finally {
      setBusy(false)
    }
  }
  const close = () => {
    setPreview(null)
    anchorRef.current?.focus({ preventScroll: true })
  }
  const output = async (kind: ScreenshotOutput, fromMenu = false) => {
    if (!preview || busy) return
    setBusy(true)
    const result = window.cclinkStudio.browser.outputScreenshot(tabId, preview.token, kind)
    close()
    try {
      await result
      if (kind === 'copy' && !fromMenu) notify('图片已复制', 'success')
    } catch (error) {
      if (fromMenu) throw error
      notify(error instanceof Error ? error.message : '输出截图失败', 'error')
    } finally {
      setBusy(false)
    }
  }
  // The preview is scaled to 720 px. Use the same original screenshot as the copy button.
  useEffect(() => {
    if (!preview || busy) return
    return registerImagePreviewContextSurface(tabId, { copyImage: () => output('copy', true) })
  }, [tabId, preview, busy])
  const surface = preview && (
    <FloatingSurface
      anchorRef={anchorRef}
      open
      placement="bottom-end"
      initialFocusRef={cancelRef}
      onRequestClose={close}
      className="browser-action-panel browser-shot-preview"
      role="dialog"
    >
      <strong>
        网页截图 · {preview.width} × {preview.height}
      </strong>
      <div className="browser-shot-scroll">
        <img
          src={preview.preview}
          alt="网页截图预览"
          onContextMenu={(event) => {
            event.preventDefault()
            useContextMenuStore.getState().show({
              target: {
                kind: 'image-preview',
                tabId,
                filePath: '',
                workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
              },
              x: event.clientX,
              y: event.clientY,
              focusReturn: event.currentTarget,
            })
          }}
        />
      </div>
      <p>请检查截图是否包含私人信息。</p>
      <div className="browser-action-footer">
        <button ref={cancelRef} onClick={close}>
          取消
        </button>
        <button disabled={busy} onClick={() => void output('copy')}>
          复制图片
        </button>
        <button className="primary" disabled={busy} onClick={() => void output('save')}>
          保存 PNG
        </button>
      </div>
    </FloatingSurface>
  )
  return { surface, capture, busy }
}
