// Isolated Electron only. Exercise the real ToolHost through an ordinary run's loopback MCP.
module.exports = (runtime) => {
  let token
  return async (action, input) => {
    if (action === 'bind') {
      const { conversationId, workspaceKey, tabId, key } = input
      token = runtime.toolHost.createToolSession({
        conversationId,
        agentRunId: 'smoke',
        agentBackend: 'codex',
        permissionMode: 'auto',
        workspaceKey,
        trustedWorkspace: { kind: 'local', rootPath: workspaceKey, workspaceKey },
        terminalMounts: [{ key, tabId, ref: 't1' }],
      })
      return true
    }
    if (action === 'release') {
      runtime.toolHost.releaseToolSession(token)
      return true
    }
    if (action !== 'read' || !token) throw Error('unknown scenario')
    const response = await fetch(
      'http://127.0.0.1:' + runtime.toolHost.getPort() + '/mcp?session=' + token,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'terminal_read_output', arguments: { ref: 't1' } },
        }),
      },
    )
    return (await response.json()).result
  }
}
