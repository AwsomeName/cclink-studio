import { expect, it } from 'vitest'
import type { ProductSnapshot } from '@shared/app-development'
import { recallProduct, rememberProduct, rememberProductView } from './product-snapshot-cache'

const snapshot = (productId: string) => ({ productId, nodes: [] }) as unknown as ProductSnapshot

it('recalls each project separately and drops the mockup origin after a workspace switch', () => {
  rememberProduct('/a', { snapshot: snapshot('a'), mockupOrigin: 'mockup://1', generation: 1 })
  rememberProduct('/b', { snapshot: snapshot('b'), generation: 2 })
  rememberProductView('/a', { selectedKey: 'k', selectedState: '空' })
  expect(recallProduct('/a', 1)?.mockupOrigin).toBe('mockup://1')
  const back = recallProduct('/a', 3)
  expect(back?.snapshot.productId).toBe('a')
  expect(back?.view?.selectedState).toBe('空')
  expect(back?.mockupOrigin).toBeUndefined()
  expect(recallProduct('/b', 3)?.snapshot.productId).toBe('b')
  expect(recallProduct('/missing', 3)).toBeUndefined()
})

it('evicts the least recently used project', () => {
  rememberProduct('/keep', { snapshot: snapshot('keep'), generation: 1 })
  rememberProduct('/old', { snapshot: snapshot('old'), generation: 1 })
  for (let i = 0; i < 7; i++) {
    recallProduct('/keep', 1)
    rememberProduct('/p' + i, { snapshot: snapshot('p' + i), generation: 1 })
  }
  expect(recallProduct('/keep', 1)).toBeDefined()
  expect(recallProduct('/old', 1)).toBeUndefined()
})
