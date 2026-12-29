import { backendPlatforms } from '../../shared/backend-hosting'
import type { BackendHostingProvider } from './backend-hosting-provider'
import { Cloudflare } from './provider'
import { observe } from './observability'
import { Actions } from './workflow'

// Stateless per request. CloudService owns the queue, credential revisions and durable operations.
export const cloudflareProvider: BackendHostingProvider = {
  descriptor: backendPlatforms.cloudflare,
  verify: (account, token) => new Cloudflare(account, token).discover(true),
  discover: (account, token) => new Cloudflare(account, token).discover(),
  async inspect(target, token, operation) {
    const client = new Cloudflare(target.account, token)
    const observation = await client.inspect(target, operation)
    return { observation, receipt: client.receipt, versions: client.history }
  },
  async observe(target, token, action, current) {
    await new Cloudflare(target.account, token).assertResource(target)
    current()
    return observe(target, token, action)
  },
  matchRelease: (repository, token, target) => new Actions(repository, token).match(target),
  dispatch: (token, pipeline, op, previous) =>
    new Actions(pipeline.repository, token).dispatch(pipeline, op, previous),
  follow: (token, pipeline, op, inspection) =>
    new Actions(pipeline.repository, token).follow(
      pipeline,
      op,
      inspection.receipt,
      inspection.observation,
    ),
}
