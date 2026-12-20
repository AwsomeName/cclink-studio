import { hasV2Header } from '@shared/project-home-v2'
import { parseStudioHome } from './studio-home-document'

// AI returns the existing bounded prose-only draft. Assign IDs here, never
// ask a model to certify releases, approve tests, or infer a registry binding.
export function createHomeDraft(name: string, raw?: string) {
  if (raw && hasV2Header(raw)) return raw
  const draft = raw ? parseStudioHome(raw) : undefined
  const title = draft?.title || name.replace(/[\r\n]/g, ' ')
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90)
  const key = /^[a-z]/.test(slug) ? slug : 'project-' + crypto.randomUUID().slice(0, 8)
  const updated = new Date().toLocaleDateString('sv-SE')
  const tasks =
    draft?.groups
      .get('项目待办')
      ?.map((t) => t.text.replaceAll('|', '｜'))
      .filter(Boolean) ?? []
  const sources =
    draft?.groups
      .get('常用资料')
      ?.flatMap((t) => t.links.map((l) => '- [' + l.label + '](' + l.target + ')')) ?? []
  const plans = draft?.stages.flatMap((p) => [
    '### 待排期 · ' + p.name,
    '',
    ...p.work.map((t) => '- ' + t),
    '',
    '**验收** ' + (p.acceptance || '待补充。'),
    '',
  ]) ?? [
    '### 待排期 · 第一阶段 · 当前',
    '',
    '- 填写要完成的工作',
    '',
    '**验收** 写下如何核对结果。',
    '',
  ]
  return [
    '---',
    'schema: studio-home/v2',
    'project: ' + key,
    'updated: ' + updated,
    '---',
    '',
    '# ' + title,
    '',
    draft?.summary || '在这里写项目简介。',
    '',
    '## 项目概览',
    '',
    ...(draft ? ['- 排期说明：AI 建议，待确认。'] : ['- 当前重点：填写当前要解决的问题。']),
    ...(tasks.length ? ['- 精选：' + tasks.map((_, i) => 'W' + (i + 1)).join(' ')] : []),
    '',
    '## 研发进度',
    '',
    '| ID | 工作项 | 类别 | 优先级 | 状态 | 下一步 | 依据 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...tasks.map(
      (t, i) => '| W' + (i + 1) + ' | ' + t + ' | 工作 | P2 | 待核实 | 核对目标与验收依据 | — |',
    ),
    '',
    '## 功能清单',
    '',
    '## 研发动态',
    '',
    '## 技术架构',
    '',
    '## 质量与风险',
    '',
    '## 未来规划',
    '',
    ...plans,
    '## 知识与决策',
    '',
    '### 常用资料',
    '',
    ...sources,
    '',
    '### 项目约定',
    '',
    ...(draft?.groups.get('项目约定') ?? []).map((t) => '- ' + t.text),
    '',
    '### 快捷入口',
    '',
  ].join('\n')
}
