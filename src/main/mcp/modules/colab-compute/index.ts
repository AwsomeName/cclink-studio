import { z } from 'zod'
import { jobInput, sessionInput, colabId, gpuOptions } from '../../../../shared/colab-compute'
import { colabWorkspace } from '../../../agent-core/tools/run-access'
import { failure, type ColabComputeService } from '../../../colab-compute/service'
import type { ToolModule } from '../../types'

const properties = (schema: z.ZodObject) => z.toJSONSchema(schema, { io: 'input' }).properties ?? {}
const manage = z.object({
  action: z.enum(sessionInput.options.map((o) => o.shape.action.value)),
  name: colabId,
  ...gpuOptions,
  script: jobInput.shape.script,
  local: z.string(),
  remote: z.string(),
})
export function colabModule(service: () => ColabComputeService | undefined): ToolModule {
  // Pin the observed account and endpoint across the broker's asynchronous approval.
  const targets = new WeakMap<object, { revision?: number; endpoint?: string }>()
  const write = { readOnlyHint: false, destructiveHint: true }
  return {
    name: 'colab-compute',
    tools: [
      {
        name: 'colab_status',
        description:
          '查看本机 Colab CLI、脱敏账号、CU、活跃实例和最近任务。未登录请用户在本机终端运行 colab whoami。',
        annotations: { readOnlyHint: true, destructiveHint: false },
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'colab_run_job',
        description:
          '消耗 CU 在 Colab 运行当前工作空间的 Python 脚本。args 仅在未传 uploads/downloads 的单脚本模式下可用（不含 --env）。需要传文件时用 uploads 和 downloads（local 工作空间文件、remote 云端路径）。结束、失败、取消均尝试释放，检查 cleanup_failed。',
        annotations: write,
        inputSchema: {
          type: 'object',
          properties: properties(jobInput),
          required: ['gpu', 'script'],
        },
      },
      {
        name: 'colab_session_manage',
        description:
          '管理 Colab 实例。create 传 name 和 gpu，持续消耗 CU。exec 传 name、script（Python 脚本，不支持 notebook）。upload/download 传 name、local、remote。stop 传 name（孤儿卡传 endpoint）。stop_all 停止当前账号全部实例，含外部实例。',
        annotations: write,
        inputSchema: { type: 'object', properties: properties(manage), required: ['action'] },
      },
    ],
    isVisible: (ctx) => !!service() && !!colabWorkspace(ctx),
    getExecutionPolicy(name, params) {
      if (name === 'colab_status') {
        z.strictObject({}).parse(params)
        return { riskLevel: 'read', requireConfirmation: false }
      }
      const input = name === 'colab_run_job' ? jobInput.parse(params) : sessionInput.parse(params)
      const snapshot = service()?.snapshot
      const endpoint =
        'action' in input && 'name' in input && input.action !== 'create'
          ? snapshot?.instances.find((s) => s.name === input.name || s.endpoint === input.name)
              ?.endpoint
          : undefined
      targets.set(params, { revision: snapshot?.accountRevision, endpoint })
      return {
        userConfirmation: true,
        requireConfirmation: true,
        allowAlways: false,
        riskLevel: 'destructive',
        summary: [
          {
            label: 'Colab · 可能消耗 CU 或丢失云端数据',
            value: JSON.stringify({ account: snapshot?.account, endpoint, ...input }),
            monospace: true,
          },
        ],
      }
    },
    async execute(name, params, ctx) {
      const workspace = colabWorkspace(ctx)
      const api = service()
      if (!workspace || !api) throw Error('本轮未绑定本地工作空间或 Colab 不可用')
      const signal = ctx?.sessionEndSignal ?? ctx?.abortSignal
      signal?.throwIfAborted()
      try {
        if (name === 'colab_status') {
          const snapshot = await api.refresh()
          return snapshot.probe === 'ready'
            ? snapshot
            : { ok: false, code: snapshot.probe, error: snapshot.diagnostic, snapshot }
        }
        if (!ctx?.confirmationGranted) throw Error('缺少本轮宿主授权')
        const target = targets.get(params)
        targets.delete(params)
        if (target?.revision !== undefined && target.revision !== api.snapshot.accountRevision)
          return { ok: false, code: 'ACCOUNT_CHANGED', error: 'Colab 账号已变化，请重新确认' }
        if (name === 'colab_run_job')
          return await api.runJob(
            jobInput.parse(params),
            workspace.rootPath,
            ctx.agentBackend ?? 'agent',
            signal,
          )
        return await api.manage(
          sessionInput.parse(params),
          workspace.rootPath,
          signal,
          target?.endpoint,
        )
      } catch (e) {
        return { ok: false, ...failure(e) }
      }
    },
  }
}
