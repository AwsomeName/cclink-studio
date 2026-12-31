import { findFixedSpaceRoleByPath } from '../../shared/fixed-spaces'
import { randomUUID } from 'node:crypto'
import { readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { LocalBackendConfig } from '../../shared/local-backends'
import { productFields } from '../../shared/ipc/local-backends'
import type { ProjectScope } from '../workspace/project-scope'

export function localHostingWorkspace(
  spaces: Pick<WorkspaceStateService, 'getFixedSpaces'> | null,
  root: string,
) {
  if (!spaces) return false
  const role = findFixedSpaceRoleByPath(spaces.getFixedSpaces(), root)
  return !role || role === 'company'
}
type Spaces = Partial<
  Pick<WorkspaceStateService, 'getFixedSpaces' | 'companyHostingIdentity' | 'onFixedSpacesChanged'>
>
const identity = z.strictObject({
  path: z.string().min(1),
  disk: z.string().min(1),
  id: z.string().min(1),
})
type Source = z.infer<typeof identity>
const link = productFields.extend({ company: identity, source: identity })
export type ProductLink = z.infer<typeof link>
const file = z.strictObject({ version: z.literal(1), links: z.array(link) })
export function includesService(product: ProductLink, id: string) {
  return product.id === id || product.frontendId === id
}
export function matchesSource(item: LocalBackendConfig, source: Source) {
  return item.project.path === source.path && item.project.id === source.id
}
export class CompanyProducts {
  private links: ProductLink[] = []
  private selection?: { token: string; company: Source; source: Source; scope: ProjectScope }
  private queue = Promise.resolve()
  private readonly path: string
  private issue = false
  constructor(
    dir: string,
    private spaces: Spaces,
    private configs: () => LocalBackendConfig[],
  ) {
    this.path = join(dir, 'company-products.json')
  }
  async load() {
    try {
      this.links = file.parse(JSON.parse(await readFile(this.path, 'utf8'))).links
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.issue = true
    }
  }
  bound(root: string) {
    return this.spaces.getFixedSpaces?.().company?.workspacePath === root
  }
  private current(company: Source) {
    const bound = this.spaces.getFixedSpaces?.().company
    return (
      bound?.workspacePath === company.path &&
      bound.projectId === company.id &&
      workspaceDirectoryIdentity(company.path) === company.disk
    )
  }
  list(root: string) {
    return this.links.filter((l) => l.company.path === root && this.current(l.company))
  }
  find(id: string) {
    return this.links.find((l) => includesService(l, id) && this.current(l.company))
  }
  held(item: LocalBackendConfig) {
    const l = this.find(item.id)
    return !!l && matchesSource(item, l.source)
  }
  assertCompany(scope: ProjectScope, id: string) {
    if (this.issue) throw Error('产品关联文件损坏，请恢复本机 company-products.json 后重启')
    const company = { path: scope.root, id, disk: scope.directory }
    if (!scope.current() || !this.current(company))
      throw Error('公司关联已变化，请重新打开我的公司')
    return company
  }
  // 首次从项目条打开会写入 Studio 清单。原目录未变时沿用先前的服务标识与指纹。
  identity(path: string, verified: string) {
    if (this.bound(path)) return verified
    const disk = workspaceDirectoryIdentity(path)
    const initial = 'directory:' + disk
    return disk && this.configs().some((i) => i.project.path === path && i.project.id === initial)
      ? initial
      : verified
  }
  private async selectedIdentity(path: string, company: string) {
    const verified = await this.spaces.companyHostingIdentity?.(path, company)
    return verified && this.identity(path, verified)
  }
  async verify(source: Source, company: Source) {
    if (
      !this.current(company) ||
      workspaceDirectoryIdentity(source.path) !== source.disk ||
      (await this.selectedIdentity(source.path, company.path)) !== source.id
    )
      throw Error('来源工程目录丢失、移动或身份已变化，请恢复原目录或重新关联')
  }
  async select(scope: ProjectScope, company: Source, path: string) {
    const disk = workspaceDirectoryIdentity(path)
    const id = await this.selectedIdentity(path, company.path)
    if (!id || !disk || !scope.current() || !this.current(company))
      throw Error('请选择可用的本地工程原目录')
    const source = { path, disk, id }
    return (this.selection = { source, company, token: randomUUID(), scope })
  }
  async selected(scope: ProjectScope, token: string) {
    const selection = this.selection
    if (
      !selection ||
      selection.token !== token ||
      !selection.scope.current() ||
      selection.company.path !== scope.root ||
      selection.scope.generation !== scope.generation
    )
      throw Error('目录选择已过期，请重新选择工程')
    await this.verify(selection.source, selection.company)
    if (selection !== this.selection || !scope.current())
      throw Error('目录选择已过期，请重新选择工程')
    return selection
  }
  change(current: () => boolean, update: (links: ProductLink[]) => ProductLink[]) {
    const write = this.queue.then(async () => {
      if (this.issue || !current()) throw Error('关联已变化，请刷新')
      const links = update(this.links)
      const data = file.parse({ version: 1, links })
      const temp = this.path + '.' + randomUUID()
      try {
        await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
        if (!current()) throw Error('关联已变化，请刷新')
        await rename(temp, this.path)
        this.links = links
      } finally {
        await unlink(temp).catch(() => {})
      }
    })
    this.queue = write.catch(() => {})
    return write
  }
}
