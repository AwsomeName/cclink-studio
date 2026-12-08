import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { OwnerRoleSelect } from './owner-role-select'

vi.mock('../agent-profiles/use-agent-profiles', () => ({
  useAgentRoles: () => ({
    roles: [
      { roleId: 'research', version: 1, label: '研究员' },
      { roleId: 'research', version: 2, label: '研究员' },
      { roleId: 'retired', version: 3, label: '已归档', archived: true },
    ],
    error: null,
  }),
}))
afterEach(() => vi.unstubAllGlobals())
it('selects an exact version and preserves an archived current reference without offering it for new selection', () => {
  vi.stubGlobal('React', React)
  const onChange = vi.fn()
  const element = OwnerRoleSelect({ value: { roleId: 'retired', version: 3 }, onChange })
  const html = renderToStaticMarkup(element)
  expect(html).toContain('已归档 · v3（当前引用）')
  const select: React.ReactElement<React.SelectHTMLAttributes<HTMLSelectElement>> =
    element.props.children[1]
  const change = (value: string) =>
    select.props.onChange!({ target: { value } } as React.ChangeEvent<HTMLSelectElement>)
  change('research@2')
  expect(onChange).toHaveBeenLastCalledWith({ roleId: 'research', version: 2 })
  change('')
  expect(onChange).toHaveBeenLastCalledWith(null)
  expect(renderToStaticMarkup(<OwnerRoleSelect value={null} onChange={onChange} />)).not.toContain(
    'retired@3',
  )
})
