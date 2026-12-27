import { DelegationRefusal } from './delegation'

export interface WaitNode {
  id: string
  turn: string
}
export interface WaitLease {
  settle(target: string): void
  release(): void
}

const key = (node: WaitNode) => JSON.stringify([node.id, node.turn])

// Each invocation owns its edges, even when two tools wait on the same turn.
export class WaitGraph {
  private readonly edges = new Map<string, Set<WaitNode>>()

  waitsFor(from: WaitNode, target: WaitNode) {
    return [...(this.edges.get(key(from)) ?? [])].some((node) => key(node) === key(target))
  }

  private reaches(start: WaitNode, destination: string) {
    const pending = [start]
    const seen = new Set<string>()
    while (pending.length) {
      const at = key(pending.pop()!)
      if (at === destination) return true
      if (seen.has(at)) continue
      seen.add(at)
      for (const next of this.edges.get(at) ?? []) pending.push(next)
    }
    return false
  }

  reserve(from: WaitNode, targets: WaitNode[]): WaitLease {
    const source = key(from)
    if (targets.some((target) => this.reaches(target, source)))
      throw new DelegationRefusal('cycle', '会话之间不能循环等待，请直接结束本轮并给出结论。')
    const outgoing = this.edges.get(source) ?? new Set<WaitNode>()
    const owned = targets.map((node) => ({ ...node }))
    for (const node of owned) outgoing.add(node)
    if (owned.length) this.edges.set(source, outgoing)
    const remove = (id?: string) => {
      for (const node of owned) if (id === undefined || id === node.id) outgoing.delete(node)
      if (!outgoing.size && this.edges.get(source) === outgoing) this.edges.delete(source)
    }
    return { settle: remove, release: () => remove() }
  }

  turnEnded(node: WaitNode) {
    const ended = key(node)
    this.edges.delete(ended)
    for (const [source, outgoing] of this.edges) {
      for (const target of outgoing) if (key(target) === ended) outgoing.delete(target)
      if (!outgoing.size) this.edges.delete(source)
    }
  }
}
