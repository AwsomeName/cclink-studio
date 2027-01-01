import { createHash } from 'node:crypto'
import { z } from 'zod'
import { CloudError, request } from '../cloud-services/provider'
import { deployment, type Note } from '../../shared/personal-memory'

const item = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  key: z.string(),
  warnings: z.array(z.unknown()).nullish(),
  source_id: z.literal('builtin').nullish(),
  status: z
    .enum(['queued', 'running', 'completed', 'error', 'outdated', 'skipped'])
    .default('queued'),
})
const endpoint = z.object({
  public_endpoint_params: z.object({ enabled: z.literal(false) }).nullish(),
  public_endpoint: z.union([z.literal(false), z.object({ enabled: z.literal(false) })]).nullish(),
  public_endpoint_enabled: z.literal(false).nullish(),
})
function assertPrivate(value: unknown) {
  if (!endpoint.safeParse(value).success)
    throw new CloudError('public', '请关闭知识库公开端点，已停止上传，仍可撤回')
}
const config = {
  public_endpoint_params: { enabled: false },
  cache: false,
  rewrite_query: false,
  reranking: false,
  index_method: { vector: true, keyword: true },
  indexing_options: { keyword_tokenizer: 'trigram', file_summary: false, use_ocr: false },
  custom_metadata: ['scope_workspace', 'scope_agent'].map((field_name) => ({
    field_name,
    data_type: 'text',
  })),
}
const path = 'ai-search/namespaces/default/instances'
export const workspaceHash = (id: string) =>
  createHash('sha256').update(id).digest('hex').slice(0, 32)
export const knowledgeKey = (e: Pick<Note, 'id' | 'version'>) => e.id + '.v' + e.version + '.md'
export class KnowledgeClient {
  private readonly url: string
  constructor(
    account: string,
    private instance: string,
    private token: () => string,
  ) {
    deployment.shape.name.parse(instance)
    this.url =
      'https://api.cloudflare.com/client/v4/accounts/' +
      deployment.shape.account.parse(account) +
      '/' +
      path
  }
  private async call<T>(
    suffix: string,
    schema: z.ZodType<T>,
    body?: object,
    options?: Parameters<typeof request>[3],
  ) {
    const raw = await request(this.url + suffix, this.token(), body, options)
    if (raw === null && options?.method === 'DELETE') return null as T
    const parsed = z.object({ success: z.literal(true), result: schema }).safeParse(raw)
    if (!parsed.success) throw new CloudError('response', 'AI Search 响应无法核实')
    return parsed.data.result as T
  }
  async create() {
    const body = { id: this.instance, ...config }
    const id = z.object({ id: z.literal(this.instance) })
    try {
      assertPrivate(await this.call('', id.passthrough(), body))
    } catch (e) {
      if (!(e instanceof CloudError && e.code === 'http-400' && e.codes.includes(7022))) throw e
      const match = await this.call(
        '/' + this.instance,
        id
          .extend({
            cache: z.literal(false),
            rewrite_query: z.literal(false),
            reranking: z.literal(false),
            index_method: z.object({ vector: z.literal(true), keyword: z.literal(true) }),
            indexing_options: z.object({
              keyword_tokenizer: z.literal('trigram'),
              file_summary: z.literal(false),
              use_ocr: z.literal(false),
            }),
            custom_metadata: z
              .array(z.object({ field_name: z.string(), data_type: z.literal('text') }))
              .length(2),
            source: z.null().optional(),
            type: z.enum(['builtin', 'managed']).nullish(),
          })
          .passthrough(),
      )
      assertPrivate(match)
      if (
        !config.custom_metadata.every((x) =>
          match.custom_metadata.some((y) => x.field_name === y.field_name),
        )
      )
        throw new CloudError('config', '同名知识库配置不一致，已停止')
    }
  }
  private async verifyPrivate() {
    assertPrivate(
      await this.call(
        '/' + this.instance,
        z.object({ id: z.literal(this.instance) }).passthrough(),
      ),
    )
  }
  private get items() {
    return '/' + this.instance + '/items'
  }
  async lookup(key: string) {
    const rows = await this.call(
      this.items + '?key=' + encodeURIComponent(key) + '&source=builtin',
      z.array(item).max(1),
    )
    if (rows.length && rows[0].key !== key) throw new CloudError('item', '知识库文件名不匹配')
    return rows[0]
  }
  async upload(e: Note, current: () => Promise<boolean>) {
    await this.verifyPrivate()
    if (!(await current())) return
    const key = knowledgeKey(e)
    const body = new FormData()
    body.append(
      'file',
      new Blob(['# ' + e.title + '\n\n' + e.text], { type: 'text/markdown' }),
      key,
    )
    body.append(
      'metadata',
      JSON.stringify({
        scope_workspace: e.workspace ? workspaceHash(e.workspace) : 'all',
        scope_agent: e.agent ?? 'all',
      }),
    )
    try {
      return await this.call(this.items, item.extend({ key: z.literal(key) }), body)
    } catch (err) {
      if (
        !(
          err instanceof CloudError &&
          (['network', 'timeout', 'response', 'http-409'].includes(err.code) ||
            err.codes.includes(7042))
        )
      )
        throw err
      const recovered = await this.lookup(key)
      if (!recovered) throw err
      return recovered
    }
  }
  status(id: string, key: string) {
    return this.call(this.items + '/' + id, item.extend({ id: z.literal(id), key: z.literal(key) }))
  }
  async remove(id: string) {
    try {
      await this.call(this.items + '/' + id, z.unknown(), undefined, { method: 'DELETE' })
    } catch (e) {
      if (!(e instanceof CloudError && e.code === 'http-404')) throw e
    }
  }
  async search(query: string, workspace: string, agent: string, signal?: AbortSignal) {
    const result = await this.call(
      '/' + this.instance + '/search',
      z.object({ chunks: z.array(z.unknown()) }),
      {
        query,
        ai_search_options: {
          cache: { enabled: false },
          query_rewrite: { enabled: false },
          reranking: { enabled: false },
          retrieval: {
            retrieval_type: 'hybrid',
            max_num_results: 20,
            return_on_failure: false,
            filters: {
              scope_workspace: { $in: ['all', workspaceHash(workspace)] },
              scope_agent: { $in: ['all', agent] },
            },
          },
        },
      },
      { signal, timeoutMs: 3000 },
    )
    const chunk = z.object({ item: z.object({ key: z.string().min(1) }) })
    return result.chunks.flatMap((c) => {
      const parsed = chunk.safeParse(c)
      return parsed.success ? [parsed.data.item.key] : []
    })
  }
}
