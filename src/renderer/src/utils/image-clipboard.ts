export interface ImageClipboardEnvironment {
  createClipboardItem(items: Record<string, Blob | Promise<Blob>>): ClipboardItem
  write(items: ClipboardItem[]): Promise<void>
  convertToPng(blob: Blob): Promise<Blob>
}

export async function copyRenderedImage(source: string): Promise<void> {
  const data = inlineImageBlob(source)
  if (data) return copyImageBlobToClipboard(Promise.resolve(data))
  const result = await window.cclinkStudio.window.copyContextImage()
  if (!result.success) throw new Error('图片已变化或未加载完成，请重新右键复制')
}

export function inlineImageBlob(source: string): Blob | null {
  const data = /^data:(image\/[^;,]+)(?:;[^;,]*)*?;base64,(.*)$/is.exec(source)
  return data ? base64ToBlob(data[2].replace(/\s+/g, ''), data[1].toLowerCase()) : null
}

export async function readLocalImage(path: string): Promise<{ content: string; mimeType: string }> {
  const result = await window.cclinkStudio.fs.renderFile(path)
  if (result.kind !== 'image') throw new Error('文件不是受支持的图片')
  return result
}

export async function copyLocalImageToClipboard(path: string): Promise<void> {
  const blob = readLocalImage(path).then(({ content, mimeType }) => base64ToBlob(content, mimeType))
  await copyImageBlobToClipboard(blob)
}

export async function copyBase64ImageToClipboard(
  content: string,
  mimeType: string,
  environment: ImageClipboardEnvironment = browserImageClipboardEnvironment(),
): Promise<void> {
  if (!mimeType.startsWith('image/')) throw new Error('当前内容不是图片')
  const source = base64ToBlob(content, mimeType)
  await copyImageBlobToClipboard(Promise.resolve(source), environment)
}

/**
 * Start the clipboard write at once (inside the user's copy gesture) and let the image bytes
 * arrive later: Chromium accepts a promised blob, so a slow file read does not lose the gesture.
 */
export async function copyImageBlobToClipboard(
  source: Promise<Blob>,
  environment: ImageClipboardEnvironment = browserImageClipboardEnvironment(),
): Promise<void> {
  const png = source.then((blob) => {
    if (!blob.type.startsWith('image/')) throw new Error('当前内容不是图片')
    return blob.type === 'image/png' ? blob : environment.convertToPng(blob)
  })
  // The write rejects with the load error, so the caller sees why nothing was copied.
  png.catch(() => undefined)
  await environment.write([environment.createClipboardItem({ 'image/png': png })])
  await png
}

export function base64ToBlob(content: string, mimeType: string): Blob {
  const decoded = atob(content)
  const bytes = new Uint8Array(decoded.length)
  for (let index = 0; index < decoded.length; index += 1) {
    bytes[index] = decoded.charCodeAt(index)
  }
  return new Blob([bytes], { type: mimeType })
}

function browserImageClipboardEnvironment(): ImageClipboardEnvironment {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('当前系统剪贴板不支持复制图片')
  }
  return {
    createClipboardItem: (items) => new ClipboardItem(items),
    write: (items) => navigator.clipboard.write(items),
    convertToPng,
  }
}

async function convertToPng(source: Blob): Promise<Blob> {
  // SVG (including viewBox-only drawings) and ICO are decoded by <img> even when
  // createImageBitmap(blob) cannot decode them. Never inject SVG markup into the page.
  const url = URL.createObjectURL(source)
  try {
    const bitmap = new Image()
    bitmap.src = url
    await bitmap.decode()
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.naturalWidth
    canvas.height = bitmap.naturalHeight
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建图片转换画布')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('图片转换为 PNG 失败'))),
        'image/png',
      )
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}
