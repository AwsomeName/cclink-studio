import { expect, it } from 'vitest'
import {
  capabilityId,
  capabilityManifest,
  dataRule,
  isCapabilityDataPath,
  matchesDataRule,
} from './capability-schema'
import { capabilitySkeleton } from './capability-skeleton'

it('parses a neutral skeleton and rejects unknown fields, ids and versions', () => {
  const files = capabilitySkeleton('a', ' 标题 ')
  const json = JSON.parse(files['capability.json'])
  expect(capabilityManifest.parse(json)).toMatchObject({
    name: '标题',
    hasSidebar: false,
    data: [{ list: true, path: 'data/a/*.json' }],
  })
  for (const field of [
    { schemaVersion: 2 },
    { tools: true },
    { data: [{ ...json.data[0], execute: true }] },
  ])
    expect(capabilityManifest.safeParse({ ...json, ...field }).success).toBe(false)
  for (const id of ['-x', 'x-', 'X', 'a'.repeat(49), '../'])
    expect(capabilityId.safeParse(id).success).toBe(false)
})
it.each([
  '../x',
  '/tmp/file',
  'C:/a',
  'a\\b',
  'a//b',
  'a/./x',
  'a/../b',
  '.git/HEAD',
  'a/.cclink-studio/x',
  'a/.env',
  'x\0y',
  '*.txt',
  'a/**/*',
  '*/a.json',
  'a/foo*.json',
  'a/*',
  'a/*.json/file',
])('rejects %j', (path) => {
  expect(dataRule.safeParse({ path, access: 'read' }).success).toBe(false)
  expect(isCapabilityDataPath(path)).toBe(false)
})
it('matches only one directory level', () => {
  expect(matchesDataRule('a/*.txt', 'a/item.1.txt')).toBe(true)
  expect(matchesDataRule('a/*.txt', 'a/b/c.txt')).toBe(false)
  expect(matchesDataRule('a/*.txt', 'ab/c.txt')).toBe(false)
})
