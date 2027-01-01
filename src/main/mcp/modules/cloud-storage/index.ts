import type { Plan } from '../../../cloud-storage/transfer-plan'
import { z } from 'zod'
import { workspaceDirectoryIdentity } from '../../../workspace/workspace-output'
import { projectIdentity, executionRoot } from '../../../agent-core/tools/workspace-identity'
import type { StorageScope } from '../../../cloud-storage/service'
import {
  uploadInput,
  downloadInput,
  controlInput,
  transfersInput,
  type TransferInput,
  statusInput,
  listInput,
  bindInput,
  trashInput,
  type TrashInput,
  colabInput,
  searchInput,
  type BindInput,
  type QueryInput,
} from '../../../../shared/cloud-storage'
import { colabWorkspace } from '../../../agent-core/tools/run-access'
import type { CloudStorageService } from '../../../cloud-storage/service'
import { failure, DriveError } from '../../../cloud-storage/errors'
import type { ToolModule } from '../../types'

function inputSchema(schema: z.ZodObject) {
  const json = z.toJSONSchema(schema)
  const properties = { ...json.properties }
  delete properties.action
  return {
    type: 'object' as const,
    properties,
    required: json.required?.filter((k) => k !== 'action'),
  }
}
const actions = [
  {
    name: 'drive_status',
    description: '查询 Google Drive 连接状态、账号及最近核验的容量。',
    schema: statusInput,
    action: 'status',
  },
  {
    name: 'drive_list',
    description: '按目录 ID 分页列举 Google Drive 元数据，默认我的云端硬盘。',
    schema: listInput,
    action: 'list',
  },
  {
    name: 'drive_search',
    description: '递归搜索指定范围的文件和文件夹，name 包含匹配。返回 cursor 时可继续。',
    schema: searchInput,
    action: 'search',
  },
  {
    name: 'drive_colab_path',
    description: '核对 MyDrive 父链，按目录 ID 或当前绑定取得 Colab 路径。',
    schema: colabInput,
    action: 'colabPath',
  },
  {
    name: 'drive_bind',
    description:
      '将当前项目绑定到已有 folderId、用 create 指定新目录名或 unbind 解绑。三选一。可指定 Studio rootId。requestId 为本次请求 UUID。',
    schema: bindInput,
    action: 'bind',
  },
  {
    name: 'drive_download',
    description:
      '按需下载 Google Drive 单个普通文件到 destination 目录（默认本项目，允许绝对路径），可指定版本 version 和另存文件名 saveAs。requestId 为请求 UUID，不覆盖本机文件。',
    schema: downloadInput,
    action: 'download',
  },
  {
    name: 'drive_trash',
    description:
      '按 fileId 和 version 将单个云端文件移入 Google Drive 回收站并回读，不影响本机副本。',
    schema: trashInput,
    action: 'trash',
  },
  {
    name: 'drive_upload',
    description:
      '上传本机文件或目录。目录 folderMode 默认 archive (.tar.zst)，tree 保持原目录结构。filePath 相对执行目录或绝对路径，默认项目 exports，可选 folderId。policy 默认 update 同名更新，也可 copy 另存或 skip 跳过。requestId 为请求 UUID，默认保留原件，moveToTrash 为 true 时完整 MD5 核验后将本机原件移入废纸篓。',
    schema: uploadInput,
    action: 'upload',
  },
  {
    name: 'drive_transfer_control',
    description: '按 taskId 暂停、继续、重试或取消既有任务，禁止更换目标。',
    schema: controlInput,
    action: 'control',
  },
  {
    name: 'drive_transfers',
    description:
      '查询最近传输、进度及校验回执，按 taskId 精确查询或 before 毫秒时间翻页。目录任务可传 taskId 和 itemOffset（从 0 开始，每页 50 项）查看逐项回执。',
    schema: transfersInput,
    action: 'transfers',
  },
] as const
export function cloudStorageModule(service: () => CloudStorageService | undefined): ToolModule {
  const requests = new WeakMap<
    object,
    {
      input: TrashInput | QueryInput | BindInput | TransferInput
      plan?: Plan
      taskIds?: string[]
      signal: AbortSignal
      revision: number
      scope?: StorageScope
      name: string
      api: CloudStorageService
    }
  >()
  let lifetime = new AbortController()
  return {
    name: 'cloud-storage',
    onDisabled: () => {
      lifetime.abort()
      lifetime = new AbortController()
      service()?.queue.disable()
    },
    tools: actions.map(({ name, description, schema }) => ({
      name,
      description,
      annotations: {
        readOnlyHint: ![
          'drive_bind',
          'drive_trash',
          'drive_download',
          'drive_upload',
          'drive_transfer_control',
        ].includes(name),
        destructiveHint: name === 'drive_trash',
      },
      inputSchema: inputSchema(schema),
    })),
    isVisible: (ctx) => !!service() && !!colabWorkspace(ctx),
    async getExecutionPolicy(name, params, ctx) {
      const action = actions.find((a) => a.name === name)
      const api = service()
      if (!action || !api || 'action' in params) throw Error('云盘工具或参数无效')
      const input = action.schema.safeParse({ ...params, action: action.action })
      if (!input.success) throw Error('云盘参数无效')
      const workspace = colabWorkspace(ctx)
      if (!workspace) throw Error('工作空间失效')
      const root = projectIdentity(workspace),
        execution = executionRoot(workspace)
      const directory = workspaceDirectoryIdentity(root, { allowAlias: true }),
        checkout = workspaceDirectoryIdentity(execution, { allowAlias: true })
      const scope =
        directory && checkout
          ? {
              root,
              execution,
              directory,
              current: () =>
                workspaceDirectoryIdentity(root, { allowAlias: true }) === directory &&
                workspaceDirectoryIdentity(execution, { allowAlias: true }) === checkout,
            }
          : undefined
      if (!scope) throw Error('工作空间失效')
      const revision = api.revision
      const signal = AbortSignal.any([
        lifetime.signal,
        ...(ctx?.abortSignal ? [ctx.abortSignal] : []),
        ...(ctx?.sessionEndSignal ? [ctx.sessionEndSignal] : []),
      ])
      if (
        input.data.action === 'download' ||
        input.data.action === 'upload' ||
        input.data.action === 'control'
      ) {
        const plan = await api.prepare(
          input.data,
          scope,
          { trustedWorkspace: workspace },
          revision,
          signal,
        )
        requests.set(params, { signal, input: input.data, revision, scope, name, api, plan })
        const j = plan.job
        const destructive =
          (!!j.previous || !!j.moveToTrash) &&
          (input.data.action !== 'control' || ['resume', 'retry'].includes(input.data.operation))
        return {
          riskLevel: destructive ? 'destructive' : 'write',
          requireConfirmation: true,
          allowAlways: false,
          localTargets: {
            paths: [j.localPath],
            writes: j.direction === 'download' || j.moveToTrash ? [j.localPath] : undefined,
          },
          summary: [
            {
              label: 'Google Drive · ' + j.direction,
              value: JSON.stringify({
                account: api.connection.status().email,
                taskId: j.taskId,
                path: j.localPath,
                folderMode: j.folderMode,
                moveToTrash: j.moveToTrash,
                folderId: j.folderId,
                name: j.name,
                fileId: j.fileId,
                version: j.previous ?? j.version,
                action: input.data.action === 'control' ? input.data.operation : j.policy,
              }),
            },
          ],
        }
      }
      if (input.data.action === 'transfers') {
        const jobs = api.queue.list(input.data.taskId, input.data.before)
        requests.set(params, {
          signal,
          input: input.data,
          revision,
          scope,
          name,
          api,
          taskIds: jobs.map((j) => j.taskId),
        })
        return {
          riskLevel: 'read',
          requireConfirmation: false,
          localTargets: { paths: jobs.map((j) => j.localPath) },
        }
      }
      requests.set(params, { signal, input: input.data, revision, scope, name, api })
      if (input.data.action === 'trash')
        return {
          riskLevel: 'destructive',
          requireConfirmation: true,
          allowAlways: false,
          summary: [
            {
              label: '移入 Google Drive 回收站',
              value: JSON.stringify({ account: api.connection.status().email, ...input.data }),
            },
          ],
        }
      if (input.data.action === 'bind')
        return {
          riskLevel: 'write',
          requireConfirmation: true,
          allowAlways: false,
          summary: [
            {
              label: 'Google Drive 项目绑定',
              value: JSON.stringify({ account: api.connection.status().email, ...input.data }),
            },
          ],
        }
      return { riskLevel: 'read', requireConfirmation: false }
    },
    async execute(name, params, ctx) {
      const api = service(),
        request = requests.get(params)
      requests.delete(params)
      if (
        !api ||
        !request ||
        request.signal.aborted ||
        request.api !== api ||
        request.name !== name ||
        !request.scope?.current() ||
        api.revision !== request.revision ||
        !colabWorkspace(ctx)
      )
        return failure(new DriveError('stale'), 'tool')
      const { signal } = request
      const result =
        request.input.action === 'download' ||
        request.input.action === 'upload' ||
        request.input.action === 'control'
          ? await api.transfer(request.plan!)
          : request.input.action === 'trash'
            ? await api.trash(request.input, request.revision, request.scope, signal)
            : request.input.action === 'bind'
              ? await api.bind(request.input, request.revision, request.scope, signal)
              : await api.query(request.input, signal, request.scope, request.taskIds)
      if (result.ok && result.status.email)
        result.status.email = result.status.email.replace(/^.+@/, '***@')
      return result
    },
  }
}
