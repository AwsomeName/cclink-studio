import { create } from 'zustand'

/** Main owns polling, persistence and task recovery. Ignore reads that predate a newer response. */
export function createComputeView<Input extends { action: string }, Snapshot>(
  service: string,
  api: () =>
    | {
        request(
          input: Input,
        ): Promise<
          { ok: true; snapshot: Snapshot } | { ok: false; snapshot: Snapshot; error: string }
        >
      }
    | undefined,
  revision?: (snapshot: Snapshot) => number | undefined,
) {
  const useView = create<{ snapshot?: Snapshot; unavailable?: string }>(() => ({}))
  let sequence = 0
  let generation = 0
  let applied = 0
  let lastAction = 0
  async function request(input: Input) {
    const id = ++sequence
    const startedIn = generation
    // Notifications can race the action that produced them. Its final reply supersedes
    // intermediate reads, while a target change invalidates both kinds of requests.
    function accept(snapshot?: Snapshot) {
      if (startedIn !== generation) return false
      // A background update can be produced *after* an action completed in
      // main but delivered before its reply. Prefer the producer's ordering.
      const next = snapshot && revision?.(snapshot)
      const current = useView.getState().snapshot
      if (typeof next === 'number') {
        if (current && next <= (revision?.(current) ?? -1)) return false
        applied = Math.max(applied, id)
        lastAction = Math.max(lastAction, id)
        return true
      }
      if (input.action === 'snapshot') {
        if (id <= applied) return false
        applied = id
      } else {
        if (id <= lastAction) return false
        lastAction = id
        applied = sequence
      }
      return true
    }
    try {
      const client = api()
      if (!client) throw Error(service + ' 服务不可用')
      const result = await client.request(input)
      if (accept(result.snapshot)) {
        useView.setState({ snapshot: result.snapshot, unavailable: undefined })
      }
      return result
    } catch (error) {
      if (accept()) {
        useView.setState({ unavailable: error instanceof Error ? error.message : String(error) })
      }
      throw error
    }
  }
  async function run(input: Input) {
    const result = await request(input)
    if (!result.ok) throw Error(result.error)
    return result.snapshot
  }
  function clear() {
    generation++
    lastAction = applied = ++sequence
    useView.setState({ snapshot: undefined, unavailable: undefined })
  }
  return { useView, request, run, clear }
}
