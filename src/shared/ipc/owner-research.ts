import { z } from 'zod'
import { defineIpcInvoke } from './contract'
import {
  ownerSlot,
  ownerWorkTypes,
  type OwnerSlotId,
  type OwnerWorkType,
} from './owner-preferences'

// Only public repository coordinates cross this boundary. The main process owns all URLs.
export const publicRepoPattern = /^[a-z\d](?:[a-z\d-]{0,38})\/[a-z\d][a-z\d._-]{0,99}$/i
export const publicFilePath = (path: string) =>
  path.length <= 360 &&
  path.split('/').every((part) => /^[a-z0-9_.+-]+$/i.test(part) && part !== '.' && part !== '..')
const commitPattern = /^[a-f0-9]{40}$/i
type PathsResult = { ok: true; paths: string[]; truncated: boolean } | { ok: false; error: string }
export type ReadmeResult =
  | {
      ok: true
      repo: string
      text: string
      url: string
      sha: string
      at: number
      startLine: number
      locations?: string[]
      matchedAnchor?: boolean
    }
  | { ok: false; error: string }
export type OwnerAgentChoice =
  | { ok: true; kind: 'codex' | 'claude-code' | 'agy'; reason: string }
  | { ok: false; error: string }
/** The conversation binding for a chosen runtime; agy runs over ACP (ADR 0030). */
export const ownerChoiceBinding = (
  kind: 'codex' | 'claude-code' | 'agy',
): import('../agent-runtime').AgentRuntimeBinding =>
  kind === 'agy' ? { kind: 'acp', implementationId: 'agy' } : { kind }
export const ownerResearchIpc = {
  /**
   * Startup readiness probe for a new Owner session (ADR 0023, ordered by the work type's
   * runtime preference in Owner settings); sends no task content.
   */
  selectAgent: defineIpcInvoke<
    [OwnerWorkType | null, OwnerSlotId | null, string?],
    OwnerAgentChoice
  >('owner-research:select-agent', (args) => {
    // null keeps the default Codex-first order for callers outside Owner affairs.
    const type = args[0] ?? null
    if (args.length > 3 || (type !== null && !ownerWorkTypes.includes(type as OwnerWorkType)))
      throw Error('无效的工作类型')
    // The slot this affair pinned for the work type (ADR 0043 §3); checked again in main.
    const pinned = args[1] == null ? null : ownerSlot.parse(args[1])
    if (pinned && type === null) throw Error('指定算力位时必须给出工作类型')
    if (args[2] !== undefined)
      return [type as OwnerWorkType | null, pinned, z.string().uuid().parse(args[2])]
    return [type as OwnerWorkType | null, pinned]
  }),
  readReadme: defineIpcInvoke<[string], ReadmeResult>(
    'owner-research:read-public-readme',
    (args) => {
      if (args.length !== 1 || typeof args[0] !== 'string' || !publicRepoPattern.test(args[0]))
        throw Error('无效的 GitHub 仓库名')
      return [args[0]]
    },
    () => ({ ok: false, error: '只接受公开 GitHub 仓库名 owner/repo。' }),
  ),
  findPaths: defineIpcInvoke<[string, string[], string], PathsResult>(
    'owner-research:find-paths',
    (args) => {
      const [repo, terms, ref] = args
      if (
        args.length !== 3 ||
        typeof ref !== 'string' ||
        (ref !== '' && !commitPattern.test(ref)) ||
        typeof repo !== 'string' ||
        !publicRepoPattern.test(repo) ||
        !Array.isArray(terms) ||
        !terms.length ||
        terms.length > 8 ||
        !terms.every((t) => typeof t === 'string' && /^[a-z0-9_.+/-]{1,60}$/i.test(t))
      )
        throw Error('无效的仓库或文件检索词')
      return [repo, terms, ref]
    },
    () => ({ ok: false, error: '文件检索参数无效' }),
  ),
  readFile: defineIpcInvoke<[string, string, string, string], ReadmeResult>(
    'owner-research:read-file',
    (args) => {
      const [repo, path, anchor, ref] = args
      if (
        args.length !== 4 ||
        typeof ref !== 'string' ||
        (ref !== '' && !commitPattern.test(ref)) ||
        typeof repo !== 'string' ||
        !publicRepoPattern.test(repo) ||
        typeof path !== 'string' ||
        (path !== '@README' && !publicFilePath(path)) ||
        typeof anchor !== 'string' ||
        anchor.length > 120
      )
        throw Error('无效的公开文件请求')
      return [repo, path, anchor, ref]
    },
    () => ({ ok: false, error: '公开文件请求无效' }),
  ),
}
