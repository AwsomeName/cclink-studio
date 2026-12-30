import { tmpdir } from 'node:os'
import { cliEnvironment } from '../workspace/project-hub-cli'
import { createHash } from 'node:crypto'
import { hostOrder } from '../../shared/runtime-order'
import { githubTransport } from '../workspace/project-hub-github'
import { nodePath, payload, uploadCache, uploadTerminal, sendPart, cleanupCache } from './transport'
export { instructions } from './transport'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { binding, type Binding } from '../../shared/daily-report'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { sessionKey } from '../codexhost/codexhost-session-key'
import { hasActualDocumentSecret } from '../workspace/hub-journal-evidence'
import { type Job, type RegisteredProject, type Result } from './host'

const pending = '结果待核对：本机无法访问 GitHub 核验回执，请连接 GitHub'
async function contents(
  runtime: CclinkStudioRuntimeState | undefined,
  repo: string,
  path: string,
  signal: AbortSignal,
) {
  let token: string | undefined
  let networkFailure = false
  try {
    token = runtime?.credentialService?.resolveCredential('git:github')?.token
  } catch {
    /* Fall back to the active CLI account. */
  }
  const url = 'repos/' + repo + '/contents/' + path
  if (token) {
    try {
      const response = (await githubTransport(token, signal)(url)) as {
        content?: string
        encoding?: string
      }
      if (response.encoding === 'base64' && typeof response.content === 'string')
        return Buffer.from(response.content, 'base64')
    } catch (e) {
      if (signal.aborted) throw e
      networkFailure = e instanceof Error && /网络|超时|连接失败/.test(e.message)
      // GitHub also masks inaccessible private repositories with a 404.
      if (e instanceof Error && e.message.includes('HTTP 404')) {
        const readable = await githubTransport(
          token,
          signal,
        )('repos/' + repo + '/contents').then(
          () => true,
          () => false,
        )
        if (readable) throw Error('not-found')
      }
    }
  }
  const cli = (endpoint: string) =>
    promisify(execFile)(
      'gh',
      [
        'api',
        '--hostname',
        'github.com',
        endpoint,
        '-H',
        'Accept: application/vnd.github.raw+json',
      ],
      {
        signal,
        encoding: 'buffer',
        timeout: 20000,
        env: {
          ...cliEnvironment(),
          PATH: [
            process.env.PATH,
            process.platform === 'win32'
              ? process.env.ProgramFiles + '\\GitHub CLI'
              : '/opt/homebrew/bin:/usr/local/bin:/usr/bin',
          ].join(process.platform === 'win32' ? ';' : ':'),
        },
        cwd: tmpdir(),
      },
    )
  try {
    return (await cli(url)).stdout
  } catch (e) {
    if (
      String((e as { stderr?: unknown }).stderr).includes('HTTP 404') &&
      (await cli('repos/' + repo + '/contents').then(
        () => true,
        () => false,
      ))
    )
      throw Error('not-found')
    const detail = String((e as { stderr?: unknown }).stderr ?? e)
    throw Error(
      networkFailure ||
        /timeout|ETIMEDOUT|ENOTFOUND|unreachable|connect|resolve host|网络|i\/o timeout|no such host/i.test(
          detail,
        )
        ? '网络暂时不可用'
        : '读取日报失败，请检查 GitHub 登录与仓库读取权限',
    )
  }
}
export async function github(
  config: Binding,
  signal: AbortSignal,
  preview = false,
  runtime?: CclinkStudioRuntimeState,
) {
  const { repo, projectId } = config
  const get = (path: string) =>
    contents(
      runtime,
      repo,
      'reports/' + projectId + '/' + path + '?ref=report%2F' + projectId,
      signal,
    )
  const data = await get('latest.json')
  if (data.length > 32000 || hasActualDocumentSecret(data.toString())) throw Error()
  const last = JSON.parse(data.toString())
  if (
    typeof last.runId !== 'string' ||
    typeof last.reportedAt !== 'string' ||
    last.repo !== repo ||
    last.projectId !== projectId ||
    !/^\d{4}-\d\d-\d\d$/.test(last.reportDate)
  )
    throw Error()
  if (!preview) return last
  const body = (await get(last.reportDate + '.md')).toString()
  if (body.length > 48000 || hasActualDocumentSecret(body)) throw Error()
  const images: string[] = []
  for (const [, path, ext] of body.matchAll(
    /!\[[^\]]*\]\((assets\/\d{4}-\d\d\/[a-f0-9]{64}\.(jpg|png))\)/g,
  )) {
    const bytes = await get(path).catch((e) => {
      if (e instanceof Error && e.message === 'not-found') return null
      throw e
    })
    if (!bytes) continue
    if (bytes.length <= 250000 && path.includes(createHash('sha256').update(bytes).digest('hex')))
      images.push(
        'data:image/' + (ext === 'jpg' ? 'jpeg' : 'png') + ';base64,' + bytes.toString('base64'),
      )
    if (images.length === 3) break
  }
  return { body, images, reportedAt: last.reportedAt }
}
export async function remoteReport(
  runtime: CclinkStudioRuntimeState,
  ref: RemoteWorkspaceRef,
  job: Job,
  signal: AbortSignal,
  session?: string,
  remember?: (s: string) => void,
  root?: string,
): Promise<Result> {
  const codex = ref.transport === 'codexhost'
  const host = runtime.codexHostSessionService!,
    cc = runtime.cclinkRemoteService!
  const provider = codex ? runtime.codexHostRemoteProvider : cc
  const offline = () => {
    throw Error('等待主机上线')
  }
  const covered = (receipt: { runId: string; reportDate: string }) =>
    receipt.runId === job.runId || !!(job.date && receipt.reportDate > job.date)
  const reconcile = async () => {
    const receipt = await github(job.config!, signal, false, runtime).catch((e) => {
      if (e.message === 'not-found') return null
      throw Error(pending)
    })
    if (receipt && covered(receipt))
      return {
        status: '已汇报',
        reportedAt: receipt.reportedAt,
        ...(job.date && receipt.reportDate > job.date
          ? { coveredThrough: receipt.reportDate }
          : {}),
      }
  }
  if (session && job.runId) {
    const found = await reconcile()
    if (found) {
      if (root && !codex && cc) await cleanupCache(runtime, ref, root).catch(() => {})
      return found
    }
  }
  if (!provider) return offline()
  if (!codex && (job.action === 'run' || job.wake)) await cc.connect().catch(offline)
  const status = await provider.getStatus(ref).catch(offline)
  if (status.state !== 'online') return offline()
  if (root && !codex && job.action !== 'read' && job.action !== 'match')
    await cleanupCache(runtime, ref, root).catch(() => {})
  const read = async (path: string) => {
    const file = await provider
      .readFile({ ref, path: ref.path.replace(/[\\/]$/, '') + '/' + path })
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : ''
        if (
          (error as NodeJS.ErrnoException)?.code === 'ENOENT' ||
          /ENOENT|no such file|文件不存在/i.test(detail)
        )
          return undefined
        if (/offline|离线|断开/i.test(detail)) return offline()
        if (/timeout|network|connect|网络|超时/i.test(detail)) throw Error('网络暂时不可用')
        throw Error('远程文件接口不可用，请检查主机权限')
      })
    if (!file) return
    if (file.success && file.file?.complete) return file.file.content
    const reason = file.remoteError
    if (
      reason?.code === 'REMOTE_FILE_NOT_FOUND' ||
      /ENOENT|no such file|file not found|文件不存在|找不到文件/i.test(
        reason?.message ?? file.error ?? '',
      )
    )
      return
    if (reason?.layer === 'transport' || /offline|离线|断开/.test(reason?.message ?? ''))
      return offline()
    throw Error('远程文件接口不可用，请检查主机权限')
  }
  if (job.action === 'read') {
    const raw = await read('.cclink-studio/daily-report.json')
    if (raw === undefined) return {}
    return { config: binding.parse(JSON.parse(raw)) }
  }
  if (job.action === 'match') {
    // The current Host status contract exposes the branch but not its URL.
    if (codex && runtime.codexHostRemoteProvider?.readGit) {
      const git = await runtime.codexHostRemoteProvider.readGit({ ref, action: 'status' }, signal)
      if (git.kind === 'error' && git.code === 'not-repository') return {}
    }
    const config = await read('.git/config')
    const origin = config
      ?.split(/^[ \t]*\[/m)
      .find((section) => /^remote "origin"\]\s*$/im.test(section))
      ?.match(
        /^\s*url\s*=\s*(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?\s*$/im,
      )?.[1]
    if (!origin) return {}
    const find = (projects: RegisteredProject[] = []) => {
      const found = projects.filter(
        (p) => !p.archived && p.repo?.toLowerCase() === origin.toLowerCase(),
      )
      return found.length === 1 ? found[0].id : undefined
    }
    const cached = find(job.registry)
    if (cached) return { match: cached }
    const data = JSON.parse(
      (await contents(runtime, job.repo!, 'projects/registry.json', signal)).toString(),
    )
    return { match: find(data.projects) }
  }
  const release = codex ? host.pinMachine(ref.endpointId) : () => {}
  let id = '',
    cache: Awaited<ReturnType<typeof uploadCache>>
  const archive = (target: string) => {
    try {
      if (codex) host.updateSession({ sessionId: target, archived: true })
      else cc.setSessionArchived(target, true)
    } catch {
      /* Active disconnected sessions remain hidden. */
    }
  }
  try {
    const online = async () => {
      try {
        await host.ensureMachineOnline(ref.endpointId, { signal })
      } catch (e) {
        signal.throwIfAborted()
        const code = (e as { code?: string })?.code
        if (code === 'FAILED') throw Error('远端汇报连接失败，请检查主机配对与版本')
        if (code === 'OFFLINE') return offline()
        throw Error('远端汇报暂不可用：连接尚未恢复')
      }
    }
    if (codex) await online()
    let model: string | undefined, harness: string | undefined
    let cancel: (() => Promise<unknown>) | undefined
    const poll = async (target: string, recovery = false) => {
      if (codex) {
        const view = await host.readSession(target, true, 'delegation').catch((e: unknown) => {
          const code = (e as { code?: string })?.code
          const detail = e instanceof Error ? e.message : ''
          if (code === 'STALE' || /\bSTALE\b|并发刷新|快照已过期/i.test(detail)) return undefined
          if (code === 'OFFLINE' || /offline|断开|离线|unreachable|ECONNRESET/i.test(detail))
            return offline()
          throw Error('结果待核对：远端汇报会话读取失败')
        })
        if (!view) return
        model = view.effectiveModel ?? model
        if (recovery && view.removed) return ''
        if (view.activeTurnId) {
          const { activeTurnId: turnId, epoch } = view
          if (epoch) cancel = () => host.interrupt({ sessionId: target, ref, turnId, epoch })
          return
        }
        const turn = view.turns.at(-1)
        if (recovery && !turn) throw Error('结果待核对：远端会话状态未知')
        if (!turn || turn.state === 'interrupted' || turn.state === 'failed') {
          if (recovery) return ''
          throw Error('远端汇报会话失败或已中止')
        }
        if (turn.state !== 'completed') return
        return turn.items.map((i) => (i.kind === 'assistant' ? i.text : '')).join('\n')
      }
      const session = (await cc.listSessions(ref, true).catch(offline)).find((s) => s.id === target)
      if (!session) return recovery ? '' : undefined
      if (recovery) cancel = () => cc.stopAgentRun(ref, target)
      if (session.status === 'active' || session.statusUnconfirmed === true) return
      if (recovery) {
        if (session.statusUnconfirmed) throw Error('结果待核对：远端会话状态未知')
        return ''
      }
      const messages = cc.listMessages(target, ref)
      const last = messages.at(-1)
      if (
        !recovery &&
        last?.type === 'system' &&
        (last.remoteError || /失败|中止|取消|error/i.test(last.content))
      )
        throw Error('远端汇报会话失败或已中止')
      const index = messages.map((m) => m.type).lastIndexOf('user')
      return messages
        .slice(index + 1)
        .flatMap((m) => (m.type === 'agentText' ? [m.content] : []))
        .join('\n')
    }
    if (session) {
      const state = await poll(session, true).catch((error) => {
        if (!job.replaceSession || signal.aborted) throw error
        return undefined
      })
      if (state === undefined) {
        if (!job.replaceSession) throw Error('远端仍在运行')
        if (cancel)
          await Promise.resolve()
            .then(cancel)
            .catch(() => {})
      }
      signal.throwIfAborted()
      const found = await reconcile()
      archive(session)
      return found ?? { retryDispatch: true }
    }
    let pack = payload(job),
      count = 0
    if (codex && status.capabilities?.shell.pty) {
      const uploaded = await uploadTerminal(runtime, ref, pack, signal).catch((error: unknown) => {
        signal.throwIfAborted()
        if (error instanceof Error && error.message.startsWith('主机未安装 Node')) throw error
        pack = payload(job)
        return 0
      })
      if (typeof uploaded !== 'number') {
        if (uploaded.error) throw Error(uploaded.error)
        return uploaded
      }
      count = uploaded
    }
    const choice = codex
      ? await host.reportingRuntime(
          ref,
          hostOrder(runtime.settingsService?.getAll().runtimeOrders, ref.endpointId),
          signal,
        )
      : undefined
    const send = async (text: string) => {
      signal.throwIfAborted()
      if (!id || !codex)
        text =
          '如找不到 node，Unix 主机先执行以下路径探测（用 sh，后续命令沿用探测到的 PATH）。仍无 node 时仅回复 NODE_MISSING。\n' +
          nodePath +
          '\n' +
          text
      if (Buffer.byteLength(text) > 8000) throw Error('远端汇报消息过长')
      if (choice) {
        const check = () => signal.throwIfAborted()
        for (let attempt = 0; ; attempt++) {
          try {
            if (!id)
              id = sessionKey(
                await host.createSession(
                  {
                    ref,
                    harness: choice.harness,
                    model: choice.model,
                    text,
                    check,
                    delegatedMode: 'full',
                  },
                  choice.mode,
                ),
              )
            else
              await host.sendMessage({
                sessionId: id,
                text,
                check,
                delegatedMode: 'full',
                allowUnattended: true,
              })
            break
          } catch (e) {
            const failure = e as {
              code?: string
              createdSessionId?: string
              delivery?: { createdSessionId?: string }
            }
            const created = failure?.delivery?.createdSessionId ?? failure?.createdSessionId
            if (!id && created) {
              id = created
              remember?.(id)
              throw Error('结果待核对：远端会话已创建，首条消息送达状态未知')
            }
            signal.throwIfAborted()
            const detail = e instanceof Error ? e.message : ''
            const code = String(failure?.code ?? detail).toUpperCase()
            const timeout =
              /^(ETIMEDOUT|TIMEOUT)$/.test(code) || /timeout|timed out|超时/i.test(detail)
            if (/^(DELIVERY_UNKNOWN|HANDOFF_UNKNOWN)$/.test(code) || (id && timeout))
              throw Error('结果待核对：远端消息送达状态未知')
            if (/^(OFFLINE|ECONNRESET|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)$/.test(code))
              return offline()
            if (timeout || /^(STALE|BUSY|THREAD_BUSY)$/.test(code)) {
              if (attempt >= 2) throw Error('远端汇报暂不可用：' + (timeout ? '连接超时' : code))
              await online()
              await delay(1100 * 2 ** attempt, undefined, { signal })
              continue
            }
            const reason = [failure?.code ? code : '', detail]
              .filter((v, i, a) => v && a.indexOf(v) === i)
              .join(' ')
            throw Error(
              '远端汇报消息发送失败' +
                (reason && !hasActualDocumentSecret(reason) ? '：' + reason.slice(0, 240) : ''),
            )
          }
        }
        remember?.(id)
      } else {
        const sent = await cc.sendAgentMessage(
          ref,
          id,
          text,
          [],
          undefined,
          undefined,
          undefined,
          true,
        )
        if (!sent.success) throw Error('远端汇报消息发送失败')
      }
      for (;;) {
        await delay(1000, undefined, { signal })
        const output = await poll(id)
        if (output === undefined) continue
        if (/NODE_MISSING|node: (command )?not found|command not found: node/i.test(output))
          throw Error('主机未安装 Node.js，请安装后重试')
        if (!output.trim()) throw Error('远端汇报会话已结束，未返回结果')
        return output.trim()
      }
    }
    if (!codex) {
      const created = await cc.createSession(ref, '每日汇报', undefined, true)
      id = created.id
      model = created.reportEngine?.model
      harness = created.reportEngine?.harness
      remember?.(id)
      if (status.capabilities?.file.create && status.capabilities.file.delete)
        cache = await uploadCache(runtime, ref, id, pack, root).catch(() => undefined)
    }
    if (!count && !cache) {
      const chunks = pack.chunks(2400)
      count = chunks.length
      for (const part of chunks) await sendPart(part, send)
    }
    const engine = {
      harness: choice?.harness ?? harness ?? status.runtime ?? 'CCLink',
      model:
        model ??
        choice?.model ??
        (status.capabilityProbe?.response as { model?: string } | undefined)?.model,
    }
    const reply = await send(pack.start(engine, count, cache?.cache))
    const result = JSON.parse(reply.match(/RESULT (\{[^\n]*\})/)?.[1] ?? '{}')
    if (result.error) throw Error(String(result.error))
    if (job.action === 'run') {
      if (result.status === '昨日无新进展')
        return {
          status: result.status,
          reportedAt: typeof result.reportedAt === 'string' ? result.reportedAt : undefined,
        }
      const last = await github(job.config!, signal, false, runtime).catch(() => {
        throw Error(pending)
      })
      if (!covered(last))
        throw Error(
          result.status === '已汇报'
            ? '结果待核对：等待本次汇报回执更新'
            : '远端汇报失败：本次汇报回执不匹配',
        )
      return {
        status: '已汇报',
        reportedAt: last.reportedAt,
        notice: result.notice ? '采编期间项目有变化，将在下次汇报中采集' : undefined,
      }
    }
    return { config: binding.parse(result.config) }
  } finally {
    if (cache) await cache.cleanup().catch(() => {})
    if (id) archive(id)
    release()
  }
}
