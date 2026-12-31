import { stateLabels, type BackendItem } from '@shared/local-backends'
import type { LocalSnapshot } from '@shared/ipc/local-backends'
import { useBackendList } from '../local-backends/local-backend-store'
export type CompanyProduct = NonNullable<LocalSnapshot['products']>[number]
export function services(product: CompanyProduct, items: BackendItem[]) {
  return [product.id, product.frontendId].flatMap((id) => items.filter((item) => item.id === id))
}
export function productState(product: CompanyProduct, items: BackendItem[]) {
  const group = services(product, items)
  if (product.issue || !group.length) return 'blocked'
  return (
    group.find((i) => i.state !== 'running' && i.state !== 'stopped')?.state ??
    (group.every((i) => i.state === 'running')
      ? 'running'
      : group.some((i) => i.state === 'running')
        ? 'unhealthy'
        : 'stopped')
  )
}
export function ProductDot({ root, id }: { root: string; id: string }) {
  const { items, products } = useBackendList(root)
  const product = products?.find((p) => p.id === id)
  const state = product && productState(product, items)
  const label = product?.issue || (state ? stateLabels[state] : '待核验')
  return (
    <i
      style={{ display: 'inline-block' }}
      className="hosting-dot"
      data-state={state}
      title={label}
      aria-label={label}
    />
  )
}
