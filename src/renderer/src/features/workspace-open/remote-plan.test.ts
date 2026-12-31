import { expect, it } from 'vitest'
import { exactEdit } from './remote-plan'

it('applies the visible edit without losing BOM handling, CRLF or the final newline', () => {
  expect(exactEdit('\uFEFFa\nb\n', 'a\nb', 'a\nc')).toEqual({ before: 'a\nb\n', after: 'a\nc\n' })
  expect(exactEdit('a\r\nb\r\n', 'a\nb', 'x\nb')).toEqual({
    before: 'a\r\nb\r\n',
    after: 'x\r\nb\r\n',
  })
  expect(exactEdit('a\nb', 'a\nb', 'a\nc').after).toBe('a\nc')
})
it('refuses a changed file and mixed line endings', () => {
  expect(() => exactEdit('a\nz\n', 'a\nb', 'a\nc')).toThrow('未覆盖')
  expect(() => exactEdit('a\r\nb\nc', 'a\nb\nc', 'a\nb\nd')).toThrow('未覆盖')
})
