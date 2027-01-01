/* eslint-disable @typescript-eslint/no-require-imports -- Fixture only in disposable Electron. */
const { ipcMain, BrowserWindow } = require('electron')
module.exports = (runtime) => {
  let dispatch
  return (action, ref) => {
    if (action !== 'install') return dispatch(action, ref)
    if (dispatch || ref.endpointId !== 'queue-fixture-agent') throw Error('Invalid remote fixture')
    // Match the renderer fixture while exercising the real owner-checked draft IPC.
    runtime.cclinkRemoteService.auth.currentSession = () => ({
      loggedIn: true,
      user: { id: 'fixture-account' },
    })
    const session = {
      id: 'remote-queue-fixture',
      name: '队列验收',
      serverId: ref.endpointId,
      workspaceId: ref.workspaceId,
      workspacePath: ref.path,
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
      messageCount: 0,
      contextUsage: 0,
    }
    const messages = []
    const sent = []
    const answers = []
    let holdSend = false
    let projectUserRow
    let releaseSendReceipt
    let pendingAnswer
    let answerReady
    let signalAnswerReady
    const prepareAnswer = () => {
      answerReady = new Promise((resolve) => {
        signalAnswerReady = resolve
      })
    }
    const emit = (phase, message, submissionId) => {
      if (message) {
        const index = messages.findIndex((item) => item.id === message.id)
        if (index >= 0) messages[index] = message
        else messages.push(message)
      }
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send('cclink:realtimeEvent', {
          type: 'conversation',
          serverId: ref.endpointId,
          sessionId: session.id,
          phase,
          ...(submissionId ? { submissionId } : {}),
          ...(message ? { message } : {}),
        })
    }
    const handle = (channel, fn) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, (_event, input) => fn(input))
    }
    handle('remote:getStatus', () => ({
      ref,
      state: 'online',
      compatibility: 'compatible',
      workspacePath: ref.path,
      capabilities: {
        file: { tree: true, read: true },
        shell: { pty: false },
        agent: { session: true, stream: true, imageInput: true },
      },
    }))
    handle('cclink:listMessages', () => messages)
    handle('cclink:listSessions', () => [session])
    handle('cclink:createSession', () => session)
    handle('cclink:answerQuestion', (input) => {
      answers.push(input)
      return new Promise((resolve) => {
        pendingAnswer = { input, resolve }
        signalAnswerReady()
      })
    })
    handle('cclink:sendAgentMessage', (input) => {
      assertIdle()
      sent.push(input.content)
      session.status = 'active'
      const project = () =>
        emit(
          'started',
          {
            type: 'user',
            id: `user-${sent.length}`,
            timestamp: sent.length,
            content: input.content,
          },
          input.submissionId,
        )
      if (holdSend) {
        holdSend = false
        projectUserRow = project
        return new Promise((resolve) => {
          releaseSendReceipt = resolve
        })
      }
      project()
      return { success: true }
    })
    function assertIdle() {
      if (session.status === 'active') throw new Error('Duplicate active remote dispatch')
    }
    handle('cclink:stopTrackingAgentRun', () => {
      session.status = 'idle'
      emit('untracked')
      return { success: true }
    })
    handle('cclink:stopAgentRun', () => {
      session.status = 'idle'
      emit('completed')
      return { success: true }
    })
    const queue = {
      sent,
      answers,
      session,
      holdNextSend() {
        holdSend = true
      },
      projectSend() {
        if (!projectUserRow) throw new Error('No pending user message')
        projectUserRow()
        projectUserRow = null
      },
      acceptSend() {
        if (!releaseSendReceipt) throw new Error('No pending send receipt')
        const resolve = releaseSendReceipt
        releaseSendReceipt = null
        resolve({ success: true })
      },
      ask() {
        prepareAnswer()
        emit('message', {
          type: 'userQuestion',
          id: `question-${sent.length}`,
          timestamp: sent.length + 1,
          requestId: `question-request-${sent.length}`,
          toolUseId: `question-tool-${sent.length}`,
          questions: [
            {
              id: 'market',
              header: '大盘链',
              question: '恢复大盘研判链？',
              options: [{ label: '恢复' }, { label: '暂停' }],
            },
            {
              id: 'breadth',
              header: '宽度数据',
              question: '保留宽度数据？',
              options: [{ label: '保留' }, { label: '停掉' }],
            },
          ],
        })
      },
      async confirmAnswer(success) {
        await answerReady
        const pending = pendingAnswer
        pendingAnswer = null
        prepareAnswer()
        if (success) {
          const question = messages.find(
            (message) =>
              message.type === 'userQuestion' && message.toolUseId === pending.input.toolUseId,
          )
          emit('message', {
            ...question,
            answered: true,
            status: 'resolved',
            resolution: 'original_turn',
          })
        }
        pending.resolve(
          success ? { success: true } : { success: false, error: '夹具：回复未确认，请重试' },
        )
      },
      complete(suggestion) {
        if (suggestion) {
          for (const window of BrowserWindow.getAllWindows())
            window.webContents.send('agent:stream', {
              type: 'prompt_suggestion',
              conversationId: session.id,
              runId: `user-${sent.length}`,
              workspaceKey: `cclink://${ref.endpointId}/${ref.workspaceId}`,
              suggestion,
            })
        }
        session.status = 'idle'
        emit('completed', {
          type: 'agentText',
          id: `reply-${sent.length}`,
          timestamp: sent.length + 1,
          content: `REMOTE_QUEUE_${sent.length}`,
        })
      },
      fail() {
        session.status = 'idle'
        emit('error', {
          type: 'system',
          id: `error-${sent.length}`,
          timestamp: sent.length + 1,
          content: '夹具：远程任务失败',
        })
      },
    }

    dispatch = (name, value) => {
      if (name === 'count') return sent.length
      if (name === 'last') return sent.at(-1)
      if (name === 'answers') return answers.at(-1).answers
      if (
        ![
          'complete',
          'fail',
          'confirmAnswer',
          'ask',
          'holdNextSend',
          'projectSend',
          'acceptSend',
        ].includes(name)
      )
        throw Error('Unknown queue action')
      return queue[name](value)
    }
  }
}
