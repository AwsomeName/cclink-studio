import { z } from 'zod'
import { deskPathAccess } from '../../../owner/owner-desk-files'
import { deskChanges } from '../../../../shared/owner/desk-revision'
import type { Affair } from '../../../../shared/owner/affair'
import {
  DeskRevisionNeedsPause,
  type AffairDirectoryService,
} from '../../../owner/affair-directory'
import type { ToolDefinition, ToolExecutionContext, ToolModule } from '../../types'

const id = z.string().uuid()
const list = z.object({ offset: z.number().int().nonnegative().max(1000000).optional() }).strict()
const read = z.object({ affairId: id }).strict()
const propose = read
  .extend({
    revision: z.number().int().positive(),
    changes: deskChanges,
  })
  .strict()
export const OWNER_AFFAIR_TOOLS = [
  'owner_affair_list',
  'owner_affair_read',
  'owner_affair_propose_revision',
] as const
function definition(
  name: string,
  description: string,
  schema: z.ZodObject,
  readOnlyHint: boolean,
): ToolDefinition {
  const { properties, required } = z.toJSONSchema(schema, { unrepresentable: 'any' })
  return {
    name,
    description,
    inputSchema: { type: 'object', properties: properties ?? {}, required },
    annotations: { readOnlyHint, destructiveHint: false },
  }
}

export class OwnerAffairTools implements ToolModule {
  readonly name = 'owner-affair'
  readonly tools = [
    definition(
      OWNER_AFFAIR_TOOLS[0],
      '分页查询本项目中你负责的交办、进展、待用户决定事项和产出。',
      list,
      true,
    ),
    definition(OWNER_AFFAIR_TOOLS[1], '读取自己名下一件交办的最新摘要和版本。', read, true),
    definition(
      OWNER_AFFAIR_TOOLS[2],
      '向交办页提交待用户采纳的修改。revision 来自最新摘要。scope、output、timing 修改范围、交付物、时间，outcome 按从 1 开始的 index 修改验收条目。add/remove 使用项目相对子目录，note 为补充说明。遇到 owner_running 请提示用户先暂停。',
      propose,
      false,
    ),
  ]
  constructor(
    private readonly affairs: AffairDirectoryService,
    private readonly saved: (a: Affair) => void,
    private readonly confirmPause: (
      title: string,
      context: ToolExecutionContext,
    ) => Promise<boolean>,
    private readonly stopRuns: (id: string) => Promise<void>,
  ) {}
  isVisible(context?: ToolExecutionContext) {
    const session = context?.ownerSession
    return (
      !!session &&
      session.affairId === null &&
      !context?.ownerExecutionId &&
      !!context?.agentRunId &&
      context.conversationId === 'owner-desk-' + session.ownerId &&
      !!context.ownerDeskFiles &&
      context.trustedWorkspace?.kind === 'local' &&
      context.trustedWorkspace.rootPath === context.ownerDeskFiles.workspace
    )
  }
  async execute(name: string, params: Record<string, unknown>, context?: ToolExecutionContext) {
    if (!this.isVisible(context)) throw Error('仅负责 Bot 的主聊天可使用交办工具')
    const owner = context!.ownerSession!.ownerId
    const files = context!.ownerDeskFiles!
    // A folded peer/private exclusion can still override an owned physical path.
    const roots = files.readRoots.filter((root) => deskPathAccess(files, root) === 'read')
    if (name === OWNER_AFFAIR_TOOLS[0])
      return this.affairs.deskSummaries(owner, roots, undefined, list.parse(params).offset)
    if (name === OWNER_AFFAIR_TOOLS[1])
      return (await this.affairs.deskSummaries(owner, roots, read.parse(params).affairId)).items[0]
    if (name !== OWNER_AFFAIR_TOOLS[2]) throw Error('未知交办工具')
    const { affairId, revision, changes } = propose.parse(params)
    let saved: Affair
    try {
      saved = await this.affairs.proposeDeskRevision(owner, affairId, revision, changes, roots)
    } catch (error) {
      if (
        !(error instanceof DeskRevisionNeedsPause) ||
        !(await this.confirmPause(error.title, context!)) ||
        context?.abortSignal?.aborted
      )
        throw error
      const paused = await this.affairs.setPaused(affairId, '你暂停了（主聊天提议修订）', {
        ownerId: owner,
        revision,
      })
      this.saved(paused)
      if (paused.directory?.error) throw Error('暂停未保存，请在交办页重试')
      await this.stopRuns(affairId)
      const settled = await this.affairs.read(affairId)
      // The stopped round may have saved its cancellation receipt. Only carry the proposal
      // forward when its agreement, assignment and the user's pause still match.
      if (
        context?.abortSignal?.aborted ||
        !settled.paused ||
        settled.paused.at !== paused.paused?.at ||
        settled.ownerId !== owner ||
        settled.confirmed !== paused.confirmed ||
        JSON.stringify(settled.research?.plan) !== JSON.stringify(paused.research?.plan) ||
        JSON.stringify(settled.writableSubdirs) !== JSON.stringify(paused.writableSubdirs)
      )
        throw Error('暂停期间交办约定已变化，请重新读取版本')
      saved = await this.affairs.proposeDeskRevision(
        owner,
        affairId,
        settled.directory!.revision,
        changes,
        roots,
      )
    }
    this.saved(saved)
    if (saved.directory?.error) throw Error('修订提议待保存，请在交办页重试')
    return { affairId, status: '等待用户在交办页采纳或拒绝' }
  }
}
