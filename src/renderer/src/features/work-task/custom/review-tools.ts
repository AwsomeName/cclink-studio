import {
  modeRules,
  reviewSource,
  type ModeRules,
  type ModeVersion,
  type ReviewSource,
} from '@shared/work-task/custom-review'

export function template(kind: 'quote' | 'fit' | 'review'): ModeRules {
  const quote = kind === 'quote',
    fit = kind === 'fit'
  return {
    name: quote ? '供应商比选' : fit ? '试戴反馈复盘' : '逐条评审',
    kind: quote ? 'quote' : 'review',
    output: quote ? '比选报告' : fit ? '改进清单' : '行动清单',
    instructions: quote
      ? '按单价和交期筛选入围厂家'
      : fit
        ? '按镜架部位整理试戴原话，逐条提出改进建议'
        : '逐条评审资料，整理下一步行动',
    group: !quote,
    priority: 'price',
    price: 100,
    days: 12,
    fields: [{ name: quote ? '入围理由' : '处理建议', required: false }],
  }
}
export const sample = (r: ModeRules) =>
  r.kind === 'quote'
    ? '北辰零件，83，9\n川屿精工，89，7\n海风工厂，118，6'
    : r.name.includes('试戴')
      ? '右侧镜腿夹头，镜腿\n走路容易下滑，鼻托\n左耳有压痕，镜腿'
      : '样机复测，待办\n整理机械图，本周'
export function numberValue(value: string, days = false) {
  const s = value
    .trim()
    .replace(/^[¥￥]\s*/, '')
    .replace(days ? /天$/ : /元$/, '')
    .trim()
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(s))
    throw Error(days ? '交期须为正整数' : '请输入完整的单价数字')
  const n = Number(s.replaceAll(',', ''))
  if (!Number.isFinite(n) || n <= 0 || n > (days ? 36500 : 1e9) || (days && !Number.isInteger(n)))
    throw Error('单价和交期须为有效正数，交期按整天填写')
  return n
}
export function parseRows(text: string, r: ModeRules): ReviewSource['rows'] {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .filter((s) => s.trim())
  if (!lines.length || lines.length > 100) throw Error('请填写 1 到 100 行资料')
  return lines.map((line, index) => {
    try {
      const sep = line.includes('\t') ? '\t' : line.includes('，') ? '，' : ','
      const [name, ...cells] = line.split(sep).map((s) => s.trim())
      if (!name || name.length > 400) throw Error('资料名称需为 1 到 400 个字')
      if (r.kind === 'quote') {
        if (cells.length < 2) throw Error('请填写厂家、单价、交期')
        const days = numberValue(cells.pop()!, true)
        return { name, category: '', price: numberValue(cells.join(sep)), days }
      }
      if (cells.length > 1 || (cells[0]?.length ?? 0) > 100)
        throw Error('请用制表符分隔原文和类别，类别最多 100 字')
      return { name, category: cells[0] || '未分类', price: 1, days: 1 }
    } catch (e) {
      throw Error('第 ' + (index + 1) + ' 行 · ' + (e as Error).message)
    }
  })
}
export function parseRequirements(text: string) {
  const result: { price?: number; days?: number } = {}
  const pattern =
    /(?:本次)?(预算|单价|交期|最多)\s*(?:上限|不超过|不得超过|改为|设为|改成|为|≤|最多)?\s*([￥¥]?\s*[\d.,]+)\s*(天|元)?(?=$|[\s，。；、])/g
  for (const m of text.matchAll(pattern)) {
    if ((m[1] === '交期' && m[3] === '元') || (['预算', '单价'].includes(m[1]) && m[3] === '天'))
      throw Error('单位不匹配，预算或单价用元，交期用天')
    const key = m[1] === '交期' || m[3] === '天' ? 'days' : 'price'
    const n = numberValue(m[2], key === 'days')
    if (result[key] !== undefined && result[key] !== n)
      throw Error('有多条冲突的限制，请只保留一条')
    result[key] = n
  }
  const notes = text
    .replace(pattern, '')
    .replace(/^[，。；、\s]+|[，。；、\s]+$/g, '')
    .trim()
  return { result, notes }
}
export const limits = (text: string) => parseRequirements(text).result
export function makeInput(mode: ModeVersion, text: string, source: string, request: string) {
  return reviewSource.parse({ mode, rows: parseRows(text, mode.rules), source, request })
}
export function localEdit(text: string, current?: ModeRules): ModeRules | null {
  if (/[？?]|^(假如|如果|不要|别|能否|是否|为什么|怎么|如何)/.test(text)) return null
  if (!current) {
    if (
      text === '创建供应商比选' ||
      /^创建[「『“]供应商比选[」』”](?:，比较报价和交期，用散点图标出入围厂家，最后生成比选报告)?[。]?$/.test(
        text,
      )
    )
      return template('quote')
    if (text === '创建试戴反馈复盘') return template('fit')
    const m = /^创建[「『“]([^」』”]+)[」』”](?:，按类别分组)?(?:，导出(.+))?$/.exec(text)
    if (m && !m[1].includes('比选'))
      return modeRules.parse({
        ...template('review'),
        name: m[1],
        group: text.includes('按类别分组'),
        output: m[2] || '行动清单',
      })
    return null
  }
  const r = structuredClone(current)
  const field = /^新增字段[「『“]([^」』”]+)[」』”](?:[，, ]*(必填|选填))?$/.exec(text)
  const requirement = /^(.+?)(?:改成|改为|设为)?(选填|必填)$/.exec(text.replace(/^交付前/, ''))
  if (field) r.fields.push({ name: field[1], required: field[2] === '必填' })
  else if (requirement) {
    const f = r.fields.find((f) => f.name === requirement[1])
    if (!f) throw Error('找不到字段「' + requirement[1] + '」，请使用完整字段名')
    f.required = requirement[2] === '必填'
  } else if (text.startsWith('改名为')) r.name = text.slice(3).trim()
  else if (text.startsWith('输出改为')) r.output = text.slice(4).trim()
  else if (r.kind === 'review' && ['按类别分组', '取消分组'].includes(text))
    r.group = text === '按类别分组'
  else if (
    r.kind === 'quote' &&
    /^(交期优先|低价优先|单价优先)(?:，(最多|预算|交期|单价)\s*[\d.]+\s*[天元])?$/.test(text)
  ) {
    r.priority = text.startsWith('交期') ? 'days' : 'price'
    Object.assign(r, limits(text))
  } else return null
  const parsed = modeRules.safeParse(r)
  if (!parsed.success) throw Error('名称、字段重复或超出范围，请核对后再试')
  return parsed.data
}
