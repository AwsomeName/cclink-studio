import { expect, it } from 'vitest'
import { parseProjectHome } from '@shared/project-home-v2'
import { createHomeDraft } from './home-v2-draft'

it('starts a valid v2 home without claiming any progress', () => {
  const doc = parseProjectHome(createHomeDraft('CCLink Studio'))
  expect(doc.meta.project).toBe('cclink-studio')
  expect(doc.plans[0].current).toBe(true)
  expect(doc.work).toEqual([])
  expect(doc.warnings).toEqual([])
})

it('turns suggested tasks into unverified work and preserves the acceptance steps', () => {
  const text =
    '# 港口\n\n水位观测。\n\n## 开发计划\n\n### 待排期 · 采样\n\n- 测量\n\n**验收** 比较读数\n\n## 项目待办\n\n- 核对 | 水位'
  const doc = parseProjectHome(createHomeDraft('港口', text))
  expect(doc.work).toHaveLength(1)
  expect(doc.work[0].status).toBe('unknown')
  expect(doc.plans[0].acceptance).toBe('比较读数')
  expect(doc.warnings).toEqual([])
})
