import { parsePeriod, triggerLabel, type RoundRecord } from './project-period'
import { codeInput, codePaths, type CodeSpec, type CodeAttempt } from './project-code'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProjectAffairSnapshot } from '../../shared/work-task/project-affair'
import type { ProjectAffairFiles } from './project-affair-files'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { instructions, type Candidate, type ResearchInput } from './project-research'

export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export interface Checkpoint {
  round?: RoundRecord
  scope: string
  sourceNames: string[]
  snapshot: string
  step: number
  attempt: number
  stalls: number
  passed: number[]
  feedback: string
  change?: CodeAttempt
  awaitingReview?: boolean
  reviewed?: boolean
  phase: 'approval' | 'applying' | 'execute' | 'review' | 'pause' | 'decision' | 'done'
  message: string
  candidate?: Candidate
  previous?: Candidate
  reviews: number
  output?: { key: string; hash: string }
}
interface Receipt {
  prefix: string
  hash: string
}
export interface Loaded extends ResearchInput {
  schedule?: ReturnType<typeof parsePeriod>
  code?: CodeSpec
  scope: string
  revision: string
  receipt: Receipt | null
  added?: string[]
  state?: Checkpoint
  report?: string
}
function identity(root: string, id: string) {
  const directory = workspaceDirectoryIdentity(root, { allowAlias: true })
  if (!directory) throw Error('原项目已移动')
  return digest(JSON.stringify([directory, root, id]))
}
export function progress(state: Checkpoint, total: number) {
  const label = {
    approval: '待审阅',
    applying: '核对合入结果',
    execute: '执行中',
    review: '独立验收中',
    decision: '待你决定',
    pause: '已暂停',
    done: '已完成',
  }[state.phase]
  return (
    [
      '# 进度',
      state.round ? '第 ' + state.round.number + ' 轮 · ' + triggerLabel[state.round.trigger] : '',
      label +
        ' · 第 ' +
        (state.step + 1) +
        ' / ' +
        total +
        ' 步 · 第 ' +
        state.attempt +
        ' 次尝试 · 连续无进展 ' +
        state.stalls +
        '/2',
      state.message,
      state.change?.gates.map((g) => g.name + ' exit ' + g.exitCode).join(' · '),
      state.output ? '[打开报告](' + state.output.key + ')' : '',
      '[工作记录](记录.md)',
    ]
      .filter(Boolean)
      .join('\n\n') + '\n'
  )
}
/** Only local approval digests live outside the project. The log commits immutable
 * Markdown events. Keep the prior digest until the log CAS has completed. */
export class ProjectJournal {
  constructor(
    private files: ProjectAffairFiles,
    private receipts: string,
  ) {}
  private async pin(file: string, receipts: (Receipt | null)[]) {
    await mkdir(this.receipts, { recursive: true, mode: 0o700 })
    const temp = file + '.' + randomUUID()
    try {
      await writeFile(temp, JSON.stringify(receipts), { mode: 0o600, flag: 'wx' })
      await rename(temp, file)
    } finally {
      await rm(temp, { force: true })
    }
  }
  private async attested(key: string, task: Pick<ProjectAffairSnapshot, 'history' | 'path'>) {
    const pins: (Receipt | null)[] = await readFile(join(this.receipts, key), 'utf8').then(
      (text) => JSON.parse(text),
      (e) => {
        if (e.code === 'ENOENT') return [null]
        throw e
      },
    )
    const event = [...task.history.matchAll(/^.*\[推进凭据\]\((轮次\/[a-f0-9-]{36}\.md)\)\n/gm)].at(
      -1,
    )
    const prefix = event ? digest(task.history.slice(0, event.index + event[0].length)) : null
    const receipt = pins.find((r) => (r?.prefix ?? null) === prefix)
    if (receipt === undefined)
      throw Error('工作记录和本机确认凭据不一致，请恢复原记录或在本机新建交办')
    if (!event || !receipt) return { receipt, state: undefined }
    const data = await this.files.artifactText(task, event[1])
    if (digest(data) !== receipt.hash) throw Error('推进凭据被修改，请恢复原文件')
    // Parse only bytes attested by this installation, never externally supplied execution flags.
    const state: Checkpoint = JSON.parse(data.slice(data.lastIndexOf('\n~~~json\n') + 9, -5))
    return { receipt, state }
  }
  async activity(
    root: string,
    task: Pick<ProjectAffairSnapshot, 'id' | 'path' | 'history' | 'plan'>,
  ) {
    const { state } = await this.attested(identity(root, task.id), task)
    if (state?.phase === 'decision' || state?.phase === 'applying') return '待你决定'
    if (state?.phase === 'approval') return '待验收'
    if (state && state.phase !== 'done') return '已暂停'
    if (parsePeriod(task.plan))
      return state?.round ? '周期交办 · 第 ' + state.round.number + ' 轮已完成' : '周期交办'
    return undefined
  }
  async load(root: string, task: ProjectAffairSnapshot): Promise<Loaded> {
    const key = identity(root, task.id)
    const schedule = parsePeriod(task.plan)
    const paths = codePaths(task.plan)
    if (schedule && paths) throw Error('周期交办不能自动改代码')
    if (paths) await this.files.authorizeCode(root, paths)
    const coding = paths ? await codeInput(root, paths) : undefined
    const sources = coding?.sources ?? (await this.files.sources(task))
    const version = (items: typeof sources) =>
      digest(
        JSON.stringify([
          key,
          task.title,
          task.goal,
          task.hash,
          items,
          ...(coding ? [coding.code] : []),
        ]),
      )
    const scope = version(sources)
    const { receipt, state } = await this.attested(key, task)
    const input = {
      schedule,
      task,
      sources,
      scope,
      ...instructions(task.plan),
      ...(coding
        ? {
            code: coding.code,
            steps: ['隔离修改、运行门禁并独立验收'],
            criteria: [...instructions(task.plan).steps, ...instructions(task.plan).criteria],
          }
        : {}),
      receipt,
      revision: digest(JSON.stringify([scope, task.history])),
    }
    if (!state) return input
    if (state.scope !== scope && schedule && state.round?.issue && state.output) {
      const report = await this.files.artifactText(task, state.output.key)
      if (digest(report) !== state.output.hash) throw Error('已验收的报告被修改，请恢复原件')
      return { ...input, state, report }
    }
    if (state.scope !== scope) {
      // Only additive scope changes may keep verified steps. Re-evaluate the complete
      // report against all sources at the final gate, including the new material.
      const original = sources.filter((s) => state.sourceNames.includes(s.name))
      if (!coding && state.phase !== 'done' && version(original) === state.scope) {
        if (
          (await this.files.artifactText(task, state.snapshot)) !==
          this.snapshot({ ...input, sources: original })
        )
          throw Error('原资料快照已变化')
        return {
          ...input,
          state,
          added: sources.filter((s) => !state.sourceNames.includes(s.name)).map((s) => s.name),
        }
      }
      return { ...input, state }
    }
    const snapshot = await this.files.artifactText(task, state.snapshot)
    if (snapshot !== this.snapshot(input)) throw Error('确认时的资料快照已损坏，请恢复原件')
    let report: string | undefined
    if (state.output) {
      report = await this.files.artifactText(task, state.output.key)
      if (digest(report) !== state.output.hash) throw Error('已验收的报告被修改，请恢复原件')
    }
    return { ...input, state, report }
  }
  snapshot(input: ResearchInput) {
    return (
      '# 已确认方案\n\n' +
      input.task.plan +
      '\n\n## 本轮只读资料\n\n' +
      JSON.stringify(input.sources, null, 2) +
      '\n'
    )
  }
  async commit(
    root: string,
    expected: Loaded,
    state: Checkpoint,
    extra?: { key: string; text: string },
  ) {
    const task = await this.files.read(root, expected.task.path)
    const key = identity(root, task.id)
    const latest = await this.load(root, task)
    // Acknowledge the attested old round without approving a newer input snapshot.
    const acknowledging =
      latest.schedule &&
      latest.state?.round?.issue &&
      latest.state.scope === state.scope &&
      state.phase === 'done' &&
      !state.round?.issue &&
      latest.state.output?.hash === state.output?.hash
    if (
      latest.revision !== expected.revision ||
      (!acknowledging && latest.scope !== state.scope) ||
      task.progress !== expected.task.progress
    )
      throw Error('方案、资料、进度或记录变化，已停止，请重新确认')
    if (extra) await this.files.publish(task, extra.key, extra.text)
    const event = '轮次/' + randomUUID() + '.md'
    const summary = progress(state, latest.steps.length)
    const data = summary + '\n~~~json\n' + JSON.stringify(state, null, 2) + '\n~~~\n'
    await this.files.publish(task, event, data)
    const log =
      task.history +
      (task.history.endsWith('\n') ? '' : '\n') +
      '- ' +
      new Date().toISOString() +
      (state.round
        ? ' · 第 ' + state.round.number + ' 轮 · ' + triggerLabel[state.round.trigger]
        : '') +
      ' · 第 ' +
      (state.step + 1) +
      ' 步 · ' +
      state.attempt +
      ' 次 · ' +
      state.message.replace(/[\r\n]/g, ' ').slice(0, 500) +
      ' · 无进展 ' +
      state.stalls +
      '/2 · [推进凭据](' +
      event +
      ')\n'
    const receipt = { prefix: digest(log), hash: digest(data) }
    const file = join(this.receipts, key)
    await this.pin(file, [receipt, latest.receipt])
    await this.files.updateSummary(task, '记录.md', log)
    await this.pin(file, [receipt])
    await this.files.updateSummary(task, '进度.md', summary)
    return digest(JSON.stringify([state.scope, log]))
  }
}
