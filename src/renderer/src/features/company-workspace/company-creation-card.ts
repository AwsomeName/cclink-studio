/** 把图卡 SVG 在内存中渲染到 Canvas，返回纯 base64 的 PNG（inspectSource 只支持 png/jpg/webp）。 */
export async function svgToPngBase64(svg: string, width = 900, height = 600): Promise<string> {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }))
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('图卡渲染失败'))
      img.src = url
    })
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法创建画布')
    ctx.drawImage(img, 0, 0, width, height)
    const dataUrl = canvas.toDataURL('image/png')
    const prefix = 'data:image/png;base64,'
    if (!dataUrl.startsWith(prefix)) throw new Error('PNG 编码失败')
    return dataUrl.slice(prefix.length)
  } finally {
    URL.revokeObjectURL(url)
  }
}
