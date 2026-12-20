import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Extension } from '@tiptap/core'
import Image, { type ImageOptions } from '@tiptap/extension-image'
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import {
  MAX_MARKDOWN_IMAGE_WIDTH,
  MIN_MARKDOWN_IMAGE_WIDTH,
  formatMarkdownSizedImage,
  matchMarkdownSizedImageAtStart,
} from '@shared/markdown-sized-image'
import { formatMarkdownImageReference, resolveMarkdownImageSource } from './markdown-image-source'
import {
  MARKDOWN_IMAGE_VIEWPORT_MARGIN,
  formatImageSize,
  markdownImageLoadQueue,
  shouldAutoLoadMarkdownImage,
} from './markdown-image-budget'

export { resolveMarkdownImageSource }

export interface MarkdownImageOptions extends ImageOptions {
  resources?: {
    resolve: (href: string) => string | null
    image: (path: string) => Promise<string>
    open: (path: string) => void
  }
  documentPath?: string
  onViewerContextMenu?: React.MouseEventHandler<HTMLImageElement>
}

export const MarkdownImage = Image.extend<MarkdownImageOptions>({
  addOptions() {
    const parent = this.parent?.()
    return {
      inline: parent?.inline ?? false,
      allowBase64: parent?.allowBase64 ?? true,
      HTMLAttributes: parent?.HTMLAttributes ?? {},
      resize: parent?.resize ?? false,
      documentPath: undefined,
    }
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      markdownSrc: {
        default: null,
        parseHTML: (element) => element.getAttribute('src'),
        renderHTML: () => ({}),
      },
    }
  },

  parseMarkdown(token, helpers) {
    const source = String(token.href ?? '')
    return helpers.createNode('image', {
      src: source,
      markdownSrc: source,
      alt: token.text ?? null,
      title: token.title ?? null,
    })
  },

  renderMarkdown(node) {
    const source = String(node.attrs?.markdownSrc ?? node.attrs?.src ?? '')
    const width = imageWidthAttribute(node.attrs?.width)
    // A display width is the one thing plain image syntax cannot hold; only then use the strict
    // `<img src alt width>` form (a title, if any, is dropped from that form by design).
    if (width) {
      return formatMarkdownSizedImage({ src: source, alt: String(node.attrs?.alt ?? ''), width })
    }
    return formatMarkdownImageReference(node.attrs ?? {})
  },

  addExtensions() {
    return [MarkdownSizedImageBlockSyntax, MarkdownSizedImageInlineSyntax]
  },

  addNodeView() {
    const render = ReactNodeViewRenderer(MarkdownImageNodeView)
    return (props) => {
      const view = render(props)
      // Tiptap swallows contextmenu on leaf nodes. Let the editor handle the image itself
      // while retaining the node view's drag, resize and selection handling.
      const stopEvent = view.stopEvent?.bind(view)
      view.stopEvent = (event) =>
        event.type === 'contextmenu' && event.target instanceof HTMLImageElement
          ? false
          : (stopEvent?.(event) ?? false)
      return view
    }
  },
})

/**
 * An image written on the same line as text or another image. The
 * block image cannot live inside that paragraph, so editing it threw; this inline twin keeps the
 * paragraph valid and writes the same Markdown back. The parser emits only block images; the
 * document repair at hydration turns images that share a paragraph into this node.
 */
export const MarkdownInlineImage = MarkdownImage.extend({
  name: 'inlineImage',
  addOptions() {
    const parent = this.parent?.()
    return {
      inline: true,
      allowBase64: parent?.allowBase64 ?? true,
      HTMLAttributes: parent?.HTMLAttributes ?? {},
      resize: parent?.resize ?? false,
      documentPath: parent?.documentPath,
    }
  },
  // HTML pastes stay block images; the sized-image syntax is registered once, by MarkdownImage.
  parseHTML() {
    return []
  },
  addExtensions() {
    return []
  },
})

export function imageWidthAttribute(value: unknown): number | null {
  const width = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(width) && width >= MIN_MARKDOWN_IMAGE_WIDTH ? Math.round(width) : null
}

function sizedImageNode(
  token: object,
  createNode: (type: string, attrs?: Record<string, unknown>) => unknown,
) {
  const fields = token as { src?: unknown; alt?: unknown; width?: unknown }
  const source = String(fields.src ?? '')
  return createNode('image', {
    src: source,
    markdownSrc: source,
    alt: String(fields.alt ?? '') || null,
    width: imageWidthAttribute(fields.width),
  })
}

/** `<img src alt width>` alone on a line (otherwise marked would read it as an HTML block). */
const MarkdownSizedImageBlockSyntax = Extension.create({
  name: 'markdownSizedImageBlock',
  markdownTokenName: 'cclinkSizedImageBlock',
  markdownTokenizer: {
    name: 'cclinkSizedImageBlock',
    level: 'block',
    start: (src: string) => src.search(/^ {0,3}<img\s/im),
    tokenize(src: string) {
      const indent = /^ {0,3}/.exec(src)?.[0] ?? ''
      const image = matchMarkdownSizedImageAtStart(src.slice(indent.length))
      if (!image) return undefined
      const rest = src.slice(indent.length + image.raw.length)
      const lineEnd = /^[ \t]*(?:\n|$)/.exec(rest)
      if (!lineEnd) return undefined
      return {
        type: 'cclinkSizedImageBlock',
        raw: indent + image.raw + lineEnd[0],
        src: image.src,
        alt: image.alt,
        width: image.width,
      }
    },
  },
  parseMarkdown: (token, helpers) => sizedImageNode(token, helpers.createNode) as never,
})

/** `<img src alt width>` inside a paragraph or a table cell. */
const MarkdownSizedImageInlineSyntax = Extension.create({
  name: 'markdownSizedImageInline',
  markdownTokenName: 'cclinkSizedImage',
  markdownTokenizer: {
    name: 'cclinkSizedImage',
    level: 'inline',
    start: (src: string) => src.search(/<img\s/i),
    tokenize(src: string) {
      const image = matchMarkdownSizedImageAtStart(src)
      if (!image) return undefined
      return {
        type: 'cclinkSizedImage',
        raw: image.raw,
        src: image.src,
        alt: image.alt,
        width: image.width,
      }
    },
  },
  parseMarkdown: (token, helpers) => sizedImageNode(token, helpers.createNode) as never,
})

type ImageLoadState =
  | { phase: 'waiting' }
  | { phase: 'loading' }
  | { phase: 'loaded'; src: string }
  | { phase: 'oversize'; size: number }
  | { phase: 'error'; message: string }

function MarkdownImageNodeView({
  node,
  selected,
  extension,
  editor,
  updateAttributes,
}: NodeViewProps): React.ReactElement {
  const { documentPath, onViewerContextMenu, resources } = extension.options as MarkdownImageOptions
  const overLimit = resources && node.attrs.markdownSrc === null
  const raw = String(node.attrs.markdownSrc ?? '')
  // Inline image data requires no file permission. Never treat other schemes
  // as a directly loadable image in a scoped document.
  const embedded =
    !!resources &&
    /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|svg\+xml);base64,[a-z0-9+/]+=*$/i.test(raw)
  const source = embedded
    ? raw
    : resources
      ? overLimit
        ? ''
        : (resources.resolve(raw) ?? '')
      : resolveMarkdownImageSource(String(node.attrs.src ?? ''), documentPath)
  const alt = String(node.attrs.alt ?? '')
  const title = node.attrs.title ? String(node.attrs.title) : undefined
  const directUrl = embedded || (!resources && /^(?:https?:|data:|blob:)/i.test(source))
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [forced, setForced] = useState(false)
  const [local, setLocal] = useState<ImageLoadState>({ phase: 'waiting' })
  const imageRef = useRef<HTMLImageElement | null>(null)
  const width = imageWidthAttribute(node.attrs.width)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [viewerOpen, setViewerOpen] = useState(false)

  // Resolve file-backed images only when they approach the viewport.
  useEffect(() => {
    setVisible(false)
    setForced(false)
    setLocal({ phase: 'waiting' })
    if (directUrl) return
    const element = frameRef.current
    if (!element || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: MARKDOWN_IMAGE_VIEWPORT_MARGIN },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [directUrl, source])

  useEffect(() => {
    if (directUrl || !visible) return
    if (!source || (!resources && !source.startsWith('/'))) {
      setLocal({
        phase: 'error',
        message: overLimit ? '图片数量超限' : resources ? '图片引用不可用' : '无法定位本地图片',
      })
      return
    }
    let cancelled = false
    let cancelQueued: (() => void) | undefined
    void (async () => {
      try {
        if (!resources && !forced) {
          const { size } = await window.cclinkStudio.fs.stat(source)
          if (cancelled) return
          if (!shouldAutoLoadMarkdownImage(size)) {
            setLocal({ phase: 'oversize', size })
            return
          }
        }
        setLocal({ phase: 'loading' })
        const job = markdownImageLoadQueue.enqueue(async () => {
          if (resources) return resources.image(source)
          const result = await window.cclinkStudio.fs.renderFile(source)
          if (result.kind !== 'image') throw new Error('文件不是受支持的图片')
          return 'data:' + result.mimeType + ';base64,' + result.content
        })
        cancelQueued = job.cancel
        const src = await job.promise
        if (!cancelled) setLocal({ phase: 'loaded', src })
      } catch (reason) {
        if (cancelled) return
        setLocal({
          phase: 'error',
          message: reason instanceof Error ? reason.message : '图片加载失败',
        })
      }
    })()
    return () => {
      cancelled = true
      cancelQueued?.()
    }
  }, [forced, directUrl, source, visible, resources, overLimit])

  const imageSource = directUrl
    ? local.phase === 'error'
      ? ''
      : source
    : local.phase === 'loaded'
      ? local.src
      : ''

  // Inline frames shrink-wrap the picture. Measure the containing paragraph so a smaller
  // neighbour never prevents resizing, even when the row wraps while dragging.
  const inline = node.type.isInline
  const startResize = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>) => {
      const image = imageRef.current
      const frame = frameRef.current
      if (!image || !frame || !editor.isEditable) return
      event.preventDefault()
      event.stopPropagation()
      const startX = event.clientX
      const startWidth = image.getBoundingClientRect().width
      const container = frame.closest(inline ? 'p' : '.node-image') ?? frame
      const available = Math.min(
        MAX_MARKDOWN_IMAGE_WIDTH,
        Math.floor(container.getBoundingClientRect().width) - (inline ? 8 : 0),
      )
      const fullWidth = Math.min(available, image.naturalWidth || available)
      let current = Math.round(startWidth)
      const move = (moveEvent: PointerEvent): void => {
        current = Math.max(
          MIN_MARKDOWN_IMAGE_WIDTH,
          Math.min(available, Math.round(startWidth + moveEvent.clientX - startX)),
        )
        setDragWidth(current)
      }
      const finish = (end: PointerEvent): void => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', finish)
        window.removeEventListener('pointercancel', finish)
        setDragWidth(null)
        if (
          end.type === 'pointercancel' ||
          editor.isDestroyed ||
          Math.abs(current - startWidth) < 1
        )
          return
        updateAttributes({ width: !inline && current >= fullWidth - 2 ? null : current })
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', finish)
      window.addEventListener('pointercancel', finish)
    },
    [editor, inline, updateAttributes],
  )

  const openViewer = useCallback(() => {
    if (resources && !embedded) return
    if (!directUrl && local.phase === 'oversize') setForced(true)
    setViewerOpen(true)
  }, [local.phase, directUrl, resources, embedded])

  const shownWidth = dragWidth ?? width

  // An image on the same line as text sits inside the paragraph: every element stays inline.
  const Caption = inline ? 'span' : 'figcaption'
  const Frame = (inline ? 'span' : 'div') as 'div'
  return (
    <NodeViewWrapper
      as={inline ? 'span' : 'figure'}
      className={`markdown-image-node${inline ? ' inline' : ''}${selected ? ' selected' : ''}`}
      data-markdown-image
      data-sized={shownWidth ?? undefined}
    >
      <Frame ref={frameRef} className="markdown-image-frame" onDoubleClick={openViewer}>
        {imageSource ? (
          <span
            className="markdown-image-sizer"
            style={shownWidth ? { width: `${shownWidth}px` } : undefined}
          >
            <img
              ref={imageRef}
              {...(resources
                ? {
                    role: 'button',
                    tabIndex: 0,
                    onClick: (event: React.MouseEvent) => {
                      event.stopPropagation()
                      if (embedded) openViewer()
                      else resources.open(source)
                    },
                    onKeyDown: (event: React.KeyboardEvent) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        event.stopPropagation()
                        if (embedded) openViewer()
                        else resources.open(source)
                      }
                    },
                    onError: () => setLocal({ phase: 'error', message: '图片无法解码' }),
                  }
                : {})}
              src={imageSource}
              alt={alt}
              title={resources ? (title ?? '打开图片') : title}
              draggable={false}
              decoding="async"
            />
            {selected && editor.isEditable && (
              <button
                type="button"
                className="markdown-image-resize-handle"
                aria-label="拖动调整图片宽度"
                contentEditable={false}
                onPointerDown={startResize}
              />
            )}
            {dragWidth !== null && (
              <span className="markdown-image-width-badge">{dragWidth} px</span>
            )}
          </span>
        ) : local.phase === 'oversize' ? (
          <Frame className="markdown-image-placeholder" data-image-state="oversize">
            <span>图片较大（{formatImageSize(local.size)}），为保持编辑流畅未自动加载</span>
            <button type="button" contentEditable={false} onClick={() => setForced(true)}>
              加载此图片
            </button>
          </Frame>
        ) : local.phase === 'error' ? (
          <Frame className="markdown-image-error">{local.message}</Frame>
        ) : (
          <Frame className="markdown-image-placeholder" data-image-state={local.phase}>
            {local.phase === 'loading' ? '正在加载图片...' : '图片将在滚动到附近时加载'}
          </Frame>
        )}
      </Frame>
      {(alt || title) && (
        <Caption className="markdown-image-caption">
          {alt}
          {alt && title ? ' · ' : ''}
          {title}
        </Caption>
      )}
      {viewerOpen && (
        <MarkdownImageViewer
          source={imageSource}
          localPath={directUrl || resources ? null : source}
          onContextMenu={onViewerContextMenu}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </NodeViewWrapper>
  )
}

/** Double-click: the original image over the window. Read-only; Esc or a click outside closes. */
function MarkdownImageViewer({
  source,
  localPath,
  onContextMenu,
  onClose,
}: {
  source: string
  localPath: string | null
  onContextMenu?: React.MouseEventHandler<HTMLImageElement>
  onClose: () => void
}): React.ReactElement {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const [size, setSize] = useState<number | null>(null)
  useEscapeDismiss(true, onClose)
  useEffect(() => {
    if (!localPath) return
    let cancelled = false
    void window.cclinkStudio.fs
      .stat(localPath)
      .then((result) => {
        if (!cancelled) setSize(result.size)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [localPath])
  const name =
    source.startsWith('data:') && !localPath
      ? '内嵌图片'
      : ((localPath ?? source).split(/[/?#]/).filter(Boolean).pop() ?? '图片')
  return createPortal(
    <div
      className="markdown-image-viewer"
      role="dialog"
      aria-label="查看原图"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <button
        type="button"
        className="markdown-image-viewer-close"
        aria-label="关闭"
        onClick={onClose}
      >
        ✕
      </button>
      {source ? (
        <img
          src={source}
          alt={name}
          onContextMenu={onContextMenu}
          onLoad={(event) =>
            setNatural({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
        />
      ) : (
        <div className="markdown-image-viewer-loading">正在加载原图...</div>
      )}
      <div className="markdown-image-viewer-meta">
        {[
          name,
          natural ? `${natural.width}×${natural.height}` : null,
          size !== null ? formatImageSize(size) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
    </div>,
    document.body,
  )
}
