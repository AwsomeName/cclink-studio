const CJK = '\\p{Script=Han}'
const CJK_PUNCT = '，。！？；：、“”‘’（）《》【】…—'

/** 整理识别结果：去掉中文标点和汉字之间多余的空格，合并被拆开的大写缩写（I P C → IPC）。 */
export function normalizeRecognizedText(raw: string): string {
  let text = raw.replace(/\s+/g, ' ').trim()
  // “你好， 世界” → “你好，世界”；“世界 。” → “世界。”
  text = text.replace(new RegExp(`\\s*([${CJK_PUNCT}])\\s*`, 'gu'), '$1')
  // 汉字之间的空格没有意义
  text = text.replace(new RegExp(`(${CJK})\\s+(?=${CJK})`, 'gu'), '$1')
  // I P C / P N P M → IPC / PNPM（只合并单个大写字母之间的空格）
  text = text.replace(/\b([A-Z])(?: ([A-Z])\b)+/g, (match) => match.replace(/ /g, ''))
  return text
}

/**
 * 计算插入到 before 之后要用的文本：前后都是英文或数字时补一个空格，
 * 避免“run pnpm”和“typecheck”粘成一个词；中文前后不加空格。
 */
export function joinInsertion(before: string, text: string, after = ''): string {
  let out = text
  const last = before.slice(-1)
  if (/[A-Za-z0-9]/.test(last) && /^[A-Za-z0-9]/.test(out)) out = ` ${out}`
  if (/[A-Za-z0-9.,!?]$/.test(out) && /^[A-Za-z0-9]/.test(after)) out = `${out} `
  return out
}
