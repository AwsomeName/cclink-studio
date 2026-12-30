// Only surrounding prose is optional. Let JSON.parse reject extra or incomplete objects.
export function rollupObject(text: string): unknown {
  const start = text.indexOf('{'),
    end = text.lastIndexOf('}')
  if (start < 0 || end < start || /[{}[\]]/.test(text.slice(0, start) + text.slice(end + 1)))
    throw Error('汇总结果需要唯一完整 JSON 对象')
  return JSON.parse(text.slice(start, end + 1))
}
