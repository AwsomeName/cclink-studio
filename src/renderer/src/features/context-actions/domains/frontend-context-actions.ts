import type { Command } from '../../../stores/command-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import { isWorkspaceTargetCurrent, useWorkspaceStore } from '../../../stores/workspace-store'
import { StaleContextTargetError, type CommandContext } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

const labels = {
  save: '固定',
  pin: '设为默认',
  unpin: '取消默认',
  details: '查看版本与数据目录',
  backend: '前往后端管理',
  open: '打开',
  source: '打开源码',
  reveal: '定位文件',
  rename: '重命名',
  edit: '编辑',
  remove: '移除登记',
}
export type FrontendActions = Partial<Record<keyof typeof labels, () => unknown>>
type Resolver = (row: string) => FrontendActions | undefined
const resolvers = new Set<Resolver>()
export function bindFrontendActions(resolver: Resolver) {
  resolvers.add(resolver)
  return () => {
    resolvers.delete(resolver)
  }
}
function actions(context?: CommandContext) {
  const t = context?.target
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    t?.kind !== 'frontend-page' ||
    workspaceRefKey(ref) !== t.workspaceKey ||
    !isWorkspaceTargetCurrent({
      ref,
      generation: t.generation,
    })
  )
    return
  for (const resolve of resolvers) {
    const found = resolve(t.row)
    if (found) return found
  }
}

export const frontendCommands: Command[] = (Object.keys(labels) as (keyof typeof labels)[]).map(
  (key) => ({
    id: 'frontend.' + key,
    category: '前端',
    label: labels[key],
    contextOnly: true,
    risk: key === 'remove' ? 'destructive' : undefined,
    visible: (ctx) => !!actions(ctx)?.[key],
    action: (ctx) => {
      const perform = actions(ctx)?.[key]
      if (!perform) throw new StaleContextTargetError('页面已变化，请重新选择')
      return perform()
    },
  }),
)
export const frontendContributions: MenuContribution[] = frontendCommands.map(({ id }, order) => ({
  id,
  commandId: id,
  targetKinds: ['frontend-page'],
  group: id === 'frontend.remove' ? '20-remove' : '10-page',
  order,
}))
