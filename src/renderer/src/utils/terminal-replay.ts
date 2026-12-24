export interface TerminalReplayDisposable {
  dispose(): void
}

export interface TerminalReplayPort {
  write(data: string, callback?: () => void): void
  onData(listener: (data: string) => void): TerminalReplayDisposable
}

/**
 * Replaces the screen with a live snapshot. The reset travels in-band (RIS), because
 * xterm.reset() would run before output that is still queued and leave it duplicated.
 * While replaying() is true, onData may carry replies to old device queries: drop them.
 */
export function createTerminalSnapshotReplay(terminal: Pick<TerminalReplayPort, 'write'>) {
  let pending = 0
  return {
    replaying: (): boolean => pending > 0,
    replace: (data: string): void => {
      pending += 1
      terminal.write(`\x1bc${data}`, () => {
        pending -= 1
      })
    },
  }
}

/**
 * Historical terminal output can contain device queries. Parse it before wiring
 * onData so xterm's generated replies are not sent back to the live PTY.
 */
export function subscribeTerminalInputAfterReplay(
  terminal: TerminalReplayPort,
  replay: string,
  forwardInput: (data: string) => void,
): TerminalReplayDisposable {
  let disposed = false
  let inputSubscription: TerminalReplayDisposable | null = null

  const subscribe = (): void => {
    if (disposed) return
    inputSubscription = terminal.onData(forwardInput)
  }

  if (replay) {
    terminal.write(replay, subscribe)
  } else {
    subscribe()
  }

  return {
    dispose: () => {
      disposed = true
      inputSubscription?.dispose()
      inputSubscription = null
    },
  }
}
