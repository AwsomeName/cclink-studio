// Isolated Electron only. Keep the real IPC contract, ownership checks and AbortSignal.

module.exports = (runtime) => {
  let started = 0
  let cancelled = 0
  let finish
  const bridge = runtime.agentBridge
  // Exercise real composer submission and IPC without launching a local Agent.
  let sent = 0
  bridge.sendMessage = async (_message, conversationId, { runId, configuration }) => {
    sent++
    return {
      conversationId,
      runId,
      roleRef: configuration.roleRef,
      configurationRevision: configuration.revision,
      configurationFingerprint: null,
      runtimeSessionMode: 'new',
      skills: [],
    }
  }
  const original = bridge.requestInternalText.bind(bridge)
  bridge.requestInternalText = (input) => {
    if (input.purpose !== 'prompt-suggestion') return original(input)
    started++
    return new Promise((resolve, reject) => {
      finish = () => resolve('补充键盘测试')
      input.signal.addEventListener(
        'abort',
        () => {
          cancelled++
          reject(input.signal.reason)
        },
        { once: true },
      )
    })
  }
  return (action) => {
    if (action === 'finish') finish()
    return { started, cancelled, sent }
  }
}
