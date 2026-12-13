import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { PendingRegion } from './pending-region'

it('removes the entire decision region at zero and mounts a single action for one request', () => {
  const render = (count: number) =>
    renderToStaticMarkup(
      <PendingRegion count={count}>
        <button>确认方案并开始</button>
      </PendingRegion>,
    )
  expect(render(0)).toBe('')
  expect(render(1).match(/<section /g)).toHaveLength(1)
  expect(render(1).match(/<button>/g)).toHaveLength(1)
})
