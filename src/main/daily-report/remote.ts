import { ProjectDisconnectedError, type BackgroundRead } from '../fs/project-files'
import { ProjectFileError } from '../../shared/project-file-error'
import { sameWorkspaceIdentity } from '../../shared/workspace-ref'
import { tmpdir } from 'node:os'
import { cliEnvironment } from '../workspace/project-hub-cli'
import { createHash } from 'node:crypto'
import { hostOrder } from '../../shared/runtime-order'
import { githubTransport } from '../workspace/project-hub-github'
import { diagnostic, ReportFailure, withSignal } from './diagnostic'
import {
  terminalOrigin,
  missingResult,
  nodePath,
  payload,
  uploadCache,
  uploadTerminal,
  sendPart,
  cleanupCache,
} from './transport'
export { instructions } from './transport'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { binding, type Binding } from '../../shared/daily-report'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { sessionKey } from '../codexhost/codexhost-session-key'
import { hasActualDocumentSecret } from '../workspace/hub-journal-evidence'
import {
  sameRepository,
  type Job,
  type RegisteredProject,
  type ReportProgress,
  type Result,
} from './host'

function ccFailure(error: unknown, sending: boolean): never {
  const { remoteError: reason, error: detail } = (error ?? {}) as {
    remoteError?: import('../../shared/remote-error').RemoteError
    error?: string
  }
  const code = reason?.code ?? ''
  if (/OFFLINE|TRANSPORT_UNAVAILABLE|DISCONNECTED/.test(code)) throw new ReportFailure('offline')
  if (
    sending &&
    (/DELIVERY_UNKNOWN|HANDOFF_UNKNOWN|TIMEOUT|TRANSPORT_SEND_FAILED/.test(code) ||
      (reason?.layer === 'transport' && reason.retryable))
  )
    throw new ReportFailure('unknown', '远端消息送达状态未知 ' + code)
  if (reason?.retryable || (reason?.layer === 'transport' && code.includes('TIMEOUT')))
    throw new ReportFailure('transient', code)
  throw Error(
    (sending ? '远端汇报消息发送失败：' : '远端汇报会话创建失败：') +
      diagnostic(detail ?? reason?.message ?? error),
  )
}
function receiptFailure(e: Error) {
  const reason =
    e.message === 'not-found'
      ? '等待本次汇报回执更新'
      : e.message.startsWith('网络')
        ? '本机无法访问 GitHub 核验回执，网络暂时不可用'
        : e.message.startsWith('汇报记录')
          ? e.message
          : '本机无法访问 GitHub 核验回执，请检查 GitHub 登录与仓库读取权限'
  return Error('结果待核对：' + reason)
}
// gh's raw output can fail on non-UTF-8 image bytes. Both transports use the
// GitHub Contents JSON envelope and decode the binary payload only once here.
export function decodeReportFile(response: unknown) {
  const file = response as { encoding?: unknown; content?: unknown; size?: unknown } | null
  if (file?.encoding !== 'base64' || typeof file.content !== 'string') return
  const bytes = Buffer.from(file.content, 'base64')
  if (file.size !== undefined && file.size !== bytes.length) return
  return bytes
}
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
  const url = 'repos/' + repo + (path ? '/contents/' + path : '')
  if (token) {
    try {
      const response = await githubTransport(token, signal)(url)
      if (!path) return Buffer.from(JSON.stringify(response))
      const bytes = decodeReportFile(response)
      if (bytes) return bytes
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
      ['api', '--hostname', 'github.com', endpoint, '-H', 'Accept: application/vnd.github+json'],
      {
        signal,
        encoding: 'buffer',
        maxBuffer: 2 * 1024 * 1024,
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
    const { stdout } = await cli(url)
    if (!path) return stdout
    const bytes = decodeReportFile(JSON.parse(stdout.toString()))
    if (!bytes) throw Error('汇报记录格式无效，请检查文件大小与编码')
    return bytes
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('汇报记录')) throw e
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
  const invalid = Error('汇报记录格式无效，请检查 latest.json')
  if (data.length > 32000 || hasActualDocumentSecret(data.toString())) throw invalid
  let last
  try {
    last = JSON.parse(data.toString())
  } catch {
    throw invalid
  }
  if (
    !last ||
    typeof last.runId !== 'string' ||
    !last.runId ||
    typeof last.reportedAt !== 'string' ||
    last.projectId !== projectId ||
    !/^\d{4}-\d\d-\d\d$/.test(last.reportDate) ||
    !(await sameRepository(last.repo, repo, async (name) =>
      JSON.parse((await contents(runtime, name, '', signal)).toString()),
    ))
  )
    throw invalid
  if (!preview) return last
  const body = (await get(last.reportDate + '.md')).toString()
  if (Buffer.byteLength(body) > 512 * 1024 || hasActualDocumentSecret(body)) throw Error()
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
  progress?: ReportProgress,
): Promise<Result> {
  const codex = ref.transport === 'codexhost'
  const host = runtime.codexHostSessionService!,
    cc = runtime.cclinkRemoteService!
  const provider = codex ? runtime.codexHostRemoteProvider : cc
  const offline = () => {
    throw new ReportFailure('offline')
  }
  const covered = (receipt: { runId: string; reportDate: string }) =>
    receipt.runId === job.runId || !!(job.date && receipt.reportDate > job.date)
  const reconcile = async () => {
    const receipt = await github(job.config!, signal, false, runtime).catch((e) => {
      if (e.message === 'not-found') return null
      throw receiptFailure(e)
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
  if ((session || job.verifyOnly) && job.runId) {
    progress?.(1, 4, '核对上次远端汇报回执')
    const found = await reconcile()
    if (found) {
      if (root && !codex && cc) await cleanupCache(runtime, ref, root).catch(() => {})
      return found
    }
  }
  if (job.verifyOnly) throw new ReportFailure('unknown', '等待本次汇报回执更新')
  progress?.(session ? 2 : 1, 4, '连接远端主机')
  if (!provider) return offline()
  const onlineStatus = async (signal: AbortSignal, check?: () => void) => {
    if (!codex && (job.action === 'run' || job.wake))
      await withSignal(signal, cc.connect().catch(offline))
    check?.()
    const status = await withSignal(signal, provider.getStatus(ref).catch(offline))
    check?.()
    if (check && (!status.ref || !sameWorkspaceIdentity(status.ref, ref)))
      throw new ProjectFileError('stale')
    if (status.state !== 'online') return offline()
    return status
  }
  const readProject = async ({ signal, check, readText }: BackgroundRead): Promise<Result> => {
    const status = await onlineStatus(signal, check)
    check()
    const read = async (path: string) => {
      try {
        const content = await readText(path)
        check()
        return content
      } catch (error) {
        check()
        if (error instanceof ProjectFileError) {
          if (error.code === 'not-found') return
          if (error.code === 'stale') throw error
        }
        const detail = error instanceof Error ? error.message : ''
        if (/offline|离线|断开/i.test(detail)) return offline()
        if (/timeout|network|connect|网络|超时/i.test(detail)) throw Error('网络暂时不可用')
        throw Error('远程文件接口不可用，请检查主机权限')
      }
    }
    if (job.action === 'read') {
      const raw = await read('.cclink-studio/daily-report.json')
      check()
      if (raw === undefined) return {}
      return { config: binding.parse(JSON.parse(raw)) }
    }
    // The current Host status contract exposes the branch but not its URL.
    if (codex && runtime.codexHostRemoteProvider?.readGit) {
      const git = await withSignal(
        signal,
        runtime.codexHostRemoteProvider.readGit({ ref, action: 'status' }, signal),
      )
      check()
      if (git.kind === 'error' && git.code === 'not-repository') return {}
    }
    const config = await read('.git/config').catch((e) => {
      check()
      if (e instanceof ReportFailure || e instanceof ProjectFileError) throw e
      return undefined
    })
    check()
    let url = config
      ?.split(/^[ \t]*\[/m)
      .find((section) => /^remote "origin"\]\s*$/im.test(section))
      ?.match(/^\s*url\s*=\s*(.+?)\s*$/im)?.[1]
    if (!url && codex && status.capabilities?.shell?.pty)
      url = await withSignal(signal, terminalOrigin(runtime, ref, signal)).catch(() => undefined)
    check()
    const origin = url?.match(
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i,
    )?.[1]
    if (!origin) return { notice: '无法自动识别，请手填项目标识' }
    const find = (projects: RegisteredProject[] = []) => {
      const found = projects.filter(
        (p) => !p.archived && p.repo?.toLowerCase() === origin.toLowerCase(),
      )
      return found.length === 1 ? found[0].id : undefined
    }
    const cached = find(job.registry)
    if (cached) return { match: cached }
    const data = JSON.parse(
      (
        await withSignal(signal, contents(runtime, job.repo!, 'projects/registry.json', signal))
      ).toString(),
    )
    check()
    return { match: find(data.projects) }
  }
  if (job.action === 'read' || job.action === 'match') {
    if (!runtime.projectFiles) throw new ProjectFileError('unavailable')
    try {
      return await runtime.projectFiles.background(ref, signal, readProject)
    } catch (error) {
      if (error instanceof ProjectDisconnectedError) return offline()
      throw error
    }
  }
  const status = await onlineStatus(signal)
  signal.throwIfAborted()
  if (root && !codex) await cleanupCache(runtime, ref, root).catch(() => {})
  const release = codex ? host.pinMachine(ref.endpointId) : () => {}
  let terminalFailure = ''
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
        if (view.removed) {
          if (recovery) return ''
          throw Error('远端汇报会话已移除')
        }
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
      ) {
        if (last.remoteError) ccFailure(last, true)
        throw Error('远端汇报会话失败或已中止：' + diagnostic(last.content))
      }
      const index = messages.map((m) => m.type).lastIndexOf('user')
      return messages
        .slice(index + 1)
        .flatMap((m) => (m.type === 'agentText' ? [m.content] : []))
        .join('\n')
    }
    if (session) {
      progress?.(3, 4, '核对远端会话状态')
      const state = await poll(session, true).catch((error) => {
        if (!job.replaceSession || signal.aborted) throw error
        return undefined
      })
      if (state === undefined) {
        if (!job.replaceSession) throw new ReportFailure('running')
        if (cancel)
          await Promise.resolve()
            .then(cancel)
            .catch(() => {})
      }
      signal.throwIfAborted()
      progress?.(4, 4, '核验远端汇报回执')
      const found = await reconcile()
      archive(session)
      return found ?? { retryDispatch: true }
    }
    const closing = job.action === 'bind' && !job.config?.enabled
    progress?.(2, 4, closing ? '派发远端关闭配置' : '上传脚本并派发远端执行')
    let pack = payload(job),
      count = 0
    let total = 4
    let selection: ReturnType<typeof host.reportingRuntime> | undefined
    const selectRuntime = () =>
      (selection ??= host.reportingRuntime(
        ref,
        hostOrder(runtime.settingsService?.getAll().runtimeOrders, ref.endpointId),
        signal,
      ))
    if (codex && status.capabilities?.shell?.pty) {
      const onPreflight = () => {
        if (job.action !== 'run') {
          progress?.(
            3,
            total,
            closing ? '等待远端同步关闭配置' : '等待远端核对 GitHub 权限、项目标识和配置',
          )
          return
        }
        total = 5
        progress?.(3, total, '远端检查项目变更')
      }
      const uploaded = await uploadTerminal(
        runtime,
        ref,
        pack,
        signal,
        onPreflight,
        selectRuntime,
      ).catch((error: unknown) => {
        signal.throwIfAborted()
        // Runtime refusal is not a transport failure. Never retry it via an AI conversation.
        if (selection || (error instanceof Error && error.message.startsWith('主机未安装 Node')))
          throw error
        terminalFailure = diagnostic(error)
        pack = payload(job)
        return 0
      })
      if (typeof uploaded !== 'number') {
        if (uploaded.error) throw Error(uploaded.error)
        return uploaded
      }
      if (total === 5) progress?.(3, total, '派发远端汇报执行')
      count = uploaded
    }
    const choice = codex ? await selectRuntime() : undefined
    let uploadedParts = count > 0
    let canContinue = false
    const send = async (text: string, executing = false, cleanupSignal?: AbortSignal) => {
      // Only a completed reply permits another turn. A failed dispatch or poll never does.
      canContinue = false
      const stop = cleanupSignal ?? signal
      stop.throwIfAborted()
      if (!id || !codex)
        text =
          '如找不到 node，Unix 主机先执行以下路径探测（用 sh，后续命令沿用探测到的 PATH）。仍无 node 时仅回复 NODE_MISSING。\n' +
          nodePath +
          '\n' +
          text
      if (Buffer.byteLength(text) > 8000) throw Error('远端汇报消息过长')
      if (choice) {
        const check = () => stop.throwIfAborted()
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
            if (cleanupSignal) throw e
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
            stop.throwIfAborted()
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
        if (!cleanupSignal) remember?.(id)
      } else {
        const sent = await cc
          .sendAgentMessage(ref, id, text, [], undefined, undefined, undefined, true)
          .catch((e) => ccFailure(e, true))
        if (!sent.success) ccFailure(sent, true)
      }
      if (executing) {
        const waiting = closing
          ? '等待远端同步关闭配置'
          : job.action === 'run'
            ? '等待远端执行完成'
            : '等待远端核对 GitHub 权限、项目标识和配置'
        progress?.(total - 1, total, waiting)
      }
      for (;;) {
        await delay(1000, undefined, { signal: stop })
        const output = await poll(id)
        if (output === undefined) continue
        canContinue = executing || !/\bRESULT\s+\{.*\}/.test(output)
        if (!executing && /\bOK[ \t]+0[ \t]+[a-f0-9]{64}\b/i.test(output)) uploadedParts = true
        return output.trim()
      }
    }
    const cleanupParts = async () => {
      if (!id || !uploadedParts || !canContinue || signal.aborted || cache) return
      const limit = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
      await withSignal(limit, send(pack.cleanup(), false, limit)).catch(() => {})
    }
    if (!codex) {
      const created = await cc
        .createSession(ref, '每日汇报', undefined, true)
        .catch((e) => ccFailure(e, false))
      id = created.id
      model = created.reportEngine?.model
      harness = created.reportEngine?.harness
      remember?.(id)
      if (status.capabilities?.file?.create && status.capabilities.file.delete)
        cache = await uploadCache(runtime, ref, id, pack, root).catch(() => undefined)
    }
    if (!count && !cache) {
      const chunks = pack.chunks(2400)
      count = chunks.length
      try {
        for (const part of chunks) {
          await sendPart(part, send)
          uploadedParts = true
        }
      } catch (error) {
        await cleanupParts()
        throw error
      }
    }
    const engine = {
      harness: choice?.harness ?? harness ?? status.runtime ?? 'CCLink',
      model:
        model ??
        choice?.model ??
        (status.capabilityProbe?.response as { model?: string } | undefined)?.model,
    }
    const reply = await send(pack.start(engine, count, cache?.cache), true)
    let result
    for (const line of reply.split(/\r?\n/).reverse()) {
      const json = line.match(/\bRESULT\s+(\{.*\})/)?.[1]
      if (!json) continue
      try {
        result = JSON.parse(json)
        break
      } catch {
        continue
      }
    }
    if (!result || result.error) {
      const failure = result ? Error(diagnostic(result.error)) : missingResult(reply)
      if (job.action === 'run') {
        const found = await reconcile().catch((e: Error) => {
          throw Error(e.message + '；' + failure.message)
        })
        if (found) return found
      }
      if (!result) await cleanupParts()
      throw failure
    }
    if (job.action === 'run') {
      if (result.status === '昨日无新进展')
        return {
          status: result.status,
          ...(result.notice === '测试汇报已隔离，未写入正式日报' ? { notice: result.notice } : {}),
          reportedAt: typeof result.reportedAt === 'string' ? result.reportedAt : undefined,
        }
      progress?.(total, total, '核验远端汇报回执')
      const last = await github(job.config!, signal, false, runtime).catch((e) => {
        throw receiptFailure(e)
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
  } catch (error) {
    if (terminalFailure) throw Error(diagnostic(error) + '；终端：' + terminalFailure)
    throw error
  } finally {
    if (cache) await cache.cleanup().catch(() => {})
    if (id) archive(id)
    release()
  }
}
