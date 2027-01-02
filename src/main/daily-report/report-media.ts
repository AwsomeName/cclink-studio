// Serialized alongside reportHost for remote projects. Keep this factory self-contained.
export function reportMedia() {
  const marked = (text: string) =>
    /^\s*(?:#+\s*)?(?:\[test\]|【测试汇报】|(?:测试汇报|测试日报|日报测试|test report|report[- ]test)(?=\s|$|[：:]))/i.test(
      text,
    )
  const test = (text: string) =>
    text.split(/\r?\n/).some(marked) ||
    /(?:日报|汇报|多图|配图|附件).{0,26}(?:上传|预览|配图|多图).{0,16}(?:测试(?:使用|素材|附件|用例)?|验收文档)|(?:测试|验证|复核|验收|演练).{0,18}(?:日报|汇报|多图).{0,14}(?:上传|预览)|(?:上传|预览)测试(?:素材|附件)|测试(?:附件|素材|占位图)|(?:daily[- ]report|multi[- ]image).{0,20}(?:fixture|upload test|preview test)/i.test(
      text,
    )
  // A QA marker applies to the whole batch. Mixed notes retain independent product lines.
  const formalDraft = (text: string) => {
    if (!test(text)) return text
    if (marked(text)) return ''
    const lines = text.split(/\r?\n/).filter((line) => !test(line))
    return lines.some((line) => line.trim() && !/^\s*#/.test(line)) ? lines.join('\n').trim() : ''
  }
  const decorative = (path: string) =>
    /(?:^|[\/_. -])(?:icons?|logos?|favicons?|appicon|avatars?|fixtures?|__tests__|test(?:s|data)?|mock|placeholder|test[-_]?assets?)(?:[\/_. @-]|\d|$)|(?:图标|头像|占位图|测试素材|测试附件)/i.test(
      path,
    )
  // 48x48 packed RGB, alpha composited on white. Shapes alone never reject a square photograph.
  function inspect(rgb: Uint8Array, width: number, height: number) {
    if (rgb.length !== 48 * 48 * 3 || !width || !height) throw Error('图片采样失败')
    const cells = new Uint32Array(12 * 12 * 3)
    let flat = 0,
      edges = 0
    const min = [255, 255, 255],
      max = [0, 0, 0]
    const palette = new Map<number, number>()
    for (let y = 0; y < 48; y++)
      for (let x = 0; x < 48; x++) {
        const i = (y * 48 + x) * 3
        let delta = 0,
          key = 0
        for (let c = 0; c < 3; c++) {
          const v = rgb[i + c]
          min[c] = Math.min(min[c], v)
          max[c] = Math.max(max[c], v)
          key = key * 16 + (v >> 4)
          cells[(Math.floor(y / 4) * 12 + Math.floor(x / 4)) * 3 + c] += v
          if (x && y)
            delta = Math.max(delta, Math.abs(v - rgb[i + c - 3]), Math.abs(v - rgb[i + c - 144]))
        }
        palette.set(key, (palette.get(key) ?? 0) + 1)
        if (delta <= 5) flat++
        if (delta > 40) edges++
      }
    if (max.every((v, c) => v - min[c] < 12) || Math.max(...palette.values()) > 2296)
      return { reason: '空白或纯色' }
    const colors = [...palette.values()].sort((a, b) => b - a)
    const dominant = colors.slice(0, 6).reduce((sum, n) => sum + n, 0)
    if (
      Math.min(width, height) < 80 ||
      (Math.abs(width / height - 1) < 0.05 && flat > 1560 && dominant > 1550 && edges < 460)
    )
      return { reason: '小图或图标' }
    return { signature: Buffer.from(cells.map((v) => Math.round(v / 16))).toString('base64') }
  }
  function duplicate(signature: string, seen: string[]) {
    const a = Buffer.from(signature, 'base64')
    return seen.some((other) => {
      const b = Buffer.from(other, 'base64')
      if (a.length !== b.length) return false
      let error = 0
      for (let i = 0; i < a.length; i++) {
        const delta = Math.abs(a[i] - b[i])
        if (delta > 14) return false
        error += delta
      }
      return error < a.length * 2
    })
  }
  return { inspect, duplicate, test, marked, decorative, formalDraft }
}
