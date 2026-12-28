import {
  CodexHostError,
  CodexHostTooLargeError,
  record,
  text,
  type CodexHostClient,
} from './codexhost-client'

/**
 * Reads a Thread's turns however large they are. A long conversation can hold 100 MB, most of it
 * tool results Studio never shows, so page sizes follow the size of the turns, and only the most
 * recent ones are read in full. Older ones come as CodexHost's own `summary` view: the first
 * question and the final answer, without steps or messages the user added mid-turn.
 */

export const RECENT_TURNS = 5
const MAX_PAGE_TURNS = 50
/** Aim for pages this large: far below the response limit, so few pages are read twice. */
const PAGE_BYTES = 1024 * 1024
/** Turns before the recent ones are read in full until this much has been read. */
const FULL_BYTES = 8 * 1024 * 1024
const MAX_PAGES = 200

type TurnClient = Pick<CodexHostClient, 'call'>

/** One page, newest first. A page that is too large is read again with fewer turns. */
export async function readTurnPage(
  client: TurnClient,
  threadId: string,
  limit: number,
  options: { cursor?: string; summary?: boolean; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  try {
    return record(
      await client.call(
        'thread/turns/list',
        {
          threadId,
          ...(options.cursor ? { cursor: options.cursor } : {}),
          limit,
          sortDirection: 'desc',
          itemsView: options.summary ? 'summary' : 'full',
        },
        ...(options.signal ? [{ signal: options.signal }] : []),
      ),
    )
  } catch (error) {
    if (!(error instanceof CodexHostTooLargeError)) throw error
    if (limit > 1) return readTurnPage(client, threadId, Math.floor(limit / 4) || 1, options)
    if (options.summary) throw error
    // One turn alone is too large: its question and answer still fit.
    return readTurnPage(client, threadId, 1, { ...options, summary: true })
  }
}

/** Every turn from `cursor` back to the first one, newest first. */
export async function readOlderTurns(
  client: TurnClient,
  threadId: string,
  cursor: string,
  signal?: AbortSignal,
  strict = false,
): Promise<Record<string, unknown>[]> {
  const turns = new Map<string, Record<string, unknown>>()
  const seen = new Set<string>()
  let next: string | undefined = cursor
  let limit = RECENT_TURNS
  let remaining = FULL_BYTES
  while (next) {
    signal?.throwIfAborted()
    if (seen.has(next) || seen.size >= MAX_PAGES)
      throw new CodexHostError('protocol', '历史分页异常或过长，请在 CodexHost Web 查看')
    seen.add(next)
    const summary = remaining <= 0
    const page = await readTurnPage(client, threadId, summary ? MAX_PAGE_TURNS : limit, {
      cursor: next,
      signal,
      summary,
    })
    const data = page['data']
    if (!Array.isArray(data)) throw new CodexHostError('protocol', '会话历史页无效')
    if (!summary) {
      const bytes = Buffer.byteLength(JSON.stringify(data))
      remaining -= bytes
      const average = bytes / (data.length || 1)
      // At most double: one small page says little about the next, and the Host builds a page
      // that is too large in full before it can be refused.
      limit = Math.max(
        1,
        Math.min(MAX_PAGE_TURNS, data.length * 2, Math.floor(PAGE_BYTES / average)),
      )
    }
    for (const raw of data) {
      const turn = record(raw)
      const id = text(turn['id'])
      if (strict && (!id || turns.has(id)))
        throw new CodexHostError('protocol', '历史轮次缺失或重复')
      if (id && !turns.has(id)) turns.set(id, turn)
    }
    next = text(page['nextCursor'])
    if (strict && page.nextCursor != null && !next)
      throw new CodexHostError('protocol', '历史分页游标无效')
  }
  return [...turns.values()]
}
