import source0 from './paper-reader/SKILL.md?raw'
import source1 from './code-review/SKILL.md?raw'
import source2 from './tech-writer/SKILL.md?raw'
import source3 from './sheet-analyst/SKILL.md?raw'
import source4 from './web-qa/SKILL.md?raw'
import source5 from './meeting-brief/SKILL.md?raw'

export const skillCatalog = [
  {
    skillId: 'paper-reader',
    label: '论文精读',
    description: '提炼论文贡献，复核实验、引用和局限。',
    tools: '论文原文或用户提供的摘录',
    version: 1,
    markdown: source0.trim(),
  },
  {
    skillId: 'code-review',
    label: '代码审查',
    description: '检查代码变更、回归风险和测试缺口。',
    tools: '差异与源码只读访问',
    version: 1,
    markdown: source1.trim(),
  },
  {
    skillId: 'tech-writer',
    label: '技术写作',
    description: '根据源码与示例整理教程、接口文档和迁移说明。',
    tools: '参考文档或源码',
    version: 1,
    markdown: source2.trim(),
  },
  {
    skillId: 'sheet-analyst',
    label: '表格分析',
    description: '分析 CSV 和表格中的分布、异常与趋势。',
    tools: '可读取的表格数据',
    version: 1,
    markdown: source3.trim(),
  },
  {
    skillId: 'web-qa',
    label: '网页验收',
    description: '把网页交互需求转成可复现的浏览器测试。',
    tools: '如需实测，需用户授权的浏览器',
    version: 1,
    markdown: source4.trim(),
  },
  {
    skillId: 'meeting-brief',
    label: '会议纪要',
    description: '整理会议决定、责任人、期限和待确认事项。',
    tools: '会议记录或转写文本',
    version: 1,
    markdown: source5.trim(),
  },
]
