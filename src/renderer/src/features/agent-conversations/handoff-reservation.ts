/** A reservation belongs to exactly one running turn. Only a matching terminal
 * receipt may consume it. Hosts with no stop-and-switch use successOnly. */
export interface HandoffReservation<T extends string> {
  runId: string
  targets: T[]
  stop: boolean
}

export function reserveHandoff<T extends string>(
  runId: string,
  targets: T[],
  stop = false,
): HandoffReservation<T> {
  return { runId, targets, stop }
}
export function settleHandoff(
  pending: HandoffReservation<string>,
  runId: string | undefined,
  status: 'running' | 'succeeded' | 'cancelled' | 'failed',
  successOnly = false,
) {
  if (pending.runId !== runId) return 'cancel'
  if (status === 'running') return 'wait'
  const confirmed = pending.stop ? status === 'cancelled' : !successOnly || status === 'succeeded'
  return confirmed ? 'switch' : 'cancel'
}
