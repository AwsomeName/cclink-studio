import { describe, expect, it } from 'vitest'
import { Schema } from '@tiptap/pm/model'
import { analyzeEditableMarkdown } from '../markdown/markdown-codec'
import { buildMarkdownRecordDateDecorations } from '../markdown/markdown-record-dates'
import {
  appendRecordToPlanMarkdown,
  buildInitialLongTermPlanContent,
  isValidCalendarDate,
  parseLongTermPlanCardSummary,
  parseRecordItemHeader,
  scanMarkdownRecordDates,
  sortLongTermPlanEntries,
  validateLongTermPlanName,
} from '../space-views/diary-long-term-plan'

describe('isValidCalendarDate', () => {
  it('accepts real Gregorian YYYY-MM-DD dates including leap days', () => {
    expect(isValidCalendarDate('2026-09-16')).toBe(true)
    expect(isValidCalendarDate('2026-12-13')).toBe(true)
    expect(isValidCalendarDate('2024-02-29')).toBe(true)
  })

  it('rejects impossible calendar dates and loose formats', () => {
    expect(isValidCalendarDate('2026-02-30')).toBe(false)
    expect(isValidCalendarDate('2026-02-29')).toBe(false)
    expect(isValidCalendarDate('2026-04-31')).toBe(false)
    expect(isValidCalendarDate('2026-13-01')).toBe(false)
    expect(isValidCalendarDate('2026-00-10')).toBe(false)
    expect(isValidCalendarDate('2026-9-6')).toBe(false)
    expect(isValidCalendarDate('2026/09/16')).toBe(false)
  })
})

describe('validateLongTermPlanName & sortLongTermPlanEntries', () => {
  it('normalizes valid names and strips optional .md suffix', () => {
    expect(validateLongTermPlanName('  商业计划  ')).toBe('商业计划.md')
    expect(validateLongTermPlanName('商业计划.MD')).toBe('商业计划.md')
  })

  it('rejects empty, dot-prefixed, path-separator, illegal-char, and duplicate names', () => {
    expect(() => validateLongTermPlanName('   ')).toThrow('请输入长期计划名称')
    expect(() => validateLongTermPlanName('.hidden')).toThrow('不能以点开头')
    expect(() => validateLongTermPlanName('..')).toThrow('不能以点开头')
    expect(() => validateLongTermPlanName('a/b')).toThrow('不支持的字符')
    expect(() => validateLongTermPlanName('a\\b')).toThrow('不支持的字符')
    expect(() => validateLongTermPlanName('a:b')).toThrow('不支持的字符')
    expect(() => validateLongTermPlanName('商业计划', ['工作计划.md', '商业计划.md'])).toThrow(
      '已存在同名长期计划',
    )
    expect(() => validateLongTermPlanName('plan', ['Plan.md'])).toThrow('已存在同名长期计划')
    // Renaming to the same file name is allowed; colliding with another file is rejected.
    expect(
      validateLongTermPlanName('商业计划', ['工作计划.md', '商业计划.md'], '商业计划.md'),
    ).toBe('商业计划.md')
    expect(() =>
      validateLongTermPlanName('工作计划', ['工作计划.md', '商业计划.md'], '商业计划.md'),
    ).toThrow('已存在同名长期计划')
  })

  it('sorts plan entries by zh-CN localeCompare matching mockup order', () => {
    const entries = [
      { name: '职业计划.md' },
      { name: '商业计划.md' },
      { name: '工作计划.md' },
      { name: '人生计划.md' },
      { name: '健康与家庭.md' },
    ]
    expect(sortLongTermPlanEntries(entries).map((e) => e.name)).toEqual([
      '工作计划.md',
      '健康与家庭.md',
      '人生计划.md',
      '商业计划.md',
      '职业计划.md',
    ])
  })
})

describe('parseRecordItemHeader & scanMarkdownRecordDates', () => {
  it('recognizes -, *, and + list markers with valid dates and rejects invalid dates', () => {
    expect(parseRecordItemHeader('- 2026-12-13 定价拍板')).toEqual({
      marker: '-',
      date: '2026-12-13',
      rest: '定价拍板',
      dateOffset: 2,
    })
    expect(parseRecordItemHeader('* 2026-10-19 退掉低质群')).toMatchObject({
      marker: '*',
      date: '2026-10-19',
      rest: '退掉低质群',
    })
    expect(parseRecordItemHeader('  +   2026-09-16   推掉外包  ')).toEqual({
      marker: '+',
      date: '2026-09-16',
      rest: '推掉外包',
      dateOffset: 6,
    })
    expect(parseRecordItemHeader('- 2026-02-30 不存在的日子')).toBeNull()
    expect(parseRecordItemHeader('---')).toBeNull()
  })

  it('skips fenced code blocks and computes exact offsets across LF and CRLF', () => {
    const doc = [
      '# 商业计划',
      '```markdown',
      '- 2026-09-01 围栏里的假记录',
      '```',
      '## 记录',
      '- 2026-09-16 真记录一',
      '* 2026-02-30 假日期',
      '+ 2026-12-13 真记录二',
    ].join('\r\n')

    const matches = scanMarkdownRecordDates(doc)
    expect(matches.map((m) => m.date)).toEqual(['2026-09-16', '2026-12-13'])
    for (const match of matches) {
      expect(doc.slice(match.from, match.to)).toBe(match.date)
    }
  })
})

describe('parseLongTermPlanCardSummary', () => {
  it('parses standard three sections with CRLF, heading spaces, code fences, and multi-line records', () => {
    const markdown = [
      '  #  商业计划  ',
      '',
      '```md',
      '## 计划',
      '- 代码块里的假计划',
      '- 2026-01-01 代码块里的假记录',
      '```',
      '',
      '  ##   计划   ',
      '- 聚焦单人可维护的桌面截图归档工具「拾图」，首年目标 600 位年付用户（约 5.5 万元）。',
      '* 四季度起停接定制外包，只留老客户每季度半天巡检，每周保住 25 小时整块研发时间。',
      '+ 坚持本地存储加系统原生 OCR 架构。',
      '',
      '## 正在做的事  ',
      '- [x] 完成首批 38 位内测用户两周留存统计',
      '* [ ] 下周三上线微信与支付宝收款页',
      '+ [ ] 修完 Windows 双屏 150% 缩放截图偏移问题',
      '- [ ] 第三件未勾事项不进前两条',
      '',
      '## 记录 ',
      '- 2026-09-16 推掉城南教培机构的 4.5 万定制外包单。',
      '* 2026-02-30 无效日期不算记录',
      '* 2026-12-03 内测满 38 人后关闭公开报名，先把高分屏截图模糊修完再放量。',
      '  - 子要点 A：Windows 150% 缩放修完',
      '  - 子要点 B：复测通过后再开注册',
      '+ 2026-12-13 正式版定在年付 98 元、取消月付档。',
      '  补充第二行仍属于同一条记录。',
      '',
      '*起草来源：手写*',
    ].join('\r\n')

    const summary = parseLongTermPlanCardSummary(markdown)
    expect(summary.isEmpty).toBe(false)
    expect(summary.allDoingCompleted).toBe(false)
    expect(summary.planLines).toEqual([
      '聚焦单人可维护的桌面截图归档工具「拾图」，首年目标 600 位年付用户（约 5.5 万元）。',
      '四季度起停接定制外包，只留老客户每季度半天巡检，每周保住 25 小时整块研发时间。',
    ])
    expect(summary.doingItems).toEqual([
      { text: '下周三上线微信与支付宝收款页', checkbox: true },
      { text: '修完 Windows 双屏 150% 缩放截图偏移问题', checkbox: true },
    ])
    // Last 2 valid entries of ## 记录, newest-added on top!
    expect(summary.records).toEqual([
      { date: '2026-12-13', snippet: '正式版定在年付 98 元、取消月付档。' },
      {
        date: '2026-12-03',
        snippet: '内测满 38 人后关闭公开报名，先把高分屏截图模糊修完再放量。',
      },
    ])
  })

  it('hides 正在做 when all task checkboxes are checked, and falls back to plain items when no checkboxes exist', () => {
    const allChecked = [
      '# 职业计划',
      '## 计划',
      '- 深耕端侧音视频系统工程',
      '## 正在做的事',
      '- [x] 已完成事项一',
      '- [X] 已完成事项二',
      '## 记录',
    ].join('\n')
    const allCheckedWithPlan = parseLongTermPlanCardSummary(allChecked)
    expect(allCheckedWithPlan.doingItems).toEqual([])
    expect(allCheckedWithPlan.allDoingCompleted).toBe(false)
    expect(allCheckedWithPlan.planLines).toEqual(['深耕端侧音视频系统工程'])

    const noCheckbox = [
      '# 职业计划',
      '## 正在做的事',
      '- 跟进环形缓冲基准测试',
      '- 整理第二篇调优长文',
      '- 第三项不显示',
    ].join('\n')
    expect(parseLongTermPlanCardSummary(noCheckbox).doingItems).toEqual([
      { text: '跟进环形缓冲基准测试', checkbox: false },
      { text: '整理第二篇调优长文', checkbox: false },
    ])
  })

  it('falls back to up to 2 body prose lines when ## 记录 has non-dated text and other sections are empty', () => {
    const proseOnlyInRecords = [
      '# 阅读笔记',
      '',
      '## 计划',
      '',
      '## 正在做的事',
      '',
      '## 记录',
      '',
      '第一段没有写日期的随手记录',
      '第二段补充观察',
      '第三段不应超出前两行上限',
    ].join('\n')

    const summary = parseLongTermPlanCardSummary(proseOnlyInRecords)
    expect(summary.isEmpty).toBe(false)
    expect(summary.allDoingCompleted).toBe(false)
    expect(summary.planLines).toEqual(['第一段没有写日期的随手记录', '第二段补充观察'])
    expect(summary.doingItems).toEqual([])
    expect(summary.records).toEqual([])
  })

  it('marks allDoingCompleted when all tasks are checked and no other prose exists', () => {
    const onlyCheckedTasks = [
      '# 阶段收尾',
      '',
      '## 计划',
      '',
      '## 正在做的事',
      '- [x] 完成首轮内测回访',
      '- [X] 冻结正式版定价方案',
      '',
      '## 记录',
    ].join('\n')

    const summary = parseLongTermPlanCardSummary(onlyCheckedTasks)
    expect(summary.isEmpty).toBe(false)
    expect(summary.allDoingCompleted).toBe(true)
    expect(summary.planLines).toEqual([])
    expect(summary.doingItems).toEqual([])
    expect(summary.records).toEqual([])
  })

  it('supports free-form files (first 4 body lines + last 2 valid records) and ignores legacy draft-source footers', () => {
    const freeform = [
      '# 人生计划',
      '',
      '家庭现金储备始终维持在 18 个月日常开销以上',
      '每年五月带父母做一次全面体检',
      '工作日 23:45 前熄灯，每周三次 5 公里慢跑',
      '买超过两千块的大件前先搁置两周',
      '第五行不进卡片摘要',
      '- 2026-10-01 国庆陪家人短途出游五天',
      '- 2026-12-01 完成年度体检复查',
      '',
      '*起草来源：手写*',
    ].join('\n')

    const summary = parseLongTermPlanCardSummary(freeform)
    expect(summary.allDoingCompleted).toBe(false)
    expect(summary.planLines).toEqual([
      '家庭现金储备始终维持在 18 个月日常开销以上',
      '每年五月带父母做一次全面体检',
      '工作日 23:45 前熄灯，每周三次 5 公里慢跑',
      '买超过两千块的大件前先搁置两周',
    ])
    expect(summary.records).toEqual([
      { date: '2026-12-01', snippet: '完成年度体检复查' },
      { date: '2026-10-01', snippet: '国庆陪家人短途出游五天' },
    ])

    // Legacy file with only `# 标题` and `*起草来源：手写*` must be treated as empty!
    const legacyBlank = '# 旧长期计划\n\n\n*起草来源：手写*\n'
    expect(parseLongTermPlanCardSummary(legacyBlank).isEmpty).toBe(true)
    const initialBlank = buildInitialLongTermPlanContent('健康与家庭')
    expect(parseLongTermPlanCardSummary(initialBlank).isEmpty).toBe(true)
  })

  it('displays code block lines (without ``` fence lines) when a plan has only code body, while prioritizing ordinary prose when present', () => {
    const codeOnlyStandard = [
      '# 工程计划',
      '',
      '## 计划',
      '```ts',
      'const targetRttMs = 45',
      'const maxMemoryMb = 128',
      'const fallback = true',
      '```',
      '',
      '## 正在做的事',
      '',
      '## 记录',
    ].join('\n')
    const standardSummary = parseLongTermPlanCardSummary(codeOnlyStandard)
    expect(standardSummary.isEmpty).toBe(false)
    expect(standardSummary.planLines).toEqual(['const targetRttMs = 45', 'const maxMemoryMb = 128'])

    const codeOnlyFreeform = [
      '# 脚本备忘',
      '',
      '```bash',
      'pnpm typecheck',
      'pnpm test',
      '```',
    ].join('\n')
    const freeformSummary = parseLongTermPlanCardSummary(codeOnlyFreeform)
    expect(freeformSummary.isEmpty).toBe(false)
    expect(freeformSummary.planLines).toEqual(['pnpm typecheck', 'pnpm test'])

    const proseAndCode = [
      '# 混合计划',
      '',
      '先把跨平台音频链路跑通',
      '```bash',
      'pnpm build',
      '```',
    ].join('\n')
    expect(parseLongTermPlanCardSummary(proseAndCode).planLines).toEqual(['先把跨平台音频链路跑通'])
  })
})

describe('appendRecordToPlanMarkdown', () => {
  it('preserves CRLF, trailing newline policy, and chapters after ## 记录', () => {
    const original = [
      '# 商业计划',
      '',
      '## 计划',
      '- 聚焦拾图',
      '',
      '## 记录',
      '- 2026-12-03 内测满 38 人',
      '',
      '## 附录',
      '保留的附录说明',
    ].join('\r\n')

    const updated = appendRecordToPlanMarkdown(original, '2026-12-13', '正式版定在年付 98 元。')
    expect(updated).toBe(
      [
        '# 商业计划',
        '',
        '## 计划',
        '- 聚焦拾图',
        '',
        '## 记录',
        '- 2026-12-03 内测满 38 人',
        '- 2026-12-13 正式版定在年付 98 元。',
        '',
        '## 附录',
        '保留的附录说明',
      ].join('\r\n'),
    )
  })

  it('appends ## 记录 at the end when missing without burying legacy *起草来源* footer', () => {
    const freeformLegacy = '# 人生计划\n\n保持 18 个月现金储备。\n\n*起草来源：手写*\n'
    const updated = appendRecordToPlanMarkdown(freeformLegacy, '2026-09-16', '结清旧外包尾款。')
    expect(updated).toBe(
      '# 人生计划\n\n保持 18 个月现金储备。\n\n## 记录\n\n- 2026-09-16 结清旧外包尾款。\n\n*起草来源：手写*\n',
    )
  })

  it('indents multi-line selections with headings, lists, and code fences into a single safe list item', () => {
    const complexSelection = [
      '### 定价与发布核对',
      '- 年付 98 元',
      '- 老用户早鸟 68 元',
      '```ts',
      'const price = 98',
      '```',
    ].join('\n')

    const initial = buildInitialLongTermPlanContent('商业计划')
    const updated = appendRecordToPlanMarkdown(initial, '2026-12-13', complexSelection)

    // MarkdownEditor preflight analysis must remain safeToEdit & safeToSave.
    const analysis = analyzeEditableMarkdown(updated)
    expect(analysis.safeToEdit).toBe(true)
    expect(analysis.safeToSave).toBe(true)

    // Summary parser must count the entire multi-block record as ONE single record entry.
    const summary = parseLongTermPlanCardSummary(updated)
    expect(summary.records).toEqual([{ date: '2026-12-13', snippet: '定价与发布核对' }])
  })

  it('closes unclosed code fences in partial selections so subsequent sections cannot break', () => {
    const unclosedFence = '```ts\nconst half = true'
    const base = '# 工作计划\n\n## 记录\n\n- 2026-11-26 第一条\n\n## 备注\n\n后续章节\n'
    const updated = appendRecordToPlanMarkdown(base, '2026-12-11', unclosedFence)
    const analysis = analyzeEditableMarkdown(updated)
    expect(analysis.safeToEdit).toBe(true)
    expect(updated).toContain('## 备注\n\n后续章节\n')
  })

  it('ends ## 记录 before a top-level H1 heading as well as H2, matching card parsing', () => {
    const source = [
      '# 商业计划',
      '',
      '   ## 记录',
      '- 2026-12-01 首条记录',
      '',
      ' # 附录一：历史背景',
      '- 2026-11-01 附录里的日期不应归入记录节',
    ].join('\n')

    const summary = parseLongTermPlanCardSummary(source)
    expect(summary.records).toEqual([{ date: '2026-12-01', snippet: '首条记录' }])

    const updated = appendRecordToPlanMarkdown(source, '2026-12-13', '新增记录')
    expect(updated).toBe(
      [
        '# 商业计划',
        '',
        '   ## 记录',
        '- 2026-12-01 首条记录',
        '- 2026-12-13 新增记录',
        '',
        ' # 附录一：历史背景',
        '- 2026-11-01 附录里的日期不应归入记录节',
      ].join('\n'),
    )
  })

  it('shows escaped punctuation on cards as the reader sees it', () => {
    const summary = parseLongTermPlanCardSummary(
      ['# 计划', '## 记录', '- 2026-12-01 \\*星号\\* 与 \\[样例\\](ghost.md)'].join('\n'),
    )
    expect(summary.records).toEqual([{ date: '2026-12-01', snippet: '*星号* 与 [样例](ghost.md)' }])
  })

  it.each([
    ['`[示例](./code.md) **原样**` 说明', '[示例](./code.md) **原样** 说明'],
    ['1. 决定暂缓', '1. 决定暂缓'],
    ['1\\. 决定暂缓', '1. 决定暂缓'],
    ['# 5 号方案', '# 5 号方案'],
    ['字面 &amp;amp; 与 &lt;tag&gt;', '字面 &amp; 与 <tag>'],
    ['第一段 &amp; 甲', '第一段 & 甲'],
    ['``a`b`` 与 \\`不是代码\\`', 'a`b 与 `不是代码`'],
    ['`&amp;` 与 [文档 `x`](a.md)、**重点**', '&amp; 与 文档 x、重点'],
    ['参见 [文档](notes/phase(2).md) 后继续', '参见 文档 后继续'],
    ['[a](<x y(1).md>)', 'a'],
    ['[a](b.md "t")', 'a'],
    ['![图](notes/pic(1).png "t") 与 ![b](<x y(1).png>)', '图 与 b'],
    ['*斜体*', '斜体'],
    ['_斜体_', '斜体'],
    ['***粗斜***', '粗斜'],
    ['*斜体*、_斜体_、***粗斜***', '斜体、斜体、粗斜'],
    ['3 * 4 * 5', '3 * 4 * 5'],
    ['v1_2_3', 'v1_2_3'],
    ['a*b*c', 'abc'],
    ['~~已取消~~', '~~已取消~~'],
    ['[a](x((1)).md) 与 &#38; 与 &copy;', 'a 与 & 与 ©'],
    ['<https://example.com/a_b_c>', 'https://example.com/a_b_c'],
    ['留空 [待定] 与 <内测版>', '留空 [待定] 与 <内测版>'],
    ['草图 <img src="a.png" alt="收款页" width="280">', '草图 收款页'],
  ])('keeps the meaning of the record %s on its card', (rest, shown) => {
    const summary = parseLongTermPlanCardSummary(
      ['# 计划', '## 正在做的事', `- [ ] ${rest}`, '## 记录', `- 2026-12-01 ${rest}`].join('\n'),
    )
    expect(summary.records).toEqual([{ date: '2026-12-01', snippet: shown }])
    expect(summary.doingItems).toEqual([{ text: shown, checkbox: true }])
  })

  it('handles Setext H1/H2 headings consistently in card parsing and record appending', () => {
    const source = [
      '商业计划',
      '========',
      '',
      '记录',
      '----',
      '- 2026-12-01 Setext 记录条目',
      '',
      '附录章节',
      '========',
      '- 2026-10-10 附录日期不进记录节',
    ].join('\n')

    const summary = parseLongTermPlanCardSummary(source)
    expect(summary.records).toEqual([{ date: '2026-12-01', snippet: 'Setext 记录条目' }])

    const updated = appendRecordToPlanMarkdown(source, '2026-12-13', '落在附录章节之前')
    expect(updated).toBe(
      [
        '商业计划',
        '========',
        '',
        '记录',
        '----',
        '- 2026-12-01 Setext 记录条目',
        '- 2026-12-13 落在附录章节之前',
        '',
        '附录章节',
        '========',
        '- 2026-10-10 附录日期不进记录节',
      ].join('\n'),
    )
  })

  it('does not treat ## 记录 or headings indented inside a record list item as section boundaries', () => {
    const firstPass = appendRecordToPlanMarkdown(
      '# 工作计划\n\n## 记录\n\n## 附录\n保留文字\n',
      '2026-12-10',
      '## 记录\n列表项内部带二级标题的多行内容',
    )
    const secondPass = appendRecordToPlanMarkdown(firstPass, '2026-12-13', '紧跟在上一条记录之后')

    expect(secondPass).toBe(
      [
        '# 工作计划',
        '',
        '## 记录',
        '',
        '- 2026-12-10',
        '',
        '  ## 记录',
        '  列表项内部带二级标题的多行内容',
        '- 2026-12-13 紧跟在上一条记录之后',
        '',
        '## 附录',
        '保留文字',
        '',
      ].join('\n'),
    )

    const summary = parseLongTermPlanCardSummary(secondPass)
    expect(summary.records).toEqual([
      { date: '2026-12-13', snippet: '紧跟在上一条记录之后' },
      { date: '2026-12-10', snippet: '记录' },
    ])
  })

  it('creates a real ## 记录 section at the end when ## 记录 only exists inside fenced or 4-space/Tab indented code', () => {
    const onlyCodeHasRecordsHeading = [
      '# 技术路线',
      '',
      '## 计划',
      '保持架构精简。',
      '',
      '```markdown',
      '## 记录',
      '- 2026-01-01 围栏代码里的示例',
      '```',
      '',
      '    ## 记录',
      '    - 2026-01-02 四空格缩进代码里的示例',
      '',
      '\t## 记录',
      '\t- 2026-01-03 Tab 缩进代码里的示例',
      '',
    ].join('\n')

    const summaryBefore = parseLongTermPlanCardSummary(onlyCodeHasRecordsHeading)
    expect(summaryBefore.records).toEqual([])

    const updated = appendRecordToPlanMarkdown(
      onlyCodeHasRecordsHeading,
      '2026-12-13',
      '真正的首条记录',
    )
    expect(updated.endsWith('\n## 记录\n\n- 2026-12-13 真正的首条记录\n')).toBe(true)

    const summaryAfter = parseLongTermPlanCardSummary(updated)
    expect(summaryAfter.records).toEqual([{ date: '2026-12-13', snippet: '真正的首条记录' }])
  })
})

describe('buildMarkdownRecordDateDecorations', () => {
  const testSchema = new Schema({
    nodes: {
      doc: { content: 'block+' },
      paragraph: { group: 'block', content: 'inline*' },
      bulletList: { group: 'block', content: 'listItem+' },
      listItem: { content: 'block+' },
      text: { group: 'inline' },
    },
    marks: {
      italic: {},
    },
  })

  it('decorates only valid leading dates in bullet items and hides trailing legacy draft-source node', () => {
    const doc = testSchema.node('doc', null, [
      testSchema.node('bulletList', null, [
        testSchema.node('listItem', null, [
          testSchema.node('paragraph', null, [testSchema.text('2026-09-16 推掉外包单')]),
        ]),
        testSchema.node('listItem', null, [
          testSchema.node('paragraph', null, [testSchema.text('2026-02-30 假日期不装饰')]),
        ]),
      ]),
      testSchema.node('paragraph', null, [
        testSchema.text('起草来源：手写', [testSchema.marks.italic.create()]),
      ]),
    ])

    const decoSet = buildMarkdownRecordDateDecorations(doc)
    const all = decoSet.find()
    expect(all).toHaveLength(2)

    const inlineDeco = all.find(
      (d) => d.from !== d.to && doc.textBetween(d.from, d.to) === '2026-09-16',
    )
    expect(inlineDeco).toBeDefined()
    expect(inlineDeco!.to - inlineDeco!.from).toBe(10)

    const legacyNodeDeco = all.find((d) => doc.textBetween(d.from, d.to) === '起草来源：手写')
    expect(legacyNodeDeco).toBeDefined()
  })
})
