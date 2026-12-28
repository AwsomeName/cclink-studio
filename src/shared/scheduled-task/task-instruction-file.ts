import { renderDiaryTemplate, defaultDiaryTemplate } from '../personal-diary-source'
import type { ScheduledTaskDefinition, ScheduledTaskDefinitionSource } from './scheduled-task-types'

/**
 * What a task asks the AI to do lives in an ordinary Markdown file the user and the Agent can edit.
 * The task's JSON keeps the machine settings and holds one fixed sentence naming that file, so the
 * stored format is unchanged and an older Studio still finds (and can read) the file.
 */
export const TASK_INSTRUCTION_DIRECTORY = '定时任务'
/** Tasks kept on this computer: excluded from Git and from every sync. */
export const LOCAL_TASK_INSTRUCTION_DIRECTORY = `${TASK_INSTRUCTION_DIRECTORY}/本机`

const POINTER_PATTERN = /^读取「(定时任务\/(?:本机\/)?[^/\\「」\0]+\.md)」，按其中的要求执行。$/

export const isLocalTaskInstructionPath = (path: string): boolean =>
  path.startsWith(`${LOCAL_TASK_INSTRUCTION_DIRECTORY}/`)

export const taskInstructionPointer = (path: string): string =>
  `读取「${path}」，按其中的要求执行。`

/** The instruction file a stored instruction names, or null when the text is stored inline. */
export function parseTaskInstructionPointer(instruction: string): string | null {
  return POINTER_PATTERN.exec(instruction.trim())?.[1] ?? null
}

/** Preserve legacy inline instructions on load and save, independently of the archived file. */
export const isLongtermInstruction = (instruction: string): boolean =>
  /^这是 CCLink Studio 周期值守「[^\n]*」（任务文件 [^\n]+\.longterm\.md）。/.test(instruction)

/** Deterministic, so two computers upgrading the same task produce the same file. */
export function taskInstructionPath(
  title: string,
  source: ScheduledTaskDefinitionSource,
  suffix = '',
): string {
  const name =
    title
      .replace(/[\u0000-\u001f\\/:*?"<>|「」]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[. ]+/, '')
      .slice(0, 60)
      .replace(/[. ]+$/, '') || '未命名任务'
  const directory =
    source === 'local' ? LOCAL_TASK_INSTRUCTION_DIRECTORY : TASK_INSTRUCTION_DIRECTORY
  const stem = name + suffix
  const safeStem = /\.(work|longterm)$/i.test(stem) ? stem + ' - 指令' : stem
  return `${directory}/${safeStem}.md`
}

/** The built-in daily draft shape: daily schedule writing the dated diary file for the day. */
export function isDailyDiaryDraft(
  definition: Pick<ScheduledTaskDefinition, 'schedule' | 'outputPolicy'>,
): boolean {
  return (
    definition.schedule.kind === 'daily' &&
    ['{monthDay}_{weekday}.md', '{monthDay}-{weekday}.md'].includes(
      definition.outputPolicy.fileNameTemplate,
    ) &&
    /\{year\}\/\{month\}$/.test(definition.outputPolicy.directory)
  )
}

const DIVIDER = /(?:^|\n[ \t]*\n)[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*(?:\n|$)/

/** 每日起草: the request above the first divider line, the diary's own template below it. */
export function splitDiaryInstruction(instruction: string): {
  request: string
  template: string | null
} {
  const text = instruction.replace(/\r\n/g, '\n')
  const match = DIVIDER.exec(text)
  if (!match) return { request: text.trim(), template: null }
  const template = text.slice(match.index + match[0].length).trim()
  return { request: text.slice(0, match.index).trim(), template: template || null }
}

export const dailyDraftRequest = (directory: string): string =>
  [
    `读取 ${directory} 中昨天的日记和本周计划，为今天起草日记。`,
    '',
    '- 昨日总结只依据昨天的日记。',
    '- 今日待做用 - [ ] 任务清单，结合本周计划和昨天未完成的事项。',
    '- 今日打卡用表格，列为 时间 | 事项 | 详细记录，暂无内容时只保留表头。',
    '- 没有依据的空白项留空，正文里的未知事实写“待核实”，不要编造。',
    '',
    '分隔线以下是日记模板，每天的日记照它的结构写，固定文字原样保留。',
  ].join('\n')

/** The wording Studio wrote before the template moved into the task file. */
export const previousDailyDraftInstruction = (directory: string): string =>
  `读取 ${directory} 中昨天的日记、本周计划和「模板/日记模板.md」（如有），为今天起草日记。` +
  '顶部一级标题为“YYYY-MM-DD 周X”，然后依次写四个二级章节：「昨日总结」「今日待做」「强调事项」「今日打卡」。' +
  '昨日总结只依据昨天日记；今日待做用 - [ ] 任务清单，结合本周计划和昨天未完成事项；' +
  '今日打卡用表格，列为 时间 | 事项 | 详细记录，暂无内容时只保留表头。未知事实写“待核实”，不要编造。'

export const dailyDraftDirectory = (
  definition: Pick<ScheduledTaskDefinition, 'outputPolicy'>,
): string => definition.outputPolicy.directory.replace(/\/\{year\}\/\{month\}$/, '')

/** Joins the request and the diary template, keeping whatever the user had already written. */
export function composeDiaryInstruction(
  instruction: string,
  directory: string,
  existingTemplate: string | null,
): string {
  const { request, template } = splitDiaryInstruction(instruction)
  const standard = request === previousDailyDraftInstruction(directory)
  const builtIn = !template || template === defaultDiaryTemplate.trim()
  const body = (builtIn ? existingTemplate?.trim() : null) || template
  // A request the user wrote may set its own structure; only Studio's wording gets the default one.
  if (!body && !standard) return request
  const kept = standard ? dailyDraftRequest(directory) : request
  return `${kept}\n\n---\n\n${(body || defaultDiaryTemplate).trim()}`
}

/** A blank day from the task's template, identical wherever it is computed. */
export function renderBlankDiary(
  template: string | null,
  date: { year: string; month: string; day: string; weekday: string },
): string {
  return renderDiaryTemplate(template ?? defaultDiaryTemplate, date)
}

/**
 * Instructions whose confirmation still stands after the text moved into a file: the same text
 * inline and, for the daily draft, the text from before its template was merged in.
 */
export function inlineInstructionEquivalents(definition: ScheduledTaskDefinition): string[] {
  if (!isDailyDiaryDraft(definition)) return [definition.instruction]
  const directory = dailyDraftDirectory(definition)
  return [
    definition.instruction,
    splitDiaryInstruction(definition.instruction).request,
    previousDailyDraftInstruction(directory),
  ]
}
