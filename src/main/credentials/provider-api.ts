import { goUsage, type ModelProvider, type GoUsage } from '../../shared/model-connections'
import { verifiedModels } from '../runtime-components/opencode-manager'

type QueryObserver = (status: number | null, bytes: number, error?: unknown) => void

export async function readProviderJson(response: Response, received: (size: number) => void) {
  const data = await response.arrayBuffer()
  received(data.byteLength)
  return JSON.parse(new TextDecoder().decode(data))
}

async function read(url: string, key: string, signal?: AbortSignal, report?: QueryObserver) {
  const response = await fetch(url, {
    headers: url.startsWith('https://api.anthropic.com/')
      ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
      : { Authorization: 'Bearer ' + key },
    redirect: 'error',
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
  }).catch((error) => {
    report?.(null, 0, error)
    throw Error('服务商暂时不可达，请检查网络或代理')
  })
  report?.(response.status, 0)
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 401) throw Error('服务商拒绝此密钥，请核对账户')
    if (response.status === 403)
      throw Error(
        url.endsWith('/usage')
          ? '此密钥未获得 Go 订阅授权，请核对工作区及成员资格'
          : '服务商拒绝访问，请核对读取权限和工作区策略',
      )
    throw Error('服务商查询失败 HTTP ' + response.status)
  }
  try {
    if (!report) return await response.json()
    return await readProviderJson(response, (size) => report(response.status, size))
  } catch {
    throw Error('服务商返回了无效响应')
  }
}
export async function queryGo(
  key: string,
  signal?: AbortSignal,
  report?: QueryObserver,
): Promise<GoUsage> {
  const result = goUsage.safeParse(
    (await read('https://opencode.ai/inference/go/v1/usage', key, signal, report))?.usage,
  )
  if (!result.success) throw Error('无法确认 Go 订阅用量，已暂停')
  return result.data
}
export async function inspectProvider(provider: ModelProvider, key: string) {
  if (provider === 'openai') return { models: await verifiedModels(key) }
  const go = provider === 'opencode-go'
  const result = await read(
    go
      ? 'https://opencode.ai/console/api/v1/models'
      : provider === 'deepseek'
        ? 'https://api.deepseek.com/models'
        : 'https://api.anthropic.com/v1/models',
    key,
  )
  const quota = go ? await queryGo(key) : undefined
  const rows: unknown[] = go
    ? Object.keys(result?.['opencode-go']?.models ?? {})
    : Array.isArray(result?.data)
      ? result.data.map((row: { id?: string }) => row?.id)
      : []
  const accepted =
    provider === 'anthropic'
      ? /^claude-[a-z0-9.-]+$/
      : go
        ? /^(deepseek-v4(-?\.1)?-(pro|flash)(-\d+)?|kimi-k[0-9.]+|glm-[0-9.]+)$/
        : /^deepseek-(flash|pro|v4(?:\.1)?-(flash|pro)(?:-\d+)?)$/
  const models = [
    ...new Set(
      rows.filter(
        (id): id is string => typeof id === 'string' && id.length <= 100 && accepted.test(id),
      ),
    ),
  ].slice(0, 100)
  if (!models.length)
    throw Error(
      go
        ? '未找到可用的 Go 订阅模型，请核对工作区和模型区域设置'
        : '未返回兼容的模型，请检查密钥权限',
    )
  return { models, quota }
}
