import { record, text, type CodexHostKnownTurn } from './codexhost-client'
import { RECENT_TURNS } from './codexhost-turn-history'

type Row = Record<string, unknown>
interface CachedTurn extends CodexHostKnownTurn {
  turn: Row
  bytes: number
}

type Page = Map<string, CachedTurn>

/** Hold the exact page offered to this request, even if another read finishes or evicts it. */
export function knownTurns(page?: Page): CodexHostKnownTurn[] {
  return Array.from(page?.values() ?? [], ({ id, fingerprint }) => ({ id, fingerprint }))
}

/** Only replace Host placeholders. Never resurrect an absent row or reuse snapshot metadata. */
export function restoreTurns(snapshot: Row, offered?: Page): Row | undefined {
  const page = record(snapshot.turnsPage)
  if (!Array.isArray(page.data)) return
  const data: Row[] = []
  for (const raw of page.data) {
    const turn = record(raw)
    if (turn.unchanged !== true) {
      data.push(turn)
      continue
    }
    const cached = typeof turn.id === 'string' && offered?.get(turn.id)
    if (
      !cached ||
      cached.fingerprint !== turn.fingerprint ||
      cached.turn.status !== turn.status ||
      snapshot.activeTurnId === turn.id ||
      !Array.isArray(turn.items) ||
      turn.items.length
    )
      return
    data.push(cached.turn)
  }
  return { ...snapshot, turnsPage: { ...page, data } }
}

/** One verified event stream, main process only. Eviction just causes a full read next time. */
export class SnapshotTurns {
  private readonly pages = new Map<string, Page>()
  private bytes = 0

  constructor(
    readonly epoch: string,
    private readonly budget = 32 * 1024 * 1024,
  ) {}

  get(key: string) {
    return this.pages.get(key)
  }

  forget(key: string) {
    const page = this.pages.get(key)
    if (!page) return
    for (const row of page.values()) this.bytes -= row.bytes
    this.pages.delete(key)
  }

  remember(key: string, snapshot: Row) {
    const data = record(snapshot.turnsPage).data
    if (!Array.isArray(data) || record(snapshot.cursor).epoch !== this.epoch) return
    const previous = this.pages.get(key)
    this.forget(key)
    const page: Page = new Map()
    for (const raw of data.slice(0, RECENT_TURNS)) {
      const turn = record(raw)
      const { id, fingerprint } = turn
      if (
        typeof id !== 'string' ||
        !text(id) ||
        id.length > 512 ||
        typeof fingerprint !== 'string' ||
        !text(fingerprint) ||
        fingerprint.length > 128 ||
        turn.status === 'inProgress' ||
        snapshot.activeTurnId === id ||
        !Array.isArray(turn.items) ||
        turn.unchanged === true ||
        page.has(id)
      )
        continue
      const old = previous?.get(id)
      const bytes = old?.turn === turn ? old.bytes : Buffer.byteLength(JSON.stringify(turn))
      if (bytes > this.budget) continue
      page.set(id, { id, fingerprint, turn, bytes })
      this.bytes += bytes
    }
    if (page.size) this.pages.set(key, page)
    while (this.bytes > this.budget || this.pages.size > 64)
      this.forget(this.pages.keys().next().value!)
  }
}
