import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { ordinaryAgentChat } from '../../shared/agent-handoff'

const chat = z.string().max(512).refine(ordinaryAgentChat)
const relation = z.strictObject({ parent: chat, child: chat, turn: z.string().min(1).max(512) })
const schema = z.strictObject({ version: z.literal(1), relations: z.array(relation) })
type Data = z.infer<typeof schema>
type Relation = z.infer<typeof relation>

// The root is level one. Check both ends so moving an existing subtree cannot
// create a fourth level. Admission is serialized with the durable update.
function check(relations: Relation[], parent: string, child: string, submit: boolean) {
  if (!ordinaryAgentChat(parent) || !ordinaryAgentChat(child))
    throw Error('禁止委派 Bot 托管、主聊天、交办或专用工作会话')
  const parents = new Map(relations.map((r) => [r.child, r.parent]))
  let depth = 1
  for (let at: string | undefined = parent; at; at = parents.get(at)) {
    if (at === child) throw Error('不能委派给自己或上级会话')
    if (depth++ > 3) throw Error('委派最多 3 层')
  }
  if (!submit) return
  parents.set(child, parent)
  for (const id of parents.keys()) {
    let level = 1
    for (let at = parents.get(id); at; at = parents.get(at))
      if (++level > 3) throw Error('委派最多 3 层')
  }
}

export class DelegationRecords {
  private data: Data = { version: 1, relations: [] }
  private queue = Promise.resolve()
  private loaded?: Promise<void>
  constructor(private readonly file?: string) {}
  load() {
    return (this.loaded ??= this.restore())
  }
  private async restore() {
    if (!this.file) return
    try {
      this.data = schema.parse(JSON.parse(await readFile(this.file, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw Error('委派记录不可读，已暂停委派')
    }
  }
  private change(update: (draft: Data) => void) {
    const task = this.queue.then(async () => {
      await this.load()
      const next = structuredClone(this.data)
      update(next)
      if (this.file) {
        const tmp = this.file + '.' + randomUUID()
        try {
          await writeFile(tmp, JSON.stringify(schema.parse(next)), { mode: 0o600, flag: 'wx' })
          await rename(tmp, this.file)
        } finally {
          await rm(tmp, { force: true })
        }
      }
      this.data = next
    })
    this.queue = task.catch(() => {})
    return task
  }
  async assertNewChild(parent: string) {
    await this.load()
    check(this.data.relations, parent, 'agent-' + randomUUID(), true)
  }
  async assertTarget(parent: string, child: string) {
    await this.load()
    check(this.data.relations, parent, child, false)
  }
  async children(parent: string) {
    await this.load()
    return this.data.relations
      .filter((r) => r.parent === parent)
      .reverse()
      .map((r) => r.child)
  }
  async reserve(input: Relation) {
    let previous: Relation | undefined
    await this.change((d) => {
      check(d.relations, input.parent, input.child, true)
      previous = d.relations.find((r) => r.child === input.child)
      d.relations = d.relations.filter((r) => r.child !== input.child)
      d.relations.push(relation.parse(input))
    })
    return () =>
      this.change((d) => {
        const index = d.relations.findIndex((r) => r.child === input.child && r.turn === input.turn)
        if (index >= 0) d.relations.splice(index, 1, ...(previous ? [previous] : []))
      })
  }
}
