// Only installed in the disposable smoke app. Drive the real MCP host, never expose a token.
module.exports = ({ toolHost }) => {
  let session
  return async (action, input) => {
    if (action === 'start') {
      if (session) toolHost.releaseToolSession(session)
      const { workspaceKey, path, board } = input
      session = toolHost.createToolSession({
        conversationId: 'agent-pdf-check',
        agentRunId: 'smoke',
        agentBackend: 'codex',
        permissionMode: 'auto',
        workspaceKey,
        trustedWorkspace: { kind: 'local', rootPath: workspaceKey, workspaceKey },
        ...(board ? { boardDesign: {} } : {}),
        pdfMounts: path ? [{ workspaceKey, ref: 'pdf1', path }] : [],
      })
      return true
    }
    if (action === 'release') {
      toolHost.releaseToolSession(session)
      return true
    }
    if (!session || action !== 'call') throw Error('Unknown scenario')
    const response = await fetch(
      'http://127.0.0.1:' + toolHost.getPort() + '/mcp?session=' + session,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: input }),
      },
    )
    const { result } = await response.json()
    return result.content[0].type === 'image'
      ? {
          png: result.content[0].data.startsWith('iVBORw0KGgo'),
          bytes: result.content[0].data.length,
        }
      : result
  }
}
