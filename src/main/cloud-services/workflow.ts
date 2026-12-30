import { parse } from 'yaml'
import { z } from 'zod'
import { parseGitHubHttpsRepository } from '../../shared/git'
import {
  pipelineSchema,
  repositorySchema,
  type CloudDraft,
  type Deployment,
  type Pipeline,
  type Observation,
} from '../../shared/ipc/cloud-services'
import { GitExecutor } from '../git-backup/git-executor'
import { CloudError, request, type Cloudflare } from './provider'

export async function workspaceRepo(root: string) {
  const git = new GitExecutor({ isolatedConfig: true, timeoutMs: 5000 })
  try {
    const run = async (args: string[]) => (await git.run(root, args)).stdout.trim()
    if ((await run(['rev-parse', '--show-toplevel'])) === root) {
      const url = await run(['config', '--local', '--get-all', 'remote.origin.url'])
      const parsed = parseGitHubHttpsRepository(
        url.replace(/^git@github\.com:/, 'https://github.com/'),
      )
      if (parsed) return repositorySchema.parse(parsed.owner + '/' + parsed.name)
    }
  } catch {
    /* Never surface raw git config or errors. */
  }
  throw new CloudError('repo', '请先为项目根目录配置唯一的 GitHub origin 仓库')
}

const sha = z.string().regex(/^[a-f0-9]{40}$/)
const runSchema = z.object({
  id: z.number().int().positive(),
  head_sha: sha,
  path: z.string(),
  display_title: z.string(),
  event: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
})
const healthStep = 'CCLink health'
export class Actions {
  constructor(
    private repo: string,
    private token: string,
  ) {}
  private api(path: string, body?: object) {
    return request('https://api.github.com/repos/' + this.repo + '/' + path, this.token, body)
  }
  async match(target: CloudDraft) {
    if (target.kind !== 'Worker') throw new CloudError('readonly', '仅 Worker 支持部署')
    const workflow = 'cclink-' + target.environment + '-' + target.key + '.yml'
    const path = '.github/workflows/' + workflow
    const commit = z.object({ sha }).parse(await this.api('commits/main')).sha
    const info = z
      .object({ state: z.literal('active'), path: z.literal(path) })
      .safeParse(await this.api('actions/workflows/' + workflow))
    if (!info.success) throw new CloudError('pipeline', '工作流未启用或路径不匹配')
    const file = z
      .object({ encoding: z.literal('base64'), content: z.string().max(128000) })
      .parse(await this.api('contents/' + path + '?ref=' + commit))
    const required = z.object({ required: z.literal(true), type: z.literal('string') })
    const schema = z.object({
      'run-name': z.literal('CCLink ${{ inputs.operation }}'),
      on: z.object({
        workflow_dispatch: z.object({
          inputs: z.object({
            operation: required,
            sha: required,
            previous: required,
            rollback: z
              .object({
                required: z.literal(false),
                type: z.literal('string'),
                default: z.literal('').optional(),
              })
              .optional(),
          }),
        }),
      }),
      env: z.object({
        CLOUDFLARE_ACCOUNT_ID: z.literal(target.account),
        WORKER: z.literal(target.key),
        STAGE: z.literal(target.environment),
        HEALTH_URL: pipelineSchema.shape.health,
      }),
      concurrency: z.object({
        group: z.literal('cclink-' + target.account + '-' + target.key),
        'cancel-in-progress': z.literal(false),
      }),
      jobs: z.object({
        deploy: z.object({
          if: z.literal(
            "github.ref == 'refs/heads/main' && github.sha == inputs.sha && github.run_attempt == 1",
          ),
          environment: z.literal(target.environment),
          steps: z.array(
            z.object({
              name: z.string().optional(),
              env: z.unknown().optional(),
              run: z.unknown().optional(),
            }),
          ),
        }),
      }),
    })
    const parsed = schema.safeParse(
      parse(Buffer.from(file.content, 'base64').toString('utf8'), { maxAliasCount: 0 }),
    )
    if (!parsed.success || !parsed.data.jobs.deploy.steps.some((s) => s.name === healthStep))
      throw new CloudError('mismatch', '工作流的目标、环境、并发保护或健康检查与 CCLink 约定不匹配')
    const pipeline = { repository: this.repo, workflow, health: parsed.data.env.HEALTH_URL }
    if (
      target.pipeline &&
      (target.pipeline.repository !== this.repo ||
        target.pipeline.workflow !== workflow ||
        target.pipeline.health !== pipeline.health)
    )
      throw new CloudError('drift', '部署配置已变化，请重新关联')
    return {
      pipeline,
      sha: commit,
      supportsRollback:
        !!parsed.data.on.workflow_dispatch.inputs.rollback &&
        parsed.data.jobs.deploy.steps.some(
          (step) =>
            z.object({ ROLLBACK: z.literal('${{ inputs.rollback }}') }).safeParse(step.env)
              .success &&
            typeof step.run === 'string' &&
            step.run.includes('$ROLLBACK'),
        ),
    }
  }
  async dispatch(pipeline: Pipeline, op: Deployment, previous: string) {
    const data = await this.api('actions/workflows/' + pipeline.workflow + '/dispatches', {
      ref: 'main',
      inputs: {
        operation: op.operation,
        sha: op.sha,
        previous,
        ...(op.rollback ? { rollback: op.rollback } : {}),
      },
    })
    return z.object({ workflow_run_id: z.number().int().positive() }).parse(data).workflow_run_id
  }
  async follow(
    pipeline: Pipeline,
    op: Deployment,
    receipt: Cloudflare['receipt'],
    live: Observation,
  ) {
    const title = 'CCLink ' + op.operation
    const matches = (run: z.infer<typeof runSchema>) =>
      run.display_title === title &&
      run.event === 'workflow_dispatch' &&
      run.path === '.github/workflows/' + pipeline.workflow
    const run = op.run
      ? runSchema.parse(await this.api('actions/runs/' + op.run))
      : z
          .object({ workflow_runs: z.array(runSchema) })
          .parse(
            await this.api(
              // main can advance between review and dispatch. Check the SHA after locating the run.
              'actions/workflows/' +
                pipeline.workflow +
                '/runs?event=workflow_dispatch&per_page=100',
            ),
          )
          .workflow_runs.find(matches)
    if (!run || !matches(run) || (op.run && run.id !== op.run))
      throw new CloudError('unknown', '暂未找到本次操作对应的运行，只能重查，不能重复部署')
    op.run = run.id
    if (run.status !== 'completed') {
      op.phase =
        run.status === 'waiting' ? 'waiting' : run.status === 'in_progress' ? 'running' : 'queued'
      return
    }
    op.result = run.conclusion ?? 'unknown'
    if (run.head_sha !== op.sha) {
      op.phase = 'failed'
      op.result = '提交已变化'
      return
    }
    if (receipt === 'superseded') {
      op.phase = 'superseded'
      return
    }
    // A run can fail after traffic moves. A missing jobs response must not
    // release the deployment lock or erase previously observed live evidence.
    op.phase =
      run.conclusion === 'success' || receipt === 'current' || op.version ? 'checking' : 'failed'
    if (receipt !== 'current' || !live.version || live.traffic !== 100) return
    if (op.rollback && op.rollback !== live.version) {
      op.result = '回滚版本不匹配，请核对流量并重查'
      return
    }
    op.version = live.version
    const jobs = z
      .object({
        jobs: z.array(
          z.object({
            steps: z
              .array(z.object({ name: z.string(), conclusion: z.string().nullable() }))
              .optional(),
          }),
        ),
      })
      .parse(await this.api('actions/runs/' + op.run + '/jobs?per_page=100'))
    const health = jobs.jobs.flatMap((j) => j.steps ?? []).filter((s) => s.name === healthStep)
    if (health.length !== 1 || !health[0].conclusion) return
    if (health[0].conclusion === 'success' && run.conclusion === 'success') op.phase = 'verified'
    else if (health[0].conclusion === 'failure' || run.conclusion !== 'success')
      op.phase = 'abnormal'
  }
}
