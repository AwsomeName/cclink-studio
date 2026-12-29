import { realpath } from 'node:fs/promises'
import { productNodeRefSchema, type ProductSnapshot } from '../../shared/app-development'
import type { AgentSendResource } from '../../shared/ipc/agent'
import type { WorkspaceRef } from '../../shared/workspace-ref'
import { MAX_CONTEXT_RESOURCES } from '../../shared/agent-resource-context'
import { fileExistsSafe, resolveSafeSubdir } from '../fs/product-fs-guard'
import { scanProduct } from '../fs/product-scan'

export type ProductResources = Map<AgentSendResource, AgentSendResource>

async function resolveOne(root: string, snapshot: ProductSnapshot, resource: AgentSendResource) {
  const ref = productNodeRefSchema.parse(resource.ref.productNode)
  if (!snapshot.complete || snapshot.productId !== ref.productId) return
  const matches = snapshot.nodes.filter(
    (n) =>
      n.bindable && n.kind === ref.kind && n.featureId === ref.featureId && n.id === ref.nodeId,
  )
  if (matches.length !== 1) return
  const node = matches[0]
  const item = ref.item
  let path = node.path
  if (item?.type === 'mockup') {
    const mockup = item.variant === 'b' ? node.alternativeMockupPath : node.mockupPath
    if (!mockup) return
    path = mockup
  } else if (item?.type === 'issue' && !item.caseId) {
    path += '/runs/4-iterate/issues/' + item.issueId + '.md'
  } else if (item) {
    path +=
      '/cases/' +
      item.caseId +
      (item.type === 'case' ? '/case.yaml' : '/issues/' + item.issueId + '.md')
  }
  // Check every component again, including the last file. Case and issue directories
  // are not part of the navigation tree and may have changed since the scan.
  const parts = path.split('/')
  if (parts[0] !== 'product' || parts.length < 2) return
  const directory = !item && (node.kind === 'group' || node.kind === 'feature')
  if (
    directory
      ? !(await resolveSafeSubdir(root, parts, false))
      : !(await fileExistsSafe(root, parts.slice(0, -1), parts.at(-1)!))
  )
    return
  const result: AgentSendResource = {
    id: node.id!,
    kind: 'product-node',
    label: node.name,
    ref: { type: 'product-node', productNode: ref, path },
  }
  if (!item && node.mockupPath) {
    const parts = node.mockupPath.split('/')
    if (parts[0] === 'product' && (await fileExistsSafe(root, parts.slice(0, -1), parts.at(-1)!)))
      result.detail = '样稿：' + node.mockupPath
  }
  return result
}

/** Only the host-bound local workspace is used for I/O. Scan at most once per send. */
export async function resolveProductMessageResources(
  resources: AgentSendResource[] | undefined,
  workspace: WorkspaceRef | undefined,
  signal?: AbortSignal,
): Promise<ProductResources> {
  const result: ProductResources = new Map()
  if (workspace?.kind !== 'local') return result
  const targets = resources
    ?.slice(0, MAX_CONTEXT_RESOURCES)
    .filter(
      (r) =>
        r.kind === 'product-node' && r.ref.type === r.kind && r.ref.workspaceKey === workspace.path,
    )
  if (!targets?.length) return result
  try {
    const { FileService } = await import('../fs/file-service')
    const root = await realpath(workspace.path)
    const snapshot = await scanProduct(
      new FileService({ getActiveWorkspace: () => root }),
      root,
      signal,
    )
    for (const resource of targets) {
      signal?.throwIfAborted()
      const resolved = await resolveOne(root, snapshot, resource).catch(() => undefined)
      if (resolved) result.set(resource, resolved)
    }
  } catch {
    signal?.throwIfAborted()
    // The message builder emits a path-free diagnostic for every unresolved reference.
  }
  return result
}
