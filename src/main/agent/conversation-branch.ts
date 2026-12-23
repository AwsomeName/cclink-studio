import { homedir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { CodexAppServer } from '../agent-core/backends/codex-app-server'
import type { TrustedAgentSessionRecord } from './agent-runtime-state-store'

export interface BranchPoint {
  runId: string
  nativeId: string
}

interface Fork {
  sessionId: string
  points: BranchPoint[]
}

interface Thread {
  id: string
  cwd: string
  turns: { id: string; status: string }[]
}

async function forkCodex(sessionId: string, cwd: string, points: BranchPoint[]): Promise<Fork> {
  const server = new CodexAppServer(
    () => {},
    () => {},
  )
  try {
    await server.start(cwd)
    const { thread: source } = await server.request<{ thread: Thread }>('thread/read', {
      threadId: sessionId,
      includeTurns: true,
    })
    const lastTurnId = points.at(-1)!.nativeId
    const end = source.turns.findIndex((t) => t.id === lastTurnId)
    if (
      source.id !== sessionId ||
      source.cwd !== cwd ||
      end < 0 ||
      source.turns[end].status !== 'completed'
    )
      throw Error('无法定位 Codex 轮次')
    const { config } = await server.request<{ config: { mcp_servers?: Record<string, unknown> } }>(
      'config/read',
      { cwd, includeLayers: false },
    )
    // No model turn, inherited tools or automatic goal execution during a fork.
    const disabled = Object.fromEntries(
      Object.keys(config.mcp_servers ?? {}).map((key) => [
        key,
        { enabled: false, required: false },
      ]),
    )
    const { thread } = await server.request<{ thread: Thread }>('thread/fork', {
      threadId: sessionId,
      lastTurnId,
      cwd,
      modelProvider: 'openai',
      deferGoalContinuation: true,
      sandbox: 'read-only',
      approvalPolicy: 'untrusted',
      runtimeWorkspaceRoots: [cwd],
      config: { mcp_servers: disabled },
    })
    // Older servers may ignore lastTurnId. Never bind an unverified full copy.
    if (
      !thread.id ||
      thread.id === sessionId ||
      thread.cwd !== cwd ||
      thread.turns.length !== end + 1 ||
      thread.turns.some(
        (t, i) => t.id !== source.turns[i].id || t.status !== source.turns[i].status,
      )
    )
      throw Error('Codex 分支边界核验失败')
    return { sessionId: thread.id, points }
  } finally {
    await server.stop()
  }
}

// SDK transcript APIs resolve CLAUDE_CONFIG_DIR from process.env. Keep Studio's
// private profile and the user's CLI profile separate even during concurrent runs.
async function forkClaude(
  sessionId: string,
  dir: string,
  points: BranchPoint[],
  profile: string,
): Promise<Fork> {
  const sdk = pathToFileURL(
    createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'),
  ).href
  const worker = new Worker(
    `
    const {parentPort,workerData}=require('node:worker_threads')
    const {isDeepStrictEqual}=require('node:util')
    const {sdk,sessionId,dir,points}=workerData
    async function fork(){
      const {forkSession,getSessionMessages}=await import(sdk)
      const source=await getSessionMessages(sessionId,{dir})
      const upToMessageId=points.at(-1).nativeId
      const end=source.findIndex(m=>m.uuid===upToMessageId && m.type==='assistant')
      if(end<0)throw Error()
      const child=await forkSession(sessionId,{dir,upToMessageId})
      if(!child.sessionId||child.sessionId===sessionId)throw Error()
      const messages=await getSessionMessages(child.sessionId,{dir})
      if(messages.length!==end+1||messages.some((m,i)=>m.type!==source[i].type||!isDeepStrictEqual(m.message,source[i].message)))throw Error()
      const ids=new Map(messages.map((m,i)=>[source[i].uuid,m.uuid]))
      return {sessionId:child.sessionId,points:points.flatMap(p=>ids.has(p.nativeId)?[{...p,nativeId:ids.get(p.nativeId)}]:[])}
    }
    fork().then(result=>parentPort.postMessage(result),()=>parentPort.postMessage(null))
  `,
    {
      eval: true,
      workerData: { sdk, sessionId, dir, points },
      env: {
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        CLAUDE_CONFIG_DIR: profile,
      },
      execArgv: [],
    },
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await new Promise<Fork>((resolve, reject) => {
      const fail = () => reject(Error('Claude 分支边界核验失败'))
      timer = setTimeout(fail, 30000)
      worker.once('message', (result: Fork | null) => (result ? resolve(result) : fail()))
      worker.once('error', fail)
      worker.once('exit', fail)
    })
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
}

export async function forkNativeConversation(
  source: TrustedAgentSessionRecord,
  runId: string,
  profile: string,
): Promise<Fork> {
  const all = source.branchPoints ?? []
  const end = all.findIndex((point) => point.runId === runId)
  const cwd = source.workspaceKey
  if (!cwd || source.boardDesign || end < 0) throw Error('这条回复没有可核验的分支位置')
  const points = all.slice(0, end + 1)
  switch (source.runtimeBindingKey) {
    case 'codex':
      return forkCodex(source.sessionId, cwd, points)
    case 'claude-local':
      return forkClaude(
        source.sessionId,
        cwd,
        points,
        process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'),
      )
    case 'claude-code':
      if (profile) return forkClaude(source.sessionId, cwd, points, profile)
  }
  throw Error('当前运行时不支持精确分支')
}
